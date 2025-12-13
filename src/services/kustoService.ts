import * as vscode from 'vscode';

/**
 * S360 Action Item from Kusto query result
 */
export interface KustoS360ActionItem {
    ActionItemId: string;
    Title: string;
    AssignedTo: string;
    SlaState: string | null;
    DueDate: string | null;
    Url: string;
    ClassificationType: string | null;
    Severity: string | null;
    PartC: Record<string, any>;  // Parsed S360_PartC JSON
}

/**
 * Parsed Component Governance details from S360_PartC
 */
export interface ComponentGovernanceDetails {
    alertId: string;
    repoName: string;
    repoId: string;
    projectId: string;
    organization: string;
    branch: string;
    component: string;
    componentType: string;
    severity: string;
    path: string;
    workItemId?: string;
    workItemUrl?: string;
    fixInIdeUrl?: string;
    titleUrl?: string;
}

// Dynamic import types
type KustoClientType = any;

/**
 * Kusto Service for direct S360 database queries
 * Provides full control over S360 data access without MCP dependency
 */
export class KustoService {
    private client: KustoClientType | null = null;
    private readonly clusterUri = 'https://s360prodro.kusto.windows.net';
    private readonly database = 'service360db';
    private kustoModule: any = null;
    private identityModule: any = null;

    constructor(private context: vscode.ExtensionContext) {}

    /**
     * Dynamically import ESM modules
     */
    private async importModules(): Promise<boolean> {
        try {
            // Dynamic import for ESM compatibility
            this.kustoModule = await import('azure-kusto-data');
            this.identityModule = await import('@azure/identity');
            return true;
        } catch (error) {
            console.error('Failed to import Kusto modules:', error);
            return false;
        }
    }

    /**
     * Initialize Kusto client with Azure authentication
     */
    async initialize(): Promise<boolean> {
        try {
            // Import modules first
            if (!this.kustoModule) {
                const imported = await this.importModules();
                if (!imported) {
                    return false;
                }
            }

            const { Client: KustoClient, KustoConnectionStringBuilder } = this.kustoModule;
            const { ChainedTokenCredential, AzureCliCredential, VisualStudioCodeCredential } = this.identityModule;

            // Use VS Code credential first, then fall back to Azure CLI
            const credential = new ChainedTokenCredential(
                new VisualStudioCodeCredential(),
                new AzureCliCredential()
            );

            const kcsb = KustoConnectionStringBuilder.withTokenCredential(
                this.clusterUri,
                credential
            );

            this.client = new KustoClient(kcsb);
            
            // Test connection with simple query
            await this.client.execute(this.database, '.show database schema | take 1');
            
            return true;
        } catch (error) {
            console.error('Failed to initialize Kusto client:', error);
            
            // Try alternative: Az Login Identity
            try {
                if (this.kustoModule) {
                    const { Client: KustoClient, KustoConnectionStringBuilder } = this.kustoModule;
                    const kcsb = KustoConnectionStringBuilder.withAzLoginIdentity(this.clusterUri);
                    this.client = new KustoClient(kcsb);
                    await this.client.execute(this.database, '.show database schema | take 1');
                    return true;
                }
            } catch (fallbackError) {
                console.error('Fallback Kusto auth also failed:', fallbackError);
            }
            return false;
        }
    }

    /**
     * Ensure client is initialized
     */
    private async ensureClient(): Promise<KustoClientType> {
        if (!this.client) {
            const success = await this.initialize();
            if (!success || !this.client) {
                throw new Error('Failed to initialize Kusto client. Please ensure you are logged in via Azure CLI or VS Code.');
            }
        }
        return this.client;
    }

    /**
     * Execute a raw KQL query
     */
    async executeQuery<T = Record<string, any>>(query: string): Promise<T[]> {
        const client = await this.ensureClient();
        
        const response = await client.execute(this.database, query);
        const primaryResult = response.primaryResults[0];
        
        if (!primaryResult) {
            return [];
        }

        // Convert to array of objects
        const results: T[] = [];
        const columns = primaryResult.columns;
        
        for (const row of primaryResult.rows()) {
            const obj: Record<string, any> = {};
            for (let i = 0; i < columns.length; i++) {
                const col = columns[i];
                if (col && col.name) {
                    obj[col.name] = row[col.name];
                }
            }
            results.push(obj as T);
        }
        
        return results;
    }

