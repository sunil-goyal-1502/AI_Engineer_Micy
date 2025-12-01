/**
 * Analyzer Agent
 * 
 * Specializes in analyzing code, bugs, requirements, and architecture.
 * This agent examines the problem space and provides insights.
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

export class AnalyzerAgent extends BaseAgent {
    constructor(workspaceFolder?: string) {
        const config: AgentConfig = {
            id: 'analyzer',
            name: 'Analyzer Agent',
            description: 'Analyzes code, bugs, requirements, and architecture',
            capabilities: ['analyze', 'research']
        };
        super(config, workspaceFolder);
    }

    async execute(context: AgentExecutionContext): Promise<TaskResult> {
        this.initializeForTask(context.task);
        const { task, stream, token, model } = context;

        try {
            this.reportProgress(stream, '🔍 Analyzing...');

            // Build context from memory bank
            const decisionContext = this.buildDecisionContext();

            // Determine analysis type
            const analysisType = this.determineAnalysisType(task);
            
            const systemPrompt = `You are an expert code analyst. Your job is to thoroughly analyze the given information and provide clear, actionable insights.

${decisionContext}

IMPORTANT RULES:
1. Do NOT override any previous decisions listed above
2. Do NOT repeat any errors listed above
3. Build upon previous findings, don't contradict them
4. Be specific and provide concrete examples
5. Format your analysis clearly with headers and bullet points`;

            let userPrompt = `Task: ${task.title}
Description: ${task.description}

`;

            // Add relevant context
            if (task.context?.bugDetails) {
                userPrompt += `## Bug Details
Title: ${task.context.bugDetails.title}
Description: ${task.context.bugDetails.description}
${task.context.bugDetails.reproSteps ? `Reproduction Steps: ${task.context.bugDetails.reproSteps}` : ''}
${task.context.bugDetails.stackTrace ? `Stack Trace: ${task.context.bugDetails.stackTrace}` : ''}
${task.context.bugDetails.severity ? `Severity: ${task.context.bugDetails.severity}` : ''}
${task.context.bugDetails.area ? `Area: ${task.context.bugDetails.area}` : ''}

`;
            }

            if (task.context?.codeSnippets && task.context.codeSnippets.length > 0) {
                userPrompt += `## Relevant Code\n`;
                for (const snippet of task.context.codeSnippets) {
                    userPrompt += `\n### File: ${snippet.file}\n\`\`\`\n${snippet.content}\n\`\`\`\n`;
                }
            }

            if (task.context?.relevantFiles && task.context.relevantFiles.length > 0) {
                userPrompt += `\n## Relevant Files: ${task.context.relevantFiles.join(', ')}\n`;
            }

            userPrompt += `\nProvide a thorough ${analysisType} analysis including:
1. Key findings and observations
2. Root cause (if applicable)
3. Impact assessment
4. Recommendations for next steps`;

            const analysis = await this.callModel(model, systemPrompt, userPrompt, token);

            // Log key insights as decisions
            this.extractAndLogInsights(analysis);

            // Create analysis artifact
            const artifact: TaskArtifact = {
                type: 'analysis',
                name: `${analysisType}-analysis`,
                content: analysis
            };

            await stream.markdown(`\n### 🔍 Analysis Results\n\n${analysis}\n`);

            const result = this.successResult(analysis, { artifacts: [artifact] });
            this.finalizeTask(result);
            return result;

        } catch (error) {
            const errorMsg = error instanceof Error ? error.message : String(error);
            this.logError(`Analysis failed: ${errorMsg}`, 'high');
            return this.failureResult([errorMsg]);
        }
    }

    private determineAnalysisType(task: AgentTask): string {
        const title = task.title.toLowerCase();
        const desc = task.description.toLowerCase();
        
        if (title.includes('bug') || desc.includes('bug')) {
            return 'bug';
        }
        if (title.includes('architecture') || desc.includes('architecture')) {
            return 'architecture';
        }
        if (title.includes('requirement') || desc.includes('requirement')) {
            return 'requirements';
        }
        if (title.includes('performance') || desc.includes('performance')) {
            return 'performance';
        }
        return 'code';
    }

    private extractAndLogInsights(analysis: string): void {
        // Extract key findings to log as insights
        const lines = analysis.split('\n');
        for (const line of lines) {
            if (line.includes('root cause') || line.includes('Root cause')) {
                this.logInsight(`Root Cause: ${line}`);
            }
            if (line.includes('IMPORTANT') || line.includes('Critical')) {
                this.logInsight(line);
            }
        }
    }

    describeApproach(task: AgentTask): string {
        return `I will analyze the code/requirements to understand the problem, identify patterns, and provide actionable insights.`;
    }
}
