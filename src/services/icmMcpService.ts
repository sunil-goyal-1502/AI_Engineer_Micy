/**
 * IcM MCP Service - Interacts with the IcM MCP Server for incident management
 *
 * This service uses the IcM MCP HTTP endpoint to get incident details.
 * MCP Server: https://icm-mcp-prod.azure-api.net/v1/
 *
 * Note: This is a read-only API. Tagging incidents requires manual action.
 */

import * as vscode from 'vscode';

/**
 * IcM Incident details from MCP
 */
export interface IcmIncidentDetails {
    incidentId: string;
    title?: string;
    severity?: number;
    status?: string;
    owningTeamId?: string;
    owningTeamName?: string;
    createDate?: string;
    modifiedDate?: string;
    mitigatedDate?: string;
    resolvedDate?: string;
    impactStartDate?: string;
    summary?: string;
    customerImpact?: string;
    rootCause?: string;
}

/**
 * IcM AI Summary from MCP
 */
export interface IcmAiSummary {
    incidentId: string;
    summary?: string;
    keyInsights?: string[];
    recommendedActions?: string[];
}

/**
 * MCP Tool call request
 */
interface McpToolCall {
    method: string;
    params: {
        name: string;
        arguments: Record<string, any>;
    };
}

/**
 * MCP Tool call response
 */
interface McpToolResponse {
    content?: Array<{
        type: string;
        text?: string;
    }>;
    isError?: boolean;
}

/**
 * IcM MCP Service for read-only incident operations
 */
export class IcmMcpService {
    private accessToken: string | null = null;
    private mcpEndpoint: string;

    constructor(private context: vscode.ExtensionContext) {
        const config = vscode.workspace.getConfiguration('micy');
        this.mcpEndpoint = config.get<string>('icm.mcpEndpoint', 'https://icm-mcp-prod.azure-api.net/v1/');
        // Ensure endpoint ends with /
        if (!this.mcpEndpoint.endsWith('/')) {
            this.mcpEndpoint += '/';
        }
    }

    /**
     * Authenticate with Microsoft SSO for IcM MCP access
     *
     * Architecture:
     * - IcM MCP Server API: api://9172f6fe-c6b8-4dbb-983c-59ced0bfad59 (resource)
     * - Client App: feb24c3a-4cce-4593-bd83-7e09c2587630 (has delegated permissions)
     *
     * We request a token scoped to the IcM MCP API resource.
     */
    async authenticate(): Promise<boolean> {
        // IcM MCP Server API (resource we're accessing)
        const icmMcpApiId = '9172f6fe-c6b8-4dbb-983c-59ced0bfad59';
        // Client App with delegated permissions (for reference/logging)
        const clientAppId = 'feb24c3a-4cce-4593-bd83-7e09c2587630';

        // Request token scoped to the IcM MCP API resource
        const scopes = [
            `api://${icmMcpApiId}/user_impersonation`,
            `api://${icmMcpApiId}/.default`
        ];

        console.log(`[IcmMcpService] Authenticating to IcM MCP API (${icmMcpApiId})`);
        console.log(`[IcmMcpService] Client App with permissions: ${clientAppId}`);

        for (const scope of scopes) {
            try {
                console.log(`[IcmMcpService] Requesting token with scope: ${scope}`);
                const session = await vscode.authentication.getSession(
                    'microsoft',
                    [scope],
                    { createIfNone: true }
                );

                if (session) {
                    this.accessToken = session.accessToken;
                    this.authenticatedScope = scope;
                    this.authenticatedUser = session.account?.label || 'unknown';
                    console.log(`[IcmMcpService] Successfully authenticated with scope: ${scope}`);
                    console.log(`[IcmMcpService] Token acquired for user: ${this.authenticatedUser}`);
                    return true;
                }
            } catch (error) {
                console.log(`[IcmMcpService] Auth failed with scope ${scope}:`, error);
            }
        }

        console.error('[IcmMcpService] Failed to authenticate with IcM MCP API');
        return false;
    }

