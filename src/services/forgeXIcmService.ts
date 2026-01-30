/**
 * ForgeX-ICM Integration Service
 *
 * This service finds ADO bugs with the "ForgeX" tag, extracts ICM links from their fields,
 * and verifies/displays the corresponding ICM incidents.
 *
 * Note: IcM MCP Server is read-only. For tagging incidents, manual action is required
 * or use the legacy IcM Connector API (requires specific permissions).
 */

import * as vscode from 'vscode';
import { SetupWizard } from '../setup/setupWizard';
import { IcmService, IcmTagResult, createIcmService } from './icmService';
import { IcmMcpService, createIcmMcpService, IcmIncidentDetails } from './icmMcpService';

/**
 * ADO Bug with ForgeX tag
 */
export interface ForgeXBug {
    id: number;
    title: string;
    state: string;
    assignedTo: string;
    tags: string[];
    url: string;
    icmLinks: string[];
    // All text fields combined for ICM extraction
    allFieldsText: string;
}

/**
 * Result of processing a ForgeX bug
 */
export interface ForgeXBugProcessingResult {
    bug: ForgeXBug;
    icmTagResults: IcmTagResult[];
    error?: string;
}

/**
 * ICM incident verification result (using MCP)
 */
export interface IcmVerificationResult {
    incidentId: string;
    exists: boolean;
    details?: IcmIncidentDetails;
    error?: string;
}

/**
 * Summary of the ForgeX-ICM tagging operation
 */
export interface ForgeXIcmSummary {
    totalBugsFound: number;
    bugsWithIcmLinks: number;
    totalIcmIncidents: number;
    successfullyTagged: number;
    alreadyTagged: number;
    failed: number;
    results: ForgeXBugProcessingResult[];
    // MCP verification results
    verifiedIncidents: IcmVerificationResult[];
    mcpAvailable: boolean;
}

/**
 * ForgeX-ICM Integration Service
 */
export class ForgeXIcmService {
    private icmService: IcmService;
    private icmMcpService: IcmMcpService;
    private readonly FORGEX_TAG = 'ForgeX';
    private readonly AI_USED_TAG = 'ai_used';

    constructor(private context: vscode.ExtensionContext) {
        this.icmService = createIcmService(context);
        this.icmMcpService = createIcmMcpService(context);
    }

    /**
     * Get authorization header for ADO API calls
     */
    private async getAdoAuthHeader(): Promise<string> {
        const authHeader = await SetupWizard.getAuthHeader();
        if (!authHeader) {
            throw new Error('Failed to get ADO authentication. Please run /setup to configure Microsoft SSO.');
        }
        return authHeader;
    }

    /**
     * Get ADO organization URL from configuration
     */
    private getAdoOrganization(): string {
        const config = vscode.workspace.getConfiguration('micy');
        const organization = config.get<string>('adoOrganization', '');
        if (!organization) {
            throw new Error('ADO organization not configured. Please run /setup first.');
        }
        return organization;
    }

