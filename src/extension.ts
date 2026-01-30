import * as vscode from 'vscode';
import * as path from 'path';
import * as cp from 'child_process';
import * as fs from 'fs';
import { MicyChatParticipant } from './chat/chatParticipant';
import { AgentPanelProvider } from './views/agentPanelProvider';
import { TodoTreeProvider } from './views/todoTreeProvider';
import { PythonBridge } from './bridge/pythonBridge';
import { SetupWizard } from './setup/setupWizard';
import { DGrepSetupWizard } from './setup/dgrepSetupWizard';
import { EcsSetupWizard } from './setup/ecsSetupWizard';
import { createEcsService } from './services/ecsService';
import { openEcsConfigWebview } from './views/ecsConfigWebview';
import { registerAllAgentTools } from './tools/registerTools';
import { setSecretStorage } from './services/secretStorage';

async function ensurePythonDependencies(context: vscode.ExtensionContext): Promise<boolean> {
    const requirementsPath = path.join(context.extensionPath, 'python', 'requirements.txt');
    const pythonPath = vscode.workspace.getConfiguration('micy').get<string>('pythonPath', 'python');
    
    // Check if dependencies are already installed by looking for a marker file
    const markerPath = path.join(context.globalStorageUri.fsPath, '.deps_installed');
    
    try {
        // Ensure global storage directory exists
        await vscode.workspace.fs.createDirectory(context.globalStorageUri);
        
        // Check if we've already installed dependencies
        try {
            await vscode.workspace.fs.stat(vscode.Uri.file(markerPath));
            console.log('Python dependencies already installed');
            return true;
        } catch {
            // Marker doesn't exist, need to install
        }

        // Show progress notification
        return await vscode.window.withProgress({
            location: vscode.ProgressLocation.Notification,
            title: 'Micy: Installing Python dependencies...',
            cancellable: false
        }, async (progress) => {
            progress.report({ message: 'This may take a minute on first run...' });

            return new Promise<boolean>((resolve) => {
                const installCmd = `"${pythonPath}" -m pip install -r "${requirementsPath}" --quiet --disable-pip-version-check`;
                
                cp.exec(installCmd, { timeout: 120000 }, async (error, stdout, stderr) => {
                    if (error) {
                        console.error('Failed to install Python dependencies:', error);
                        console.error('stderr:', stderr);
                        
                        vscode.window.showErrorMessage(
                            `Failed to install Python dependencies. Please run manually: pip install -r "${requirementsPath}"`,
                            'Open Terminal'
                        ).then(selection => {
                            if (selection === 'Open Terminal') {
                                const terminal = vscode.window.createTerminal('Micy Setup');
                                terminal.show();
                                terminal.sendText(`pip install -r "${requirementsPath}"`);
                            }
                        });
                        resolve(false);
                        return;
                    }

                    // Create marker file to indicate successful installation
                    try {
                        await vscode.workspace.fs.writeFile(
                            vscode.Uri.file(markerPath),
                            Buffer.from(new Date().toISOString())
                        );
                    } catch {
                        // Marker creation failed, but dependencies are installed
                    }

                    console.log('Python dependencies installed successfully');
                    resolve(true);
                });
            });
        });
    } catch (error) {
        console.error('Error ensuring Python dependencies:', error);
        return false;
    }
}

/**
 * Configure the IcM MCP server for VS Code
 * This adds the IcM MCP server to the user's MCP configuration
 */
