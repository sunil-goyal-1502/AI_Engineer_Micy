/**
 * Coder Agent
 * 
 * Specializes in writing and modifying code.
 * This agent implements fixes, features, and refactoring.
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

export class CoderAgent extends BaseAgent {
    constructor(workspaceFolder?: string) {
        const config: AgentConfig = {
            id: 'coder',
            name: 'Coder Agent',
            description: 'Writes and modifies code to implement fixes and features',
            capabilities: ['code']
        };
        super(config, workspaceFolder);
    }

    async execute(context: AgentExecutionContext): Promise<TaskResult> {
        this.initializeForTask(context.task);
        const { task, stream, token, model } = context;

        try {
            this.reportProgress(stream, '💻 Writing code...');

            // Build context from memory bank
            const decisionContext = this.buildDecisionContext();

            const systemPrompt = `You are an expert software developer. Your job is to write high-quality, clean, and maintainable code.

${decisionContext}

IMPORTANT RULES:
1. Follow all previous decisions listed above - do not contradict them
2. Learn from previous errors - do not repeat the same mistakes
3. Write clean, well-documented code
4. Follow best practices for the language/framework
5. Include error handling where appropriate
6. Explain your implementation decisions

When proposing code changes, use this format:
### File: <filepath>
\`\`\`<language>
<code>
\`\`\`

### Explanation
<brief explanation of what the code does and why>`;

            let userPrompt = `Task: ${task.title}
Description: ${task.description}

`;

            // Add context
            if (task.context?.bugDetails) {
                userPrompt += `## Bug to Fix
Title: ${task.context.bugDetails.title}
Description: ${task.context.bugDetails.description}
${task.context.bugDetails.stackTrace ? `Stack Trace:\n${task.context.bugDetails.stackTrace}` : ''}

`;
            }

            if (task.context?.codeSnippets && task.context.codeSnippets.length > 0) {
                userPrompt += `## Current Code\n`;
                for (const snippet of task.context.codeSnippets) {
                    userPrompt += `\n### File: ${snippet.file}${snippet.startLine ? ` (line ${snippet.startLine})` : ''}\n\`\`\`\n${snippet.content}\n\`\`\`\n`;
                }
            }

            if (task.context?.relevantFiles && task.context.relevantFiles.length > 0) {
                userPrompt += `\n## Files to Consider: ${task.context.relevantFiles.join(', ')}\n`;
            }

            if (task.context?.constraints && task.context.constraints.length > 0) {
                userPrompt += `\n## Constraints\n${task.context.constraints.map(c => `- ${c}`).join('\n')}\n`;
            }

            userPrompt += `\nPlease write the code to accomplish this task. Include:
1. The complete code changes needed
2. Any new files that need to be created
3. Explanation of your approach`;

            const codeResponse = await this.callModel(model, systemPrompt, userPrompt, token);

            // Extract code artifacts
            const artifacts = this.extractCodeArtifacts(codeResponse);

            // Log the implementation decision
            this.logDecision(`Implementation approach: ${this.summarizeImplementation(codeResponse)}`);

            await stream.markdown(`\n### 💻 Code Implementation\n\n${codeResponse}\n`);

            // Recommend handoff to reviewer
            const result = this.successResult(codeResponse, {
                artifacts,
                handoffTo: 'reviewer',
                handoffContext: {
                    ...task.context,
                    codeSnippets: artifacts.map(a => ({
                        file: a.filePath || a.name,
                        content: a.content
                    }))
                },
                nextSteps: ['Review the code changes', 'Run tests', 'Create PR']
            });

            this.finalizeTask(result);
            return result;

        } catch (error) {
            const errorMsg = error instanceof Error ? error.message : String(error);
            this.logError(`Coding failed: ${errorMsg}`, 'high');
            return this.failureResult([errorMsg]);
        }
    }

    private extractCodeArtifacts(response: string): TaskArtifact[] {
        const artifacts: TaskArtifact[] = [];
        
        // Match code blocks with file paths
        const fileBlockRegex = /###\s*File:\s*([^\n]+)\n```(\w*)\n([\s\S]*?)```/g;
        let match;

        while ((match = fileBlockRegex.exec(response)) !== null) {
            artifacts.push({
                type: 'code',
                name: match[1].trim(),
                content: match[3].trim(),
                filePath: match[1].trim()
            });
        }

        // If no file blocks found, try to extract any code blocks
        if (artifacts.length === 0) {
            const codeBlockRegex = /```(\w*)\n([\s\S]*?)```/g;
            let index = 0;
            while ((match = codeBlockRegex.exec(response)) !== null) {
                artifacts.push({
                    type: 'code',
                    name: `code-block-${++index}`,
                    content: match[2].trim()
                });
            }
        }

        return artifacts;
    }

    private summarizeImplementation(response: string): string {
        // Extract a brief summary of what was implemented
        const lines = response.split('\n').slice(0, 5);
        return lines.find(l => l.length > 20 && !l.startsWith('```')) || 'Code implementation completed';
    }

    describeApproach(task: AgentTask): string {
        return `I will write clean, well-tested code to implement the required changes, following best practices and previous decisions.`;
    }
}
