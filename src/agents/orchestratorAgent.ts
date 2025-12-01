/**
 * Orchestrator Agent
 * 
 * The main coordinating agent that:
 * 1. Decomposes complex tasks into subtasks
 * 2. Assigns subtasks to appropriate specialized agents
 * 3. Manages handoffs between agents
 * 4. Tracks overall progress and combines results
 */

import * as vscode from 'vscode';
import { BaseAgent } from './baseAgent';
import { MemoryBank } from './memoryBank';
import {
    AgentConfig,
    AgentTask,
    AgentCapability,
    TaskResult,
    TaskContext,
    AgentExecutionContext,
    ChatOutputStream,
    createTask,
    generateId
} from './types';

/**
 * Registry of available agents
 */
export interface AgentRegistry {
    getAgent(agentId: string): BaseAgent | undefined;
    getAgentsByCapability(capability: AgentCapability): BaseAgent[];
    getAllAgents(): BaseAgent[];
}

/**
 * Orchestrator configuration
 */
interface OrchestratorConfig extends AgentConfig {
    maxSubtasks?: number;
    maxRetries?: number;
}

/**
 * Orchestrator Agent - coordinates multi-agent workflows
 */
export class OrchestratorAgent extends BaseAgent {
    private agentRegistry?: AgentRegistry;
    private taskQueue: AgentTask[] = [];
    private completedTasks: Map<string, TaskResult> = new Map();
    private maxSubtasks: number;
    private maxRetries: number;

    constructor(workspaceFolder?: string) {
        const config: OrchestratorConfig = {
            id: 'orchestrator',
            name: 'Orchestrator Agent',
            description: 'Coordinates multi-agent workflows by decomposing tasks and managing handoffs',
            capabilities: ['orchestrate', 'plan'],
            maxSubtasks: 10,
            maxRetries: 2
        };
        super(config, workspaceFolder);
        this.maxSubtasks = config.maxSubtasks || 10;
        this.maxRetries = config.maxRetries || 2;
    }

    /**
     * Set the agent registry for accessing other agents
     */
    setAgentRegistry(registry: AgentRegistry): void {
        this.agentRegistry = registry;
    }

    /**
     * Execute the orchestration workflow
     */
    async execute(context: AgentExecutionContext): Promise<TaskResult> {
        this.initializeForTask(context.task);
        const { task, stream, token, model } = context;

        try {
            // Step 1: Analyze and decompose the task
            this.reportProgress(stream, '📋 Analyzing task and creating execution plan...');
            const subtasks = await this.decomposeTask(task, model, token);
            
            if (subtasks.length === 0) {
                return this.failureResult(['Failed to decompose task into actionable subtasks']);
            }

            this.logDecision(`Decomposed task into ${subtasks.length} subtasks: ${subtasks.map(t => t.title).join(', ')}`);

            // Display the plan
            await this.displayPlan(stream, subtasks);

            // Step 2: Execute subtasks in order
            const results: TaskResult[] = [];
            for (let i = 0; i < subtasks.length; i++) {
                if (token.isCancellationRequested) {
                    this.logError('Task cancelled by user');
                    return this.failureResult(['Task cancelled by user']);
                }

                const subtask = subtasks[i];
                this.reportProgress(stream, `\n📍 Step ${i + 1}/${subtasks.length}: ${subtask.title}...`);

                // Find appropriate agent
                const agent = this.findAgentForTask(subtask);
                if (!agent) {
                    this.logError(`No agent found for task: ${subtask.title}`);
                    await stream.markdown(`\n⚠️ **Warning:** No agent available for "${subtask.title}". Skipping...\n`);
                    continue;
                }

                // Log handoff
                this.memoryBank.logHandoff(this.id, agent.id, subtask.id, `Handoff for: ${subtask.title}`);

                await stream.markdown(`\n🤖 **${agent.name}** is handling: ${subtask.title}\n`);

                // Execute the subtask
                const subContext: AgentExecutionContext = {
                    task: subtask,
                    stream,
                    token,
                    model,
                    workspaceFolder: context.workspaceFolder
                };

                try {
                    const result = await agent.execute(subContext);
                    results.push(result);

                    if (result.success) {
                        await stream.markdown(`\n✅ Completed: ${subtask.title}\n`);
                        if (result.output) {
                            await stream.markdown(`\n${result.output}\n`);
                        }
                    } else {
                        await stream.markdown(`\n❌ Failed: ${subtask.title}\n`);
                        if (result.errors) {
                            await stream.markdown(`Errors: ${result.errors.join(', ')}\n`);
                        }
                    }

                    // Handle handoff if specified
                    if (result.handoffTo && result.handoffContext) {
                        await this.handleHandoff(result.handoffTo, result.handoffContext, stream, model, token);
                    }

                } catch (error) {
                    const errorMsg = error instanceof Error ? error.message : String(error);
                    this.logError(`Error executing subtask ${subtask.title}: ${errorMsg}`, 'high');
                    await stream.markdown(`\n❌ Error in "${subtask.title}": ${errorMsg}\n`);
                    results.push(this.failureResult([errorMsg]));
                }
            }

            // Step 3: Compile final result
            const finalResult = this.compileResults(results, subtasks);
            this.finalizeTask(finalResult);

            // Display summary
            await this.displaySummary(stream, results, subtasks);

            return finalResult;

        } catch (error) {
            const errorMsg = error instanceof Error ? error.message : String(error);
            this.logError(`Orchestration failed: ${errorMsg}`, 'critical');
            return this.failureResult([errorMsg]);
        }
    }

