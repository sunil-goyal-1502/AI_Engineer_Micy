import * as vscode from 'vscode';
import { PythonBridge } from '../bridge/pythonBridge';
import { TodoTreeProvider } from '../views/todoTreeProvider';
import { SetupWizard } from '../setup/setupWizard';
import { listProjects, type AdoProjectRef } from '../services/adoPrSearchService';
import { S360Service, EnrichedS360Item, createS360Service } from '../services/s360Service';
import { ForgeXIcmService, createForgeXIcmService, ForgeXIcmSummary, IcmVerificationResult } from '../services/forgeXIcmService';
import { createIcmMcpService } from '../services/icmMcpService';
import { createPackageVersionService, PackageVersionService } from '../services/packageVersionService';
import { createS360Orchestrator, S360Orchestrator, S360ActionItem } from '../agents/s360Orchestrator';
import { getReviewGuidelinesService, ReviewGuidelinesService, ReviewGuidelines } from '../services/reviewGuidelinesService';
import { getRepositoryContextService, RepositoryContextService } from '../services/repositoryContextService';
import { planDGrepQueryFromNaturalLanguage } from '../services/dgrepNlPlanner';
import { runDGrepQueryRowSet, getDGrepConfig, hasDGrepAccessToken, getDGrepAuthSettings } from '../services/dgrepService';
import { createEcsService, EcsService } from '../services/ecsService';
import {
    getPullRequestChangedFiles,
    getPullRequestSourceCommitId,
    getRepositoryItemContent,
    type AdoPullRequestSearchHit
} from '../services/adoPrSearchService';
import {
    buildPrSemanticIndex,
    buildPrSemanticIndexForQuery,
    clearPrSemanticIndex,
    hasPrSemanticIndex,
    getPrSemanticIndexFilePath,
    getPrSemanticIndexSnapshot,
    showPrIndexDebugLogs,
    searchPrSemanticIndex,
    searchPrSemanticIndexForQuery
} from '../services/prSemanticIndexService';
import { buildPrFileReviewContext, isLineInRanges, type ReviewableRange } from '../services/prReviewDiff';
import { 
    createAgentSystem, 
    AgentSystem, 
    createTask, 
    AgentExecutionContext,
    ChatOutputStream,
    MemoryBank,
    // SK-based agents
    getSKOrchestrator,
    SKOrchestrator,
    // Setup agent
    createSetupAgent,
    SetupAgent
} from '../agents';

type UnitTestValidationDecision = {
    index: number;
    keep: boolean;
    reason?: string;
    improvedComment?: string;
};

type UnitTestValidationLogEvent = {
    ts: string;
    runId: string;
    event: string;
    data: unknown;
};

class UnitTestValidationLogger {
    private lines: string[] = [];

    constructor(
        public readonly runId: string,
        public readonly dirUri: vscode.Uri,
        public readonly fileUri: vscode.Uri
    ) {}

    log(event: string, data: unknown): void {
        const entry: UnitTestValidationLogEvent = {
            ts: new Date().toISOString(),
            runId: this.runId,
            event,
            data
        };
        this.lines.push(JSON.stringify(entry));
    }

    async flush(): Promise<void> {
        await vscode.workspace.fs.createDirectory(this.dirUri);
        const text = this.lines.length ? `${this.lines.join('\n')}\n` : '';
        const bytes = new TextEncoder().encode(text);
        await vscode.workspace.fs.writeFile(this.fileUri, bytes);
    }
}

const PARTICIPANT_ID = 'micy.aiEngineer';

// Store review comments for posting to PR
interface ReviewComment {
    filePath: string;
    line: number;
    comment: string;
    severity: 'critical' | 'warning' | 'suggestion';
    suggestedCode?: string;
    sfiPillar?: string;      // SFI Pillar (e.g., "Protect Identities and Secrets")
    sfiPrinciple?: string;   // SFI Engineering Principle (e.g., "Secure by Default")
    isDuplicate?: boolean;   // Whether this comment duplicates an existing PR comment
    existingAuthor?: string; // Who already made a similar comment
    isIgnored?: boolean;     // Whether user has chosen to ignore this comment
    anchoredFromLine?: number; // Internal: original line before anchoring to a changed line
}

// Existing comments from PR threads
interface ExistingPRComment {
    id: number;
    threadId: number;
    author: string;
    content: string;
    filePath?: string;
    line?: number;
    status: string;
}

// Microsoft Secure Future Initiative (SFI) Reference
const SFI_PILLARS = {
    IDENTITIES: 'Protect Identities and Secrets',
    TENANTS: 'Protect Tenants and Isolate Production Systems', 
    NETWORKS: 'Protect Networks',
    ENGINEERING: 'Protect Engineering Systems',
    THREATS: 'Monitor and Detect Threats',
    RESPONSE: 'Accelerate Response and Remediation'
};

const SFI_PRINCIPLES = {
    SECURE_BY_DEFAULT: 'Secure by Default',
    SECURE_BY_DESIGN: 'Secure by Design', 
    SECURE_OPERATIONS: 'Secure Operations'
};

// Batching limits for large PRs
const MAX_BATCH_FILES = 5;            // max files per review batch
const MAX_BATCH_CHARS = 60000;        // rough size cap per batch to protect token budget

// S360 configuration storage keys
const S360_ALIAS_KEY = 's360.alias';
const S360_SERVICE_TREE_ID_KEY = 's360.serviceTreeId';

interface PRReviewData {
    prId: string;
    repoId: string;
    organization?: string;  // Organization URL for API calls
    project?: string;       // Project name for API calls
    comments: ReviewComment[];
    files?: Array<{ path: string; changeType: string; content?: string }>;
    title?: string;
}

interface PRChangedFile {
    path: string;
    changeType: string;
    /** Full target content (right side) used by the diff webview */
    content?: string;
    /** Numbered snippet containing only changed hunks (right-side line numbers) */
    reviewSnippet?: string;
    /** Exact changed-only ranges on the right side (1-based, inclusive) */
    changedRanges?: Array<{ start: number; end: number }>;
    /** Ranges (1-based, inclusive) present in reviewSnippet */
    reviewableRanges?: Array<{ start: number; end: number }>;
}

interface PRAddressReviewEdit {
    filePath: string; // repo-relative path (may start with '/'), not absolute
    description: string;
    mode: 'replace';
    oldText: string;
    newText: string;
}

interface PRAddressReviewItem {
    threadId: number;
    commentId: number;
    author: string;
    content: string;
    filePath?: string;
    line?: number;
    status: string;

    decision: 'fix' | 'skip' | 'needs-info';
    reasoning: string;
    replySuggestion?: string;
    edits?: PRAddressReviewEdit[];
}

interface PRAddressReviewData {
    prUrl: string;
    organization: string;
    project: string;
    repoId: string;
    prId: string;
    title: string;
    sourceRefName: string; // refs/heads/...
    targetRefName: string; // refs/heads/...
    sourceBranch: string;  // without refs/heads
    targetBranch: string;  // without refs/heads
    items: PRAddressReviewItem[];
    // aggregated edits (only those with decision=fix)
    edits: PRAddressReviewEdit[];
}

// Global storage for the last review (to enable posting comments)
let lastReviewData: PRReviewData | null = null;

// Global storage for last PR review-addressing run
let lastAddressReviewData: PRAddressReviewData | null = null;

// Global storage for the last Mermaid diagram (PR flow)
let lastMermaidDiagram: string | null = null;

// Global storage for the last architecture diagram
let lastArchitectureDiagram: string | null = null;

function normalizeAdoRepoPath(input: string): string {
    const trimmed = (input || '').trim();
    if (!trimmed) return '';
    const withSlashes = trimmed.replace(/\\/g, '/');
    // ADO threadContext.filePath typically starts with '/', but normalize just in case.
    return withSlashes.startsWith('/') ? withSlashes : `/${withSlashes}`;
}

function encodeAdoPathSegment(input: string): string {
    const raw = String(input ?? '').trim();
    if (!raw) return '';
    // Avoid double-encoding: decode once if possible, then encode.
    try {
        return encodeURIComponent(decodeURIComponent(raw));
    } catch {
        return encodeURIComponent(raw);
    }
}

/**
 * Helper function to get authorization headers for ADO API calls
 * Supports both Microsoft SSO and PAT authentication
 */
async function getADOAuthHeaders(): Promise<{ Authorization: string; 'Content-Type': string } | null> {
    const authHeader = await SetupWizard.getAuthHeader();
    if (!authHeader) {
        return null;
    }
    return {
        'Authorization': authHeader,
        'Content-Type': 'application/json'
    };
}

/**
 * Parsed components from an Azure DevOps URL
 */
interface ParsedADOUrl {
    organization: string;      // Full org URL like https://dev.azure.com/org or https://org.visualstudio.com
    project: string;           // Project name extracted from URL
    repoName?: string;         // Repository name if present
    prId?: string;             // Pull Request ID if present
    workItemId?: string;       // Work Item/Bug ID if present
}

/**
 * Parse an Azure DevOps URL to extract organization, project, repo, and IDs
 * Supports both dev.azure.com and visualstudio.com formats
 * 
 * Formats supported:
 * - https://dev.azure.com/org/project/_git/repo/pullrequest/123
 * - https://org.visualstudio.com/project/_git/repo/pullrequest/123
 * - https://dev.azure.com/org/project/_workitems/edit/456
 * - https://org.visualstudio.com/project/_workitems/edit/456
 */
function parseADOUrl(url: string): ParsedADOUrl | null {
    try {
        const config = SetupWizard.getConfig();
        
        // If not a URL, return null
        if (!url.includes('dev.azure.com') && !url.includes('visualstudio.com')) {
            return null;
        }

        const parsedUrl = new URL(url);
        const pathParts = parsedUrl.pathname.split('/').filter(p => p).map(p => {
            try {
                return decodeURIComponent(p);
            } catch {
                return p;
            }
        });
        
        let organization = config.organization;
        let project = '';
        let repoName: string | undefined;
        let prId: string | undefined;
        let workItemId: string | undefined;
        
        // Parse dev.azure.com format: /org/project/_git/repo/pullrequest/123
        if (url.includes('dev.azure.com')) {
            if (pathParts.length >= 1) {
                organization = `https://dev.azure.com/${pathParts[0]}`;
            }
            if (pathParts.length >= 2) {
                project = pathParts[1];
            }
            
            // Extract repo name if present
            const gitIndex = pathParts.indexOf('_git');
            if (gitIndex !== -1 && pathParts.length > gitIndex + 1) {
                repoName = pathParts[gitIndex + 1].split('?')[0];
            }
            
            // Extract PR ID if present
            const prIndex = pathParts.indexOf('pullrequest');
            if (prIndex !== -1 && pathParts.length > prIndex + 1) {
                prId = pathParts[prIndex + 1].split('?')[0];
            }
            
            // Extract work item ID if present
            const wiEditIndex = pathParts.indexOf('edit');
            if (pathParts.includes('_workitems') && wiEditIndex !== -1 && pathParts.length > wiEditIndex + 1) {
                workItemId = pathParts[wiEditIndex + 1].split('?')[0];
            }
        }
        // Parse visualstudio.com format: /project/_git/repo/pullrequest/123
        else if (url.includes('visualstudio.com')) {
            // Org is in the subdomain
            const hostParts = parsedUrl.hostname.split('.');
            const orgName = hostParts[0];
            organization = `https://${orgName}.visualstudio.com`;
            
            if (pathParts.length >= 1) {
                project = pathParts[0];
            }
            
            // Extract repo name if present
            const gitIndex = pathParts.indexOf('_git');
            if (gitIndex !== -1 && pathParts.length > gitIndex + 1) {
                repoName = pathParts[gitIndex + 1].split('?')[0];
            }
            
            // Extract PR ID if present
            const prIndex = pathParts.indexOf('pullrequest');
            if (prIndex !== -1 && pathParts.length > prIndex + 1) {
                prId = pathParts[prIndex + 1].split('?')[0];
            }
            
            // Extract work item ID if present
            const wiEditIndex = pathParts.indexOf('edit');
            if (pathParts.includes('_workitems') && wiEditIndex !== -1 && pathParts.length > wiEditIndex + 1) {
                workItemId = pathParts[wiEditIndex + 1].split('?')[0];
            }
        }
        
        // Must have at least organization
        if (!organization) {
            return null;
        }
        
        return {
            organization,
            project,
            repoName,
            prId,
            workItemId
        };
    } catch (e) {
        console.error('Failed to parse ADO URL:', e);
        return null;
    }
}


export class MicyChatParticipant implements vscode.Disposable {
    private participant: vscode.ChatParticipant;
    private pythonBridge: PythonBridge;
    private todoTreeProvider: TodoTreeProvider;
    private context: vscode.ExtensionContext;
    private agentSystem: AgentSystem | null = null;
    private skOrchestrator: SKOrchestrator | null = null;
    private reviewGuidelinesService: ReviewGuidelinesService | null = null;
    private repositoryContextService: RepositoryContextService | null = null;
    private ecsService: EcsService | null = null;

    private createUnitTestValidationLogger(prUrl: string, prId: string | undefined): UnitTestValidationLogger | undefined {
        try {
            const workspaceUri = vscode.workspace.workspaceFolders?.[0]?.uri;
            if (!workspaceUri) return undefined;

            const safePrId = String(prId || 'unknown').replace(/[^a-zA-Z0-9_-]/g, '_');
            const stamp = new Date().toISOString().replace(/[:.]/g, '-');
            const runId = `pr-${safePrId}-${stamp}`;

            const dirUri = vscode.Uri.joinPath(workspaceUri, '.micy', 'review-logs', 'unit-test-validation');
            const fileUri = vscode.Uri.joinPath(dirUri, `${runId}.jsonl`);

            const logger = new UnitTestValidationLogger(runId, dirUri, fileUri);
            logger.log('run_start', {
                prUrl,
                prId: prId ?? null,
                workspace: workspaceUri.fsPath
            });
            return logger;
        } catch {
            return undefined;
        }
    }

    constructor(
        context: vscode.ExtensionContext,
        pythonBridge: PythonBridge,
        todoTreeProvider: TodoTreeProvider
    ) {
        this.context = context;
        this.pythonBridge = pythonBridge;
        this.todoTreeProvider = todoTreeProvider;

        // Create chat participant
        this.participant = vscode.chat.createChatParticipant(PARTICIPANT_ID, this.handleRequest.bind(this));
        this.participant.iconPath = vscode.Uri.joinPath(context.extensionUri, 'resources', 'micy-icon.svg');
        
        // Register command to post review comments
        context.subscriptions.push(
            vscode.commands.registerCommand('micy.postReviewComments', () => this.postReviewComments())
        );

        // Register command to manage ignored comments
        context.subscriptions.push(
            vscode.commands.registerCommand('micy.manageIgnoredComments', () => this.manageIgnoredComments())
        );

        // Register command to toggle ignore for a specific comment by index
        context.subscriptions.push(
            vscode.commands.registerCommand('micy.toggleIgnoreComment', (index: number) => this.toggleIgnoreComment(index))
        );

        // Register command to apply a single local fix
        context.subscriptions.push(
            vscode.commands.registerCommand('micy.applyLocalFix', (index: number) => this.applyLocalFix(index))
        );

        // Register command to apply all local fixes
        context.subscriptions.push(
            vscode.commands.registerCommand('micy.applyAllLocalFixes', () => this.applyAllLocalFixes())
        );

        // Register commands for addressing PR review comments
        context.subscriptions.push(
            vscode.commands.registerCommand('micy.addressPrReview.applyFixes', () => this.applyAddressPrReviewFixes())
        );
        context.subscriptions.push(
            vscode.commands.registerCommand('micy.addressPrReview.createPr', () => this.createPRFromAddressReviewFixes())
        );

        // Register command to open Mermaid diagram
        context.subscriptions.push(
            vscode.commands.registerCommand('micy.openFlowDiagram', () => this.openMermaidDiagram())
        );

        // Register command to open Architecture Diagram
        context.subscriptions.push(
            vscode.commands.registerCommand('micy.openArchitectureDiagram', () => this.openArchitectureDiagram())
        );

        // Register command to open PR Review View (ADO-style)
        context.subscriptions.push(
            vscode.commands.registerCommand('micy.openPRReviewView', () => this.openPRReviewView())
        );

        // Register command to trigger S360 analysis in chat
        context.subscriptions.push(
            vscode.commands.registerCommand('micy.s360Analyze', () => this.triggerS360Analysis())
        );

        // Build local semantic PR index (title/description embeddings) for offline semantic search.
        context.subscriptions.push(
            vscode.commands.registerCommand('micy.prs.buildSemanticIndex', async () => {
                if (!SetupWizard.isConfigured()) {
                    vscode.window.showWarningMessage('Micy: Azure DevOps not configured. Run /setup first.');
                    return;
                }
                const headers = await getADOAuthHeaders();
                const organization = SetupWizard.getConfig().organization;
                if (!headers || !organization) {
                    vscode.window.showWarningMessage('Micy: Missing ADO auth or organization. Run /setup.');
                    return;
                }

                const cfg = vscode.workspace.getConfiguration('micy');
                const perProjectPrLimit = Math.max(1, Number(cfg.get('prs.indexPerProjectLimit', 500)) || 500);
                const maxAgeDays = Math.max(1, Number(cfg.get('prs.indexMaxAgeDays', 730)) || 730);
                const rawMaxTotal = Number(cfg.get('prs.indexMaxTotal', 1000));
                const maxTotal = Number.isFinite(rawMaxTotal) ? rawMaxTotal : 1000;
                const projectsValue = cfg.get<unknown>('prs.indexProjects', []);
                const projectNames = Array.isArray(projectsValue)
                    ? projectsValue.map(v => String(v).trim()).filter(Boolean)
                    : [];

                // Offer project selection before building.
                const pick = await vscode.window.showQuickPick([
                    { label: 'Use current project selection', description: projectNames.length ? `${projectNames.length} project(s) selected` : 'All accessible projects' },
                    { label: 'Select projects…', description: 'Choose which projects to include in PR indexing' }
                ], {
                    title: 'Micy: PR Index Projects',
                    placeHolder: 'Choose whether to change which projects are indexed'
                });

                if (!pick) return;
                if (pick.label === 'Select projects…') {
                    // Reuse the dedicated selector command.
                    await vscode.commands.executeCommand('micy.prs.selectIndexProjects');
                }

                // Re-read after potential update.
                const projectsValue2 = cfg.get<unknown>('prs.indexProjects', []);
                const projectNames2 = Array.isArray(projectsValue2)
                    ? projectsValue2.map(v => String(v).trim()).filter(Boolean)
                    : [];

                await vscode.window.withProgress({
                    location: vscode.ProgressLocation.Notification,
                    title: 'Micy: Building PR semantic index (first run downloads model)...',
                    cancellable: true
                }, async (progress, token) => {
                    let lastPercent = 0;
                    try {
                        const result = await buildPrSemanticIndex(
                            context,
                            organization,
                            headers,
                            token,
                            {
                                perProjectPrLimit,
                                maxAgeDays,
                                maxTotal,
                                projectNames: projectNames2,
                                onProgress: (u) => {
                                    if (token.isCancellationRequested) return;
                                    const pct = typeof u.percent === 'number' ? Math.max(0, Math.min(100, u.percent)) : undefined;
                                    // Always update message so users see counters change.
                                    if (pct !== undefined) {
                                        const inc = Math.max(0, pct - lastPercent);
                                        lastPercent = pct;
                                        progress.report({ message: u.message, increment: inc > 0 ? inc : undefined });
                                    } else {
                                        progress.report({ message: u.message });
                                    }
                                }
                            }
                        );
                        vscode.window.showInformationMessage(`Micy: PR semantic index built (${result.prCount} PRs, model ${result.modelId}).`);
                    } catch (e) {
                        const msg = e instanceof Error ? e.message : String(e);
                        if (token.isCancellationRequested || /cancel/i.test(msg)) {
                            vscode.window.showWarningMessage('Micy: PR semantic index build cancelled.');
                            return;
                        }
                        vscode.window.showErrorMessage(`Micy: Failed to build PR semantic index: ${msg}`);
                    }
                });
            })
        );

        // Clear local semantic PR index (keeps the embedding model cache).
        context.subscriptions.push(
            vscode.commands.registerCommand('micy.prs.clearSemanticIndex', async () => {
                const indexPath = getPrSemanticIndexFilePath(context);
                const pick = await vscode.window.showWarningMessage(
                    'Clear the local PR semantic index? You can rebuild it later. (This does not delete the downloaded embedding model.)',
                    { modal: true },
                    'Clear Index'
                );
                if (pick !== 'Clear Index') return;

                const cleared = await clearPrSemanticIndex(context);
                if (cleared) {
                    vscode.window.showInformationMessage(`Micy: PR semantic index cleared. (${indexPath})`);
                } else {
                    vscode.window.showWarningMessage(`Micy: No PR semantic index found (or unable to delete). (${indexPath})`);
                }
            })
        );

        // Show PR index debug output channel.
        context.subscriptions.push(
            vscode.commands.registerCommand('micy.prs.showIndexDebugLogs', async () => {
                showPrIndexDebugLogs();
            })
        );

        // Select which projects to include when building the PR semantic index.
        context.subscriptions.push(
            vscode.commands.registerCommand('micy.prs.selectIndexProjects', async () => {
                if (!SetupWizard.isConfigured()) {
                    vscode.window.showWarningMessage('Micy: Azure DevOps not configured. Run /setup first.');
                    return;
                }

                const headers = await getADOAuthHeaders();
                const organization = SetupWizard.getConfig().organization;
                if (!headers || !organization) {
                    vscode.window.showWarningMessage('Micy: Missing ADO auth or organization. Run /setup.');
                    return;
                }

                const cfg = vscode.workspace.getConfiguration('micy');
                const current = cfg.get<unknown>('prs.indexProjects', []);
                const currentNames = Array.isArray(current)
                    ? current.map(v => String(v).trim()).filter(Boolean)
                    : [];

                const tokenSource = new vscode.CancellationTokenSource();
                const projects = await vscode.window.withProgress({
                    location: vscode.ProgressLocation.Notification,
                    title: 'Micy: Loading Azure DevOps projects…',
                    cancellable: true
                }, async (_progress, token) => {
                    token.onCancellationRequested(() => tokenSource.cancel());
                    try {
                        return await listProjects(organization, headers, tokenSource.token);
                    } catch {
                        return [] as AdoProjectRef[];
                    }
                });

                if (!projects.length) {
                    vscode.window.showWarningMessage('Micy: No projects found (or unable to list projects).');
                    return;
                }

                const items = projects
                    .map((p: AdoProjectRef) => p.name)
                    .filter((name: string) => Boolean(name))
                    .sort((a: string, b: string) => a.localeCompare(b))
                    .map((name: string) => ({ label: name, picked: currentNames.some(c => c.toLowerCase() === name.toLowerCase()) }));

                // Add a convenience entry for "all projects".
                const allItem = { label: '(All accessible projects)', picked: currentNames.length === 0 };
                const picks = await vscode.window.showQuickPick([allItem, ...items], {
                    canPickMany: true,
                    title: 'Micy: Select projects to include in PR indexing',
                    placeHolder: 'Select one or more projects (or pick All).'
                });

                if (!picks) return;

                const selectedLabels = picks.map(p => p.label);
                const useAll = selectedLabels.includes(allItem.label) || selectedLabels.length === 0;
                const selectedProjects = useAll
                    ? []
                    : selectedLabels.filter(l => l !== allItem.label);

                await cfg.update('prs.indexProjects', selectedProjects, vscode.ConfigurationTarget.Global);
                vscode.window.showInformationMessage(
                    selectedProjects.length
                        ? `Micy: PR indexing will include ${selectedProjects.length} project(s).`
                        : 'Micy: PR indexing will include all accessible projects.'
                );
            })
        );
        
        context.subscriptions.push(this.participant);
    }

    /**
     * Get or create the agent system for multi-agent workflows
     */
    private getAgentSystem(): AgentSystem {
        if (!this.agentSystem) {
            const workspaceFolder = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
            this.agentSystem = createAgentSystem(workspaceFolder);
        }
        return this.agentSystem;
    }

    /**
     * Get or create the Semantic Kernel orchestrator for SK-based multi-agent workflows
     */
    private getSKOrchestrator(): SKOrchestrator {
        if (!this.skOrchestrator) {
            this.skOrchestrator = getSKOrchestrator();
        }
        return this.skOrchestrator;
    }

    /**
     * Get or create the Review Guidelines service for repository-specific review guidelines
     */
    private getReviewGuidelinesService(): ReviewGuidelinesService {
        if (!this.reviewGuidelinesService) {
            const workspaceFolder = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
            this.reviewGuidelinesService = getReviewGuidelinesService(workspaceFolder);
        }
        return this.reviewGuidelinesService;
    }

    /**
     * Get or create the Repository Context service for local repository context
     */
    private getRepositoryContextService(): RepositoryContextService {
        if (!this.repositoryContextService) {
            const workspaceFolder = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
            this.repositoryContextService = getRepositoryContextService(workspaceFolder);
        }
        return this.repositoryContextService;
    }

    private getEcsService(): EcsService {
        if (!this.ecsService) {
            this.ecsService = createEcsService(this.context);
        }
        return this.ecsService;
    }

    /**
     * Create a ChatOutputStream adapter for the agent system
     */
    private createChatOutputStream(stream: vscode.ChatResponseStream): ChatOutputStream {
        return {
            progress: (message: string) => stream.progress(message),
            markdown: async (content: string) => { stream.markdown(content); },
            anchor: async (uri: vscode.Uri, label?: string) => { stream.anchor(uri, label); },
            button: async (command: vscode.Command) => { stream.button(command); }
        };
    }

    private openArchitectureDiagram(): void {
        if (!lastArchitectureDiagram) {
            vscode.window.showWarningMessage('No architecture diagram available. Run a repository analysis first with /analyze.');
            return;
        }

        // Create a webview panel for the architecture diagram
        const panel = vscode.window.createWebviewPanel(
            'micyArchitectureDiagram',
            '🏗️ Repository Architecture Diagram',
            vscode.ViewColumn.Beside,
            {
                enableScripts: true,
                retainContextWhenHidden: true
            }
        );

        // Handle messages from the webview
        panel.webview.onDidReceiveMessage(
            message => {
                if (message.command === 'openExternal') {
                    vscode.env.openExternal(vscode.Uri.parse(message.url));
                }
            },
            undefined,
            this.context.subscriptions
        );

        // HTML with Mermaid.js
        panel.webview.html = this.getArchitectureDiagramHtml(lastArchitectureDiagram);
    }

    private getArchitectureDiagramHtml(mermaidCode: string): string {
        return `<!DOCTYPE html>
<html lang="en">
<head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <title>Repository Architecture Diagram</title>
    <script src="https://cdn.jsdelivr.net/npm/mermaid/dist/mermaid.min.js"></script>
    <style>
        body {
            font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Oxygen, Ubuntu, sans-serif;
            padding: 20px;
            background-color: var(--vscode-editor-background, #1e1e1e);
            color: var(--vscode-editor-foreground, #d4d4d4);
        }
        h1 {
            font-size: 1.5em;
            margin-bottom: 20px;
            color: var(--vscode-editor-foreground, #d4d4d4);
        }
        .mermaid {
            background: var(--vscode-editor-background, #1e1e1e);
            padding: 20px;
            border-radius: 8px;
            overflow: auto;
        }
        .controls {
            margin-bottom: 20px;
            display: flex;
            gap: 10px;
            flex-wrap: wrap;
        }
        button {
            background: var(--vscode-button-background, #0e639c);
            color: var(--vscode-button-foreground, white);
            border: none;
            padding: 8px 16px;
            cursor: pointer;
            border-radius: 4px;
            font-size: 13px;
        }
        button:hover {
            background: var(--vscode-button-hoverBackground, #1177bb);
        }
        .code-block {
            background: var(--vscode-textCodeBlock-background, #2d2d2d);
            padding: 15px;
            border-radius: 4px;
            margin-top: 20px;
            display: none;
            max-height: 400px;
            overflow: auto;
        }
        .code-block.visible {
            display: block;
        }
        pre {
            margin: 0;
            white-space: pre-wrap;
            font-family: 'Consolas', 'Courier New', monospace;
            font-size: 12px;
        }
        .legend {
            margin-top: 20px;
            padding: 15px;
            background: var(--vscode-textCodeBlock-background, #2d2d2d);
            border-radius: 4px;
        }
        .legend h3 {
            margin-top: 0;
            font-size: 1em;
        }
        .legend-item {
            display: flex;
            align-items: center;
            gap: 10px;
            margin: 5px 0;
        }
        .legend-color {
            width: 20px;
            height: 20px;
            border-radius: 4px;
        }
    </style>
</head>
<body>
    <h1>🏗️ Repository Architecture Diagram</h1>
    <div class="controls">
        <button onclick="copyToClipboard()">📋 Copy Mermaid Code</button>
        <button onclick="toggleCode()">👁️ Toggle Code View</button>
        <button onclick="openInMermaidLive()">🔗 Open in Mermaid Live</button>
        <button onclick="downloadSvg()">💾 Download as SVG</button>
    </div>
    <div class="mermaid" id="diagram">
${mermaidCode}
    </div>
    <div class="code-block" id="codeBlock">
        <pre>${mermaidCode.replace(/</g, '&lt;').replace(/>/g, '&gt;')}</pre>
    </div>
    <div class="legend">
        <h3>📖 Legend</h3>
        <div class="legend-item"><div class="legend-color" style="background: #42a5f5;"></div> Services / APIs</div>
        <div class="legend-item"><div class="legend-color" style="background: #66bb6a;"></div> Data / Storage</div>
        <div class="legend-item"><div class="legend-color" style="background: #ffa726;"></div> External Dependencies</div>
        <div class="legend-item"><div class="legend-color" style="background: #ab47bc;"></div> Core Components</div>
    </div>
    <script>
        const vscode = acquireVsCodeApi();
        const mermaidCode = ${JSON.stringify(mermaidCode)};
        
        mermaid.initialize({ 
            startOnLoad: true, 
            theme: 'dark',
            flowchart: {
                useMaxWidth: true,
                htmlLabels: true,
                curve: 'basis'
            },
            securityLevel: 'loose'
        });

        function copyToClipboard() {
            navigator.clipboard.writeText(mermaidCode);
            alert('Mermaid code copied to clipboard!');
        }

        function toggleCode() {
            const codeBlock = document.getElementById('codeBlock');
            codeBlock.classList.toggle('visible');
        }

        function openInMermaidLive() {
            try {
                const encoded = btoa(unescape(encodeURIComponent(mermaidCode)));
                const url = 'https://mermaid.live/edit#base64:' + encoded;
                vscode.postMessage({ command: 'openExternal', url: url });
            } catch (e) {
                console.error('Failed to encode:', e);
                alert('Failed to open Mermaid Live. Try copying the code instead.');
            }
        }

        function downloadSvg() {
            const svg = document.querySelector('#diagram svg');
            if (svg) {
                const svgData = new XMLSerializer().serializeToString(svg);
                const blob = new Blob([svgData], { type: 'image/svg+xml' });
                const url = URL.createObjectURL(blob);
                const a = document.createElement('a');
                a.href = url;
                a.download = 'architecture-diagram.svg';
                a.click();
                URL.revokeObjectURL(url);
            } else {
                alert('SVG not ready yet. Please wait for the diagram to render.');
            }
        }
    </script>
</body>
</html>`;
    }

    private openMermaidDiagram(): void {
        if (!lastMermaidDiagram) {
            vscode.window.showWarningMessage('No flow diagram available. Run a PR review first.');
            return;
        }

        // Create a webview panel
        const panel = vscode.window.createWebviewPanel(
            'micyFlowDiagram',
            '📊 PR Call Flow Diagram',
            vscode.ViewColumn.Beside,
            {
                enableScripts: true,
                retainContextWhenHidden: true
            }
        );

        // Handle messages from the webview
        panel.webview.onDidReceiveMessage(
            message => {
                if (message.command === 'openExternal') {
                    vscode.env.openExternal(vscode.Uri.parse(message.url));
                }
            },
            undefined,
            this.context.subscriptions
        );

        // HTML with Mermaid.js
        panel.webview.html = this.getMermaidHtml(lastMermaidDiagram);
    }

    private getMermaidHtml(mermaidCode: string): string {
        return `<!DOCTYPE html>
<html lang="en">
<head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <title>PR Call Flow Diagram</title>
    <script src="https://cdn.jsdelivr.net/npm/mermaid/dist/mermaid.min.js"></script>
    <style>
        body {
            font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Oxygen, Ubuntu, sans-serif;
            padding: 20px;
            background-color: var(--vscode-editor-background, #1e1e1e);
            color: var(--vscode-editor-foreground, #d4d4d4);
        }
        h1 {
            font-size: 1.5em;
            margin-bottom: 20px;
            color: var(--vscode-editor-foreground, #d4d4d4);
        }
        .mermaid {
            background: var(--vscode-editor-background, #1e1e1e);
        }
        .controls {
            margin-bottom: 20px;
        }
        button {
            background: var(--vscode-button-background, #0e639c);
            color: var(--vscode-button-foreground, white);
            border: none;
            padding: 8px 16px;
            margin-right: 10px;
            cursor: pointer;
            border-radius: 4px;
        }
        button:hover {
            background: var(--vscode-button-hoverBackground, #1177bb);
        }
        .code-block {
            background: var(--vscode-textCodeBlock-background, #2d2d2d);
            padding: 15px;
            border-radius: 4px;
            margin-top: 20px;
            display: none;
        }
        .code-block.visible {
            display: block;
        }
        pre {
            margin: 0;
            white-space: pre-wrap;
            font-family: 'Consolas', 'Courier New', monospace;
        }
    </style>
</head>
<body>
    <h1>📊 PR Call Flow Diagram</h1>
    <div class="controls">
        <button onclick="copyToClipboard()">📋 Copy Mermaid Code</button>
        <button onclick="toggleCode()">👁️ Toggle Code View</button>
        <button onclick="openInMermaidLive()">🔗 Open in Mermaid Live</button>
    </div>
    <div class="mermaid">
${mermaidCode}
    </div>
    <div class="code-block" id="codeBlock">
        <pre>${mermaidCode.replace(/</g, '&lt;').replace(/>/g, '&gt;')}</pre>
    </div>
    <script>
        const vscode = acquireVsCodeApi();
        const mermaidCode = ${JSON.stringify(mermaidCode)};
        
        mermaid.initialize({ 
            startOnLoad: true, 
            theme: 'dark',
            flowchart: {
                useMaxWidth: true,
                htmlLabels: true,
                curve: 'basis'
            }
        });

        function copyToClipboard() {
            navigator.clipboard.writeText(mermaidCode);
            alert('Mermaid code copied to clipboard!');
        }

        function toggleCode() {
            const codeBlock = document.getElementById('codeBlock');
            codeBlock.classList.toggle('visible');
        }

        function openInMermaidLive() {
            try {
                // Properly encode for base64 (handle Unicode)
                const encoded = btoa(unescape(encodeURIComponent(mermaidCode)));
                const url = 'https://mermaid.live/edit#base64:' + encoded;
                // Use VS Code API to open external URL
                vscode.postMessage({ command: 'openExternal', url: url });
            } catch (e) {
                console.error('Failed to encode:', e);
                alert('Failed to open Mermaid Live. Try copying the code instead.');
            }
        }
    </script>
</body>
</html>`;
    }

    private openPRReviewView(): void {
        if (!lastReviewData || !lastReviewData.files || lastReviewData.files.length === 0) {
            vscode.window.showWarningMessage('No PR review data available. Run a PR review first using @micy /review <PR-URL>');
            return;
        }

        const panel = vscode.window.createWebviewPanel(
            'micyPRReview',
            `📝 PR Review: #${lastReviewData.prId}`,
            vscode.ViewColumn.One,
            {
                enableScripts: true,
                retainContextWhenHidden: true
            }
        );

        panel.webview.onDidReceiveMessage(
            message => {
                if (message.command === 'postComment') {
                    this.postSingleComment(message.comment);
                } else if (message.command === 'postAllComments') {
                    this.postReviewComments();
                }
            },
            undefined,
            this.context.subscriptions
        );

        panel.webview.html = this.getPRReviewHtml(lastReviewData);
    }

    private async postSingleComment(comment: ReviewComment): Promise<void> {
        if (!lastReviewData) {
            vscode.window.showWarningMessage('No review data available.');
            return;
        }

        const config = SetupWizard.getConfig();
        const headers = await getADOAuthHeaders();
        if (!headers) {
            vscode.window.showErrorMessage('Authentication failed. Please run /setup to reconfigure.');
            return;
        }

        // Use organization/project from lastReviewData (parsed from original URL) or fall back to config
        const organization = lastReviewData.organization || config.organization;
        const project = lastReviewData.project || config.project || '';

        if (!project) {
            vscode.window.showErrorMessage('Could not determine project for posting comment.');
            return;
        }

        try {
            const threadBody = {
                comments: [{
                    parentCommentId: 0,
                    content: this.formatCommentForADO(comment),
                    commentType: 1
                }],
                status: comment.severity === 'critical' ? 1 : 0,
                threadContext: {
                    filePath: comment.filePath,
                    rightFileStart: { line: comment.line, offset: 1 },
                    rightFileEnd: { line: comment.line, offset: 1 }
                }
            };

            const response = await fetch(
                `${organization}/${encodeAdoPathSegment(project)}/_apis/git/repositories/${lastReviewData.repoId}/pullRequests/${lastReviewData.prId}/threads?api-version=7.0`,
                {
                    method: 'POST',
                    headers,
                    body: JSON.stringify(threadBody)
                }
            );

            if (response.ok) {
                vscode.window.showInformationMessage(`✅ Comment posted to ${comment.filePath}:${comment.line}`);
            } else {
                vscode.window.showErrorMessage(`Failed to post comment: ${response.statusText}`);
            }
        } catch (error) {
            vscode.window.showErrorMessage(`Error posting comment: ${error}`);
        }
    }

    private getPRReviewHtml(reviewData: PRReviewData): string {
        const files = reviewData.files || [];
        const comments = reviewData.comments || [];

        // Group comments by file
        const commentsByFile: { [key: string]: ReviewComment[] } = {};
        for (const comment of comments) {
            const normalizedPath = comment.filePath.replace(/\\/g, '/');
            if (!commentsByFile[normalizedPath]) {
                commentsByFile[normalizedPath] = [];
            }
            commentsByFile[normalizedPath].push(comment);
        }

        // Generate file tabs and content
        const fileTabsHtml = files.map((file, index) => {
            const normalizedPath = file.path.replace(/\\/g, '/');
            const fileComments = commentsByFile[normalizedPath] || [];
            const hasComments = fileComments.length > 0;
            const changeIcon = file.changeType === 'add' ? '🆕' : file.changeType === 'delete' ? '🗑️' : '✏️';
            const fileName = file.path.split('/').pop() || file.path;
            const commentBadge = hasComments ? `<span class="comment-badge">${fileComments.length}</span>` : '';
            
            return `<button class="file-tab ${index === 0 ? 'active' : ''}" data-file="${index}">
                ${changeIcon} ${fileName} ${commentBadge}
            </button>`;
        }).join('');

        const fileContentsHtml = files.map((file, fileIndex) => {
            const normalizedPath = file.path.replace(/\\/g, '/');
            const fileComments = commentsByFile[normalizedPath] || [];
            const lines = (file.content || '// Content not available').split('\n');
            
            // Create a map of comments by line number
            const commentsByLine: { [key: number]: ReviewComment[] } = {};
            for (const comment of fileComments) {
                if (!commentsByLine[comment.line]) {
                    commentsByLine[comment.line] = [];
                }
                commentsByLine[comment.line].push(comment);
            }

            const linesHtml = lines.map((line, lineIndex) => {
                const lineNum = lineIndex + 1;
                const lineComments = commentsByLine[lineNum] || [];
                const hasComment = lineComments.length > 0;
                const escapedLine = line
                    .replace(/&/g, '&amp;')
                    .replace(/</g, '&lt;')
                    .replace(/>/g, '&gt;')
                    .replace(/"/g, '&quot;');

                let commentsHtml = '';
                if (hasComment) {
                    commentsHtml = lineComments.map(c => {
                        const severityClass = c.severity === 'critical' ? 'critical' : c.severity === 'warning' ? 'warning' : 'suggestion';
                        const severityIcon = c.severity === 'critical' ? '🔴' : c.severity === 'warning' ? '🟡' : '🔵';
                        const isDuplicate = c.isDuplicate || false;
                        const duplicateClass = isDuplicate ? 'is-duplicate' : '';
                        
                        const suggestedCodeHtml = c.suggestedCode ? 
                            `<div class="suggested-code">
                                <div class="suggested-header">💡 Suggested Fix:</div>
                                <pre>${c.suggestedCode.replace(/</g, '&lt;').replace(/>/g, '&gt;')}</pre>
                            </div>` : '';
                        
                        // SFI (Secure Future Initiative) badge for security issues
                        const sfiHtml = (c.sfiPillar || c.sfiPrinciple) ? 
                            `<div class="sfi-badge">
                                <span class="sfi-icon">🛡️</span>
                                <span class="sfi-label">SFI:</span>
                                ${c.sfiPillar ? `<span class="sfi-pillar" title="SFI Pillar">${c.sfiPillar}</span>` : ''}
                                ${c.sfiPrinciple ? `<span class="sfi-principle" title="SFI Principle">| ${c.sfiPrinciple}</span>` : ''}
                            </div>` : '';
                        
                        // Duplicate badge showing who already made the comment
                        const duplicateBadgeHtml = isDuplicate ? 
                            `<div class="duplicate-badge">
                                <span class="duplicate-icon">🔄</span>
                                <span class="duplicate-text">Already commented by <strong>${c.existingAuthor || 'another reviewer'}</strong></span>
                            </div>` : '';
                        
                        // Disable post button for duplicates
                        const postBtnHtml = isDuplicate 
                            ? `<span class="post-btn disabled" title="Already commented by ${c.existingAuthor}">✓ Already Posted</span>`
                            : `<button class="post-btn" onclick="postComment(${JSON.stringify(c).replace(/"/g, '&quot;')})">📤 Post to PR</button>`;
                        
                        return `<div class="inline-comment ${severityClass} ${duplicateClass}">
                            <div class="comment-header">
                                <span class="severity-icon">${severityIcon}</span>
                                <span class="severity-label">${c.severity.toUpperCase()}</span>
                                ${postBtnHtml}
                            </div>
                            ${duplicateBadgeHtml}
                            ${sfiHtml}
                            <div class="comment-body">${c.comment.replace(/</g, '&lt;').replace(/>/g, '&gt;')}</div>
                            ${suggestedCodeHtml}
                        </div>`;
                    }).join('');
                }

                return `<div class="line-wrapper ${hasComment ? 'has-comment' : ''}">
                    <div class="line">
                        <span class="line-number">${lineNum}</span>
                        <span class="line-content">${escapedLine || ' '}</span>
                    </div>
                    ${commentsHtml}
                </div>`;
            }).join('');

            return `<div class="file-content ${fileIndex === 0 ? 'active' : ''}" data-file="${fileIndex}">
                <div class="file-header">
                    <span class="file-path">${file.path}</span>
                    <span class="change-type ${file.changeType}">${file.changeType.toUpperCase()}</span>
                    ${fileComments.length > 0 ? `<span class="file-comments-count">${fileComments.length} comments</span>` : ''}
                </div>
                <div class="code-container">
                    ${linesHtml}
                </div>
            </div>`;
        }).join('');

        return `<!DOCTYPE html>
<html lang="en">
<head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <title>PR Review</title>
    <style>
        * {
            box-sizing: border-box;
            margin: 0;
            padding: 0;
        }
        body {
            font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;
            background: var(--vscode-editor-background, #1e1e1e);
            color: var(--vscode-editor-foreground, #d4d4d4);
            padding: 0;
        }
        .header {
            background: var(--vscode-titleBar-activeBackground, #3c3c3c);
            padding: 15px 20px;
            border-bottom: 1px solid var(--vscode-panel-border, #454545);
            display: flex;
            justify-content: space-between;
            align-items: center;
        }
        .header h1 {
            font-size: 1.2em;
            font-weight: 500;
        }
        .header-actions {
            display: flex;
            gap: 10px;
        }
        .header-btn {
            background: var(--vscode-button-background, #0e639c);
            color: var(--vscode-button-foreground, white);
            border: none;
            padding: 8px 16px;
            border-radius: 4px;
            cursor: pointer;
            font-size: 13px;
        }
        .header-btn:hover {
            background: var(--vscode-button-hoverBackground, #1177bb);
        }
        .stats {
            display: flex;
            gap: 20px;
            padding: 10px 20px;
            background: var(--vscode-sideBar-background, #252526);
            border-bottom: 1px solid var(--vscode-panel-border, #454545);
            font-size: 13px;
        }
        .stat-item {
            display: flex;
            align-items: center;
            gap: 5px;
        }
        .file-tabs {
            display: flex;
            flex-wrap: wrap;
            gap: 2px;
            padding: 10px 20px;
            background: var(--vscode-sideBar-background, #252526);
            border-bottom: 1px solid var(--vscode-panel-border, #454545);
            overflow-x: auto;
        }
        .file-tab {
            background: var(--vscode-tab-inactiveBackground, #2d2d2d);
            border: none;
            color: var(--vscode-tab-inactiveForeground, #888);
            padding: 8px 16px;
            cursor: pointer;
            border-radius: 4px 4px 0 0;
            font-size: 13px;
            display: flex;
            align-items: center;
            gap: 6px;
            white-space: nowrap;
        }
        .file-tab:hover {
            background: var(--vscode-tab-hoverBackground, #383838);
        }
        .file-tab.active {
            background: var(--vscode-tab-activeBackground, #1e1e1e);
            color: var(--vscode-tab-activeForeground, #fff);
            border-bottom: 2px solid var(--vscode-focusBorder, #007fd4);
        }
        .comment-badge {
            background: var(--vscode-badge-background, #4d4d4d);
            color: var(--vscode-badge-foreground, #fff);
            padding: 2px 6px;
            border-radius: 10px;
            font-size: 11px;
            min-width: 18px;
            text-align: center;
        }
        .file-content {
            display: none;
        }
        .file-content.active {
            display: block;
        }
        .file-header {
            padding: 10px 20px;
            background: var(--vscode-editorGroupHeader-tabsBackground, #252526);
            border-bottom: 1px solid var(--vscode-panel-border, #454545);
            display: flex;
            align-items: center;
            gap: 15px;
        }
        .file-path {
            font-family: 'Consolas', monospace;
            font-size: 13px;
        }
        .change-type {
            font-size: 11px;
            padding: 2px 8px;
            border-radius: 3px;
            font-weight: 600;
        }
        .change-type.add { background: #2ea043; color: white; }
        .change-type.edit { background: #d29922; color: black; }
        .change-type.delete { background: #f85149; color: white; }
        .file-comments-count {
            margin-left: auto;
            font-size: 12px;
            color: var(--vscode-descriptionForeground, #888);
        }
        .code-container {
            font-family: 'Consolas', 'Courier New', monospace;
            font-size: 13px;
            line-height: 1.5;
            overflow-x: auto;
        }
        .line-wrapper {
            border-left: 3px solid transparent;
        }
        .line-wrapper.has-comment {
            border-left-color: var(--vscode-editorWarning-foreground, #cca700);
            background: rgba(204, 167, 0, 0.1);
        }
        .line {
            display: flex;
            min-height: 22px;
        }
        .line:hover {
            background: var(--vscode-list-hoverBackground, #2a2d2e);
        }
        .line-number {
            min-width: 50px;
            padding: 0 10px;
            text-align: right;
            color: var(--vscode-editorLineNumber-foreground, #858585);
            user-select: none;
            background: var(--vscode-editorGutter-background, #1e1e1e);
            border-right: 1px solid var(--vscode-panel-border, #454545);
        }
        .line-content {
            padding: 0 10px;
            white-space: pre;
            flex: 1;
        }
        .inline-comment {
            margin: 5px 0 5px 50px;
            padding: 12px 15px;
            border-radius: 6px;
            border-left: 4px solid;
        }
        .inline-comment.critical {
            background: rgba(248, 81, 73, 0.15);
            border-left-color: #f85149;
        }
        .inline-comment.warning {
            background: rgba(210, 153, 34, 0.15);
            border-left-color: #d29922;
        }
        .inline-comment.suggestion {
            background: rgba(56, 139, 253, 0.15);
            border-left-color: #388bfd;
        }
        .comment-header {
            display: flex;
            align-items: center;
            gap: 8px;
            margin-bottom: 8px;
        }
        .severity-icon {
            font-size: 14px;
        }
        .severity-label {
            font-size: 11px;
            font-weight: 600;
            text-transform: uppercase;
        }
        .post-btn {
            margin-left: auto;
            background: var(--vscode-button-secondaryBackground, #3a3d41);
            color: var(--vscode-button-secondaryForeground, #fff);
            border: none;
            padding: 4px 10px;
            border-radius: 3px;
            cursor: pointer;
            font-size: 11px;
        }
        .post-btn:hover {
            background: var(--vscode-button-secondaryHoverBackground, #45494e);
        }
        .comment-body {
            font-size: 13px;
            line-height: 1.5;
            color: var(--vscode-editor-foreground, #d4d4d4);
        }
        .suggested-code {
            margin-top: 10px;
            background: var(--vscode-textCodeBlock-background, #2d2d2d);
            border-radius: 4px;
            overflow: hidden;
        }
        .suggested-header {
            padding: 6px 10px;
            background: rgba(255,255,255,0.05);
            font-size: 11px;
            font-weight: 600;
            color: var(--vscode-textLink-foreground, #3794ff);
        }
        .suggested-code pre {
            padding: 10px;
            margin: 0;
            font-size: 12px;
            overflow-x: auto;
            white-space: pre-wrap;
        }
        /* SFI (Secure Future Initiative) Badge Styles */
        .sfi-badge {
            display: flex;
            align-items: center;
            gap: 6px;
            padding: 6px 10px;
            margin: 8px 0;
            background: linear-gradient(135deg, rgba(0, 120, 212, 0.15), rgba(138, 43, 226, 0.15));
            border: 1px solid rgba(0, 120, 212, 0.3);
            border-radius: 4px;
            font-size: 11px;
        }
        .sfi-icon {
            font-size: 14px;
        }
        .sfi-label {
            font-weight: 700;
            color: var(--vscode-textLink-foreground, #3794ff);
            text-transform: uppercase;
            letter-spacing: 0.5px;
        }
        .sfi-pillar {
            color: #ff9500;
            font-weight: 600;
        }
        .sfi-principle {
            color: #a855f7;
            font-weight: 500;
        }
        /* Duplicate comment styles */
        .inline-comment.is-duplicate {
            opacity: 0.7;
            border-style: dashed;
        }
        .duplicate-badge {
            display: flex;
            align-items: center;
            gap: 6px;
            padding: 6px 10px;
            margin: 8px 0;
            background: linear-gradient(135deg, rgba(128, 128, 128, 0.2), rgba(100, 100, 100, 0.2));
            border: 1px dashed rgba(128, 128, 128, 0.5);
            border-radius: 4px;
            font-size: 11px;
            color: var(--vscode-descriptionForeground, #888);
        }
        .duplicate-icon {
            font-size: 14px;
        }
        .duplicate-text {
            color: var(--vscode-descriptionForeground, #888);
        }
        .duplicate-text strong {
            color: var(--vscode-textLink-foreground, #3794ff);
        }
        .post-btn.disabled {
            background: var(--vscode-button-secondaryBackground, #3a3d41);
            color: var(--vscode-descriptionForeground, #888);
            cursor: not-allowed;
            opacity: 0.6;
            padding: 4px 10px;
            border-radius: 4px;
            font-size: 11px;
        }
        .summary-panel {
            padding: 15px 20px;
            background: var(--vscode-sideBar-background, #252526);
            border-bottom: 1px solid var(--vscode-panel-border, #454545);
        }
        .summary-title {
            font-size: 14px;
            font-weight: 600;
            margin-bottom: 10px;
        }
        .summary-grid {
            display: grid;
            grid-template-columns: repeat(auto-fit, minmax(150px, 1fr));
            gap: 10px;
        }
        .summary-item {
            display: flex;
            align-items: center;
            gap: 8px;
            font-size: 13px;
        }
    </style>
</head>
<body>
    <div class="header">
        <h1>📝 PR #${reviewData.prId}: ${reviewData.title || 'Code Review'}</h1>
        <div class="header-actions">
            <button class="header-btn" onclick="postAllComments()">📤 Post All Comments to PR</button>
        </div>
    </div>
    
    <div class="stats">
        <div class="stat-item">📁 <strong>${files.length}</strong> files</div>
        <div class="stat-item">💬 <strong>${comments.length}</strong> comments</div>
        <div class="stat-item">🔴 <strong>${comments.filter(c => c.severity === 'critical').length}</strong> critical</div>
        <div class="stat-item">🟡 <strong>${comments.filter(c => c.severity === 'warning').length}</strong> warnings</div>
        <div class="stat-item">🔵 <strong>${comments.filter(c => c.severity === 'suggestion').length}</strong> suggestions</div>
    </div>

    <div class="file-tabs">
        ${fileTabsHtml}
    </div>

    ${fileContentsHtml}

    <script>
        const vscode = acquireVsCodeApi();

        // Tab switching
        document.querySelectorAll('.file-tab').forEach(tab => {
            tab.addEventListener('click', () => {
                const fileIndex = tab.dataset.file;
                
                // Update active tab
                document.querySelectorAll('.file-tab').forEach(t => t.classList.remove('active'));
                tab.classList.add('active');
                
                // Update active content
                document.querySelectorAll('.file-content').forEach(c => c.classList.remove('active'));
                document.querySelector(\`.file-content[data-file="\${fileIndex}"]\`).classList.add('active');
            });
        });

        function postComment(comment) {
            vscode.postMessage({ command: 'postComment', comment: comment });
        }

        function postAllComments() {
            vscode.postMessage({ command: 'postAllComments' });
        }
    </script>
</body>
</html>`;
    }

    private async handleRequest(
        request: vscode.ChatRequest,
        context: vscode.ChatContext,
        stream: vscode.ChatResponseStream,
        token: vscode.CancellationToken
    ): Promise<vscode.ChatResult> {
        const command = request.command;

        try {
            switch (command) {
                case 'bug':
                    return await this.handleBugCommand(request, stream, token);
                case 'review':
                    return await this.handleReviewCommand(request, stream, token);
                case 'review_local':
                    return await this.handleReviewLocalCommand(request, stream, token);
                case 'address_pr_review':
                    return await this.handleAddressPrReviewCommand(request, stream, token);
                case 'task':
                    return await this.handleTaskCommand(request, stream, token);
                case 'analyze':
                    return await this.handleAnalyzeCommand(request, stream, token);
                case 'setup':
                    return await this.handleSetupCommand(stream);
                case 'setup_repo':
                    return await this.handleSetupRepoCommand(request, stream, token);
                case 's360':
                    return await this.handleS360Command(request, stream, token);
                case 'logs':
                    return await this.handleLogsCommand(request, stream, token);
                case 'ecs':
                    return await this.handleEcsCommand(request, stream, token);
                case 'prs':
                    return await this.handlePrsCommand(request, stream, token);
                case 'analyse_pr_implementation':
                    return await this.handleAnalysePrImplementationCommand(request, stream, token);
                case 'prs_index_check':
                    return await this.handlePrsIndexCheckCommand(request, stream, token);
                case 'build_code_review_guidelines':
                    return await this.handleBuildGuidelinesCommand(request, stream, token);
                case 'forgex_icm':
                    return await this.handleForgeXIcmCommand(request, stream, token);
                case 'test_icm_mcp':
                    return await this.handleTestIcmMcpCommand(request, stream, token);
                default:
                    return await this.handleGeneralQuery(request, stream, token);
            }
        } catch (error) {
            stream.markdown(`❌ **Error**: ${error instanceof Error ? error.message : 'Unknown error occurred'}`);
            return { errorDetails: { message: String(error) } };
        }
    }

    /**
     * Handle /prs command - Search pull requests across accessible ADO projects and summarize implementation approach.
     */
    private async handlePrsCommand(
        request: vscode.ChatRequest,
        stream: vscode.ChatResponseStream,
        token: vscode.CancellationToken
    ): Promise<vscode.ChatResult> {
        const query = request.prompt.trim();
        if (!query) {
            stream.markdown('⚠️ Please provide a PR search query. Usage: `/prs <query>`\n');
            stream.markdown('Example: `/prs add SSO scopes auto-detection`\n');
            return {};
        }

        if (!SetupWizard.isConfigured()) {
            stream.markdown('⚠️ **Azure DevOps not configured**\n\nRun `/setup` first to configure your ADO organization and sign in.\n');
            stream.button({ title: 'Run Setup', command: 'micy.setup' });
            return {};
        }

        const headers = await getADOAuthHeaders();
        if (!headers) {
            stream.markdown('❌ Failed to get ADO auth header. Please run `/setup` and sign in.\n');
            stream.button({ title: 'Run Setup', command: 'micy.setup' });
            return {};
        }

        const organization = SetupWizard.getConfig().organization;
        if (!organization) {
            stream.markdown('❌ Missing ADO organization. Please run `/setup`.\n');
            stream.button({ title: 'Run Setup', command: 'micy.setup' });
            return {};
        }

        stream.markdown(`## PR Search (Semantic)\n\n**Query:** ${query}\n\n`);

        {
            const cfg = vscode.workspace.getConfiguration('micy');
            const perProjectPrLimit = Math.max(1, Number(cfg.get('prs.indexPerProjectLimit', 500)) || 500);
            const maxAgeDays = Math.max(1, Number(cfg.get('prs.indexMaxAgeDays', 730)) || 730);
            const rawMaxTotal = Number(cfg.get('prs.indexMaxTotal', 1000));
            const maxTotal = Number.isFinite(rawMaxTotal) ? rawMaxTotal : 1000;
            const maxTotalLabel = maxTotal <= 0 ? 'unlimited' : String(Math.max(1, Math.round(maxTotal)));
            stream.markdown(`**Index window:** last ${maxAgeDays} days; **Max total:** ${maxTotalLabel}; **Per-project fetch cap:** ${perProjectPrLimit}\n\n`);
            if (maxTotal > 0 && Math.round(maxTotal) === 1000) {
                stream.markdown('Tip: if you expect more PRs in this window, increase `micy.prs.indexMaxTotal` or set it to `0` for no cap.\n\n');
            }
        }

        // Optional query-scoped mode: fetch ALL PRs matching the query from ADO (server-side searchText),
        // index only those PRs, then run semantic search on that result set.
        const cfg = vscode.workspace.getConfiguration('micy');
        const useAdoQueryScopedSearch = Boolean(cfg.get<boolean>('prs.useAdoQueryScopedSearch', false));
        if (useAdoQueryScopedSearch) {
            const projectsValue = cfg.get<unknown>('prs.indexProjects', []);
            const projectNames = Array.isArray(projectsValue)
                ? projectsValue.map(v => String(v).trim()).filter(Boolean)
                : [];

            stream.markdown('**Mode:** ADO query-scoped semantic search (fetch all matches, status=all, all branches)\n\n');
            stream.progress('Fetching matching PRs from ADO and building query-scoped semantic index…');

            try {
                const build = await buildPrSemanticIndexForQuery(
                    this.context,
                    organization,
                    headers,
                    token,
                    query,
                    {
                        // Query-scoped search should not be constrained by maxAgeDays unless the user wants it.
                        maxAgeDays: undefined,
                        perProjectPrLimit: 200_000,
                        projectNames,
                        onProgress: (u) => {
                            if (token.isCancellationRequested) return;
                            stream.progress(u.message);
                        }
                    }
                );

                const semanticHits = await searchPrSemanticIndexForQuery(this.context, build.indexKey, query, token, { topK: 12 });
                const hits = semanticHits.map(h => ({ pr: h.pr, score: Math.round(h.score * 1000) / 1000, highlights: ['semantic', 'ado-query'] }));

                if (!hits.length) {
                    stream.markdown('No matching PRs found in your accessible projects (ADO query-scoped).\n');
                    return {};
                }

                stream.markdown(`### Top Matches (Semantic) — ADO Query Results (${build.prCount} PRs indexed)\n\n`);
                for (const hit of hits.slice(0, 5)) {
                    const pr = hit.pr;
                    const link = pr.webUrl ?? `${pr.organization}/${encodeURIComponent(pr.project)}/_git/${encodeURIComponent(pr.repoName)}/pullrequest/${pr.pullRequestId}`;
                    const author = pr.createdBy?.displayName ?? pr.createdBy?.uniqueName ?? 'unknown';
                    stream.markdown(`- [${pr.project}/${pr.repoName} #${pr.pullRequestId} — ${pr.title}](${link}) (score ${hit.score}, by ${author}; semantic)\n`);
                }
                return {};
            } catch (e) {
                const msg = e instanceof Error ? e.message : String(e);
                stream.markdown(`❌ Failed to fetch/query-index PRs from ADO: ${msg}\n`);
                return {};
            }
        }

        // Index-only flow:
        // - If index exists, search it.
        // - If index doesn't exist, build it from ADO (once) then search it.
        const indexPath = getPrSemanticIndexFilePath(this.context);
        let indexStat: vscode.FileStat | null = null;
        try {
            indexStat = await vscode.workspace.fs.stat(vscode.Uri.file(indexPath));
        } catch {
            indexStat = null;
        }

        const snapshot = await getPrSemanticIndexSnapshot(this.context).catch(() => null);
        const hasIndex = Boolean(snapshot?.count);

        if (hasIndex) {
            stream.markdown('**Semantic index:** ✅ available\n\n');
            stream.button({ title: 'Rebuild PR Semantic Index', command: 'micy.prs.buildSemanticIndex' });
            stream.markdown('  ');
            stream.button({ title: 'Select Projects for PR Index', command: 'micy.prs.selectIndexProjects' });
            stream.markdown('  ');
            stream.button({ title: 'Clear PR Semantic Index', command: 'micy.prs.clearSemanticIndex' });
            stream.markdown('  ');
            stream.button({ title: 'Open PR Index Debug Logs', command: 'micy.prs.showIndexDebugLogs' });
            stream.markdown('\n');
        } else {
            if (indexStat) {
                stream.markdown('**Semantic index:** ⚠️ index file exists but could not be read (it may be corrupted)\n\n');
                stream.markdown('Tip: try clearing the index and rebuilding.\n\n');
                stream.button({ title: 'Clear PR Semantic Index', command: 'micy.prs.clearSemanticIndex' });
                stream.markdown('  ');
                stream.button({ title: 'Rebuild PR Semantic Index', command: 'micy.prs.buildSemanticIndex' });
                stream.markdown('\n\n');
            } else {
                stream.markdown('**Semantic index:** ❌ not built yet\n\n');
            }

            stream.progress('Building semantic PR index (first run downloads model)...');
            try {
                const cfg = vscode.workspace.getConfiguration('micy');
                const perProjectPrLimit = Math.max(1, Number(cfg.get('prs.indexPerProjectLimit', 500)) || 500);
                const maxAgeDays = Math.max(1, Number(cfg.get('prs.indexMaxAgeDays', 730)) || 730);
                const rawMaxTotal = Number(cfg.get('prs.indexMaxTotal', 1000));
                const maxTotal = Number.isFinite(rawMaxTotal) ? rawMaxTotal : 1000;

                // Respect configured project selection for auto-build.
                // If user never configured it, prompt BEFORE indexing (to avoid indexing everything by surprise).
                const inspected = cfg.inspect<unknown>('prs.indexProjects');
                const hasExplicitProjectSetting = inspected?.globalValue !== undefined;
                if (!hasExplicitProjectSetting) {
                    const pick = await vscode.window.showQuickPick(
                        [
                            { label: 'Index all accessible projects', description: 'Broader search; may take longer on first build' },
                            { label: 'Select projects…', description: 'Choose which projects to include in PR indexing' }
                        ],
                        {
                            title: 'Micy: PR Index Projects',
                            placeHolder: 'Choose which projects to index for /prs'
                        }
                    );

                    if (!pick) {
                        stream.markdown('⚠️ Index build cancelled (no project selection).\n');
                        return {};
                    }

                    if (pick.label === 'Select projects…') {
                        await vscode.commands.executeCommand('micy.prs.selectIndexProjects');
                    } else {
                        // Persist explicit "all projects" to avoid reprompting.
                        await cfg.update('prs.indexProjects', [], vscode.ConfigurationTarget.Global);
                    }
                }

                const projectsValue = cfg.get<unknown>('prs.indexProjects', []);
                const projectNames = Array.isArray(projectsValue)
                    ? projectsValue.map(v => String(v).trim()).filter(Boolean)
                    : [];

                await buildPrSemanticIndex(
                    this.context,
                    organization,
                    headers,
                    token,
                    {
                        perProjectPrLimit,
                        maxAgeDays,
                        maxTotal,
                        projectNames,
                        onProgress: (u) => {
                            if (token.isCancellationRequested) return;
                            if (typeof u.percent === 'number') {
                                stream.progress(`${u.message}`);
                            } else {
                                stream.progress(u.message);
                            }
                        }
                    }
                );
                stream.markdown('✅ Built semantic index.\n\n');
                stream.button({ title: 'Rebuild PR Semantic Index', command: 'micy.prs.buildSemanticIndex' });
                stream.markdown('\n');
            } catch (e) {
                const msg = e instanceof Error ? e.message : String(e);
                stream.markdown(`❌ Failed to build semantic PR index: ${msg}\n`);
                stream.button({ title: 'Try Build PR Semantic Index', command: 'micy.prs.buildSemanticIndex' });
                return {};
            }
        }

        stream.progress('Searching semantic index...');

        let hits: AdoPullRequestSearchHit[] = [];
        try {
            const semanticHits = await searchPrSemanticIndex(this.context, query, token, { topK: 12 });
            hits = semanticHits.map(h => ({ pr: h.pr, score: Math.round(h.score * 1000) / 1000, highlights: ['semantic'] }));
        } catch (e) {
            const msg = e instanceof Error ? e.message : String(e);
            stream.markdown(`❌ Failed to search semantic index: ${msg}\n`);
            return {};
        }

        // If the global index doesn't find anything, fall back to a query-scoped index:
        // fetch ALL PRs matching the query from ADO (SDK rest client), embed them, then search.
        if (!hits.length) {
            stream.markdown('No matches in the global semantic index. Fetching matching PRs from ADO (query-scoped)…\n\n');

            const cfg = vscode.workspace.getConfiguration('micy');
            const projectsValue = cfg.get<unknown>('prs.indexProjects', []);
            const projectNames = Array.isArray(projectsValue)
                ? projectsValue.map(v => String(v).trim()).filter(Boolean)
                : [];

            try {
                const build = await buildPrSemanticIndexForQuery(
                    this.context,
                    organization,
                    headers,
                    token,
                    query,
                    {
                        // For query-scoped search, do not constrain by age unless user explicitly configured maxAgeDays.
                        maxAgeDays: undefined,
                        perProjectPrLimit: 200_000,
                        projectNames,
                        onProgress: (u) => {
                            if (token.isCancellationRequested) return;
                            stream.progress(u.message);
                        }
                    }
                );

                const queryHits = await searchPrSemanticIndexForQuery(this.context, build.indexKey, query, token, { topK: 12 });
                hits = queryHits.map(h => ({ pr: h.pr, score: Math.round(h.score * 1000) / 1000, highlights: ['semantic', 'ado-query'] }));
                stream.markdown(`✅ Query-scoped index built (${build.prCount} PRs).\n\n`);
            } catch (e) {
                const msg = e instanceof Error ? e.message : String(e);
                stream.markdown(`❌ Failed to fetch/query-index PRs from ADO: ${msg}\n`);
                return {};
            }
        }

        if (!hits.length) {
            stream.markdown('No matching PRs found in your accessible projects (within the recent window).\n');
            stream.markdown('Tip: try fewer keywords or a distinctive term from the PR title.\n');
            return {};
        }

        stream.markdown('### Top Matches (Semantic)\n\n');
        for (const hit of hits.slice(0, 5)) {
            const pr = hit.pr;
            const link = pr.webUrl ?? `${pr.organization}/${encodeURIComponent(pr.project)}/_git/${encodeURIComponent(pr.repoName)}/pullrequest/${pr.pullRequestId}`;
            const author = pr.createdBy?.displayName ?? pr.createdBy?.uniqueName ?? 'unknown';
            const highlight = hit.highlights?.length ? `; ${hit.highlights.slice(0, 4).join(', ')}` : '';
            stream.markdown(`- [${pr.project}/${pr.repoName} #${pr.pullRequestId} — ${pr.title}](${link}) (score ${hit.score}, by ${author}${highlight})\n`);

            // Convenience: jump straight into PR implementation analysis.
            stream.button({
                title: `Analyze #${pr.pullRequestId} Implementation`,
                command: 'micy.openCopilotHandoffChat',
                arguments: [`@micy /analyse_pr_implementation ${link}`]
            });
            stream.markdown('\n');
        }

        // Deep dive into the top few PRs to extract code/context.
        const deepDive = hits.slice(0, 3);
        stream.progress('Fetching changed files and building implementation summary...');

        const prContexts: Array<{
            pr: AdoPullRequestSearchHit['pr'];
            changedFiles: string[];
            snippets: Array<{ path: string; excerpt: string }>;
        }> = [];

        for (const hit of deepDive) {
            const pr = hit.pr;
            let changedFiles: string[] = [];
            const snippets: Array<{ path: string; excerpt: string }> = [];

            try {
                const files = await getPullRequestChangedFiles(pr, headers, token);
                changedFiles = files.map(f => f.path).slice(0, 25);

                const commitId = await getPullRequestSourceCommitId(pr, headers, token);
                if (commitId) {
                    const snippetTargets = changedFiles
                        .filter(p => /\.(ts|tsx|js|jsx|py|cs|java|kt|kts|md|json|yml|yaml)$/i.test(p))
                        .slice(0, 8);

                    for (const filePath of snippetTargets) {
                        const content = await getRepositoryItemContent(pr, filePath, commitId, headers, token);
                        if (!content) continue;
                        const trimmed = content.length > 6000 ? content.slice(0, 6000) + '\n...<truncated>' : content;
                        snippets.push({ path: filePath, excerpt: trimmed });
                    }
                }
            } catch {
                // Best-effort only.
            }

            prContexts.push({ pr, changedFiles, snippets });
        }

        const model = request.model ?? (await vscode.lm.selectChatModels({ vendor: 'copilot', family: 'gpt-4o' }))[0];
        if (!model) {
            stream.markdown('\n⚠️ No language model available to summarize implementation. Showing PR matches only.\n');
            return {};
        }

        const summaryPromptParts: string[] = [];
        summaryPromptParts.push('You are an experienced software engineer.');
        summaryPromptParts.push('Given a user query and several Azure DevOps pull requests (with changed files and code excerpts), explain the likely implementation approach used in those PRs.');
        summaryPromptParts.push('Focus on architecture, key components touched, main steps, and patterns.');
        summaryPromptParts.push('Output format:');
        summaryPromptParts.push('1) A short high-level approach (5-8 bullets).');
        summaryPromptParts.push('2) Then per PR: a 3-5 bullet summary of what was implemented and where.');
        summaryPromptParts.push('Be concrete and reference file paths shown.');
        summaryPromptParts.push('Do not invent details that are not present.');
        summaryPromptParts.push('');
        summaryPromptParts.push(`User query: ${query}`);
        summaryPromptParts.push('');

        for (const ctx of prContexts) {
            const pr = ctx.pr;
            summaryPromptParts.push(`PR: ${pr.project}/${pr.repoName} #${pr.pullRequestId}`);
            summaryPromptParts.push(`Title: ${pr.title}`);
            if (pr.description) summaryPromptParts.push(`Description: ${pr.description}`);
            summaryPromptParts.push(`Changed files (sample): ${ctx.changedFiles.slice(0, 25).join(', ') || '(unknown)'}`);
            for (const snip of ctx.snippets) {
                summaryPromptParts.push(`\nFile: ${snip.path}\n\n${snip.excerpt}\n`);
            }
            summaryPromptParts.push('\n---\n');
        }

        const summaryPrompt = summaryPromptParts.join('\n');
        const messages = [vscode.LanguageModelChatMessage.User(summaryPrompt)];

        const resp = await model.sendRequest(messages, {}, token);
        let text = '';
        for await (const part of resp.text) {
            text += part;
        }

        stream.markdown('\n### Implementation Approach (from PRs)\n\n');
        stream.markdown(text + '\n');
        return {};
    }

    /**
     * Handle /analyse_pr_implementation - Fetch PR details + changed file contents from ADO,
     * compare with current workspace files (when present), and suggest how to implement similar changes.
     */
    private async handleAnalysePrImplementationCommand(
        request: vscode.ChatRequest,
        stream: vscode.ChatResponseStream,
        token: vscode.CancellationToken
    ): Promise<vscode.ChatResult> {
        const prUrl = request.prompt.trim().split(/\s+/)[0] || '';
        if (!prUrl) {
            stream.markdown('⚠️ Please provide an ADO PR URL. Usage: `/analyse_pr_implementation <ADO-PR-URL>`\n');
            return {};
        }

        if (!SetupWizard.isConfigured()) {
            stream.markdown('⚠️ **Azure DevOps not configured**\n\nRun `/setup` first to configure your ADO connection.\n');
            stream.button({ title: 'Run Setup', command: 'micy.setup' });
            return {};
        }

        stream.markdown(`# 🧠 Analyze PR Implementation\n\n`);
        stream.markdown(`**PR:** ${prUrl}\n\n`);
        stream.progress('Fetching PR details from Azure DevOps...');

        const prData = await this.fetchPRData(prUrl);
        if (!prData.success || !prData.prId || !prData.project || !prData.organization) {
            const error = prData.error || 'Failed to fetch PR details.';
            stream.markdown(`❌ **Error**: ${error}\n`);
            return { errorDetails: { message: error } };
        }

        const totalFiles = prData.totalFiles ?? (prData.files?.length || 0);
        stream.markdown(`### PR #${prData.prId}: ${prData.title || ''}\n\n`);
        stream.markdown(`**Author**: ${prData.author || 'Unknown'}\n`);
        stream.markdown(`**Branch**: ${prData.sourceBranch || ''} → ${prData.targetBranch || ''}\n`);
        stream.markdown(`**Files Changed (loaded)**: ${totalFiles}\n\n`);

        if (!prData.files || prData.files.length === 0) {
            stream.markdown('⚠️ No changed files were returned for this PR.\n');
            return {};
        }

        const workspaceFolder = vscode.workspace.workspaceFolders?.[0]?.uri;
        if (!workspaceFolder) {
            stream.markdown('⚠️ No workspace folder is open. I can analyze the PR, but cannot compare against local repo context.\n\n');
        }

        // Read small, high-signal local repo context (dependency/config manifests) when available.
        // Keep this generic so the analysis works for any repo language/framework.
        const localContextFiles: Array<{ path: string; content: string }> = [];
        const tryReadLocalTextFile = async (relativePath: string, maxChars: number) => {
            if (!workspaceFolder) return;
            try {
                const fileUri = vscode.Uri.joinPath(workspaceFolder, ...relativePath.split('/'));
                const bytes = await vscode.workspace.fs.readFile(fileUri);
                let content = bytes.toString();
                if (content.length > maxChars) content = content.slice(0, maxChars) + '\n... (truncated)';
                localContextFiles.push({ path: relativePath, content });
            } catch {
                // ignore
            }
        };

        if (workspaceFolder) {
            const localContextCandidates = [
                // JavaScript / TypeScript
                'package.json',
                'pnpm-workspace.yaml',
                'pnpm-lock.yaml',
                'yarn.lock',
                'package-lock.json',
                'tsconfig.json',
                // Python
                'pyproject.toml',
                'requirements.txt',
                'Pipfile',
                // .NET
                'Directory.Build.props',
                'Directory.Build.targets',
                // Java / Kotlin
                'pom.xml',
                'build.gradle',
                'build.gradle.kts',
                'settings.gradle',
                'settings.gradle.kts',
                // Go / Rust
                'go.mod',
                'Cargo.toml',
                // Ruby / PHP
                'Gemfile',
                'composer.json',
                // General
                'README.md',
                '.env.example'
            ];

            // Read a subset with conservative truncation limits (lockfiles can be huge).
            for (const relPath of localContextCandidates) {
                const maxChars = /lock\.|package-lock\.json|yarn\.lock/i.test(relPath) ? 4000 : 8000;
                await tryReadLocalTextFile(relPath, maxChars);
            }
        }

        // Build file comparisons (PR blob content vs local workspace file content).
        stream.progress('Reading matching workspace files for context...');

        const isHighSignalFile = (p: string) => {
            // Include both code and dependency/config manifests that are needed to reason about SDK integration/auth.
            return /\.(ts|tsx|js|jsx|py|cs|java|kt|kts|md|json|yml|yaml|toml|xml|csproj|fsproj|vbproj|props|targets|sln|gradle|kts|config)$/i.test(p);
        };

        const scorePrFileForAnalysis = (p: string) => {
            const path = (p || '').toLowerCase();
            let score = 0;
            // SDK/deps
            if (path.includes('package.json') || path.endsWith('pom.xml') || path.endsWith('go.mod') || path.endsWith('cargo.toml')) score += 50;
            if (path.endsWith('.csproj') || path.endsWith('.props') || path.endsWith('.targets') || path.endsWith('.sln')) score += 45;
            if (path.endsWith('build.gradle') || path.endsWith('build.gradle.kts') || path.endsWith('settings.gradle') || path.endsWith('settings.gradle.kts')) score += 45;
            if (path.includes('requirements.txt') || path.includes('pyproject.toml') || path.includes('pipfile')) score += 45;

            // Integration wiring
            if (/(startup|program|main|app|bootstrap|servicecollection|dependency|di|extensions?)\b/.test(path)) score += 35;
            if (/(controller|route|handler|endpoint|api|client)\b/.test(path)) score += 25;

            // Auth
            if (/(auth|oauth|oidc|msal|token|credential|managedidentity|identity|certificate|secret|keyvault|pat)\b/.test(path)) score += 40;

            // Observability / logs
            if (/(logs?|telemetry|trace|span|kusto|kql|dgrep|event|metric)\b/.test(path)) score += 15;

            // Docs can help confirm intended integration
            if (path.endsWith('readme.md') || path.endsWith('.md')) score += 8;

            return score;
        };

        const candidates = prData.files
            .filter(f => isHighSignalFile(f.path || ''))
            .slice()
            .sort((a, b) => scorePrFileForAnalysis(b.path || '') - scorePrFileForAnalysis(a.path || ''))
            .slice(0, 18);

        const fileComparisons: Array<{ path: string; changeType: string; prContent?: string; localContent?: string; localFound: boolean }> = [];
        for (const f of candidates) {
            if (token.isCancellationRequested) break;

            const adoPath = normalizeAdoRepoPath(f.path);
            const rel = adoPath.startsWith('/') ? adoPath.slice(1) : adoPath;

            let localContent: string | undefined;
            let localFound = false;
            if (workspaceFolder && rel) {
                try {
                    const fileUri = vscode.Uri.joinPath(workspaceFolder, ...rel.split('/'));
                    const bytes = await vscode.workspace.fs.readFile(fileUri);
                    localContent = bytes.toString();
                    if (localContent.length > 5000) localContent = localContent.slice(0, 5000) + '\n... (truncated)';
                    localFound = true;
                } catch {
                    localFound = false;
                }
            }

            const prContent = (f.content || '').trim() ? f.content : undefined;
            fileComparisons.push({ path: adoPath, changeType: f.changeType, prContent, localContent, localFound });
        }

        stream.markdown('---\n\n');
        stream.markdown('**Changed files (sample for analysis):**\n');
        for (const f of fileComparisons) {
            stream.markdown(`- \`${f.path}\` (${f.changeType})${f.localFound ? '' : ' — (not found locally)'}\n`);
        }
        stream.markdown('\n---\n\n');

        const model = request.model ?? (await vscode.lm.selectChatModels({ vendor: 'copilot', family: 'gpt-4o' }))[0];
        if (!model) {
            stream.markdown('⚠️ No language model available. Cannot generate implementation guidance.\n');
            return {};
        }

        stream.progress('Analyzing PR implementation and mapping to this repo...');

        const promptParts: string[] = [];
        promptParts.push('You are an experienced software engineer.');
        promptParts.push('Analyze the implementation in the provided Azure DevOps PR and suggest how to apply the same idea in the CURRENT workspace repository.');
        promptParts.push('Rules:');
        promptParts.push('- Use only the provided PR data and local workspace excerpts; do not invent details or code not shown.');
        promptParts.push('- If the SDK/auth mechanism cannot be determined from the provided text, explicitly say "unknown" and list the specific file(s) you would need to confirm it.');
        promptParts.push('- Prefer evidence-based statements: cite the file path(s) from the PR data that support your conclusions.');
        promptParts.push('- Keep it language/framework agnostic: infer the current repo\'s language/framework from the provided local context and tailor the implementation guidance accordingly.');
        promptParts.push('Output format (use these exact section headings):');
        promptParts.push('1) SDK Inventory (what SDKs/libraries are used/added in the PR, how they are referenced/installed, and what capabilities are used).');
        promptParts.push('2) SDK Integration (where and how the SDK is initialized/wired into the app: DI/registrations/configuration/startup hooks).');
        promptParts.push('3) Authentication (what auth mechanism is used: managed identity/OAuth/PAT/cert/etc; where credentials come from; how tokens are obtained/refreshed; any scopes/audiences/tenants).');
        promptParts.push('4) Functional Surface Area (what functionality the PR exposes and which SDK calls map to that: endpoints/commands/classes and the request/response shapes).');
        promptParts.push('5) Porting Plan for Current Repo (do we translate code across languages or adapt semantics; what is the equivalent implementation approach in this repo\'s language/framework).');
        promptParts.push('6) Implementation Sketch for Current Repo (provide concrete file paths and code blocks that would implement the same SDK integration + auth + key functionality in the current repo).');
        promptParts.push('7) Risks & Tests (edge cases, security considerations, and test cases; include example test code in the current repo\'s language if feasible).');
        promptParts.push('');
        promptParts.push(`PR title: ${prData.title || ''}`);
        promptParts.push(`PR description: ${prData.description || ''}`);
        promptParts.push(`PR branches: ${prData.sourceBranch || ''} -> ${prData.targetBranch || ''}`);
        promptParts.push('');

        if (localContextFiles.length) {
            promptParts.push('Current workspace context (dependency/config manifests; truncated):');
            for (const f of localContextFiles) {
                promptParts.push(`LOCAL_FILE: ${f.path}`);
                promptParts.push(f.content);
                promptParts.push('');
            }
        }

        for (const fc of fileComparisons) {
            promptParts.push(`FILE: ${fc.path} (${fc.changeType})`);
            promptParts.push('--- PR content (truncated) ---');
            promptParts.push(fc.prContent ?? '(not available)');
            promptParts.push('--- Local workspace content (truncated) ---');
            promptParts.push(fc.localContent ?? '(file not found in workspace)');
            promptParts.push('');
        }

        const prompt = promptParts.join('\n');
        const resp = await model.sendRequest([vscode.LanguageModelChatMessage.User(prompt)], {}, token);

        for await (const part of resp.text) {
            stream.markdown(part);
        }

        return {};
    }

    /**
     * Handle /prs_index_check - Debug helper to confirm if a PR is present in the local semantic index.
     */
    private async handlePrsIndexCheckCommand(
        request: vscode.ChatRequest,
        stream: vscode.ChatResponseStream,
        token: vscode.CancellationToken
    ): Promise<vscode.ChatResult> {
        const prUrl = request.prompt.trim().split(/\s+/)[0] || '';
        if (!prUrl) {
            stream.markdown('⚠️ Usage: `/prs_index_check <ADO-PR-URL>`\n');
            return {};
        }

        const parsed = parseADOUrl(prUrl);
        if (!parsed?.project || !parsed?.prId) {
            stream.markdown('❌ Could not parse project and PR ID from the URL. Please provide a full ADO PR URL.\n');
            return {};
        }

        const prIdNum = Number(parsed.prId);
        if (!Number.isFinite(prIdNum)) {
            stream.markdown('❌ PR ID parsed from URL is not a number.\n');
            return {};
        }

        stream.markdown('## PR Index Check\n\n');
        stream.markdown(`**PR:** ${prUrl}\n\n`);

        const snapshot = await getPrSemanticIndexSnapshot(this.context);
        if (!snapshot) {
            stream.markdown('**Semantic index:** ❌ not built or unreadable\n\n');
            stream.button({ title: 'Build PR Semantic Index', command: 'micy.prs.buildSemanticIndex' });
            return {};
        }

        stream.markdown(`**Semantic index:** ✅ loaded (${snapshot.count} PRs, model ${snapshot.modelId}, updated ${snapshot.updatedAtUtc})\n\n`);

        const matches = snapshot.prs.filter(p =>
            p.pullRequestId === prIdNum &&
            (p.project || '').toLowerCase() === (parsed.project || '').toLowerCase() &&
            (!parsed.repoName || (p.repoName || '').toLowerCase() === parsed.repoName.toLowerCase())
        );

        if (!matches.length) {
            stream.markdown('❌ **Not found in local semantic index**\n\n');
            stream.markdown('Most common reasons:\n');
            stream.markdown('- The index only includes the most recent N PRs (currently capped)\n');
            stream.markdown('- The PR is older than the index window\n');
            stream.markdown('- The project isn’t accessible with current auth\n\n');
            stream.button({ title: 'Rebuild PR Semantic Index', command: 'micy.prs.buildSemanticIndex' });
            return {};
        }

        const m = matches[0];
        stream.markdown('✅ **Found in local semantic index**\n\n');
        stream.markdown(`- ${m.project}/${m.repoName} #${m.pullRequestId} — ${m.title}\n`);
        if (m.creationDate) stream.markdown(`- created: ${m.creationDate}\n`);
        if (m.webUrl) stream.markdown(`- link: ${m.webUrl}\n`);
        return {};
    }

    private async handleBugCommand(
        request: vscode.ChatRequest,
        stream: vscode.ChatResponseStream,
        token: vscode.CancellationToken
    ): Promise<vscode.ChatResult> {
        const bugId = request.prompt.trim();
        
        if (!bugId) {
            stream.markdown('⚠️ Please provide an ADO Bug ID. Usage: `/bug <ADO-BUG-ID>`');
            return {};
        }

        // Check if ADO is configured
        if (!SetupWizard.isConfigured()) {
            stream.markdown('⚠️ **Azure DevOps not configured**\n\n');
            stream.markdown('Please run `/setup` first to configure your ADO connection.\n');
            return {};
        }

        stream.markdown(`# 🐛 SK Multi-Agent Bug Fix for ID: ${bugId}\n\n`);
        stream.markdown('*Using Semantic Kernel orchestrated agents to analyze, plan, fix, and review*\n\n');
        stream.markdown('---\n\n');

        try {
            // Get language model
            const [model] = await vscode.lm.selectChatModels({
                vendor: 'copilot',
                family: 'gpt-4o'
            });

            if (!model) {
                stream.markdown('❌ No language model available. Please ensure GitHub Copilot is active.\n');
                return {};
            }

            // Fetch bug details from ADO first
            stream.progress('Fetching bug details from Azure DevOps...');
            const bugDetails = await this.fetchBugDetails(bugId);

            if (!bugDetails.success) {
                stream.markdown(`❌ **Error**: ${bugDetails.error}\n`);
                return { errorDetails: { message: bugDetails.error || 'Failed to fetch bug' } };
            }

            stream.markdown(`## Bug Details\n\n`);
            stream.markdown(`**Title:** ${bugDetails.title}\n\n`);
            stream.markdown(`**Description:** ${bugDetails.description || 'No description'}\n\n`);
            if (bugDetails.reproSteps) {
                stream.markdown(`**Repro Steps:**\n${bugDetails.reproSteps}\n\n`);
            }
            stream.markdown('---\n\n');

            // Use SK Orchestrator for multi-agent workflow
            const skOrchestrator = this.getSKOrchestrator();
            const workspaceFolder = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;

            // Configure the SK orchestrator with the model and token
            skOrchestrator.configure(model, token);

            // Execute SK-based bug fix workflow
            stream.markdown('## 🤖 Agent Orchestration\n\n');
            stream.progress('Starting Semantic Kernel multi-agent workflow...');

            const result = await skOrchestrator.executeBugFix(
                {
                    id: bugId,
                    title: bugDetails.title || '',
                    description: bugDetails.description || '',
                    reproSteps: bugDetails.reproSteps,
                    stackTrace: bugDetails.stackTrace
                },
                stream
            );

            // Display results
            stream.markdown('\n---\n');
            stream.markdown('## 📊 Orchestration Results\n\n');
            
            if (result.success) {
                stream.markdown('✅ **Bug fix workflow completed successfully**\n\n');
                stream.markdown(`### Summary:\n\n${result.summary}\n\n`);
            } else {
                stream.markdown(`❌ **Bug fix workflow failed**\n\n${result.summary}\n\n`);
            }

            // Memory bank logs
            const memoryBankPath = workspaceFolder ? `${workspaceFolder}/.micy/memory_bank.md` : null;

            stream.markdown('\n---\n');
            stream.markdown('## 📁 Memory Bank\n\n');
            stream.markdown('Agent decisions and insights have been logged to `.micy/memory_bank.md`\n\n');
            if (memoryBankPath) {
                stream.button({
                    title: '📋 View Memory Bank',
                    command: 'vscode.open',
                    arguments: [vscode.Uri.file(memoryBankPath)]
                });
            }

            return {
                metadata: {
                    command: 'bug',
                    bugId: bugId,
                    status: result.success ? 'completed' : 'failed',
                    multiAgent: true,
                    orchestrator: 'semantic-kernel'
                }
            };

        } catch (error) {
            const errorMsg = error instanceof Error ? error.message : String(error);
            stream.markdown(`\n❌ **Error**: ${errorMsg}\n`);
            return { errorDetails: { message: errorMsg } };
        }
    }

    /**
     * Fetch bug details from Azure DevOps
     * Accepts either a numeric bug ID or a full ADO work item URL
     */
    private async fetchBugDetails(bugIdOrUrl: string): Promise<{
        success: boolean;
        error?: string;
        title?: string;
        description?: string;
        reproSteps?: string;
        stackTrace?: string;
        severity?: string;
        area?: string;
    }> {
        try {
            const config = SetupWizard.getConfig();
            if (!config || !config.organization) {
                return { success: false, error: 'ADO not configured. Please run /setup.' };
            }

            // Try to parse as URL first
            const parsedUrl = parseADOUrl(bugIdOrUrl);
            
            // Determine organization, project, and work item ID
            let organization = parsedUrl?.organization || config.organization;
            let project = parsedUrl?.project || config.project || '';
            let bugId = parsedUrl?.workItemId || bugIdOrUrl;
            
            // If no project found and input is just a number, we need project from somewhere
            if (!project && /^\d+$/.test(bugIdOrUrl)) {
                return { success: false, error: 'Could not determine project. Please provide a full ADO work item URL or configure a default project.' };
            }
            
            // Clean the bug ID - just the numeric part
            bugId = bugId.replace(/\D/g, '');
            
            if (!bugId) {
                return { success: false, error: 'Invalid bug ID format' };
            }
            
            // Build the URL - organization is the full URL, so we use it directly
            const url = `${organization}/${encodeAdoPathSegment(project)}/_apis/wit/workitems/${bugId}?api-version=7.0`;
            
            const headers = await getADOAuthHeaders();
            if (!headers) {
                return { success: false, error: 'Authentication failed. Please run /setup.' };
            }

            const response = await fetch(url, { headers });

            if (!response.ok) {
                return { success: false, error: `Failed to fetch bug: ${response.status} ${response.statusText}` };
            }

            const data = await response.json() as { fields?: Record<string, any> };
            const fields = data.fields || {};

            return {
                success: true,
                title: fields['System.Title'],
                description: fields['System.Description'] || fields['Microsoft.VSTS.TCM.ReproSteps'],
                reproSteps: fields['Microsoft.VSTS.TCM.ReproSteps'],
                stackTrace: fields['Microsoft.VSTS.TCM.SystemInfo'],
                severity: fields['Microsoft.VSTS.Common.Severity'],
                area: fields['System.AreaPath']
            };

        } catch (error) {
            return { success: false, error: error instanceof Error ? error.message : 'Unknown error' };
        }
    }

    /**
     * Map ADO severity to task priority
     */
    private mapSeverityToPriority(severity?: string): 'low' | 'medium' | 'high' | 'critical' {
        if (!severity) return 'medium';
        
        const sev = severity.toLowerCase();
        if (sev.includes('1') || sev.includes('critical')) return 'critical';
        if (sev.includes('2') || sev.includes('high')) return 'high';
        if (sev.includes('3') || sev.includes('medium')) return 'medium';
        return 'low';
    }

    /**
     * Handle /review_local command - review local uncommitted changes before raising PR
     */
    private async handleReviewLocalCommand(
        request: vscode.ChatRequest,
        stream: vscode.ChatResponseStream,
        token: vscode.CancellationToken
    ): Promise<vscode.ChatResult> {
        // Parse parameters: [staged|unstaged|all] [--guidelines=path]
        const args = request.prompt.trim().split(/\s+/);
        let scope = 'all';
        let customGuidelinesPath: string | undefined;

        for (const arg of args) {
            if (arg.startsWith('--guidelines=')) {
                customGuidelinesPath = arg.substring('--guidelines='.length);
            } else if (['staged', 'unstaged', 'all'].includes(arg.toLowerCase())) {
                scope = arg.toLowerCase();
            } else if (arg && !arg.startsWith('--')) {
                // Unknown positional argument - check if it could be a scope
                stream.markdown('⚠️ Invalid scope. Usage: `/review_local [staged|unstaged|all] [--guidelines=path/to/file.md]`\n\n');
                stream.markdown('- `staged` - Review only staged changes\n');
                stream.markdown('- `unstaged` - Review only unstaged changes\n');
                stream.markdown('- `all` - Review all changes (default)\n');
                stream.markdown('- `--guidelines=path` - Use custom guidelines file\n');
                return {};
            }
        }

        const workspaceFolder = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
        if (!workspaceFolder) {
            stream.markdown('❌ No workspace folder open. Please open a folder with a git repository.\n');
            return {};
        }

        stream.markdown(`# 🔍 Local Code Review\n\n`);
        stream.markdown(`*Reviewing ${scope === 'all' ? 'all' : scope} local changes before PR*\n\n`);
        if (customGuidelinesPath) {
            stream.markdown(`📋 **Using custom guidelines**: \`${customGuidelinesPath}\`\n\n`);
        }
        stream.progress('Fetching local git changes...');

        try {
            // Get changed files using git
            const changedFiles = await this.getLocalChangedFiles(workspaceFolder, scope);
            
            if (changedFiles.length === 0) {
                stream.markdown('ℹ️ **No changes found** to review.\n\n');
                if (scope === 'staged') {
                    stream.markdown('Try staging some files with `git add` or use `/review_local unstaged`.\n');
                } else if (scope === 'unstaged') {
                    stream.markdown('Try making some changes or use `/review_local staged`.\n');
                } else {
                    stream.markdown('Make some changes to your code and try again.\n');
                }
                return {};
            }

            // Display changed files
            stream.markdown(`### 📁 Files to Review (${changedFiles.length})\n\n`);
            stream.markdown('| File | Status | Lines |\n');
            stream.markdown('|------|--------|-------|\n');
            
            for (const file of changedFiles.slice(0, 15)) {
                const statusIcon = file.status === 'added' ? '➕' : file.status === 'deleted' ? '➖' : '✏️';
                const lineCount = file.content ? file.content.split('\n').length : 0;
                stream.markdown(`| ${statusIcon} \`${file.path}\` | ${file.status} | ${lineCount} |\n`);
            }
            
            if (changedFiles.length > 15) {
                stream.markdown(`| ... | +${changedFiles.length - 15} more | - |\n`);
            }
            stream.markdown('\n---\n\n');

            // Store local review data (different from PR review - no PR ID)
            lastReviewData = {
                prId: 'local',
                repoId: 'local',
                comments: [],
                files: changedFiles.map(f => ({
                    path: f.path,
                    changeType: f.status,
                    content: f.content || ''
                })),
                title: `Local Review - ${scope} changes`
            };

            // Use SK multi-agent system for comprehensive code review
            stream.markdown('## 🤖 SK Multi-Agent Code Review\n\n');
            stream.markdown('> ⏳ **Please wait...** Orchestrating specialized agents:\n');
            stream.markdown('> - 🐛 **Bugs & Quality Agent**: Logic errors, code quality, performance\n');
            stream.markdown('> - 🔒 **Security Agent**: Vulnerabilities with Microsoft SFI mapping\n');
            stream.markdown('> - 🔄 **DRY Agent**: Code duplication with refactored solutions\n');
            stream.markdown('> - 🧪 **Testing Agent**: Complete runnable unit tests\n\n');
            stream.progress('SK agents are reviewing your local changes...');

            // Load repository review guidelines
            let guidelines: ReviewGuidelines | null = null;
            try {
                const guidelinesService = this.getReviewGuidelinesService();
                
                // Use custom guidelines path if specified
                if (customGuidelinesPath) {
                    guidelines = await guidelinesService.loadGuidelinesFromPath(customGuidelinesPath);
                    stream.markdown(`📚 **Loaded custom guidelines** from \`${customGuidelinesPath}\`\n\n`);
                } else {
                    guidelines = await guidelinesService.loadGuidelines();
                    
                    if (guidelines.isNewlyCreated) {
                        stream.markdown(`📚 **Created review guidelines file**: \`.micy/review-guidelines.md\`\n`);
                        stream.markdown(`> Customize this file with your team's review standards.\n\n`);
                    } else {
                        const guidelinesCount = guidelines.codingStandards.length + 
                            guidelines.securityGuidelines.length + 
                            guidelines.namingConventions.length +
                            guidelines.testingRequirements.length +
                            guidelines.architecturalGuidelines.length;
                        if (guidelinesCount > 0) {
                            stream.markdown(`📚 **Loaded ${guidelinesCount} review guidelines** from repository\n`);
                        }
                        if (guidelines.learnedPatterns.length > 0) {
                            stream.markdown(`🧠 **${guidelines.learnedPatterns.length} learned patterns** from previous reviews\n\n`);
                        }
                    }
                }
            } catch (error) {
                console.warn('Could not load review guidelines:', error);
                if (customGuidelinesPath) {
                    stream.markdown(`⚠️ **Could not load custom guidelines**: ${error instanceof Error ? error.message : 'Unknown error'}\n\n`);
                }
            }

            let reviewComments: ReviewComment[] = [];

            // Get language model for SK
            const [model] = await vscode.lm.selectChatModels({
                vendor: 'copilot',
                family: 'gpt-4o'
            });

            if (!model) {
                stream.markdown('❌ No language model available. Please ensure GitHub Copilot is active.\n');
                return {};
            }

            // Use SK Orchestrator for multi-agent review
            const skOrchestrator = this.getSKOrchestrator();
            skOrchestrator.configure(model, token);

            // Get guidelines for prompt
            const guidelinesService = this.getReviewGuidelinesService();
            const guidelinesForPrompt = guidelinesService.getGuidelinesForPrompt();

            // Gather local repository context (local reviews are always from current workspace)
            let localRepoContext = '';
            try {
                const repoContextService = this.getRepositoryContextService();
                const changedFilePaths = changedFiles.map(f => f.path);
                const repoContext = await repoContextService.gatherContext(changedFilePaths);
                localRepoContext = repoContextService.formatContextForPrompt(repoContext);

                if (repoContext.relatedFiles.length > 0 || repoContext.interfaces.length > 0) {
                    stream.markdown(`📂 **Using local repository context** for grounded review\n`);
                    stream.markdown(`> Found **${repoContext.relatedFiles.length}** related files and **${repoContext.interfaces.length}** interfaces\n\n`);
                }
            } catch (error) {
                console.warn('Could not gather repository context for local review:', error);
            }

            const skResult = await skOrchestrator.executeCodeReview(
                {
                    prId: 'local',
                    title: `Local Review - ${scope} changes`,
                    description: `Reviewing ${scope} local changes before raising PR`,
                    files: changedFiles.map(f => ({
                        path: f.path,
                        content: f.content || '',
                        changeType: f.status
                    })),
                    existingComments: [], // No existing comments for local review
                    guidelines: guidelinesForPrompt,
                    // Local repository context for grounded reviews
                    repositoryContext: localRepoContext
                },
                stream
            );

            // Convert SK review results to ReviewComment format
            reviewComments = skResult.reviews.map(r => ({
                filePath: r.filePath,
                line: r.line,
                comment: r.comment,
                severity: (r.severity as 'critical' | 'warning' | 'suggestion') || 'suggestion',
                suggestedCode: r.suggestedCode,
                sfiPillar: r.sfiPillar,
                sfiPrinciple: r.sfiPrinciple,
                isDuplicate: false,
                isIgnored: false
            }));

            // Store comments
            lastReviewData.comments = reviewComments;

            // Show duplicate summary (none for local review)
            stream.markdown(`### 📊 Review Results\n\n`);
            stream.markdown(`| Severity | Count |\n`);
            stream.markdown(`|----------|-------|\n`);
            const criticalCount = reviewComments.filter(c => c.severity === 'critical').length;
            const warningCount = reviewComments.filter(c => c.severity === 'warning').length;
            const suggestionCount = reviewComments.filter(c => c.severity === 'suggestion').length;
            stream.markdown(`| 🔴 Critical | **${criticalCount}** |\n`);
            stream.markdown(`| 🟡 Warning | **${warningCount}** |\n`);
            stream.markdown(`| 🔵 Suggestion | **${suggestionCount}** |\n`);
            stream.markdown(`| 📝 Total | **${reviewComments.length}** |\n\n`);

            // Display each comment with inline ignore and apply buttons
            if (reviewComments.length > 0) {
                stream.markdown(`### 📋 Review Comments (${reviewComments.length})\n\n`);
                stream.markdown(`*Click "Ignore" to exclude or "Apply Fix" to apply the suggested fix*\n\n`);
                
                for (const comment of reviewComments) {
                    const index = lastReviewData!.comments.indexOf(comment);
                    const severityIcon = comment.severity === 'critical' ? '🔴' : comment.severity === 'warning' ? '🟡' : '🔵';
                    const fileName = comment.filePath.split('/').pop() || comment.filePath;
                    
                    stream.markdown(`---\n`);
                    stream.markdown(`${severityIcon} **${fileName}** (Line ${comment.line})`);
                    
                    // Add inline ignore button
                    stream.button({
                        command: 'micy.toggleIgnoreComment',
                        arguments: [index],
                        title: comment.isIgnored ? '✅ Un-ignore' : '🚫 Ignore'
                    });
                    
                    // Add apply fix button if there's a suggested fix
                    if (comment.suggestedCode) {
                        stream.button({
                            command: 'micy.applyLocalFix',
                            arguments: [index],
                            title: '✨ Apply Fix'
                        });
                    }
                    
                    stream.markdown(`\n\n`);
                    stream.markdown(`> ${comment.comment.split('\n').join('\n> ')}\n\n`);
                    
                    if (comment.suggestedCode) {
                        stream.markdown(`**Suggested Fix:**\n\`\`\`\n${comment.suggestedCode}\n\`\`\`\n\n`);
                    }
                }
            }

            // Learning Loop: Update guidelines with patterns from this review
            if (reviewComments.length > 0) {
                try {
                    stream.progress('Updating review guidelines with learned patterns...');
                    await guidelinesService.updateLearnedPatterns(
                        reviewComments.map(c => ({
                            severity: c.severity,
                            comment: c.comment,
                            filePath: c.filePath,
                            category: c.sfiPillar || 'general'
                        })),
                        model,
                        token
                    );
                } catch (error) {
                    console.warn('Could not update learned patterns:', error);
                    // Don't fail the review if learning fails
                }
            }

            stream.markdown('\n---\n');
            stream.markdown('✅ **Local Review Complete**\n\n');

            if (reviewComments.length === 0) {
                stream.markdown('🎉 **No issues found!** Your code looks good to go.\n');
            } else {
                const activeCount = reviewComments.filter(c => !c.isIgnored).length;
                stream.markdown(`📝 **${activeCount} review comments** found.\n\n`);
                
                if (criticalCount > 0) {
                    stream.markdown(`⚠️ **${criticalCount} critical issues** should be addressed before raising PR.\n\n`);
                }
                
                // Add bulk action buttons
                stream.button({
                    command: 'micy.manageIgnoredComments',
                    title: `🚫 Manage Comments`
                });
                
                stream.markdown('  ');
                
                stream.button({
                    command: 'micy.applyAllLocalFixes',
                    title: `✨ Apply All Fixes (${reviewComments.filter(c => c.suggestedCode && !c.isIgnored).length})`
                });
                
                stream.markdown('\n\n*Review the suggestions above and apply fixes as needed before raising your PR.*\n');
            }

            return {};

        } catch (error) {
            stream.markdown(`❌ **Error**: ${error instanceof Error ? error.message : 'Unknown error occurred'}\n`);
            return { errorDetails: { message: String(error) } };
        }
    }

    private async handleAddressPrReviewCommand(
        request: vscode.ChatRequest,
        stream: vscode.ChatResponseStream,
        token: vscode.CancellationToken
    ): Promise<vscode.ChatResult> {
        const prUrl = request.prompt.trim().split(/\s+/)[0] || '';
        if (!prUrl) {
            stream.markdown('⚠️ Please provide an ADO PR URL. Usage: `/address_pr_review <ADO-PR-URL>`\n');
            return {};
        }

        if (!SetupWizard.isConfigured()) {
            stream.markdown('⚠️ **Azure DevOps not configured**\n\n');
            stream.markdown('Please run `/setup` first to configure your ADO connection.\n');
            return {};
        }

        stream.markdown(`# 🧩 Address PR Review Comments\n\n`);
        stream.markdown(`**PR:** ${prUrl}\n\n`);
        stream.progress('Fetching PR details and review comments...');

        const prData = await this.fetchPRData(prUrl);
        if (!prData.success || !prData.prId || !prData.repoId || !prData.organization || !prData.project) {
            const error = prData.error || 'Failed to fetch PR details.';
            stream.markdown(`❌ **Error**: ${error}\n`);
            return { errorDetails: { message: error } };
        }

        // Fetch threads/comments (these are the review comments we want to address)
        const existingComments = await this.fetchExistingPRComments(
            prData.repoId,
            prData.prId,
            prData.organization,
            prData.project
        );

        const actionable = existingComments
            .filter(c => (c.status || '').toLowerCase() !== 'closed')
            .filter(c => (c.content || '').trim().length > 0);

        // Normalize file paths from ADO thread context for consistent lookups
        for (const c of actionable) {
            if (c.filePath) {
                c.filePath = normalizeAdoRepoPath(c.filePath);
            }
        }

        stream.markdown(`### PR #${prData.prId}: ${prData.title || ''}\n\n`);
        stream.markdown(`**Branch:** ${prData.sourceBranch || ''} → ${prData.targetBranch || ''}\n\n`);
        stream.markdown(`**Active review comments found:** ${actionable.length}\n\n`);

        if (actionable.length === 0) {
            stream.markdown('✅ No active review comments to address.\n');
            return {};
        }

        // Build a file content map for files referenced by comments
        stream.progress('Fetching file contents for commented files...');
        const uniqueFilePaths = Array.from(new Set(actionable.map(c => c.filePath).filter(Boolean) as string[]));
        const fileContents = new Map<string, string>();

        // Prefer reusing contents already fetched by fetchPRData (PR iteration -> blob)
        // This usually covers commented files and avoids ADO Items API edge cases.
        for (const f of (prData.files || [])) {
            const normalized = normalizeAdoRepoPath(f.path);
            if (f.content && f.content.trim().length > 0) {
                fileContents.set(normalized, f.content);
            }
        }

        for (const filePath of uniqueFilePaths) {
            if (token.isCancellationRequested) {
                return {};
            }

            // Skip if we already have content for this file
            if (fileContents.has(filePath)) {
                continue;
            }

            const content = await this.getFileContentForPR(
                prData.organization,
                prData.project,
                prData.repoId,
                filePath,
                prData.sourceRefNameFull || `refs/heads/${prData.sourceBranch}`
            );
            if (content && content.trim().length > 0) {
                fileContents.set(filePath, content);
            }
        }

        // Get language model
        const model = request.model ?? (await vscode.lm.selectChatModels({ vendor: 'copilot', family: 'gpt-4o' }))[0];
        if (!model) {
            stream.markdown('❌ No language model available. Please ensure GitHub Copilot is active.\n');
            return {};
        }

        stream.progress('Generating fix suggestions for review comments...');

        const items: PRAddressReviewItem[] = [];
        const edits: PRAddressReviewEdit[] = [];

        // Group comments by file to reduce prompt size
        const commentsByFile = new Map<string, typeof actionable>();
        for (const c of actionable) {
            const key = c.filePath || '__no_file__';
            if (!commentsByFile.has(key)) {
                commentsByFile.set(key, []);
            }
            commentsByFile.get(key)!.push(c);
        }

        const MAX_COMMENTS_PER_FILE = 8;

        for (const [filePath, comments] of commentsByFile) {
            if (token.isCancellationRequested) {
                return {};
            }

            const fileContent = filePath !== '__no_file__' ? (fileContents.get(filePath) || '') : '';
            const chunk = comments.slice(0, MAX_COMMENTS_PER_FILE);
            if (comments.length > MAX_COMMENTS_PER_FILE) {
                stream.markdown(`⚠️ ${filePath}: ${comments.length} comments found; addressing first ${MAX_COMMENTS_PER_FILE} for this run.\n\n`);
            }

            const prompt = this.buildAddressPrReviewPrompt(filePath === '__no_file__' ? undefined : filePath, fileContent, chunk);
            const messages = [vscode.LanguageModelChatMessage.User(prompt)];

            let responseText = '';
            const response = await model.sendRequest(messages, {}, token);
            for await (const part of response.text) {
                responseText += part;
            }

            const parsed = this.tryParseAddressPrReviewJson(responseText);
            if (!parsed) {
                // If parsing fails, mark as needs-info
                for (const c of chunk) {
                    items.push({
                        threadId: c.threadId,
                        commentId: c.id,
                        author: c.author,
                        content: c.content,
                        filePath: c.filePath,
                        line: c.line,
                        status: c.status,
                        decision: 'needs-info',
                        reasoning: 'Could not parse fix suggestion output. Please re-run or address manually.',
                        replySuggestion: 'Could you clarify the expected change? I can then implement it.'
                    });
                }
                continue;
            }

            for (const r of parsed) {
                const original = chunk.find(c => c.id === r.commentId);
                if (!original) {
                    continue;
                }

                const item: PRAddressReviewItem = {
                    threadId: original.threadId,
                    commentId: original.id,
                    author: original.author,
                    content: original.content,
                    filePath: original.filePath,
                    line: original.line,
                    status: original.status,
                    decision: r.decision,
                    reasoning: r.reasoning,
                    replySuggestion: r.replySuggestion,
                    edits: (r.edits || []).map(e => ({
                        filePath: e.filePath,
                        description: e.description,
                        mode: 'replace' as const,
                        oldText: e.oldText,
                        newText: e.newText
                    }))
                };

                items.push(item);
                if (item.decision === 'fix' && item.edits) {
                    edits.push(...item.edits);
                }
            }
        }

        // Store state for follow-up actions
        lastAddressReviewData = {
            prUrl,
            organization: prData.organization,
            project: prData.project,
            repoId: prData.repoId,
            prId: prData.prId,
            title: prData.title || `PR ${prData.prId}`,
            sourceRefName: prData.sourceRefNameFull || `refs/heads/${prData.sourceBranch || ''}`,
            targetRefName: prData.targetRefNameFull || `refs/heads/${prData.targetBranch || ''}`,
            sourceBranch: prData.sourceBranch || '',
            targetBranch: prData.targetBranch || '',
            items,
            edits
        };

        // Render summary
        const fixCount = items.filter(i => i.decision === 'fix').length;
        const skipCount = items.filter(i => i.decision === 'skip').length;
        const needsInfoCount = items.filter(i => i.decision === 'needs-info').length;

        stream.markdown('---\n\n');
        stream.markdown(`### Suggested Actions\n\n`);
        stream.markdown(`- ✅ Fix: **${fixCount}**\n`);
        stream.markdown(`- 🟦 Skip (with rationale): **${skipCount}**\n`);
        stream.markdown(`- ❓ Needs info: **${needsInfoCount}**\n\n`);

        stream.markdown('| Comment | Decision | Notes |\n');
        stream.markdown('|---|---|---|\n');
        for (const i of items) {
            const loc = i.filePath ? `${i.filePath}${i.line ? `:${i.line}` : ''}` : '(general)';
            const decisionLabel = i.decision === 'fix' ? '✅ Fix' : i.decision === 'skip' ? '🟦 Skip' : '❓ Needs info';
            const notes = (i.reasoning || '').replace(/\r?\n/g, ' ');
            stream.markdown(`| ${loc} | ${decisionLabel} | ${notes} |\n`);
        }

        stream.markdown('\n');

        // Show concrete suggested edits (old/new) so the user can review before applying/creating PR
        const fixEdits = edits;
        if (fixEdits.length > 0) {
            const MAX_EDITS_TO_RENDER = 20;
            const MAX_SNIPPET_CHARS = 1200;

            stream.markdown('---\n\n');
            stream.markdown('### Proposed code changes\n\n');
            stream.markdown(`Showing ${Math.min(fixEdits.length, MAX_EDITS_TO_RENDER)} of ${fixEdits.length} edit(s).\n\n`);

            for (const e of fixEdits.slice(0, MAX_EDITS_TO_RENDER)) {
                stream.markdown(`**File:** \`${e.filePath}\`\n\n`);
                stream.markdown(`**Change:** ${e.description}\n\n`);

                const oldSnippet = (e.oldText || '').length > MAX_SNIPPET_CHARS
                    ? (e.oldText.substring(0, MAX_SNIPPET_CHARS) + '\n... (truncated)')
                    : (e.oldText || '');
                const newSnippet = (e.newText || '').length > MAX_SNIPPET_CHARS
                    ? (e.newText.substring(0, MAX_SNIPPET_CHARS) + '\n... (truncated)')
                    : (e.newText || '');

                stream.markdown('**Suggested in Code Review:**\n');
                stream.markdown('```\n');
                stream.markdown(`${oldSnippet}\n`);
                stream.markdown('```\n\n');

                stream.markdown('**Suggested by Micy:**\n');
                stream.markdown('```\n');
                stream.markdown(`${newSnippet}\n`);
                stream.markdown('```\n\n');
            }

            if (fixEdits.length > MAX_EDITS_TO_RENDER) {
                stream.markdown(`⚠️ ${fixEdits.length - MAX_EDITS_TO_RENDER} more edit(s) not shown to keep output readable.\n\n`);
            }
        }

        stream.button({
            title: `✨ Apply ${edits.length} fix edit(s) locally`,
            command: 'micy.addressPrReview.applyFixes'
        });

        stream.button({
            title: '🚀 Create new PR with fixes',
            command: 'micy.addressPrReview.createPr'
        });

        stream.markdown('\n');
        stream.markdown('Tip: If any suggestion looks unnecessary, keep the rationale and reply politely in the PR thread.\n');

        return {
            metadata: {
                command: 'address_pr_review',
                prId: prData.prId,
                repoId: prData.repoId,
                commentCount: actionable.length,
                fixCount,
                skipCount,
                needsInfoCount
            }
        };
    }

    private buildAddressPrReviewPrompt(
        filePath: string | undefined,
        fileContent: string,
        comments: ExistingPRComment[]
    ): string {
        const safeFilePath = filePath || '(general)';
        const trimmedContent = (fileContent || '').length > 25000
            ? (fileContent.substring(0, 25000) + '\n... (truncated)')
            : (fileContent || '');

        const commentsPayload = comments.map(c => ({
            commentId: c.id,
            threadId: c.threadId,
            author: c.author,
            filePath: c.filePath,
            line: c.line,
            content: c.content
        }));

        return `You are a senior engineer. Your job is to address existing PR review comments.

You will be given:
- A file path (may be "(general)")
- The current file content (may be empty if general)
- A list of review comments from Azure DevOps threads

For each review comment:
1) Decide one of: "fix", "skip", "needs-info".
2) Provide concise reasoning.
3) If "skip", provide a polite replySuggestion that explains why no change is needed.
4) If "needs-info", ask for the missing info.
5) If "fix", propose zero or more code edits.

IMPORTANT EDIT RULES:
- Only propose edits when you can quote EXACT oldText that exists verbatim in the provided file content.
- Each edit MUST include oldText and newText; oldText must be a direct substring of the file content.
- Prefer small, surgical edits. Do NOT rewrite entire files.
- If the file content is empty or you cannot find an exact snippet to edit, use decision="needs-info".
- Keep newText formatting consistent.

OUTPUT FORMAT: Return ONLY valid JSON (no markdown) as an array of objects:
[
  {
    "commentId": 123,
    "decision": "fix"|"skip"|"needs-info",
    "reasoning": "...",
    "replySuggestion": "...",
    "edits": [
      {
        "filePath": "/path/from/repo",
        "description": "...",
        "oldText": "...",
        "newText": "..."
      }
    ]
  }
]

FilePath: ${safeFilePath}

FileContent:
${trimmedContent ? '-----\n' + trimmedContent + '\n-----' : '(no file content provided)'}

ReviewCommentsJSON:
${JSON.stringify(commentsPayload, null, 2)}
`;
    }

    private tryParseAddressPrReviewJson(text: string): Array<{
        commentId: number;
        decision: 'fix' | 'skip' | 'needs-info';
        reasoning: string;
        replySuggestion?: string;
        edits?: Array<{ filePath: string; description: string; oldText: string; newText: string }>;
    }> | null {
        const trimmed = text.trim();

        // Try to find the first JSON array in the response
        const start = trimmed.indexOf('[');
        const end = trimmed.lastIndexOf(']');
        if (start === -1 || end === -1 || end <= start) {
            return null;
        }

        const jsonText = trimmed.slice(start, end + 1);
        try {
            const parsed = JSON.parse(jsonText);
            if (!Array.isArray(parsed)) {
                return null;
            }
            // Minimal shape validation
            return parsed
                .filter(x => x && typeof x.commentId === 'number' && typeof x.decision === 'string' && typeof x.reasoning === 'string')
                .map(x => ({
                    commentId: x.commentId,
                    decision: x.decision,
                    reasoning: x.reasoning,
                    replySuggestion: x.replySuggestion,
                    edits: Array.isArray(x.edits) ? x.edits.map((e: any) => ({
                        filePath: String(e.filePath || ''),
                        description: String(e.description || ''),
                        oldText: String(e.oldText || ''),
                        newText: String(e.newText || '')
                    })).filter((e: any) => e.filePath && e.oldText) : []
                }));
        } catch {
            return null;
        }
    }

    private async getFileContentForPR(
        organization: string,
        project: string,
        repoId: string,
        repoPath: string,
        versionRef: string
    ): Promise<string> {
        const normalizedRepoPath = normalizeAdoRepoPath(repoPath);
        // Prefer local workspace file content when possible
        const workspaceFolder = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
        if (workspaceFolder) {
            try {
                const path = require('path');
                const normalized = normalizedRepoPath.startsWith('/') ? normalizedRepoPath.substring(1) : normalizedRepoPath;
                const localPath = path.join(workspaceFolder, normalized);
                const uri = vscode.Uri.file(localPath);
                const bytes = await vscode.workspace.fs.readFile(uri);
                const text = bytes.toString();
                return text.length > 30000 ? text.substring(0, 30000) + '\n... (truncated)' : text;
            } catch {
                // fall back to ADO
            }
        }

        try {
            const headers = await getADOAuthHeaders();
            if (!headers) {
                return '';
            }

            const encodedPath = encodeURIComponent(normalizedRepoPath);
            const ref = versionRef.startsWith('refs/heads/') ? versionRef.replace('refs/heads/', '') : versionRef;

            // NOTE:
            // The ADO Git Items API can return either JSON (with `content`) or raw text depending on parameters/content-type.
            // If we always call response.json(), we'll fail for raw text and mistakenly treat it as "no content".
            // Prefer $format=text and read as text first.
            const baseUrl = `${organization}/${encodeAdoPathSegment(project)}/_apis/git/repositories/${encodeURIComponent(repoId)}/items`;
            const textUrl = `${baseUrl}?path=${encodedPath}&versionDescriptor.versionType=branch&versionDescriptor.version=${encodeURIComponent(ref)}&api-version=7.1&$format=text`;

            const textResponse = await fetch(textUrl, { headers });
            if (textResponse.ok) {
                const text = await textResponse.text();
                if (text && text.trim().length > 0) {
                    return text.length > 30000 ? text.substring(0, 30000) + '\n... (truncated)' : text;
                }
            }

            // Fallback: try JSON with includeContent=true
            const jsonUrl = `${baseUrl}?path=${encodedPath}&includeContent=true&versionDescriptor.versionType=branch&versionDescriptor.version=${encodeURIComponent(ref)}&api-version=7.1`;
            const response = await fetch(jsonUrl, { headers });
            if (!response.ok) {
                return '';
            }

            const contentType = response.headers.get('content-type') || '';
            if (!contentType.toLowerCase().includes('application/json')) {
                const text = await response.text();
                return text.length > 30000 ? text.substring(0, 30000) + '\n... (truncated)' : text;
            }

            const data = await response.json() as { content?: string };
            const content = (data.content || '').toString();
            return content.length > 30000 ? content.substring(0, 30000) + '\n... (truncated)' : content;
        } catch {
            return '';
        }
    }

    private async applyAddressPrReviewFixes(): Promise<void> {
        if (!lastAddressReviewData) {
            vscode.window.showWarningMessage('No PR address-review data available. Run @micy /address_pr_review <PR-URL> first.');
            return;
        }

        const edits = lastAddressReviewData.edits || [];
        if (edits.length === 0) {
            vscode.window.showInformationMessage('No fix edits to apply.');
            return;
        }

        const workspaceFolder = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
        if (!workspaceFolder) {
            vscode.window.showWarningMessage('No workspace folder open.');
            return;
        }

        const confirm = await vscode.window.showWarningMessage(
            `Apply ${edits.length} suggested edit(s) to your workspace?`,
            { modal: true, detail: 'This will modify files locally. Review diffs before committing.' },
            'Apply'
        );
        if (confirm !== 'Apply') {
            return;
        }

        const path = require('path');
        const editsByFile = new Map<string, PRAddressReviewEdit[]>();
        for (const e of edits) {
            const relative = e.filePath.startsWith('/') ? e.filePath.substring(1) : e.filePath;
            const abs = path.join(workspaceFolder, relative);
            if (!editsByFile.has(abs)) {
                editsByFile.set(abs, []);
            }
            editsByFile.get(abs)!.push(e);
        }

        let applied = 0;
        let failed = 0;
        const failures: string[] = [];

        for (const [absFile, fileEdits] of editsByFile) {
            try {
                const uri = vscode.Uri.file(absFile);
                const original = (await vscode.workspace.fs.readFile(uri)).toString();
                let updated = original;

                for (const e of fileEdits) {
                    const occurrences = updated.split(e.oldText).length - 1;
                    if (occurrences === 0) {
                        failed++;
                        failures.push(`${e.filePath}: could not find oldText for edit "${e.description}"`);
                        continue;
                    }
                    if (occurrences > 1) {
                        failed++;
                        failures.push(`${e.filePath}: oldText matched multiple times for edit "${e.description}" (ambiguous)`);
                        continue;
                    }
                    updated = updated.replace(e.oldText, e.newText);
                    applied++;
                }

                if (updated !== original) {
                    await vscode.workspace.fs.writeFile(uri, new TextEncoder().encode(updated));
                }
            } catch (err) {
                failed += fileEdits.length;
                failures.push(`${absFile}: ${err instanceof Error ? err.message : String(err)}`);
            }
        }

        if (failed > 0) {
            vscode.window.showWarningMessage(`Applied ${applied} edit(s), ${failed} failed. See output for details.`);
            console.warn('Address PR review apply failures:', failures);
        } else {
            vscode.window.showInformationMessage(`✅ Applied ${applied} edit(s).`);
        }
    }

    private async createPRFromAddressReviewFixes(): Promise<void> {
        if (!lastAddressReviewData) {
            vscode.window.showWarningMessage('No PR address-review data available. Run @micy /address_pr_review <PR-URL> first.');
            return;
        }

        const workspaceFolder = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
        if (!workspaceFolder) {
            vscode.window.showWarningMessage('No workspace folder open. Open the repo workspace before creating a PR.');
            return;
        }

        const confirm = await vscode.window.showWarningMessage(
            `Create a new PR with the applied fixes?`,
            { modal: true, detail: 'This will run git commands (fetch/checkout/commit/push) and then create a PR in Azure DevOps.' },
            'Continue'
        );
        if (confirm !== 'Continue') {
            return;
        }

        // Best-effort: create a new branch off the PR head, commit changes, push, then create PR.
        const cp = require('child_process');
        const exec = (cmd: string) => new Promise<{ stdout: string; stderr: string }>((resolve, reject) => {
            cp.exec(cmd, { cwd: workspaceFolder }, (error: any, stdout: string, stderr: string) => {
                if (error) {
                    reject(new Error(stderr || stdout || error.message));
                    return;
                }
                resolve({ stdout, stderr });
            });
        });

        const prId = lastAddressReviewData.prId;
        const branchName = `micy/address-pr-review/pr${prId}-${new Date().toISOString().replace(/[:.]/g, '').slice(0, 15)}`;

        try {
            // Ensure git repo
            await exec('git rev-parse --show-toplevel');

            // Fetch PR head into a new local branch (ADO supports refs/pull/<id>/head)
            try {
                await exec(`git fetch origin refs/pull/${prId}/head:${branchName}`);
            } catch {
                // If fetch fails, fall back to branching from current HEAD
                await exec(`git checkout -b ${branchName}`);
            }

            // Checkout branch
            await exec(`git checkout ${branchName}`);

            // Check if there are changes
            const status = await exec('git status --porcelain');
            if (!status.stdout.trim()) {
                vscode.window.showInformationMessage('No local changes to commit. Apply fixes first, then create PR.');
                return;
            }

            await exec('git add -A');
            await exec(`git commit -m "Address PR review comments for PR ${prId}"`);
            await exec(`git push -u origin ${branchName}`);

            // Create PR via ADO API
            const headers = await getADOAuthHeaders();
            if (!headers) {
                vscode.window.showErrorMessage('Failed to authenticate to Azure DevOps. Please run /setup.');
                return;
            }

            const body = {
                sourceRefName: `refs/heads/${branchName}`,
                targetRefName: lastAddressReviewData.targetRefName,
                title: `Address review comments: ${lastAddressReviewData.title}`,
                description: `Created by Micy to address review comments for: ${lastAddressReviewData.prUrl}`
            };

            const url = `${lastAddressReviewData.organization}/${encodeURIComponent(lastAddressReviewData.project)}/_apis/git/repositories/${encodeURIComponent(lastAddressReviewData.repoId)}/pullrequests?api-version=7.1`;
            const response = await fetch(url, {
                method: 'POST',
                headers,
                body: JSON.stringify(body)
            });

            if (!response.ok) {
                const text = await response.text();
                vscode.window.showErrorMessage(`Failed to create PR: ${response.status} ${response.statusText} ${text}`);
                return;
            }

            const created = await response.json() as any;
            const webUrl = created?._links?.web?.href || created?.url;

            if (webUrl) {
                vscode.window.showInformationMessage('✅ PR created successfully', 'Open PR').then(choice => {
                    if (choice === 'Open PR') {
                        vscode.env.openExternal(vscode.Uri.parse(webUrl));
                    }
                });
            } else {
                vscode.window.showInformationMessage('✅ PR created successfully');
            }
        } catch (error) {
            vscode.window.showErrorMessage(`Failed to create PR: ${error instanceof Error ? error.message : String(error)}`);
        }
    }

    /**
     * Handle /build_code_review_guidelines command - Build review guidelines from historical PR comments
     * 
     * Usage: /build_code_review_guidelines [repo-url] [--prs=N]
     * - repo-url: Optional ADO repository URL. If not provided, uses configured repo.
     * - --prs=N: Number of recent PRs to analyze (default: 20)
     */
    private async handleBuildGuidelinesCommand(
        request: vscode.ChatRequest,
        stream: vscode.ChatResponseStream,
        token: vscode.CancellationToken
    ): Promise<vscode.ChatResult> {
        stream.markdown('# 📚 Build Review Guidelines from PR History\n\n');
        stream.markdown('*Analyzing your team\'s PR review comments to generate tailored guidelines*\n\n');

        // Check if ADO is configured
        if (!SetupWizard.isConfigured()) {
            stream.markdown('⚠️ **Azure DevOps not configured**\n\n');
            stream.markdown('Please run `/setup` first to configure your ADO connection.\n');
            return {};
        }

        // Parse arguments
        const args = request.prompt.trim();
        let prCount = 20; // Default
        let repoUrl: string | undefined;
        let repoName: string | undefined;

        // Parse --prs=N
        const prsMatch = args.match(/--prs=(\d+)/);
        if (prsMatch) {
            prCount = parseInt(prsMatch[1], 10);
            if (prCount < 1) prCount = 1;
            if (prCount > 100) prCount = 100; // Cap at 100
        }

        // Parse repo URL (anything that's not a flag)
        const urlMatch = args.replace(/--prs=\d+/, '').trim();
        if (urlMatch && (urlMatch.includes('dev.azure.com') || urlMatch.includes('visualstudio.com'))) {
            repoUrl = urlMatch;
            // Extract repo name from URL
            const parsed = parseADOUrl(repoUrl);
            if (parsed?.repoName) {
                repoName = parsed.repoName;
            }
        }

        // If no repo URL provided, try to detect from current workspace git remote
        if (!repoName) {
            const detectedRepo = await this.detectRepoFromWorkspace();
            if (detectedRepo) {
                repoName = detectedRepo.repoName;
                stream.markdown(`📂 **Detected repository**: \`${repoName}\` from workspace git remote\n\n`);
            } else {
                // Provide guidance for non-ADO workspaces
                stream.markdown('> 💡 **Tip**: Your current workspace is not an Azure DevOps repository.\n');
                stream.markdown('> Provide an explicit ADO repo URL: `/build_code_review_guidelines <ADO-REPO-URL> --prs=N`\n\n');
            }
        }

        const config = SetupWizard.getConfig();
        const organization = config.organization;
        const project = config.project;

        if (!organization || !project) {
            stream.markdown('⚠️ **Azure DevOps not fully configured**\n\n');
            stream.markdown('Please run `/setup` first to configure your organization and project.\n');
            return {};
        }

        stream.markdown(`### Configuration\n\n`);
        stream.markdown(`| Setting | Value |\n`);
        stream.markdown(`|---------|-------|\n`);
        stream.markdown(`| Organization | ${organization} |\n`);
        stream.markdown(`| Project | ${project} |\n`);
        stream.markdown(`| Repository | ${repoName || '*(all repositories)*'} |\n`);
        stream.markdown(`| PRs to Analyze | ${prCount} |\n\n`);

        if (!repoName) {
            stream.markdown(`> ⚠️ **Note**: No specific repository detected. Analyzing PRs from all repositories in the project.\n`);
            stream.markdown(`> To target a specific repo, use: \`/build_code_review_guidelines <ADO-REPO-URL> --prs=N\`\n\n`);
        }

        stream.progress(`Fetching last ${prCount} completed PRs${repoName ? ` from ${repoName}` : ''}...`);

        try {
            // Step 1: Fetch recent completed PRs (optionally filtered by repo)
            const prs = await this.fetchRecentCompletedPRs(organization, project, prCount, repoName);

            if (prs.length === 0) {
                stream.markdown('⚠️ **No completed PRs found** in the repository.\n\n');
                stream.markdown('Make sure you have completed PRs with review comments in this repository.\n');
                return {};
            }

            stream.markdown(`### 📋 Found ${prs.length} PRs to Analyze\n\n`);
            stream.markdown('| PR # | Title | Comments |\n');
            stream.markdown('|------|-------|----------|\n');

            // Step 2: Fetch comments from each PR
            stream.progress('Fetching review comments from PRs...');
            const allComments: Array<{
                prId: string;
                author: string;
                content: string;
                filePath?: string;
                isResolved?: boolean;
            }> = [];

            for (const pr of prs.slice(0, prCount)) {
                const comments = await this.fetchPRThreadComments(
                    organization,
                    project,
                    pr.repositoryId,
                    pr.pullRequestId
                );

                const commentCount = comments.length;
                const truncatedTitle = pr.title.length > 50 ? pr.title.substring(0, 47) + '...' : pr.title;
                stream.markdown(`| ${pr.pullRequestId} | ${truncatedTitle} | ${commentCount} |\n`);

                allComments.push(...comments.map(c => ({
                    prId: String(pr.pullRequestId),
                    author: c.author || 'Unknown',
                    content: c.content || '',
                    filePath: c.filePath,
                    isResolved: c.isResolved
                })));

                // Check for cancellation
                if (token.isCancellationRequested) {
                    stream.markdown('\n\n⚠️ Operation cancelled.\n');
                    return {};
                }
            }

            stream.markdown('\n');

            if (allComments.length === 0) {
                stream.markdown('⚠️ **No review comments found** in the analyzed PRs.\n\n');
                stream.markdown('The PRs analyzed don\'t have review thread comments. Try analyzing more PRs with `--prs=50`.\n');
                return {};
            }

            stream.markdown(`### 💬 Collected ${allComments.length} Review Comments\n\n`);
            stream.progress('Analyzing comments with AI to extract patterns...');

            // Step 3: Get language model
            const [model] = await vscode.lm.selectChatModels({
                vendor: 'copilot',
                family: 'gpt-4o'
            });

            if (!model) {
                stream.markdown('❌ No language model available. Please ensure GitHub Copilot is active.\n');
                return {};
            }

            // Step 4: Build guidelines using the service
            const guidelinesService = this.getReviewGuidelinesService();
            const result = await guidelinesService.buildGuidelinesFromPRHistory(
                allComments,
                model,
                token,
                (message) => stream.progress(message)
            );

            // Step 5: Show results
            stream.markdown('---\n\n');
            stream.markdown('## ✅ Guidelines Generated Successfully!\n\n');
            stream.markdown(`| Metric | Value |\n`);
            stream.markdown(`|--------|-------|\n`);
            stream.markdown(`| PRs Analyzed | ${result.stats.prsAnalyzed} |\n`);
            stream.markdown(`| Comments Analyzed | ${result.stats.commentsAnalyzed} |\n`);
            stream.markdown(`| Patterns Extracted | ${result.stats.patternsExtracted} |\n`);
            stream.markdown(`| Guidelines File | \`.micy/review-guidelines.md\` |\n\n`);

            stream.markdown('### Next Steps\n\n');
            stream.markdown('1. **Review** the generated guidelines file and customize as needed\n');
            stream.markdown('2. **Commit** the `.micy/review-guidelines.md` file to your repository\n');
            stream.markdown('3. Use `/review` or `/review_local` - Micy will now use these guidelines\n');
            stream.markdown('4. Guidelines will **automatically improve** with each review via the learning loop\n\n');

            stream.button({
                command: 'vscode.open',
                arguments: [vscode.Uri.file(result.guidelinesPath)],
                title: '📄 Open Guidelines File'
            });

            return {
                metadata: {
                    command: 'build_code_review_guidelines',
                    status: 'success',
                    prsAnalyzed: result.stats.prsAnalyzed,
                    commentsAnalyzed: result.stats.commentsAnalyzed,
                    patternsExtracted: result.stats.patternsExtracted
                }
            };

        } catch (error) {
            stream.markdown(`\n❌ **Error**: ${error instanceof Error ? error.message : 'Unknown error occurred'}\n`);
            return { errorDetails: { message: String(error) } };
        }
    }

    /**
     * Handle /forgex_icm command - Find ForgeX-tagged bugs and tag their ICM incidents with 'ai_used'
     *
     * Usage: /forgex_icm [project]
     *   - project: (optional) Specific ADO project to search in
     */
    private async handleForgeXIcmCommand(
        request: vscode.ChatRequest,
        stream: vscode.ChatResponseStream,
        token: vscode.CancellationToken
    ): Promise<vscode.ChatResult> {
        stream.markdown('# 🏷️ ForgeX-ICM Tagging\n\n');
        stream.markdown('*Finding ADO bugs with ForgeX tag and tagging their ICM incidents with "ai_used"*\n\n');

        // Check if ADO is configured
        if (!SetupWizard.isConfigured()) {
            stream.markdown('⚠️ **Azure DevOps not configured**\n\n');
            stream.markdown('Please run `/setup` first to configure your ADO connection.\n');
            stream.button({ title: 'Run Setup', command: 'micy.setup' });
            return {};
        }

        // Parse optional project argument
        const project = request.prompt.trim() || undefined;

        if (project) {
            stream.markdown(`**Searching in project:** \`${project}\`\n\n`);
        } else {
            stream.markdown(`**Searching in:** All accessible projects\n\n`);
        }

        try {
            // Create the ForgeX-ICM service
            const forgeXIcmService = createForgeXIcmService(this.context);

            // Process ForgeX bugs and tag ICM incidents
            stream.progress('Querying ADO for bugs with ForgeX tag...');

            const summary = await forgeXIcmService.processForgeXBugs(
                project,
                (message) => {
                    if (token.isCancellationRequested) return;
                    stream.progress(message);
                }
            );

            // Check for cancellation
            if (token.isCancellationRequested) {
                stream.markdown('\n⚠️ Operation cancelled.\n');
                return {};
            }

            // Display summary
            stream.markdown('## Summary\n\n');
            stream.markdown(`| Metric | Value |\n`);
            stream.markdown(`|--------|-------|\n`);
            stream.markdown(`| Total ForgeX bugs found | ${summary.totalBugsFound} |\n`);
            stream.markdown(`| Bugs with ICM links | ${summary.bugsWithIcmLinks} |\n`);
            stream.markdown(`| Total unique ICM incidents | ${summary.totalIcmIncidents} |\n`);
            stream.markdown(`| Successfully tagged with 'ai_used' | ${summary.successfullyTagged} |\n`);
            stream.markdown(`| Already had 'ai_used' tag | ${summary.alreadyTagged} |\n`);
            stream.markdown(`| Failed to tag | ${summary.failed} |\n\n`);

            // Show success/warning message based on results
            if (summary.totalBugsFound === 0) {
                stream.markdown('⚠️ **No bugs found with ForgeX tag.**\n\n');

                // Run diagnostic test
                stream.markdown('### Diagnostic Information\n\n');
                try {
                    const testResult = await forgeXIcmService.testQuery(project);
                    stream.markdown(`- **Organization:** \`${testResult.organization}\`\n`);
                    stream.markdown(`- **Query URL:** \`${testResult.queryUrl}\`\n`);
                    stream.markdown(`- **HTTP Status:** ${testResult.status}\n`);
                    if (testResult.error) {
                        stream.markdown(`- **Error:** ${testResult.error}\n`);
                    }
                } catch (diagError) {
                    stream.markdown(`- **Diagnostic error:** ${diagError instanceof Error ? diagError.message : String(diagError)}\n`);
                }

                stream.markdown('\n**Possible causes:**\n');
                stream.markdown('1. No bugs exist with the "ForgeX" tag in your accessible projects\n');
                stream.markdown('2. The tag name might be different (check exact spelling/casing in ADO)\n');
                stream.markdown('3. You may not have access to the projects containing these bugs\n\n');
                stream.markdown('**To verify:** Go to ADO and search for work items with tag "ForgeX"\n');
            } else if (summary.bugsWithIcmLinks === 0) {
                stream.markdown('⚠️ **ForgeX bugs found, but none have ICM links.**\n\n');
                stream.markdown('The bugs with ForgeX tag do not contain ICM incident links in their fields.\n');
            } else if (summary.successfullyTagged > 0 || summary.alreadyTagged > 0) {
                const totalProcessed = summary.successfullyTagged + summary.alreadyTagged;
                stream.markdown(`✅ **Success!** ${totalProcessed} ICM incidents processed.\n\n`);

                if (summary.successfullyTagged > 0) {
                    stream.markdown(`- ${summary.successfullyTagged} incident(s) newly tagged with 'ai_used'\n`);
                }
                if (summary.alreadyTagged > 0) {
                    stream.markdown(`- ${summary.alreadyTagged} incident(s) already had 'ai_used' tag\n`);
                }
                if (summary.failed > 0) {
                    stream.markdown(`- ${summary.failed} incident(s) failed to tag (see details below)\n`);
                }
                stream.markdown('\n');
            } else if (summary.failed > 0 && summary.bugsWithIcmLinks > 0) {
                // ICM tagging failed but we found bugs with ICM links
                stream.markdown('⚠️ **ICM tagging failed** - The IcM API may not be accessible or requires different permissions.\n\n');
                stream.markdown('However, the ForgeX bugs with ICM links are listed below so you can tag them manually.\n\n');
            }

            // Show detailed results if there are any bugs with ICM links
            if (summary.results.length > 0) {
                stream.markdown('## Detailed Results\n\n');

                for (const result of summary.results) {
                    const bug = result.bug;
                    const icmCount = bug.icmLinks.length;
                    const successCount = result.icmTagResults.filter(r => r.success).length;
                    const statusIcon = result.error ? '❌' : (successCount === icmCount ? '✅' : '⚠️');

                    stream.markdown(`### ${statusIcon} Bug #${bug.id}: ${bug.title.substring(0, 60)}${bug.title.length > 60 ? '...' : ''}\n\n`);
                    stream.markdown(`- **State:** ${bug.state}\n`);
                    stream.markdown(`- **Assigned To:** ${bug.assignedTo}\n`);
                    stream.markdown(`- **ICM Incidents:** ${icmCount}\n`);
                    stream.markdown(`- **[View Bug](${bug.url})**\n\n`);

                    if (result.error) {
                        stream.markdown(`> ⚠️ Error: ${result.error}\n\n`);
                    }

                    if (result.icmTagResults.length > 0) {
                        stream.markdown('| ICM ID | Status |\n');
                        stream.markdown('|--------|--------|\n');

                        for (const tagResult of result.icmTagResults) {
                            let status: string;
                            if (tagResult.success) {
                                status = tagResult.alreadyTagged ? '⏭️ Already Tagged' : '✅ Tagged';
                            } else {
                                status = `❌ Failed: ${tagResult.error || 'Unknown error'}`;
                            }
                            stream.markdown(`| [${tagResult.incidentId}](https://portal.microsofticm.com/imp/v3/incidents/details/${tagResult.incidentId}/home) | ${status} |\n`);
                        }
                        stream.markdown('\n');
                    }
                }
            }

            // Show ICM incidents found
            if (summary.verifiedIncidents && summary.verifiedIncidents.length > 0) {
                stream.markdown('## ICM Incidents Found\n\n');

                stream.markdown(`Found **${summary.verifiedIncidents.length}** unique ICM incident(s) linked to ForgeX bugs.\n\n`);

                stream.markdown('| ICM ID | Link |\n');
                stream.markdown('|--------|------|\n');

                for (const verified of summary.verifiedIncidents) {
                    const icmUrl = `https://portal.microsofticm.com/imp/v3/incidents/details/${verified.incidentId}/home`;
                    stream.markdown(`| ${verified.incidentId} | [Open in IcM Portal](${icmUrl}) |\n`);
                }
                stream.markdown('\n');

                // Instructions for tagging
                stream.markdown('### To add "ai_used" tag:\n\n');
                stream.markdown('**Option 1 - Manual tagging:**\n');
                stream.markdown('1. Click on the ICM links above to open them in the IcM portal\n');
                stream.markdown('2. Add the "ai_used" tag manually in the IcM portal\n\n');

                stream.markdown('**Option 2 - Use IcM MCP Server with Copilot:**\n');
                stream.markdown('1. Open GitHub Copilot Chat in VS Code\n');
                stream.markdown('2. Switch to "Agent" mode (bottom left dropdown)\n');
                stream.markdown('3. The IcM MCP Server provides read access to incident details\n');
                stream.markdown('   (Endpoint: `https://icm-mcp-prod.azure-api.net/v1/`)\n\n');
            }

            // Show bugs without ICM links
            const bugsWithoutIcm = summary.totalBugsFound - summary.bugsWithIcmLinks;
            if (bugsWithoutIcm > 0) {
                stream.markdown(`---\n\n`);
                stream.markdown(`ℹ️ **Note:** ${bugsWithoutIcm} ForgeX bug(s) did not have any ICM links in their fields.\n`);
            }

            // Cleanup
            forgeXIcmService.dispose();

            return {
                metadata: {
                    command: 'forgex_icm',
                    status: 'success',
                    totalBugsFound: summary.totalBugsFound,
                    bugsWithIcmLinks: summary.bugsWithIcmLinks,
                    successfullyTagged: summary.successfullyTagged,
                    alreadyTagged: summary.alreadyTagged,
                    failed: summary.failed
                }
            };

        } catch (error) {
            const errorMsg = error instanceof Error ? error.message : String(error);
            stream.markdown(`\n❌ **Error**: ${errorMsg}\n`);
            return { errorDetails: { message: errorMsg } };
        }
    }

    /**
     * Handle /test_icm_mcp command - Test the IcM MCP server connection
     */
    private async handleTestIcmMcpCommand(
        request: vscode.ChatRequest,
        stream: vscode.ChatResponseStream,
        token: vscode.CancellationToken
    ): Promise<vscode.ChatResult> {
        stream.markdown('# IcM MCP Server Connection Test\n\n');

        const config = vscode.workspace.getConfiguration('micy');
        const mcpEndpoint = config.get<string>('icm.mcpEndpoint', 'https://icm-mcp-prod.azure-api.net/v1/');

        // IcM MCP Server API (resource)
        const icmMcpApiId = '9172f6fe-c6b8-4dbb-983c-59ced0bfad59';
        // Client App with delegated permissions
        const clientAppId = 'feb24c3a-4cce-4593-bd83-7e09c2587630';

        stream.markdown('## Configuration\n\n');
        stream.markdown(`| Component | Value |\n`);
        stream.markdown(`|-----------|-------|\n`);
        stream.markdown(`| IcM MCP API (Resource) | \`api://${icmMcpApiId}\` |\n`);
        stream.markdown(`| Client App (Auth) | \`${clientAppId}\` |\n`);
        stream.markdown(`| MCP Endpoint | \`${mcpEndpoint}\` |\n\n`);

        stream.progress('Authenticating with Azure AD and testing MCP server...');

        try {
            const icmMcpService = createIcmMcpService(this.context);
            const result = await icmMcpService.testConnection();

            stream.markdown('## Authentication Results\n\n');
            stream.markdown(`| Property | Value |\n`);
            stream.markdown(`|----------|-------|\n`);
            stream.markdown(`| Authentication | ${result.authenticated ? '✅ Success' : '❌ Failed'} |\n`);

            if (result.user) {
                stream.markdown(`| Authenticated User | ${result.user} |\n`);
            }

            if (result.scope) {
                stream.markdown(`| Token Scope | \`${result.scope}\` |\n`);
            }

            if (result.status !== undefined) {
                stream.markdown(`| MCP HTTP Status | ${result.status} |\n`);
            }

            if (result.error) {
                stream.markdown(`| Error | ${result.error} |\n`);
            }

            stream.markdown('\n');

            if (result.response) {
                stream.markdown('### MCP Server Response\n\n');
                stream.markdown('```json\n');
                stream.markdown(result.response.substring(0, 500));
                stream.markdown('\n```\n\n');
            }

            if (result.authenticated && result.status === 200) {
                stream.markdown('✅ **IcM MCP Server is accessible!**\n\n');
                stream.markdown('The delegated user access is working. You can now use `/forgex_icm` to fetch incident details.\n');
            } else if (result.authenticated) {
                stream.markdown('✅ **Authentication succeeded!**\n\n');
                if (result.status) {
                    stream.markdown(`The MCP endpoint returned HTTP ${result.status}. This may be expected - the server might require specific request formats.\n\n`);
                }
                stream.markdown('Try running `/forgex_icm` to test the MCP tools directly.\n');
            } else {
                stream.markdown('❌ **Authentication failed.**\n\n');
                stream.markdown(`Could not acquire a token for IcM MCP API \`api://${icmMcpApiId}\`.\n\n`);
                stream.markdown('Possible causes:\n');
                stream.markdown(`- Client app \`${clientAppId}\` may not have delegated permissions to the IcM MCP API\n`);
                stream.markdown('- You may not have access to this application\n');
                stream.markdown('- Admin consent may be required\n');
            }

            icmMcpService.dispose();

            return {
                metadata: {
                    command: 'test_icm_mcp',
                    apiResourceId: icmMcpApiId,
                    clientAppId: clientAppId,
                    authenticated: result.authenticated,
                    scope: result.scope,
                    status: result.status
                }
            };

        } catch (error) {
            const errorMsg = error instanceof Error ? error.message : String(error);
            stream.markdown(`\n❌ **Error**: ${errorMsg}\n`);
            return { errorDetails: { message: errorMsg } };
        }
    }

    /**
     * Detect the repository from the current workspace's git remote
     */
    private async detectRepoFromWorkspace(): Promise<{ repoName: string; repoUrl: string } | null> {
        const workspaceFolder = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
        if (!workspaceFolder) {
            return null;
        }

        try {
            const { exec } = require('child_process');
            const execPromise = (cmd: string, cwd: string): Promise<string> => {
                return new Promise((resolve, reject) => {
                    exec(cmd, { cwd }, (error: Error | null, stdout: string) => {
                        if (error) {
                            reject(error);
                        } else {
                            resolve(stdout?.trim() || '');
                        }
                    });
                });
            };

            // Get the remote URL
            const remoteUrl = await execPromise('git remote get-url origin', workspaceFolder);
            
            if (!remoteUrl) {
                return null;
            }

            // Check if it's an ADO URL
            if (!remoteUrl.includes('dev.azure.com') && !remoteUrl.includes('visualstudio.com')) {
                return null;
            }

            // Parse the URL to get repo name
            // Format: https://dev.azure.com/org/project/_git/reponame
            // Or SSH: git@ssh.dev.azure.com:v3/org/project/reponame
            let repoName: string | undefined;

            if (remoteUrl.includes('/_git/')) {
                // HTTPS format
                const match = remoteUrl.match(/\/_git\/([^\/\?]+)/);
                repoName = match?.[1];
            } else if (remoteUrl.includes(':v3/')) {
                // SSH format
                const parts = remoteUrl.split('/');
                repoName = parts[parts.length - 1]?.replace('.git', '');
            }

            if (repoName) {
                return { repoName, repoUrl: remoteUrl };
            }

            return null;
        } catch (error) {
            console.warn('Could not detect repo from workspace:', error);
            return null;
        }
    }

    /**
     * Fetch recent completed PRs from a repository
     * @param repoName Optional repository name to filter by
     */
    private async fetchRecentCompletedPRs(
        organization: string,
        project: string,
        count: number,
        repoName?: string
    ): Promise<Array<{
        pullRequestId: number;
        title: string;
        repositoryId: string;
        repositoryName: string;
        status: string;
    }>> {
        const headers = await getADOAuthHeaders();
        if (!headers) {
            throw new Error('Failed to get authentication headers');
        }

        // Build API URL - if repoName is specified, use the repo-specific endpoint
        let apiUrl: string;
        if (repoName) {
            // Fetch PRs from specific repository
            apiUrl = `${organization}/${encodeAdoPathSegment(project)}/_apis/git/repositories/${encodeAdoPathSegment(repoName)}/pullrequests?searchCriteria.status=completed&$top=${count}&api-version=7.1`;
        } else {
            // Fetch PRs from all repositories in project
            apiUrl = `${organization}/${encodeAdoPathSegment(project)}/_apis/git/pullrequests?searchCriteria.status=completed&$top=${count}&api-version=7.1`;
        }

        const response = await fetch(apiUrl, { headers });

        if (!response.ok) {
            throw new Error(`Failed to fetch PRs: ${response.status} ${response.statusText}`);
        }

        const data = await response.json() as { value?: any[] };
        const prs = data.value || [];

        return prs.map((pr: any) => ({
            pullRequestId: pr.pullRequestId,
            title: pr.title || 'Untitled',
            repositoryId: pr.repository?.id || '',
            repositoryName: pr.repository?.name || '',
            status: pr.status
        }));
    }

    /**
     * Fetch all thread comments from a PR
     */
    private async fetchPRThreadComments(
        organization: string,
        project: string,
        repositoryId: string,
        pullRequestId: number
    ): Promise<Array<{
        author: string;
        content: string;
        filePath?: string;
        isResolved?: boolean;
    }>> {
        const headers = await getADOAuthHeaders();
        if (!headers) {
            return [];
        }

        try {
            // Fetch PR threads
            const apiUrl = `${organization}/${encodeAdoPathSegment(project)}/_apis/git/repositories/${repositoryId}/pullRequests/${pullRequestId}/threads?api-version=7.1`;

            const response = await fetch(apiUrl, { headers });

            if (!response.ok) {
                console.warn(`Failed to fetch threads for PR ${pullRequestId}: ${response.status}`);
                return [];
            }

            const data = await response.json() as { value?: any[] };
            const threads = data.value || [];

            const comments: Array<{
                author: string;
                content: string;
                filePath?: string;
                isResolved?: boolean;
            }> = [];

            for (const thread of threads) {
                // Skip system threads
                if (thread.isDeleted) continue;

                const filePath = thread.threadContext?.filePath;
                const isResolved = thread.status === 'fixed' || thread.status === 'closed';

                // Get comments from thread
                for (const comment of thread.comments || []) {
                    // Skip system comments
                    if (comment.commentType === 'system') continue;
                    if (!comment.content || comment.content.trim().length < 10) continue;

                    comments.push({
                        author: comment.author?.displayName || 'Unknown',
                        content: comment.content.trim(),
                        filePath,
                        isResolved
                    });
                }
            }

            return comments;

        } catch (error) {
            console.error(`Error fetching PR threads for ${pullRequestId}:`, error);
            return [];
        }
    }

    /**
     * Get local changed files from git
     */
    private async getLocalChangedFiles(
        workspaceFolder: string,
        scope: string
    ): Promise<Array<{ path: string; status: string; content: string }>> {
        const { exec } = require('child_process');
        const fs = require('fs');
        const path = require('path');
        
        const execPromise = (cmd: string, cwd: string): Promise<string> => {
            return new Promise((resolve, reject) => {
                exec(cmd, { cwd, maxBuffer: 10 * 1024 * 1024 }, (error: Error | null, stdout: string, stderr: string) => {
                    if (error && !stdout) {
                        reject(error);
                    } else {
                        resolve(stdout || '');
                    }
                });
            });
        };

        const changedFiles: Array<{ path: string; status: string; content: string }> = [];

        try {
            // Get staged files
            let stagedFiles: string[] = [];
            if (scope === 'staged' || scope === 'all') {
                const stagedOutput = await execPromise('git diff --cached --name-status', workspaceFolder);
                stagedFiles = stagedOutput.trim().split('\n').filter((line: string) => line.length > 0);
            }

            // Get unstaged files
            let unstagedFiles: string[] = [];
            if (scope === 'unstaged' || scope === 'all') {
                const unstagedOutput = await execPromise('git diff --name-status', workspaceFolder);
                unstagedFiles = unstagedOutput.trim().split('\n').filter((line: string) => line.length > 0);
            }

            // Get untracked files for 'all' or 'unstaged' scope
            let untrackedFiles: string[] = [];
            if (scope === 'unstaged' || scope === 'all') {
                const untrackedOutput = await execPromise('git ls-files --others --exclude-standard', workspaceFolder);
                untrackedFiles = untrackedOutput.trim().split('\n').filter((line: string) => line.length > 0);
            }

            // Parse staged files
            const processedPaths = new Set<string>();
            
            for (const line of stagedFiles) {
                const [status, ...pathParts] = line.split('\t');
                const filePath = pathParts.join('\t');
                if (!filePath || processedPaths.has(filePath)) continue;
                processedPaths.add(filePath);

                const statusMap: { [key: string]: string } = {
                    'A': 'added',
                    'M': 'modified',
                    'D': 'deleted',
                    'R': 'renamed',
                    'C': 'copied'
                };

                const fileStatus = statusMap[status.charAt(0)] || 'modified';
                let content = '';

                if (fileStatus !== 'deleted') {
                    try {
                        const fullPath = path.join(workspaceFolder, filePath);
                        // Read the staged content
                        content = await execPromise(`git show :${filePath}`, workspaceFolder);
                    } catch {
                        // If can't read from git, try reading from disk
                        try {
                            const fullPath = path.join(workspaceFolder, filePath);
                            content = fs.readFileSync(fullPath, 'utf8');
                        } catch {
                            content = '';
                        }
                    }
                }

                // Only include code files (skip binaries, images, etc.)
                if (this.isCodeFile(filePath)) {
                    changedFiles.push({ path: filePath, status: fileStatus, content });
                }
            }

            // Parse unstaged files
            for (const line of unstagedFiles) {
                const [status, ...pathParts] = line.split('\t');
                const filePath = pathParts.join('\t');
                if (!filePath || processedPaths.has(filePath)) continue;
                processedPaths.add(filePath);

                const statusMap: { [key: string]: string } = {
                    'A': 'added',
                    'M': 'modified',
                    'D': 'deleted',
                    'R': 'renamed',
                    'C': 'copied'
                };

                const fileStatus = statusMap[status.charAt(0)] || 'modified';
                let content = '';

                if (fileStatus !== 'deleted') {
                    try {
                        const fullPath = path.join(workspaceFolder, filePath);
                        content = fs.readFileSync(fullPath, 'utf8');
                    } catch {
                        content = '';
                    }
                }

                if (this.isCodeFile(filePath)) {
                    changedFiles.push({ path: filePath, status: fileStatus, content });
                }
            }

            // Add untracked files
            for (const filePath of untrackedFiles) {
                if (!filePath || processedPaths.has(filePath)) continue;
                processedPaths.add(filePath);

                let content = '';
                try {
                    const fullPath = path.join(workspaceFolder, filePath);
                    content = fs.readFileSync(fullPath, 'utf8');
                } catch {
                    content = '';
                }

                if (this.isCodeFile(filePath)) {
                    changedFiles.push({ path: filePath, status: 'added', content });
                }
            }

            // Limit to reasonable number of files
            return changedFiles.slice(0, 10);

        } catch (error) {
            console.error('Error getting local changes:', error);
            throw new Error(`Failed to get git changes: ${error instanceof Error ? error.message : 'Unknown error'}`);
        }
    }

    /**
     * Check if a file is a code file (not binary/image/etc.)
     */
    private isCodeFile(filePath: string): boolean {
        const codeExtensions = [
            '.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs',
            '.py', '.pyw',
            '.java', '.kt', '.kts',
            '.cs', '.fs', '.vb',
            '.cpp', '.c', '.h', '.hpp', '.cc',
            '.go', '.rs', '.rb', '.php',
            '.swift', '.m', '.mm',
            '.sql', '.graphql', '.gql',
            '.json', '.yaml', '.yml', '.xml', '.toml',
            '.html', '.htm', '.css', '.scss', '.sass', '.less',
            '.vue', '.svelte', '.astro',
            '.md', '.mdx', '.txt', '.rst',
            '.sh', '.bash', '.zsh', '.ps1', '.psm1',
            '.dockerfile', '.containerfile',
            '.tf', '.hcl', '.bicep',
            '.proto', '.thrift'
        ];

        const ext = filePath.toLowerCase().substring(filePath.lastIndexOf('.'));
        
        // Also check for extensionless files like Dockerfile, Makefile
        const specialFiles = ['dockerfile', 'makefile', 'jenkinsfile', 'vagrantfile', 'gemfile', 'rakefile'];
        const fileName = filePath.toLowerCase().split('/').pop() || '';
        
        return codeExtensions.includes(ext) || specialFiles.includes(fileName);
    }

            private createReviewBatches(
                files: Array<{ path: string; changeType: string; content?: string }>
            ): Array<Array<{ path: string; changeType: string; content?: string }>> {
                if (!files || files.length === 0) {
                    return [];
                }

                // Prioritize new files, then modified/other, and keep batches within size limits
                const scored = files.map(file => {
                    const contentSize = file.content ? file.content.length : 0;
                    const priority = file.changeType === 'add' ? 0 : file.changeType === 'edit' ? 1 : 2;
                    return { ...file, contentSize: Math.max(contentSize, 500), priority };
                });

                scored.sort((a, b) => {
                    if (a.priority !== b.priority) {
                        return a.priority - b.priority;
                    }
                    return a.contentSize - b.contentSize;
                });

                // Ensure deterministic ordering for stable batching across runs.
                // (Same priority + same size can otherwise produce non-deterministic order.)
                scored.sort((a, b) => {
                    if (a.priority !== b.priority) return a.priority - b.priority;
                    if (a.contentSize !== b.contentSize) return a.contentSize - b.contentSize;
                    return (a.path || '').localeCompare(b.path || '');
                });

                const batches: Array<Array<{ path: string; changeType: string; content?: string }>> = [];
                let current: Array<{ path: string; changeType: string; content?: string; contentSize?: number; priority?: number }> = [];
                let currentSize = 0;

                for (const file of scored) {
                    const wouldExceedFiles = current.length >= MAX_BATCH_FILES;
                    const wouldExceedSize = currentSize + (file.contentSize || 0) > MAX_BATCH_CHARS;

                    if (current.length > 0 && (wouldExceedFiles || wouldExceedSize)) {
                        batches.push(current.map(f => ({ path: f.path, changeType: f.changeType, content: f.content })));
                        current = [];
                        currentSize = 0;
                    }

                    current.push(file);
                    currentSize += file.contentSize || 0;
                }

                if (current.length > 0) {
                    batches.push(current.map(f => ({ path: f.path, changeType: f.changeType, content: f.content })));
                }

                return batches;
            }

            private mergeReviewComments(comments: ReviewComment[]): ReviewComment[] {
                const seen = new Set<string>();
                const normalize = (text: string) => text.toLowerCase().replace(/\s+/g, ' ').trim();
                const merged: ReviewComment[] = [];

                for (const comment of comments) {
                    const key = `${comment.filePath}:${comment.line}:${normalize(comment.comment)}`;
                    if (seen.has(key)) {
                        continue;
                    }
                    seen.add(key);
                    merged.push(comment);
                }

                return merged;
            }

            private mergeUnitTestSuggestions(comments: ReviewComment[]): ReviewComment[] {
                const seen = new Set<string>();
                const normalize = (text: string) => text.toLowerCase().replace(/\s+/g, ' ').trim();
                const merged: ReviewComment[] = [];
                for (const comment of comments) {
                    const key = `${comment.filePath}:${normalize(comment.comment)}`;
                    if (seen.has(key)) continue;
                    seen.add(key);
                    merged.push(comment);
                }
                return merged;
            }

            private normalizeReviewFileKey(filePath: string): string {
                // Normalize slashes + ensure ADO-style leading '/', and then lowercase for matching.
                return normalizeAdoRepoPath(filePath).toLowerCase();
            }

            private filterCommentsToChangedRanges(
                comments: ReviewComment[],
                changedRangesByFile: Map<string, ReviewableRange[]>
            ): ReviewComment[] {
                return comments.filter(c => {
                    const key = this.normalizeReviewFileKey(c.filePath);
                    const ranges = changedRangesByFile.get(key);
                    if (!ranges || ranges.length === 0) return false;
                    return isLineInRanges(c.line, ranges);
                });
            }

            private isLikelyFileLevelSuggestion(comment: ReviewComment): boolean {
                const text = `${comment.comment || ''}\n${comment.suggestedCode || ''}`.toLowerCase();
                // Heuristic: these suggestions are often valid but not tied to an exact line.
                return /\b(unit\s*tests?|add\s*tests?|missing\s*tests?|test\s*coverage|regression\s*test|edge\s*case)\b/.test(text)
                    || /\b(dry|duplicate|duplication|copy\s*past(e|ed)|refactor|extract\s*(method|function)|shared\s*(helper|util)|consolidat(e|ion))\b/.test(text);
            }

            private anchorFileLevelSuggestionsToChangedRanges(
                comments: ReviewComment[],
                changedRangesByFile: Map<string, ReviewableRange[]>
            ): ReviewComment[] {
                return comments.map(c => {
                    const key = this.normalizeReviewFileKey(c.filePath);
                    const ranges = changedRangesByFile.get(key);
                    if (!ranges || ranges.length === 0) return c;

                    const line = typeof c.line === 'number' ? c.line : 0;
                    if (line > 0 && isLineInRanges(line, ranges)) return c;

                    // Only auto-anchor likely file-level suggestions (tests/DRY) to avoid relocating
                    // concrete line-specific findings.
                    if (!this.isLikelyFileLevelSuggestion(c)) return c;

                    const anchorLine = ranges[0].start;
                    if (!anchorLine || anchorLine <= 0) return c;

                    return {
                        ...c,
                        anchoredFromLine: line || undefined,
                        line: anchorLine
                    };
                });
            }

            private async selectPreferredCopilotModel(
                familiesInPriorityOrder: string[],
                token: vscode.CancellationToken
            ): Promise<vscode.LanguageModelChat | undefined> {
                for (const family of familiesInPriorityOrder) {
                    if (token.isCancellationRequested) return undefined;
                    try {
                        const [model] = await vscode.lm.selectChatModels({ vendor: 'copilot', family });
                        if (model) return model;
                    } catch {
                        // ignore and try next
                    }
                }
                return undefined;
            }

            private extractContextAroundLine(text: string, line: number, radius: number): string {
                const lines = (text ?? '').split('\n');
                const total = lines.length;
                const start = Math.max(1, line - radius);
                const end = Math.min(total, line + radius);
                const out: string[] = [];
                for (let i = start; i <= end; i++) {
                    out.push(`${i}: ${lines[i - 1] ?? ''}`);
                }
                return out.join('\n');
            }

            private async validateReviewCommentsWithHigherModel(
                comments: ReviewComment[],
                prData: {
                    title?: string;
                    description?: string;
                    files?: PRChangedFile[];
                },
                token: vscode.CancellationToken
            ): Promise<ReviewComment[]> {
                if (!comments.length) return comments;

                const cfg = vscode.workspace.getConfiguration('micy');
                const enabled = Boolean(cfg.get('review.validationEnabled', true));
                if (!enabled) return comments;

                const rawFamilies = cfg.get<unknown>('review.validationModelFamilies', ['o1', 'gpt-4.1', 'gpt-4o']);
                const families = Array.isArray(rawFamilies)
                    ? rawFamilies.map(v => String(v).trim()).filter(Boolean)
                    : ['o1', 'gpt-4.1', 'gpt-4o'];

                const model = await this.selectPreferredCopilotModel(families, token);
                if (!model) return comments;

                const fileByKey = new Map<string, PRChangedFile>();
                for (const f of prData.files ?? []) {
                    fileByKey.set(this.normalizeReviewFileKey(f.path), f);
                }

                const changedFilePaths = (prData.files ?? []).map(f => f.path);
                const changedTestFiles = (prData.files ?? [])
                    .map(f => f.path)
                    .filter(p => {
                        const lp = (p || '').toLowerCase();
                        return lp.includes('/test/') || lp.includes('\\test\\') || lp.includes('.tests') || lp.includes('.test.') || lp.includes('__tests__');
                    });

                const payload = comments.map((c, idx) => {
                    const f = fileByKey.get(this.normalizeReviewFileKey(c.filePath));
                    const excerpt = f?.content ? this.extractContextAroundLine(f.content, c.line, 5) : '';
                    const category = this.categorizeReviewComment(c);
                    return {
                        index: idx,
                        filePath: c.filePath,
                        line: c.line,
                        severity: c.severity,
                        category,
                        comment: c.comment,
                        suggestedCode: c.suggestedCode ?? 'NONE',
                        excerpt
                    };
                });

                const systemPrompt = [
                    'You are a senior PR reviewer acting as a validation gate for automated review comments.',
                    'Your job is to KEEP only comments that are:',
                    '- grounded in the provided code excerpt (no speculation),',
                    '- aligned to the PR\'s purpose/intent,',
                    '- materially useful (correctness, security, reliability, performance, maintainability),',
                    '- NOT stylistic noise (formatting, minor naming) unless it causes real risk/bugs.',
                    '',
                    'Important exception for meta-suggestions:',
                    '- For category "Unit Tests" and "DRY": the excerpt may NOT prove the absence of tests or duplication.',
                    '  You may KEEP such comments if they are clearly tied to NEW/CHANGED functionality in this PR and are concrete (specific test cases, scenarios, or a specific refactor target).',
                    '  You MUST DISCARD generic statements like "add more tests" or "refactor for DRY" that lack specifics.',
                    '',
                    'Security/privacy rigor requirements:',
                    '- Do NOT label information as "sensitive" unless it is clearly a secret/credential (tokens, keys, passwords, connection strings), PII/customer data, or a clearly confidential security detail.',
                    '- DO NOT treat ordinary identifiers (e.g., model IDs, model versions, feature names, file paths) as sensitive by default.',
                    '- If you keep a security/privacy comment, the excerpt must support it OR it must be a concrete, minimal-risk recommendation (e.g., avoid logging raw exceptions that may include secrets) with clear justification.',
                    '- Prefer to DROP overbroad or fear-based security claims.',
                    '',
                    'You MUST discard comments that:',
                    '- cannot be justified by the excerpt,',
                    '- are purely stylistic/nitpicky,',
                    '- propose changes unrelated to the PR\'s intent,',
                    '- or ask for speculative refactors without evidence.',
                    '',
                    'Output MUST be strict JSON (no markdown) as an array of objects:',
                    '[{"index":0,"keep":true,"reason":"...","improvedComment":"optional"}]'
                ].join('\n');

                const userPrompt = [
                    `PR title: ${prData.title ?? ''}`,
                    `PR description: ${prData.description ?? ''}`,
                    '',
                    'Changed files (for intent alignment):',
                    JSON.stringify(changedFilePaths),
                    '',
                    'Changed test files (if any):',
                    JSON.stringify(changedTestFiles),
                    '',
                    'Review comments to validate (each includes a code excerpt):',
                    JSON.stringify(payload)
                ].join('\n');

                // VS Code LM API varies by version; keep compatibility by using a single User message.
                const messages = [vscode.LanguageModelChatMessage.User(`${systemPrompt}\n\n${userPrompt}`)];

                let text = '';
                const resp = await model.sendRequest(messages, {}, token);
                for await (const frag of resp.text) {
                    text += frag;
                }

                const start = text.indexOf('[');
                const end = text.lastIndexOf(']');
                if (start < 0 || end < start) return comments;

                let parsed: Array<{ index: number; keep: boolean; improvedComment?: string }> | undefined;
                try {
                    parsed = JSON.parse(text.slice(start, end + 1));
                } catch {
                    return comments;
                }

                const decisions = new Map<number, { keep: boolean; improvedComment?: string }>();
                for (const d of parsed ?? []) {
                    if (!d || typeof d.index !== 'number') continue;
                    decisions.set(d.index, { keep: Boolean((d as any).keep), improvedComment: typeof (d as any).improvedComment === 'string' ? (d as any).improvedComment : undefined });
                }

                const kept: ReviewComment[] = [];
                for (let i = 0; i < comments.length; i++) {
                    const d = decisions.get(i);
                    if (!d) {
                        // If the validator didn't return a decision, be conservative and drop.
                        continue;
                    }
                    if (!d.keep) continue;
                    const original = comments[i];
                    kept.push({
                        ...original,
                        comment: d.improvedComment?.trim() ? d.improvedComment.trim() : original.comment
                    });
                }

                // Deterministic backstop: drop low-credibility "sensitive info" claims unless they involve secrets/PII.
                // This protects reviewer credibility when the validator occasionally over-flags harmless identifiers.
                const containsSecretOrPiiSignal = (text: string) => {
                    const t = (text || '').toLowerCase();
                    return /\b(secret|token|api\s*key|apikey|password|passwd|credential|connection\s*string|sas|bearer|jwt|private\s*key|certificate|client\s*secret|refresh\s*token)\b/.test(t)
                        || /\bpii\b|personally\s*identifiable|customer\s*data|email\s*address|phone\s*number|ssn\b|credit\s*card/.test(t);
                };

                const looksLikeOverbroadSensitivityClaim = (text: string) => {
                    const t = (text || '').toLowerCase();
                    const mentionsSensitive = /\bsensitive\b|information\s*disclosure|leak\b/.test(t);
                    const mentionsInnocuousIds = /\bmodel(id|\s*id)\b|\bmodel\s*version\b|\bversion\b/.test(t);
                    const isAboutLogging = /\blog\b|logging|log\s*message/.test(t);
                    return mentionsSensitive && isAboutLogging && mentionsInnocuousIds;
                };

                return kept.filter(c => {
                    const text = `${c.comment || ''}\n${c.suggestedCode || ''}`;
                    if (looksLikeOverbroadSensitivityClaim(text) && !containsSecretOrPiiSignal(text)) {
                        return false;
                    }
                    return true;
                });
            }

            private async validateUnitTestSuggestionsAtEnd(
                suggestions: ReviewComment[],
                prData: {
                    title?: string;
                    description?: string;
                    files?: PRChangedFile[];
                },
                token: vscode.CancellationToken,
                logger?: UnitTestValidationLogger
            ): Promise<ReviewComment[]> {
                if (!suggestions.length) return suggestions;

                const cfg = vscode.workspace.getConfiguration('micy');
                const enabled = Boolean(cfg.get('review.validationEnabled', true));
                if (!enabled) return suggestions;

                const rawFamilies = cfg.get<unknown>('review.validationModelFamilies', ['o1', 'gpt-4.1', 'gpt-4o']);
                const families = Array.isArray(rawFamilies)
                    ? rawFamilies.map(v => String(v).trim()).filter(Boolean)
                    : ['o1', 'gpt-4.1', 'gpt-4o'];

                const model = await this.selectPreferredCopilotModel(families, token);
                if (!model) return suggestions;

                const fileByKey = new Map<string, PRChangedFile>();
                for (const f of prData.files ?? []) {
                    fileByKey.set(this.normalizeReviewFileKey(f.path), f);
                }

                const changedFilePaths = (prData.files ?? []).map(f => f.path);
                const changedFileKeys = new Set(changedFilePaths.map(p => this.normalizeReviewFileKey(p)));

                // Only keep suggestions that are tied to changed files in the PR.
                const scoped = suggestions.filter(s => changedFileKeys.has(this.normalizeReviewFileKey(s.filePath)));
                if (!scoped.length) return [];

                logger?.log('unit_tests_end_validation_start', {
                    totalSaved: suggestions.length,
                    scopedToChangedFiles: scoped.length,
                    changedFilesCount: changedFilePaths.length
                });
                await logger?.flush();

                const isClearlyGenericTestAdvice = (text: string) => {
                    const t = (text || '').toLowerCase();
                    // Examples of low-signal advice we can safely drop if we fail to validate.
                    return /\b(add|write)\s+more\s+tests\b/.test(t)
                        || /\bimprove\s+test\s+coverage\b/.test(t)
                        || (/\badd\s+tests\b/.test(t) && !/\b(for|when|given|edge\s*case|scenario|should)\b/.test(t));
                };

                const chunkByCount = <T>(items: T[], chunkSize: number): T[][] => {
                    const out: T[][] = [];
                    for (let i = 0; i < items.length; i += chunkSize) {
                        out.push(items.slice(i, i + chunkSize));
                    }
                    return out;
                };

                // Validate in small chunks to avoid prompt/token overruns.
                // This is critical for large PRs and for "missing tests" suggestions that carry longer context.
                const MAX_ITEMS_PER_CALL = 4;
                const MAX_CONTEXT_CHARS = 6000;

                const validateChunk = async (chunk: ReviewComment[], minimalRetry: boolean): Promise<ReviewComment[]> => {
                    const fallbackKeep = (items: ReviewComment[]) =>
                        items.filter(m => !isClearlyGenericTestAdvice(`${m.comment || ''}\n${m.suggestedCode || ''}`));

                    const chunkSummary = chunk.map((c, idx) => ({
                        index: idx,
                        filePath: c.filePath,
                        line: c.line,
                        severity: c.severity,
                        anchoredFromLine: c.anchoredFromLine ?? null,
                        comment: (c.comment || '').slice(0, 500)
                    }));

                    const payload = chunk.map((c, idx) => {
                        const f = fileByKey.get(this.normalizeReviewFileKey(c.filePath));
                        // Prefer changed-hunks snippet; cap size to keep prompts bounded.
                        const rawContext = minimalRetry ? '' : (f?.reviewSnippet || f?.content || '');
                        const context = (rawContext || '').slice(0, MAX_CONTEXT_CHARS);
                        return {
                            index: idx,
                            filePath: c.filePath,
                            line: c.line,
                            severity: c.severity,
                            comment: c.comment,
                            suggestedCode: c.suggestedCode ?? 'NONE',
                            context
                        };
                    });

                    logger?.log('unit_tests_validate_chunk_start', {
                        minimalRetry,
                        chunkSize: chunk.length,
                        chunkSummary,
                        contextChars: payload.map(p => ({ index: p.index, contextLen: (p.context || '').length }))
                    });
                    await logger?.flush();

                    const systemPrompt = [
                        'You are a senior PR reviewer validating UNIT TEST suggestions only.',
                        'Goal: keep only high-credibility, actionable unit test recommendations that are tied to the NEW/CHANGED behavior in this PR.',
                        '',
                        'Rules:',
                        '- KEEP only if the suggestion is specific: includes concrete scenarios/edge cases and expected behavior.',
                        '- KEEP only if it clearly relates to code shown in the provided context (changed hunks) and the PR intent.',
                        '- DROP generic advice like "add more tests" without specifics.',
                        '- DROP suggestions that require testing unrelated systems/files not present in the PR changes.',
                        '- Do NOT invent APIs or types that are not present in the context.',
                        '',
                        'Output MUST be strict JSON (no markdown) as an array of objects:',
                        '[{"index":0,"keep":true,"reason":"...","improvedComment":"optional"}]'
                    ].join('\n');

                    const userPrompt = [
                        `PR title: ${prData.title ?? ''}`,
                        `PR description: ${prData.description ?? ''}`,
                        '',
                        'Changed files:',
                        JSON.stringify(changedFilePaths),
                        '',
                        'Unit test suggestions to validate:',
                        JSON.stringify(payload)
                    ].join('\n');

                    const messages = [vscode.LanguageModelChatMessage.User(`${systemPrompt}\n\n${userPrompt}`)];

                    let text = '';
                    const resp = await model.sendRequest(messages, {}, token);
                    for await (const frag of resp.text) {
                        text += frag;
                    }

                    logger?.log('unit_tests_validate_chunk_raw_response', {
                        minimalRetry,
                        responseLength: text.length,
                        responsePreview: text.slice(0, 4000)
                    });
                    await logger?.flush();

                    const start = text.indexOf('[');
                    const end = text.lastIndexOf(']');
                    if (start < 0 || end < start) {
                        if (!minimalRetry) {
                            const retry = await validateChunk(chunk, true);
                            logger?.log('unit_tests_validate_chunk_parse_failed', {
                                minimalRetry,
                                failure: 'no_json_array',
                                action: retry.length ? 'retry_kept_some' : 'fallback_keep_non_generic',
                                fallbackKeptCount: fallbackKeep(chunk).length,
                                chunkSummary
                            });
                            await logger?.flush();
                            return retry.length ? retry : fallbackKeep(chunk);
                        }
                        logger?.log('unit_tests_validate_chunk_parse_failed', {
                            minimalRetry,
                            failure: 'no_json_array',
                            action: 'fallback_keep_non_generic',
                            fallbackKeptCount: fallbackKeep(chunk).length,
                            chunkSummary
                        });
                        await logger?.flush();
                        return fallbackKeep(chunk);
                    }

                    let parsed: UnitTestValidationDecision[] | undefined;
                    try {
                        parsed = JSON.parse(text.slice(start, end + 1));
                    } catch {
                        if (!minimalRetry) {
                            const retry = await validateChunk(chunk, true);
                            logger?.log('unit_tests_validate_chunk_parse_failed', {
                                minimalRetry,
                                failure: 'json_parse_error',
                                action: retry.length ? 'retry_kept_some' : 'fallback_keep_non_generic',
                                fallbackKeptCount: fallbackKeep(chunk).length,
                                chunkSummary
                            });
                            await logger?.flush();
                            return retry.length ? retry : fallbackKeep(chunk);
                        }
                        logger?.log('unit_tests_validate_chunk_parse_failed', {
                            minimalRetry,
                            failure: 'json_parse_error',
                            action: 'fallback_keep_non_generic',
                            fallbackKeptCount: fallbackKeep(chunk).length,
                            chunkSummary
                        });
                        await logger?.flush();
                        return fallbackKeep(chunk);
                    }

                    const decisions = new Map<number, { keep: boolean; reason?: string; improvedComment?: string }>();
                    for (const d of parsed ?? []) {
                        if (!d || typeof d.index !== 'number') continue;
                        decisions.set(d.index, {
                            keep: Boolean((d as any).keep),
                            reason: typeof (d as any).reason === 'string' ? (d as any).reason : undefined,
                            improvedComment: typeof (d as any).improvedComment === 'string' ? (d as any).improvedComment : undefined
                        });
                    }

                    // If we couldn't parse any decisions, treat it like a failed response and fall back.
                    if (!decisions.size) {
                        if (!minimalRetry) {
                            const retry = await validateChunk(chunk, true);
                            logger?.log('unit_tests_validate_chunk_no_decisions', {
                                minimalRetry,
                                action: retry.length ? 'retry_kept_some' : 'fallback_keep_non_generic',
                                fallbackKeptCount: fallbackKeep(chunk).length,
                                chunkSummary
                            });
                            await logger?.flush();
                            return retry.length ? retry : fallbackKeep(chunk);
                        }
                        logger?.log('unit_tests_validate_chunk_no_decisions', {
                            minimalRetry,
                            action: 'fallback_keep_non_generic',
                            fallbackKeptCount: fallbackKeep(chunk).length,
                            chunkSummary
                        });
                        await logger?.flush();
                        return fallbackKeep(chunk);
                    }

                    logger?.log('unit_tests_validate_chunk_decisions', {
                        minimalRetry,
                        decisions: Array.from(decisions.entries())
                            .sort((a, b) => a[0] - b[0])
                            .map(([index, d]) => ({ index, keep: d.keep, reason: d.reason ?? null, improvedComment: d.improvedComment?.slice(0, 500) ?? null }))
                    });
                    await logger?.flush();

                    const kept: ReviewComment[] = [];
                    for (let i = 0; i < chunk.length; i++) {
                        const d = decisions.get(i);
                        if (!d) continue;
                        if (!d.keep) continue;
                        const original = chunk[i];
                        kept.push({
                            ...original,
                            comment: d.improvedComment?.trim() ? d.improvedComment.trim() : original.comment
                        });
                    }

                    // If the model returned partial decisions (often due to truncation), retry only the missing ones
                    // with minimal context. If still missing, keep only non-generic items.
                    if (!minimalRetry && decisions.size < chunk.length) {
                        const missing: ReviewComment[] = [];
                        for (let i = 0; i < chunk.length; i++) {
                            if (!decisions.has(i)) missing.push(chunk[i]);
                        }
                        const retryKept = await validateChunk(missing, true);
                        const fallbackKept = fallbackKeep(missing);

                        logger?.log('unit_tests_validate_chunk_partial_decisions', {
                            primaryDecisions: decisions.size,
                            expected: chunk.length,
                            missingCount: missing.length,
                            retryKeptCount: retryKept.length,
                            fallbackKeptCount: fallbackKept.length,
                            missingSummary: missing.map(m => ({
                                filePath: m.filePath,
                                line: m.line,
                                severity: m.severity,
                                anchoredFromLine: m.anchoredFromLine ?? null,
                                comment: (m.comment || '').slice(0, 500)
                            }))
                        });
                        await logger?.flush();
                        // Combine: original kept + retry kept + (fallback non-generic if retry couldn't decide)
                        const combined = [...kept, ...retryKept];
                        const combinedKeys = new Set(combined.map(c => `${this.normalizeReviewFileKey(c.filePath)}:${c.line}:${(c.comment || '').toLowerCase().trim()}`));
                        for (const f of fallbackKept) {
                            const k = `${this.normalizeReviewFileKey(f.filePath)}:${f.line}:${(f.comment || '').toLowerCase().trim()}`;
                            if (!combinedKeys.has(k)) {
                                combined.push(f);
                                combinedKeys.add(k);
                            }
                        }
                        return combined;
                    }

                    return kept;
                };

                const chunks = chunkByCount(scoped, MAX_ITEMS_PER_CALL);
                const out: ReviewComment[] = [];
                for (const chunk of chunks) {
                    if (token.isCancellationRequested) break;
                    const kept = await validateChunk(chunk, false);
                    out.push(...kept);
                }

                const merged = this.mergeUnitTestSuggestions(out);
                logger?.log('unit_tests_end_validation_result', {
                    keptBeforeMerge: out.length,
                    keptAfterMerge: merged.length
                });
                await logger?.flush();

                return merged;
            }

            private categorizeReviewComment(comment: ReviewComment): 'Security' | 'Unit Tests' | 'DRY' | 'Bugs & Quality' | 'Other' {
                const filePath = (comment.filePath || '').toLowerCase();
                const text = `${comment.comment || ''}\n${comment.suggestedCode || ''}`.toLowerCase();

                const hasSfi = Boolean((comment.sfiPillar && comment.sfiPillar !== 'NONE') || (comment.sfiPrinciple && comment.sfiPrinciple !== 'NONE'));
                if (hasSfi) return 'Security';

                const isTestFile = filePath.includes('/test/') || filePath.includes('\\test\\') || filePath.includes('.tests') || filePath.includes('.test.') || filePath.includes('__tests__');
                const mentionsTests = /\bunit\s*tests?\b|\btests?\b|\bxunit\b|\bnunit\b|\bjunit\b|\bpytest\b|\bjest\b|\bmocha\b/.test(text);
                const looksLikeTestCode = /\[fact\]|\[theory\]|\bassert\.|\bdescribe\(|\bit\(|\btest\(/.test(text);
                if (isTestFile || (mentionsTests && looksLikeTestCode)) return 'Unit Tests';

                const mentionsDup = /\bduplicate\b|\bdry\b|\bduplicacy\b|\bcopy\s*past(e|ed)\b|\brefactor\b/.test(text);
                if (mentionsDup) return 'DRY';

                if ((comment.comment || '').trim()) return 'Bugs & Quality';
                return 'Other';
            }

    private async handleReviewCommand(
        request: vscode.ChatRequest,
        stream: vscode.ChatResponseStream,
        token: vscode.CancellationToken
    ): Promise<vscode.ChatResult> {
        // Parse parameters: <PR-URL> [--guidelines=path]
        const args = request.prompt.trim().split(/\s+/);
        let prUrl = '';
        let customGuidelinesPath: string | undefined;

        for (const arg of args) {
            if (arg.startsWith('--guidelines=')) {
                customGuidelinesPath = arg.substring('--guidelines='.length);
            } else if (arg) {
                // First non-option argument is the PR URL
                if (!prUrl) {
                    prUrl = arg;
                }
            }
        }
        
        if (!prUrl) {
            stream.markdown('⚠️ Please provide an ADO PR URL. Usage: `/review <ADO-PR-URL> [--guidelines=path/to/file.md]`');
            return {};
        }

        stream.markdown(`🔍 **Reviewing PR: ${prUrl}**\n\n`);
        if (customGuidelinesPath) {
            stream.markdown(`📋 **Using custom guidelines**: \`${customGuidelinesPath}\`\n\n`);
        }
        stream.progress('Fetching PR details from Azure DevOps...');

        // Check if ADO is configured
        if (!SetupWizard.isConfigured()) {
            stream.markdown('⚠️ **Azure DevOps not configured**\n\n');
            stream.markdown('Please run `/setup` first to configure your ADO connection.\n');
            return {};
        }

        // Load repository review guidelines
        stream.progress('Loading review guidelines...');
        let guidelines: ReviewGuidelines | null = null;
        try {
            const guidelinesService = this.getReviewGuidelinesService();
            
            // Use custom guidelines path if specified
            if (customGuidelinesPath) {
                guidelines = await guidelinesService.loadGuidelinesFromPath(customGuidelinesPath);
                stream.markdown(`📚 **Loaded custom guidelines** from \`${customGuidelinesPath}\`\n\n`);
            } else {
                guidelines = await guidelinesService.loadGuidelines();
                
                if (guidelines.isNewlyCreated) {
                    stream.markdown(`📚 **Created review guidelines file**: \`.micy/review-guidelines.md\`\n`);
                    stream.markdown(`> Customize this file with your team's review standards.\n\n`);
                } else {
                    const guidelinesCount = guidelines.codingStandards.length + 
                        guidelines.securityGuidelines.length + 
                        guidelines.namingConventions.length +
                        guidelines.testingRequirements.length +
                        guidelines.architecturalGuidelines.length;
                    if (guidelinesCount > 0) {
                        stream.markdown(`📚 **Loaded ${guidelinesCount} review guidelines** from repository\n`);
                    }
                    if (guidelines.learnedPatterns.length > 0) {
                        stream.markdown(`🧠 **${guidelines.learnedPatterns.length} learned patterns** from previous reviews\n\n`);
                    }
                }
            }
        } catch (error) {
            console.warn('Could not load review guidelines:', error);
            if (customGuidelinesPath) {
                stream.markdown(`⚠️ **Could not load custom guidelines**: ${error instanceof Error ? error.message : 'Unknown error'}\n\n`);
            }
            // Continue without guidelines
        }

        // Fetch PR details and changes
        const prData = await this.fetchPRData(prUrl);
        
        if (!prData.success) {
            stream.markdown(`❌ **Error**: ${prData.error}\n`);
            return { errorDetails: { message: prData.error || 'Unknown error' } };
        }

        const totalFileCount = prData.totalFiles ?? (prData.files?.length || 0);

        stream.markdown(`### PR #${prData.prId}: ${prData.title}\n\n`);
        stream.markdown(`**Author**: ${prData.author}\n`);
        stream.markdown(`**Branch**: ${prData.sourceBranch} → ${prData.targetBranch}\n`);
        stream.markdown(`**Files Changed**: ${totalFileCount}\n\n`);

        if (!prData.files || prData.files.length === 0) {
            stream.markdown('⚠️ No file changes found in this PR.\n');
            return {};
        }

        const loadedFileCount = prData.files.length;
        if (prData.truncated && totalFileCount > loadedFileCount) {
            stream.markdown(`⚠️ Large PR detected: ${totalFileCount} files changed. Showing the first ${loadedFileCount} files due to service response limits.\n`);
        }

        // Show files being reviewed
        stream.markdown('---\n\n');
        stream.markdown('**Files in this PR:**\n');
        for (const file of prData.files.slice(0, 10)) {
            stream.markdown(`- \`${file.path}\` (${file.changeType})\n`);
        }
        if (prData.files.length > 10) {
            stream.markdown(`- ... and ${prData.files.length - 10} more files\n`);
        }
        stream.markdown('\n---\n\n');

        // Build review inputs that contain ONLY changed hunks + small context.
        // This prevents the model from commenting on untouched lines.
        const changedRangesByFile = new Map<string, ReviewableRange[]>();
        const reviewInputFiles = (prData.files || [])
            .map(f => {
                const key = this.normalizeReviewFileKey(f.path);
                const changedRanges = (f.changedRanges || []) as ReviewableRange[];
                if (changedRanges.length) {
                    changedRangesByFile.set(key, changedRanges);
                }
                return {
                    path: f.path,
                    changeType: f.changeType,
                    content: f.reviewSnippet || ''
                };
            })
            .filter(f => !!(f.content || '').trim());

        const skippedForReview = (prData.files?.length || 0) - reviewInputFiles.length;
        if (skippedForReview > 0) {
            stream.markdown(`ℹ️ Skipping ${skippedForReview} file(s) for AI review because line-level diff context was unavailable (e.g., delete-only changes or missing commit-diff data).\n\n`);
        }

        const reviewBatches = this.createReviewBatches(reviewInputFiles);
        stream.markdown(`📦 Batched ${reviewInputFiles.length} reviewable file(s) into ${reviewBatches.length} batch(es) (max ${MAX_BATCH_FILES} files or ~${MAX_BATCH_CHARS} chars per batch; new files prioritized).\n\n`);

        // Fetch existing comments from the PR to avoid duplicates
        stream.progress('Fetching existing PR comments...');
        let existingComments: ExistingPRComment[] = [];
        try {
            existingComments = await this.fetchExistingPRComments(
                prData.repoId || '', 
                prData.prId || '',
                prData.organization,
                prData.project
            );
            if (existingComments.length > 0) {
                stream.markdown(`📝 **Found ${existingComments.length} existing comments** from other reviewers. Will check for duplicates.\n\n`);
            }
        } catch (error) {
            console.error('Error fetching existing comments:', error);
            // Continue with review even if we can't fetch existing comments
        }

        // First, generate PR Score Card
        stream.progress('Step 1/5: Analyzing PR quality metrics...');
        stream.markdown('### ⏳ Review Progress\n\n');
        stream.markdown('- [🔄] Analyzing PR quality metrics...\n');
        try {
            await this.generatePRScoreCard(request, stream, token, prData);
            stream.markdown('- [✅] PR Score Card generated\n');
        } catch (error) {
            console.error('Error generating PR score card:', error);
            stream.markdown('- [⚠️] PR Score Card skipped\n');
        }

        // Generate PR Summary explaining what the PR is trying to achieve
        stream.progress('Step 2/5: Understanding PR intent...');
        stream.markdown('- [🔄] Generating PR summary...\n');
        try {
            await this.generatePRSummary(request, stream, token, prData);
            stream.markdown('- [✅] PR Summary generated\n');
        } catch (error) {
            console.error('Error generating PR summary:', error);
            stream.markdown('- [⚠️] PR Summary skipped\n');
        }

        // Generate call flow diagram if we have enough data
        stream.progress('Step 3/5: Analyzing code interactions...');
        stream.markdown('- [🔄] Creating call flow diagram...\n');
        try {
            await this.generateCallFlowDiagram(request, stream, token, prData);
            stream.markdown('- [✅] Call flow diagram generated\n');
        } catch (error) {
            console.error('Error generating call flow:', error);
            stream.markdown('- [⚠️] Call flow diagram skipped\n');
        }

        // Use SK multi-agent system for comprehensive code review
        stream.markdown('- [🔄] Running SK multi-agent code analysis...\n\n');
        stream.markdown('---\n\n');
        stream.markdown('## 🤖 Step 4/5: SK Multi-Agent Code Review\n\n');
        stream.markdown('> ⏳ **Please wait...** Orchestrating specialized agents:\n');
        stream.markdown('> - 🐛 **Bugs & Quality Agent**: Logic errors, code quality, performance\n');
        stream.markdown('> - 🔒 **Security Agent**: Vulnerabilities with Microsoft SFI mapping\n');
        stream.markdown('> - 🔄 **DRY Agent**: Code duplication with refactored solutions\n');
        stream.markdown('> - 🧪 **Testing Agent**: Complete runnable unit tests\n\n');
        stream.progress('Step 4/5: SK agents are reviewing code (this may take a moment)...');

        // Initialize review data storage with full file contents for diff view
        lastReviewData = {
            prId: prData.prId || '',
            repoId: prData.repoId || '',
            organization: prData.organization,  // Store org from parsed URL
            project: prData.project,            // Store project from parsed URL
            comments: [],
            files: (prData.files || []).map(f => ({
                path: f.path,
                changeType: f.changeType,
                content: f.content || ''
            })),
            title: prData.title || ''
        };

        let reviewComments: ReviewComment[] = [];
        let pendingUnitTestSuggestions: ReviewComment[] = [];
        const unitTestLogger = this.createUnitTestValidationLogger(prUrl, prData.prId);
        if (unitTestLogger) {
            // Best-effort flush early so the file exists even if we cancel.
            await unitTestLogger.flush();
        }
        
        try {
            // Get language model for SK
            const [model] = await vscode.lm.selectChatModels({
                vendor: 'copilot',
                family: 'gpt-4o'
            });

            if (model) {
                // Use SK Orchestrator for multi-agent review
                const skOrchestrator = this.getSKOrchestrator();
                skOrchestrator.configure(model, token);

                // Get guidelines for prompt
                const guidelinesService = this.getReviewGuidelinesService();
                const guidelinesForPrompt = guidelinesService.getGuidelinesForPrompt();

                // Check if PR is from current workspace and gather repository context
                let repositoryContextForPrompt = '';
                const repoContextService = this.getRepositoryContextService();
                try {
                    // Extract repo name from PR - try to get it from the repository info
                    const prRepoName = prData.repoId ? await this.getRepoNameFromId(prData.repoId, prData.organization, prData.project) : undefined;

                    // Check if this PR is from the current workspace
                    const isLocalRepo = prRepoName
                        ? await repoContextService.isPRFromCurrentWorkspace(prRepoName, prData.organization, prData.project)
                        : false;

                    if (isLocalRepo) {
                        stream.markdown(`📂 **PR is from current workspace** - gathering local repository context for grounded review...\n\n`);
                        stream.progress('Gathering local repository context...');

                        // Get all changed file paths from the PR
                        const changedFilePaths = (prData.files || []).map(f => f.path);

                        // Gather context from local repository
                        const repoContext = await repoContextService.gatherContext(changedFilePaths);

                        // Format context for prompt
                        repositoryContextForPrompt = repoContextService.formatContextForPrompt(repoContext);

                        if (repoContext.relatedFiles.length > 0 || repoContext.interfaces.length > 0) {
                            stream.markdown(`> 📋 Found **${repoContext.relatedFiles.length}** related files and **${repoContext.interfaces.length}** interface definitions\n`);
                            if (repoContext.patterns.length > 0) {
                                stream.markdown(`> 🎯 Detected **${repoContext.patterns.length}** code patterns in the repository\n`);
                            }
                            stream.markdown(`\n`);
                        }
                    }
                } catch (error) {
                    console.warn('Could not gather repository context:', error);
                    // Continue without repository context
                }

                for (let i = 0; i < reviewBatches.length; i++) {
                    const batchFiles = reviewBatches[i];
                    const batchLabel = `Batch ${i + 1}/${reviewBatches.length}`;

                    stream.progress(`Step 4/5: SK review ${batchLabel} (${batchFiles.length} files)...`);
                    stream.markdown(`### 🧩 ${batchLabel} (${batchFiles.length} file${batchFiles.length === 1 ? '' : 's'})\n`);
                    stream.markdown(batchFiles.map(f => `- \`${f.path}\` (${f.changeType})`).join('\n') + '\n\n');

                    const skResult = await skOrchestrator.executeCodeReview(
                        {
                            prId: prData.prId || '',
                            title: prData.title || '',
                            description: prData.description,
                            files: batchFiles.map(f => ({
                                path: f.path,
                                content: f.content || '',
                                changeType: f.changeType
                            })),
                            existingComments: existingComments.map(c => ({
                                author: c.author,
                                content: c.content,
                                filePath: c.filePath,
                                line: c.line
                            })),
                            guidelines: guidelinesForPrompt,
                            // Enhanced context for context-aware reviews
                            sourceBranch: prData.sourceBranch,
                            targetBranch: prData.targetBranch,
                            author: prData.author,
                            // Pass all files in PR for cross-file awareness
                            allFilesInPr: prData.files?.map(f => ({
                                path: f.path,
                                changeType: f.changeType
                            })),
                            // Local repository context for grounded reviews
                            repositoryContext: repositoryContextForPrompt
                        },
                        stream,
                        { outputMode: 'none' }
                    );

                    let batchComments: ReviewComment[] = skResult.reviews.map(r => ({
                        filePath: r.filePath,
                        line: r.line,
                        comment: r.comment,
                        severity: r.severity,
                        suggestedCode: r.suggestedCode,
                        sfiPillar: r.sfiPillar,
                        sfiPrinciple: r.sfiPrinciple
                    }));

                    // Collect Unit Test suggestions per batch (do NOT validate per-batch).
                    // We'll validate them once at the end to ensure we don't incorrectly drop them due to excerpt limitations.
                    const unitTestBatch = batchComments.filter(c => this.categorizeReviewComment(c) === 'Unit Tests');
                    if (unitTestBatch.length) {
                        const anchored = this.anchorFileLevelSuggestionsToChangedRanges(unitTestBatch, changedRangesByFile);
                        pendingUnitTestSuggestions.push(...anchored);
                        pendingUnitTestSuggestions = this.mergeUnitTestSuggestions(pendingUnitTestSuggestions);

                        unitTestLogger?.log('unit_tests_saved_batch', {
                            batchIndex: i + 1,
                            batchCount: reviewBatches.length,
                            rawCount: unitTestBatch.length,
                            anchoredCount: anchored.length,
                            totalAfterMerge: pendingUnitTestSuggestions.length,
                            filesInBatch: batchFiles.map(f => f.path),
                            saved: anchored.map(s => ({
                                filePath: s.filePath,
                                line: s.line,
                                severity: s.severity,
                                anchoredFromLine: s.anchoredFromLine ?? null,
                                comment: (s.comment || '').slice(0, 500),
                                suggestedCode: s.suggestedCode ? (s.suggestedCode || '').slice(0, 500) : undefined
                            }))
                        });
                        await unitTestLogger?.flush();
                    }

                    // Continue normal pipeline for non-Unit-Test comments.
                    batchComments = batchComments.filter(c => this.categorizeReviewComment(c) !== 'Unit Tests');

                    // Keep batch outputs consistent with UX: enforce changed-lines-only and validate before showing.
                    batchComments = this.mergeReviewComments(batchComments);
                    batchComments = this.anchorFileLevelSuggestionsToChangedRanges(batchComments, changedRangesByFile);
                    batchComments = this.filterCommentsToChangedRanges(batchComments, changedRangesByFile);
                    batchComments = await this.validateReviewCommentsWithHigherModel(batchComments, prData, token);

                    // Surface only validated comments for this batch (avoid showing unvalidated agent output).
                    if (batchComments.length === 0) {
                        const savedTests = unitTestBatch.length ? ` Saved ${unitTestBatch.length} unit test suggestion(s) for end-of-review validation.` : '';
                        stream.markdown(`✅ **${batchLabel}**: No validated review comments for these files.${savedTests}\n\n`);
                    } else {
                        const savedTests = unitTestBatch.length ? ` Saved ${unitTestBatch.length} unit test suggestion(s) for end-of-review validation.` : '';
                        stream.markdown(`✅ **${batchLabel}**: ${batchComments.length} validated review comment(s).${savedTests}\n\n`);
                    }

                    reviewComments.push(...batchComments);
                }

                // Final de-dupe across batches (each batch already validated + changed-lines-only).
                reviewComments = this.mergeReviewComments(reviewComments);
                reviewComments = this.anchorFileLevelSuggestionsToChangedRanges(reviewComments, changedRangesByFile);
                reviewComments = this.filterCommentsToChangedRanges(reviewComments, changedRangesByFile);

                // Validate Unit Test suggestions once at the end and then include them in final output.
                if (pendingUnitTestSuggestions.length) {
                    const validatedUnitTests = await this.validateUnitTestSuggestionsAtEnd(pendingUnitTestSuggestions, prData, token, unitTestLogger);
                    if (validatedUnitTests.length) {
                        reviewComments.push(...validatedUnitTests);
                        reviewComments = this.mergeReviewComments(reviewComments);
                    }
                }

                if (unitTestLogger) {
                    unitTestLogger.log('run_end', {
                        savedUnitTestSuggestions: pendingUnitTestSuggestions.length,
                        finalUnitTestSuggestionsAdded: reviewComments.filter(c => this.categorizeReviewComment(c) === 'Unit Tests').length,
                        totalReviewComments: reviewComments.length
                    });
                    await unitTestLogger.flush();
                    stream.markdown(`\n🧾 **Unit Test validation debug log written**: [.micy/review-logs/unit-test-validation/${unitTestLogger.runId}.jsonl](.micy/review-logs/unit-test-validation/${unitTestLogger.runId}.jsonl)\n\n`);
                }

                // Deterministic ordering improves cross-run stability (presentation + downstream dedupe).
                reviewComments.sort((a, b) => {
                    const af = this.normalizeReviewFileKey(a.filePath);
                    const bf = this.normalizeReviewFileKey(b.filePath);
                    if (af !== bf) return af.localeCompare(bf);
                    const al = a.line ?? 0;
                    const bl = b.line ?? 0;
                    if (al !== bl) return al - bl;
                    const as = a.severity ?? '';
                    const bs = b.severity ?? '';
                    if (as !== bs) return as.localeCompare(bs);
                    return (a.comment || '').localeCompare(b.comment || '');
                });
                stream.markdown(`\n✅ **SK Multi-Agent Review Complete**: Found ${reviewComments.length} validated issue(s) across ${reviewBatches.length} batch(es)\n\n`);
            } else {
                // Fallback to original method if no model available
                stream.markdown(`\n⚠️ No language model available, using fallback review...\n\n`);
                for (let i = 0; i < reviewBatches.length; i++) {
                    const batchFiles = reviewBatches[i];
                    const batchLabel = `Batch ${i + 1}/${reviewBatches.length}`;
                    stream.progress(`Step 4/5: Fallback review ${batchLabel}...`);
                    stream.markdown(`### 🧩 ${batchLabel} (fallback)\n\n`);
                    const batchComments = await this.performAIReviewWithComments(
                        request,
                        stream,
                        token,
                        { ...prData, files: batchFiles },
                        existingComments
                    );

                    let validatedBatch = this.mergeReviewComments(batchComments);
                    validatedBatch = this.anchorFileLevelSuggestionsToChangedRanges(validatedBatch, changedRangesByFile);
                    validatedBatch = this.filterCommentsToChangedRanges(validatedBatch, changedRangesByFile);
                    validatedBatch = await this.validateReviewCommentsWithHigherModel(validatedBatch, prData, token);

                    if (validatedBatch.length === 0) {
                        stream.markdown(`✅ **${batchLabel} (fallback)**: No validated review comments for these files.\n\n`);
                    } else {
                        stream.markdown(`✅ **${batchLabel} (fallback)**: ${validatedBatch.length} validated review comment(s).\n\n`);
                    }

                    reviewComments.push(...validatedBatch);
                }

                reviewComments = this.mergeReviewComments(reviewComments);
                reviewComments = this.anchorFileLevelSuggestionsToChangedRanges(reviewComments, changedRangesByFile);
                reviewComments = this.filterCommentsToChangedRanges(reviewComments, changedRangesByFile);
            }
        } catch (error) {
            stream.markdown(`\n⚠️ SK review encountered an issue: ${error instanceof Error ? error.message : 'Unknown error'}\n`);
            stream.markdown(`Falling back to standard AI review...\n\n`);
            // Fallback to original method
            try {
                reviewComments = [];
                for (let i = 0; i < reviewBatches.length; i++) {
                    const batchFiles = reviewBatches[i];
                    const batchLabel = `Batch ${i + 1}/${reviewBatches.length}`;
                    stream.progress(`Step 4/5: Fallback review ${batchLabel}...`);
                    stream.markdown(`### 🧩 ${batchLabel} (fallback)\n\n`);
                    const batchComments = await this.performAIReviewWithComments(
                        request,
                        stream,
                        token,
                        { ...prData, files: batchFiles },
                        existingComments
                    );

                    let validatedBatch = this.mergeReviewComments(batchComments);
                    validatedBatch = this.anchorFileLevelSuggestionsToChangedRanges(validatedBatch, changedRangesByFile);
                    validatedBatch = this.filterCommentsToChangedRanges(validatedBatch, changedRangesByFile);
                    validatedBatch = await this.validateReviewCommentsWithHigherModel(validatedBatch, prData, token);

                    if (validatedBatch.length === 0) {
                        stream.markdown(`✅ **${batchLabel} (fallback)**: No validated review comments for these files.\n\n`);
                    } else {
                        stream.markdown(`✅ **${batchLabel} (fallback)**: ${validatedBatch.length} validated review comment(s).\n\n`);
                    }

                    reviewComments.push(...validatedBatch);
                }
                reviewComments = this.mergeReviewComments(reviewComments);
                reviewComments = this.anchorFileLevelSuggestionsToChangedRanges(reviewComments, changedRangesByFile);
                reviewComments = this.filterCommentsToChangedRanges(reviewComments, changedRangesByFile);
            } catch (fallbackError) {
                stream.markdown(`\n⚠️ Fallback review also failed: ${fallbackError instanceof Error ? fallbackError.message : 'Unknown error'}\n`);
            }
        }

        // Force UI update by changing progress indicator FIRST
        stream.progress('Step 5/5: Checking for duplicate comments...');
        
        // Small delay to allow UI to update and show the progress change
        await new Promise(resolve => setTimeout(resolve, 100));

        // STEP 5: Duplicate detection - Now shows separately after progress update
        stream.markdown('\n\n---\n\n');
        stream.markdown('## 🔄 Step 5/5: Analyzing Existing Comments\n\n');
        
        if (existingComments.length === 0) {
            stream.markdown('ℹ️ No existing comments found on this PR. All suggestions are new.\n\n');
        } else {
            stream.markdown(`🔍 Comparing **${reviewComments.length}** AI suggestions against **${existingComments.length}** existing PR comments...\n\n`);
        }

        // Another small delay to ensure the header is visible
        await new Promise(resolve => setTimeout(resolve, 50));
        
        // Check for duplicates and mark them
        let duplicateCount = 0;
        let newCommentCount = 0;
        
        stream.progress('Analyzing comments for duplicates...');
        
        for (const comment of reviewComments) {
            const duplicateCheck = this.checkForDuplicateComment(comment, existingComments);
            if (duplicateCheck.isDuplicate) {
                comment.isDuplicate = true;
                comment.existingAuthor = duplicateCheck.author;
                duplicateCount++;
            } else {
                newCommentCount++;
            }
        }
        
        lastReviewData.comments = reviewComments;
        
        // Show completion status
        stream.progress('Preparing results...');
        await new Promise(resolve => setTimeout(resolve, 50));
        
        // Show duplicate summary
        stream.markdown(`### 📊 Duplicate Detection Results\n\n`);
        stream.markdown(`| Status | Count |\n`);
        stream.markdown(`|--------|-------|\n`);
        stream.markdown(`| ✅ New unique suggestions | **${newCommentCount}** |\n`);
        stream.markdown(`| 🔄 Already commented by others | **${duplicateCount}** |\n`);
        stream.markdown(`| 📝 Total suggestions | **${reviewComments.length}** |\n\n`);
        
        // List the duplicate comments if any
        if (duplicateCount > 0) {
            stream.markdown(`<details>\n<summary>🔍 View duplicates (${duplicateCount} items)</summary>\n\n`);
            stream.markdown(`| File | Line | Already Commented By |\n`);
            stream.markdown(`|------|------|---------------------|\n`);
            const duplicates = reviewComments.filter(c => c.isDuplicate);
            for (const dup of duplicates) {
                stream.markdown(`| \`${dup.filePath.split('/').pop()}\` | ${dup.line} | **${dup.existingAuthor}** |\n`);
            }
            stream.markdown(`\n</details>\n\n`);
        }

        // Display each unique comment with inline ignore button
        const uniqueComments = reviewComments.filter(c => !c.isDuplicate);
        if (uniqueComments.length > 0) {
            stream.markdown(`### 📋 Review Comments (${uniqueComments.length})\n\n`);
            stream.markdown(`*Click "Ignore" to exclude a comment from being posted to PR*\n\n`);

            const groups: Record<string, ReviewComment[]> = {
                'Security': [],
                'Bugs & Quality': [],
                'DRY': [],
                'Unit Tests': [],
                'Other': []
            };

            for (const c of uniqueComments) {
                const cat = this.categorizeReviewComment(c);
                groups[cat].push(c);
            }

            // Show a compact category summary first
            stream.markdown(`| Category | Count |\n`);
            stream.markdown(`|----------|-------|\n`);
            for (const cat of ['Security', 'Bugs & Quality', 'DRY', 'Unit Tests', 'Other'] as const) {
                stream.markdown(`| ${cat} | **${groups[cat].length}** |\n`);
            }
            stream.markdown(`\n`);

            for (const cat of ['Security', 'Bugs & Quality', 'DRY', 'Unit Tests', 'Other'] as const) {
                const list = groups[cat];
                if (!list.length) continue;

                stream.markdown(`---\n\n`);
                stream.markdown(`#### ${cat} (${list.length})\n\n`);

                for (const comment of list) {
                    const index = lastReviewData!.comments.indexOf(comment);
                    const severityIcon = comment.severity === 'critical' ? '🔴' : comment.severity === 'warning' ? '🟡' : '🔵';
                    const fileName = comment.filePath.split('/').pop() || comment.filePath;

                    stream.markdown(`---\n`);
                    stream.markdown(`${severityIcon} **${fileName}** (Line ${comment.line})`);

                    stream.button({
                        command: 'micy.toggleIgnoreComment',
                        arguments: [index],
                        title: comment.isIgnored ? '✅ Un-ignore' : '🚫 Ignore'
                    });

                    stream.markdown(`\n\n`);
                    stream.markdown(`> ${comment.comment.split('\n').join('\n> ')}\n\n`);

                    if (comment.suggestedCode) {
                        stream.markdown(`**Suggested Fix:**\n\`\`\`\n${comment.suggestedCode}\n\`\`\`\n\n`);
                    }
                }
            }
        }

        // Learning Loop: Update guidelines with patterns from this review
        if (reviewComments.length > 0) {
            try {
                stream.progress('Updating review guidelines with learned patterns...');
                const [model] = await vscode.lm.selectChatModels({
                    vendor: 'copilot',
                    family: 'gpt-4o'
                });
                
                if (model) {
                    const guidelinesService = this.getReviewGuidelinesService();
                    await guidelinesService.updateLearnedPatterns(
                        reviewComments.map(c => ({
                            severity: c.severity,
                            comment: c.comment,
                            filePath: c.filePath,
                            category: c.sfiPillar || 'general'
                        })),
                        model,
                        token
                    );
                }
            } catch (error) {
                console.warn('Could not update learned patterns:', error);
                // Don't fail the review if learning fails
            }
        }

        stream.markdown('\n---\n');
        stream.markdown('✅ **Review Complete**\n\n');

        // Show option to post comments if any non-duplicate were found
        const newComments = lastReviewData.comments.filter(c => !c.isDuplicate && !c.isIgnored);
        const ignoredCount = lastReviewData.comments.filter(c => c.isIgnored).length;
        
        if (newComments.length > 0) {
            stream.markdown(`📝 **${newComments.length} new review comments** ready to post to PR.`);
            if (ignoredCount > 0) {
                stream.markdown(` *(${ignoredCount} ignored)*`);
            }
            stream.markdown('\n\n');
            
            // Create buttons for posting and managing comments
            stream.button({
                command: 'micy.postReviewComments',
                title: `📤 Post ${newComments.length} New Comments to PR`
            });
            
            stream.markdown('  ');
            
            stream.button({
                command: 'micy.manageIgnoredComments',
                title: `🚫 Manage Comments (${ignoredCount} ignored)`
            });
            
            stream.markdown('\n\n*Click to post comments or manage which ones to ignore.*\n');
        } else if (lastReviewData.comments.length > 0) {
            stream.markdown(`ℹ️ All ${lastReviewData.comments.length} suggestions have already been made by other reviewers.\n\n`);
        }

        // Show option to view PR in diff view
        if (lastReviewData.files && lastReviewData.files.length > 0) {
            stream.markdown('\n\n');
            stream.button({
                command: 'micy.openPRReviewView',
                title: '📄 View PR Changes (Diff View)'
            });
            stream.markdown('\n*Open an ADO-style diff view with inline review comments.*\n');
        }

        return {
            metadata: {
                command: 'review',
                prUrl: prUrl,
                status: 'success',
                commentsCount: lastReviewData.comments.length
            }
        };
    }

    private async postReviewComments(): Promise<void> {
        if (!lastReviewData || lastReviewData.comments.length === 0) {
            vscode.window.showWarningMessage('No review comments to post. Run a review first.');
            return;
        }

        const config = SetupWizard.getConfig();
        const { prId, repoId, comments, organization: reviewOrg, project: reviewProject } = lastReviewData;

        // Use organization/project from lastReviewData (parsed from original URL) or fall back to config
        const organization = reviewOrg || config.organization;
        const project = reviewProject || config.project || '';

        if (!project) {
            vscode.window.showErrorMessage('Could not determine project for posting comments.');
            return;
        }

        // Filter out duplicate and ignored comments
        const newComments = comments.filter(c => !c.isDuplicate && !c.isIgnored);
        const ignoredCount = comments.filter(c => c.isIgnored).length;
        
        if (newComments.length === 0) {
            if (ignoredCount > 0) {
                vscode.window.showInformationMessage(`All comments are either duplicates or ignored (${ignoredCount} ignored). No comments to post.`);
            } else {
                vscode.window.showInformationMessage('All suggestions have already been made by other reviewers. No new comments to post.');
            }
            return;
        }

        // Ask user to confirm
        const duplicateCount = comments.filter(c => c.isDuplicate).length;
        let excludeNote = '';
        if (duplicateCount > 0 || ignoredCount > 0) {
            const parts = [];
            if (duplicateCount > 0) parts.push(`${duplicateCount} duplicates`);
            if (ignoredCount > 0) parts.push(`${ignoredCount} ignored`);
            excludeNote = ` (${parts.join(', ')} excluded)`;
        }
        
        const confirm = await vscode.window.showInformationMessage(
            `Post ${newComments.length} review comments to PR #${prId}?${excludeNote}`,
            { modal: false },
            'Post All Comments',
            'Select Comments',
            'Cancel'
        );

        if (confirm === 'Cancel' || !confirm) {
            return;
        }

        let commentsToPost = newComments;

        if (confirm === 'Select Comments') {
            // Let user pick which comments to post
            const items = newComments.map((c, i) => ({
                label: `${c.severity === 'critical' ? '🔴' : c.severity === 'warning' ? '🟡' : '🔵'} ${c.filePath}:${c.line}`,
                description: c.comment.substring(0, 80) + (c.comment.length > 80 ? '...' : ''),
                picked: true,
                index: i
            }));

            const selected = await vscode.window.showQuickPick(items, {
                canPickMany: true,
                title: 'Select comments to post',
                placeHolder: 'Choose which comments to add to the PR'
            });

            if (!selected || selected.length === 0) {
                return;
            }

            commentsToPost = selected.map(s => newComments[s.index]);
        }

        // Post comments to ADO
        await vscode.window.withProgress({
            location: vscode.ProgressLocation.Notification,
            title: 'Posting review comments to PR...',
            cancellable: false
        }, async (progress) => {
            const headers = await getADOAuthHeaders();
            if (!headers) {
                vscode.window.showErrorMessage('Authentication failed. Please run /setup.');
                return;
            }

            let successCount = 0;
            let failCount = 0;

            for (let i = 0; i < commentsToPost.length; i++) {
                const comment = commentsToPost[i];
                progress.report({ 
                    message: `Posting comment ${i + 1}/${commentsToPost.length}...`,
                    increment: (100 / commentsToPost.length)
                });

                try {
                    // Create a thread with the comment
                    const threadBody = {
                        comments: [{
                            parentCommentId: 0,
                            content: this.formatCommentForADO(comment),
                            commentType: 1  // Text comment
                        }],
                        status: comment.severity === 'critical' ? 1 : 0,  // 1 = Active, 0 = Unknown
                        threadContext: {
                            filePath: comment.filePath,
                            rightFileStart: { line: comment.line, offset: 1 },
                            rightFileEnd: { line: comment.line, offset: 1 }
                        }
                    };

                    const response = await fetch(
                        `${organization}/${encodeAdoPathSegment(project)}/_apis/git/repositories/${repoId}/pullRequests/${prId}/threads?api-version=7.0`,
                        {
                            method: 'POST',
                            headers,
                            body: JSON.stringify(threadBody)
                        }
                    );

                    if (response.ok) {
                        successCount++;
                    } else {
                        failCount++;
                        console.error(`Failed to post comment: ${response.status} ${response.statusText}`);
                    }
                } catch (error) {
                    failCount++;
                    console.error('Error posting comment:', error);
                }
            }

            if (failCount === 0) {
                vscode.window.showInformationMessage(
                    `✅ Successfully posted ${successCount} comments to PR #${prId}`
                );
            } else {
                vscode.window.showWarningMessage(
                    `Posted ${successCount} comments, ${failCount} failed. Check the PR for details.`
                );
            }
        });
    }

    /**
     * Manage ignored comments - allow user to ignore/unignore comments
     */
    private async manageIgnoredComments(): Promise<void> {
        if (!lastReviewData || lastReviewData.comments.length === 0) {
            vscode.window.showWarningMessage('No review comments available. Run a review first.');
            return;
        }

        const comments = lastReviewData.comments.filter(c => !c.isDuplicate);
        
        if (comments.length === 0) {
            vscode.window.showInformationMessage('No comments to manage.');
            return;
        }

        // Show quick pick with all comments, marking which are ignored
        const items = comments.map((c, i) => {
            const severityIcon = c.severity === 'critical' ? '🔴' : c.severity === 'warning' ? '🟡' : '🔵';
            const ignoredIcon = c.isIgnored ? '🚫 ' : '';
            const fileName = c.filePath.split('/').pop() || c.filePath;
            
            return {
                label: `${ignoredIcon}${severityIcon} ${fileName}:${c.line}`,
                description: c.comment.substring(0, 60) + (c.comment.length > 60 ? '...' : ''),
                detail: c.isIgnored ? '(Currently IGNORED - will NOT be posted)' : '(Will be posted to PR)',
                picked: !c.isIgnored,  // Pre-select non-ignored comments
                index: lastReviewData!.comments.indexOf(c)
            };
        });

        const selected = await vscode.window.showQuickPick(items, {
            canPickMany: true,
            title: 'Manage Review Comments',
            placeHolder: 'Check comments to POST, uncheck to IGNORE (they will not be posted to PR)'
        });

        if (selected === undefined) {
            // User cancelled
            return;
        }

        // Update ignored status based on selection
        const selectedIndices = new Set(selected.map(s => s.index));
        let ignoredCount = 0;
        let activeCount = 0;

        for (let i = 0; i < lastReviewData.comments.length; i++) {
            const comment = lastReviewData.comments[i];
            if (comment.isDuplicate) continue;
            
            const wasIgnored = comment.isIgnored;
            comment.isIgnored = !selectedIndices.has(i);
            
            if (comment.isIgnored) {
                ignoredCount++;
            } else {
                activeCount++;
            }
        }

        vscode.window.showInformationMessage(
            `✅ Updated: ${activeCount} comments will be posted, ${ignoredCount} ignored`
        );
    }

    /**
     * Toggle ignore status for a specific comment by index
     */
    private async toggleIgnoreComment(index: number): Promise<void> {
        if (!lastReviewData || index < 0 || index >= lastReviewData.comments.length) {
            vscode.window.showWarningMessage('Invalid comment index or no review data available.');
            return;
        }

        const comment = lastReviewData.comments[index];
        comment.isIgnored = !comment.isIgnored;

        const fileName = comment.filePath.split('/').pop() || comment.filePath;
        const status = comment.isIgnored ? 'IGNORED (will not be posted)' : 'ACTIVE (will be posted)';
        
        // Show status and updated counts
        const activeCount = lastReviewData.comments.filter(c => !c.isDuplicate && !c.isIgnored).length;
        const ignoredCount = lastReviewData.comments.filter(c => !c.isDuplicate && c.isIgnored).length;
        
        vscode.window.showInformationMessage(
            `${comment.isIgnored ? '🚫' : '✅'} ${fileName}:${comment.line} - ${status} | Total: ${activeCount} active, ${ignoredCount} ignored`
        );
    }

    /**
     * Apply a single fix from local review to the file
     */
    private async applyLocalFix(index: number): Promise<void> {
        if (!lastReviewData || index < 0 || index >= lastReviewData.comments.length) {
            vscode.window.showWarningMessage('Invalid comment index or no review data available.');
            return;
        }

        const comment = lastReviewData.comments[index];
        
        if (!comment.suggestedCode) {
            vscode.window.showWarningMessage('No suggested fix available for this comment.');
            return;
        }

        const workspaceFolder = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
        if (!workspaceFolder) {
            vscode.window.showWarningMessage('No workspace folder open.');
            return;
        }

        const path = require('path');
        const filePath = path.isAbsolute(comment.filePath) 
            ? comment.filePath 
            : path.join(workspaceFolder, comment.filePath);
        
        try {
            // Open the file
            const document = await vscode.workspace.openTextDocument(filePath);
            const editor = await vscode.window.showTextDocument(document);
            
            // Go to the line
            const line = Math.max(0, comment.line - 1);
            const position = new vscode.Position(line, 0);
            editor.selection = new vscode.Selection(position, position);
            editor.revealRange(new vscode.Range(position, position), vscode.TextEditorRevealType.InCenter);
            
            // Show the suggested fix in a diff view or prompt user
            const choice = await vscode.window.showInformationMessage(
                `Apply suggested fix at line ${comment.line}?`,
                { modal: true, detail: `Suggested code:\n\n${comment.suggestedCode}` },
                'Apply Fix',
                'Copy to Clipboard',
                'Cancel'
            );

            if (choice === 'Apply Fix') {
                // Try to apply the fix - insert/replace at the line
                await editor.edit(editBuilder => {
                    const lineRange = document.lineAt(line).range;
                    // Replace the current line with suggested code
                    editBuilder.replace(lineRange, comment.suggestedCode || '');
                });
                
                // Mark as applied (using ignore flag)
                comment.isIgnored = true;
                
                vscode.window.showInformationMessage(`✅ Fix applied at ${comment.filePath}:${comment.line}`);
            } else if (choice === 'Copy to Clipboard') {
                await vscode.env.clipboard.writeText(comment.suggestedCode);
                vscode.window.showInformationMessage('✅ Suggested fix copied to clipboard');
            }
        } catch (error) {
            vscode.window.showErrorMessage(`Failed to apply fix: ${error instanceof Error ? error.message : 'Unknown error'}`);
        }
    }

    /**
     * Apply all fixes from local review
     */
    private async applyAllLocalFixes(): Promise<void> {
        if (!lastReviewData || lastReviewData.comments.length === 0) {
            vscode.window.showWarningMessage('No review comments available.');
            return;
        }

        const fixableComments = lastReviewData.comments.filter(c => c.suggestedCode && !c.isIgnored && !c.isDuplicate);
        
        if (fixableComments.length === 0) {
            vscode.window.showInformationMessage('No fixes available to apply.');
            return;
        }

        const choice = await vscode.window.showWarningMessage(
            `Apply ${fixableComments.length} suggested fixes?`,
            { modal: true, detail: 'This will modify your files. Make sure to review the changes after.' },
            'Apply All',
            'Review One by One',
            'Cancel'
        );

        if (choice === 'Cancel') {
            return;
        }

        if (choice === 'Review One by One') {
            // Apply fixes one at a time
            for (const comment of fixableComments) {
                const index = lastReviewData!.comments.indexOf(comment);
                await this.applyLocalFix(index);
            }
            return;
        }

        // Apply all fixes
        const workspaceFolder = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
        if (!workspaceFolder) {
            vscode.window.showWarningMessage('No workspace folder open.');
            return;
        }

        const path = require('path');
        let appliedCount = 0;
        let failedCount = 0;

        // Group comments by file for efficient editing
        const commentsByFile = new Map<string, typeof fixableComments>();
        for (const comment of fixableComments) {
            const filePath = path.isAbsolute(comment.filePath)
                ? comment.filePath
                : path.join(workspaceFolder, comment.filePath);
            
            if (!commentsByFile.has(filePath)) {
                commentsByFile.set(filePath, []);
            }
            commentsByFile.get(filePath)!.push(comment);
        }

        // Apply fixes file by file
        for (const [filePath, comments] of commentsByFile) {
            try {
                const document = await vscode.workspace.openTextDocument(filePath);
                const editor = await vscode.window.showTextDocument(document);
                
                // Sort by line number descending to avoid offset issues
                comments.sort((a, b) => b.line - a.line);
                
                await editor.edit(editBuilder => {
                    for (const comment of comments) {
                        try {
                            const line = Math.max(0, comment.line - 1);
                            if (line < document.lineCount) {
                                const lineRange = document.lineAt(line).range;
                                editBuilder.replace(lineRange, comment.suggestedCode || '');
                                comment.isIgnored = true; // Mark as applied
                                appliedCount++;
                            }
                        } catch {
                            failedCount++;
                        }
                    }
                });
            } catch {
                failedCount += comments.length;
            }
        }

        vscode.window.showInformationMessage(
            `✅ Applied ${appliedCount} fixes${failedCount > 0 ? `, ${failedCount} failed` : ''}`
        );
    }

    private formatCommentForADO(comment: ReviewComment): string {
        const severityIcon = comment.severity === 'critical' ? '🔴 **Critical**' 
            : comment.severity === 'warning' ? '🟡 **Warning**' 
            : '🔵 **Suggestion**';
        
        let content = `${severityIcon} - *Micy AI Review*\n\n${comment.comment}`;
        
        if (comment.suggestedCode) {
            content += `\n\n**Suggested Fix:**\n\`\`\`\n${comment.suggestedCode}\n\`\`\``;
        }
        
        return content;
    }

    private async generatePRScoreCard(
        request: vscode.ChatRequest,
        stream: vscode.ChatResponseStream,
        token: vscode.CancellationToken,
        prData: {
            prId?: string;
            title?: string;
            description?: string;
            files?: Array<{ path: string; changeType: string; content?: string }>;
        }
    ): Promise<void> {
        // Build context for the AI
        const filesWithContent = (prData.files || []).filter(f => f.content && f.content.length > 0);
        
        let filesContext = '';
        for (const file of filesWithContent.slice(0, 15)) {
            if (file.content) {
                const truncatedContent = file.content.split('\n').slice(0, 150).join('\n');
                filesContext += `\n### File: ${file.path} (${file.changeType})\n\`\`\`\n${truncatedContent}\n\`\`\`\n`;
            }
        }

        const scorePrompt = `You are an expert code quality analyst. Analyze this Pull Request and provide quality scores.

## Pull Request Information
- **Title**: ${prData.title || 'Unknown'}
- **Description**: ${prData.description || 'No description provided'}

## Files Changed
${filesContext || 'No file contents available'}

## Your Task
Analyze the code and provide scores for each category. Each score MUST be from 1 to 5 where:
- 5 = Excellent (no issues found)
- 4 = Good (minor issues)
- 3 = Acceptable (some issues that should be addressed)
- 2 = Needs Improvement (significant issues)
- 1 = Poor (critical issues that must be fixed)

Provide your response in EXACTLY this format (replace X with actual scores 1-5):

SCORES_START
UNIT_TEST_COVERAGE: X
SECURITY_ISSUES: X
PERFORMANCE_ISSUES: X
ERROR_HANDLING: X
CODE_DUPLICACY: X
LOGICAL_ERRORS: X
CODE_MODULARITY: X
OVERALL_SCORE: X
SCORES_END

BRIEF_ANALYSIS_START
[2-3 sentences summarizing the main quality observations]
BRIEF_ANALYSIS_END

Scoring Guidelines:
1. **Unit Test Coverage**: Are there tests? Do they cover edge cases? (5=comprehensive tests, 1=no tests)
2. **Security Issues**: Any vulnerabilities, exposed secrets, injection risks? (5=no issues, 1=critical vulnerabilities)
3. **Performance Issues**: Any N+1 queries, memory leaks, inefficient algorithms? (5=optimized, 1=severe performance problems)
4. **Error Handling**: Proper try-catch, null checks, error propagation? (5=robust handling, 1=no error handling)
5. **Code Duplicacy**: DRY principle followed? (5=no duplication, 1=significant copy-paste)
6. **Logical/Syntax Errors**: Any bugs, incorrect logic, typos? (5=no errors, 1=critical bugs)
7. **Code Modularity**: Well-structured, single responsibility, reusable? (5=highly modular, 1=monolithic/tangled)
8. **Overall Score**: Weighted average considering all factors

Be strict but fair in your scoring.`;

        const messages = [
            vscode.LanguageModelChatMessage.User(scorePrompt)
        ];

        try {
            const chatResponse = await request.model.sendRequest(messages, {}, token);
            
            let fullResponse = '';
            for await (const fragment of chatResponse.text) {
                fullResponse += fragment;
            }

            // Parse scores from response
            const scoresMatch = fullResponse.match(/SCORES_START\s*([\s\S]*?)\s*SCORES_END/);
            const analysisMatch = fullResponse.match(/BRIEF_ANALYSIS_START\s*([\s\S]*?)\s*BRIEF_ANALYSIS_END/);

            if (scoresMatch) {
                const scoresText = scoresMatch[1];
                
                const getScore = (key: string): number => {
                    const match = scoresText.match(new RegExp(`${key}:\\s*(\\d)`));
                    return match ? parseInt(match[1], 10) : 0;
                };

                const scores = {
                    unitTest: getScore('UNIT_TEST_COVERAGE'),
                    security: getScore('SECURITY_ISSUES'),
                    performance: getScore('PERFORMANCE_ISSUES'),
                    errorHandling: getScore('ERROR_HANDLING'),
                    duplicacy: getScore('CODE_DUPLICACY'),
                    logical: getScore('LOGICAL_ERRORS'),
                    modularity: getScore('CODE_MODULARITY'),
                    overall: getScore('OVERALL_SCORE')
                };

                // Helper function to render score bar
                const renderScore = (score: number): string => {
                    const filled = '█'.repeat(score);
                    const empty = '░'.repeat(5 - score);
                    const emoji = score >= 4 ? '✅' : score >= 3 ? '⚠️' : '❌';
                    return `${emoji} ${filled}${empty} **${score}/5**`;
                };

                // Helper function to get score color indicator
                const getScoreLabel = (score: number): string => {
                    if (score >= 4) return '(Good)';
                    if (score >= 3) return '(Acceptable)';
                    if (score >= 2) return '(Needs Work)';
                    return '(Critical)';
                };

                // Render the score card
                stream.markdown('## 📊 PR Quality Score Card\n\n');
                
                // Overall score with large display
                const overallEmoji = scores.overall >= 4 ? '🟢' : scores.overall >= 3 ? '🟡' : '🔴';
                stream.markdown(`### Overall Score: ${overallEmoji} **${scores.overall}/5** ${getScoreLabel(scores.overall)}\n\n`);
                
                stream.markdown('| Category | Score | Rating |\n');
                stream.markdown('|----------|-------|--------|\n');
                stream.markdown(`| 🧪 Unit Test Coverage | ${renderScore(scores.unitTest)} | ${getScoreLabel(scores.unitTest)} |\n`);
                stream.markdown(`| 🔒 Security Issues | ${renderScore(scores.security)} | ${getScoreLabel(scores.security)} |\n`);
                stream.markdown(`| ⚡ Performance Issues | ${renderScore(scores.performance)} | ${getScoreLabel(scores.performance)} |\n`);
                stream.markdown(`| 🛡️ Error Handling | ${renderScore(scores.errorHandling)} | ${getScoreLabel(scores.errorHandling)} |\n`);
                stream.markdown(`| 🔄 Code Duplicacy | ${renderScore(scores.duplicacy)} | ${getScoreLabel(scores.duplicacy)} |\n`);
                stream.markdown(`| 🐛 Logical/Syntax Errors | ${renderScore(scores.logical)} | ${getScoreLabel(scores.logical)} |\n`);
                stream.markdown(`| 📦 Code Modularity | ${renderScore(scores.modularity)} | ${getScoreLabel(scores.modularity)} |\n`);

                // Brief analysis
                if (analysisMatch && analysisMatch[1]) {
                    stream.markdown(`\n**Quick Summary:** ${analysisMatch[1].trim()}\n`);
                }

                stream.markdown('\n---\n\n');
            } else {
                stream.markdown('*Could not generate score card. Continuing with detailed review...*\n\n');
            }
        } catch (error) {
            console.error('Error generating PR score card:', error);
            stream.markdown('*Could not generate score card. Continuing with detailed review...*\n\n');
        }
    }

    private async generatePRSummary(
        request: vscode.ChatRequest,
        stream: vscode.ChatResponseStream,
        token: vscode.CancellationToken,
        prData: {
            prId?: string;
            title?: string;
            description?: string;
            files?: Array<{ path: string; changeType: string; content?: string }>;
        }
    ): Promise<void> {
        // Build context for the AI
        const filesWithContent = (prData.files || []).filter(f => f.content && f.content.length > 0);
        
        let filesContext = '';
        for (const file of filesWithContent.slice(0, 10)) { // Limit to first 10 files for summary
            if (file.content) {
                // Only include first 100 lines of each file for summary
                const truncatedContent = file.content.split('\n').slice(0, 100).join('\n');
                filesContext += `\n### File: ${file.path} (${file.changeType})\n\`\`\`\n${truncatedContent}\n\`\`\`\n`;
            }
        }

        const summaryPrompt = `You are an expert code reviewer. Analyze this Pull Request and provide a clear, concise summary of what it's trying to achieve.

## Pull Request Information
- **Title**: ${prData.title || 'Unknown'}
- **Description**: ${prData.description || 'No description provided'}

## Files Changed
${filesContext || 'No file contents available'}

## Your Task
Provide a comprehensive summary of this PR in the following format:

### 🎯 Purpose
[One or two sentences explaining the main goal/objective of this PR]

### 📝 What This PR Does
[Bullet points describing the key changes and functionality being added/modified/removed]

### 🔧 Technical Approach
[Brief explanation of the technical implementation approach]

### 📦 Components Affected
[List the main components, modules, or areas of the codebase affected]

### ⚠️ Potential Impact
[Any potential risks, breaking changes, or areas that might need extra attention]

### 🔗 Dependencies
[Any new dependencies added or changes to existing dependencies, if applicable]

Be concise but thorough. Focus on helping a reviewer quickly understand what this PR is about and what to look for during review.`;

        const messages = [
            vscode.LanguageModelChatMessage.User(summaryPrompt)
        ];

        try {
            stream.markdown('## 📋 PR Summary\n\n');
            
            const chatResponse = await request.model.sendRequest(messages, {}, token);
            
            for await (const fragment of chatResponse.text) {
                stream.markdown(fragment);
            }
            
            stream.markdown('\n\n---\n\n');
        } catch (error) {
            console.error('Error generating PR summary:', error);
            stream.markdown('*Could not generate PR summary. Continuing with review...*\n\n---\n\n');
        }
    }

    private async generateCallFlowDiagram(
        request: vscode.ChatRequest,
        stream: vscode.ChatResponseStream,
        token: vscode.CancellationToken,
        prData: {
            prId?: string;
            title?: string;
            description?: string;
            files?: Array<{ path: string; changeType: string; content?: string }>;
        }
    ): Promise<void> {
        // Only generate if we have multiple files with content
        const filesWithContent = (prData.files || []).filter(f => f.content && f.content.length > 0);
        
        if (filesWithContent.length < 2) {
            // Not enough files to show meaningful interactions
            return;
        }

        // Build context for the AI with change type information
        let filesContext = '';
        const fileChangeTypes: { [key: string]: string } = {};
        
        for (const file of filesWithContent) {
            const changeLabel = file.changeType === 'add' ? '🆕 ADDED' 
                : file.changeType === 'edit' ? '✏️ MODIFIED' 
                : file.changeType === 'delete' ? '🗑️ DELETED'
                : '📄 CHANGED';
            fileChangeTypes[file.path] = file.changeType;
            filesContext += `\n### File: ${file.path} [${changeLabel}]\n\`\`\`\n${file.content}\n\`\`\`\n`;
        }

        // Create a list of files by change type for the prompt
        const addedFiles = filesWithContent.filter(f => f.changeType === 'add').map(f => f.path);
        const modifiedFiles = filesWithContent.filter(f => f.changeType === 'edit').map(f => f.path);

        const flowPrompt = `You are analyzing code files from a Pull Request to create BOTH an ASCII diagram AND a Mermaid diagram.

## Files in this PR:
${filesContext}

## Change Summary:
- **NEW FILES (Added in this PR)**: ${addedFiles.length > 0 ? addedFiles.join(', ') : 'None'}
- **MODIFIED FILES**: ${modifiedFiles.length > 0 ? modifiedFiles.join(', ') : 'None'}

## Your Task:
Analyze how these files interact with each other. Look for:
- Function/method calls between files
- Class inheritance and implementations  
- Import/export relationships
- API endpoint calls
- Event handlers and callbacks
- Data flow between components

**CRITICAL: You MUST visually highlight/distinguish files that are NEW or MODIFIED in this PR!**

If there are NO meaningful interactions between files (e.g., all independent utility files), respond with exactly: NO_FLOW_DIAGRAM

Otherwise, provide BOTH diagrams in the following format:

### ASCII DIAGRAM:
\`\`\`
[Your ASCII art diagram with highlighted PR changes]
\`\`\`

ASCII diagram requirements:
- Use ONLY basic ASCII characters that render correctly everywhere:
  - Boxes: + - | (plus, minus, pipe)
  - Corners: + (use plus for all corners)
  - Arrows: --> <-- | v ^ (use text arrows)
- DO NOT use Unicode box-drawing characters (no ┌ ┐ └ ┘ │ ─ ═ ║ etc.)
- Label connections with what's being called/passed
- Maximum width of 70 characters
- **HIGHLIGHT NEW/MODIFIED FILES** using these patterns:
  - NEW files: Use [NEW] label and surround with * asterisks *
  - MODIFIED files: Use [MOD] label and surround with # hash #

Example ASCII format (use exactly this style):
\`\`\`
+------------------+
|   existing.ts    |
+--------+---------+
         |
         v
*+==================+*
*|  newFile.ts      |*  <-- [NEW]
*+========+=========+*
          |
          v
#+------------------+#
#|  modified.ts     |#  <-- [MOD]
#+------------------+#
\`\`\`

Another example with method calls:
\`\`\`
+-------------------+       +-------------------+
|   Controller.cs   |       |   Service.cs      |
+-------------------+       +-------------------+
         |                           ^
         |  ProcessRequest()         |
         +-------------------------->+
                                     |
                      GetData()      |
         +<--------------------------+
         |
         v
*+-------------------+*
*|   NewRepo.cs      |*  [NEW]
*+-------------------+*
\`\`\`

### MERMAID DIAGRAM:
\`\`\`mermaid
[Your Mermaid flowchart with styled PR changes]
\`\`\`

Mermaid diagram requirements (STRICT):
- First line MUST be "flowchart TD" (prefer top-down) or "flowchart LR" (left-right)
- Do NOT include any text outside the code fence
- Do NOT include triple backticks inside the Mermaid block
- Use simple node IDs (letters/numbers/underscores only) and keep labels concise
- Label edges with method/function names
- Use subgraphs for logical groupings
- **MUST USE STYLES TO HIGHLIGHT PR CHANGES:**
    - NEW files: Use green fill - style nodeId fill:#2ecc71,stroke:#27ae60,stroke-width:3px
    - MODIFIED files: Use yellow/orange fill - style nodeId fill:#f39c12,stroke:#e67e22,stroke-width:3px
    - Existing files: Default style (no special styling)
- Add a legend subgraph explaining the colors

Example Mermaid with highlighting:
\`\`\`mermaid
flowchart TD
    subgraph Legend
        L1[New File]
        L2[Modified]
        L3[Existing]
    end
    
    subgraph App["Application"]
        A[existing.ts]
        B[newFile.ts]
        C[modified.ts]
    end
    
    A -->|calls| B
    B -->|uses| C
    
    style B fill:#2ecc71,stroke:#27ae60,stroke-width:3px
    style C fill:#f39c12,stroke:#e67e22,stroke-width:3px
    style L1 fill:#2ecc71,stroke:#27ae60,stroke-width:2px
    style L2 fill:#f39c12,stroke:#e67e22,stroke-width:2px
\`\`\`

Now analyze the PR files and generate both diagrams with proper highlighting of changes:`;

        const messages = [
            vscode.LanguageModelChatMessage.User(flowPrompt)
        ];

        try {
            const chatResponse = await request.model.sendRequest(messages, {}, token);
            
            let fullResponse = '';
            for await (const fragment of chatResponse.text) {
                fullResponse += fragment;
            }

            // Check if AI determined there's no meaningful flow
            if (fullResponse.includes('NO_FLOW_DIAGRAM')) {
                return;
            }

            // Extract ASCII diagram - look for code blocks
            const asciiMatch = fullResponse.match(/```(?:ascii|text|plaintext|)\s*\n([\s\S]*?)```/i) ||
                              fullResponse.match(/### ASCII DIAGRAM:[\s\S]*?```\s*\n([\s\S]*?)```/i);
            
            // Extract Mermaid diagram
            const mermaidMatch = fullResponse.match(/```mermaid\s*\n([\s\S]*?)```/i);

            // Get ASCII diagram and clean it up
            let asciiDiagram = asciiMatch ? asciiMatch[1].trim() : null;
            
            // If we got an ASCII diagram, clean up any problematic Unicode characters
            if (asciiDiagram) {
                asciiDiagram = this.sanitizeAsciiDiagram(asciiDiagram);
            }
            
            // Fallback: try to find any ASCII-looking content (with basic ASCII chars)
            if (!asciiDiagram) {
                const genericMatch = fullResponse.match(/```(?:\w*\n)?([\s\S]*?)```/);
                if (genericMatch && (genericMatch[1].includes('+--') || genericMatch[1].includes('|'))) {
                    asciiDiagram = this.sanitizeAsciiDiagram(genericMatch[1].trim());
                }
            }

            // Store Mermaid diagram for the webview (sanitized)
            if (mermaidMatch && mermaidMatch[1]) {
                lastMermaidDiagram = this.sanitizeMermaidDiagram(mermaidMatch[1]);
            }

            // Fallback placeholder to avoid broken Mermaid rendering
            if (!lastMermaidDiagram) {
                lastMermaidDiagram = 'flowchart TD\n    note1["Diagram could not be generated"]';
            }

            // Display diagram section header
            stream.markdown('## 📊 Call Flow Diagram\n\n');
            stream.markdown('*This diagram shows how files in this PR interact with each other.*\n\n');

            // Show ASCII diagram (renders visually in chat)
            if (asciiDiagram && asciiDiagram.length > 20) {
                stream.markdown('**Legend:**\n');
                stream.markdown('- `*+==+*` or `[NEW]` = 🆕 **NEW FILE** (added in this PR)\n');
                stream.markdown('- `#+--+#` or `[MOD]` = ✏️ **MODIFIED FILE**\n');
                stream.markdown('- `+----+` Regular box = 📄 Existing file (unchanged)\n\n');
                stream.markdown('```\n' + asciiDiagram + '\n```\n\n');
            }
            
            // Button for interactive Mermaid viewer with colors, zoom, export
            if (lastMermaidDiagram) {
                stream.markdown('💡 *For a color-coded interactive diagram with zoom & export:*\n\n');
                stream.button({
                    command: 'micy.openFlowDiagram',
                    title: '📊 Open Interactive Diagram'
                });
                stream.markdown('\n');
            }
            
            stream.markdown('\n---\n\n');
        } catch (error) {
            console.error('Error generating call flow diagram:', error);
            // Silently skip if we can't generate the diagram
        }
    }

    /**
     * Sanitize ASCII diagram by converting Unicode box-drawing characters to basic ASCII
     * This ensures diagrams render correctly in all environments
     */
    private sanitizeAsciiDiagram(diagram: string): string {
        // Map of Unicode box-drawing characters to basic ASCII equivalents
        const replacements: [RegExp, string][] = [
            // Horizontal lines
            [/[─═━]/g, '-'],
            // Vertical lines
            [/[│║┃]/g, '|'],
            // Corners and intersections
            [/[┌╔┏]/g, '+'],
            [/[┐╗┓]/g, '+'],
            [/[└╚┗]/g, '+'],
            [/[┘╝┛]/g, '+'],
            [/[├╠┣]/g, '+'],
            [/[┤╣┫]/g, '+'],
            [/[┬╦┳]/g, '+'],
            [/[┴╩┻]/g, '+'],
            [/[┼╬╋]/g, '+'],
            // Arrows
            [/[▶►→]/g, '>'],
            [/[◀◄←]/g, '<'],
            [/[▼▾↓]/g, 'v'],
            [/[▲▴↑]/g, '^'],
            [/[◆◇]/g, '*'],
            [/[★☆]/g, '*'],
            // Double line markers (keep these visible for NEW files)
            [/[╔]/g, '*+'],
            [/[╗]/g, '+*'],
            [/[╚]/g, '*+'],
            [/[╝]/g, '+*'],
        ];

        let result = diagram;
        for (const [pattern, replacement] of replacements) {
            result = result.replace(pattern, replacement);
        }

        return result;
    }

    /**
     * Sanitize Mermaid diagram to reduce syntax errors when rendering
     */
    private sanitizeMermaidDiagram(diagram: string): string {
        let cleaned = diagram.trim();

        // Strip accidental code fences
        cleaned = cleaned.replace(/^```mermaid\s*/i, '').replace(/```$/i, '').trim();

        // Ensure a flowchart directive is present
        if (!/^flowchart\s+(TD|LR)/i.test(cleaned)) {
            cleaned = `flowchart TD\n${cleaned}`;
        }

        // Remove stray backticks
        cleaned = cleaned.replace(/```/g, '');

        // Remove parenthetical labels like (existing) that can break node IDs
        cleaned = cleaned.replace(/\(existing\)/gi, '').trim();

        // Mermaid fails on nested square brackets inside labels (e.g., A[Foo [NEW]]); convert inner brackets to parentheses
        cleaned = cleaned.replace(/\[\[/g, '(').replace(/\]\]/g, ')');

        // Fallback placeholder if diagram is empty
        if (!cleaned.trim()) {
            cleaned = 'flowchart TD\n    Note["Diagram unavailable"]';
        }

        return cleaned;
    }

    private async performAIReviewWithComments(
        request: vscode.ChatRequest,
        stream: vscode.ChatResponseStream,
        token: vscode.CancellationToken,
        prData: {
            prId?: string;
            title?: string;
            description?: string;
            files?: Array<{ path: string; changeType: string; content?: string }>;
        },
        existingComments: ExistingPRComment[] = []
    ): Promise<ReviewComment[]> {
        // Build context of existing comments to avoid duplicates
        let existingCommentsContext = '';
        if (existingComments.length > 0) {
            existingCommentsContext = `\n## ⚠️ EXISTING REVIEW COMMENTS (Already made by other reviewers - DO NOT REPEAT)\n`;
            existingCommentsContext += `The following comments have already been made on this PR. Acknowledge them but DO NOT include duplicate suggestions:\n\n`;
            
            for (const comment of existingComments) {
                existingCommentsContext += `- **${comment.author}**`;
                if (comment.filePath) {
                    existingCommentsContext += ` on \`${comment.filePath}\``;
                }
                if (comment.line) {
                    existingCommentsContext += ` (line ${comment.line})`;
                }
                existingCommentsContext += `: "${comment.content.substring(0, 200)}${comment.content.length > 200 ? '...' : ''}"\n`;
            }
            existingCommentsContext += `\n`;
        }

        // Build the review prompt with file contents
        let filesContext = '';
        for (const file of prData.files || []) {
            if (file.content) {
                // Add line numbers to content
                const numberedContent = file.content.split('\n')
                    .map((line, i) => `${i + 1}: ${line}`)
                    .join('\n');
                filesContext += `\n### File: ${file.path} (${file.changeType})\n\`\`\`\n${numberedContent}\n\`\`\`\n`;
            } else {
                filesContext += `\n### File: ${file.path} (${file.changeType}) - Content not available\n`;
            }
        }

        const reviewPrompt = `You are an experienced senior full-stack engineer conducting a thorough code review.

## Pull Request Information
- **Title**: ${prData.title || 'Unknown'}
- **Description**: ${prData.description || 'No description provided'}
${existingCommentsContext}
## Files Changed (with line numbers)
${filesContext || 'No file contents available'}

## Your Task
Provide a comprehensive code review. Present your findings in a readable format with:

1. **Brief Summary** - Overall assessment of the PR
2. **Detailed Findings** - For EACH issue, provide:
   - The file and line number
   - Severity (🔴 Critical, 🟡 Warning, or 🔵 Suggestion)
   - Clear explanation of the issue
   - **Suggested code fix** when applicable

3. **🧪 Unit Tests Section** - IMPORTANT: For any functions/methods that lack tests or have insufficient test coverage:
   - Identify the function/method that needs testing
   - Write COMPLETE, RUNNABLE unit test code (not just suggestions)
   - Use the appropriate testing framework based on the language:
     - TypeScript/JavaScript: Jest or Mocha
     - Python: pytest or unittest
     - C#: xUnit or NUnit
     - Java: JUnit
   - Include multiple test cases covering:
     - Happy path scenarios
     - Edge cases (null, empty, boundary values)
     - Error scenarios
   - Provide the full test file content that can be directly used

4. **🔄 Duplicate Code Detection** - IMPORTANT: Analyze the code for duplications:
   - **Within File Duplicates**: Look for repeated code blocks, similar functions, or copy-pasted logic within the same file
   - **Cross-File Duplicates**: Identify similar code patterns across different files in the PR
   - **Near Duplicates**: Find code that is almost identical with minor variations (different variable names, slight logic changes)
   
   For each duplicate found:
   - Identify ALL locations where the duplicate exists (file paths and line numbers)
   - Calculate approximate duplication (e.g., "~15 lines duplicated")
   - Provide a REFACTORED solution that eliminates the duplication:
     - Extract to a shared utility function/method
     - Create a base class or mixin
     - Use a helper module
     - Apply DRY (Don't Repeat Yourself) principle
   - Show the complete refactored code that can replace the duplicates

After your readable review, include a STRUCTURED DATA section at the end using this EXACT format for EACH issue (this allows posting comments to the PR):

<!-- REVIEW_DATA
[ISSUE]
FILE: <exact file path>
LINE: <line number>
SEVERITY: <critical|warning|suggestion>
SFI_PILLAR: <SFI pillar if security-related, or NONE>
SFI_PRINCIPLE: <SFI principle if security-related, or NONE>
COMMENT: <your detailed comment>
SUGGESTED_CODE: <corrected code snippet, or NONE if no code change needed>
[/ISSUE]
REVIEW_DATA -->

**Microsoft Secure Future Initiative (SFI) Mapping:**
For security-related issues, include the relevant SFI pillar and principle:

SFI Pillars:
- **Protect Identities and Secrets**: Hardcoded credentials, weak auth, token exposure, secret management
- **Protect Tenants and Isolate Production Systems**: Tenant isolation, prod/dev separation, access controls
- **Protect Networks**: Network security, firewall rules, TLS/SSL, exposed endpoints
- **Protect Engineering Systems**: Supply chain, dependencies, build pipeline security
- **Monitor and Detect Threats**: Logging, monitoring, audit trails, threat detection
- **Accelerate Response and Remediation**: Incident response, vulnerability patching

SFI Engineering Principles:
- **Secure by Default**: Default configurations should be secure (e.g., HTTPS by default)
- **Secure by Design**: Architecture decisions that prevent vulnerabilities (e.g., parameterized queries)
- **Secure Operations**: Runtime security practices (e.g., least privilege, monitoring)

For unit test comments, use this format:
<!-- REVIEW_DATA
[ISSUE]
FILE: <path to the file that needs tests>
LINE: 1
SEVERITY: suggestion
COMMENT: Missing unit tests for this file. Here are comprehensive tests that should be added.
SUGGESTED_CODE:
// Test file: <suggested test file name>
<complete runnable test code>
[/ISSUE]
REVIEW_DATA -->

For duplicate code comments, use this format:
<!-- REVIEW_DATA
[ISSUE]
FILE: <path to first file with duplicate>
LINE: <starting line of duplicate>
SEVERITY: warning
COMMENT: 🔄 DUPLICATE CODE DETECTED: This code block (~X lines) is duplicated in [list other locations]. This violates the DRY principle and increases maintenance burden. Here's a refactored solution to eliminate the duplication.
SUGGESTED_CODE:
// Shared utility: <suggested utility file name>
<complete refactored code that eliminates duplication>

// Usage in <file1>:
<how to use the shared code>

// Usage in <file2>:
<how to use the shared code>
[/ISSUE]
REVIEW_DATA -->

Categories to review:
1. **🐛 Bugs & Issues**: Logic errors, potential runtime issues, null/undefined handling
2. **🔒 Security + SFI**: SQL injection, XSS, exposed secrets, authentication issues - MUST include SFI pillar and principle mapping
3. **⚡ Performance**: N+1 queries, unnecessary loops, memory leaks
4. **📝 Code Quality**: Naming, readability, code duplication
5. **🏗️ Architecture**: Design patterns, SOLID principles
6. **✅ Best Practices**: Error handling, logging, type safety
7. **🧪 Testing**: Missing tests - MUST provide actual test code, not just "add tests"
8. **🔄 Duplicates**: Code duplication within or across files - MUST provide refactored solution

CRITICAL INSTRUCTIONS:
- Include the exact file path from the files listed above
- Use actual line numbers shown in the code (the numbers before the colons)
- Be specific and actionable in your comments
- For testing suggestions, ALWAYS provide complete, runnable test code
- For duplicate code, ALWAYS provide the refactored solution with shared utility
- Never just say "add unit tests" or "remove duplicates" - write the actual code
- The REVIEW_DATA section at the end is REQUIRED for each issue

Start with your readable review, then end with the REVIEW_DATA section:`;

        const messages = [
            vscode.LanguageModelChatMessage.User(reviewPrompt)
        ];

        const comments: ReviewComment[] = [];
        let fullResponse = '';

        try {
            const chatResponse = await request.model.sendRequest(messages, {}, token);
            
            for await (const fragment of chatResponse.text) {
                stream.markdown(fragment);
                fullResponse += fragment;
            }

            // Parse the response for review comments from the REVIEW_DATA section
            const issueRegex = /\[ISSUE\]\s*\n?FILE:\s*(.+?)\s*\n?LINE:\s*(\d+)\s*\n?SEVERITY:\s*(critical|warning|suggestion)\s*\n?SFI_PILLAR:\s*(.+?)\s*\n?SFI_PRINCIPLE:\s*(.+?)\s*\n?COMMENT:\s*([\s\S]*?)\n?SUGGESTED_CODE:\s*([\s\S]*?)\[\/ISSUE\]/gi;
            
            let match;
            while ((match = issueRegex.exec(fullResponse)) !== null) {
                const sfiPillar = match[4].trim();
                const sfiPrinciple = match[5].trim();
                const suggestedCode = match[7].trim();
                comments.push({
                    filePath: match[1].trim(),
                    line: parseInt(match[2], 10),
                    severity: match[3].toLowerCase() as 'critical' | 'warning' | 'suggestion',
                    comment: match[6].trim(),
                    suggestedCode: suggestedCode.toLowerCase() === 'none' ? undefined : suggestedCode,
                    sfiPillar: sfiPillar.toLowerCase() === 'none' ? undefined : sfiPillar,
                    sfiPrinciple: sfiPrinciple.toLowerCase() === 'none' ? undefined : sfiPrinciple
                });
            }

        } catch (error) {
            stream.markdown('⚠️ Could not connect to AI model. Unable to generate review comments.\n\n');
            stream.markdown('Please check that you have a language model available in VS Code (e.g., GitHub Copilot).\n');
        }

        return comments;
    }

    private async fetchPRData(prUrl: string): Promise<{
        success: boolean;
        error?: string;
        prId?: string;
        repoId?: string;
        organization?: string;  // Organization URL used for API calls
        project?: string;       // Project name used for API calls
        title?: string;
        description?: string;
        author?: string;
        sourceBranch?: string;
        targetBranch?: string;
        sourceRefNameFull?: string;
        targetRefNameFull?: string;
        files?: PRChangedFile[];
        totalFiles?: number;
        truncated?: boolean;
    }> {
        const config = SetupWizard.getConfig();
        
        // Parse the ADO URL to get org, project, and PR ID
        const parsedUrl = parseADOUrl(prUrl);
        
        // Use parsed values or fall back to config/manual extraction
        const organization = parsedUrl?.organization || config.organization;
        const project = parsedUrl?.project || config.project || '';
        
        // Extract PR ID from URL
        let prId = parsedUrl?.prId || prUrl;
        if (!parsedUrl?.prId && prUrl.includes('/pullrequest/')) {
            const parts = prUrl.split('/pullrequest/');
            prId = parts[1]?.split('/')[0]?.split('?')[0] || prUrl;
        }

        // Validate we have required info
        if (!project) {
            return { success: false, error: 'Could not determine project from URL. Please provide a full ADO PR URL.' };
        }

        try {
            const headers = await getADOAuthHeaders();
            if (!headers) {
                return { success: false, error: 'Authentication failed. Please run /setup.' };
            }

            // Fetch PR details using org/project from URL
            const prResponse = await fetch(
                `${organization}/${encodeAdoPathSegment(project)}/_apis/git/pullrequests/${prId}?api-version=7.0`,
                { headers }
            );

            if (!prResponse.ok) {
                return { success: false, error: `Failed to fetch PR: ${prResponse.status} ${prResponse.statusText}` };
            }

            const prDetails = await prResponse.json() as {
                pullRequestId: number;
                title: string;
                description: string;
                createdBy: { displayName: string };
                sourceRefName: string;
                targetRefName: string;
                repository: { id: string; name: string };
                lastMergeSourceCommit?: { commitId: string };
                lastMergeTargetCommit?: { commitId: string };
            };

            // Fetch PR iterations to get file changes
            const repoId = prDetails.repository.id;
            const iterationsResponse = await fetch(
                `${organization}/${encodeAdoPathSegment(project)}/_apis/git/repositories/${repoId}/pullrequests/${prId}/iterations?api-version=7.0`,
                { headers }
            );

            const files: PRChangedFile[] = [];

            if (iterationsResponse.ok) {
                const iterations = await iterationsResponse.json() as { value: Array<{ id: number }> };
                if (iterations.value && iterations.value.length > 0) {
                    const latestIteration = iterations.value[iterations.value.length - 1].id;
                    
                    // Get changes from latest iteration
                    const changesResponse = await fetch(
                        `${organization}/${encodeAdoPathSegment(project)}/_apis/git/repositories/${repoId}/pullrequests/${prId}/iterations/${latestIteration}/changes?api-version=7.0`,
                        { headers }
                    );

                    if (changesResponse.ok) {
                        const changes = await changesResponse.json() as { 
                            changeEntries: Array<{ 
                                item: { path: string; objectId?: string }; 
                                changeType: number;
                            }> 
                        };

                        const getMaxCharsForPrFile = (filePath: string): number => {
                            const p = (filePath || '').toLowerCase();

                            // Dependency / package manifests (SDK inventory)
                            if (
                                p.endsWith('package.json') ||
                                p.endsWith('package-lock.json') ||
                                p.endsWith('pnpm-lock.yaml') ||
                                p.endsWith('yarn.lock') ||
                                p.endsWith('pnpm-workspace.yaml') ||
                                p.endsWith('requirements.txt') ||
                                p.endsWith('pyproject.toml') ||
                                p.endsWith('pipfile') ||
                                p.endsWith('pom.xml') ||
                                p.endsWith('go.mod') ||
                                p.endsWith('cargo.toml') ||
                                p.endsWith('.csproj') ||
                                p.endsWith('.fsproj') ||
                                p.endsWith('.vbproj') ||
                                p.endsWith('.props') ||
                                p.endsWith('.targets')
                            ) {
                                return 20000;
                            }

                            // Startup/DI wiring and integration points
                            if (/(\/|^)(startup|program|main|app|bootstrap)\./.test(p) || /(\/|^)(startup|program|main|app|bootstrap)\//.test(p)) {
                                return 20000;
                            }
                            if (/(\/|^)(extensions?|dependency|di|servicecollection|composition|hosting)\b/.test(p)) {
                                return 15000;
                            }

                            // Auth/config (token flows, credentials)
                            if (/(auth|oauth|oidc|msal|token|credential|managedidentity|identity|certificate|secret|keyvault|pat)\b/.test(p)) {
                                return 15000;
                            }
                            if (p.endsWith('.yml') || p.endsWith('.yaml') || p.endsWith('.json') || p.endsWith('.toml') || p.endsWith('.env') || p.endsWith('.config')) {
                                return 12000;
                            }

                            // Docs often contain integration/auth notes
                            if (p.endsWith('readme.md') || p.endsWith('.md')) {
                                return 12000;
                            }

                            // Default (keep small to control prompt size)
                            return 5000;
                        };
                        
                        // Fetch content for each changed file (batch limit to control context size)
                        // ADO changeType is a bitmask - map common values
                        const getChangeTypeLabel = (changeType: number): string => {
                            // Common single values
                            if (changeType === 1) return 'add';
                            if (changeType === 2) return 'edit';
                            if (changeType === 16) return 'delete';
                            if (changeType === 8) return 'rename';
                            
                            // Bitmask combinations (check for primary operation)
                            if (changeType & 1) return 'add';      // Add is present
                            if (changeType & 16) return 'delete';  // Delete is present
                            if (changeType & 8) return 'rename';   // Rename is present
                            if (changeType & 2) return 'edit';     // Edit is present
                            
                            // Other known types
                            if (changeType & 4) return 'encoding';
                            if (changeType & 32) return 'undelete';
                            if (changeType & 128) return 'merge';
                            if (changeType & 1024) return 'sourceRename';
                            if (changeType & 2048) return 'targetRename';
                            
                            // Default for any unrecognized type
                            return 'edit';
                        };

                        const totalFiles = changes.changeEntries?.length || 0;
                        const limitedChanges = changes.changeEntries || [];

                        const baseCommitId = prDetails.lastMergeTargetCommit?.commitId;
                        const targetCommitId = prDetails.lastMergeSourceCommit?.commitId;

                        const fetchItemAtCommit = async (path: string, commitId: string): Promise<string | undefined> => {
                            const url = new URL(`${organization}/${encodeAdoPathSegment(project)}/_apis/git/repositories/${encodeURIComponent(repoId)}/items`);
                            url.searchParams.set('api-version', '7.0');
                            url.searchParams.set('path', path);
                            url.searchParams.set('includeContent', 'true');
                            url.searchParams.set('versionDescriptor.version', commitId);
                            url.searchParams.set('versionDescriptor.versionType', 'commit');

                            try {
                                const res = await fetch(url.toString(), { headers });
                                if (!res.ok) return undefined;
                                const contentType = res.headers.get('content-type') ?? '';
                                if (/application\/json/i.test(contentType)) {
                                    const json = await res.json().catch(() => undefined) as any;
                                    const content = json?.content;
                                    return typeof content === 'string' ? content : undefined;
                                }
                                return await res.text();
                            } catch {
                                return undefined;
                            }
                        };

                        for (const change of limitedChanges) {
                            const filePath = change.item?.path || '';
                            const changeType = getChangeTypeLabel(change.changeType || 2);
                            
                            let content = '';
                            let reviewSnippet: string | undefined;
                            let reviewableRanges: ReviewableRange[] | undefined;
                            let changedRanges: ReviewableRange[] | undefined;
                            
                            // Fetch file content for non-deleted files
                            if (changeType !== 'delete' && change.item?.objectId) {
                                try {
                                    const contentResponse = await fetch(
                                        `${organization}/${encodeAdoPathSegment(project)}/_apis/git/repositories/${repoId}/blobs/${change.item.objectId}?api-version=7.0&$format=text`,
                                        { headers }
                                    );
                                    if (contentResponse.ok) {
                                        content = await contentResponse.text();
                                        // Limit content size (higher caps for high-signal files)
                                        const maxChars = getMaxCharsForPrFile(filePath);
                                        if (content.length > maxChars) {
                                            content = content.substring(0, maxChars) + '\n... (truncated)';
                                        }
                                    }
                                } catch {
                                    // Ignore content fetch errors
                                }
                            }

                            // Build a changed-only snippet to constrain LLM review strictly to modified lines.
                            // We prefer commit-based content when available so line numbers are stable.
                            // If commits are unavailable, we'll fall back to using the fetched target blob content and skip diffing.
                            if (changeType !== 'delete') {
                                try {
                                    const canDiff = typeof baseCommitId === 'string' && !!baseCommitId && typeof targetCommitId === 'string' && !!targetCommitId && !!filePath;
                                    if (canDiff) {
                                        const [baseText, targetText] = await Promise.all([
                                            fetchItemAtCommit(filePath, baseCommitId),
                                            fetchItemAtCommit(filePath, targetCommitId)
                                        ]);

                                        const ctx = buildPrFileReviewContext({
                                            baseText,
                                            targetText,
                                            contextLines: 5,
                                            maxSnippetChars: 18_000,
                                            maxRanges: 20
                                        });
                                        reviewSnippet = ctx.snippet || undefined;
                                        changedRanges = ctx.changedRanges;
                                        reviewableRanges = ctx.reviewableRanges;

                                        // Prefer full target content from commit for the diff webview if we can get it.
                                        if (typeof targetText === 'string' && targetText.trim()) {
                                            content = targetText;
                                            const maxChars = getMaxCharsForPrFile(filePath);
                                            if (content.length > maxChars) {
                                                content = content.substring(0, maxChars) + '\n... (truncated)';
                                            }
                                        }
                                    }
                                } catch {
                                    // Non-fatal: proceed without reviewSnippet
                                }
                            }

                            files.push({ path: filePath, changeType, content, reviewSnippet, changedRanges, reviewableRanges });
                        }

                        // No truncation; include all files returned by the API
                    }
                }
            }

            return {
                success: true,
                prId: String(prDetails.pullRequestId),
                repoId: prDetails.repository.id,
                organization,  // Include organization for later API calls
                project,       // Include project for later API calls
                title: prDetails.title,
                description: prDetails.description,
                author: prDetails.createdBy?.displayName || 'Unknown',
                sourceBranch: prDetails.sourceRefName?.replace('refs/heads/', '') || '',
                targetBranch: prDetails.targetRefName?.replace('refs/heads/', '') || '',
                sourceRefNameFull: prDetails.sourceRefName,
                targetRefNameFull: prDetails.targetRefName,
                files,
                totalFiles: files.length,
                truncated: false
            };

        } catch (error) {
            return { 
                success: false, 
                error: error instanceof Error ? error.message : 'Failed to fetch PR data' 
            };
        }
    }

    /**
     * Get repository name from repository ID using ADO API
     */
    private async getRepoNameFromId(repoId: string, organization?: string, project?: string): Promise<string | undefined> {
        try {
            const config = SetupWizard.getConfig();
            const org = organization || config.organization;
            const proj = project || config.project || '';

            if (!org || !proj) {
                return undefined;
            }

            const headers = await getADOAuthHeaders();
            if (!headers) {
                return undefined;
            }

            const response = await fetch(
                `${org}/${encodeAdoPathSegment(proj)}/_apis/git/repositories/${repoId}?api-version=7.0`,
                { headers }
            );

            if (!response.ok) {
                return undefined;
            }

            const data = await response.json() as { name?: string };
            return data.name;
        } catch (error) {
            console.warn('Could not get repo name from ID:', error);
            return undefined;
        }
    }

    private async fetchExistingPRComments(repoId: string, prId: string, organization?: string, project?: string): Promise<ExistingPRComment[]> {
        const config = SetupWizard.getConfig();
        const existingComments: ExistingPRComment[] = [];

        // Use passed org/project or fall back to config
        const org = organization || config.organization;
        const proj = project || config.project || '';

        if (!proj) {
            console.error('No project available for fetching PR comments');
            return existingComments;
        }

        try {
            const headers = await getADOAuthHeaders();
            if (!headers) {
                console.error('Failed to get auth headers for PR comments');
                return existingComments;
            }

            // Fetch all threads (comments) on the PR
            const threadsResponse = await fetch(
                `${org}/${encodeAdoPathSegment(proj)}/_apis/git/repositories/${repoId}/pullrequests/${prId}/threads?api-version=7.0`,
                { headers }
            );

            if (!threadsResponse.ok) {
                console.error('Failed to fetch PR threads:', threadsResponse.status);
                return existingComments;
            }

            const threadsData = await threadsResponse.json() as {
                value: Array<{
                    id: number;
                    status: string;
                    threadContext?: {
                        filePath?: string;
                        rightFileStart?: { line: number };
                    };
                    comments: Array<{
                        id: number;
                        content: string;
                        author: { displayName: string };
                        commentType: string;
                    }>;
                }>;
            };

            for (const thread of threadsData.value || []) {
                // Skip system-generated threads
                const firstComment = thread.comments?.[0];
                if (!firstComment || firstComment.commentType === 'system') {
                    continue;
                }

                for (const comment of thread.comments || []) {
                    if (comment.commentType === 'system') {
                        continue;
                    }

                    existingComments.push({
                        id: comment.id,
                        threadId: thread.id,
                        author: comment.author?.displayName || 'Unknown',
                        content: comment.content || '',
                        filePath: thread.threadContext?.filePath,
                        line: thread.threadContext?.rightFileStart?.line,
                        status: thread.status || 'active'
                    });
                }
            }

        } catch (error) {
            console.error('Error fetching existing PR comments:', error);
        }

        return existingComments;
    }

    private checkForDuplicateComment(
        newComment: ReviewComment,
        existingComments: ExistingPRComment[]
    ): { isDuplicate: boolean; author?: string } {
        // Normalize the new comment text for comparison
        const normalizeText = (text: string) => 
            text.toLowerCase()
                .replace(/[^\w\s]/g, ' ')
                .replace(/\s+/g, ' ')
                .trim();

        const newCommentNormalized = normalizeText(newComment.comment);
        const newCommentWords = new Set(newCommentNormalized.split(' ').filter(w => w.length > 3));

        for (const existing of existingComments) {
            // Check if same file and similar line (within 5 lines)
            const sameFile = existing.filePath && 
                existing.filePath.replace(/\\/g, '/').toLowerCase() === 
                newComment.filePath.replace(/\\/g, '/').toLowerCase();
            
            const similarLine = existing.line !== undefined && 
                Math.abs(existing.line - newComment.line) <= 5;

            // Calculate text similarity using word overlap (Jaccard similarity)
            const existingNormalized = normalizeText(existing.content);
            const existingWords = new Set(existingNormalized.split(' ').filter(w => w.length > 3));
            
            const intersection = new Set([...newCommentWords].filter(w => existingWords.has(w)));
            const union = new Set([...newCommentWords, ...existingWords]);
            const similarity = union.size > 0 ? intersection.size / union.size : 0;

            // Consider duplicate if:
            // 1. Same file + similar line + 30%+ text similarity, OR
            // 2. 50%+ text similarity regardless of location
            if ((sameFile && similarLine && similarity > 0.3) || similarity > 0.5) {
                return { isDuplicate: true, author: existing.author };
            }

            // Also check for common code review patterns/keywords
            const codeReviewKeywords = [
                'null check', 'error handling', 'exception', 'validation',
                'security', 'injection', 'hardcoded', 'credential', 'secret',
                'performance', 'memory leak', 'unused', 'dead code',
                'naming', 'refactor', 'duplicate', 'dry principle'
            ];

            for (const keyword of codeReviewKeywords) {
                if (newCommentNormalized.includes(keyword) && 
                    existingNormalized.includes(keyword) &&
                    sameFile && similarLine) {
                    return { isDuplicate: true, author: existing.author };
                }
            }
        }

        return { isDuplicate: false };
    }

    // ==================== REPOSITORY ANALYSIS ====================

    private async handleAnalyzeCommand(
        request: vscode.ChatRequest,
        stream: vscode.ChatResponseStream,
        token: vscode.CancellationToken
    ): Promise<vscode.ChatResult> {
        const repoInput = request.prompt.trim();
        
        if (!repoInput) {
            stream.markdown('⚠️ Please provide an ADO repository URL or name. Usage: `/analyze <ADO-REPO-URL>`\n\n');
            stream.markdown('**Examples:**\n');
            stream.markdown('- `/analyze https://dev.azure.com/org/project/_git/my-repo`\n');
            stream.markdown('- `/analyze my-repo` (uses configured project)\n');
            return {};
        }

        stream.markdown(`🔬 **Analyzing Repository: ${repoInput}**\n\n`);
        stream.progress('Connecting to Azure DevOps...');

        // Check if ADO is configured
        if (!SetupWizard.isConfigured()) {
            stream.markdown('⚠️ **Azure DevOps not configured**\n\n');
            stream.markdown('Please run `/setup` first to configure your ADO connection.\n');
            return {};
        }

        // Show current configuration for debugging
        const config = SetupWizard.getConfig();
        stream.markdown(`<details>\n<summary>🔧 Debug: Connection Info</summary>\n\n`);
        stream.markdown(`- **Configured Org**: \`${config.organization}\`\n`);
        stream.markdown(`- **Configured Project**: \`${config.project || '(inferred from URL)'}\`\n`);
        stream.markdown(`- **Auth Method**: Microsoft SSO\n`);
        stream.markdown(`- **Input URL**: \`${repoInput}\`\n`);
        stream.markdown(`\n</details>\n\n`);

        // Fetch repository data
        stream.progress('Step 1/5: Fetching repository structure...');
        const repoData = await this.fetchRepoData(repoInput, stream);
        
        if (!repoData.success) {
            stream.markdown(`❌ **Error**: ${repoData.error}\n`);
            return { errorDetails: { message: repoData.error || 'Unknown error' } };
        }

        stream.markdown(`### 📁 Repository: ${repoData.name}\n\n`);
        stream.markdown(`**Default Branch**: ${repoData.defaultBranch}\n`);
        stream.markdown(`**Size**: ${repoData.size ? `${Math.round(repoData.size / 1024)} KB` : 'N/A'}\n`);
        stream.markdown(`**URL**: [Open in Browser](${repoData.webUrl})\n\n`);

        // Fetch folder structure
        stream.progress('Step 2/5: Analyzing folder structure...');
        stream.markdown('---\n\n');
        stream.markdown('## 📂 Repository Structure\n\n');
        
        const structure = await this.fetchRepoStructure(repoData.id || '', repoData.defaultBranch || 'main', repoData.project);
        if (structure.length > 0) {
            stream.markdown('```\n');
            for (const item of structure.slice(0, 50)) {
                const icon = item.isFolder ? '📁' : '📄';
                stream.markdown(`${icon} ${item.path}\n`);
            }
            if (structure.length > 50) {
                stream.markdown(`... and ${structure.length - 50} more items\n`);
            }
            stream.markdown('```\n\n');
        }

        // Fetch and analyze key files
        stream.progress('Step 3/6: Reading key configuration files...');
        const keyFiles = await this.fetchKeyRepoFiles(repoData.id || '', repoData.defaultBranch || 'main', structure, repoData.project);
        
        // Use AI to generate comprehensive analysis
        stream.progress('Step 4/6: AI is analyzing the repository...');
        stream.markdown('---\n\n');
        stream.markdown('## 🤖 AI Analysis\n\n');
        stream.markdown('> ⏳ **Please wait...** Generating comprehensive repository analysis...\n\n');

        try {
            await this.generateRepoAnalysis(request, stream, token, repoData, structure, keyFiles);
        } catch (error) {
            stream.markdown(`⚠️ AI analysis encountered an issue: ${error instanceof Error ? error.message : 'Unknown error'}\n`);
        }

        // Generate architecture diagram
        stream.progress('Step 5/6: Generating architecture diagram...');
        stream.markdown('---\n\n');
        stream.markdown('## 🏗️ Architecture Diagram\n\n');
        
        try {
            await this.generateRepoArchitectureDiagram(request, stream, token, repoData, structure, keyFiles);
        } catch (error) {
            stream.markdown(`⚠️ Architecture diagram generation failed: ${error instanceof Error ? error.message : 'Unknown error'}\n`);
        }

        // Generate onboarding guide
        stream.progress('Step 6/6: Generating onboarding guide...');
        stream.markdown('---\n\n');
        stream.markdown('## 🚀 Onboarding & Integration Guide\n\n');
        
        try {
            await this.generateOnboardingGuide(request, stream, token, repoData, structure, keyFiles);
        } catch (error) {
            stream.markdown(`⚠️ Onboarding guide generation failed: ${error instanceof Error ? error.message : 'Unknown error'}\n`);
        }

        // Add button to open architecture diagram in viewer
        stream.markdown('---\n\n');
        stream.button({
            command: 'micy.openArchitectureDiagram',
            title: '📊 Open Architecture Diagram (Interactive)'
        });
        stream.markdown('\n*Click to view the architecture diagram in an interactive viewer.*\n\n');

        stream.markdown('✅ **Repository Analysis Complete**\n\n');

        return {
            metadata: {
                command: 'analyze',
                repoName: repoData.name,
                status: 'completed'
            }
        };
    }

    private async fetchRepoData(repoInput: string, stream?: vscode.ChatResponseStream): Promise<{
        success: boolean;
        error?: string;
        id?: string;
        name?: string;
        defaultBranch?: string;
        size?: number;
        webUrl?: string;
        project?: string;
    }> {
        const config = SetupWizard.getConfig();
        
        // Extract repo name and project from URL if it's a URL
        let repoName = repoInput;
        let projectName = config.project;
        let orgUrl = config.organization;
        
        // Parse full ADO URL: https://dev.azure.com/org/project/_git/repo
        // or VSTS format: https://org.visualstudio.com/project/_git/repo
        if (repoInput.includes('dev.azure.com') || repoInput.includes('visualstudio.com')) {
            try {
                const url = new URL(repoInput);
                const pathParts = url.pathname.split('/').filter(p => p);
                
                // Format: /project/_git/repo (visualstudio.com) or /org/project/_git/repo (dev.azure.com)
                if (pathParts.includes('_git')) {
                    const gitIndex = pathParts.indexOf('_git');
                    repoName = pathParts[gitIndex + 1]?.split('?')[0] || repoInput;
                    
                    // Extract project (before _git)
                    if (gitIndex > 0) {
                        projectName = pathParts[gitIndex - 1];
                    }
                    
                    // Extract org from URL
                    if (repoInput.includes('dev.azure.com')) {
                        // dev.azure.com format: https://dev.azure.com/ORG/project/_git/repo
                        // pathParts[0] is the org
                        orgUrl = `https://dev.azure.com/${pathParts[0]}`;
                        // Adjust project - it's pathParts[1] for dev.azure.com
                        if (gitIndex > 1) {
                            projectName = pathParts[gitIndex - 1];
                        }
                    } else if (repoInput.includes('visualstudio.com')) {
                        // visualstudio.com format: https://ORG.visualstudio.com/project/_git/repo
                        // Org is in the subdomain, NOT in the path
                        const hostParts = url.hostname.split('.');
                        const orgName = hostParts[0]; // e.g., "OC" from "OC.visualstudio.com"
                        orgUrl = `https://${orgName}.visualstudio.com`;
                        // Project is pathParts[0] for visualstudio.com (first path segment)
                        if (pathParts.length > 0 && gitIndex > 0) {
                            projectName = pathParts[0]; // First path segment is the project
                        }
                    }
                }
            } catch {
                // URL parsing failed, continue with original input
            }
        } else if (repoInput.includes('/_git/')) {
            const gitParts = repoInput.split('/_git/');
            if (gitParts[1]) {
                repoName = gitParts[1].split('/')[0].split('?')[0];
            }
        }

        try {
            const headers = await getADOAuthHeaders();
            if (!headers) {
                return { success: false, error: 'Authentication failed. Please run /setup.' };
            }

            // Use parsed org/project from URL, or fall back to configured values
            const apiOrg = orgUrl || config.organization;
            const apiProject = projectName || config.project;

            // Debug: Show parsed values and API URL
            const apiUrl = `${apiOrg}/${apiProject}/_apis/git/repositories/${repoName}?api-version=7.0`;
            if (stream) {
                stream.markdown(`<details>\n<summary>🔍 Debug: Parsed URL Components</summary>\n\n`);
                stream.markdown(`- **Parsed Org**: \`${apiOrg}\`\n`);
                stream.markdown(`- **Parsed Project**: \`${apiProject}\`\n`);
                stream.markdown(`- **Parsed Repo Name**: \`${repoName}\`\n`);
                stream.markdown(`- **API URL**: \`${apiUrl}\`\n`);
                stream.markdown(`\n</details>\n\n`);
            }

            // Fetch repository details
            const repoResponse = await fetch(apiUrl, { headers });

            if (!repoResponse.ok) {
                // Log the error for debugging
                const errorText = await repoResponse.text();
                console.error(`Repo fetch failed (${repoResponse.status}): ${errorText}`);
                
                // Show error details in debug
                if (stream) {
                    stream.markdown(`<details>\n<summary>❌ Debug: API Error Response</summary>\n\n`);
                    stream.markdown(`- **Status**: ${repoResponse.status} ${repoResponse.statusText}\n`);
                    stream.markdown(`- **Response**: \`\`\`${errorText.substring(0, 500)}\`\`\`\n`);
                    stream.markdown(`\n</details>\n\n`);
                }
                
                // Try listing all repos and searching
                const listUrl = `${apiOrg}/${apiProject}/_apis/git/repositories?api-version=7.0`;
                const listResponse = await fetch(listUrl, { headers });
                
                if (listResponse.ok) {
                    const repos = await listResponse.json() as { value: Array<{ name: string; id: string; defaultBranch: string; size: number; webUrl: string; project: { name: string } }> };
                    
                    // Show available repos in debug
                    if (stream && repos.value) {
                        stream.markdown(`<details>\n<summary>📋 Debug: Available Repos in Project (${repos.value.length} found)</summary>\n\n`);
                        for (const r of repos.value.slice(0, 20)) {
                            stream.markdown(`- \`${r.name}\`\n`);
                        }
                        if (repos.value.length > 20) {
                            stream.markdown(`- ... and ${repos.value.length - 20} more\n`);
                        }
                        stream.markdown(`\n</details>\n\n`);
                    }
                    
                    const matchedRepo = repos.value.find(r => 
                        r.name.toLowerCase() === repoName.toLowerCase() ||
                        r.name.toLowerCase().includes(repoName.toLowerCase())
                    );
                    
                    if (matchedRepo) {
                        return {
                            success: true,
                            id: matchedRepo.id,
                            name: matchedRepo.name,
                            defaultBranch: matchedRepo.defaultBranch?.replace('refs/heads/', '') || 'main',
                            size: matchedRepo.size,
                            webUrl: matchedRepo.webUrl,
                            project: matchedRepo.project?.name
                        };
                    }
                }
                
                // More helpful error message
                let errorMsg = `Repository '${repoName}' not found in project '${apiProject}'.`;
                if (repoResponse.status === 401 || repoResponse.status === 403) {
                    errorMsg = `Access denied to repository '${repoName}'. Please check:\n` +
                        `1. Your PAT token has **Code (Read)** permission\n` +
                        `2. You have access to project '${apiProject}'\n` +
                        `3. The PAT is not expired`;
                } else if (repoResponse.status === 404) {
                    errorMsg = `Repository '${repoName}' not found. Please verify:\n` +
                        `1. The repository name is correct\n` +
                        `2. The project '${apiProject}' contains this repo\n` +
                        `3. You have read access to this repository`;
                }
                
                return { success: false, error: errorMsg };
            }

            const repoDetails = await repoResponse.json() as {
                id: string;
                name: string;
                defaultBranch: string;
                size: number;
                webUrl: string;
                project: { name: string };
            };

            return {
                success: true,
                id: repoDetails.id,
                name: repoDetails.name,
                defaultBranch: repoDetails.defaultBranch?.replace('refs/heads/', '') || 'main',
                size: repoDetails.size,
                webUrl: repoDetails.webUrl,
                project: repoDetails.project?.name
            };

        } catch (error) {
            return { 
                success: false, 
                error: error instanceof Error ? error.message : 'Failed to fetch repository data' 
            };
        }
    }

    private async fetchRepoStructure(repoId: string, branch: string, project?: string): Promise<Array<{ path: string; isFolder: boolean; objectId?: string }>> {
        const config = SetupWizard.getConfig();
        const items: Array<{ path: string; isFolder: boolean; objectId?: string }> = [];
        const apiProject = project || config.project;

        try {
            const headers = await getADOAuthHeaders();
            if (!headers) {
                console.error('Failed to get auth headers for repo structure');
                return items;
            }
            // Add Accept header
            (headers as any)['Accept'] = 'application/json';

            // Use recursionLevel=Full to get entire tree structure in one call
            // API: GET {org}/{project}/_apis/git/repositories/{repoId}/items?recursionLevel=Full&versionDescriptor.version={branch}
            const apiUrl = `${config.organization}/${apiProject}/_apis/git/repositories/${repoId}/items?recursionLevel=Full&versionDescriptor.version=${encodeURIComponent(branch)}&api-version=7.0`;
            
            console.log(`Fetching repo structure from: ${apiUrl}`);
            
            const response = await fetch(apiUrl, { headers });

            if (!response.ok) {
                const errorText = await response.text();
                console.error(`Failed to fetch repo structure (${response.status}): ${errorText}`);
                return items;
            }

            const data = await response.json() as {
                count: number;
                value: Array<{
                    path: string;
                    isFolder: boolean;
                    objectId: string;
                    gitObjectType: string;
                }>;
            };

            // Process items (limit to prevent memory issues)
            for (const item of (data.value || []).slice(0, 300)) {
                // Skip root
                if (item.path === '/' || item.path === '') continue;
                
                items.push({
                    path: item.path,
                    isFolder: item.isFolder || item.gitObjectType === 'tree',
                    objectId: item.objectId
                });
            }
            
            // Sort: folders first, then files
            items.sort((a, b) => {
                if (a.isFolder && !b.isFolder) return -1;
                if (!a.isFolder && b.isFolder) return 1;
                return a.path.localeCompare(b.path);
            });

            console.log(`Found ${items.length} items in repo structure`);
            return items;

        } catch (error) {
            console.error('Error fetching repo structure:', error);
            return items;
        }
    }

    private async fetchKeyRepoFiles(repoId: string, branch: string, structure: Array<{ path: string; isFolder: boolean; objectId?: string }>, project?: string): Promise<Map<string, string>> {
        const config = SetupWizard.getConfig();
        const keyFiles = new Map<string, string>();
        const apiProject = project || config.project;

        // List of key files to look for
        const importantFiles = [
            '/README.md', '/readme.md', '/README.MD',
            '/package.json',
            '/requirements.txt', '/setup.py', '/pyproject.toml',
            '/Cargo.toml',
            '/go.mod',
            '/pom.xml', '/build.gradle', '/build.gradle.kts',
            '/.csproj', '/.sln',
            '/Dockerfile', '/docker-compose.yml', '/docker-compose.yaml',
            '/Makefile',
            '/tsconfig.json',
            '/.env.example', '/.env.sample',
            '/CONTRIBUTING.md', '/CHANGELOG.md',
            '/docs/README.md', '/docs/index.md',
            '/src/index.ts', '/src/index.js', '/src/main.ts', '/src/main.js',
            '/src/lib.rs', '/src/main.rs',
            '/cmd/main.go', '/main.go',
            '/appsettings.json', '/app.config',
            '/.github/workflows/ci.yml', '/.github/workflows/build.yml',
            '/azure-pipelines.yml', '/pipeline.yml'
        ];

        try {
            const headers = await getADOAuthHeaders();
            if (!headers) {
                console.error('Failed to get auth headers for file contents');
                return keyFiles;
            }

            // Find matching files from structure
            const filesToFetch = structure
                .filter(item => !item.isFolder)
                .filter(item => importantFiles.some(f => 
                    item.path.toLowerCase().endsWith(f.toLowerCase()) ||
                    item.path.toLowerCase() === f.toLowerCase()
                ))
                .slice(0, 15); // Limit to 15 key files

            // Also check for any README or config at root
            const rootFiles = structure
                .filter(item => !item.isFolder && item.path.split('/').length === 2)
                .filter(item => 
                    item.path.toLowerCase().includes('readme') ||
                    item.path.toLowerCase().includes('package.json') ||
                    item.path.toLowerCase().includes('requirements') ||
                    item.path.toLowerCase().endsWith('.csproj') ||
                    item.path.toLowerCase().endsWith('.sln')
                );

            const allFilesToFetch = [...new Set([...filesToFetch, ...rootFiles])].slice(0, 15);

            console.log(`Fetching content for ${allFilesToFetch.length} key files`);

            // Fetch content for each key file using $format=text to get actual content
            for (const file of allFilesToFetch) {
                try {
                    // Use $format=text to get raw file content instead of JSON metadata
                    // Also need to use download=false to get content as stream
                    const contentUrl = `${config.organization}/${apiProject}/_apis/git/repositories/${repoId}/items?path=${encodeURIComponent(file.path)}&versionDescriptor.version=${encodeURIComponent(branch)}&$format=text&api-version=7.0`;
                    
                    console.log(`Fetching file: ${file.path}`);
                    
                    const contentResponse = await fetch(contentUrl, { 
                        headers: {
                            'Authorization': headers['Authorization'],
                            'Accept': 'text/plain'
                        }
                    });

                    if (contentResponse.ok) {
                        const content = await contentResponse.text();
                        
                        // Check if we got JSON metadata instead of actual content
                        if (content.startsWith('{') && content.includes('"objectId"')) {
                            console.log(`Got JSON metadata for ${file.path}, trying includeContent approach`);
                            // Try alternative approach with includeContent=true
                            const altUrl = `${config.organization}/${apiProject}/_apis/git/repositories/${repoId}/items?path=${encodeURIComponent(file.path)}&versionDescriptor.version=${encodeURIComponent(branch)}&includeContent=true&api-version=7.0`;
                            const altResponse = await fetch(altUrl, { headers });
                            if (altResponse.ok) {
                                const jsonData = await altResponse.json() as { content?: string };
                                if (jsonData.content) {
                                    // Content is base64 encoded when using includeContent
                                    const decodedContent = Buffer.from(jsonData.content, 'base64').toString('utf-8');
                                    const truncatedContent = decodedContent.length > 8000 
                                        ? decodedContent.substring(0, 8000) + '\n... (truncated)' 
                                        : decodedContent;
                                    keyFiles.set(file.path, truncatedContent);
                                    continue;
                                }
                            }
                        }
                        
                        // Limit content size for analysis
                        const truncatedContent = content.length > 8000 
                            ? content.substring(0, 8000) + '\n... (truncated)' 
                            : content;
                        keyFiles.set(file.path, truncatedContent);
                    } else {
                        console.error(`Failed to fetch ${file.path}: ${contentResponse.status}`);
                    }
                } catch (err) {
                    console.error(`Error fetching ${file.path}:`, err);
                    // Skip files that fail to fetch
                }
            }

            console.log(`Successfully fetched ${keyFiles.size} key files`);
            return keyFiles;

        } catch (error) {
            console.error('Error fetching key files:', error);
            return keyFiles;
        }
    }

    private async generateRepoAnalysis(
        request: vscode.ChatRequest,
        stream: vscode.ChatResponseStream,
        token: vscode.CancellationToken,
        repoData: { name?: string; defaultBranch?: string; webUrl?: string },
        structure: Array<{ path: string; isFolder: boolean }>,
        keyFiles: Map<string, string>
    ): Promise<void> {
        // Build context from key files
        let fileContext = '';
        for (const [path, content] of keyFiles) {
            fileContext += `\n### File: ${path}\n\`\`\`\n${content}\n\`\`\`\n`;
        }

        // Build folder structure summary
        const folderSummary = structure
            .filter(s => s.isFolder)
            .map(s => s.path)
            .slice(0, 30)
            .join('\n');

        const fileSummary = structure
            .filter(s => !s.isFolder)
            .map(s => s.path)
            .slice(0, 50)
            .join('\n');

        const prompt = `You are an expert software architect analyzing a code repository. Provide a comprehensive analysis of this repository.

## Repository Information
- **Name**: ${repoData.name}
- **Default Branch**: ${repoData.defaultBranch}

## Folder Structure
\`\`\`
${folderSummary}
\`\`\`

## Key Files
\`\`\`
${fileSummary}
\`\`\`

## File Contents
${fileContext}

---

Please provide a detailed analysis with the following sections:

### 1. 📋 Executive Summary
A brief 2-3 sentence description of what this repository does and its main purpose.

### 2. 🏗️ Architecture Overview
- Project type (library, service, CLI tool, web app, etc.)
- Main technologies/frameworks used
- Programming language(s) detected
- High-level architecture pattern (monolith, microservices, modular, etc.)

### 3. 📦 Key Components
List the main modules/components and what each one does.

### 4. 🔗 Dependencies
- External dependencies and their purposes
- Internal dependencies between modules
- Any notable third-party integrations

### 5. 🔐 Security Considerations
- Any security-sensitive components identified
- Authentication/Authorization mechanisms if visible
- Areas that may need security review

### 6. 📊 Code Quality Indicators
- Test coverage presence
- CI/CD pipeline configuration
- Documentation quality
- Code organization assessment

Be specific and reference actual file paths and code where relevant.`;

        const messages = [
            vscode.LanguageModelChatMessage.User(prompt)
        ];

        try {
            const chatResponse = await request.model.sendRequest(messages, {}, token);
            for await (const fragment of chatResponse.text) {
                stream.markdown(fragment);
            }
            stream.markdown('\n');
        } catch (error) {
            throw error;
        }
    }

    private async generateRepoArchitectureDiagram(
        request: vscode.ChatRequest,
        stream: vscode.ChatResponseStream,
        token: vscode.CancellationToken,
        repoData: { name?: string; defaultBranch?: string; webUrl?: string },
        structure: Array<{ path: string; isFolder: boolean }>,
        keyFiles: Map<string, string>
    ): Promise<void> {
        // Build context from structure and key files
        const folderSummary = structure
            .filter(s => s.isFolder)
            .map(s => s.path)
            .slice(0, 40)
            .join('\n');

        const fileSummary = structure
            .filter(s => !s.isFolder)
            .map(s => s.path)
            .slice(0, 60)
            .join('\n');

        let fileContext = '';
        for (const [path, content] of keyFiles) {
            // Only include relevant config files for architecture understanding
            if (path.toLowerCase().includes('package.json') ||
                path.toLowerCase().includes('requirements') ||
                path.toLowerCase().includes('dockerfile') ||
                path.toLowerCase().includes('docker-compose') ||
                path.toLowerCase().includes('.csproj') ||
                path.toLowerCase().includes('cargo.toml') ||
                path.toLowerCase().includes('go.mod')) {
                fileContext += `\n### File: ${path}\n\`\`\`\n${content.substring(0, 2000)}\n\`\`\`\n`;
            }
        }

        const prompt = `You are a software architect. Based on the repository structure below, generate a Mermaid diagram that visualizes the architecture of this codebase.

## Repository: ${repoData.name}

## Folder Structure
\`\`\`
${folderSummary}
\`\`\`

## Key Files
\`\`\`
${fileSummary}
\`\`\`

## Configuration Files
${fileContext}

---

Generate a Mermaid diagram showing:
1. Main components/modules and their relationships
2. Data flow between components
3. External dependencies and integrations
4. Layer separation (if applicable: API, Service, Data, etc.)

Use one of these Mermaid diagram types based on what fits best:
- \`flowchart TD\` for general architecture
- \`graph LR\` for left-to-right flow
- \`C4Context\` for C4 style diagrams

IMPORTANT RULES:
1. Output ONLY the Mermaid code, no explanation before or after
2. Start directly with the diagram type (e.g., \`flowchart TD\`)
3. Use meaningful node names based on actual folder/file names
4. Group related components using subgraphs
5. Use appropriate styling:
   - Services/APIs: style with fill:#42a5f5
   - Data/Storage: style with fill:#66bb6a
   - External: style with fill:#ffa726
   - Core: style with fill:#ab47bc
6. Keep the diagram readable (max 20-25 nodes)
7. Use clear, short labels

Example format:
\`\`\`
flowchart TD
    subgraph API["🌐 API Layer"]
        A[Controllers]
        B[Middleware]
    end
    subgraph Service["⚙️ Service Layer"]
        C[BusinessLogic]
        D[Handlers]
    end
    A --> C
    B --> A
    C --> D
\`\`\`

Now generate the architecture diagram for this repository:`;

        const messages = [
            vscode.LanguageModelChatMessage.User(prompt)
        ];

        try {
            let mermaidCode = '';
            const chatResponse = await request.model.sendRequest(messages, {}, token);
            
            for await (const fragment of chatResponse.text) {
                mermaidCode += fragment;
            }

            // Clean up the mermaid code - remove markdown code blocks if present
            mermaidCode = mermaidCode.trim();
            if (mermaidCode.startsWith('```mermaid')) {
                mermaidCode = mermaidCode.replace(/^```mermaid\n?/, '').replace(/\n?```$/, '');
            } else if (mermaidCode.startsWith('```')) {
                mermaidCode = mermaidCode.replace(/^```\n?/, '').replace(/\n?```$/, '');
            }

            // Store for the viewer
            lastArchitectureDiagram = mermaidCode;

            // Show button for interactive Mermaid viewer
            stream.markdown('An architecture diagram has been generated for this repository.\n\n');
            stream.button({
                command: 'micy.openArchitectureDiagram',
                title: '🏗️ Open Architecture Diagram'
            });
            stream.markdown('\n\n*Click the button above to view the interactive diagram with zoom, export & edit options.*\n');

        } catch (error) {
            throw error;
        }
    }

    private async generateOnboardingGuide(
        request: vscode.ChatRequest,
        stream: vscode.ChatResponseStream,
        token: vscode.CancellationToken,
        repoData: { name?: string; defaultBranch?: string; webUrl?: string },
        structure: Array<{ path: string; isFolder: boolean }>,
        keyFiles: Map<string, string>
    ): Promise<void> {
        // Build context from key files
        let fileContext = '';
        for (const [path, content] of keyFiles) {
            if (path.toLowerCase().includes('readme') || 
                path.toLowerCase().includes('package.json') ||
                path.toLowerCase().includes('requirements') ||
                path.toLowerCase().includes('contributing') ||
                path.toLowerCase().includes('docker') ||
                path.toLowerCase().includes('pipeline')) {
                fileContext += `\n### File: ${path}\n\`\`\`\n${content}\n\`\`\`\n`;
            }
        }

        const prompt = `You are a senior developer creating an onboarding guide for a new team member. Based on this repository, create a practical guide for getting started.

## Repository: ${repoData.name}

## Relevant Configuration Files
${fileContext}

---

Please create a comprehensive onboarding guide with the following sections:

### 1. 🚀 Quick Start
Step-by-step instructions to:
- Clone the repository
- Install prerequisites
- Set up the development environment
- Run the application locally

### 2. 📋 Prerequisites
- Required software (with specific versions if detectable)
- Required accounts or access permissions
- Environment setup needs

### 3. 🔧 Configuration
- Environment variables needed (list them)
- Configuration files to modify
- Secrets or credentials required (DO NOT include actual values)

### 4. 🏃 Running the Project
- Development mode commands
- Build commands
- Test commands
- Common tasks

### 5. 📝 Whitelisting & Access Requirements
Based on the repository type, list any potential:
- Service principal permissions needed
- Network/firewall whitelisting
- Azure/AWS/GCP resource access
- API key registrations
- Internal Microsoft (or org) access requests

### 6. 🔌 Integration Guide
If someone wants to use this as a library/dependency:
- How to install/reference it
- Basic usage example
- Configuration needed
- Common integration patterns

### 7. ⚠️ Common Gotchas
- Known issues new developers face
- Platform-specific considerations
- Tips for smoother onboarding

Be specific with actual commands and file paths from the repository. If information isn't available, clearly state what the user should look for or who to ask.`;

        const messages = [
            vscode.LanguageModelChatMessage.User(prompt)
        ];

        try {
            const chatResponse = await request.model.sendRequest(messages, {}, token);
            for await (const fragment of chatResponse.text) {
                stream.markdown(fragment);
            }
            stream.markdown('\n');
        } catch (error) {
            throw error;
        }
    }

    private async handleTaskCommand(
        request: vscode.ChatRequest,
        stream: vscode.ChatResponseStream,
        token: vscode.CancellationToken
    ): Promise<vscode.ChatResult> {
        const taskDescription = request.prompt.trim();
        
        if (!taskDescription) {
            stream.markdown('⚠️ Please provide a task description. Usage: `/task <description>`');
            return {};
        }

        stream.markdown(`# 📋 SK Multi-Agent Task Execution\n\n`);
        stream.markdown(`**Task:** ${taskDescription}\n\n`);
        stream.markdown('*Using Semantic Kernel orchestrated agents to plan, analyze, and execute*\n\n');
        stream.markdown('---\n\n');

        try {
            // Get language model
            const [model] = await vscode.lm.selectChatModels({
                vendor: 'copilot',
                family: 'gpt-4o'
            });

            if (!model) {
                stream.markdown('❌ No language model available. Please ensure GitHub Copilot is active.\n');
                return {};
            }

            // Use SK Orchestrator for multi-agent workflow
            const skOrchestrator = this.getSKOrchestrator();
            const workspaceFolder = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;

            // Configure the SK orchestrator with the model and token
            skOrchestrator.configure(model, token);

            // Execute SK-based task workflow
            stream.markdown('## 🤖 Agent Orchestration\n\n');
            stream.progress('Starting Semantic Kernel multi-agent workflow...');

            const result = await skOrchestrator.executeTask(
                taskDescription,
                stream
            );

            // Display results
            stream.markdown('\n---\n');
            stream.markdown('## 📊 Orchestration Results\n\n');
            
            if (result.success) {
                stream.markdown('✅ **Task workflow completed successfully**\n\n');
                stream.markdown(`### Summary:\n\n${result.summary}\n\n`);
            } else {
                stream.markdown(`❌ **Task workflow failed**\n\n${result.summary}\n\n`);
            }

            // Show memory bank location
            const memoryBankPath = workspaceFolder ? `${workspaceFolder}/.micy/memory_bank.md` : null;

            stream.markdown('\n---\n');
            stream.markdown('## 📁 Memory Bank\n\n');
            stream.markdown('Agent decisions and insights have been logged to `.micy/memory_bank.md`\n\n');
            if (memoryBankPath) {
                stream.button({
                    title: '📋 View Memory Bank',
                    command: 'vscode.open',
                    arguments: [vscode.Uri.file(memoryBankPath)]
                });
            }

            return {
                metadata: {
                    command: 'task',
                    taskDescription: taskDescription,
                    status: result.success ? 'completed' : 'failed',
                    multiAgent: true,
                    orchestrator: 'semantic-kernel'
                }
            };

        } catch (error) {
            const errorMsg = error instanceof Error ? error.message : String(error);
            stream.markdown(`\n❌ **Error**: ${errorMsg}\n`);
            return { errorDetails: { message: errorMsg } };
        }
    }

    /**
     * Handle /s360 command - Fetch and analyze S360 action items
     */
    private async handleS360Command(
        request: vscode.ChatRequest,
        stream: vscode.ChatResponseStream,
        token: vscode.CancellationToken
    ): Promise<vscode.ChatResult> {
        const prompt = request.prompt.trim().toLowerCase();
        
        // Handle subcommands
        if (prompt === 'configure' || prompt === 'config' || prompt === 'setup') {
            return await this.handleS360Configure(stream);
        }

        // Handle fix subcommand
        if (prompt === 'fix' || prompt.startsWith('fix ')) {
            return await this.handleS360FixCommand(request, stream, token);
        }

        // Get stored configuration
        let alias = this.context.globalState.get<string>(S360_ALIAS_KEY);
        let serviceTreeId = this.context.globalState.get<string>(S360_SERVICE_TREE_ID_KEY);

        // If not configured, prompt user for one-time setup
        if (!alias || !serviceTreeId) {
            stream.markdown('## 🔧 S360 Configuration Required (One-time Setup)\n\n');

            // Prompt for alias
            const inputAlias = await vscode.window.showInputBox({
                prompt: 'Enter your Microsoft alias (e.g., sungoyal)',
                placeHolder: 'alias',
                ignoreFocusOut: true
            });

            if (!inputAlias) {
                stream.markdown('❌ Configuration cancelled. Run `/s360` again to configure.\n');
                return {};
            }

            // Prompt for service tree ID
            const inputServiceTreeId = await vscode.window.showInputBox({
                prompt: 'Enter your Service Tree ID (UUID format)',
                placeHolder: 'xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx',
                ignoreFocusOut: true,
                validateInput: (value) => {
                    const uuidRegex = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
                    return uuidRegex.test(value) ? null : 'Please enter a valid UUID';
                }
            });

            if (!inputServiceTreeId) {
                stream.markdown('❌ Configuration cancelled. Run `/s360` again to configure.\n');
                return {};
            }

            // Store configuration
            alias = inputAlias;
            serviceTreeId = inputServiceTreeId;
            await this.context.globalState.update(S360_ALIAS_KEY, alias);
            await this.context.globalState.update(S360_SERVICE_TREE_ID_KEY, serviceTreeId);

            stream.markdown(`✅ Configuration saved!\n\n`);
        }

        // Display header
        stream.markdown(`## 📋 S360 Action Items\n\n`);
        stream.markdown(`**Alias**: \`${alias}\` | **Service Tree ID**: \`${serviceTreeId}\`\n\n`);

        try {
            // Create S360 service and use Kusto directly
            const s360Service = createS360Service(this.context);
            
            stream.markdown('🔄 *Initializing Kusto connection to S360 database...*\n\n');
            
            const kustoInit = await s360Service.initializeKusto();
            if (!kustoInit) {
                // Fallback to MCP approach
                stream.markdown('⚠️ *Kusto connection failed. Falling back to Copilot MCP tools...*\n\n');
                return await this.handleS360CommandViaMCP(alias, serviceTreeId, stream);
            }

            stream.markdown('✅ *Connected to S360 Kusto database*\n\n');

            // Get summary first
            stream.markdown('### Summary\n\n');
            const summary = await s360Service.getActionItemSummaryViaKusto(serviceTreeId, alias);
            
            stream.markdown(`| Metric | Count |\n`);
            stream.markdown(`|--------|-------|\n`);
            stream.markdown(`| **Total Items** | ${summary.total} |\n`);
            stream.markdown(`| **Out of SLA** | ${summary.outOfSla} |\n`);
            stream.markdown(`| **Component Governance (Code Fix)** | ${summary.componentGovernance} |\n\n`);

            stream.markdown('**By Type:**\n');
            for (const [type, count] of Object.entries(summary.byType)) {
                if (count > 0) {
                    stream.markdown(`- ${type}: ${count}\n`);
                }
            }
            stream.markdown('\n');

            // Fetch all items
            stream.markdown('### All Action Items\n\n');
            const allItems = await s360Service.fetchS360ItemsViaKusto(serviceTreeId, alias);
            
            stream.markdown('| # | Title | Due Date | SLA | Type |\n');
            stream.markdown('|---|-------|----------|-----|------|\n');
            
            let i = 1;
            for (const item of allItems) {
                const dueDate = item.CurrentDueDate ? new Date(item.CurrentDueDate).toLocaleDateString() : 'N/A';
                const sla = item.SLAState === 'OutOfSla' ? '❌ Out' : '✅ In';
                const type = item.Title.startsWith('MVS-') ? '🔧 CG' : 
                             item.Title.toLowerCase().includes('attestation') ? '📝 Attest' :
                             item.Title.toLowerCase().includes('auth') ? '🔒 Auth' : 'Other';
                const title = item.Title.length > 50 ? item.Title.substring(0, 47) + '...' : item.Title;
                stream.markdown(`| ${i++} | ${title} | ${dueDate} | ${sla} | ${type} |\n`);
            }
            stream.markdown('\n');

            // Component Governance items with details
            if (summary.componentGovernance > 0) {
                stream.markdown('### 🔧 Component Governance Items (Code Fix Required)\n\n');
                
                const cgItems = await s360Service.getComponentGovernanceItemsViaKusto(serviceTreeId, alias);
                
                stream.markdown('| # | Title | Component | Path | Severity | ADO |\n');
                stream.markdown('|---|-------|-----------|------|----------|-----|\n');
                
                let j = 1;
                for (const { item, details } of cgItems) {
                    const component = details.component.split(' ')[0] || 'N/A';
                    const path = details.path || 'N/A';
                    const severity = details.severity || item.S360Dimensions?.cgSeverity || 'N/A';
                    const ado = details.workItemId 
                        ? `[#${details.workItemId}](${details.workItemUrl})` 
                        : 'N/A';
                    stream.markdown(`| ${j++} | ${item.Title} | \`${component}\` | \`${path}\` | ${severity} | ${ado} |\n`);
                }
                stream.markdown('\n');

                // Fetch ADO Work Item details for enriched information
                stream.markdown('### 📋 ADO Work Item Details\n\n');
                stream.markdown('*Fetching details from Azure DevOps...*\n\n');
                
                let adoFetched = 0;
                for (const { item, details } of cgItems) {
                    if (details.workItemUrl && details.workItemId) {
                        const wiInfo = s360Service.parseWorkItemUrl(details.workItemUrl);
                        if (wiInfo) {
                            try {
                                const workItem = await s360Service.fetchWorkItem(wiInfo.organization, wiInfo.project, wiInfo.workItemId);
                                if (workItem) {
                                    adoFetched++;
                                    stream.markdown(`#### ${item.Title}\n\n`);
                                    stream.markdown(`**ADO Work Item**: [#${workItem.id} - ${workItem.title}](${workItem.url})\n\n`);
                                    stream.markdown(`**State**: ${workItem.state} | **Assigned To**: ${workItem.assignedTo || 'Unassigned'}\n\n`);
                                    
                                    if (workItem.componentName) {
                                        stream.markdown(`**Component**: \`${workItem.componentName}\`\n`);
                                    }
                                    if (workItem.currentVersion && workItem.targetVersion) {
                                        stream.markdown(`**Version Upgrade**: \`${workItem.currentVersion}\` → \`${workItem.targetVersion}\`\n`);
                                    }
                                    if (workItem.affectedFiles && workItem.affectedFiles.length > 0) {
                                        stream.markdown(`**Affected Files**:\n`);
                                        for (const file of workItem.affectedFiles) {
                                            stream.markdown(`- \`${file}\`\n`);
                                        }
                                    }
                                    
                                    // Show description/repro steps if available
                                    if (workItem.description) {
                                        const cleanDesc = workItem.description.replace(/<[^>]*>/g, '').trim();
                                        if (cleanDesc.length > 0) {
                                            const shortDesc = cleanDesc.length > 300 ? cleanDesc.substring(0, 297) + '...' : cleanDesc;
                                            stream.markdown(`\n**Description**: ${shortDesc}\n`);
                                        }
                                    }
                                    stream.markdown('\n---\n\n');
                                }
                            } catch (error) {
                                const errMsg = error instanceof Error ? error.message : String(error);
                                stream.markdown(`⚠️ *Could not fetch ADO details for ${item.Title}: ${errMsg}*\n\n`);
                            }
                        }
                    }
                }

                if (adoFetched === 0) {
                    stream.markdown('*No ADO work items could be fetched. The work item URLs may be missing or inaccessible.*\n\n');
                }

                stream.markdown('💡 *Run `/s360 fix` to automatically apply code fixes for these items.*\n\n');
            }

            stream.markdown('---\n');
            stream.markdown('💡 *Use `/s360 configure` to update your settings. Use `/s360 fix` to apply fixes.*\n');

            // Clean up
            s360Service.dispose();

            return {
                metadata: {
                    command: 's360',
                    alias: alias,
                    serviceTreeId: serviceTreeId,
                    itemCount: allItems.length,
                    cgCount: summary.componentGovernance,
                    source: 'kusto'
                }
            };
        } catch (error) {
            const errorMsg = error instanceof Error ? error.message : String(error);
            stream.markdown(`\n⚠️ *Error fetching via Kusto: ${errorMsg}*\n\n`);
            stream.markdown('*Falling back to Copilot MCP tools...*\n\n');
            return await this.handleS360CommandViaMCP(alias, serviceTreeId, stream);
        }
    }

    /**
     * Fallback: Handle S360 via MCP (opens Copilot chat)
     */
    private async handleS360CommandViaMCP(
        alias: string, 
        serviceTreeId: string, 
        stream: vscode.ChatResponseStream
    ): Promise<vscode.ChatResult> {
        // Build the analysis query using stored config
        const analysisQuery = `Search for active S360 action items with target ID ${serviceTreeId} and provide a complete analysis categorizing all items assigned to ${alias} by fix type (code change, configuration change, deployment change, or attestation). Group by SLA status (Out of SLA, Approaching SLA, In SLA) and provide effort estimates and recommended actions for each item.`;

        stream.markdown('🔄 *Opening Copilot to fetch your S360 items with MCP tools...*\n\n');
        stream.markdown('💡 *Use `/s360 configure` to update your settings.*\n');

        // Open a new chat with the query - Copilot (without @micy) has MCP tool access
        setTimeout(async () => {
            try {
                // Try to open chat with the query pre-filled and submitted
                await vscode.commands.executeCommand('workbench.action.chat.open', {
                    query: analysisQuery,
                    isPartialQuery: false  // Submit immediately
                });
            } catch {
                // Fallback: copy to clipboard
                await vscode.env.clipboard.writeText(analysisQuery);
                vscode.window.showInformationMessage(
                    'S360 query copied! Open a new chat (Ctrl+Alt+I) and paste to analyze.',
                    'Open Chat'
                ).then(selection => {
                    if (selection === 'Open Chat') {
                        vscode.commands.executeCommand('workbench.action.chat.open');
                    }
                });
            }
        }, 500);

        return {
            metadata: {
                command: 's360',
                alias: alias,
                serviceTreeId: serviceTreeId
            }
        };
    }

    /**
     * Handle /logs command - Natural language DGrep log queries
     */
    private async handleLogsCommand(
        request: vscode.ChatRequest,
        stream: vscode.ChatResponseStream,
        token: vscode.CancellationToken
    ): Promise<vscode.ChatResult> {
        const nl = request.prompt.trim();
        if (!nl) {
            stream.markdown('Warning: please provide a log query in natural language. Usage: `/logs <what you want to find>`\n');
            stream.markdown('Example: `/logs spikes in 500s for service X in last 2 hours; include correlated requestId`\n');

            // Also offer one-time setup from the empty-command path.
            stream.button({
                title: 'Run DGrep Setup',
                command: 'micy.setupDGrep'
            });
            stream.button({
                title: 'Open Micy Settings',
                command: 'micy.configure'
            });
            return {};
        }

        let cfg: { namespaceRegex: string };
        try {
            cfg = { namespaceRegex: getDGrepConfig().namespaceRegex };
        } catch (e) {
            const msg = e instanceof Error ? e.message : String(e);
            stream.markdown(`DGrep is not configured: ${msg}\n`);
            stream.markdown('Configure `micy.dgrep.endpoint`, `micy.dgrep.mdsEndpoint`, `micy.dgrep.namespaceRegex` and set env `MICY_DGREP_ACCESS_TOKEN`.\n');
            stream.button({
                title: 'Run DGrep Setup',
                command: 'micy.setupDGrep'
            });
            stream.button({
                title: 'Open Micy Settings',
                command: 'micy.configure'
            });
            return {};
        }

        // Auth preflight:
        // - In SSO/auto mode: allow transparent scope discovery and interactive sign-in at runtime.
        // - In env/secret mode: require an existing token.
        const auth = getDGrepAuthSettings();
        if (auth.authMode === 'secret' || auth.authMode === 'env') {
            if (!(await hasDGrepAccessToken())) {
                stream.markdown('DGrep access token is missing. Run setup to store it securely, or set env var `MICY_DGREP_ACCESS_TOKEN`.\n');
                stream.button({
                    title: 'Run DGrep Setup',
                    command: 'micy.setupDGrep'
                });
                return {};
            }
        } else {
            // SSO/auto: continue even if scopes are not configured.
            // We'll attempt to infer scopes from the DGrep endpoints and then trigger Microsoft SSO.
        }

        stream.markdown('## Logs (Natural Language to DGrep)\n\n');
        stream.markdown(`**Request:** ${nl}\n\n`);
        stream.progress('Planning DGrep query from natural language...');

        try {
            const nowUtc = new Date().toISOString();
            const defaults = {
                nowUtc,
                defaultNamespaceRegex: cfg.namespaceRegex,
                defaultMaxRows: 2000,
                defaultWindowMinutes: 30
            };

            const runOnce = async (plannedFrom: string) => {
                const plan = await planDGrepQueryFromNaturalLanguage(plannedFrom, defaults, token);

                stream.markdown('### Planned Query\n\n');
                stream.markdown(`**Time (UTC):** ${plan.startTimeUtc} → ${plan.endTimeUtc}\n\n`);
                if (plan.namespaceRegex) {
                    stream.markdown(`**NamespaceRegex:** \`${plan.namespaceRegex}\`\n\n`);
                }
                if (plan.nameRegex) {
                    stream.markdown(`**NameRegex:** \`${plan.nameRegex}\`\n\n`);
                }
                if (plan.reasoning) {
                    stream.markdown(`**Why:** ${plan.reasoning}\n\n`);
                }
                stream.markdown('**Query:**\n');
                stream.markdown('```\n' + plan.query + '\n```\n');

                stream.button({
                    title: 'Copy Planned Query JSON',
                    command: 'micy.copyToClipboard',
                    arguments: [JSON.stringify(plan, null, 2)]
                });

                stream.progress('Running DGrep query...');
                const result = await runDGrepQueryRowSet({
                    startTimeUtc: plan.startTimeUtc,
                    endTimeUtc: plan.endTimeUtc,
                    query: plan.query,
                    queryType: plan.queryType,
                    maxRows: plan.maxRows,
                    namespaceRegex: plan.namespaceRegex,
                    nameRegex: plan.nameRegex
                }, token);

                return { plan, result };
            };

            const first = await runOnce(nl);
            let finalResult = first.result;

            if (!finalResult.success) {
                const errorMessage = finalResult.error?.message || 'Unknown error';
                stream.markdown('\n---\n');
                stream.markdown('### Result\n\n');
                stream.markdown(`DGrep query failed: ${errorMessage}\n\n`);

                // Single bounded retry: re-plan incorporating DGrep error.
                stream.progress('Retrying plan with DGrep error feedback...');
                const retryPrompt = `${nl}\n\nDGrep error:\n${errorMessage}\n\nRevise the query plan to address the error.`;
                const second = await runOnce(retryPrompt);
                finalResult = second.result;
            }

            stream.markdown('\n---\n');
            stream.markdown('### Result\n\n');

            if (!finalResult.success) {
                stream.markdown(`DGrep query failed: ${finalResult.error?.message || 'Unknown error'}\n\n`);
                stream.button({
                    title: 'Copy DGrep Error JSON',
                    command: 'micy.copyToClipboard',
                    arguments: [JSON.stringify(finalResult, null, 2)]
                });
                return { metadata: { command: 'logs', status: 'failed' } };
            }

            stream.markdown('DGrep query succeeded.\n\n');
            if (finalResult.queryId) {
                stream.markdown(`**QueryId:** \`${finalResult.queryId}\`\n\n`);
            }

            stream.button({
                title: 'Copy DGrep Result JSON',
                command: 'micy.copyToClipboard',
                arguments: [JSON.stringify(finalResult, null, 2)]
            });

            return { metadata: { command: 'logs', status: 'completed' } };
        } catch (error) {
            const msg = error instanceof Error ? error.message : String(error);
            stream.markdown(`\nError: ${msg}\n`);
            if (/Missing DGrep access token/i.test(msg)) {
                stream.button({
                    title: 'Run DGrep Setup',
                    command: 'micy.setupDGrep'
                });
            }
            return { errorDetails: { message: msg } };
        }
    }

    /**
     * Trigger S360 analysis by opening chat with the query
     */
    private async triggerS360Analysis(): Promise<void> {
        const alias = this.context.globalState.get<string>(S360_ALIAS_KEY);
        const serviceTreeId = this.context.globalState.get<string>(S360_SERVICE_TREE_ID_KEY);

        if (!alias || !serviceTreeId) {
            vscode.window.showErrorMessage('S360 not configured. Run @micy /s360 first.');
            return;
        }

        const query = `Search for active S360 action items with target ID ${serviceTreeId} and analyze items assigned to ${alias} by fix type.`;
        
        // Copy to clipboard and show notification
        await vscode.env.clipboard.writeText(query);
        vscode.window.showInformationMessage('S360 query copied to clipboard. Paste in chat to analyze.');
    }

    /**
     * Handle S360 configuration
     */
    private async handleS360Configure(stream: vscode.ChatResponseStream): Promise<vscode.ChatResult> {
        stream.markdown('## 🔧 S360 Configuration\n\n');

        const currentAlias = this.context.globalState.get<string>(S360_ALIAS_KEY);
        const currentServiceTreeId = this.context.globalState.get<string>(S360_SERVICE_TREE_ID_KEY);

        if (currentAlias || currentServiceTreeId) {
            stream.markdown('**Current Configuration:**\n');
            stream.markdown(`- Alias: ${currentAlias || 'Not set'}\n`);
            stream.markdown(`- Service Tree ID: ${currentServiceTreeId || 'Not set'}\n\n`);
        }

        // Prompt for new alias
        const inputAlias = await vscode.window.showInputBox({
            prompt: 'Enter your Microsoft alias',
            placeHolder: 'alias',
            value: currentAlias,
            ignoreFocusOut: true
        });

        if (!inputAlias) {
            stream.markdown('❌ Configuration cancelled.\n');
            return {};
        }

        // Prompt for service tree ID
        const inputServiceTreeId = await vscode.window.showInputBox({
            prompt: 'Enter your Service Tree ID (UUID format)',
            placeHolder: 'xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx',
            value: currentServiceTreeId,
            ignoreFocusOut: true,
            validateInput: (value) => {
                const uuidRegex = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
                return uuidRegex.test(value) ? null : 'Please enter a valid UUID';
            }
        });

        if (!inputServiceTreeId) {
            stream.markdown('❌ Configuration cancelled.\n');
            return {};
        }

        // Save configuration
        await this.context.globalState.update(S360_ALIAS_KEY, inputAlias);
        await this.context.globalState.update(S360_SERVICE_TREE_ID_KEY, inputServiceTreeId);

        stream.markdown(`✅ **Configuration Updated!**\n\n`);
        stream.markdown(`- **Alias**: ${inputAlias}\n`);
        stream.markdown(`- **Service Tree ID**: ${inputServiceTreeId}\n\n`);
        stream.markdown('Run `/s360` to fetch and analyze your action items.\n');

        return {};
    }

    /**
     * Handle /s360 fix command - Fetch code-fixable S360 items and apply fixes using LM API
     * 
     * This is a language-agnostic fix system that:
     * 1. Searches ALL files in workspace for the component
     * 2. Uses LM API to understand the file format and generate exact fix
     * 3. Applies the fix using VS Code file APIs
     */
    private async handleS360FixCommand(
        request: vscode.ChatRequest,
        stream: vscode.ChatResponseStream,
        token: vscode.CancellationToken
    ): Promise<vscode.ChatResult> {
        const fixArgsRaw = request.prompt.trim();
        const fixArgs = fixArgsRaw.toLowerCase();

        // Fix mode selection:
        // - Historically this was implicit (type "copilot" or "chat"), which is easy to miss.
        // - Prefer Copilot Chat handoff by default because quality tends to be better.
        let fixMode: 'copilotChat' | 'agentLoop' | undefined;
        if (fixArgs.includes('copilot') || fixArgs.includes('chat') || fixArgs.includes('handoff')) {
            fixMode = 'copilotChat';
        } else if (fixArgs.includes('agent') || fixArgs.includes('loop') || fixArgs.includes('local')) {
            fixMode = 'agentLoop';
        }

        // Get stored configuration
        const alias = this.context.globalState.get<string>(S360_ALIAS_KEY);
        const serviceTreeId = this.context.globalState.get<string>(S360_SERVICE_TREE_ID_KEY);

        if (!alias || !serviceTreeId) {
            stream.markdown('## ⚠️ S360 Not Configured\n\n');
            stream.markdown('Please run `/s360` first to configure your alias and service tree ID.\n');
            return {};
        }

        // Get current workspace folder
        const workspaceFolder = vscode.workspace.workspaceFolders?.[0];
        if (!workspaceFolder) {
            stream.markdown('## ⚠️ No Workspace Open\n\n');
            stream.markdown('Please open a workspace/repository before running `/s360 fix`.\n');
            return {};
        }

        const workspacePath = workspaceFolder.uri.fsPath;
        const workspaceName = workspaceFolder.name;

        // Display header
        stream.markdown(`## 🔧 S360 Code Fix Mode (AI-Powered)\n\n`);
        stream.markdown(`**Alias**: \`${alias}\`\n`);
        stream.markdown(`**Service Tree ID**: \`${serviceTreeId}\`\n`);
        stream.markdown(`**Workspace**: \`${workspaceName}\`\n\n`);

        if (!fixMode) {
            const pick = await vscode.window.showQuickPick(
                [
                    {
                        label: 'Copilot Chat handoff (recommended)',
                        description: 'Higher-quality reasoning; Copilot applies changes; Micy waits for completion tool',
                        value: 'copilotChat' as const
                    },
                    {
                        label: 'Extension-hosted agent loop',
                        description: 'Runs via VS Code LM API + Micy tools inside the extension host',
                        value: 'agentLoop' as const
                    }
                ],
                {
                    title: 'Choose S360 fix mode',
                    placeHolder: 'Select how you want Micy to apply S360 fixes',
                    ignoreFocusOut: true
                }
            );
            if (!pick) {
                stream.markdown('⚠️ S360 fix cancelled (no mode selected).\n');
                return {};
            }
            fixMode = pick.value;
        }

        const preferCopilotChat = fixMode === 'copilotChat';

        stream.markdown(`**Fix Mode**: ${preferCopilotChat ? 'Copilot Chat handoff (recommended)' : 'Extension-hosted agent loop'}\n\n`);
        stream.markdown('Tip: you can force a mode with `/s360 fix copilot` or `/s360 fix agent`.\n\n');

        try {
            // Create S360 service and authenticate
            const s360Service = createS360Service(this.context);
            
            stream.markdown('### Step 1: Authenticating with Azure...\n\n');
            
            const adoAuth = await s360Service.authenticateADO();
            if (!adoAuth) {
                stream.markdown('⚠️ ADO authentication failed. Will try to proceed with S360 only.\n\n');
            } else {
                stream.markdown('✅ ADO authentication successful\n\n');
            }

            // Fetch S360 items (uses Kusto internally with fallback)
            stream.markdown('### Step 2: Fetching S360 Action Items...\n\n');
            
            let s360Items: any[] = [];
            try {
                s360Items = await s360Service.fetchS360Items(serviceTreeId);
                stream.markdown(`✅ Found ${s360Items.length} S360 items\n\n`);
            } catch (s360Error) {
                // S360 direct API might not be accessible, show instructions
                stream.markdown('⚠️ **S360 Direct API Access Not Available**\n\n');
                stream.markdown('The S360 API requires internal Microsoft network access. Please use one of these alternatives:\n\n');
                stream.markdown('1. **Use Copilot Chat directly** (without @micy) - it has S360 MCP tool access\n');
                stream.markdown('2. **Run from corpnet** or VPN connected to Microsoft network\n\n');
                
                // Provide the query for manual use
                const manualQuery = `Search for active S360 action items with target ID ${serviceTreeId}. For each MVS/Component Governance item, fetch the linked ADO work item to get component name, version, and files to update. Then apply fixes to this workspace: ${workspacePath}`;
                
                stream.markdown('**Copy this query to a new Copilot chat:**\n');
                stream.markdown('```\n' + manualQuery + '\n```\n\n');
                
                await vscode.env.clipboard.writeText(manualQuery);
                stream.markdown('📋 Query copied to clipboard!\n');
                
                return {
                    metadata: {
                        command: 's360_fix',
                        error: 'S360 API not accessible',
                        fallbackQuery: manualQuery
                    }
                };
            }

            if (s360Items.length === 0) {
                stream.markdown('ℹ️ No S360 action items found for this service.\n');
                return {};
            }

            // Analyze and enrich items
            stream.markdown('### Step 3: Analyzing Items & Fetching ADO Work Item Details...\n\n');
            
            const enrichedItems = await s360Service.enrichS360Items(s360Items, (msg) => {
                stream.markdown(`  ${msg}\n`);
            });

            // Display summary
            stream.markdown('\n' + s360Service.formatItemsAsMarkdown(enrichedItems) + '\n');

            // Filter code-fixable items
            const codeFixItems = enrichedItems.filter(item => item.requiresCodeFix);
            
            if (codeFixItems.length === 0) {
                stream.markdown('### ℹ️ No Code-Fixable Items\n\n');
                stream.markdown('All S360 items are configuration, attestation, or deployment related - no code changes needed.\n');
                return {};
            }

            // Step 4: Apply AI-powered fixes using Multi-Agent Orchestrator
            stream.markdown(`### Step 4: Multi-Agent S360 Fix Orchestration\n\n`);
            stream.markdown(`Found ${codeFixItems.length} items requiring code fixes.\n\n`);
            
            // Initialize S360 Orchestrator with multi-agent architecture
            const s360Orchestrator = createS360Orchestrator(workspaceFolder);
            await s360Orchestrator.initialize();
            
            stream.markdown(`🤖 **Multi-Agent Architecture Enabled**\n`);
            stream.markdown(`- **Analyzer Agent**: Finds affected files\n`);
            stream.markdown(`- **Version Resolver Agent**: Queries Azure Artifacts\n`);
            stream.markdown(`- **Copilot Agent**: Applies edits (with handoff detection)\n`);
            stream.markdown(`- **Verification Agent**: Validates changes\n\n`);
            
            let successCount = 0;
            let failCount = 0;
            const fixResults: Array<{ component: string; status: string; file?: string; details?: string }> = [];
            
            for (const item of codeFixItems) {
                if (token.isCancellationRequested) {
                    stream.markdown('⚠️ Operation cancelled.\n');
                    break;
                }
                
                // Extract component details from various sources
                let componentName = item.componentName;
                let currentVersion = item.currentVersion;
                let pathHint = '';
                
                // Source 1: S360Dimensions.cgComponent
                const cgComponent = item.s360Item.S360Dimensions?.cgComponent || item.s360Item.CustomDimensions?.cgComponent;
                if (cgComponent && !componentName) {
                    const cgMatch = cgComponent.match(/^([A-Za-z0-9._-]+)\s+(\d+\.\d+\.\d+(?:\.\d+)?)/i);
                    if (cgMatch) {
                        componentName = cgMatch[1];
                        currentVersion = cgMatch[2];
                    }
                }
                
                // Source 2: Parse from S360 item title
                if (!componentName) {
                    const titleMatch = item.s360Item.Title.match(/in\s+([A-Za-z0-9._-]+)\s+(\d+\.\d+\.\d+(?:\.\d+)?)/i);
                    if (titleMatch) {
                        componentName = titleMatch[1];
                        currentVersion = titleMatch[2];
                    }
                }
                
                // Source 3: ADO Work Item
                if (!componentName && item.adoWorkItem?.componentName) {
                    componentName = item.adoWorkItem.componentName;
                    currentVersion = item.adoWorkItem.currentVersion;
                }
                
                // Get path hint
                pathHint = item.s360Item.S360Dimensions?.cgPath || 
                           item.s360Item.CustomDimensions?.cgPath || 
                           item.affectedFiles?.[0] || '';
                
                if (!componentName) {
                    stream.markdown(`\n#### ⚠️ ${item.s360Item.Title}\n\n`);
                    stream.markdown(`Could not extract component name. Please check [S360 Alert](${item.s360Item.URL}) manually.\n`);
                    fixResults.push({ component: 'Unknown', status: '⚠️ No component name', details: item.s360Item.URL });
                    failCount++;
                    continue;
                }
                
                stream.markdown(`\n#### 🔍 Fixing: \`${componentName}\` (v${currentVersion || '?'})\n\n`);
                
                // Apply the fix using Multi-Agent Orchestrator
                try {
                    // Create S360 action item for orchestrator
                    const s360ActionItem: S360ActionItem = {
                        kpiId: (item.s360Item as any).KpiId || (item.s360Item as any).kpiId || '',
                        kpiActionItemId: (item.s360Item as any).KpiActionItemId || (item.s360Item as any).kpiActionItemId || '',
                        kpiName: item.s360Item.Title || (item.s360Item as any).title || '',
                        componentName: componentName,
                        advisoryTitle: item.s360Item.Title || (item.s360Item as any).title || '',
                        dueDate: (item.s360Item as any).DueDate || (item.s360Item as any).dueDate 
                            ? new Date((item.s360Item as any).DueDate || (item.s360Item as any).dueDate) 
                            : undefined,
                        severity: (item.s360Item as any).Severity || (item.s360Item as any).severity
                    };
                    
                    // Execute multi-agent orchestrated fix with tool invocation token
                    // The toolInvocationToken enables native VS Code confirmation dialogs
                    const orchestratorResult = await s360Orchestrator.executeS360Fix(
                        s360ActionItem,
                        { 
                            markdown: (content: string) => stream.markdown(content),
                            button: (cmd: vscode.Command) => stream.button(cmd),
                            toolInvocationToken: request.toolInvocationToken
                        },
                        token,
                        preferCopilotChat ? { mode: 'copilotChat' } : { mode: 'agentLoop' }
                    );
                    
                    if (orchestratorResult.success) {
                        successCount++;
                        fixResults.push({ 
                            component: componentName, 
                            status: '✅ Fixed', 
                            file: orchestratorResult.filesModified.join(', '),
                            details: orchestratorResult.message
                        });
                    } else {
                        failCount++;
                        fixResults.push({ 
                            component: componentName, 
                            status: '❌ Failed', 
                            details: orchestratorResult.error 
                        });
                    }
                } catch (fixError) {
                    failCount++;
                    const errorMsg = fixError instanceof Error ? fixError.message : String(fixError);
                    stream.markdown(`❌ Error: ${errorMsg}\n`);
                    fixResults.push({ 
                        component: componentName, 
                        status: '❌ Error', 
                        details: errorMsg 
                    });
                }
            }

            // Summary
            stream.markdown('\n---\n\n');
            stream.markdown('### 📊 Multi-Agent Fix Summary\n\n');
            stream.markdown(`| Component | Status | Files Modified | Details |\n`);
            stream.markdown(`|-----------|--------|----------------|----------|\n`);
            for (const result of fixResults) {
                const file = result.file ? `\`${result.file}\`` : '-';
                const details = result.details || '-';
                stream.markdown(`| \`${result.component}\` | ${result.status} | ${file} | ${details} |\n`);
            }
            stream.markdown(`\n**Total**: ${successCount} fixed, ${failCount} failed/skipped\n\n`);


            if (successCount > 0) {
                stream.markdown('### ✅ Next Steps\n\n');
                stream.markdown('1. Review the changes in the Source Control panel\n');
                stream.markdown('2. Build and test the project\n');
                stream.markdown('3. Commit changes and create a PR\n');
                stream.markdown('4. Mark S360 items as resolved\n');
            }

            return {
                metadata: {
                    command: 's360_fix',
                    alias: alias,
                    serviceTreeId: serviceTreeId,
                    workspace: workspacePath,
                    itemsProcessed: codeFixItems.length,
                    successCount,
                    failCount,
                    mode: preferCopilotChat ? 'copilotChat' : 'agentLoop'
                }
            };

        } catch (error) {
            const errorMsg = error instanceof Error ? error.message : String(error);
            stream.markdown(`\n❌ **Error**: ${errorMsg}\n`);
            return { errorDetails: { message: errorMsg } };
        }
    }

    /**
     * Apply a component version fix using LM API for intelligence and VS Code APIs for file operations.
     * This is language-agnostic and works with any dependency file format.
     * Uses PackageVersionService to resolve actual versions from Azure Artifacts and public registries.
     */
    private async applyComponentFix(
        request: vscode.ChatRequest,
        stream: vscode.ChatResponseStream,
        token: vscode.CancellationToken,
        componentName: string,
        currentVersion: string,
        pathHint: string,
        workspaceFolder: vscode.WorkspaceFolder
    ): Promise<{ success: boolean; file?: string; details?: string; error?: string }> {
        
        // Initialize package version service for resolving latest versions
        const packageVersionService = createPackageVersionService(workspaceFolder);
        await packageVersionService.initialize();
        
        // Dependency file patterns for different languages
        const dependencyFilePatterns = [
            // .NET
            '**/*.csproj',
            '**/Directory.Packages.props',
            '**/packages.config',
            '**/Directory.Build.props',
            // Node.js
            '**/package.json',
            // Python
            '**/requirements.txt',
            '**/requirements*.txt',
            '**/pyproject.toml',
            '**/setup.py',
            '**/setup.cfg',
            '**/Pipfile',
            // Java/Kotlin
            '**/pom.xml',
            '**/build.gradle',
            '**/build.gradle.kts',
            // Go
            '**/go.mod',
            // Ruby
            '**/Gemfile',
            // Rust
            '**/Cargo.toml',
            // PHP
            '**/composer.json'
        ];

        // Directories to exclude from search
        const excludePattern = '**/node_modules/**,**/bin/**,**/obj/**,**/.git/**,**/dist/**,**/build/**,**/target/**,**/.venv/**,**/venv/**';

        stream.markdown(`🔎 Searching for \`${componentName}\` in workspace...\n`);

        // Step 1: Find files containing the component name
        const matchingFiles: Array<{ uri: vscode.Uri; content: string; relativePath: string }> = [];
        
        for (const pattern of dependencyFilePatterns) {
            if (token.isCancellationRequested) {
                return { success: false, error: 'Cancelled' };
            }
            
            try {
                const files = await vscode.workspace.findFiles(
                    new vscode.RelativePattern(workspaceFolder, pattern),
                    excludePattern,
                    100 // max results per pattern
                );
                
                for (const fileUri of files) {
                    try {
                        const content = (await vscode.workspace.fs.readFile(fileUri)).toString();
                        
                        // Case-insensitive search for component name
                        if (content.toLowerCase().includes(componentName.toLowerCase())) {
                            const relativePath = vscode.workspace.asRelativePath(fileUri, false);
                            matchingFiles.push({ uri: fileUri, content, relativePath });
                        }
                    } catch {
                        // Skip files that can't be read
                    }
                }
            } catch {
                // Skip patterns that fail
            }
        }

        if (matchingFiles.length === 0) {
            stream.markdown(`❌ Component \`${componentName}\` not found in any dependency files.\n`);
            return { success: false, error: 'Component not found in workspace' };
        }

        stream.markdown(`📁 Found in ${matchingFiles.length} file(s): ${matchingFiles.map(f => `\`${f.relativePath}\``).join(', ')}\n`);

        // Step 2: Use LM API to determine the fix for each file
        for (const file of matchingFiles) {
            if (token.isCancellationRequested) {
                return { success: false, error: 'Cancelled' };
            }

            stream.markdown(`\n📝 Analyzing \`${file.relativePath}\`...\n`);

            // Prepare the LM prompt - ask for JSON response with old/new text
            const lmPrompt = `You are a dependency version upgrade assistant. Analyze this file and provide the EXACT text replacement needed to upgrade the specified package.

FILE PATH: ${file.relativePath}
FILE CONTENT:
\`\`\`
${file.content.substring(0, 15000)}
\`\`\`

TASK: Find the package/dependency "${componentName}" ${currentVersion ? `(currently version ${currentVersion})` : ''} and determine how to upgrade it to the latest secure version.

IMPORTANT RULES:
1. Return ONLY a JSON object, no markdown, no explanation
2. The "oldText" must be an EXACT substring from the file content (copy it precisely including whitespace)
3. The "newText" should be the same line(s) with ONLY the version number changed
4. If you can't determine the latest version, use a placeholder like "LATEST" that we can resolve
5. If the package is not found or no update is needed, return {"found": false, "reason": "explanation"}

RESPONSE FORMAT (JSON only):
{
  "found": true,
  "packageName": "exact package name as it appears",
  "currentVersion": "current version found",
  "newVersion": "recommended new version",
  "oldText": "exact text to replace (copy from file)",
  "newText": "replacement text with new version",
  "fileType": "csproj|package.json|requirements.txt|etc"
}

Respond with ONLY the JSON object:`;

            try {
                const messages = [
                    vscode.LanguageModelChatMessage.User(lmPrompt)
                ];

                const lmResponse = await request.model.sendRequest(messages, {}, token);
                
                // Collect the full response
                let responseText = '';
                for await (const fragment of lmResponse.text) {
                    responseText += fragment;
                }

                // Parse the JSON response
                let fixInfo: {
                    found: boolean;
                    reason?: string;
                    packageName?: string;
                    currentVersion?: string;
                    newVersion?: string;
                    oldText?: string;
                    newText?: string;
                    fileType?: string;
                };

                try {
                    // Try to extract JSON from response (handle markdown code blocks)
                    let jsonStr = responseText.trim();
                    if (jsonStr.startsWith('```')) {
                        // Remove markdown code block
                        jsonStr = jsonStr.replace(/^```(?:json)?\n?/, '').replace(/\n?```$/, '');
                    }
                    fixInfo = JSON.parse(jsonStr);
                } catch (parseError) {
                    stream.markdown(`⚠️ Could not parse LM response for \`${file.relativePath}\`\n`);
                    continue;
                }

                if (!fixInfo.found) {
                    stream.markdown(`ℹ️ ${fixInfo.reason || 'Package not found in this file'}\n`);
                    continue;
                }

                if (!fixInfo.oldText || !fixInfo.newText) {
                    stream.markdown(`⚠️ LM did not provide replacement text\n`);
                    continue;
                }

                // Step 2.5: Resolve "LATEST" placeholder using PackageVersionService
                if (fixInfo.newVersion === 'LATEST' || fixInfo.newVersion?.toUpperCase() === 'LATEST') {
                    const packageType = packageVersionService.detectPackageType(file.relativePath);
                    stream.markdown(`🔍 Resolving latest version for \`${fixInfo.packageName || componentName}\` (type: ${packageType})...\n`);
                    
                    // Show discovered feeds
                    const feeds = packageVersionService.getDiscoveredFeeds().filter(f => f.type === packageType);
                    if (feeds.length > 0) {
                        stream.markdown(`   📂 Found ${feeds.length} feed(s): ${feeds.map(f => f.isAzureArtifacts ? f.name + ' (internal)' : f.name).join(', ')}\n`);
                    } else {
                        stream.markdown(`   ⚠️ No feeds found for package type: ${packageType}\n`);
                    }
                    
                    const versionInfo = await packageVersionService.getLatestVersion(
                        fixInfo.packageName || componentName,
                        packageType
                    );
                    
                    if (versionInfo) {
                        stream.markdown(`📦 Found version \`${versionInfo.latestVersion}\` from ${versionInfo.source}${versionInfo.isInternal ? ' (internal)' : ''}\n`);
                        fixInfo.newVersion = versionInfo.latestVersion;
                        // Update the newText with the actual version
                        fixInfo.newText = fixInfo.newText.replace(/LATEST/gi, versionInfo.latestVersion);
                    } else {
                        stream.markdown(`⚠️ Could not resolve latest version from any feed. Please update manually.\n`);
                        stream.markdown(`   💡 Ensure \`nuget.config\` contains Azure Artifacts feed URLs and you are authenticated.\n`);
                        continue;
                    }
                }

                // Verify the oldText exists in the file
                if (!file.content.includes(fixInfo.oldText)) {
                    stream.markdown(`⚠️ Could not find exact text to replace\n`);
                    
                    // Try a more flexible approach - search case-insensitively
                    const lowerContent = file.content.toLowerCase();
                    const lowerOldText = fixInfo.oldText.toLowerCase();
                    if (lowerContent.includes(lowerOldText)) {
                        stream.markdown(`ℹ️ Found with different casing, attempting flexible match...\n`);
                        // Find the actual position and extract the real text
                        const index = lowerContent.indexOf(lowerOldText);
                        const actualOldText = file.content.substring(index, index + fixInfo.oldText.length);
                        fixInfo.oldText = actualOldText;
                    } else {
                        continue;
                    }
                }

                // Step 3: Apply the fix
                stream.markdown(`🔄 Upgrading \`${fixInfo.packageName}\`: \`${fixInfo.currentVersion}\` → \`${fixInfo.newVersion}\`\n`);

                const newContent = file.content.replace(fixInfo.oldText, fixInfo.newText);
                
                if (newContent === file.content) {
                    stream.markdown(`⚠️ No changes made (text replacement had no effect)\n`);
                    continue;
                }

                // Write the updated content
                const encoder = new TextEncoder();
                await vscode.workspace.fs.writeFile(file.uri, encoder.encode(newContent));

                stream.markdown(`✅ Updated \`${file.relativePath}\`\n`);
                stream.markdown(`   - **Before**: \`${fixInfo.oldText.trim().substring(0, 80)}...\`\n`);
                stream.markdown(`   - **After**: \`${fixInfo.newText.trim().substring(0, 80)}...\`\n`);

                return {
                    success: true,
                    file: file.relativePath,
                    details: `${fixInfo.currentVersion} → ${fixInfo.newVersion}`
                };

            } catch (lmError) {
                const errorMsg = lmError instanceof Error ? lmError.message : String(lmError);
                stream.markdown(`⚠️ LM error for \`${file.relativePath}\`: ${errorMsg}\n`);
                continue;
            }
        }

        return { success: false, error: 'Could not apply fix to any matching file' };
    }

    /**
     * Escape special regex characters in a string
     */
    private escapeRegex(str: string): string {
        return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    }

    private async handleGeneralQuery(
        request: vscode.ChatRequest,
        stream: vscode.ChatResponseStream,
        token: vscode.CancellationToken
    ): Promise<vscode.ChatResult> {
        stream.markdown('👋 **Hello! I\'m Micy, your AI Engineering Assistant.**\n\n');
        stream.markdown('I can help you with:\n\n');
        stream.markdown('- **`/setup`** - Configure Azure DevOps connection\n');
        stream.markdown('- **`/bug <ADO-BUG-ID>`** - Fetch bug details, analyze, and prepare a fix\n');
        stream.markdown('- **`/review <ADO-PR-URL>`** - Review code in a Pull Request\n');
        stream.markdown('- **`/review_local`** - Review your uncommitted local changes\n');
        stream.markdown('- **`/address_pr_review <ADO-PR-URL>`** - Address existing PR review comments (suggest/apply fixes, optionally create a new PR)\n');
        stream.markdown('- **`/analyze <ADO-REPO-URL>`** - Analyze an ADO repository in detail\n');
        stream.markdown('- **`/task <description>`** - Plan and execute complex tasks\n');
        stream.markdown('- **`/setup_repo <url>`** - Setup from any documentation URL\n');
        stream.markdown('- **`/s360`** - Fetch and analyze S360 action items\n');
        stream.markdown('- **`/s360 fix`** - Auto-fix code-related S360 items in current repo\n');
        stream.markdown('- **`/logs <query>`** - Query logs using DGrep (natural language)\n');
        stream.markdown('- **`/build_code_review_guidelines`** - Learn review guidelines from PR history\n');
        stream.markdown('- **`/forgex_icm [project]`** - Find ForgeX-tagged bugs and tag their ICM incidents with "ai_used"\n\n');

        // Show configuration status
        if (!SetupWizard.isConfigured()) {
            stream.markdown('⚠️ **Azure DevOps not configured** - Run `/setup` to get started\n\n');
        } else {
            stream.markdown('✅ **Azure DevOps configured** - Ready to work!\n\n');
        }

        if (request.prompt.trim()) {
            stream.markdown('---\n\n');
            stream.markdown(`You asked: *${request.prompt}*\n\n`);
            
            // Use the language model to respond
            const messages = [
                vscode.LanguageModelChatMessage.User(
                    `You are Micy, an AI engineering assistant. Help the user with their query. 
                    Be concise and helpful. If they need to use specific commands, guide them.
                    
                    User query: ${request.prompt}`
                )
            ];

            try {
                const chatResponse = await request.model.sendRequest(messages, {}, token);
                for await (const fragment of chatResponse.text) {
                    stream.markdown(fragment);
                }
            } catch (error) {
                stream.markdown('I can help you better if you use one of my specific commands listed above.');
            }
        }

        return {};
    }

    private async handleSetupCommand(
        stream: vscode.ChatResponseStream
    ): Promise<vscode.ChatResult> {
        stream.markdown('⚙️ **Azure DevOps Setup**\n\n');
        
        // Check current configuration status
        if (SetupWizard.isConfigured()) {
            const config = SetupWizard.getConfig();
            stream.markdown('✅ **Current Configuration:**\n');
            stream.markdown(`- **Organization**: ${config.organization}\n`);
            stream.markdown(`- **Project**: ${config.project || '(inferred from URLs)'}\n`);
            stream.markdown(`- **Auth Method**: Microsoft SSO\n\n`);
            stream.markdown('---\n\n');
            stream.markdown('Would you like to reconfigure? The setup wizard will open shortly...\n');
        } else {
            stream.markdown('No Azure DevOps configuration found.\n\n');
            stream.markdown('The setup wizard will guide you through:\n');
            stream.markdown('1. 🏢 **Organization URL** - Your ADO organization\n');
            stream.markdown('2. 🔐 **Microsoft SSO** - Sign in with your Microsoft account\n');
            stream.markdown('\n*Note: Project is inferred automatically from PR/Bug URLs.*\n\n');
            stream.markdown('---\n\n');
            stream.markdown('Opening setup wizard...\n');
        }

        // Trigger the setup wizard
        setTimeout(() => {
            vscode.commands.executeCommand('micy.setup');
        }, 500);

        return {
            metadata: {
                command: 'setup'
            }
        };
    }

    /**
     * Handle the setup_repo command - fetch docs and execute setup steps
     */
    private async handleSetupRepoCommand(
        request: vscode.ChatRequest,
        stream: vscode.ChatResponseStream,
        token: vscode.CancellationToken
    ): Promise<vscode.ChatResult> {
        const docUrl = request.prompt.trim();

        if (!docUrl) {
            stream.markdown('⚠️ **Usage**: `/setup_repo <url>`\n\n');
            stream.markdown('Provide a URL to documentation, and I\'ll extract and execute the setup steps.\n\n');
            stream.markdown('**Supported Sources:**\n');
            stream.markdown('- 📦 GitHub repositories (auto-fetches README)\n');
            stream.markdown('- 📄 GitHub file URLs (blob links)\n');
            stream.markdown('- 📘 Azure DevOps Wiki pages (uses your ADO credentials)\n');
            stream.markdown('- 📦 npm package pages\n');
            stream.markdown('- 🐍 PyPI package pages\n');
            stream.markdown('- 🌐 Any web page with setup instructions\n\n');
            stream.markdown('**Examples:**\n');
            stream.markdown('- `@micy /setup_repo https://github.com/4R9UN/mcp-kql-server`\n');
            stream.markdown('- `@micy /setup_repo https://org.visualstudio.com/Project/_wiki/wikis/Wiki/123/Setup-Page`\n');
            stream.markdown('- `@micy /setup_repo https://www.npmjs.com/package/mcp-kql-server`\n');
            stream.markdown('- `@micy /setup_repo https://docs.example.com/getting-started`\n');
            return {};
        }

        // Validate URL format
        if (!docUrl.startsWith('http://') && !docUrl.startsWith('https://')) {
            stream.markdown('❌ **Invalid URL**: Please provide a valid HTTP/HTTPS URL.\n');
            return {};
        }

        stream.markdown(`# 🚀 Setup from Documentation\n\n`);
        stream.markdown(`**Source:** ${docUrl}\n\n`);
        stream.markdown('---\n\n');

        try {
            // Get language model
            const [model] = await vscode.lm.selectChatModels({
                vendor: 'copilot',
                family: 'gpt-4o'
            });

            if (!model) {
                stream.markdown('❌ No language model available. Please ensure GitHub Copilot is active.\n');
                return {};
            }

            // Create the setup agent
            const workspaceFolder = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
            const setupAgent = createSetupAgent(workspaceFolder);

            // Create a task for the agent
            const task = createTask(
                'setup-repo',
                `Setup repository from ${docUrl}`,
                ['research', 'code'],
                {
                    context: {
                        metadata: {
                            documentUrl: docUrl
                        }
                    }
                }
            );

            // Create chat output stream adapter
            const chatStream: ChatOutputStream = {
                progress: (message: string) => stream.progress(message),
                markdown: async (content: string) => { stream.markdown(content); },
                button: async (command: vscode.Command) => { stream.button(command); },
                anchor: async (uri: vscode.Uri, title?: string) => { stream.anchor(uri, title); }
            };

            // Execute the setup agent
            const result = await setupAgent.execute({
                task,
                stream: chatStream,
                model,
                token
            });

            if (result.success) {
                stream.markdown('\n---\n\n');
                stream.markdown('## ✅ Setup Complete!\n\n');
                stream.markdown('All steps have been executed. Please check the terminal for any pending actions.\n');
            } else {
                stream.markdown('\n---\n\n');
                stream.markdown(`## ⚠️ Setup Partially Complete\n\n`);
                const errorMsg = result.errors?.join(', ') || 'Some steps may have failed. Please review the output above.';
                stream.markdown(`${errorMsg}\n`);
            }

            return {
                metadata: {
                    command: 'setup_repo',
                    url: docUrl,
                    success: result.success
                }
            };

        } catch (error) {
            const errorMsg = error instanceof Error ? error.message : String(error);
            stream.markdown(`\n❌ **Error**: ${errorMsg}\n`);
            return { errorDetails: { message: errorMsg } };
        }
    }

    /**
     * Handle /ecs command - Fetch ECS configuration via @1js/ecs-client
     */
    private async handleEcsCommand(
        request: vscode.ChatRequest,
        stream: vscode.ChatResponseStream,
        token: vscode.CancellationToken
    ): Promise<vscode.ChatResult> {
        const args = request.prompt.trim();
        if (!args) {
            stream.markdown('⚠️ **Usage**: `/ecs fetch`\n\n');
            stream.markdown('Configure the following settings first:\n');
            stream.markdown('- `micy.ecs.domain` (URL, e.g. https://ecs.office.com)\n');
            stream.markdown('- `micy.ecs.agents` (array of strings)\n\n');
            stream.button({
                title: 'Run ECS Setup',
                command: 'micy.setupEcs'
            });
            stream.button({
                title: 'Open Micy Settings',
                command: 'micy.configure'
            });
            return {};
        }

        const [subcommand] = args.split(/\s+/);
        if (subcommand !== 'fetch') {
            stream.markdown(`❌ Unknown /ecs subcommand: ${subcommand}. Usage: \`/ecs fetch\`\n`);
            return {};
        }

        if (token.isCancellationRequested) {
            return {};
        }

        stream.markdown('## ECS\n\n');

        const cfg = vscode.workspace.getConfiguration('micy');
        const effectiveDomain = String(cfg.get('ecs.domain', '') || '').trim();
        const agentsValue = cfg.get<unknown>('ecs.agents', []);
        const effectiveAgents = Array.isArray(agentsValue)
            ? agentsValue.map(v => String(v).trim()).filter(Boolean)
            : [];

        stream.markdown(`**Configured domain:** ${effectiveDomain || '(not set)'}\n\n`);
        stream.markdown(`**Configured agents:** ${effectiveAgents.length ? effectiveAgents.join(', ') : '(not set)'}\n\n`);

        if (!effectiveAgents.length) {
            const inspected = cfg.inspect<unknown>('ecs.agents');
            const scopeHint: string[] = [];
            if (inspected?.globalValue !== undefined) scopeHint.push('User');
            if (inspected?.workspaceValue !== undefined) scopeHint.push('Workspace');
            if (inspected?.workspaceFolderValue !== undefined) scopeHint.push('WorkspaceFolder');

            stream.markdown('ECS agents are not set in the effective configuration. This is often caused by a Workspace setting overriding User settings.\n\n');
            if (scopeHint.length) {
                stream.markdown(`**Scopes with a value present:** ${scopeHint.join(', ')}\n\n`);
            }

            stream.button({
                title: 'Run ECS Setup',
                command: 'micy.setupEcs'
            });
            stream.button({
                title: 'Open Micy Settings',
                command: 'micy.configure'
            });
            return {};
        }

        stream.progress('Fetching ECS configuration...');

        try {
            const ecs = this.getEcsService();
            const result = await ecs.fetchConfiguration();

            stream.markdown(`**Request status:** ${String(result.requestStatus)}\n\n`);

            const errorMessage = result.errorMessage || '';
            const isTransformFailed = Number(result.requestStatus) === 5;
            const looksLikeAadHtmlRedirect =
                /login\.microsoftonline\.com\/.+\/oauth2\/v2\.0\/authorize/i.test(errorMessage) ||
                /content-type\s*:?\s*text\/html/i.test(errorMessage) ||
                /Unexpected token\s*['"]?<['"]?/i.test(errorMessage) ||
                /<!doctype\s+html|<html/i.test(errorMessage);

            const extractAadScopesFromAuthorizeUrl = (text: string): string[] | undefined => {
                // Try to find a full authorize URL and parse its `scope` parameter.
                const match = text.match(/https?:\/\/login\.microsoftonline\.com\/[^\s"']+/i);
                if (!match?.[0]) return undefined;
                try {
                    const u = new URL(match[0]);
                    const rawScope = u.searchParams.get('scope');
                    if (!rawScope) return undefined;
                    return rawScope
                        .split(/[\s+]/g)
                        .map(s => s.trim())
                        .filter(Boolean);
                } catch {
                    return undefined;
                }
            };

            if (isTransformFailed && looksLikeAadHtmlRedirect) {
                stream.markdown('**Error:** ECS returned an HTML login page (AAD redirect) instead of JSON. This usually means the ECS domain requires authentication and no valid `Authorization` header was sent, or the domain is not the right one for your scenario.\n\n');
                stream.markdown('**Fix:** run **ECS Setup** and set `micy.ecs.authMode` to `sso`, `secret`, or `env` (and provide the needed token/header), and verify the domain is one of the known ECS domains (for example `https://ecs.office.com`).\n\n');

                const scopes = extractAadScopesFromAuthorizeUrl(errorMessage);
                if (scopes?.length) {
                    stream.markdown(`**Detected AAD scope(s):** ${scopes.join(', ')}\n\n`);
                    stream.markdown('You can paste these into `micy.ecs.ssoScopes` (comma-separated) during ECS Setup.\n\n');
                } else {
                    stream.markdown('No `scope=` parameter was detected in the redirect details. You’ll need the ECS AAD scope(s) from your service/environment documentation (often `api://<app-id>/.default`).\n\n');
                }

                stream.button({
                    title: 'Run ECS Setup',
                    command: 'micy.setupEcs'
                });
                stream.button({
                    title: 'Open Micy Settings',
                    command: 'micy.configure'
                });
                return {
                    metadata: {
                        command: 'ecs',
                        subcommand: 'fetch',
                        status: 'auth_redirect_detected'
                    }
                };
            }

            if (result.errorMessage) {
                stream.markdown(`**Error:** ${result.errorMessage}\n\n`);
            }

            const etag = result.headers?.ETag;
            if (etag) {
                stream.markdown(`**ETag:** ${etag}\n\n`);
            }

            if (result.ecsConfiguration) {
                const configKeys = Object.keys(result.ecsConfiguration as Record<string, unknown>);
                stream.markdown(`**Config keys:** ${configKeys.length}\n\n`);
                if (configKeys.length) {
                    stream.markdown(`**Key names:** ${configKeys.sort().join(', ')}\n\n`);
                }

                stream.button({
                    title: 'Open ECS Config (HTML)',
                    command: 'micy.ecs.showConfigHtml'
                });

                try {
                    const pretty = JSON.stringify(result.ecsConfiguration, null, 2);
                    const maxChars = 4000;
                    const preview = pretty.length > maxChars
                        ? `${pretty.slice(0, maxChars)}\n\n... (truncated; ${pretty.length - maxChars} more chars)`
                        : pretty;
                    stream.markdown('**Config preview:**\n\n');
                    stream.markdown(`\n\n\u0060\u0060\u0060json\n${preview}\n\u0060\u0060\u0060\n\n`);
                } catch {
                    // If the payload contains non-serializable values, skip preview.
                }
            } else {
                stream.markdown('No configuration payload returned.\n\n');
            }

            return {
                metadata: {
                    command: 'ecs',
                    subcommand: 'fetch'
                }
            };
        } catch (error) {
            const errorMsg = error instanceof Error ? error.message : String(error);
            stream.markdown(`\n❌ **ECS fetch failed**: ${errorMsg}\n\n`);
            stream.button({
                title: 'Run ECS Setup',
                command: 'micy.setupEcs'
            });
            stream.button({
                title: 'Open Micy Settings',
                command: 'micy.configure'
            });
            return { errorDetails: { message: errorMsg } };
        }
    }

    dispose(): void {
        this.participant.dispose();
    }
}
