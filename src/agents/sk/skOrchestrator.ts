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
     * Execute a PR code review workflow using multiple specialized agents
     */
    async executeCodeReview(
        prDetails: {
            prId: string;
            title: string;
            description?: string;
            files: Array<{ path: string; content: string; changeType: string }>;
            existingComments?: Array<{ author: string; content: string; filePath?: string; line?: number }>;
        },
        stream: vscode.ChatResponseStream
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

        stream.markdown(`## 🤖 SK Multi-Agent Code Review\n\n`);
        stream.markdown(`*Orchestrating specialized agents for comprehensive PR analysis*\n\n`);

        const allReviews: Array<{
            filePath: string;
            line: number;
            severity: 'critical' | 'warning' | 'suggestion';
            comment: string;
            suggestedCode?: string;
            sfiPillar?: string;
            sfiPrinciple?: string;
        }> = [];

        try {
            // Build existing comments context
            let existingCommentsContext = '';
            if (prDetails.existingComments && prDetails.existingComments.length > 0) {
                existingCommentsContext = prDetails.existingComments.map(c => 
                    `- ${c.author}${c.filePath ? ` on ${c.filePath}` : ''}${c.line ? ` (line ${c.line})` : ''}: "${c.content.substring(0, 100)}..."`
                ).join('\n');
            }

            // Step 1: Analyzer Agent - Understand the PR
            stream.progress('🔍 Step 1/5: Analyzing PR structure...');
            stream.markdown(`### Step 1: PR Analysis (Analyzer Agent)\n\n`);
            
            const analysisResult = await this.sk.invokeFunction<string>(
                'analyzeCode',
                'AnalyzerPlugin',
                {
                    code: prDetails.files.map(f => `// ${f.path}\n${f.content}`).join('\n\n'),
                    context: `PR Title: ${prDetails.title}\nDescription: ${prDetails.description || 'None'}`
                }
            );
            
            stream.markdown(`${analysisResult}\n\n`);
            this.sk.logHandoff('analyzer', 'security-reviewer', 'PR structure analyzed, starting security review');

            // Step 2: Security Agent - Security-focused review
            stream.progress('🔒 Step 2/5: Security review...');
            stream.markdown(`### Step 2: Security Review (Security Agent)\n\n`);

            for (const file of prDetails.files.slice(0, 5)) { // Limit to 5 files for performance
                if (file.content) {
                    const securityResult = await this.sk.invokeFunction<string>(
                        'reviewSecurity',
                        'ReviewerPlugin',
                        {
                            code: file.content,
                            filePath: file.path
                        }
                    );
                    
                    // Parse security findings
                    const securityIssues = this.parseReviewComments(securityResult || '', file.path);
                    allReviews.push(...securityIssues);
                    
                    if (securityIssues.length > 0) {
                        stream.markdown(`**${file.path}**: Found ${securityIssues.length} security finding(s)\n`);
                    }
                }
            }
            
            stream.markdown(`\n`);
            this.sk.logHandoff('security-reviewer', 'code-reviewer', 'Security review complete, starting code quality review');

            // Step 3: Reviewer Agent - Code quality review
            stream.progress('📝 Step 3/5: Code quality review...');
            stream.markdown(`### Step 3: Code Quality Review (Reviewer Agent)\n\n`);

            const prReviewResult = await this.sk.invokeFunction<string>(
                'reviewPRFiles',
                'ReviewerPlugin',
                {
                    files: prDetails.files.slice(0, 5).map(f => ({
                        path: f.path,
                        content: f.content,
                        changeType: f.changeType
                    })),
                    prTitle: prDetails.title,
                    prDescription: prDetails.description,
                    existingComments: existingCommentsContext
                }
            );

            stream.markdown(`${prReviewResult || 'No review output'}\n\n`);
            
            // Parse code quality findings
            const codeReviewIssues = this.parseReviewComments(prReviewResult || '', 'multiple');
            allReviews.push(...codeReviewIssues);
            
            this.sk.logHandoff('code-reviewer', 'duplicate-detector', 'Code review complete, checking for duplicates');

            // Step 4: Duplicate Detection Agent
            stream.progress('🔄 Step 4/5: Detecting code duplicates...');
            stream.markdown(`### Step 4: Duplicate Detection (DRY Agent)\n\n`);

            const duplicateResult = await this.sk.invokeFunction<string>(
                'detectDuplicates',
                'ReviewerPlugin',
                {
                    files: prDetails.files.slice(0, 5).map(f => ({
                        path: f.path,
                        content: f.content
                    }))
                }
            );

            stream.markdown(`${duplicateResult || 'No duplicates found'}\n\n`);
            
            // Parse duplicate findings
            const duplicateIssues = this.parseReviewComments(duplicateResult || '', 'duplicates');
            allReviews.push(...duplicateIssues);
            
            this.sk.logHandoff('duplicate-detector', 'test-generator', 'Duplicate check complete, suggesting tests');

            // Step 5: Test Suggestion Agent
            stream.progress('🧪 Step 5/5: Suggesting unit tests...');
            stream.markdown(`### Step 5: Test Suggestions (Testing Agent)\n\n`);

            // Get language from file extensions
            const getLanguage = (path: string): string => {
                if (path.endsWith('.ts') || path.endsWith('.tsx')) return 'TypeScript';
                if (path.endsWith('.js') || path.endsWith('.jsx')) return 'JavaScript';
                if (path.endsWith('.py')) return 'Python';
                if (path.endsWith('.cs')) return 'C#';
                if (path.endsWith('.java')) return 'Java';
                return 'TypeScript';
            };

            for (const file of prDetails.files.slice(0, 3)) { // Limit test suggestions
                if (file.content && !file.path.includes('.test.') && !file.path.includes('.spec.')) {
                    const testResult = await this.sk.invokeFunction<string>(
                        'suggestTests',
                        'ReviewerPlugin',
                        {
                            code: file.content,
                            filePath: file.path,
                            language: getLanguage(file.path)
                        }
                    );
                    
                    // Add test suggestion as a review comment
                    allReviews.push({
                        filePath: file.path,
                        line: 1,
                        severity: 'suggestion',
                        comment: `Missing unit tests. Consider adding the following tests:\n\n${(testResult || '').substring(0, 500)}...`,
                        suggestedCode: testResult || undefined
                    });
                    
                    stream.markdown(`**${file.path}**: Test suggestions generated\n`);
                }
            }

            stream.markdown(`\n`);

            // Summary
            stream.markdown(`---\n\n`);
            stream.markdown(`## 📊 Review Summary\n\n`);
            
            const criticalCount = allReviews.filter(r => r.severity === 'critical').length;
            const warningCount = allReviews.filter(r => r.severity === 'warning').length;
            const suggestionCount = allReviews.filter(r => r.severity === 'suggestion').length;
            
            stream.markdown(`| Severity | Count |\n`);
            stream.markdown(`|----------|-------|\n`);
            stream.markdown(`| 🔴 Critical | ${criticalCount} |\n`);
            stream.markdown(`| 🟡 Warning | ${warningCount} |\n`);
            stream.markdown(`| 🔵 Suggestion | ${suggestionCount} |\n`);
            stream.markdown(`| **Total** | **${allReviews.length}** |\n\n`);

            // Show agent coordination
            this.showMemoryBank(stream);

            return {
                success: true,
                summary: `Review complete: ${criticalCount} critical, ${warningCount} warnings, ${suggestionCount} suggestions`,
                reviews: allReviews
            };

        } catch (error) {
            const errorMsg = error instanceof Error ? error.message : String(error);
            this.sk.logError('orchestrator', `Code review workflow failed: ${errorMsg}`);
            
            stream.markdown(`\n❌ **Error:** ${errorMsg}\n`);
            
            return {
                success: false,
                summary: `Review failed: ${errorMsg}`,
                reviews: allReviews
            };
        }
    }

    /**
     * Parse review comments from AI output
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