    /**
     * Decompose a complex task into subtasks using the language model
     */
    private async decomposeTask(
        task: AgentTask,
        model: vscode.LanguageModelChat,
        token: vscode.CancellationToken
    ): Promise<AgentTask[]> {
        
        // Get context from memory bank
        const decisionContext = this.buildDecisionContext();

        const systemPrompt = `You are a task decomposition expert. Your job is to break down complex software engineering tasks into smaller, actionable subtasks.

Each subtask should:
1. Be specific and actionable
2. Have clear required capabilities from: analyze, code, review, test, plan, research
3. Be ordered by dependencies (dependent tasks come after their prerequisites)

Available agent capabilities:
- analyze: Analyze code, requirements, bugs, architecture
- code: Write or modify code
- review: Review code changes for quality and issues  
- test: Write or run tests
- plan: Create detailed action plans
- research: Research documentation, APIs, best practices

${decisionContext}

IMPORTANT: Respect any previous decisions listed above. Do not create subtasks that would override or contradict them.

Output format (JSON array):
[
  {
    "title": "Brief task title",
    "description": "Detailed description of what needs to be done",
    "capabilities": ["capability1", "capability2"],
    "priority": "high|medium|low",
    "dependencies": [] // indices of tasks this depends on
  }
]`;

        const userPrompt = `Decompose this task into subtasks:

Task: ${task.title}
Description: ${task.description}

Context:
${task.context?.userQuery ? `User Query: ${task.context.userQuery}` : ''}
${task.context?.bugDetails ? `Bug Details: ${JSON.stringify(task.context.bugDetails, null, 2)}` : ''}
${task.context?.relevantFiles ? `Relevant Files: ${task.context.relevantFiles.join(', ')}` : ''}

Create a list of 3-7 subtasks that will accomplish this goal. Output only valid JSON.`;

        try {
            const response = await this.callModel(model, systemPrompt, userPrompt, token);
            
            // Parse the JSON response
            const jsonMatch = response.match(/\[[\s\S]*\]/);
            if (!jsonMatch) {
                throw new Error('Failed to parse subtasks from response');
            }

            const subtaskDefs = JSON.parse(jsonMatch[0]);
            
            // Convert to AgentTask objects
            const subtasks: AgentTask[] = subtaskDefs.map((def: any, index: number) => 
                createTask(
                    def.title,
                    def.description,
                    def.capabilities || ['analyze'],
                    {
                        priority: def.priority || 'medium',
                        parentTaskId: task.id,
                        context: task.context
                    }
                )
            );

            // Limit to max subtasks
            return subtasks.slice(0, this.maxSubtasks);

        } catch (error) {
            console.error('Error decomposing task:', error);
            // Return a default set of subtasks
            return this.createDefaultSubtasks(task);
        }
    }

    /**
     * Create default subtasks when AI decomposition fails
     */
    private createDefaultSubtasks(task: AgentTask): AgentTask[] {
        if (task.context?.bugDetails) {
            // Bug fix workflow
            return [
                createTask('Analyze Bug', 'Understand the bug, its cause, and impact', ['analyze'], {
                    parentTaskId: task.id,
                    context: task.context
                }),
                createTask('Plan Fix', 'Create a plan for fixing the bug', ['plan'], {
                    parentTaskId: task.id,
                    context: task.context
                }),
                createTask('Implement Fix', 'Write the code to fix the bug', ['code'], {
                    parentTaskId: task.id,
                    context: task.context
                }),
                createTask('Review Changes', 'Review the changes for quality', ['review'], {
                    parentTaskId: task.id,
                    context: task.context
                })
            ];
        } else {
            // General task workflow
            return [
                createTask('Analyze Requirements', 'Understand what needs to be done', ['analyze'], {
                    parentTaskId: task.id,
                    context: task.context
                }),
                createTask('Create Plan', 'Plan the implementation approach', ['plan'], {
                    parentTaskId: task.id,
                    context: task.context
                }),
                createTask('Implement', 'Execute the implementation', ['code'], {
                    parentTaskId: task.id,
                    context: task.context
                })
            ];
        }
    }