    // Track authentication details
    private authenticatedScope: string | null = null;
    private authenticatedUser: string | null = null;

    /**
     * Get the scope that was used for successful authentication
     */
    getAuthenticatedScope(): string | null {
        return this.authenticatedScope;
    }

    /**
     * Get the authenticated user
     */
    getAuthenticatedUser(): string | null {
        return this.authenticatedUser;
    }

    /**
     * Ensure authentication is valid
     */
    private async ensureAuthenticated(): Promise<void> {
        if (!this.accessToken) {
            const success = await this.authenticate();
            if (!success) {
                throw new Error('Failed to authenticate with Microsoft. Please sign in.');
            }
        }
    }

    /**
     * Call an MCP tool using the SSE/JSON-RPC format
     */
    private async callTool<T>(toolName: string, args: Record<string, any>): Promise<T | null> {
        await this.ensureAuthenticated();

        // Try multiple endpoint formats
        const endpoints = [
            `${this.mcpEndpoint}tools/${toolName}`,  // REST-style
            `${this.mcpEndpoint}${toolName}`,         // Direct tool name
            `${this.mcpEndpoint}call`,                // Generic call endpoint
        ];

        console.log(`[IcmMcpService] Calling tool: ${toolName} with args:`, JSON.stringify(args));

        for (const url of endpoints) {
            try {
                // Try POST with args in body
                const response = await fetch(url, {
                    method: 'POST',
                    headers: {
                        'Authorization': `Bearer ${this.accessToken}`,
                        'Content-Type': 'application/json',
                        'Accept': 'application/json'
                    },
                    body: JSON.stringify(args)
                });

                if (response.ok) {
                    const result = await response.json();
                    console.log(`[IcmMcpService] Tool call succeeded via ${url}`);
                    return result as T;
                }

                // If 404, try next endpoint
                if (response.status === 404) {
                    console.log(`[IcmMcpService] Endpoint not found: ${url}, trying next...`);
                    continue;
                }

                // Handle 401 by clearing token
                if (response.status === 401 && this.accessToken) {
                    console.log('[IcmMcpService] Token expired, re-authenticating...');
                    this.accessToken = null;
                    await this.ensureAuthenticated();
                    return this.callTool<T>(toolName, args);
                }

                const errorText = await response.text().catch(() => 'Unknown error');
                console.error(`[IcmMcpService] Tool call failed: ${response.status} - ${errorText.substring(0, 200)}`);

            } catch (error) {
                console.error(`[IcmMcpService] Tool call error for ${url}:`, error);
            }
        }

        // If all REST endpoints fail, try the MCP JSON-RPC format
        const mcpRpcUrl = `${this.mcpEndpoint}mcp`;
        const toolCall: McpToolCall = {
            method: 'tools/call',
            params: {
                name: toolName,
                arguments: args
            }
        };

        try {
            console.log(`[IcmMcpService] Trying MCP RPC format at ${mcpRpcUrl}`);
            const response = await fetch(mcpRpcUrl, {
                method: 'POST',
                headers: {
                    'Authorization': `Bearer ${this.accessToken}`,
                    'Content-Type': 'application/json',
                    'Accept': 'application/json'
                },
                body: JSON.stringify(toolCall)
            });

            if (!response.ok) {
                const errorText = await response.text().catch(() => 'Unknown error');
                console.error(`[IcmMcpService] MCP RPC failed: ${response.status} - ${errorText.substring(0, 200)}`);
                return null;
            }

            const result = await response.json() as McpToolResponse;

            if (result.isError) {
                console.error(`[IcmMcpService] Tool returned error:`, result.content);
                return null;
            }

            // Parse the text content from the response
            if (result.content && result.content.length > 0) {
                const textContent = result.content.find(c => c.type === 'text');
                if (textContent?.text) {
                    try {
                        return JSON.parse(textContent.text) as T;
                    } catch {
                        return textContent.text as unknown as T;
                    }
                }
            }

            return result as unknown as T;
        } catch (error) {
            console.error(`[IcmMcpService] MCP RPC error:`, error);
            return null;
        }
    }

