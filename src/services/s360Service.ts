import * as vscode from 'vscode';
import { KustoService, createKustoService, KustoS360ActionItem, ComponentGovernanceDetails } from './kustoService';
import { SetupWizard } from '../setup/setupWizard';

/**
 * S360 Action Item from the S360 API
 */
export interface S360ActionItem {
    KpiActionItemId: string;
    KpiId: string;
    Title: string;
    TargetId: string;
    AssignedTo: string;
    DelegatedAssignedTo: string;
    SLAState: 'InSla' | 'OutOfSla' | 'ApproachingSla';
    OriginalDueDate: string | null;
    CurrentDueDate: string | null;
    URL: string;
    CustomDimensions: Record<string, any>;
    S360Dimensions: {
        ADOWorkItemHTMLUrl?: string[];
        [key: string]: any;
    };
    LastUpdateTime: string;
    ExceptionCount: number;
}

/**
 * ADO Work Item details
 */
export interface ADOWorkItem {
    id: number;
    title: string;
    description: string;
    acceptanceCriteria: string;
    reproSteps: string;
    state: string;
    assignedTo: string;
    tags: string[];
    url: string;
    // Parsed fix details
    componentName?: string;
    currentVersion?: string;
    targetVersion?: string;
    affectedFiles?: string[];
}

/**
 * Enriched S360 item with full details for fixing
 */
export interface EnrichedS360Item {
    s360Item: S360ActionItem;
    itemType: 'component-governance' | 'attestation' | 'config' | 'deployment' | 'other';
    requiresCodeFix: boolean;
    adoWorkItem?: ADOWorkItem;
    // Parsed from URL or work item
    alertId?: string;
    componentName?: string;
    currentVersion?: string;
    targetVersion?: string;
    affectedFiles?: string[];
}

/**
 * S360 and ADO API Service - Fetches S360 items and enriches with ADO work item details
 * Now supports direct Kusto queries for more reliable data access
 */
export class S360Service {
    private adoToken: string | null = null;
    private s360Token: string | null = null;
    private kustoService: KustoService | null = null;
    private useKusto: boolean = true; // Prefer Kusto by default

    constructor(private context: vscode.ExtensionContext) {}

    /**
     * Initialize Kusto service for direct database access
     */
    async initializeKusto(): Promise<boolean> {
        if (!this.kustoService) {
            this.kustoService = createKustoService(this.context);
        }
        return this.kustoService.initialize();
    }

    /**
     * Set whether to use Kusto (direct) or REST API
     */
    setUseKusto(useKusto: boolean): void {
        this.useKusto = useKusto;
    }

    /**
     * Authenticate with Azure DevOps
     */
    async authenticateADO(): Promise<boolean> {
        try {
            // Get Azure DevOps authentication
            const session = await vscode.authentication.getSession('microsoft', [
                '499b84ac-1321-427f-aa17-267ca6975798/.default' // Azure DevOps scope
            ], { createIfNone: true });

            if (session) {
                this.adoToken = session.accessToken;
                return true;
            }
            return false;
        } catch (error) {
            console.error('ADO authentication failed:', error);
            return false;
        }
    }

    /**
     * Authenticate with S360 API
     */
    async authenticateS360(): Promise<boolean> {
        try {
            // S360 uses Azure AD authentication
            // The S360 server URL: https://vnext.s360.msftcloudes.com
            const session = await vscode.authentication.getSession('microsoft', [
                'https://vnext.s360.msftcloudes.com/.default'
            ], { createIfNone: true });

            if (session) {
                this.s360Token = session.accessToken;
                return true;
            }
            return false;
        } catch (error) {
            console.error('S360 authentication failed:', error);
            // Try fallback to general Microsoft auth
            try {
                const fallbackSession = await vscode.authentication.getSession('microsoft', [
                    'https://graph.microsoft.com/.default'
                ], { createIfNone: true });
                if (fallbackSession) {
                    this.s360Token = fallbackSession.accessToken;
                    return true;
                }
            } catch {
                // Ignore fallback error
            }
            return false;
        }
    }

