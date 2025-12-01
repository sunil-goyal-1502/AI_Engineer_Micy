/**
 * Agent Registry and Factory
 * 
 * Manages the registration and retrieval of agents in the multi-agent system.
 * Provides a central point for agent lookup and capability matching.
 */

import { BaseAgent } from './baseAgent';
import { OrchestratorAgent, AgentRegistry } from './orchestratorAgent';
import { AnalyzerAgent } from './analyzerAgent';
import { CoderAgent } from './coderAgent';
import { ReviewerAgent } from './reviewerAgent';
import { PlannerAgent } from './plannerAgent';
import { AgentCapability } from './types';

/**
 * Default implementation of the Agent Registry
 */
export class DefaultAgentRegistry implements AgentRegistry {
    private agents: Map<string, BaseAgent> = new Map();
    private capabilityIndex: Map<AgentCapability, BaseAgent[]> = new Map();

    /**
     * Register an agent with the registry
     */
    registerAgent(agent: BaseAgent): void {
        this.agents.set(agent.id, agent);

        // Index by capabilities
        for (const cap of agent.capabilities) {
            const existing = this.capabilityIndex.get(cap) || [];
            existing.push(agent);
            this.capabilityIndex.set(cap, existing);
        }
    }

    /**
     * Get an agent by ID
     */
    getAgent(agentId: string): BaseAgent | undefined {
        return this.agents.get(agentId);
    }

    /**
     * Get all agents with a specific capability
     */
    getAgentsByCapability(capability: AgentCapability): BaseAgent[] {
        return this.capabilityIndex.get(capability) || [];
    }

    /**
     * Get all registered agents
     */
    getAllAgents(): BaseAgent[] {
        return Array.from(this.agents.values());
    }

    /**
     * Check if an agent is registered
     */
    hasAgent(agentId: string): boolean {
        return this.agents.has(agentId);
    }

    /**
     * Get the count of registered agents
     */
    get count(): number {
        return this.agents.size;
    }
}

/**
 * Agent System - Factory and Manager for the multi-agent workflow
 */
export class AgentSystem {
    private registry: DefaultAgentRegistry;
    private orchestrator: OrchestratorAgent;
    private workspaceFolder?: string;
    private initialized: boolean = false;

    constructor(workspaceFolder?: string) {
        this.workspaceFolder = workspaceFolder;
        this.registry = new DefaultAgentRegistry();
        this.orchestrator = new OrchestratorAgent(workspaceFolder);
    }

    /**
     * Initialize the agent system with all agents
     */
    initialize(): void {
        if (this.initialized) {
            return;
        }

        // Create and register all agents
        const analyzer = new AnalyzerAgent(this.workspaceFolder);
        const coder = new CoderAgent(this.workspaceFolder);
        const reviewer = new ReviewerAgent(this.workspaceFolder);
        const planner = new PlannerAgent(this.workspaceFolder);

        this.registry.registerAgent(analyzer);
        this.registry.registerAgent(coder);
        this.registry.registerAgent(reviewer);
        this.registry.registerAgent(planner);
        this.registry.registerAgent(this.orchestrator);

        // Wire up the orchestrator with the registry
        this.orchestrator.setAgentRegistry(this.registry);

        this.initialized = true;
    }

    /**
     * Get the orchestrator agent for coordinating workflows
     */
    getOrchestrator(): OrchestratorAgent {
        this.ensureInitialized();
        return this.orchestrator;
    }

    /**
     * Get the agent registry
     */
    getRegistry(): DefaultAgentRegistry {
        this.ensureInitialized();
        return this.registry;
    }

    /**
     * Get a specific agent by ID
     */
    getAgent(agentId: string): BaseAgent | undefined {
        this.ensureInitialized();
        return this.registry.getAgent(agentId);
    }

    /**
     * Get the analyzer agent
     */
    getAnalyzer(): BaseAgent | undefined {
        return this.getAgent('analyzer');
    }

    /**
     * Get the coder agent
     */
    getCoder(): BaseAgent | undefined {
        return this.getAgent('coder');
    }

    /**
     * Get the reviewer agent
     */
    getReviewer(): BaseAgent | undefined {
        return this.getAgent('reviewer');
    }

    /**
     * Get the planner agent
     */
    getPlanner(): BaseAgent | undefined {
        return this.getAgent('planner');
    }

    /**
     * Find the best agent for a given set of capabilities
     */
    findAgentForCapabilities(capabilities: AgentCapability[]): BaseAgent | undefined {
        this.ensureInitialized();

        // Find agents that have all required capabilities
        const allAgents = this.registry.getAllAgents();
        const capable = allAgents.filter(agent => 
            capabilities.every(cap => agent.hasCapability(cap))
        );

        return capable[0];
    }

    /**
     * Get a summary of the agent system
     */
    getSummary(): string {
        this.ensureInitialized();
        
        const agents = this.registry.getAllAgents();
        let summary = `## Agent System Summary\n\n`;
        summary += `**Total Agents:** ${agents.length}\n\n`;
        summary += `| Agent | Capabilities |\n`;
        summary += `|-------|-------------|\n`;
        
        for (const agent of agents) {
            summary += `| ${agent.name} | ${agent.capabilities.join(', ')} |\n`;
        }

        return summary;
    }

    private ensureInitialized(): void {
        if (!this.initialized) {
            this.initialize();
        }
    }
}

/**
 * Create and initialize an agent system for a workspace
 */
export function createAgentSystem(workspaceFolder?: string): AgentSystem {
    const system = new AgentSystem(workspaceFolder);
    system.initialize();
    return system;
}
