import * as vscode from 'vscode';
import { PythonBridge } from '../bridge/pythonBridge';

interface AgentStatusItem extends vscode.TreeItem {
    agentName: string;
    status: string;
}

export class AgentPanelProvider implements vscode.TreeDataProvider<AgentStatusItem> {
    private _onDidChangeTreeData: vscode.EventEmitter<AgentStatusItem | undefined | null | void> = new vscode.EventEmitter<AgentStatusItem | undefined | null | void>();
    readonly onDidChangeTreeData: vscode.Event<AgentStatusItem | undefined | null | void> = this._onDidChangeTreeData.event;

    private agents: { name: string; status: string; currentTask?: string }[] = [
        { name: 'Orchestrator', status: 'idle' },
        { name: 'Bug Fixer', status: 'idle' },
        { name: 'Code Reviewer', status: 'idle' },
        { name: 'Task Planner', status: 'idle' }
    ];

    constructor(
        private extensionUri: vscode.Uri,
        private pythonBridge: PythonBridge
    ) {
        this.refreshAgentStatus();
    }

    refresh(): void {
        this.refreshAgentStatus();
        this._onDidChangeTreeData.fire();
    }

    private async refreshAgentStatus(): Promise<void> {
        try {
            this.agents = await this.pythonBridge.getAgentStatus();
        } catch {
            // Keep default status on error
        }
    }

    updateAgentStatus(agentName: string, status: string, currentTask?: string): void {
        const agent = this.agents.find(a => a.name === agentName);
        if (agent) {
            agent.status = status;
            agent.currentTask = currentTask;
        }
        this._onDidChangeTreeData.fire();
    }

    getTreeItem(element: AgentStatusItem): vscode.TreeItem {
        return element;
    }

    getChildren(element?: AgentStatusItem): Thenable<AgentStatusItem[]> {
        if (element) {
            return Promise.resolve([]);
        }

        return Promise.resolve(
            this.agents.map(agent => {
                const item: AgentStatusItem = {
                    agentName: agent.name,
                    status: agent.status,
                    label: agent.name,
                    description: agent.status,
                    tooltip: agent.currentTask ? `Current: ${agent.currentTask}` : `Status: ${agent.status}`,
                    iconPath: this.getStatusIcon(agent.status),
                    collapsibleState: vscode.TreeItemCollapsibleState.None
                };
                return item;
            })
        );
    }

    private getStatusIcon(status: string): vscode.ThemeIcon {
        switch (status) {
            case 'working':
            case 'in-progress':
                return new vscode.ThemeIcon('sync~spin', new vscode.ThemeColor('charts.yellow'));
            case 'completed':
                return new vscode.ThemeIcon('check', new vscode.ThemeColor('charts.green'));
            case 'error':
                return new vscode.ThemeIcon('error', new vscode.ThemeColor('charts.red'));
            case 'idle':
            default:
                return new vscode.ThemeIcon('circle-outline', new vscode.ThemeColor('charts.foreground'));
        }
    }
}
