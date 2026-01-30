/**
 * Semantic Kernel Orchestrator
 * 
 * Coordinates multi-agent workflows using SK plugins.
 * Handles task decomposition, agent selection, and result aggregation.
 */

import * as vscode from 'vscode';
import { MicySemanticKernel, getSemanticKernel } from './skKernel';
import { registerAllPlugins } from './skPlugins';

/**
 * Subtask structure returned from task decomposition
 */
interface Subtask {
    title: string;
    description: string;
    capability: 'analyze' | 'code' | 'review' | 'plan';
    priority: 'high' | 'medium' | 'low';
}

/**
 * Result of a subtask execution
 */
interface SubtaskResult {
    subtask: Subtask;
    success: boolean;
    output: string;
    error?: string;
}

/**
 * SK-based Orchestrator for multi-agent workflows
 */
export class SKOrchestrator {
    private sk: MicySemanticKernel;
    private initialized: boolean = false;

    constructor() {
        this.sk = getSemanticKernel();
    }

    /**
     * Initialize the orchestrator with plugins
     */
    initialize(): void {
        if (this.initialized) return;
        
        registerAllPlugins(this.sk);
        this.initialized = true;
    }

    /**
     * Configure with VS Code language model
     */
    configure(model: vscode.LanguageModelChat, token: vscode.CancellationToken): void {
        this.sk.configure(model, token);
    }

    /**
     * Execute a bug fix workflow
     */
    async executeBugFix(
        bugDetails: {
            id: string;
            title: string;
            description: string;
            reproSteps?: string;
            stackTrace?: string;
        },
        stream: vscode.ChatResponseStream
    ): Promise<{ success: boolean; summary: string }> {
        this.initialize();
        this.sk.clearMemory(); // Fresh session

        stream.markdown(`# 🐛 Multi-Agent Bug Fix\n\n`);
        stream.markdown(`**Bug ID:** ${bugDetails.id}\n`);
        stream.markdown(`**Title:** ${bugDetails.title}\n\n`);
        stream.markdown(`---\n\n`);

        try {
            // Step 1: Analyze the bug
            stream.progress('🔍 Step 1/4: Analyzing bug...');
            stream.markdown(`## Step 1: Bug Analysis\n\n`);
            
            const analysis = await this.sk.invokeFunction<string>(
                'analyzeBug',
                'AnalyzerPlugin',
                {
                    bugTitle: bugDetails.title,
                    bugDescription: bugDetails.description,
                    stackTrace: bugDetails.stackTrace
                }
            );

            stream.markdown(`${analysis}\n\n`);
            this.sk.logHandoff('analyzer', 'planner', 'Bug analysis complete, creating fix plan');

            // Step 2: Create a fix plan
            stream.progress('📝 Step 2/4: Creating fix plan...');
            stream.markdown(`## Step 2: Fix Plan\n\n`);

            const plan = await this.sk.invokeFunction<string>(
                'createPlan',
                'PlannerPlugin',
                {
                    task: `Fix bug: ${bugDetails.title}\n\nAnalysis:\n${analysis}`,
                    constraints: 'Must not break existing functionality'
                }
            );

            stream.markdown(`${plan}\n\n`);
            this.sk.logHandoff('planner', 'coder', 'Fix plan created, implementing fix');

            // Step 3: Implement the fix
            stream.progress('💻 Step 3/4: Implementing fix...');
            stream.markdown(`## Step 3: Implementation\n\n`);

            const implementation = await this.sk.invokeFunction<string>(
                'implementFix',
                'CoderPlugin',
                {
                    bugAnalysis: analysis || '',
                    targetFile: 'Determined from analysis'
                }
            );

            stream.markdown(`${implementation}\n\n`);
            this.sk.logHandoff('coder', 'reviewer', 'Fix implemented, reviewing code');

            // Step 4: Review the fix
            stream.progress('👀 Step 4/4: Reviewing fix...');
            stream.markdown(`## Step 4: Code Review\n\n`);

            // Extract code from implementation for review
            const codeMatch = implementation?.match(/```[\s\S]*?```/);
            const codeToReview = codeMatch ? codeMatch[0] : implementation || '';

            const review = await this.sk.invokeFunction<string>(
                'reviewCode',
                'ReviewerPlugin',
                {
                    code: codeToReview,
                    filePath: 'Fix implementation',
                    context: `This is a fix for bug: ${bugDetails.title}`
                }
            );

            stream.markdown(`${review}\n\n`);

            // Summary
            stream.markdown(`---\n\n`);
            stream.markdown(`## 📊 Summary\n\n`);
            stream.markdown(`✅ Bug analysis complete\n`);
            stream.markdown(`✅ Fix plan created\n`);
            stream.markdown(`✅ Implementation generated\n`);
            stream.markdown(`✅ Code review complete\n\n`);

            // Show memory bank
            this.showMemoryBank(stream);

            return {
                success: true,
                summary: `Successfully analyzed and created fix for bug ${bugDetails.id}`
            };

        } catch (error) {
            const errorMsg = error instanceof Error ? error.message : String(error);
            this.sk.logError('orchestrator', `Bug fix workflow failed: ${errorMsg}`);
            
            stream.markdown(`\n❌ **Error:** ${errorMsg}\n`);
            
            return {
                success: false,
                summary: `Failed to fix bug: ${errorMsg}`
            };
        }
    }

