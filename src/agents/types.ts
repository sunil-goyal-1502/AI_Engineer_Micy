/**
 * Agent Types and Interfaces for Multi-Agent System
 * 
 * This module defines the core types used by all agents in the system.
 * Agents work together through task decomposition and handoffs,
 * sharing context through the MemoryBank.
 */

import * as vscode from 'vscode';

/**
 * Represents the capability of an agent
 */
export type AgentCapability = 
    | 'analyze'      // Can analyze code/requirements
    | 'code'         // Can write/modify code
    | 'review'       // Can review code changes
    | 'test'         // Can write/run tests
    | 'plan'         // Can create action plans
    | 'research'     // Can research documentation/APIs
    | 'orchestrate'; // Can coordinate other agents

/**
 * Status of a task
 */
export type TaskStatus = 
    | 'pending'
    | 'in-progress'
    | 'blocked'
    | 'completed'
    | 'failed';

/**
 * Priority level for tasks
 */
export type TaskPriority = 'low' | 'medium' | 'high' | 'critical';

/**
 * Represents a task that can be assigned to an agent
 */
export interface AgentTask {
    id: string;
    title: string;
    description: string;
    status: TaskStatus;
    priority: TaskPriority;
    assignedAgent?: string;
    parentTaskId?: string;
    subtasks?: string[];
    dependencies?: string[];
    requiredCapabilities: AgentCapability[];
    context?: TaskContext;
    result?: TaskResult;
    createdAt: Date;
    startedAt?: Date;
    completedAt?: Date;
}

/**
 * Context information passed to an agent for a task
 */
export interface TaskContext {
    // Bug-related context
    bugId?: string;
    bugDetails?: {
        title: string;
        description: string;
        reproSteps?: string;
        stackTrace?: string;
        severity?: string;
        area?: string;
    };
    
    // Code-related context
    relevantFiles?: string[];
    codeSnippets?: { file: string; content: string; startLine?: number }[];
    
    // PR-related context
    prUrl?: string;
    prChanges?: { file: string; diff: string }[];
    
    // ADO-related context
    adoOrg?: string;
    adoProject?: string;
    adoRepo?: string;
    adoPat?: string;
    
    // General context
    workspaceFolder?: string;
    userQuery?: string;
    previousDecisions?: string[];
    constraints?: string[];
    
    // Custom metadata
    metadata?: Record<string, any>;
}

/**
 * Result of a task execution
 */
export interface TaskResult {
    success: boolean;
    output?: string;
    errors?: string[];
    warnings?: string[];
    artifacts?: TaskArtifact[];
    nextSteps?: string[];
    handoffTo?: string;
    handoffContext?: TaskContext;
}

/**
 * An artifact produced by a task
 */
export interface TaskArtifact {
    type: 'code' | 'file' | 'analysis' | 'plan' | 'review' | 'test';
    name: string;
    content: string;
    filePath?: string;
}

/**
 * Represents a handoff between agents
 */
export interface AgentHandoff {
    id: string;
    fromAgent: string;
    toAgent: string;
    taskId: string;
    reason: string;
    context: TaskContext;
    timestamp: Date;
}

/**
 * Configuration for an agent
 */
export interface AgentConfig {
    id: string;
    name: string;
    description: string;
    capabilities: AgentCapability[];
    maxConcurrentTasks?: number;
    timeout?: number; // in milliseconds
}

/**
 * Interface for progress reporting during task execution
 */
export interface TaskProgress {
    taskId: string;
    agentId: string;
    message: string;
    percentage?: number;
    currentStep?: string;
    totalSteps?: number;
}

/**
 * Interface for the VS Code chat stream used for output
 */
export interface ChatOutputStream {
    progress(message: string): void;
    markdown(content: string): Thenable<void>;
    anchor(uri: vscode.Uri, label?: string): Thenable<void>;
    button(command: vscode.Command): Thenable<void>;
}

/**
 * Agent execution context passed to agents during task execution
 */
export interface AgentExecutionContext {
    task: AgentTask;
    stream: ChatOutputStream;
    token: vscode.CancellationToken;
    model: vscode.LanguageModelChat;
    workspaceFolder?: string;
}

/**
 * Generates a unique ID for tasks and handoffs
 */
export function generateId(): string {
    return `${Date.now()}-${Math.random().toString(36).substr(2, 9)}`;
}

/**
 * Creates a new task with default values
 */
export function createTask(
    title: string,
    description: string,
    requiredCapabilities: AgentCapability[],
    options?: Partial<AgentTask>
): AgentTask {
    return {
        id: generateId(),
        title,
        description,
        status: 'pending',
        priority: 'medium',
        requiredCapabilities,
        createdAt: new Date(),
        ...options
    };
}
