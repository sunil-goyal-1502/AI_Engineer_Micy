/**
 * Terminal Command Tool with Native VS Code Confirmation UI
 * 
 * This tool allows agents to run terminal commands with user confirmation.
 * The user sees a native VS Code dialog showing:
 * - The command that will be executed
 * - The working directory
 * - A description of what the command does
 * 
 * The user can click "Continue" to allow or "Cancel" to deny.
 */

import * as vscode from 'vscode';
import * as cp from 'child_process';

export interface TerminalCommandInput {
    /** The command to execute */
    command: string;
    /** Working directory (optional, defaults to workspace root) */
    cwd?: string;
    /** Description of what the command does */
    description: string;
    /** Whether to show the terminal to user */
    showTerminal?: boolean;
    /** Timeout in milliseconds (default: 60000) */
    timeout?: number;
}

export interface TerminalCommandResult {
    success: boolean;
    stdout?: string;
    stderr?: string;
    exitCode?: number;
    error?: string;
}

/**
 * Language Model Tool for running terminal commands with confirmation
 */
class TerminalCommandTool implements vscode.LanguageModelTool<TerminalCommandInput> {
    
    /**
     * Prepare the tool invocation - returns confirmation dialog
     */
    async prepareInvocation(
        options: vscode.LanguageModelToolInvocationPrepareOptions<TerminalCommandInput>,
        _token: vscode.CancellationToken
    ): Promise<vscode.PreparedToolInvocation> {
        
        const input = options.input;
        const cwd = input.cwd || vscode.workspace.workspaceFolders?.[0]?.uri.fsPath || '.';
        
        // Create a preview of what will be executed
        const preview = new vscode.MarkdownString();
        preview.appendMarkdown(`### 🖥️ Terminal Command\n\n`);
        preview.appendMarkdown(`**Description:** ${input.description}\n\n`);
        preview.appendMarkdown(`**Command:**\n`);
        preview.appendCodeblock(input.command, 'shell');
        preview.appendMarkdown(`\n**Working Directory:** \`${cwd}\`\n`);
        
        if (input.showTerminal) {
            preview.appendMarkdown(`\n*This will open a terminal window.*\n`);
        }
        
        return {
            confirmationMessages: {
                title: '🖥️ Run Terminal Command?',
                message: preview
            }
        };
    }
    
    /**
     * Execute the terminal command (only called after user confirms)
     */
    async invoke(
        options: vscode.LanguageModelToolInvocationOptions<TerminalCommandInput>,
        token: vscode.CancellationToken
    ): Promise<vscode.LanguageModelToolResult> {
        
        const input = options.input;
        const cwd = input.cwd || vscode.workspace.workspaceFolders?.[0]?.uri.fsPath || '.';
        const timeout = input.timeout || 60000;
        
        try {
            if (input.showTerminal) {
                // Run in visible terminal
                const terminal = vscode.window.createTerminal({
                    name: `Micy: ${input.description}`,
                    cwd: cwd
                });
                terminal.show();
                terminal.sendText(input.command);
                
                return new vscode.LanguageModelToolResult([
                    new vscode.LanguageModelTextPart(JSON.stringify({
                        success: true,
                        message: 'Command sent to terminal. Check the terminal for output.',
                        terminalMode: true
                    }))
                ]);
            }
            
            // Run silently and capture output
            const result = await new Promise<TerminalCommandResult>((resolve) => {
                const process = cp.exec(input.command, {
                    cwd: cwd,
                    timeout: timeout,
                    maxBuffer: 1024 * 1024 * 5 // 5MB buffer
                }, (error, stdout, stderr) => {
                    if (error) {
                        resolve({
                            success: false,
                            stdout: stdout,
                            stderr: stderr,
                            exitCode: error.code,
                            error: error.message
                        });
                    } else {
                        resolve({
                            success: true,
                            stdout: stdout,
                            stderr: stderr,
                            exitCode: 0
                        });
                    }
                });
                
                // Handle cancellation
                token.onCancellationRequested(() => {
                    process.kill();
                    resolve({
                        success: false,
                        error: 'Command cancelled by user'
                    });
                });
            });
            
            return new vscode.LanguageModelToolResult([
                new vscode.LanguageModelTextPart(JSON.stringify(result))
            ]);
            
        } catch (error) {
            const errorMsg = error instanceof Error ? error.message : String(error);
            return new vscode.LanguageModelToolResult([
                new vscode.LanguageModelTextPart(JSON.stringify({
                    success: false,
                    error: errorMsg
                }))
            ]);
        }
    }
}

/**
 * Register the terminal command tool with VS Code
 */
export function registerTerminalCommandTool(): vscode.Disposable {
    return vscode.lm.registerTool('micy_runCommand', new TerminalCommandTool());
}

/**
 * Helper to invoke the terminal command tool programmatically with confirmation
 */
export async function invokeTerminalCommandWithConfirmation(
    input: TerminalCommandInput,
    toolInvocationToken: vscode.ChatParticipantToolToken | undefined,
    cancellationToken: vscode.CancellationToken
): Promise<TerminalCommandResult> {
    
    if (!toolInvocationToken) {
        // No token - can't show confirmation, run directly with user consent
        console.warn('No toolInvocationToken - running command without native confirmation');
        return runCommandDirectly(input, cancellationToken);
    }
    
    try {
        // Use VS Code's tool invocation which triggers the confirmation UI
        const result = await vscode.lm.invokeTool('micy_runCommand', {
            input: input,
            toolInvocationToken: toolInvocationToken
        }, cancellationToken);
        
        // Parse the result from tool content
        for (const part of result.content) {
            if (part instanceof vscode.LanguageModelTextPart) {
                try {
                    return JSON.parse(part.value) as TerminalCommandResult;
                } catch {
                    // Continue
                }
            }
        }
        
        return { success: false, error: 'No result from tool' };
        
    } catch (error) {
        const errorMsg = error instanceof Error ? error.message : String(error);
        
        // Check if user denied
        if (errorMsg.includes('denied') || errorMsg.includes('cancelled') || errorMsg.includes('User')) {
            return {
                success: false,
                error: 'User denied'
            };
        }
        
        return {
            success: false,
            error: errorMsg
        };
    }
}

/**
 * Run command directly (fallback when no token available)
 */
async function runCommandDirectly(
    input: TerminalCommandInput,
    token: vscode.CancellationToken
): Promise<TerminalCommandResult> {
    
    const cwd = input.cwd || vscode.workspace.workspaceFolders?.[0]?.uri.fsPath || '.';
    const timeout = input.timeout || 60000;
    
    // Ask user for confirmation via dialog
    const choice = await vscode.window.showWarningMessage(
        `Run command: ${input.command}`,
        { modal: true, detail: input.description },
        'Run',
        'Cancel'
    );
    
    if (choice !== 'Run') {
        return { success: false, error: 'User denied' };
    }
    
    return new Promise<TerminalCommandResult>((resolve) => {
        const process = cp.exec(input.command, {
            cwd: cwd,
            timeout: timeout,
            maxBuffer: 1024 * 1024 * 5
        }, (error, stdout, stderr) => {
            if (error) {
                resolve({
                    success: false,
                    stdout: stdout,
                    stderr: stderr,
                    exitCode: error.code,
                    error: error.message
                });
            } else {
                resolve({
                    success: true,
                    stdout: stdout,
                    stderr: stderr,
                    exitCode: 0
                });
            }
        });
        
        token.onCancellationRequested(() => {
            process.kill();
            resolve({ success: false, error: 'Cancelled' });
        });
    });
}
