/**
 * ICM Service - Interacts with Microsoft IcM (Incident Management) API
 *
 * This service handles authentication and operations with Microsoft IcM portal.
 * API Documentation: https://portal.microsofticm.com/docs/api
 */

import * as vscode from 'vscode';

/**
 * ICM Incident reference
 */
export interface IcmIncident {
    incidentId: string;
    title?: string;
    status?: string;
    severity?: number;
    owningTeamId?: string;
    tags?: string[];
}

/**
 * Result of an ICM tagging operation
 */
export interface IcmTagResult {
    incidentId: string;
    success: boolean;
    error?: string;
    alreadyTagged?: boolean;
}

/**
 * ICM Service for Microsoft IcM portal operations
 */
export class IcmService {
    private accessToken: string | null = null;
    // IcM API uses the connector API endpoint
    // See: https://portal.microsofticm.com/docs/api
    private readonly ICM_BASE_URL = 'https://icm.ad.msft.net/api/cert';
    private readonly ICM_SCOPES = [
        'https://icm.ad.msft.net/.default'
    ];

    constructor(private context: vscode.ExtensionContext) {}

    /**
     * Authenticate with Microsoft IcM using Microsoft SSO
     */
    async authenticate(): Promise<boolean> {
        try {
            const session = await vscode.authentication.getSession(
                'microsoft',
                this.ICM_SCOPES,
                { createIfNone: true }
            );

            if (session) {
                this.accessToken = session.accessToken;
                console.log('[IcmService] Successfully authenticated with IcM');
                return true;
            }
            return false;
        } catch (error) {
            console.error('[IcmService] Authentication failed:', error);

            // Try fallback with broader scope
            try {
                const fallbackSession = await vscode.authentication.getSession(
                    'microsoft',
                    ['https://graph.microsoft.com/.default'],
                    { createIfNone: true }
                );
                if (fallbackSession) {
                    this.accessToken = fallbackSession.accessToken;
                    console.log('[IcmService] Authenticated with fallback scope');
                    return true;
                }
            } catch (fallbackError) {
                console.error('[IcmService] Fallback authentication also failed:', fallbackError);
            }

            return false;
        }
    }

    /**
     * Ensure authentication is valid
     */
    private async ensureAuthenticated(): Promise<void> {
        if (!this.accessToken) {
            const success = await this.authenticate();
            if (!success) {
                throw new Error('Failed to authenticate with Microsoft IcM. Please ensure you have access to IcM.');
            }
        }
    }

    /**
     * Make an authenticated request to ICM API
     */
    private async makeRequest<T>(
        method: string,
        endpoint: string,
        body?: any
    ): Promise<T> {
        await this.ensureAuthenticated();

        const url = `${this.ICM_BASE_URL}${endpoint}`;
        const headers: Record<string, string> = {
            'Authorization': `Bearer ${this.accessToken}`,
            'Content-Type': 'application/json',
            'Accept': 'application/json'
        };

        const options: RequestInit = {
            method,
            headers
        };

        if (body) {
            options.body = JSON.stringify(body);
        }

        const response = await fetch(url, options);

        if (!response.ok) {
            const errorText = await response.text().catch(() => 'No error details');

            // Handle 401 by clearing token and retrying once
            if (response.status === 401 && this.accessToken) {
                console.log('[IcmService] Token expired, re-authenticating...');
                this.accessToken = null;
                await this.ensureAuthenticated();
                return this.makeRequest<T>(method, endpoint, body);
            }

            throw new Error(`IcM API error ${response.status}: ${errorText}`);
        }

        if (response.status === 204) {
            return {} as T;
        }

        return await response.json() as T;
    }

    /**
     * Get incident details by ID
     */
    async getIncident(incidentId: string): Promise<IcmIncident | null> {
        try {
            const incident = await this.makeRequest<any>('GET', `/incidents/${incidentId}`);
            return {
                incidentId: incident.id?.toString() || incidentId,
                title: incident.title,
                status: incident.status,
                severity: incident.severity,
                owningTeamId: incident.owningTeamId,
                tags: incident.tags || []
            };
        } catch (error) {
            console.error(`[IcmService] Failed to get incident ${incidentId}:`, error);
            return null;
        }
    }