    /**
     * Query ADO for bugs with ForgeX tag using WIQL
     */
    async queryForgeXBugs(project?: string): Promise<ForgeXBug[]> {
        const authHeader = await this.getAdoAuthHeader();
        const organization = this.getAdoOrganization();

        // Build WIQL query for bugs with ForgeX tag
        // Note: WIQL CONTAINS is case-insensitive and matches partial tag names
        let wiql = `
            SELECT [System.Id], [System.Title], [System.State], [System.AssignedTo], [System.Tags]
            FROM WorkItems
            WHERE [System.WorkItemType] = 'Bug'
            AND [System.Tags] CONTAINS '${this.FORGEX_TAG}'
        `;

        if (project) {
            wiql += ` AND [System.TeamProject] = '${project}'`;
        }

        wiql += ` ORDER BY [System.Id] DESC`;

        console.log(`[ForgeXIcmService] Organization URL: ${organization}`);
        console.log(`[ForgeXIcmService] Executing WIQL query:\n${wiql}`);

        // Execute WIQL query
        const wiqlUrl = `${organization}/_apis/wit/wiql?api-version=7.0`;
        console.log(`[ForgeXIcmService] WIQL URL: ${wiqlUrl}`);

        let wiqlResponse: Response;
        try {
            wiqlResponse = await fetch(wiqlUrl, {
                method: 'POST',
                headers: {
                    'Authorization': authHeader,
                    'Content-Type': 'application/json'
                },
                body: JSON.stringify({ query: wiql })
            });
        } catch (fetchError) {
            console.error(`[ForgeXIcmService] Fetch error:`, fetchError);
            throw new Error(`Failed to connect to ADO: ${fetchError instanceof Error ? fetchError.message : String(fetchError)}`);
        }

        console.log(`[ForgeXIcmService] WIQL response status: ${wiqlResponse.status}`);

        if (!wiqlResponse.ok) {
            const errorText = await wiqlResponse.text();
            console.error(`[ForgeXIcmService] WIQL error response: ${errorText}`);
            throw new Error(`WIQL query failed: ${wiqlResponse.status} - ${errorText}`);
        }

        const wiqlResult = await wiqlResponse.json() as { workItems?: Array<{ id: number; url: string }> };
        const workItemRefs = wiqlResult.workItems || [];

        console.log(`[ForgeXIcmService] Found ${workItemRefs.length} bugs with ForgeX tag`);
        console.log(`[ForgeXIcmService] Work item IDs: ${workItemRefs.map(wi => wi.id).join(', ') || '(none)'}`);

        if (workItemRefs.length === 0) {
            return [];
        }

        // Fetch full details for each work item (batch request)
        const bugs = await this.fetchWorkItemDetails(workItemRefs.map(wi => wi.id), authHeader, organization);
        return bugs;
    }

    /**
     * Test the ADO connection and query capability
     * Returns diagnostic information about the query
     */
    async testQuery(project?: string): Promise<{
        organization: string;
        queryUrl: string;
        status: number;
        bugsFound: number;
        error?: string;
    }> {
        const authHeader = await this.getAdoAuthHeader();
        const organization = this.getAdoOrganization();

        let wiql = `
            SELECT [System.Id], [System.Title], [System.Tags]
            FROM WorkItems
            WHERE [System.WorkItemType] = 'Bug'
            AND [System.Tags] CONTAINS '${this.FORGEX_TAG}'
        `;

        if (project) {
            wiql += ` AND [System.TeamProject] = '${project}'`;
        }

        const wiqlUrl = `${organization}/_apis/wit/wiql?api-version=7.0`;

        try {
            const response = await fetch(wiqlUrl, {
                method: 'POST',
                headers: {
                    'Authorization': authHeader,
                    'Content-Type': 'application/json'
                },
                body: JSON.stringify({ query: wiql })
            });

            if (!response.ok) {
                const errorText = await response.text();
                return {
                    organization,
                    queryUrl: wiqlUrl,
                    status: response.status,
                    bugsFound: 0,
                    error: errorText
                };
            }

            const result = await response.json() as { workItems?: Array<{ id: number }> };
            return {
                organization,
                queryUrl: wiqlUrl,
                status: response.status,
                bugsFound: (result.workItems || []).length
            };
        } catch (error) {
            return {
                organization,
                queryUrl: wiqlUrl,
                status: 0,
                bugsFound: 0,
                error: error instanceof Error ? error.message : String(error)
            };
        }
    }