    /**
     * Fetch S360 action items for a service tree ID
     * API: https://vnext.s360.msftcloudes.com (S360 API Server)
     * Now supports Kusto direct query as primary method
     */
    async fetchS360Items(serviceTreeId: string, assignedTo?: string): Promise<S360ActionItem[]> {
        // Try Kusto first if enabled
        if (this.useKusto) {
            try {
                const kustoItems = await this.fetchS360ItemsViaKusto(serviceTreeId, assignedTo);
                if (kustoItems.length > 0) {
                    return kustoItems;
                }
            } catch (kustoError) {
                console.warn('Kusto query failed, falling back to REST API:', kustoError);
            }
        }

        // Fallback to REST API
        return this.fetchS360ItemsViaApi(serviceTreeId);
    }

    /**
     * Fetch S360 items directly from Kusto database
     */
    async fetchS360ItemsViaKusto(serviceTreeId: string, assignedTo?: string): Promise<S360ActionItem[]> {
        if (!this.kustoService) {
            await this.initializeKusto();
        }
        
        if (!this.kustoService) {
            throw new Error('Failed to initialize Kusto service');
        }

        const kustoItems = await this.kustoService.fetchS360Items(serviceTreeId, assignedTo);
        
        // Convert KustoS360ActionItem to S360ActionItem
        return kustoItems.map(item => ({
            KpiActionItemId: item.ActionItemId,
            KpiId: item.ActionItemId,
            Title: item.Title,
            TargetId: serviceTreeId,
            AssignedTo: item.AssignedTo,
            DelegatedAssignedTo: '',
            SLAState: item.SlaState === '1' ? 'OutOfSla' as const : 'InSla' as const,
            OriginalDueDate: item.DueDate,
            CurrentDueDate: item.DueDate,
            URL: item.Url,
            CustomDimensions: item.PartC,
            S360Dimensions: {
                ADOWorkItemHTMLUrl: item.PartC.cgWorkItemUrl ? [item.PartC.cgWorkItemUrl] : [],
                ...item.PartC
            },
            LastUpdateTime: new Date().toISOString(),
            ExceptionCount: 0
        }));
    }

    /**
     * Fetch S360 items via REST API (fallback)
     */
    async fetchS360ItemsViaApi(serviceTreeId: string): Promise<S360ActionItem[]> {
        if (!this.s360Token) {
            const authenticated = await this.authenticateS360();
            if (!authenticated) {
                throw new Error('Failed to authenticate with S360');
            }
        }

        try {
            // S360 API endpoint
            const apiUrl = 'https://vnext.s360.msftcloudes.com/api/v1/kpiActionItems/search';
            
            const response = await fetch(apiUrl, {
                method: 'POST',
                headers: {
                    'Authorization': `Bearer ${this.s360Token}`,
                    'Content-Type': 'application/json'
                },
                body: JSON.stringify({
                    request: {
                        targetIds: [serviceTreeId],
                        pageSize: 100
                    }
                })
            });

            if (!response.ok) {
                const errorText = await response.text();
                throw new Error(`S360 API error: ${response.status} - ${errorText}`);
            }

            const data = await response.json() as { items?: S360ActionItem[]; value?: S360ActionItem[] };
            return data.items || data.value || [];
        } catch (error) {
            console.error('Error fetching S360 items:', error);
            throw error;
        }
    }

    /**
     * Get Component Governance items with full details via Kusto
     */
    async getComponentGovernanceItemsViaKusto(
        serviceTreeId: string, 
        assignedTo?: string
    ): Promise<{ item: S360ActionItem; details: ComponentGovernanceDetails }[]> {
        if (!this.kustoService) {
            await this.initializeKusto();
        }
        
        if (!this.kustoService) {
            throw new Error('Failed to initialize Kusto service');
        }

        const cgItems = await this.kustoService.fetchComponentGovernanceItems(serviceTreeId, assignedTo);
        
        return cgItems.map(({ item, details }) => ({
            item: {
                KpiActionItemId: item.ActionItemId,
                KpiId: item.ActionItemId,
                Title: item.Title,
                TargetId: serviceTreeId,
                AssignedTo: item.AssignedTo,
                DelegatedAssignedTo: '',
                SLAState: item.SlaState === '1' ? 'OutOfSla' as const : 'InSla' as const,
                OriginalDueDate: item.DueDate,
                CurrentDueDate: item.DueDate,
                URL: item.Url,
                CustomDimensions: item.PartC,
                S360Dimensions: {
                    ADOWorkItemHTMLUrl: item.PartC.cgWorkItemUrl ? [item.PartC.cgWorkItemUrl] : [],
                    ...item.PartC
                },
                LastUpdateTime: new Date().toISOString(),
                ExceptionCount: 0
            },
            details
        }));
    }