    /**
     * Fetch S360 action items for a service tree ID and optional assignee
     */
    async fetchS360Items(
        serviceTreeId: string, 
        assignedTo?: string,
        limit: number = 100
    ): Promise<KustoS360ActionItem[]> {
        // Build KQL query for S360ActionItemExpandedHistoricalSnapshot
        let query = `
S360ActionItemExpandedHistoricalSnapshot
| where S360_ServiceId == "${serviceTreeId}"`;

        if (assignedTo) {
            query += `
| where S360_AssignedTo has "${assignedTo}"`;
        }

        query += `
| summarize arg_max(S360_SnapshotDateTime, *) by S360_ActionItemId
| project 
    ActionItemId = S360_ActionItemId,
    Title = ['title'],
    AssignedTo = S360_AssignedTo,
    SlaState = tostring(S360_OutOfSla),
    DueDate = dueDate,
    Url = url,
    ClassificationType = classificationType,
    Severity = severity,
    PartC = S360_PartC
| take ${limit}`;

        const results = await this.executeQuery<{
            ActionItemId: string;
            Title: string;
            AssignedTo: string;
            SlaState: string | null;
            DueDate: string | null;
            Url: string;
            ClassificationType: string | null;
            Severity: string | null;
            PartC: string;
        }>(query);

        // Parse PartC JSON
        return results.map(row => ({
            ...row,
            PartC: this.parsePartC(row.PartC)
        }));
    }

    /**
     * Fetch only Component Governance (MVS) items
     */
    async fetchComponentGovernanceItems(
        serviceTreeId: string,
        assignedTo?: string
    ): Promise<{ item: KustoS360ActionItem; details: ComponentGovernanceDetails }[]> {
        let query = `
S360ActionItemExpandedHistoricalSnapshot
| where S360_ServiceId == "${serviceTreeId}"`;

        if (assignedTo) {
            query += `
| where S360_AssignedTo has "${assignedTo}"`;
        }

        query += `
| where ['title'] startswith "MVS-" or url has "_componentGovernance"
| summarize arg_max(S360_SnapshotDateTime, *) by S360_ActionItemId
| project 
    ActionItemId = S360_ActionItemId,
    Title = ['title'],
    AssignedTo = S360_AssignedTo,
    SlaState = tostring(S360_OutOfSla),
    DueDate = dueDate,
    Url = url,
    ClassificationType = classificationType,
    Severity = severity,
    PartC = S360_PartC
| take 100`;

        const results = await this.executeQuery<{
            ActionItemId: string;
            Title: string;
            AssignedTo: string;
            SlaState: string | null;
            DueDate: string | null;
            Url: string;
            ClassificationType: string | null;
            Severity: string | null;
            PartC: string;
        }>(query);

        const items: { item: KustoS360ActionItem; details: ComponentGovernanceDetails }[] = [];

        for (const row of results) {
            const partC = this.parsePartC(row.PartC);
            const details = this.parseComponentGovernanceFromPartC(partC);
            
            if (details) {
                items.push({
                    item: {
                        ...row,
                        PartC: partC
                    },
                    details
                });
            }
        }

        return items;
    }

    /**
     * Get summary of action items by type
     */
    async getActionItemSummary(serviceTreeId: string, assignedTo?: string): Promise<{
        total: number;
        byType: Record<string, number>;
        componentGovernance: number;
        outOfSla: number;
    }> {
        let query = `
S360ActionItemExpandedHistoricalSnapshot
| where S360_ServiceId == "${serviceTreeId}"`;

        if (assignedTo) {
            query += `
| where S360_AssignedTo has "${assignedTo}"`;
        }

        query += `
| summarize arg_max(S360_SnapshotDateTime, *) by S360_ActionItemId
| summarize 
    Total = count(),
    ComponentGovernance = countif(['title'] startswith "MVS-" or url has "_componentGovernance"),
    OutOfSla = countif(S360_OutOfSla == 1),
    Attestation = countif(['title'] has "attestation"),
    LocalAuth = countif(['title'] has "local auth"),
    Config = countif(['title'] has "keyvault" or ['title'] has "nsg" or ['title'] has "geneva"),
    Deployment = countif(['title'] has "redeploy" or ['title'] has "container")`;

        const results = await this.executeQuery<{
            Total: number;
            ComponentGovernance: number;
            OutOfSla: number;
            Attestation: number;
            LocalAuth: number;
            Config: number;
            Deployment: number;
        }>(query);

        if (results.length === 0) {
            return {
                total: 0,
                byType: {},
                componentGovernance: 0,
                outOfSla: 0
            };
        }

        const summary = results[0];
        return {
            total: summary.Total,
            byType: {
                'component-governance': summary.ComponentGovernance,
                'attestation': summary.Attestation,
                'local-auth': summary.LocalAuth,
                'config': summary.Config,
                'deployment': summary.Deployment,
                'other': summary.Total - summary.ComponentGovernance - summary.Attestation - 
                         summary.LocalAuth - summary.Config - summary.Deployment
            },
            componentGovernance: summary.ComponentGovernance,
            outOfSla: summary.OutOfSla
        };
    }