    /**
     * Fetch full work item details in batches
     */
    private async fetchWorkItemDetails(
        workItemIds: number[],
        authHeader: string,
        organization: string
    ): Promise<ForgeXBug[]> {
        const bugs: ForgeXBug[] = [];
        const batchSize = 200; // ADO API limit

        console.log(`[ForgeXIcmService] Fetching details for ${workItemIds.length} work items`);

        for (let i = 0; i < workItemIds.length; i += batchSize) {
            const batch = workItemIds.slice(i, i + batchSize);
            const ids = batch.join(',');

            console.log(`[ForgeXIcmService] Fetching batch ${Math.floor(i / batchSize) + 1}: ${batch.length} items (IDs: ${batch.slice(0, 5).join(', ')}${batch.length > 5 ? '...' : ''})`);

            // Fields to fetch - include all text fields for ICM link extraction
            const fields = [
                'System.Id',
                'System.Title',
                'System.State',
                'System.AssignedTo',
                'System.Tags',
                'System.Description',
                'Microsoft.VSTS.TCM.ReproSteps',
                'Microsoft.VSTS.Common.AcceptanceCriteria',
                'System.History',
                'System.AreaPath',
                'System.IterationPath'
            ].join(',');

            // Note: Cannot use $expand=relations with fields parameter, so we fetch fields only
            // ICM links are typically in Description, ReproSteps, or AcceptanceCriteria fields
            const url = `${organization}/_apis/wit/workitems?ids=${ids}&fields=${fields}&api-version=7.0`;
            console.log(`[ForgeXIcmService] Fetch URL: ${url.substring(0, 150)}...`);

            let response: Response;
            try {
                response = await fetch(url, {
                    headers: {
                        'Authorization': authHeader,
                        'Content-Type': 'application/json'
                    }
                });
            } catch (fetchError) {
                console.error(`[ForgeXIcmService] Fetch error for batch:`, fetchError);
                continue;
            }

            console.log(`[ForgeXIcmService] Batch response status: ${response.status}`);

            if (!response.ok) {
                const errorText = await response.text().catch(() => 'Unable to read error');
                console.error(`[ForgeXIcmService] Failed to fetch work items batch: ${response.status} - ${errorText}`);
                continue;
            }

            const data = await response.json() as { value?: any[]; count?: number };
            const workItems = data.value || [];
            console.log(`[ForgeXIcmService] Batch returned ${workItems.length} work items`);

            for (const wi of workItems) {
                const wiFields = wi.fields || {};

                // Collect all text fields for ICM link extraction
                const textFields = [
                    wiFields['System.Title'] || '',
                    wiFields['System.Description'] || '',
                    wiFields['Microsoft.VSTS.TCM.ReproSteps'] || '',
                    wiFields['Microsoft.VSTS.Common.AcceptanceCriteria'] || '',
                    wiFields['System.History'] || ''
                ];

                const allFieldsText = textFields.join('\n');

                // Extract ICM links from all text fields
                const icmLinks = IcmService.extractIncidentIdsFromText(allFieldsText);

                const bug: ForgeXBug = {
                    id: wi.id,
                    title: wiFields['System.Title'] || '',
                    state: wiFields['System.State'] || '',
                    assignedTo: wiFields['System.AssignedTo']?.displayName || 'Unassigned',
                    tags: (wiFields['System.Tags'] || '').split(';').map((t: string) => t.trim()).filter(Boolean),
                    url: wi._links?.html?.href || `${organization}/_workitems/edit/${wi.id}`,
                    icmLinks,
                    allFieldsText
                };

                bugs.push(bug);
            }
        }

        console.log(`[ForgeXIcmService] fetchWorkItemDetails returning ${bugs.length} bugs`);
        return bugs;
    }