    /**
     * Get action item summary via Kusto
     */
    async getActionItemSummaryViaKusto(serviceTreeId: string, assignedTo?: string): Promise<{
        total: number;
        byType: Record<string, number>;
        componentGovernance: number;
        outOfSla: number;
    }> {
        if (!this.kustoService) {
            await this.initializeKusto();
        }
        
        if (!this.kustoService) {
            throw new Error('Failed to initialize Kusto service');
        }

        return this.kustoService.getActionItemSummary(serviceTreeId, assignedTo);
    }

    /**
     * Parse Component Governance URL to extract alert ID
     */
    parseComponentGovernanceUrl(url: string): { organization: string; project: string; repoId: string; alertId: string } | null {
        // URL format: https://dev.azure.com/{org}/{project}/_componentGovernance/{repoId}?alertId={alertId}
        const match = url.match(/dev\.azure\.com\/([^/]+)\/([^/]+)\/_componentGovernance\/(\d+)\?alertId=(\d+)/);
        if (match) {
            return {
                organization: match[1],
                project: match[2],
                repoId: match[3],
                alertId: match[4]
            };
        }
        return null;
    }

    /**
     * Parse ADO work item URL to extract org, project, and ID
     */
    parseWorkItemUrl(url: string): { organization: string; project: string; workItemId: string } | null {
        // URL formats:
        // https://dev.azure.com/{org}/{project}/_workitems/edit/{id}
        // https://{org}.visualstudio.com/{project}/_workitems/edit/{id}
        const devAzureMatch = url.match(/dev\.azure\.com\/([^/]+)\/([^/]+)\/_workitems\/edit\/(\d+)/);
        if (devAzureMatch) {
            return {
                organization: devAzureMatch[1],
                project: devAzureMatch[2],
                workItemId: devAzureMatch[3]
            };
        }

        const vsMatch = url.match(/([^.]+)\.visualstudio\.com\/([^/]+)\/_workitems\/edit\/(\d+)/);
        if (vsMatch) {
            return {
                organization: vsMatch[1],
                project: vsMatch[2],
                workItemId: vsMatch[3]
            };
        }

        return null;
    }

