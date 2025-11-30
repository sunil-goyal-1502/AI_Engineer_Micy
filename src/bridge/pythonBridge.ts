import * as vscode from 'vscode';
import * as path from 'path';
import { spawn, ChildProcess } from 'child_process';

export interface AgentResult {
    status: 'success' | 'error' | 'in-progress';
    todoList?: TodoItem[];
    suggestedFix?: string;
    language?: string;
    comments?: ReviewComment[];
    plan?: TaskPlan;
    message?: string;
}

export interface TodoItem {
    id: string;
    title: string;
    description: string;
    status: 'pending' | 'in-progress' | 'completed' | 'failed';
    agent: string;
}

export interface ReviewComment {
    file: string;
    line: number;
    comment: string;
    severity: 'info' | 'warning' | 'error';
}

export interface TaskPlan {
    steps: TaskStep[];
    estimatedTime: string;
}

export interface TaskStep {
    id: string;
    description: string;
    agent: string;
    dependencies: string[];
}

export class PythonBridge {
    private extensionPath: string;
    private pythonPath: string;
    private pythonProcess: ChildProcess | null = null;

    constructor(context: vscode.ExtensionContext) {
        this.extensionPath = context.extensionPath;
        this.pythonPath = vscode.workspace.getConfiguration('micy').get('pythonPath', 'python');
    }

    private getConfig() {
        const config = vscode.workspace.getConfiguration('micy');
        return {
            adoOrganization: config.get<string>('adoOrganization', ''),
            adoProject: config.get<string>('adoProject', ''),
            adoPat: config.get<string>('adoPat', '')
        };
    }

    async analyzeBug(bugId: string, onUpdate: (message: string) => void): Promise<AgentResult> {
        return this.runPythonAgent('bug_fixer', {
            action: 'analyze_bug',
            bugId: bugId,
            ...this.getConfig()
        }, onUpdate);
    }

    async reviewPR(prUrl: string, onUpdate: (message: string) => void): Promise<AgentResult> {
        return this.runPythonAgent('code_reviewer', {
            action: 'review_pr',
            prUrl: prUrl,
            ...this.getConfig()
        }, onUpdate);
    }

    async planTask(taskDescription: string, onUpdate: (message: string) => void): Promise<AgentResult> {
        // Get workspace context
        const workspaceFolders = vscode.workspace.workspaceFolders;
        const workspacePath = workspaceFolders?.[0]?.uri.fsPath || '';

        return this.runPythonAgent('orchestrator', {
            action: 'plan_task',
            taskDescription: taskDescription,
            workspacePath: workspacePath,
            ...this.getConfig()
        }, onUpdate);
    }

    async getAgentStatus(): Promise<{ name: string; status: string; currentTask?: string }[]> {
        try {
            const result = await this.runPythonScript('get_agent_status', {});
            return result.agents || [];
        } catch {
            return [
                { name: 'Orchestrator', status: 'idle' },
                { name: 'Bug Fixer', status: 'idle' },
                { name: 'Code Reviewer', status: 'idle' },
                { name: 'Task Planner', status: 'idle' }
            ];
        }
    }

    private async runPythonAgent(
        agentName: string,
        params: Record<string, unknown>,
        onUpdate: (message: string) => void
    ): Promise<AgentResult> {
        return new Promise((resolve, reject) => {
            const scriptPath = path.join(this.extensionPath, 'python', 'main.py');
            
            const args = [
                scriptPath,
                '--agent', agentName,
                '--params', JSON.stringify(params)
            ];

            const childProcess = spawn(this.pythonPath, args, {
                cwd: this.extensionPath,
                env: { ...process.env, PYTHONIOENCODING: 'utf-8' }
            });

            let stdout = '';
            let stderr = '';

            childProcess.stdout?.on('data', (data) => {
                const text = data.toString();
                stdout += text;
                
                // Parse streaming updates
                const lines = text.split('\n');
                for (const line of lines) {
                    if (line.startsWith('UPDATE:')) {
                        onUpdate(line.substring(7).trim() + '\n');
                    }
                }
            });

            childProcess.stderr?.on('data', (data) => {
                stderr += data.toString();
            });

            childProcess.on('close', (code: number | null) => {
                if (code === 0) {
                    try {
                        // Find the JSON result in stdout
                        const resultMatch = stdout.match(/RESULT:(.*)/s);
                        if (resultMatch) {
                            const result = JSON.parse(resultMatch[1].trim());
                            resolve(result);
                        } else {
                            resolve({ status: 'success', message: stdout });
                        }
                    } catch {
                        resolve({ status: 'success', message: stdout });
                    }
                } else {
                    reject(new Error(stderr || `Process exited with code ${code}`));
                }
            });

            childProcess.on('error', (err: Error) => {
                reject(err);
            });
        });
    }

    private async runPythonScript(action: string, params: Record<string, unknown>): Promise<any> {
        return new Promise((resolve, reject) => {
            const scriptPath = path.join(this.extensionPath, 'python', 'main.py');
            
            const args = [
                scriptPath,
                '--action', action,
                '--params', JSON.stringify(params)
            ];

            const childProcess = spawn(this.pythonPath, args, {
                cwd: this.extensionPath
            });

            let stdout = '';
            let stderr = '';

            childProcess.stdout?.on('data', (data) => {
                stdout += data.toString();
            });

            childProcess.stderr?.on('data', (data) => {
                stderr += data.toString();
            });

            childProcess.on('close', (code: number | null) => {
                if (code === 0) {
                    try {
                        resolve(JSON.parse(stdout));
                    } catch {
                        resolve({ result: stdout });
                    }
                } else {
                    reject(new Error(stderr || `Process exited with code ${code}`));
                }
            });
        });
    }
}