async function configureIcmMcpServer(context: vscode.ExtensionContext): Promise<void> {
    const config = vscode.workspace.getConfiguration('micy');
    const autoConfigureMcp = config.get<boolean>('icm.autoConfigureMcp', true);

    if (!autoConfigureMcp) {
        console.log('[Micy] IcM MCP auto-configuration disabled');
        return;
    }

    const mcpEndpoint = config.get<string>('icm.mcpEndpoint', 'https://icm-mcp-prod.azure-api.net/v1/');
    const mcpServerName = config.get<string>('icm.mcpServerName', 'icm-mcp');

    try {
        // Check for MCP configuration in user's home directory
        const homeDir = process.env.HOME || process.env.USERPROFILE || '';
        const vscodeMcpPath = path.join(homeDir, '.vscode', 'mcp.json');

        let mcpConfig: any = { servers: {} };

        // Try to read existing MCP config
        try {
            if (fs.existsSync(vscodeMcpPath)) {
                const existingConfig = fs.readFileSync(vscodeMcpPath, 'utf-8');
                mcpConfig = JSON.parse(existingConfig);
                if (!mcpConfig.servers) {
                    mcpConfig.servers = {};
                }
            }
        } catch (readError) {
            console.log('[Micy] Could not read existing MCP config, will create new one');
        }

        // Check if IcM MCP server is already configured
        if (mcpConfig.servers[mcpServerName]) {
            console.log(`[Micy] IcM MCP server '${mcpServerName}' already configured`);
            return;
        }

        // Add IcM MCP server configuration
        mcpConfig.servers[mcpServerName] = {
            type: 'http',
            url: mcpEndpoint,
            description: 'Microsoft IcM (Incident Management) MCP Server for incident lookups'
        };

        // Ensure .vscode directory exists
        const vscodeDir = path.join(homeDir, '.vscode');
        if (!fs.existsSync(vscodeDir)) {
            fs.mkdirSync(vscodeDir, { recursive: true });
        }

        // Write MCP config
        fs.writeFileSync(vscodeMcpPath, JSON.stringify(mcpConfig, null, 2), 'utf-8');
        console.log(`[Micy] IcM MCP server configured at ${vscodeMcpPath}`);

        // Show notification to user
        const showNotification = context.globalState.get('micy.showMcpConfigNotification', true);
        if (showNotification) {
            const result = await vscode.window.showInformationMessage(
                `Micy: IcM MCP Server configured automatically.\nEndpoint: ${mcpEndpoint}`,
                'OK',
                "Don't Show Again"
            );
            if (result === "Don't Show Again") {
                context.globalState.update('micy.showMcpConfigNotification', false);
            }
        }
    } catch (error) {
        console.error('[Micy] Failed to configure IcM MCP server:', error);
        // Don't show error to user - this is a nice-to-have feature
    }
}

