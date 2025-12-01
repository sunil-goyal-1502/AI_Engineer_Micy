/**
 * Base Agent Class
 * 
 * Abstract base class for all agents in the multi-agent system.
 * Provides common functionality for task execution, memory access,
 * progress reporting, and handoffs.
 */

import * as vscode from 'vscode';
import { MemoryBank, getMemoryBank } from './memoryBank';
import {
    AgentConfig,
    AgentTask,
    AgentCapability,
    TaskResult,
    TaskContext,
    AgentExecutionContext,
    ChatOutputStream,
    TaskArtifact
} from './types';

/**
 * Abstract base class for all agents
 */
export abstract class BaseAgent {
    protected config: AgentConfig;
    protected memoryBank: MemoryBank;
    protected currentTask?: AgentTask;

    constructor(config: AgentConfig, workspaceFolder?: string) {
        this.config = config;
        this.memoryBank = getMemoryBank(workspaceFolder);
    }

    /**
     * Get the agent's ID
     */
    get id(): string {
        return this.config.id;
    }

    /**
     * Get the agent's name
     */
    get name(): string {
        return this.config.name;
    }

    /**
     * Get the agent's capabilities
     */
    get capabilities(): AgentCapability[] {
        return this.config.capabilities;
    }

    /**
     * Check if the agent has a specific capability
     */
    hasCapability(capability: AgentCapability): boolean {
        return this.capabilities.includes(capability);
    }

    /**
     * Check if the agent can handle a task based on required capabilities
     */
    canHandle(task: AgentTask): boolean {
        return task.requiredCapabilities.every(cap => this.hasCapability(cap));
    }

    /**
     * Execute a task - must be implemented by subclasses
     */
    abstract execute(context: AgentExecutionContext): Promise<TaskResult>;

    /**
     * Get a description of what this agent will do for a task
     */
    abstract describeApproach(task: AgentTask): string;

    /**
     * Log a decision to the memory bank
     */
    protected logDecision(decision: string, context?: Partial<TaskContext>): void {
        const taskId = this.currentTask?.id || 'unknown';
        this.memoryBank.logDecision(this.id, this.config.name, taskId, decision, context?.metadata);
    }

    /**
     * Log an error to the memory bank
     */
    protected logError(error: string, severity: 'low' | 'medium' | 'high' | 'critical' = 'medium'): void {
        const taskId = this.currentTask?.id || 'unknown';
        this.memoryBank.logError(this.id, this.config.name, taskId, error, { severity });
    }

    /**
     * Log progress to the memory bank (using decision type for now)
     */
    protected logProgress(message: string): void {
        const taskId = this.currentTask?.id || 'unknown';
        this.memoryBank.log({
            agentId: this.id,
            agentType: this.config.name,
            action: 'context',
            taskId,
            content: `Progress: ${message}`
        });
    }

    /**
     * Log an insight to the memory bank
     */
    protected logInsight(insight: string, context?: Partial<TaskContext>): void {
        const taskId = this.currentTask?.id || 'unknown';
        this.memoryBank.log({
            agentId: this.id,
            agentType: this.config.name,
            action: 'learning',
            taskId,
            content: insight,
            metadata: context?.metadata
        });
    }

    /**
     * Get previous decisions relevant to the current task
     */
    protected getPreviousDecisions(keywords?: string[]): string[] {
        const taskId = this.currentTask?.id || '';
        const decisions = this.memoryBank.getDecisions(taskId);
        if (keywords && keywords.length > 0) {
            return decisions.filter(d => 
                keywords.some(k => d.toLowerCase().includes(k.toLowerCase()))
            );
        }
        return decisions;
    }

    /**
     * Get previous errors to avoid
     */
    protected getPreviousErrors(): string[] {
        const taskId = this.currentTask?.id || '';
        return this.memoryBank.getErrors(taskId);
    }

    /**
     * Report progress through the chat stream
     */
    protected reportProgress(stream: ChatOutputStream, message: string): void {
        stream.progress(message);
    }

