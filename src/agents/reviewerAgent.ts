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
1. Check that the code follows previous decisions - flag any contradictions
2. Watch out for patterns that led to previous errors
3. Be constructive and specific in feedback
4. Categorize issues by severity: Critical, High, Medium, Low
5. Suggest improvements, not just problems
6. Check for: bugs, security issues, performance, readability, maintainability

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

`;

            if (task.context?.prChanges && task.context.prChanges.length > 0) {
                userPrompt += `## Code Changes to Review\n`;
                for (const change of task.context.prChanges) {
                    userPrompt += `\n### File: ${change.file}\n\`\`\`diff\n${change.diff}\n\`\`\`\n`;
                }
            }

            if (task.context?.codeSnippets && task.context.codeSnippets.length > 0) {
                userPrompt += `## Code to Review\n`;
                for (const snippet of task.context.codeSnippets) {
                    userPrompt += `\n### File: ${snippet.file}\n\`\`\`\n${snippet.content}\n\`\`\`\n`;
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