    /**
     * Execute a general task workflow
     */
    async executeTask(
        taskDescription: string,
        stream: vscode.ChatResponseStream
    ): Promise<{ success: boolean; summary: string }> {
        this.initialize();
        this.sk.clearMemory(); // Fresh session

        stream.markdown(`# 📋 Multi-Agent Task Execution\n\n`);
        stream.markdown(`**Task:** ${taskDescription}\n\n`);
        stream.markdown(`---\n\n`);

        try {
            // Step 1: Decompose the task
            stream.progress('📋 Decomposing task into subtasks...');
            stream.markdown(`## Task Decomposition\n\n`);

            const decompositionResult = await this.sk.invokeFunction<string>(
                'decomposeTask',
                'PlannerPlugin',
                { task: taskDescription, maxSubtasks: 5 }
            );

            // Parse subtasks
            let subtasks: Subtask[] = [];
            try {
                const jsonMatch = decompositionResult?.match(/\[[\s\S]*\]/);
                if (jsonMatch) {
                    subtasks = JSON.parse(jsonMatch[0]);
                }
            } catch (e) {
                // If parsing fails, create a default subtask
                subtasks = [{
                    title: 'Execute Task',
                    description: taskDescription,
                    capability: 'analyze',
                    priority: 'high'
                }];
            }

            // Display subtasks
            stream.markdown(`### Execution Plan\n\n`);
            stream.markdown(`| # | Task | Capability | Priority |\n`);
            stream.markdown(`|---|------|------------|----------|\n`);
            subtasks.forEach((st, i) => {
                stream.markdown(`| ${i + 1} | ${st.title} | ${st.capability} | ${st.priority} |\n`);
            });
            stream.markdown(`\n`);

            // Step 2: Execute each subtask
            const results: SubtaskResult[] = [];
            
            for (let i = 0; i < subtasks.length; i++) {
                const subtask = subtasks[i];
                stream.progress(`📍 Step ${i + 1}/${subtasks.length}: ${subtask.title}...`);
                stream.markdown(`### Step ${i + 1}: ${subtask.title}\n\n`);
                stream.markdown(`*Capability: ${subtask.capability}*\n\n`);

                try {
                    const output = await this.executeSubtask(subtask);
                    stream.markdown(`${output}\n\n`);
                    
                    results.push({
                        subtask,
                        success: true,
                        output: output || ''
                    });

                    // Log handoff to next agent
                    if (i < subtasks.length - 1) {
                        const nextSubtask = subtasks[i + 1];
                        this.sk.logHandoff(subtask.capability, nextSubtask.capability, subtask.title);
                    }

                } catch (error) {
                    const errorMsg = error instanceof Error ? error.message : String(error);
                    stream.markdown(`❌ **Error:** ${errorMsg}\n\n`);
                    
                    results.push({
                        subtask,
                        success: false,
                        output: '',
                        error: errorMsg
                    });
                }
            }

            // Summary
            const successful = results.filter(r => r.success).length;
            const failed = results.filter(r => !r.success).length;

            stream.markdown(`---\n\n`);
            stream.markdown(`## 📊 Execution Summary\n\n`);
            stream.markdown(`- **Total Steps:** ${subtasks.length}\n`);
            stream.markdown(`- **Successful:** ✅ ${successful}\n`);
            stream.markdown(`- **Failed:** ❌ ${failed}\n\n`);

            // Show memory bank
            this.showMemoryBank(stream);

            return {
                success: failed === 0,
                summary: `Completed ${successful}/${subtasks.length} steps`
            };

        } catch (error) {
            const errorMsg = error instanceof Error ? error.message : String(error);
            this.sk.logError('orchestrator', `Task workflow failed: ${errorMsg}`);
            
            stream.markdown(`\n❌ **Error:** ${errorMsg}\n`);
            
            return {
                success: false,
                summary: `Failed to execute task: ${errorMsg}`
            };
        }
    }

    /**
     * Execute a single subtask based on its capability
     */
    private async executeSubtask(subtask: Subtask): Promise<string | undefined> {
        switch (subtask.capability) {
            case 'analyze':
                return await this.sk.invokeFunction<string>(
                    'analyzeCode',
                    'AnalyzerPlugin',
                    {
                        code: subtask.description,
                        filePath: 'Task context',
                        analysisType: 'general'
                    }
                );

            case 'code':
                return await this.sk.invokeFunction<string>(
                    'writeCode',
                    'CoderPlugin',
                    {
                        task: subtask.description,
                        language: 'TypeScript'
                    }
                );

            case 'review':
                return await this.sk.invokeFunction<string>(
                    'reviewCode',
                    'ReviewerPlugin',
                    {
                        code: subtask.description,
                        filePath: 'Task output'
                    }
                );

            case 'plan':
                return await this.sk.invokeFunction<string>(
                    'createPlan',
                    'PlannerPlugin',
                    { task: subtask.description }
                );

            default:
                throw new Error(`Unknown capability: ${subtask.capability}`);
        }
    }