    /**
     * Find the best agent for a given task
     */
    private findAgentForTask(task: AgentTask): BaseAgent | undefined {
        if (!this.agentRegistry) {
            return undefined;
        }

        // Find agents that have all required capabilities
        const allAgents = this.agentRegistry.getAllAgents();
        const capable = allAgents.filter(agent => agent.canHandle(task));

        if (capable.length === 0) {
            // Try to find an agent with at least one matching capability
            for (const cap of task.requiredCapabilities) {
                const agents = this.agentRegistry.getAgentsByCapability(cap);
                if (agents.length > 0) {
                    return agents[0];
                }
            }
            return undefined;
        }

        // Return the first capable agent (could be enhanced with load balancing)
        return capable[0];
    }

    /**
     * Handle a handoff to another agent
     */
    private async handleHandoff(
        agentId: string,
        context: TaskContext,
        stream: ChatOutputStream,
        model: vscode.LanguageModelChat,
        token: vscode.CancellationToken
    ): Promise<void> {
        if (!this.agentRegistry) {
            return;
        }

        const agent = this.agentRegistry.getAgent(agentId);
        if (!agent) {
            await this.logError(`Handoff failed: Agent ${agentId} not found`);
            return;
        }

        await stream.markdown(`\n🔄 **Handoff to ${agent.name}**\n`);

        const handoffTask = createTask(
            `Handoff task from ${this.name}`,
            'Continue processing based on previous agent output',
            agent.capabilities,
            { context }
        );

        await agent.execute({
            task: handoffTask,
            stream,
            token,
            model
        });
    }

    /**
     * Display the execution plan
     */
    private async displayPlan(stream: ChatOutputStream, subtasks: AgentTask[]): Promise<void> {
        let planMd = '\n## 📋 Execution Plan\n\n';
        planMd += '| # | Task | Capabilities | Priority |\n';
        planMd += '|---|------|--------------|----------|\n';
        
        subtasks.forEach((task, i) => {
            planMd += `| ${i + 1} | ${task.title} | ${task.requiredCapabilities.join(', ')} | ${task.priority} |\n`;
        });

        await stream.markdown(planMd);
    }

    /**
     * Display the final summary
     */
    private async displaySummary(
        stream: ChatOutputStream,
        results: TaskResult[],
        subtasks: AgentTask[]
    ): Promise<void> {
        const successful = results.filter(r => r.success).length;
        const failed = results.filter(r => !r.success).length;

        let summaryMd = '\n---\n## 📊 Execution Summary\n\n';
        summaryMd += `- **Total Tasks:** ${subtasks.length}\n`;
        summaryMd += `- **Successful:** ✅ ${successful}\n`;
        summaryMd += `- **Failed:** ❌ ${failed}\n\n`;

        if (failed > 0) {
            summaryMd += '### Failed Tasks:\n';
            results.forEach((result, i) => {
                if (!result.success && result.errors) {
                    summaryMd += `- ${subtasks[i]?.title || `Task ${i + 1}`}: ${result.errors.join(', ')}\n`;
                }
            });
        }

        await stream.markdown(summaryMd);
    }

    /**
     * Compile results from all subtasks into a final result
     */
    private compileResults(results: TaskResult[], subtasks: AgentTask[]): TaskResult {
        const allSuccessful = results.every(r => r.success);
        const allArtifacts = results.flatMap(r => r.artifacts || []);
        const allErrors = results.flatMap(r => r.errors || []);
        const allWarnings = results.flatMap(r => r.warnings || []);

        const output = results
            .map((r, i) => `### ${subtasks[i]?.title || `Task ${i + 1}`}\n${r.output || 'No output'}`)
            .join('\n\n');

        return {
            success: allSuccessful,
            output,
            errors: allErrors.length > 0 ? allErrors : undefined,
            warnings: allWarnings.length > 0 ? allWarnings : undefined,
            artifacts: allArtifacts.length > 0 ? allArtifacts : undefined
        };
    }

    /**
     * Describe the orchestrator's approach
     */
    describeApproach(task: AgentTask): string {
        return `I will decompose "${task.title}" into smaller subtasks, assign each to the appropriate specialized agent, and coordinate the execution to ensure a complete solution.`;
    }
}
