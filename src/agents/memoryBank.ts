import * as vscode from 'vscode';
import * as path from 'path';
import * as fs from 'fs';

/**
 * Memory Bank - Shared memory for multi-agent collaboration
 * Stores decisions, context, errors, and learnings in a markdown file
 */

export interface MemoryEntry {
    timestamp: string;
    agentId: string;
    agentType: string;
    action: 'decision' | 'error' | 'learning' | 'context' | 'handoff' | 'task_start' | 'task_complete';
    taskId: string;
    content: string;
    metadata?: Record<string, any>;
}

export interface TaskContext {
    taskId: string;
    type: 'bug' | 'task' | 'review';
    title: string;
    description: string;
    status: 'pending' | 'in_progress' | 'blocked' | 'completed' | 'failed';
    assignedAgent?: string;
    dependencies?: string[];
    decisions: string[];
    errors: string[];
    createdAt: string;
    updatedAt: string;
}

export class MemoryBank {
    private memoryFilePath: string;
    private entries: MemoryEntry[] = [];
    private tasks: Map<string, TaskContext> = new Map();
    private sessionId: string;

    constructor(workspaceRoot?: string) {
        this.sessionId = `session_${Date.now()}`;
        
        // Store memory bank in workspace or temp folder
        const baseDir = workspaceRoot || vscode.workspace.workspaceFolders?.[0]?.uri.fsPath || '';
        const micyDir = path.join(baseDir, '.micy');
        
        // Create .micy directory if it doesn't exist
        if (!fs.existsSync(micyDir)) {
            fs.mkdirSync(micyDir, { recursive: true });
        }
        
        this.memoryFilePath = path.join(micyDir, 'memory_bank.md');
        
        // Initialize or load existing memory
        this.loadMemory();
    }

    private loadMemory(): void {
        if (fs.existsSync(this.memoryFilePath)) {
            try {
                const content = fs.readFileSync(this.memoryFilePath, 'utf-8');
                // Parse existing entries from markdown (simplified - in real impl would need proper parsing)
                // For now, we'll append to the file
            } catch (error) {
                console.error('Error loading memory bank:', error);
            }
        } else {
            // Initialize new memory bank file
            this.initializeMemoryFile();
        }
    }

    private initializeMemoryFile(): void {
        const header = `# 🧠 Micy Agent Memory Bank

> **Session Started**: ${new Date().toISOString()}
> **Session ID**: ${this.sessionId}

This file serves as shared memory for all Micy agents. It contains:
- 📋 Task contexts and status
- ✅ Decisions made by agents
- ❌ Errors encountered
- 📚 Learnings and context
- 🔄 Agent handoffs

---

## 📊 Active Tasks

*No active tasks*

---

## 📝 Decision Log

| Timestamp | Agent | Action | Task | Details |
|-----------|-------|--------|------|---------|

---

## 🔄 Agent Handoffs

---

## ❌ Error Log

---

## 📚 Learnings & Context

---

`;
        fs.writeFileSync(this.memoryFilePath, header, 'utf-8');
    }

    /**
     * Log a new entry to the memory bank
     */
    public log(entry: Omit<MemoryEntry, 'timestamp'>): void {
        const fullEntry: MemoryEntry = {
            ...entry,
            timestamp: new Date().toISOString()
        };
        
        this.entries.push(fullEntry);
        this.appendToFile(fullEntry);
    }

    /**
     * Log a decision made by an agent
     */
    public logDecision(agentId: string, agentType: string, taskId: string, decision: string, metadata?: Record<string, any>): void {
        this.log({
            agentId,
            agentType,
            action: 'decision',
            taskId,
            content: decision,
            metadata
        });

        // Also update task context
        const task = this.tasks.get(taskId);
        if (task) {
            task.decisions.push(decision);
            task.updatedAt = new Date().toISOString();
        }
    }

    /**
     * Log an error encountered by an agent
     */
    public logError(agentId: string, agentType: string, taskId: string, error: string, metadata?: Record<string, any>): void {
        this.log({
            agentId,
            agentType,
            action: 'error',
            taskId,
            content: error,
            metadata
        });

        // Update task context
        const task = this.tasks.get(taskId);
        if (task) {
            task.errors.push(error);
            task.updatedAt = new Date().toISOString();
        }
    }

    /**
     * Log a handoff between agents
     */
    public logHandoff(fromAgent: string, toAgent: string, taskId: string, context: string): void {
        this.log({
            agentId: fromAgent,
            agentType: 'handoff',
            action: 'handoff',
            taskId,
            content: `Handoff from ${fromAgent} to ${toAgent}: ${context}`,
            metadata: { fromAgent, toAgent }
        });
    }

