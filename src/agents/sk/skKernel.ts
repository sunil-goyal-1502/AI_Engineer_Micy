/**
 * Semantic Kernel Setup and Configuration
 * 
 * This module initializes and configures the Semantic Kernel for use
 * with VS Code's language model API.
 */

import * as vscode from 'vscode';
import { 
    Kernel, 
    KernelArguments, 
    PromptExecutionSettings,
    KernelPlugin,
    kernelFunction,
    KernelFunction
} from 'semantic-kernel';

/**
 * Semantic Kernel wrapper for the Micy extension
 * 
 * Since the SK TypeScript SDK expects specific ChatClient implementations,
 * we provide a simplified wrapper that uses VS Code's language model directly
 * while leveraging SK's plugin and function organization.
 */
export class MicySemanticKernel {
    private kernel: Kernel;
    private model: vscode.LanguageModelChat | null = null;
    private token: vscode.CancellationToken | null = null;
    private memoryStore: Map<string, MemoryEntry> = new Map();
    private decisionLog: string[] = [];
    private errorLog: string[] = [];

    constructor() {
        this.kernel = new Kernel();
        
        // Add function invocation filter for logging
        this.kernel.useFunctionInvocation(async (context, next) => {
            const startTime = Date.now();
            console.log(`[SK] Starting function: ${context.function.metadata.name}`);
            
            await next(context);
            
            const duration = Date.now() - startTime;
            console.log(`[SK] Completed ${context.function.metadata.name} in ${duration}ms`);
        });
    }

    /**
     * Configure the kernel with a VS Code language model
     */
    configure(model: vscode.LanguageModelChat, token: vscode.CancellationToken): void {
        this.model = model;
        this.token = token;
    }

    /**
     * Get the underlying kernel
     */
    getKernel(): Kernel {
        return this.kernel;
    }

    /**
     * Check if the kernel is configured with a model
     */
    isConfigured(): boolean {
        return this.model !== null && this.token !== null;
    }

    /**
     * Add a plugin to the kernel
     */
    addPlugin(plugin: KernelPlugin): void {
        this.kernel.addPlugin(plugin);
    }

    /**
     * Invoke a function by name
     */
    async invokeFunction<T>(
        functionName: string, 
        pluginName?: string,
        args?: Record<string, unknown>
    ): Promise<T | undefined> {
        const fn = this.kernel.plugins.getFunction(functionName, pluginName);
        if (!fn) {
            throw new Error(`Function ${pluginName ? pluginName + '.' : ''}${functionName} not found`);
        }

        const kernelArgs = args ? new KernelArguments(args) : new KernelArguments({});
        const result = await this.kernel.invoke({
            kernelFunction: fn,
            args: kernelArgs
        });

        return result as T | undefined;
    }

    /**
     * Call the VS Code language model directly
     */
    async chat(
        systemPrompt: string,
        userPrompt: string,
        options?: { stream?: vscode.ChatResponseStream }
    ): Promise<string> {
        if (!this.model || !this.token) {
            throw new Error('Model not configured. Call configure() first.');
        }

        const messages = [
            vscode.LanguageModelChatMessage.User(`[SYSTEM]\n${systemPrompt}\n\n[USER]\n${userPrompt}`)
        ];

        const response = await this.model.sendRequest(messages, {}, this.token);
        
        let result = '';
        for await (const chunk of response.text) {
            result += chunk;
            if (options?.stream) {
                options.stream.markdown(chunk);
            }
        }

        return result;
    }

    /**
     * Log a decision to memory
     */
    logDecision(agentId: string, decision: string, taskId?: string): void {
        const entry: MemoryEntry = {
            type: 'decision',
            agentId,
            content: decision,
            taskId,
            timestamp: new Date().toISOString()
        };
        const key = `decision_${Date.now()}`;
        this.memoryStore.set(key, entry);
        this.decisionLog.push(`[${agentId}] ${decision}`);
    }