    /**
     * Display the memory bank in the chat
    /**
     * Show the memory bank to the user
     */
    private showMemoryBank(stream: vscode.ChatResponseStream): void {
        const decisions = this.sk.getDecisions();
        const errors = this.sk.getErrors();

        stream.markdown(`## 🧠 Agent Memory Bank\n\n`);

        if (decisions.length > 0) {
            stream.markdown(`### Decisions Made\n`);
            decisions.forEach((d, i) => {
                stream.markdown(`${i + 1}. ${d}\n`);
            });
            stream.markdown(`\n`);
        }

        if (errors.length > 0) {
            stream.markdown(`### Errors Encountered\n`);
            errors.forEach((e, i) => {
                stream.markdown(`${i + 1}. ${e}\n`);
            });
            stream.markdown(`\n`);
        }

        stream.markdown(`*Memory ensures agents don't override decisions or repeat errors.*\n`);
    }

    /**
     * Get branch type guidance based on source and target branches
     */
    private getBranchTypeGuidance(source?: string, target?: string): string {
        if (!source || !target) return '';

        const t = target.toLowerCase();
        const s = source.toLowerCase();

        if (t.includes('release') || t.includes('main') || t === 'master') {
            return '⚠️ **HIGH-STAKES**: Production/release branch - extra scrutiny required for breaking changes, performance, and security.';
        }
        if (s.includes('hotfix')) {
            return '🔥 **HOTFIX**: Focus on minimal, safe changes. Check for unintended side effects.';
        }
        if (s.includes('feature')) {
            return '✨ **FEATURE**: Review for completeness, tests, and documentation.';
        }
        if (s.includes('bugfix') || s.includes('fix')) {
            return '🐛 **BUG FIX**: Verify root cause is addressed and regression test is included.';
        }
        return '';
    }

    /**
     * Get review focus areas based on PR context
     */
    private getReviewFocusAreas(title: string, description?: string, sourceBranch?: string): string {
        const areas: string[] = [];
        const t = title.toLowerCase();
        const d = (description || '').toLowerCase();
        const b = (sourceBranch || '').toLowerCase();

        if (t.includes('perf') || t.includes('optim')) {
            areas.push('- **Performance**: Verify optimizations work and don\'t break functionality');
        }
        if (t.includes('refactor')) {
            areas.push('- **Behavior Preservation**: Ensure no functional changes during refactor');
        }
        if (t.includes('fix') || t.includes('bug') || b.includes('fix')) {
            areas.push('- **Root Cause**: Does fix address actual root cause?');
            areas.push('- **Regression Test**: Is there a test preventing recurrence?');
        }
        if (t.includes('feature') || t.includes('add') || b.includes('feature')) {
            areas.push('- **Feature Completeness**: All aspects implemented?');
            areas.push('- **Error Handling**: Edge cases and invalid inputs handled?');
            areas.push('- **Testing**: Comprehensive tests included?');
        }
        if (d.includes('breaking') || d.includes('migration')) {
            areas.push('- **Breaking Changes**: Documented and migration path provided?');
        }
        if (b.includes('hotfix')) {
            areas.push('- **Minimal Impact**: Changes are focused and don\'t introduce new risks?');
        }
        if (b.includes('release') || b.includes('main')) {
            areas.push('- **Production Readiness**: Extra scrutiny for stability and security');
        }

        return areas.length > 0 ? areas.join('\n') : '- Standard code quality and correctness review';
    }

    /**
     * Build PR context section for agent prompts
     */
    private buildPRContextSection(prDetails: {
        title: string;
        description?: string;
        sourceBranch?: string;
        targetBranch?: string;
        author?: string;
        prSummary?: string;
        allFilesInPr?: Array<{ path: string; changeType: string }>;
    }): string {
        const branchGuidance = this.getBranchTypeGuidance(prDetails.sourceBranch, prDetails.targetBranch);
        const focusAreas = this.getReviewFocusAreas(prDetails.title, prDetails.description, prDetails.sourceBranch);
        const allFiles = prDetails.allFilesInPr || [];

        const fileStats = {
            added: allFiles.filter(f => f.changeType === 'add').length,
            modified: allFiles.filter(f => f.changeType === 'edit').length,
            deleted: allFiles.filter(f => f.changeType === 'delete').length,
        };

        return `
## 📋 PR CONTEXT & INTENT

**Description:**
${prDetails.description || 'No description provided'}

**Branch:** ${prDetails.sourceBranch || '?'} → ${prDetails.targetBranch || '?'}
${branchGuidance ? `\n${branchGuidance}\n` : ''}

**Author:** ${prDetails.author || 'Unknown'}

${prDetails.prSummary ? `**PR Summary (AI Analysis):**\n${prDetails.prSummary}\n` : ''}

**Files Changed:** ${allFiles.length} total (${fileStats.added} added, ${fileStats.modified} modified, ${fileStats.deleted} deleted)

**Key Focus Areas Based on PR Context:**
${focusAreas}

USE THIS CONTEXT TO:
1. Understand WHY the change was made
2. Check if changes ALIGN with stated intent
3. Identify MISSING pieces (tests, docs, error handling)
4. Consider CROSS-FILE impacts
`;
    }

