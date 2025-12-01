/**
 * Planner Agent
 * 
 * Specializes in creating detailed action plans for tasks.
 * This agent breaks down requirements and creates step-by-step guides.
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

export class PlannerAgent extends BaseAgent {
    constructor(workspaceFolder?: string) {
        const config: AgentConfig = {
            id: 'planner',
            name: 'Planner Agent',
            description: 'Creates detailed action plans and breaks down complex tasks',
            capabilities: ['plan', 'analyze']
        };
        super(config, workspaceFolder);
    }

    async execute(context: AgentExecutionContext): Promise<TaskResult> {
        this.initializeForTask(context.task);
        const { task, stream, token, model } = context;

        try {
            this.reportProgress(stream, '📝 Creating action plan...');

            // Build context from memory bank
            const decisionContext = this.buildDecisionContext();

            const systemPrompt = `You are an expert technical project planner. Your job is to create clear, actionable plans for software development tasks.

${decisionContext}

IMPORTANT RULES:
1. Incorporate all previous decisions into your plan - do not contradict them
2. Design the plan to avoid previous errors
3. Be specific and detailed - vague plans are not helpful
4. Include time estimates where possible
5. Identify dependencies between tasks
6. Consider risks and mitigation strategies

Plan Format:
## Overview
<brief summary of the approach>

## Prerequisites
- <what needs to be in place before starting>

## Step-by-Step Plan
### Step 1: <title>
- **What:** <detailed description>
- **Why:** <reasoning>
- **How:** <specific instructions>
- **Time Estimate:** <estimate>
- **Dependencies:** <what this depends on>

### Step 2: ...

## Risk Assessment
| Risk | Impact | Mitigation |
|------|--------|------------|

## Success Criteria
- <how to know the task is complete>`;

            let userPrompt = `Task: ${task.title}
Description: ${task.description}

`;

            if (task.context?.userQuery) {
                userPrompt += `## User's Request
${task.context.userQuery}

`;
            }

            if (task.context?.bugDetails) {
                userPrompt += `## Bug Details
Title: ${task.context.bugDetails.title}
Description: ${task.context.bugDetails.description}
Severity: ${task.context.bugDetails.severity || 'Unknown'}

`;
            }

            if (task.context?.relevantFiles && task.context.relevantFiles.length > 0) {
                userPrompt += `## Relevant Files
${task.context.relevantFiles.join('\n')}

`;
            }

            if (task.context?.constraints && task.context.constraints.length > 0) {
                userPrompt += `## Constraints
${task.context.constraints.map(c => `- ${c}`).join('\n')}

`;
            }

            userPrompt += `\nPlease create a detailed action plan that:
1. Breaks down the task into clear steps
2. Identifies any blockers or risks
3. Provides specific guidance for each step
4. Sets clear success criteria`;

            const plan = await this.callModel(model, systemPrompt, userPrompt, token);

            // Log the plan as a decision
            this.logDecision(`Action plan created: ${this.summarizePlan(plan)}`);

            // Create plan artifact
            const artifact: TaskArtifact = {
                type: 'plan',
                name: 'action-plan',
                content: plan
            };

            await stream.markdown(`\n### 📝 Action Plan\n\n${plan}\n`);

            const result = this.successResult(plan, {
                artifacts: [artifact],
                nextSteps: this.extractSteps(plan)
            });

            this.finalizeTask(result);
            return result;

        } catch (error) {
            const errorMsg = error instanceof Error ? error.message : String(error);
            this.logError(`Planning failed: ${errorMsg}`, 'high');
            return this.failureResult([errorMsg]);
        }
    }

    private summarizePlan(plan: string): string {
        // Extract the overview section
        const overviewMatch = plan.match(/## Overview\n([\s\S]*?)(?=\n##|$)/);
        if (overviewMatch) {
            return overviewMatch[1].trim().substring(0, 200);
        }
        return 'Detailed action plan created';
    }

    private extractSteps(plan: string): string[] {
        const steps: string[] = [];
        const stepRegex = /### Step \d+:\s*([^\n]+)/g;
        let match;

        while ((match = stepRegex.exec(plan)) !== null) {
            steps.push(match[1].trim());
        }

        return steps.length > 0 ? steps : ['Execute the plan'];
    }

    describeApproach(task: AgentTask): string {
        return `I will create a detailed, step-by-step action plan with clear guidance, time estimates, and risk assessment.`;
    }
}