    /**
     * Get incident details by ID
     */
    async getIncidentDetails(incidentId: string): Promise<IcmIncidentDetails | null> {
        const result = await this.callTool<any>('get_incident_details_by_id', {
            incident_id: incidentId
        });

        if (!result) {
            return null;
        }

        return {
            incidentId: result.id?.toString() || incidentId,
            title: result.title,
            severity: result.severity,
            status: result.status,
            owningTeamId: result.owningTeamId,
            owningTeamName: result.owningTeamName,
            createDate: result.createDate,
            modifiedDate: result.modifiedDate,
            mitigatedDate: result.mitigatedDate,
            resolvedDate: result.resolvedDate,
            impactStartDate: result.impactStartDate,
            summary: result.summary,
            customerImpact: result.customerImpact,
            rootCause: result.rootCause
        };
    }

    /**
     * Get AI summary for an incident
     */
    async getAiSummary(incidentId: string): Promise<IcmAiSummary | null> {
        const result = await this.callTool<any>('get_ai_summary', {
            incident_id: incidentId
        });

        if (!result) {
            return null;
        }

        return {
            incidentId,
            summary: result.summary,
            keyInsights: result.keyInsights || result.key_insights,
            recommendedActions: result.recommendedActions || result.recommended_actions
        };
    }

    /**
     * Get incident context (detailed information)
     */
    async getIncidentContext(incidentId: string): Promise<any | null> {
        return this.callTool<any>('get_incident_context', {
            incident_id: incidentId
        });
    }

    /**
     * Get mitigation hints for an incident
     */
    async getMitigationHints(incidentId: string): Promise<any | null> {
        return this.callTool<any>('get_mitigation_hints', {
            incident_id: incidentId
        });
    }

    /**
     * Get similar incidents
     */
    async getSimilarIncidents(incidentId: string): Promise<any[] | null> {
        return this.callTool<any[]>('get_similar_incidents', {
            incident_id: incidentId
        });
    }

    /**
     * Check if a specific incident exists and get basic info
     */
    async verifyIncident(incidentId: string): Promise<{
        exists: boolean;
        details?: IcmIncidentDetails;
        error?: string;
    }> {
        try {
            const details = await this.getIncidentDetails(incidentId);
            if (details) {
                return { exists: true, details };
            }
            return { exists: false, error: 'Incident not found or not accessible' };
        } catch (error) {
            return {
                exists: false,
                error: error instanceof Error ? error.message : String(error)
            };
        }
    }

    /**
     * Batch verify multiple incidents
     */
    async verifyIncidents(
        incidentIds: string[],
        progressCallback?: (current: number, total: number, incidentId: string) => void
    ): Promise<Map<string, { exists: boolean; details?: IcmIncidentDetails; error?: string }>> {
        const results = new Map<string, { exists: boolean; details?: IcmIncidentDetails; error?: string }>();

        for (let i = 0; i < incidentIds.length; i++) {
            const incidentId = incidentIds[i];
            progressCallback?.(i + 1, incidentIds.length, incidentId);

            const result = await this.verifyIncident(incidentId);
            results.set(incidentId, result);

            // Small delay to avoid rate limiting
            if (i < incidentIds.length - 1) {
                await new Promise(resolve => setTimeout(resolve, 100));
            }
        }

        return results;
    }