    /**
     * Build cross-file awareness context for agent prompts
     */
    private buildCrossFileContext(
        currentBatchFiles: Array<{ path: string; changeType: string }>,
        allFilesInPr?: Array<{ path: string; changeType: string }>
    ): string {
        if (!allFilesInPr || allFilesInPr.length <= currentBatchFiles.length) {
            return '';
        }

        const otherFiles = allFilesInPr.filter(
            f => !currentBatchFiles.find(b => b.path === f.path)
        );

        if (otherFiles.length === 0) {
            return '';
        }

        return `
## 🔗 CROSS-FILE AWARENESS

**Reviewing:** ${currentBatchFiles.length}/${allFilesInPr.length} files in this batch

**Files in THIS batch:**
${currentBatchFiles.map(f => `- ${f.path} (${f.changeType})`).join('\n')}

**Other changed files in PR:**
${otherFiles.slice(0, 15).map(f => `- ${f.path} (${f.changeType})`).join('\n')}
${otherFiles.length > 15 ? `... and ${otherFiles.length - 15} more files` : ''}

⚠️ IMPORTANT:
- If you see INCOMPLETE implementation, check if OTHER files complete it
- If IMPORTS are added/removed, consider if related changes are in another batch
- Flag MISSING INTEGRATION only if the change seems incomplete AND other files don't address it
`;
    }