    /**
     * Parse S360_PartC JSON string
     */
    private parsePartC(partC: string | null | undefined): Record<string, any> {
        if (!partC) {
            return {};
        }
        try {
            return JSON.parse(partC);
        } catch {
            return {};
        }
    }

    /**
     * Parse Component Governance details from PartC
     */
    private parseComponentGovernanceFromPartC(partC: Record<string, any>): ComponentGovernanceDetails | null {
        // Check if this is a Component Governance item
        if (!partC.cgRepoName && !partC.cgAlertId) {
            return null;
        }

        return {
            alertId: partC.cgAlertId || '',
            repoName: partC.cgRepoName || '',
            repoId: partC.cgRepoId || '',
            projectId: partC.cgProjectId || '',
            organization: partC.cgOrganizationName || '',
            branch: partC.cgBranches || 'main',
            component: partC.cgComponent || partC.cgComponentType || '',
            componentType: partC.cgComponentType || '',
            severity: partC.cgSeverity || '',
            path: partC.cgPath || '',
            workItemId: partC.cgWorkItemLinkText || '',
            workItemUrl: partC.cgWorkItemUrl || '',
            fixInIdeUrl: partC.cgReviewUrl || '',
            titleUrl: partC.cgTitleUrl || ''
        };
    }

    /**
     * Format items for markdown display
     */
    formatItemsAsMarkdown(
        items: KustoS360ActionItem[],
        cgItems: { item: KustoS360ActionItem; details: ComponentGovernanceDetails }[]
    ): string {
        let md = '## S360 Action Items (from Kusto)\n\n';

        // Summary
        md += `**Total Items:** ${items.length}\n`;
        md += `**Component Governance (Code Fix Required):** ${cgItems.length}\n\n`;

        // Component Governance details
        if (cgItems.length > 0) {
            md += '### Component Governance Items\n\n';
            md += '| # | Title | Component | Path | Severity | ADO |\n';
            md += '|---|-------|-----------|------|----------|-----|\n';

            let i = 1;
            for (const { item, details } of cgItems) {
                const component = details.component.split(' ')[0] || 'N/A';
                const path = details.path || 'N/A';
                const severity = details.severity || item.Severity || 'N/A';
                const ado = details.workItemId 
                    ? `[#${details.workItemId}](${details.workItemUrl})` 
                    : 'N/A';
                md += `| ${i++} | ${item.Title} | \`${component}\` | \`${path}\` | ${severity} | ${ado} |\n`;
            }
            md += '\n';
        }

        // All items list
        md += '### All Action Items\n\n';
        md += '| # | Title | Due Date | SLA | Type |\n';
        md += '|---|-------|----------|-----|------|\n';

        let j = 1;
        for (const item of items) {
            const dueDate = item.DueDate ? new Date(item.DueDate).toLocaleDateString() : 'N/A';
            const sla = item.SlaState === '1' ? '❌ Out of SLA' : '✅ In SLA';
            const type = item.Title.startsWith('MVS-') ? 'CG' : 
                         item.Title.toLowerCase().includes('attestation') ? 'Attestation' :
                         item.Title.toLowerCase().includes('auth') ? 'Auth' : 'Other';
            md += `| ${j++} | ${item.Title} | ${dueDate} | ${sla} | ${type} |\n`;
        }

        return md;
    }

    /**
     * Dispose client resources
     */
    dispose(): void {
        // KustoClient may not have a dispose method in all versions
        if (this.client && typeof this.client.close === 'function') {
            this.client.close();
        }
        this.client = null;
    }
}

/**
 * Create KustoService instance
 */
export function createKustoService(context: vscode.ExtensionContext): KustoService {
    return new KustoService(context);
}