    /**
     * Log an error to memory
     */
    logError(agentId: string, error: string, taskId?: string): void {
        const entry: MemoryEntry = {
            type: 'error',
            agentId,
            content: error,
            taskId,
            timestamp: new Date().toISOString()
        };
        const key = `error_${Date.now()}`;
        this.memoryStore.set(key, entry);
        this.errorLog.push(`[${agentId}] ${error}`);
    }

    /**
     * Log a handoff between agents
     */
    logHandoff(fromAgent: string, toAgent: string, context: string, taskId?: string): void {
        const entry: MemoryEntry = {
            type: 'handoff',
            agentId: fromAgent,
            content: `Handoff to ${toAgent}: ${context}`,
            taskId,
            timestamp: new Date().toISOString()
        };
        const key = `handoff_${Date.now()}`;
        this.memoryStore.set(key, entry);
    }

    /**
     * Get all decisions for context building
     */
    getDecisions(): string[] {
        return [...this.decisionLog];
    }

    /**
     * Get all errors for context building
     */
    getErrors(): string[] {
        return [...this.errorLog];
    }

    /**
     * Build context string from previous decisions/errors
     */
    buildContext(): string {
        let context = '';
        
        if (this.decisionLog.length > 0) {
            context += '\n## Previous Decisions (DO NOT override):\n';
            this.decisionLog.forEach((d, i) => {
                context += `${i + 1}. ${d}\n`;
            });
        }

        if (this.errorLog.length > 0) {
            context += '\n## Previous Errors (AVOID repeating):\n';
            this.errorLog.forEach((e, i) => {
                context += `${i + 1}. ${e}\n`;
            });
        }

        return context;
    }

    /**
     * Clear memory for a new session
     */
    clearMemory(): void {
        this.memoryStore.clear();
        this.decisionLog = [];
        this.errorLog = [];
    }

    /**
     * Export memory to markdown format
     */
    exportMemoryToMarkdown(): string {
        let md = `# 🧠 Micy Agent Memory Bank\n\n`;
        md += `**Exported**: ${new Date().toISOString()}\n\n`;
        md += `---\n\n`;

        md += `## 📋 Decisions\n\n`;
        if (this.decisionLog.length === 0) {
            md += `*No decisions recorded*\n\n`;
        } else {
            this.decisionLog.forEach((d, i) => {
                md += `${i + 1}. ${d}\n`;
            });
            md += '\n';
        }

        md += `## ❌ Errors\n\n`;
        if (this.errorLog.length === 0) {
            md += `*No errors recorded*\n\n`;
        } else {
            this.errorLog.forEach((e, i) => {
                md += `${i + 1}. ${e}\n`;
            });
            md += '\n';
        }

        md += `## 🔄 All Memory Entries\n\n`;
        md += `| Timestamp | Type | Agent | Content |\n`;
        md += `|-----------|------|-------|----------|\n`;
        for (const [key, entry] of this.memoryStore) {
            md += `| ${entry.timestamp} | ${entry.type} | ${entry.agentId} | ${entry.content.substring(0, 50)}... |\n`;
        }

        return md;
    }
}

/**
 * Memory entry structure
 */
interface MemoryEntry {
    type: 'decision' | 'error' | 'handoff' | 'insight';
    agentId: string;
    content: string;
    taskId?: string;
    timestamp: string;
}

// Singleton instance
let skInstance: MicySemanticKernel | null = null;

/**
 * Get or create the Semantic Kernel instance
 */
export function getSemanticKernel(): MicySemanticKernel {
    if (!skInstance) {
        skInstance = new MicySemanticKernel();
    }
    return skInstance;
}

/**
 * Reset the Semantic Kernel instance (for testing)
 */
export function resetSemanticKernel(): void {
    if (skInstance) {
        skInstance.clearMemory();
    }
    skInstance = null;
}