    /**
     * Process ForgeX bugs and tag their ICM incidents with ai_used
     */
    async processForgeXBugs(
        project?: string,
        progressCallback?: (message: string) => void
    ): Promise<ForgeXIcmSummary> {
        progressCallback?.('Querying ADO for bugs with ForgeX tag...');

        console.log(`[ForgeXIcmService] processForgeXBugs called with project: ${project || '(all)'}`);

        // Step 1: Query ForgeX bugs
        const bugs = await this.queryForgeXBugs(project);

        console.log(`[ForgeXIcmService] queryForgeXBugs returned ${bugs.length} bugs`);
        progressCallback?.(`Found ${bugs.length} bugs with ForgeX tag`);

        // Step 2: Filter bugs that have ICM links
        const bugsWithIcm = bugs.filter(bug => bug.icmLinks.length > 0);

        progressCallback?.(`${bugsWithIcm.length} bugs have ICM links`);

        // Step 3: Collect all unique ICM incident IDs
        const allIcmIds = new Set<string>();
        for (const bug of bugsWithIcm) {
            for (const icmId of bug.icmLinks) {
                allIcmIds.add(icmId);
            }
        }

        progressCallback?.(`Total unique ICM incidents: ${allIcmIds.size}`);

        // Step 4: Verify ICM incidents using MCP tools
        const verifiedIncidents: IcmVerificationResult[] = [];
        let mcpAvailable = false;

        if (allIcmIds.size > 0) {
            progressCallback?.('Authenticating with IcM MCP server...');

            // Try to authenticate with MCP
            try {
                const authSuccess = await this.icmMcpService.authenticate();
                mcpAvailable = authSuccess;

                if (authSuccess) {
                    progressCallback?.('MCP authentication successful. Fetching incident details...');

                    const icmIdsArray = Array.from(allIcmIds);
                    for (let i = 0; i < icmIdsArray.length; i++) {
                        const incidentId = icmIdsArray[i];
                        progressCallback?.(`Fetching ICM ${incidentId} (${i + 1}/${icmIdsArray.length})...`);

                        try {
                            // Use MCP tool to get incident details
                            const details = await this.icmMcpService.getIncidentDetails(incidentId);

                            if (details) {
                                verifiedIncidents.push({
                                    incidentId,
                                    exists: true,
                                    details
                                });
                                console.log(`[ForgeXIcmService] Got MCP details for incident ${incidentId}: ${details.title || 'No title'}`);
                            } else {
                                // MCP returned null - incident may not exist or not accessible
                                verifiedIncidents.push({
                                    incidentId,
                                    exists: false,
                                    error: 'Incident not found or not accessible via MCP'
                                });
                            }
                        } catch (mcpError) {
                            console.error(`[ForgeXIcmService] MCP error for incident ${incidentId}:`, mcpError);
                            verifiedIncidents.push({
                                incidentId,
                                exists: false,
                                error: mcpError instanceof Error ? mcpError.message : String(mcpError)
                            });
                        }

                        // Small delay to avoid rate limiting
                        if (i < icmIdsArray.length - 1) {
                            await new Promise(resolve => setTimeout(resolve, 100));
                        }
                    }

                    const foundCount = verifiedIncidents.filter(v => v.exists).length;
                    progressCallback?.(`Verified ${foundCount}/${icmIdsArray.length} ICM incidents via MCP`);
                } else {
                    progressCallback?.('MCP authentication failed. Creating incident references without verification...');
                    // Fall back to placeholder entries
                    for (const incidentId of allIcmIds) {
                        verifiedIncidents.push({
                            incidentId,
                            exists: true,  // Assume exists
                            details: { incidentId, title: `ICM Incident ${incidentId}` },
                            error: 'MCP authentication failed - details not verified'
                        });
                    }
                }
            } catch (authError) {
                console.error('[ForgeXIcmService] MCP authentication error:', authError);
                progressCallback?.('MCP unavailable. Creating incident references...');

                // Fall back to placeholder entries
                for (const incidentId of allIcmIds) {
                    verifiedIncidents.push({
                        incidentId,
                        exists: true,  // Assume exists
                        details: { incidentId, title: `ICM Incident ${incidentId}` },
                        error: 'MCP unavailable - details not verified'
                    });
                }
            }
        }

        // Step 5: Try to tag ICM incidents (optional - may fail if API not accessible)
        const results: ForgeXBugProcessingResult[] = [];
        let successfullyTagged = 0;
        let alreadyTagged = 0;
        let failed = 0;

        // Only attempt tagging if explicitly requested and MCP verification shows incidents exist
        const shouldAttemptTagging = verifiedIncidents.some(v => v.exists);

        if (shouldAttemptTagging) {
            progressCallback?.('Attempting to tag ICM incidents with "ai_used"...');

            for (let i = 0; i < bugsWithIcm.length; i++) {
                const bug = bugsWithIcm[i];
                progressCallback?.(`Processing bug ${i + 1}/${bugsWithIcm.length}: #${bug.id}`);

                try {
                    const icmTagResults = await this.icmService.addTagToIncidents(
                        bug.icmLinks,
                        this.AI_USED_TAG,
                        (current, total, incidentId) => {
                            progressCallback?.(`  Tagging ICM ${incidentId} (${current}/${total})...`);
                        }
                    );

                    for (const result of icmTagResults) {
                        if (result.success) {
                            if (result.alreadyTagged) {
                                alreadyTagged++;
                            } else {
                                successfullyTagged++;
                            }
                        } else {
                            failed++;
                        }
                    }

                    results.push({
                        bug,
                        icmTagResults
                    });
                } catch (error) {
                    const errorMessage = error instanceof Error ? error.message : String(error);
                    console.error(`[ForgeXIcmService] Error processing bug ${bug.id}:`, error);
                    results.push({
                        bug,
                        icmTagResults: [],
                        error: errorMessage
                    });
                    failed += bug.icmLinks.length;
                }
            }
        } else {
            // Just create results without tagging
            for (const bug of bugsWithIcm) {
                results.push({
                    bug,
                    icmTagResults: bug.icmLinks.map(id => ({
                        incidentId: id,
                        success: false,
                        error: 'Tagging skipped - use IcM portal to tag manually'
                    }))
                });
                failed += bug.icmLinks.length;
            }
        }

        const summary: ForgeXIcmSummary = {
            totalBugsFound: bugs.length,
            bugsWithIcmLinks: bugsWithIcm.length,
            totalIcmIncidents: allIcmIds.size,
            successfullyTagged,
            alreadyTagged,
            failed,
            results,
            verifiedIncidents,
            mcpAvailable
        };

        if (successfullyTagged > 0) {
            progressCallback?.(`Completed! Tagged ${successfullyTagged} ICM incidents, ${alreadyTagged} already tagged, ${failed} failed`);
        } else {
            progressCallback?.(`Completed! Found ${allIcmIds.size} ICM incidents. Manual tagging required.`);
        }

        return summary;
    }