    /**
     * Execute a PR code review workflow using multiple specialized agents
     */
    async executeCodeReview(
        prDetails: {
            prId: string;
            title: string;
            description?: string;
            files: Array<{ path: string; content: string; changeType: string }>;
            existingComments?: Array<{ author: string; content: string; filePath?: string; line?: number }>;
            /** Repository-specific review guidelines */
            guidelines?: string;
            /** Source branch name (e.g., feature/my-feature) */
            sourceBranch?: string;
            /** Target branch name (e.g., main, release/v1.0) */
            targetBranch?: string;
            /** PR author display name */
            author?: string;
            /** AI-generated PR summary from earlier analysis step */
            prSummary?: string;
            /** Complete list of all files in the PR (for cross-file awareness) */
            allFilesInPr?: Array<{ path: string; changeType: string }>;
            /** Local repository context for grounded reviews (when PR is from current workspace) */
            repositoryContext?: string;
        },
        stream?: vscode.ChatResponseStream,
        options?: { outputMode?: 'full' | 'none' }
    ): Promise<{ 
        success: boolean; 
        summary: string;
        reviews: Array<{
            filePath: string;
            line: number;
            severity: 'critical' | 'warning' | 'suggestion';
            comment: string;
            suggestedCode?: string;
            sfiPillar?: string;
            sfiPrinciple?: string;
        }>;
    }> {
        this.initialize();
        this.sk.clearMemory(); // Fresh session for review

        const out = (options?.outputMode === 'none') ? undefined : stream;
        const markdown = (text: string) => out?.markdown(text);
        const progress = (text: string) => out?.progress(text);

        markdown(`## 🤖 SK Multi-Agent Code Review\n\n`);
        markdown(`*Orchestrating specialized agents for comprehensive PR analysis*\n\n`);
        
        // Show guidelines being used
        if (prDetails.guidelines) {
            markdown(`> 📚 **Using repository review guidelines**\n\n`);
        }

        // Show repository context being used
        if (prDetails.repositoryContext) {
            markdown(`> 📂 **Using local repository context** for grounded review\n\n`);
        }

        const allReviews: Array<{
            filePath: string;
            line: number;
            severity: 'critical' | 'warning' | 'suggestion';
            comment: string;
            suggestedCode?: string;
            sfiPillar?: string;
            sfiPrinciple?: string;
        }> = [];

        // Collect all raw outputs for aggregated parsing
        let allRawOutputs = '';

        try {
            // Build existing comments context
            let existingCommentsContext = '';
            if (prDetails.existingComments && prDetails.existingComments.length > 0) {
                existingCommentsContext = prDetails.existingComments.map(c =>
                    `- ${c.author}${c.filePath ? ` on ${c.filePath}` : ''}${c.line ? ` (line ${c.line})` : ''}: "${c.content.substring(0, 100)}..."`
                ).join('\n');
            }

            // Prepare files for agents (limit to reasonable size)
            const filesToReview = prDetails.files.slice(0, 8);

            // Build enhanced PR context for agents
            const prContextSection = this.buildPRContextSection({
                title: prDetails.title,
                description: prDetails.description,
                sourceBranch: prDetails.sourceBranch,
                targetBranch: prDetails.targetBranch,
                author: prDetails.author,
                prSummary: prDetails.prSummary,
                allFilesInPr: prDetails.allFilesInPr
            });

            // Build cross-file awareness context
            const crossFileContext = this.buildCrossFileContext(
                filesToReview.map(f => ({ path: f.path, changeType: f.changeType })),
                prDetails.allFilesInPr
            );

            // Serialize all files list for agents
            const allFilesJson = prDetails.allFilesInPr
                ? JSON.stringify(prDetails.allFilesInPr.map(f => ({ path: f.path, changeType: f.changeType })))
                : '';

            // Step 1: Bugs & Code Quality Agent
            progress('🐛 Step 1/4: Analyzing bugs and code quality...');
            markdown(`---\n\n`);
            markdown(`## 🐛 Step 1/4: Bugs & Code Quality Review\n\n`);
            markdown(`> **Agent:** Bugs & Quality Reviewer\n\n`);

            const bugsResult = await this.sk.invokeFunction<string>(
                'reviewBugsAndQuality',
                'ReviewerPlugin',
                {
                    files: filesToReview.map(f => ({
                        path: f.path,
                        content: f.content,
                        changeType: f.changeType
                    })),
                    prTitle: prDetails.title,
                    existingComments: existingCommentsContext,
                    guidelines: prDetails.guidelines || '',
                    // Enhanced context
                    prDescription: prDetails.description || '',
                    sourceBranch: prDetails.sourceBranch || '',
                    targetBranch: prDetails.targetBranch || '',
                    prSummary: prDetails.prSummary || '',
                    allFilesInPr: allFilesJson,
                    author: prDetails.author || '',
                    prContextSection,
                    crossFileContext,
                    // Local repository context for grounded reviews
                    repositoryContext: prDetails.repositoryContext || ''
                }
            );
            
            // Display cleaned output (without REVIEW_DATA), keep raw for parsing
            const bugsDisplay = this.stripReviewDataForDisplay(bugsResult || '');
            markdown(`${bugsDisplay || 'No issues found'}\n\n`);
            allRawOutputs += (bugsResult || '') + '\n\n';
            this.sk.logHandoff('bugs-quality-reviewer', 'security-reviewer', 'Bugs/quality review complete');

            // Step 2: Security Agent with SFI mapping
            progress('🔒 Step 2/4: Security review with SFI mapping...');
            markdown(`---\n\n`);
            markdown(`## 🔒 Step 2/4: Security Review (SFI Mapped)\n\n`);
            markdown(`> **Agent:** Security Reviewer\n\n`);

            const securityResult = await this.sk.invokeFunction<string>(
                'reviewSecurity',
                'ReviewerPlugin',
                {
                    files: filesToReview.map(f => ({
                        path: f.path,
                        content: f.content,
                        changeType: f.changeType
                    })),
                    prTitle: prDetails.title,
                    existingComments: existingCommentsContext,
                    guidelines: prDetails.guidelines || '',
                    // Enhanced context
                    prDescription: prDetails.description || '',
                    sourceBranch: prDetails.sourceBranch || '',
                    targetBranch: prDetails.targetBranch || '',
                    prSummary: prDetails.prSummary || '',
                    allFilesInPr: allFilesJson,
                    author: prDetails.author || '',
                    prContextSection,
                    crossFileContext,
                    // Local repository context for grounded reviews
                    repositoryContext: prDetails.repositoryContext || ''
                }
            );
            
            // Display cleaned output (without REVIEW_DATA), keep raw for parsing
            const securityDisplay = this.stripReviewDataForDisplay(securityResult || '');
            markdown(`${securityDisplay || 'No security issues found'}\n\n`);
            allRawOutputs += (securityResult || '') + '\n\n';
            this.sk.logHandoff('security-reviewer', 'duplicate-detector', 'Security review complete');

            // Step 3: Duplicate Detection Agent
            progress('🔄 Step 3/4: Detecting code duplicates...');
            markdown(`---\n\n`);
            markdown(`## 🔄 Step 3/4: Duplicate Code Detection\n\n`);
            markdown(`> **Agent:** DRY Analyzer\n\n`);

            const duplicateResult = await this.sk.invokeFunction<string>(
                'detectDuplicates',
                'ReviewerPlugin',
                {
                    files: filesToReview.map(f => ({
                        path: f.path,
                        content: f.content,
                        changeType: f.changeType
                    })),
                    prTitle: prDetails.title,
                    guidelines: prDetails.guidelines || '',
                    // Enhanced context
                    prDescription: prDetails.description || '',
                    sourceBranch: prDetails.sourceBranch || '',
                    targetBranch: prDetails.targetBranch || '',
                    allFilesInPr: allFilesJson,
                    prContextSection,
                    crossFileContext,
                    // Local repository context for grounded reviews
                    repositoryContext: prDetails.repositoryContext || ''
                }
            );
            
            // Display cleaned output (without REVIEW_DATA), keep raw for parsing
            const duplicateDisplay = this.stripReviewDataForDisplay(duplicateResult || '');
            markdown(`${duplicateDisplay || 'No duplicates found'}\n\n`);
            allRawOutputs += (duplicateResult || '') + '\n\n';
            this.sk.logHandoff('duplicate-detector', 'test-suggester', 'Duplicate detection complete');

            // Step 4: Unit Test Suggestion Agent
            progress('🧪 Step 4/4: Generating unit test suggestions...');
            markdown(`---\n\n`);
            markdown(`## 🧪 Step 4/4: Unit Test Suggestions\n\n`);
            markdown(`> **Agent:** Test Generator\n\n`);

            const isTestFile = (filePath: string): boolean => {
                const p = (filePath || '').toLowerCase();

                // Folder-based conventions
                if (p.includes('/test/') || p.includes('\\test\\') || p.includes('/tests/') || p.includes('\\tests\\') || p.includes('__tests__')) return true;

                // Common filename conventions
                if (p.includes('.test.') || p.includes('.spec.') || p.endsWith('test.cs') || p.endsWith('tests.cs')) return true;

                // C# test project naming conventions
                if (p.includes('.tests/') || p.includes('.tests\\') || p.includes('.tests.')) return true;
                if (p.endsWith('.tests.csproj')) return true;

                return false;
            };

            // Prefer production files (changed code) for missing-test generation.
            // If a batch only contains test files, fall back to suggesting improvements.
            const candidateProdFiles = filesToReview.filter(f => !isTestFile(f.path)).slice(0, 3);
            const candidateTestFiles = filesToReview.filter(f => isTestFile(f.path)).slice(0, 3);
            const filesForTestAgent = candidateProdFiles.length ? candidateProdFiles : candidateTestFiles;

            if (filesForTestAgent.length > 0) {
                const testResult = await this.sk.invokeFunction<string>(
                    'suggestUnitTests',
                    'ReviewerPlugin',
                    {
                        files: filesForTestAgent.map(f => ({
                            path: f.path,
                            content: f.content,
                            changeType: f.changeType
                        })),
                        prTitle: prDetails.title,
                        guidelines: prDetails.guidelines || '',
                        // Enhanced context
                        prDescription: prDetails.description || '',
                        sourceBranch: prDetails.sourceBranch || '',
                        targetBranch: prDetails.targetBranch || '',
                        allFilesInPr: allFilesJson,
                        prContextSection,
                        crossFileContext,
                        // Local repository context for grounded reviews
                        repositoryContext: prDetails.repositoryContext || ''
                    }
                );
                
                // Display cleaned output (without REVIEW_DATA), keep raw for parsing
                const testDisplay = this.stripReviewDataForDisplay(testResult || '');
                markdown(`${testDisplay || 'No test suggestions'}\n\n`);
                allRawOutputs += (testResult || '') + '\n\n';
            } else {
                markdown(`*All files are test files - no additional tests needed*\n\n`);
            }

            // Parse all REVIEW_DATA from aggregated outputs using the comprehensive parser
            const parsedComments = this.parseReviewDataBlocks(allRawOutputs);
            allReviews.push(...parsedComments);

            // Summary
            markdown(`---\n\n`);
            markdown(`## 📊 Review Summary\n\n`);
            
            const criticalCount = allReviews.filter(r => r.severity === 'critical').length;
            const warningCount = allReviews.filter(r => r.severity === 'warning').length;
            const suggestionCount = allReviews.filter(r => r.severity === 'suggestion').length;
            
            markdown(`| Severity | Count |\n`);
            markdown(`|----------|-------|\n`);
            markdown(`| 🔴 Critical | ${criticalCount} |\n`);
            markdown(`| 🟡 Warning | ${warningCount} |\n`);
            markdown(`| 🔵 Suggestion | ${suggestionCount} |\n`);
            markdown(`| **Total** | **${allReviews.length}** |\n\n`);

            // Show agent coordination
            if (out) {
                this.showMemoryBank(out);
            }

            return {
                success: true,
                summary: `Review complete: ${criticalCount} critical, ${warningCount} warnings, ${suggestionCount} suggestions`,
                reviews: allReviews
            };

        } catch (error) {
            const errorMsg = error instanceof Error ? error.message : String(error);
            this.sk.logError('orchestrator', `Code review workflow failed: ${errorMsg}`);
            
            markdown(`\n❌ **Error:** ${errorMsg}\n`);
            
            return {
                success: false,
                summary: `Review failed: ${errorMsg}`,
                reviews: allReviews
            };
        }
    }