    /**
     * Send markdown content to the chat stream
     */
    protected async sendMarkdown(stream: ChatOutputStream, content: string): Promise<void> {
        await stream.markdown(content);
    }

    /**
     * Create a file anchor in the chat stream
     */
    protected async sendFileAnchor(stream: ChatOutputStream, filePath: string, label?: string): Promise<void> {
        const uri = vscode.Uri.file(filePath);
        await stream.anchor(uri, label || filePath);
    }

    /**
     * Add a button to the chat stream
     */
    protected async sendButton(stream: ChatOutputStream, command: vscode.Command): Promise<void> {
        await stream.button(command);
    }

    /**
     * Call the language model with a prompt
     */
    protected async callModel(
        model: vscode.LanguageModelChat,
        systemPrompt: string,
        userPrompt: string,
        token: vscode.CancellationToken
    ): Promise<string> {
        const messages = [
            vscode.LanguageModelChatMessage.User(`[SYSTEM]\n${systemPrompt}\n\n[USER]\n${userPrompt}`)
        ];

        const response = await model.sendRequest(messages, {}, token);
        
        let result = '';
        for await (const chunk of response.text) {
            result += chunk;
        }
        
        return result;
    }

    /**
     * Call the language model with streaming output to the chat
     */
    protected async callModelWithStreaming(
        model: vscode.LanguageModelChat,
        systemPrompt: string,
        userPrompt: string,
        stream: ChatOutputStream,
        token: vscode.CancellationToken
    ): Promise<string> {
        const messages = [
            vscode.LanguageModelChatMessage.User(`[SYSTEM]\n${systemPrompt}\n\n[USER]\n${userPrompt}`)
        ];

        const response = await model.sendRequest(messages, {}, token);
        
        let result = '';
        for await (const chunk of response.text) {
            result += chunk;
            // Note: We collect the full response, caller decides when to display
        }
        
        return result;
    }

    /**
     * Create a successful task result
     */
    protected successResult(
        output: string,
        options?: {
            artifacts?: TaskArtifact[];
            nextSteps?: string[];
            handoffTo?: string;
            handoffContext?: TaskContext;
        }
    ): TaskResult {
        return {
            success: true,
            output,
            ...options
        };
    }

    /**
     * Create a failed task result
     */
    protected failureResult(
        errors: string[],
        options?: {
            output?: string;
            warnings?: string[];
            nextSteps?: string[];
        }
    ): TaskResult {
        return {
            success: false,
            errors,
            ...options
        };
    }

    /**
     * Initialize the agent for a new task
     */
    protected initializeForTask(task: AgentTask): void {
        this.currentTask = task;
        this.logProgress(`Starting task: ${task.title}`);
    }

    /**
     * Finalize the agent after completing a task
     */
    protected finalizeTask(result: TaskResult): void {
        if (result.success) {
            this.logProgress(`Completed task: ${this.currentTask?.title}`);
        } else {
            this.logError(`Failed task: ${this.currentTask?.title} - ${result.errors?.join(', ')}`);
        }
        this.currentTask = undefined;
    }

    /**
     * Build context string from previous decisions for prompts
     */
    protected buildDecisionContext(): string {
        const decisions = this.getPreviousDecisions();
        const errors = this.getPreviousErrors();

        let context = '';
        
        if (decisions.length > 0) {
            context += '\n## Previous Decisions (DO NOT override these):\n';
            decisions.forEach((d, i) => {
                context += `${i + 1}. ${d}\n`;
            });
        }

        if (errors.length > 0) {
            context += '\n## Previous Errors (AVOID repeating these):\n';
            errors.forEach((e, i) => {
                context += `${i + 1}. ${e}\n`;
            });
        }

        return context;
    }

    /**
     * Get a summary of the agent for display
     */
    toString(): string {
        return `${this.name} (${this.id}) - Capabilities: ${this.capabilities.join(', ')}`;
    }
}