    /**
     * Fetch ADO Work Item details using Microsoft SSO authentication
     */
    async fetchWorkItem(organization: string, project: string, workItemId: string): Promise<ADOWorkItem | null> {
        // Use SetupWizard's Microsoft SSO authentication (same as PR review)
        const authHeader = await SetupWizard.getAuthHeader();
        if (!authHeader) {
            // Fall back to our own auth if SetupWizard not configured
            if (!this.adoToken) {
                const authenticated = await this.authenticateADO();
                if (!authenticated) {
                    console.error('[S360Service] Failed to authenticate with ADO');
                    throw new Error('Failed to authenticate with ADO. Please run /setup to configure Microsoft SSO.');
                }
            }
        }

        try {
            // Handle organization format - it may be just the org name or a full URL
            let baseUrl = organization;
            if (!organization.startsWith('https://')) {
                baseUrl = `https://dev.azure.com/${organization}`;
            }
            
            const apiUrl = `${baseUrl}/${project}/_apis/wit/workitems/${workItemId}?api-version=7.1&$expand=all`;
            console.log(`[S360Service] Fetching work item from: ${apiUrl}`);
            
            const response = await fetch(apiUrl, {
                headers: {
                    'Authorization': authHeader || `Bearer ${this.adoToken}`,
                    'Content-Type': 'application/json'
                }
            });

            if (!response.ok) {
                const errorText = await response.text().catch(() => 'No response body');
                console.error(`[S360Service] ADO Work Item API error: ${response.status} - ${errorText}`);
                console.error(`[S360Service] URL was: ${apiUrl}`);
                
                if (response.status === 401) {
                    console.error('[S360Service] Authentication failed - token may have expired');
                } else if (response.status === 404) {
                    console.error(`[S360Service] Work item ${workItemId} not found in ${organization}/${project}`);
                }
                
                return null;
            }

            const data = await response.json() as { id: number; fields: Record<string, any>; _links?: { html?: { href?: string } } };
            const fields = data.fields || {};
            
            console.log(`[S360Service] Successfully fetched work item ${workItemId}: ${fields['System.Title']}`);
            
            const workItem: ADOWorkItem = {
                id: data.id,
                title: fields['System.Title'] || '',
                description: fields['System.Description'] || '',
                acceptanceCriteria: fields['Microsoft.VSTS.Common.AcceptanceCriteria'] || '',
                reproSteps: fields['Microsoft.VSTS.TCM.ReproSteps'] || '',
                state: fields['System.State'] || '',
                assignedTo: fields['System.AssignedTo']?.displayName || '',
                tags: (fields['System.Tags'] || '').split(';').map((t: string) => t.trim()).filter(Boolean),
                url: data._links?.html?.href || ''
            };

            // Parse component details from work item fields
            this.parseComponentDetailsFromWorkItem(workItem);
            
            console.log(`[S360Service] Parsed component details - Name: ${workItem.componentName}, Version: ${workItem.currentVersion}, Target: ${workItem.targetVersion}`);

            return workItem;
        } catch (error) {
            console.error('Error fetching work item:', error);
            return null;
        }
    }