    /**
     * Test the MCP server connection
     * Returns diagnostic information about the connection
     */
    async testConnection(): Promise<{
        authenticated: boolean;
        apiResourceId?: string;
        clientAppId?: string;
        scope?: string;
        user?: string;
        endpoint: string;
        status?: number;
        error?: string;
        response?: string;
    }> {
        // IcM MCP Server API (resource)
        const icmMcpApiId = '9172f6fe-c6b8-4dbb-983c-59ced0bfad59';
        // Client App with delegated permissions
        const clientAppId = 'feb24c3a-4cce-4593-bd83-7e09c2587630';

        const result: {
            authenticated: boolean;
            apiResourceId?: string;
            clientAppId?: string;
            scope?: string;
            user?: string;
            endpoint: string;
            status?: number;
            error?: string;
            response?: string;
        } = {
            authenticated: false,
            apiResourceId: icmMcpApiId,
            clientAppId: clientAppId,
            endpoint: this.mcpEndpoint
        };

        try {
            // Try to authenticate with the IcM MCP API
            const authSuccess = await this.authenticate();
            result.authenticated = authSuccess;
            result.scope = this.authenticatedScope || undefined;
            result.user = this.authenticatedUser || undefined;

            if (!authSuccess) {
                result.error = `Failed to get token for IcM MCP API (${icmMcpApiId}). Ensure client app (${clientAppId}) has delegated permissions.`;
                return result;
            }

            // Try to call the MCP endpoint
            const testUrls = [
                `${this.mcpEndpoint}`,
                `${this.mcpEndpoint}health`,
                `${this.mcpEndpoint}tools`,
            ];

            for (const url of testUrls) {
                try {
                    console.log(`[IcmMcpService] Testing endpoint: ${url}`);
                    const response = await fetch(url, {
                        method: 'GET',
                        headers: {
                            'Authorization': `Bearer ${this.accessToken}`,
                            'Accept': 'application/json'
                        }
                    });

                    result.status = response.status;

                    if (response.ok) {
                        const text = await response.text();
                        result.response = text.substring(0, 500);
                        console.log(`[IcmMcpService] Endpoint ${url} returned ${response.status}`);
                        return result;
                    } else {
                        const errorText = await response.text().catch(() => '');
                        console.log(`[IcmMcpService] Endpoint ${url} returned ${response.status}: ${errorText.substring(0, 200)}`);
                    }
                } catch (fetchError) {
                    console.log(`[IcmMcpService] Fetch error for ${url}:`, fetchError);
                }
            }

            result.error = 'All endpoint tests failed';
            return result;
        } catch (error) {
            result.error = error instanceof Error ? error.message : String(error);
            return result;
        }
    }

    /**
     * Dispose service resources
     */
    dispose(): void {
        this.accessToken = null;
    }
}

/**
 * Create IcM MCP service instance
 */
export function createIcmMcpService(context: vscode.ExtensionContext): IcmMcpService {
    return new IcmMcpService(context);
}

/**
 * Configure the IcM MCP server in VS Code's MCP settings
 */
export async function configureIcmMcpServer(): Promise<boolean> {
    try {
        const config = vscode.workspace.getConfiguration('micy');
        const mcpEndpoint = config.get<string>('icm.mcpEndpoint', 'https://icm-mcp-prod.azure-api.net/v1/');
        const mcpServerName = config.get<string>('icm.mcpServerName', 'icm-mcp');

        // Check if MCP configuration command is available
        const commands = await vscode.commands.getCommands();

        // Try to find MCP-related commands
        const mcpCommands = commands.filter(cmd =>
            cmd.toLowerCase().includes('mcp') ||
            cmd.toLowerCase().includes('modelcontextprotocol')
        );

        console.log('[IcmMcpService] Available MCP commands:', mcpCommands);

        // Inform user about MCP server configuration
        const message = `IcM MCP Server endpoint: ${mcpEndpoint}\n\nTo configure manually:\n1. Open Command Palette (Ctrl+Shift+P)\n2. Type "MCP: Add Server..."\n3. Select "HTTP..."\n4. Enter URL: ${mcpEndpoint}\n5. Name it: ${mcpServerName}`;

        console.log('[IcmMcpService] MCP Configuration Info:', message);

        return true;
    } catch (error) {
        console.error('[IcmMcpService] Failed to configure MCP server:', error);
        return false;
    }
}
