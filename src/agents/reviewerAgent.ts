/**
 * Reviewer Agent
 * 
 * Specializes in reviewing code changes for quality, best practices,
 * and potential issues.
 */

import * as vscode from 'vscode';
import { BaseAgent } from './baseAgent';
import {
    AgentConfig,
    AgentTask,
    TaskResult,
    AgentExecutionContext,
    TaskArtifact
} from './types';

export class ReviewerAgent extends BaseAgent {
    constructor(workspaceFolder?: string) {
        const config: AgentConfig = {
            id: 'reviewer',
            name: 'Reviewer Agent',
            description: 'Reviews code changes for quality, bugs, and best practices',
            capabilities: ['review', 'analyze']
        };
        super(config, workspaceFolder);
    }

    async execute(context: AgentExecutionContext): Promise<TaskResult> {
        this.initializeForTask(context.task);
        const { task, stream, token, model } = context;

        try {
            this.reportProgress(stream, '👀 Reviewing code...');

            // Build context from memory bank
            const decisionContext = this.buildDecisionContext();

            const systemPrompt = `You are an expert code reviewer with years of experience. Your job is to review code changes thoroughly and provide constructive feedback.

${decisionContext}

IMPORTANT RULES:
1. Focus on the diff hunks provided; do not re-review unchanged code unless the file is newly added.
2. For newly added files, review the full file content (provided separately) as well as the diff context.
3. Check that the code follows previous decisions - flag any contradictions.
4. Watch out for patterns that led to previous errors.
5. Be constructive and specific in feedback.
6. Categorize issues by severity: Critical, High, Medium, Low.
7. Suggest improvements, not just problems.
8. Check for: bugs, security issues, performance, readability, maintainability.

Review Format:
## Summary
<brief overall assessment>

## Issues Found
### Critical
- <issue>

### High
- <issue>

### Medium
- <issue>

### Suggestions
- <improvement suggestion>

## Verdict
<APPROVE / REQUEST_CHANGES / NEEDS_DISCUSSION>`;

            let userPrompt = `Task: ${task.title}
Description: ${task.description}

Key review guidance:
- Review only the changes shown in the diff hunks below.
- If a file is new (diff shows \"--- /dev/null\" or only additions), use the provided full content for holistic review.
- Do not critique untouched code outside the hunks unless it is in a newly added file.

`;

            const codeSnippetMap = new Map<string, { file: string; content: string; startLine?: number }>();
            if (task.context?.codeSnippets) {
                for (const snippet of task.context.codeSnippets) {
                    codeSnippetMap.set(snippet.file, snippet);
                }
            }

            const isNewFileDiff = (diff: string): boolean => {
                return /(^|\n)---\s+\/dev\/null/.test(diff) || /(^|\n)\+\+\+\s+[^\n]*new file mode/i.test(diff);
            };

            const seenFullContent = new Set<string>();

            if (task.context?.prChanges && task.context.prChanges.length > 0) {
                userPrompt += `## Code Changes to Review\n`;
                for (const change of task.context.prChanges) {
                    const newFile = isNewFileDiff(change.diff);
                    userPrompt += `\n### File: ${change.file}${newFile ? ' (new file)' : ''}\n\`\`\`diff\n${change.diff}\n\`\`\`\n`;

                    if (newFile) {
                        const full = codeSnippetMap.get(change.file);
                        if (full) {
                            seenFullContent.add(change.file);
                            userPrompt += `\nFull content for newly added file:\n\`\`\`\n${full.content}\n\`\`\`\n`;
                        }
                    }
                }
            }

            if (task.context?.codeSnippets && task.context.codeSnippets.length > 0) {
                // Include only snippets not already shown (e.g., additional new files not captured in prChanges)
                const remaining = task.context.codeSnippets.filter(snippet => !seenFullContent.has(snippet.file));
                if (remaining.length > 0) {
                    userPrompt += `## Additional New Files (full content)\n`;
                    for (const snippet of remaining) {
                        userPrompt += `\n### File: ${snippet.file}\n\`\`\`\n${snippet.content}\n\`\`\`\n`;
                    }
                }
            }

            if (task.context?.bugDetails) {
                userPrompt += `\n## Context: This code is fixing a bug
Bug: ${task.context.bugDetails.title}
Description: ${task.context.bugDetails.description}
`;
            }

            userPrompt += `\nPlease provide a thorough code review covering:
1. Correctness - Does the code do what it's supposed to?
2. Security - Any potential security vulnerabilities?
3. Performance - Any performance concerns?
4. Maintainability - Is the code clean and maintainable?
5. Best Practices - Does it follow coding standards?`;

            const review = await this.callModel(model, systemPrompt, userPrompt, token);

            // Extract and log any critical findings
            this.extractAndLogIssues(review);

            // Create review artifact
            const artifact: TaskArtifact = {
                type: 'review',
                name: 'code-review',
                content: review
            };

            await stream.markdown(`\n### 👀 Code Review\n\n${review}\n`);

            // Determine if changes are needed
            const needsChanges = review.toLowerCase().includes('request_changes') || 
                                review.toLowerCase().includes('critical');

            const result = this.successResult(review, {
                artifacts: [artifact],
                nextSteps: needsChanges 
                    ? ['Address review feedback', 'Update code', 'Re-submit for review']
                    : ['Proceed with merge', 'Run final tests'],
                handoffTo: needsChanges ? 'coder' : undefined,
                handoffContext: needsChanges ? {
                    ...task.context,
                    constraints: [...(task.context?.constraints || []), 'Address review feedback']
                } : undefined
            });

            this.finalizeTask(result);
            return result;

        } catch (error) {
            const errorMsg = error instanceof Error ? error.message : String(error);
            this.logError(`Review failed: ${errorMsg}`, 'high');
            return this.failureResult([errorMsg]);
        }
    }

    private extractAndLogIssues(review: string): void {
        const lines = review.split('\n');
        let currentSeverity = '';

        for (const line of lines) {
            if (line.includes('### Critical')) {
                currentSeverity = 'critical';
            } else if (line.includes('### High')) {
                currentSeverity = 'high';
            } else if (line.includes('### Medium')) {
                currentSeverity = 'medium';
            } else if (line.includes('### Suggestions') || line.includes('## Verdict')) {
                currentSeverity = '';
            }

            // Log critical and high issues as errors to prevent repetition
            if (currentSeverity === 'critical' || currentSeverity === 'high') {
                if (line.startsWith('-') && line.length > 3) {
                    this.logError(`Review Issue (${currentSeverity}): ${line.substring(1).trim()}`, 
                        currentSeverity === 'critical' ? 'critical' : 'high');
                }
            }
        }
    }

    describeApproach(task: AgentTask): string {
        return `I will thoroughly review the code changes, checking for bugs, security issues, performance problems, and adherence to best practices.`;
    }
}