    /**
     * Add a tag to an ICM incident
     * Note: IcM API may require specific permissions and endpoint configuration
     */
    async addTagToIncident(incidentId: string, tag: string): Promise<IcmTagResult> {
        try {
            // Try to add the tag using the IcM Connector API
            // The exact endpoint may vary based on your IcM configuration
            console.log(`[IcmService] Attempting to tag incident ${incidentId} with '${tag}'`);

            // Try the connector API endpoint for adding tags
            // IcM uses a different endpoint structure: /incidents/{id}/tags
            try {
                await this.makeRequest('POST', `/incidents/${incidentId}/tags`, {
                    name: tag
                });

                console.log(`[IcmService] Successfully added tag '${tag}' to incident ${incidentId}`);
                return {
                    incidentId,
                    success: true,
                    alreadyTagged: false
                };
            } catch (tagError) {
                // If POST to /tags fails, try PATCH to update incident directly
                const tagErrorMsg = tagError instanceof Error ? tagError.message : String(tagError);
                console.log(`[IcmService] Tag endpoint failed (${tagErrorMsg}), trying alternative...`);

                // Try getting the incident first
                const incident = await this.getIncident(incidentId);

                if (!incident) {
                    return {
                        incidentId,
                        success: false,
                        error: 'Incident not found or IcM API not accessible. You may need to tag manually.'
                    };
                }

                // Check if tag already exists
                const existingTags = incident.tags || [];
                if (existingTags.some(t => t.toLowerCase() === tag.toLowerCase())) {
                    console.log(`[IcmService] Incident ${incidentId} already has tag '${tag}'`);
                    return {
                        incidentId,
                        success: true,
                        alreadyTagged: true
                    };
                }

                // Try PATCH to update tags
                const updatedTags = [...existingTags, tag];
                await this.makeRequest('PATCH', `/incidents/${incidentId}`, {
                    tags: updatedTags
                });

                console.log(`[IcmService] Successfully added tag '${tag}' to incident ${incidentId}`);
                return {
                    incidentId,
                    success: true,
                    alreadyTagged: false
                };
            }
        } catch (error) {
            const errorMessage = error instanceof Error ? error.message : String(error);
            // Simplify error message for display
            const shortError = errorMessage.includes('<!DOCTYPE')
                ? 'IcM API returned HTML error (endpoint not available)'
                : errorMessage.substring(0, 100);
            console.error(`[IcmService] Failed to add tag to incident ${incidentId}:`, shortError);
            return {
                incidentId,
                success: false,
                error: shortError
            };
        }
    }

    /**
     * Add tags to multiple ICM incidents
     */
    async addTagToIncidents(
        incidentIds: string[],
        tag: string,
        progressCallback?: (current: number, total: number, incidentId: string) => void
    ): Promise<IcmTagResult[]> {
        const results: IcmTagResult[] = [];

        for (let i = 0; i < incidentIds.length; i++) {
            const incidentId = incidentIds[i];
            progressCallback?.(i + 1, incidentIds.length, incidentId);

            const result = await this.addTagToIncident(incidentId, tag);
            results.push(result);

            // Small delay to avoid rate limiting
            if (i < incidentIds.length - 1) {
                await new Promise(resolve => setTimeout(resolve, 200));
            }
        }

        return results;
    }

    /**
     * Parse ICM incident ID from various URL formats
     *
     * Supported formats:
     * - https://portal.microsofticm.com/imp/v3/incidents/details/123456789/home
     * - https://portal.microsofticm.com/imp/v5/incidents/123456789
     * - https://icm.ad.msft.net/imp/v3/incidents/details/123456789
     * - ICM://123456789
     * - IcM: 123456789
     */
    static parseIncidentIdFromUrl(url: string): string | null {
        if (!url) return null;

        // Direct ID patterns
        const directIdPatterns = [
            /ICM:?\s*(\d+)/i,                                    // ICM: 123456789 or ICM123456789
            /icm\.ad\.msft\.net\/.*?\/incidents\/(?:details\/)?(\d+)/i,
            /portal\.microsofticm\.com\/.*?\/incidents\/(?:details\/)?(\d+)/i,
            /incidents\/(?:details\/)?(\d+)/i                    // Generic pattern
        ];

        for (const pattern of directIdPatterns) {
            const match = url.match(pattern);
            if (match && match[1]) {
                return match[1];
            }
        }

        return null;
    }

    /**
     * Extract all ICM incident IDs from a text block
     */
    static extractIncidentIdsFromText(text: string): string[] {
        if (!text) return [];

        const ids = new Set<string>();

        // URL patterns
        const urlPatterns = [
            /https?:\/\/(?:portal\.microsofticm\.com|icm\.ad\.msft\.net)\/[^\s"'<>]+/gi,
            /ICM:?\s*\d+/gi
        ];

        for (const pattern of urlPatterns) {
            const matches = text.match(pattern) || [];
            for (const match of matches) {
                const id = IcmService.parseIncidentIdFromUrl(match);
                if (id) {
                    ids.add(id);
                }
            }
        }

        // Also look for standalone incident IDs that might be mentioned
        // Pattern: "IcM incident 123456789" or "ICM #123456789"
        const standalonePattern = /(?:icm|incident)\s*#?\s*(\d{6,})/gi;
        let match;
        while ((match = standalonePattern.exec(text)) !== null) {
            ids.add(match[1]);
        }

        return Array.from(ids);
    }

    /**
     * Test the ICM connection
     */
    async testConnection(): Promise<boolean> {
        try {
            await this.ensureAuthenticated();
            // Try to make a simple API call
            // This endpoint might vary based on IcM API version
            await this.makeRequest('GET', '/health');
            return true;
        } catch (error) {
            console.error('[IcmService] Connection test failed:', error);
            return false;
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
 * Create ICM service instance
 */
export function createIcmService(context: vscode.ExtensionContext): IcmService {
    return new IcmService(context);
}