    /**
     * Format the output for display - convert raw [ISSUE] blocks to readable markdown
     * and remove technical artifacts
     */
    private stripReviewDataForDisplay(output: string): string {
        let cleaned = output;
        
        // Remove HTML comment markers (but keep content)
        cleaned = cleaned.replace(/<!--\s*REVIEW_DATA\s*/gi, '');
        cleaned = cleaned.replace(/\s*REVIEW_DATA\s*-->/gi, '');
        
        // Remove various headers the LLM might add
        cleaned = cleaned.replace(/#+\s*Structured\s*Data\s*Section\s*/gi, '');
        cleaned = cleaned.replace(/\*\*Structured\s*Data\s*Section\*\*\s*/gi, '');
        cleaned = cleaned.replace(/Structured\s*Data\s*Section:?\s*/gi, '');
        cleaned = cleaned.replace(/#+\s*Machine[- ]?Readable\s*(Review\s*)?Data\s*/gi, '');
        cleaned = cleaned.replace(/\*\*Machine[- ]?Readable\s*(Review\s*)?Data\*\*\s*/gi, '');
        cleaned = cleaned.replace(/Machine[- ]?Readable\s*(Review\s*)?Data:?\s*/gi, '');
        cleaned = cleaned.replace(/^#+\s*REVIEW[_\s]?DATA\s*$/gim, '');
        cleaned = cleaned.replace(/^\*\*REVIEW[_\s]?DATA\*\*\s*$/gim, '');
        
        // Convert [ISSUE] blocks to readable markdown format
        cleaned = this.formatIssueBlocksForDisplay(cleaned);
        
        // Clean up artifacts
        cleaned = cleaned.replace(/```\s*```/g, '');
        cleaned = cleaned.replace(/```\n\s*```/g, '');
        cleaned = cleaned.replace(/\n{3,}/g, '\n\n');
        
        return cleaned.trim();
    }

    /**
     * Convert raw [ISSUE]...[/ISSUE] blocks into nicely formatted markdown
     */
    private formatIssueBlocksForDisplay(output: string): string {
        let result = output;
        
        // Find and replace each [ISSUE]...[/ISSUE] block with formatted markdown
        const issueBlockRegex = /\[ISSUE\]\s*([\s\S]*?)\s*\[\/ISSUE\]/gi;
        
        result = result.replace(issueBlockRegex, (match, content) => {
            // Parse the fields from the block
            const fileMatch = content.match(/FILE:\s*(.+)/i);
            const lineMatch = content.match(/LINE:\s*(\d+)/i);
            const severityMatch = content.match(/SEVERITY:\s*(critical|warning|suggestion)/i);
            const sfiPillarMatch = content.match(/SFI_PILLAR:\s*(.+)/i);
            const sfiPrincipleMatch = content.match(/SFI_PRINCIPLE:\s*(.+)/i);
            const commentMatch = content.match(/COMMENT:\s*([\s\S]*?)(?=SUGGESTED_CODE:|$)/i);
            const codeMatch = content.match(/SUGGESTED_CODE:\s*([\s\S]*?)$/i);
            
            const file = fileMatch ? fileMatch[1].trim() : 'Unknown file';
            const line = lineMatch ? lineMatch[1].trim() : '?';
            const severity = severityMatch ? severityMatch[1].toLowerCase() : 'suggestion';
            const sfiPillar = sfiPillarMatch ? sfiPillarMatch[1].trim() : 'NONE';
            const sfiPrinciple = sfiPrincipleMatch ? sfiPrincipleMatch[1].trim() : 'NONE';
            const comment = commentMatch ? commentMatch[1].trim() : '';
            let suggestedCode = codeMatch ? codeMatch[1].trim() : 'NONE';
            
            // Detect language from file extension for syntax highlighting
            const getLanguage = (filePath: string): string => {
                const ext = filePath.split('.').pop()?.toLowerCase() || '';
                const langMap: Record<string, string> = {
                    'ts': 'typescript', 'tsx': 'typescript',
                    'js': 'javascript', 'jsx': 'javascript',
                    'cs': 'csharp', 'py': 'python',
                    'java': 'java', 'go': 'go',
                    'rb': 'ruby', 'php': 'php',
                    'swift': 'swift', 'kt': 'kotlin',
                    'rs': 'rust', 'cpp': 'cpp', 'c': 'c',
                    'json': 'json', 'yaml': 'yaml', 'yml': 'yaml',
                    'xml': 'xml', 'html': 'html', 'css': 'css',
                    'sql': 'sql', 'sh': 'bash', 'ps1': 'powershell'
                };
                return langMap[ext] || '';
            };
            
            const language = getLanguage(file);
            
            // Format severity with emoji
            const severityEmoji = severity === 'critical' ? '🔴' : severity === 'warning' ? '🟡' : '🔵';
            const severityLabel = severity.charAt(0).toUpperCase() + severity.slice(1);
            
            // Get just the filename for cleaner display
            const fileName = file.split('/').pop() || file;
            
            // Build formatted output
            let formatted = `\n#### ${severityEmoji} ${severityLabel}: \`${fileName}\` (Line ${line})\n\n`;
            formatted += `📁 **File:** \`${file}\`\n\n`;
            formatted += `${comment}\n\n`;
            
            // Add SFI info if present (in a nice box)
            if ((sfiPillar && sfiPillar !== 'NONE') || (sfiPrinciple && sfiPrinciple !== 'NONE')) {
                formatted += `> 🔒 **Security (SFI)**\n`;
                if (sfiPillar && sfiPillar !== 'NONE') {
                    formatted += `> - **Pillar:** ${sfiPillar}\n`;
                }
                if (sfiPrinciple && sfiPrinciple !== 'NONE') {
                    formatted += `> - **Principle:** ${sfiPrinciple}\n`;
                }
                formatted += '\n';
            }
            
            // Add suggested code if present with proper syntax highlighting
            if (suggestedCode && suggestedCode.toUpperCase() !== 'NONE') {
                // Clean up the code - remove any leading/trailing markers
                suggestedCode = suggestedCode.replace(/^```[\w]*\n?/i, '').replace(/\n?```$/i, '');
                
                formatted += `✅ **Suggested Fix:**\n\n`;
                formatted += `\`\`\`${language}\n${suggestedCode}\n\`\`\`\n`;
            }
            
            formatted += '\n---\n';
            
            return formatted;
        });
        
        return result;
    }

    /**
     * Parse REVIEW_DATA blocks from AI output - matches the format used in original performAIReviewWithComments
     * This is the comprehensive parser that extracts structured [ISSUE]...[/ISSUE] blocks
     */
    private parseReviewDataBlocks(output: string): Array<{
        filePath: string;
        line: number;
        severity: 'critical' | 'warning' | 'suggestion';
        comment: string;
        suggestedCode?: string;
        sfiPillar?: string;
        sfiPrinciple?: string;
    }> {
        const comments: Array<{
            filePath: string;
            line: number;
            severity: 'critical' | 'warning' | 'suggestion';
            comment: string;
            suggestedCode?: string;
            sfiPillar?: string;
            sfiPrinciple?: string;
        }> = [];

        // Use the same regex pattern as the original performAIReviewWithComments
        const issueRegex = /\[ISSUE\]\s*\n?FILE:\s*(.+?)\s*\n?LINE:\s*(\d+)\s*\n?SEVERITY:\s*(critical|warning|suggestion)\s*\n?SFI_PILLAR:\s*(.+?)\s*\n?SFI_PRINCIPLE:\s*(.+?)\s*\n?COMMENT:\s*([\s\S]*?)\n?SUGGESTED_CODE:\s*([\s\S]*?)\[\/ISSUE\]/gi;
        
        let match;
        while ((match = issueRegex.exec(output)) !== null) {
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

        return comments;
    }

    /**
     * Legacy parser for unstructured output (fallback)
     */
    private parseReviewComments(
        output: string, 
        defaultFilePath: string
    ): Array<{
        filePath: string;
        line: number;
        severity: 'critical' | 'warning' | 'suggestion';
        comment: string;
        suggestedCode?: string;
        sfiPillar?: string;
        sfiPrinciple?: string;
    }> {
        const comments: Array<{
            filePath: string;
            line: number;
            severity: 'critical' | 'warning' | 'suggestion';
            comment: string;
            suggestedCode?: string;
            sfiPillar?: string;
            sfiPrinciple?: string;
        }> = [];

        // Try to parse structured REVIEW_DATA format
        const issuePattern = /\[ISSUE\]([\s\S]*?)\[\/ISSUE\]/g;
        let match;
        
        while ((match = issuePattern.exec(output)) !== null) {
            const issueBlock = match[1];
            
            const fileMatch = issueBlock.match(/FILE:\s*(.+)/);
            const lineMatch = issueBlock.match(/LINE:\s*(\d+)/);
            const severityMatch = issueBlock.match(/SEVERITY:\s*(critical|warning|suggestion)/i);
            const commentMatch = issueBlock.match(/COMMENT:\s*([\s\S]*?)(?=SUGGESTED_CODE:|SFI_|$)/);
            const codeMatch = issueBlock.match(/SUGGESTED_CODE:\s*([\s\S]*?)(?=\[\/ISSUE\]|SFI_|$)/);
            const sfiPillarMatch = issueBlock.match(/SFI_PILLAR:\s*(.+)/);
            const sfiPrincipleMatch = issueBlock.match(/SFI_PRINCIPLE:\s*(.+)/);

            if (commentMatch) {
                comments.push({
                    filePath: fileMatch ? fileMatch[1].trim() : defaultFilePath,
                    line: lineMatch ? parseInt(lineMatch[1]) : 1,
                    severity: (severityMatch ? severityMatch[1].toLowerCase() : 'suggestion') as 'critical' | 'warning' | 'suggestion',
                    comment: commentMatch[1].trim(),
                    suggestedCode: codeMatch && codeMatch[1].trim() !== 'NONE' ? codeMatch[1].trim() : undefined,
                    sfiPillar: sfiPillarMatch && sfiPillarMatch[1].trim() !== 'NONE' ? sfiPillarMatch[1].trim() : undefined,
                    sfiPrinciple: sfiPrincipleMatch && sfiPrincipleMatch[1].trim() !== 'NONE' ? sfiPrincipleMatch[1].trim() : undefined
                });
            }
        }

        // If no structured data found, try to extract from natural language
        if (comments.length === 0 && output.includes('Critical') || output.includes('Warning')) {
            // Simple heuristic extraction for unstructured output
            const lines = output.split('\n');
            let currentSeverity: 'critical' | 'warning' | 'suggestion' = 'suggestion';
            
            for (const line of lines) {
                if (line.toLowerCase().includes('critical')) currentSeverity = 'critical';
                else if (line.toLowerCase().includes('warning') || line.toLowerCase().includes('high')) currentSeverity = 'warning';
                else if (line.toLowerCase().includes('suggestion') || line.toLowerCase().includes('medium') || line.toLowerCase().includes('low')) currentSeverity = 'suggestion';
                
                // Look for file:line patterns
                const fileLineMatch = line.match(/`([^`]+\.(ts|js|py|cs|java)[^`]*)`.*(?:line\s*)?(\d+)?/i);
                if (fileLineMatch && line.length > 20) {
                    comments.push({
                        filePath: fileLineMatch[1],
                        line: fileLineMatch[3] ? parseInt(fileLineMatch[3]) : 1,
                        severity: currentSeverity,
                        comment: line.replace(/^[-*•]\s*/, '').trim()
                    });
                }
            }
        }

        return comments;
    }

    /**
     * Get the semantic kernel instance
     */
    getKernel(): MicySemanticKernel {
        return this.sk;
    }
}

// Singleton instance
let orchestratorInstance: SKOrchestrator | null = null;

/**
 * Get or create the SK Orchestrator
 */
export function getSKOrchestrator(): SKOrchestrator {
    if (!orchestratorInstance) {
        orchestratorInstance = new SKOrchestrator();
    }
    return orchestratorInstance;
}