    /**
     * Create a new task context
     */
    public createTask(taskId: string, type: 'bug' | 'task' | 'review', title: string, description: string): TaskContext {
        const task: TaskContext = {
            taskId,
            type,
            title,
            description,
            status: 'pending',
            decisions: [],
            errors: [],
            createdAt: new Date().toISOString(),
            updatedAt: new Date().toISOString()
        };
        
        this.tasks.set(taskId, task);
        this.log({
            agentId: 'system',
            agentType: 'orchestrator',
            action: 'task_start',
            taskId,
            content: `Task created: ${title}`
        });

        return task;
    }

    /**
     * Update task status
     */
    public updateTaskStatus(taskId: string, status: TaskContext['status'], assignedAgent?: string): void {
        const task = this.tasks.get(taskId);
        if (task) {
            task.status = status;
            if (assignedAgent) {
                task.assignedAgent = assignedAgent;
            }
            task.updatedAt = new Date().toISOString();
        }
    }

    /**
     * Get task context
     */
    public getTask(taskId: string): TaskContext | undefined {
        return this.tasks.get(taskId);
    }

    /**
     * Get all decisions for a task
     */
    public getDecisions(taskId: string): string[] {
        const task = this.tasks.get(taskId);
        return task?.decisions || [];
    }

    /**
     * Get all errors for a task
     */
    public getErrors(taskId: string): string[] {
        const task = this.tasks.get(taskId);
        return task?.errors || [];
    }

    /**
     * Get full context for an agent (decisions + errors + relevant entries)
     */
    public getContextForAgent(taskId: string): string {
        const task = this.tasks.get(taskId);
        if (!task) return '';

        const taskEntries = this.entries.filter(e => e.taskId === taskId);
        
        let context = `## Task Context: ${task.title}\n\n`;
        context += `**Status**: ${task.status}\n`;
        context += `**Type**: ${task.type}\n`;
        context += `**Description**: ${task.description}\n\n`;

        if (task.decisions.length > 0) {
            context += `### Previous Decisions (DO NOT OVERRIDE):\n`;
            task.decisions.forEach((d, i) => {
                context += `${i + 1}. ${d}\n`;
            });
            context += '\n';
        }

        if (task.errors.length > 0) {
            context += `### Previous Errors (AVOID REPEATING):\n`;
            task.errors.forEach((e, i) => {
                context += `${i + 1}. ❌ ${e}\n`;
            });
            context += '\n';
        }

        // Add recent handoffs
        const handoffs = taskEntries.filter(e => e.action === 'handoff');
        if (handoffs.length > 0) {
            context += `### Agent Handoffs:\n`;
            handoffs.forEach(h => {
                context += `- ${h.content}\n`;
            });
            context += '\n';
        }

        return context;
    }

    /**
     * Check if a decision has already been made
     */
    public hasDecision(taskId: string, decisionKeyword: string): boolean {
        const decisions = this.getDecisions(taskId);
        return decisions.some(d => d.toLowerCase().includes(decisionKeyword.toLowerCase()));
    }

    /**
     * Append entry to the markdown file
     */
    private appendToFile(entry: MemoryEntry): void {
        const icon = {
            'decision': '✅',
            'error': '❌',
            'learning': '📚',
            'context': '📋',
            'handoff': '🔄',
            'task_start': '🆕',
            'task_complete': '✔️'
        }[entry.action] || '📝';

        const logLine = `| ${entry.timestamp.split('T')[1].split('.')[0]} | ${entry.agentType} | ${icon} ${entry.action} | ${entry.taskId} | ${entry.content.substring(0, 100)}${entry.content.length > 100 ? '...' : ''} |\n`;

        try {
            fs.appendFileSync(this.memoryFilePath, logLine);
        } catch (error) {
            console.error('Error appending to memory bank:', error);
        }
    }

    /**
     * Get the memory file path (for display purposes)
     */
    public getMemoryFilePath(): string {
        return this.memoryFilePath;
    }

    /**
     * Clear memory for a new session (optional)
     */
    public clearSession(): void {
        this.entries = [];
        this.tasks.clear();
        this.sessionId = `session_${Date.now()}`;
        this.initializeMemoryFile();
    }
}

// Singleton instance
let memoryBankInstance: MemoryBank | null = null;

export function getMemoryBank(workspaceRoot?: string): MemoryBank {
    if (!memoryBankInstance) {
        memoryBankInstance = new MemoryBank(workspaceRoot);
    }
    return memoryBankInstance;
}