    /**
     * Parse component upgrade details from work item text fields
     */
    private parseComponentDetailsFromWorkItem(workItem: ADOWorkItem): void {
        const allText = `${workItem.title} ${workItem.description} ${workItem.acceptanceCriteria} ${workItem.reproSteps}`;
        
        // Pattern 1: Component Governance Alert format - "MVS-xxx in ComponentName 1.2.3"
        // Example: "[Component Governance Alert] - MVS-2025-vh3q-2cw7 in Microsoft.M365.Substrate.Sdk.DsApi 1.3.0. Severity: Critical"
        const cgAlertPattern = /in\s+([A-Za-z0-9._-]+)\s+(\d+\.\d+\.\d+(?:\.\d+)?)/i;
        let match = cgAlertPattern.exec(allText);
        if (match) {
            workItem.componentName = match[1];
            workItem.currentVersion = match[2];
            // For CG alerts, the version IS the vulnerable version to upgrade FROM
            console.log(`[S360Service] Parsed from CG Alert: ${workItem.componentName} @ ${workItem.currentVersion}`);
        }
        
        // Pattern 2: "Package X version Y.Y.Y to Z.Z.Z" or "Upgrade X from Y to Z"
        if (!workItem.componentName) {
            const upgradePattern = /(?:upgrade|update|bump)\s+([A-Za-z0-9._-]+)\s+(?:from\s+)?(?:version\s+)?(\d+\.\d+\.\d+(?:\.\d+)?)\s+(?:to|→|->)\s+(\d+\.\d+\.\d+(?:\.\d+)?)/gi;
            match = upgradePattern.exec(allText);
            if (match) {
                workItem.componentName = match[1];
                workItem.currentVersion = match[2];
                workItem.targetVersion = match[3];
            }
        }

        // Pattern 3: "PackageName" with version info separately
        if (!workItem.componentName) {
            const packagePattern = /(?:package|component|dependency):\s*([A-Za-z0-9._-]+)/gi;
            const pkgMatch = packagePattern.exec(allText);
            if (pkgMatch) {
                workItem.componentName = pkgMatch[1];
            }
        }

        // Pattern 4: versions "1.2.3 → 4.5.6" or "1.2.3 to 4.5.6"
        if (!workItem.targetVersion) {
            const versionPattern = /(\d+\.\d+\.\d+(?:\.\d+)?)\s*(?:→|->|to)\s+(\d+\.\d+\.\d+(?:\.\d+)?)/gi;
            const verMatch = versionPattern.exec(allText);
            if (verMatch) {
                if (!workItem.currentVersion) {
                    workItem.currentVersion = verMatch[1];
                }
                workItem.targetVersion = verMatch[2];
            }
        }

        // Pattern for file paths: ".csproj" files
        const filePattern = /([^\s"'<>]+\.csproj)/gi;
        const files: string[] = [];
        let fileMatch;
        while ((fileMatch = filePattern.exec(allText)) !== null) {
            if (!files.includes(fileMatch[1])) {
                files.push(fileMatch[1]);
            }
        }
        if (files.length > 0) {
            workItem.affectedFiles = files;
        }
    }

    /**
     * Parse component name and version from cgComponent field
     * Format: "microsoft.m365.substrate.sdk.dsapi 1.3.0 -NuGet"
     */
    parseComponentFromCgComponent(cgComponent: string): { name: string; version: string } | null {
        if (!cgComponent) {
            return null;
        }
        
        // Format: "package.name version -Type" or "package.name version"
        // Example: "microsoft.m365.substrate.sdk.dsapi 1.3.0 -NuGet"
        const match = cgComponent.match(/^([A-Za-z0-9._-]+)\s+(\d+\.\d+\.\d+(?:\.\d+)?)(?:\s+-\w+)?$/i);
        if (match) {
            return {
                name: match[1],
                version: match[2]
            };
        }
        
        // Try without version type suffix
        const simpleMatch = cgComponent.match(/^([A-Za-z0-9._-]+)\s+(\d+\.\d+\.\d+(?:\.\d+)?)/i);
        if (simpleMatch) {
            return {
                name: simpleMatch[1],
                version: simpleMatch[2]
            };
        }
        
        return null;
    }

    /**
     * Classify S360 item type based on title and URL
     */
    classifyItemType(item: S360ActionItem): 'component-governance' | 'attestation' | 'config' | 'deployment' | 'other' {
        const titleLower = item.Title.toLowerCase();
        const url = item.URL.toLowerCase();

        if (titleLower.startsWith('mvs-') || url.includes('_componentgovernance')) {
            return 'component-governance';
        }
        if (titleLower.includes('attestation') || titleLower.includes('requires attestation')) {
            return 'attestation';
        }
        if (titleLower.includes('disable local auth') || titleLower.includes('nsg') || 
            titleLower.includes('ns2.2') || titleLower.includes('network security') ||
            titleLower.includes('access control') || titleLower.includes('tag ') ||
            titleLower.includes('geneva access') || titleLower.includes('storage') ||
            titleLower.includes('keyvault')) {
            return 'config';
        }
        if (titleLower.includes('redeploy') || titleLower.includes('container image') ||
            titleLower.includes('default outbound')) {
            return 'deployment';
        }
        return 'other';
    }

    /**
     * Enrich S360 items with ADO work item details
     */
    async enrichS360Items(items: S360ActionItem[], progressCallback?: (msg: string) => void): Promise<EnrichedS360Item[]> {
        const enrichedItems: EnrichedS360Item[] = [];

        for (let i = 0; i < items.length; i++) {
            const item = items[i];
            const itemType = this.classifyItemType(item);
            const requiresCodeFix = itemType === 'component-governance';

            progressCallback?.(`Processing item ${i + 1}/${items.length}: ${item.Title}`);

            const enrichedItem: EnrichedS360Item = {
                s360Item: item,
                itemType,
                requiresCodeFix
            };

            // Parse alert ID from URL for component governance items
            if (requiresCodeFix) {
                const cgInfo = this.parseComponentGovernanceUrl(item.URL);
                if (cgInfo) {
                    enrichedItem.alertId = cgInfo.alertId;
                }

                // Try to get component details from S360Dimensions.cgComponent
                // Format: "microsoft.m365.substrate.sdk.dsapi 1.3.0 -NuGet"
                const cgComponent = item.S360Dimensions?.cgComponent || item.CustomDimensions?.cgComponent;
                if (cgComponent) {
                    const parsed = this.parseComponentFromCgComponent(cgComponent);
                    if (parsed) {
                        enrichedItem.componentName = parsed.name;
                        enrichedItem.currentVersion = parsed.version;
                        console.log(`[S360Service] Parsed from cgComponent: ${parsed.name} @ ${parsed.version}`);
                    }
                }

                // Try to get work item from S360Dimensions
                const workItemUrls = item.S360Dimensions?.ADOWorkItemHTMLUrl || [];
                if (workItemUrls.length > 0) {
                    const wiInfo = this.parseWorkItemUrl(workItemUrls[0]);
                    if (wiInfo) {
                        progressCallback?.(`  Fetching ADO Work Item ${wiInfo.workItemId}...`);
                        const workItem = await this.fetchWorkItem(wiInfo.organization, wiInfo.project, wiInfo.workItemId);
                        if (workItem) {
                            enrichedItem.adoWorkItem = workItem;
                            // Only overwrite if work item has better details
                            if (workItem.componentName) {
                                enrichedItem.componentName = workItem.componentName;
                            }
                            if (workItem.currentVersion) {
                                enrichedItem.currentVersion = workItem.currentVersion;
                            }
                            if (workItem.targetVersion) {
                                enrichedItem.targetVersion = workItem.targetVersion;
                            }
                            if (workItem.affectedFiles && workItem.affectedFiles.length > 0) {
                                enrichedItem.affectedFiles = workItem.affectedFiles;
                            }
                        }
                    }
                }
            }

            enrichedItems.push(enrichedItem);
        }

        return enrichedItems;
    }

    /**
     * Get only code-fixable items with complete details
     */
    async getCodeFixableItems(serviceTreeId: string, progressCallback?: (msg: string) => void): Promise<EnrichedS360Item[]> {
        progressCallback?.('Fetching S360 items...');
        const items = await this.fetchS360Items(serviceTreeId);
        
        progressCallback?.(`Found ${items.length} S360 items. Analyzing...`);
        const enrichedItems = await this.enrichS360Items(items, progressCallback);
        
        return enrichedItems.filter(item => item.requiresCodeFix);
    }

    /**
     * Format items for display in markdown
     */
    formatItemsAsMarkdown(items: EnrichedS360Item[]): string {
        let md = '## S360 Action Items Analysis\n\n';
        
        // Summary by type
        const byType: Record<string, EnrichedS360Item[]> = {};
        for (const item of items) {
            if (!byType[item.itemType]) {
                byType[item.itemType] = [];
            }
            byType[item.itemType].push(item);
        }

        md += '### Summary\n\n';
        md += '| Type | Count | Requires Code Fix |\n';
        md += '|------|-------|-------------------|\n';
        for (const [type, typeItems] of Object.entries(byType)) {
            const codeFix = typeItems.filter(i => i.requiresCodeFix).length;
            md += `| ${type} | ${typeItems.length} | ${codeFix} |\n`;
        }
        md += '\n';

        // Code-fixable items detail
        const codeFixItems = items.filter(i => i.requiresCodeFix);
        if (codeFixItems.length > 0) {
            md += '### Code-Fixable Items (Component Governance)\n\n';
            md += '| # | Alert ID | Component | Version | SLA | ADO Work Item |\n';
            md += '|---|----------|-----------|---------|-----|---------------|\n';
            
            let i = 1;
            for (const item of codeFixItems) {
                const component = item.componentName || '(fetch from ADO)';
                const version = item.currentVersion && item.targetVersion 
                    ? `${item.currentVersion} → ${item.targetVersion}` 
                    : '(see work item)';
                const workItemLink = item.adoWorkItem 
                    ? `[#${item.adoWorkItem.id}](${item.adoWorkItem.url})` 
                    : 'N/A';
                md += `| ${i++} | ${item.s360Item.Title} | ${component} | ${version} | ${item.s360Item.SLAState} | ${workItemLink} |\n`;
            }
            md += '\n';
        }

        return md;
    }

    /**
     * Dispose service resources
     */
    dispose(): void {
        if (this.kustoService) {
            this.kustoService.dispose();
            this.kustoService = null;
        }
    }
}

/**
 * Create S360 service instance
 */
export function createS360Service(context: vscode.ExtensionContext): S360Service {
    return new S360Service(context);
}

// Re-export Kusto types for convenience
export { KustoService, createKustoService, KustoS360ActionItem, ComponentGovernanceDetails } from './kustoService';