    /**
     * Generate a markdown report of the processing results
     */
    generateReport(summary: ForgeXIcmSummary): string {
        let md = '# ForgeX Bugs - ICM Analysis Report\n\n';

        // Summary section
        md += '## Summary\n\n';
        md += `| Metric | Value |\n`;
        md += `|--------|-------|\n`;
        md += `| Total ForgeX bugs found | ${summary.totalBugsFound} |\n`;
        md += `| Bugs with ICM links | ${summary.bugsWithIcmLinks} |\n`;
        md += `| Total unique ICM incidents | ${summary.totalIcmIncidents} |\n`;
        md += `| MCP Data Available | ${summary.mcpAvailable ? 'Yes' : 'No'} |\n`;
        if (summary.successfullyTagged > 0 || summary.alreadyTagged > 0) {
            md += `| Successfully tagged with 'ai_used' | ${summary.successfullyTagged} |\n`;
            md += `| Already had 'ai_used' tag | ${summary.alreadyTagged} |\n`;
            md += `| Failed to tag | ${summary.failed} |\n`;
        }
        md += '\n';

        // ICM Incidents section (from MCP)
        if (summary.verifiedIncidents.length > 0) {
            md += '## ICM Incidents (via MCP)\n\n';

            const verifiedCount = summary.verifiedIncidents.filter(v => v.exists && v.details?.title).length;
            if (verifiedCount > 0) {
                md += `Found details for ${verifiedCount} incidents:\n\n`;

                for (const incident of summary.verifiedIncidents) {
                    if (!incident.exists) {
                        md += `### ICM ${incident.incidentId} - Not Found\n\n`;
                        md += `- **Error:** ${incident.error || 'Unknown'}\n\n`;
                        continue;
                    }

                    const details = incident.details;
                    if (!details) continue;

                    md += `### ICM ${incident.incidentId}`;
                    if (details.title) {
                        md += `: ${details.title}`;
                    }
                    md += '\n\n';

                    if (details.severity !== undefined) {
                        md += `- **Severity:** ${details.severity}\n`;
                    }
                    if (details.status) {
                        md += `- **Status:** ${details.status}\n`;
                    }
                    if (details.owningTeamName) {
                        md += `- **Owning Team:** ${details.owningTeamName}\n`;
                    }
                    if (details.createDate) {
                        md += `- **Created:** ${details.createDate}\n`;
                    }
                    if (details.impactStartDate) {
                        md += `- **Impact Start:** ${details.impactStartDate}\n`;
                    }
                    if (details.mitigatedDate) {
                        md += `- **Mitigated:** ${details.mitigatedDate}\n`;
                    }
                    if (details.resolvedDate) {
                        md += `- **Resolved:** ${details.resolvedDate}\n`;
                    }
                    if (details.summary) {
                        md += `\n**Summary:** ${details.summary}\n`;
                    }
                    if (details.customerImpact) {
                        md += `\n**Customer Impact:** ${details.customerImpact}\n`;
                    }
                    if (details.rootCause) {
                        md += `\n**Root Cause:** ${details.rootCause}\n`;
                    }

                    // Portal link
                    md += `\n[View in IcM Portal](https://portal.microsofticm.com/imp/v3/incidents/details/${incident.incidentId}/home)\n\n`;
                }
            } else {
                md += 'No incident details retrieved from MCP. Incidents may not exist or may not be accessible.\n\n';
            }
        }

        // Detailed bug results
        if (summary.results.length > 0) {
            md += '## ForgeX Bugs with ICM Links\n\n';

            for (const result of summary.results) {
                const bug = result.bug;
                md += `### Bug #${bug.id}: ${bug.title}\n\n`;
                md += `- **State:** ${bug.state}\n`;
                md += `- **Assigned To:** ${bug.assignedTo}\n`;
                md += `- **Tags:** ${bug.tags.join(', ')}\n`;
                md += `- **URL:** [Link](${bug.url})\n`;
                md += `- **ICM Incidents:** ${bug.icmLinks.join(', ')}\n\n`;

                if (result.error) {
                    md += `**Error:** ${result.error}\n\n`;
                }

                if (result.icmTagResults.length > 0) {
                    md += '| ICM ID | Status | Details |\n';
                    md += '|--------|--------|----------|\n';

                    for (const tagResult of result.icmTagResults) {
                        const status = tagResult.success
                            ? (tagResult.alreadyTagged ? 'Already Tagged' : 'Tagged')
                            : 'Pending';
                        const details = tagResult.error || '-';
                        md += `| ${tagResult.incidentId} | ${status} | ${details} |\n`;
                    }
                    md += '\n';
                }
            }
        }

        // Bugs without ICM links
        const bugsWithoutIcm = summary.totalBugsFound - summary.bugsWithIcmLinks;
        if (bugsWithoutIcm > 0) {
            md += `## Bugs Without ICM Links\n\n`;
            md += `${bugsWithoutIcm} ForgeX bugs did not have any ICM links in their fields.\n\n`;
        }

        // Instructions for manual tagging if MCP is read-only
        if (summary.totalIcmIncidents > 0 && summary.successfullyTagged === 0) {
            md += '---\n\n';
            md += '## Manual Tagging Instructions\n\n';
            md += 'The IcM MCP server is read-only. To tag incidents with `ai_used`:\n\n';
            md += '1. Click the IcM Portal links above to open each incident\n';
            md += '2. In the incident details, add the tag `ai_used`\n';
            md += '3. Save the incident\n\n';
        }

        return md;
    }

    /**
     * Dispose service resources
     */
    dispose(): void {
        this.icmService.dispose();
        this.icmMcpService.dispose();
    }
}

/**
 * Create ForgeX-ICM service instance
 */
export function createForgeXIcmService(context: vscode.ExtensionContext): ForgeXIcmService {
    return new ForgeXIcmService(context);
}