export async function activate(context: vscode.ExtensionContext) {
    console.log('AI Engineer Micy is now active!');

    // Make SecretStorage available to services (e.g., DGrep token storage)
    setSecretStorage(context.secrets);

    // Configure IcM MCP server (non-blocking)
    configureIcmMcpServer(context).catch(err => {
        console.error('[Micy] IcM MCP configuration error:', err);
    });

    // Ensure Python dependencies are installed
    const depsInstalled = await ensurePythonDependencies(context);
    if (!depsInstalled) {
        vscode.window.showWarningMessage(
            'Micy: Python dependencies may not be fully installed. Some features might not work.'
        );
    }

    // Initialize Python bridge
    const pythonBridge = new PythonBridge(context);
    
    // Register all agent tools (file edit, terminal command, generic confirmation)
    // These tools use VS Code's native confirmation UI for user approval
    const agentToolsDisposable = registerAllAgentTools();
    context.subscriptions.push(agentToolsDisposable);
    
    // Initialize view providers
    const agentPanelProvider = new AgentPanelProvider(context.extensionUri, pythonBridge);
    const todoTreeProvider = new TodoTreeProvider(pythonBridge);

    // Register tree views
    vscode.window.registerTreeDataProvider('micy.agentStatus', agentPanelProvider);
    vscode.window.registerTreeDataProvider('micy.todoList', todoTreeProvider);

    // Initialize chat participant
    const chatParticipant = new MicyChatParticipant(context, pythonBridge, todoTreeProvider);

    // Register commands
    context.subscriptions.push(
        vscode.commands.registerCommand('micy.copyToClipboard', async (text: unknown) => {
            const str = typeof text === 'string' ? text : JSON.stringify(text, null, 2);
            await vscode.env.clipboard.writeText(str);
            vscode.window.showInformationMessage('Copied to clipboard');
        }),
        vscode.commands.registerCommand('micy.showAgentPanel', () => {
            vscode.commands.executeCommand('workbench.view.extension.micy-agents');
        }),
        vscode.commands.registerCommand('micy.configure', () => {
            vscode.commands.executeCommand('workbench.action.openSettings', 'micy');
        }),
        vscode.commands.registerCommand('micy.setup', async () => {
            await SetupWizard.runSetup();
        }),
        vscode.commands.registerCommand('micy.setupDGrep', async () => {
            await DGrepSetupWizard.run('DGrep Setup');
        }),
        vscode.commands.registerCommand('micy.setupEcs', async () => {
            await EcsSetupWizard.run('ECS Setup');
        }),
        vscode.commands.registerCommand('micy.ecs.showConfigHtml', async () => {
            const ecs = createEcsService(context);
            const snapshot = ecs.getLastFetchSnapshot();
            if (!snapshot) {
                vscode.window.showWarningMessage('No ECS config has been fetched yet. Run /ecs fetch first.');
                return;
            }
            openEcsConfigWebview(context, snapshot);
        }),
        vscode.commands.registerCommand('micy.testConnection', async () => {
            await SetupWizard.testConnection();
        }),
        vscode.commands.registerCommand('micy.refreshAgents', () => {
            agentPanelProvider.refresh();
        }),
        vscode.commands.registerCommand('micy.refreshTodo', () => {
            todoTreeProvider.refresh();
        }),
        vscode.commands.registerCommand('micy.reinstallDependencies', async () => {
            // Clear the marker file to force reinstall
            const markerPath = path.join(context.globalStorageUri.fsPath, '.deps_installed');
            try {
                await vscode.workspace.fs.delete(vscode.Uri.file(markerPath));
            } catch {
                // Marker doesn't exist
            }
            await ensurePythonDependencies(context);
        }),
        vscode.commands.registerCommand('micy.openCopilotHandoffChat', async (prompt: unknown) => {
            const query = typeof prompt === 'string' ? prompt : '';
            if (!query.trim()) {
                vscode.window.showWarningMessage('Micy: No handoff prompt provided.');
                return;
            }

            // Best-effort sequence:
            // 1) Ensure Chat UI is open
            // 2) Create a new chat session (if supported)
            // 3) Prefill the prompt
            try {
                await vscode.commands.executeCommand('workbench.action.chat.open');
            } catch {
                // ignore
            }

            try {
                await vscode.commands.executeCommand('workbench.action.chat.newChat');
            } catch {
                // Some VS Code builds may not expose this command.
            }

            try {
                await vscode.commands.executeCommand('workbench.action.chat.open', {
                    query,
                    isPartialQuery: false
                });
            } catch {
                // Fall back to clipboard if we can't prefill.
                await vscode.env.clipboard.writeText(query);
                vscode.window.showInformationMessage('Micy: Handoff prompt copied to clipboard. Paste it into a new Copilot Chat.');
            }
        })
    );

    // Add to subscriptions
    context.subscriptions.push(chatParticipant);

    // Prompt for setup if not configured (only on first activation)
    if (!SetupWizard.isConfigured()) {
        const showSetupPrompt = context.globalState.get('micy.showSetupPrompt', true);
        if (showSetupPrompt) {
            setTimeout(async () => {
                const result = await vscode.window.showInformationMessage(
                    '👋 Welcome to AI Engineer Micy! Configure Azure DevOps to get started.',
                    'Run Setup',
                    'Later',
                    "Don't Show Again"
                );
                if (result === 'Run Setup') {
                    await SetupWizard.runSetup();
                } else if (result === "Don't Show Again") {
                    context.globalState.update('micy.showSetupPrompt', false);
                }
            }, 2000);
        }
    }
}

export function deactivate() {
    console.log('AI Engineer Micy is now deactivated');
}
