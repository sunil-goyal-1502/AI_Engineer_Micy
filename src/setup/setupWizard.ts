import * as vscode from 'vscode';

export interface ADOConfig {
    organization: string;
    project: string;
    pat: string;
    authMethod: 'pat' | 'microsoft';  // Authentication method
}

// Store the Microsoft auth session
let microsoftSession: vscode.AuthenticationSession | null = null;

export class SetupWizard {
    
    /**
     * Run the interactive setup wizard for ADO configuration
     */
    static async runSetup(): Promise<boolean> {
        const config = vscode.workspace.getConfiguration('micy');
        
        // Step 1: Welcome message
        const startSetup = await vscode.window.showInformationMessage(
            '🚀 Welcome to AI Engineer Micy Setup!\n\nThis wizard will help you configure Azure DevOps integration.',
            { modal: false },
            'Start Setup',
            'Cancel'
        );

        if (startSetup !== 'Start Setup') {
            return false;
        }

        // Step 2: Choose authentication method
        const authMethod = await vscode.window.showQuickPick(
            [
                {
                    label: '$(account) Sign in with Microsoft',
                    description: 'Use your organizational account (SSO)',
                    detail: 'Recommended - No PAT needed, automatic token refresh',
                    value: 'microsoft'
                },
                {
                    label: '$(key) Personal Access Token (PAT)',
                    description: 'Use a manually created PAT',
                    detail: 'Traditional method - requires token management',
                    value: 'pat'
                }
            ],
            {
                title: 'Step 1/3: Choose Authentication Method',
                placeHolder: 'How would you like to authenticate with Azure DevOps?'
            }
        );

        if (!authMethod) {
            vscode.window.showWarningMessage('Setup cancelled.');
            return false;
        }

        // Step 3: Get ADO Organization URL
        const currentOrg = config.get<string>('adoOrganization', '');
        const organization = await vscode.window.showInputBox({
            title: 'Step 2/3: Azure DevOps Organization',
            prompt: 'Enter your Azure DevOps organization URL',
            placeHolder: 'https://dev.azure.com/your-org or https://your-org.visualstudio.com',
            value: currentOrg,
            ignoreFocusOut: true,
            validateInput: (value) => {
                if (!value) {
                    return 'Organization URL is required';
                }
                if (!value.startsWith('https://')) {
                    return 'URL must start with https://';
                }
                return null;
            }
        });

        if (organization === undefined) {
            vscode.window.showWarningMessage('Setup cancelled.');
            return false;
        }

        // Step 4: Get ADO Project Name
        const currentProject = config.get<string>('adoProject', '');
        const project = await vscode.window.showInputBox({
            title: 'Step 3/3: Azure DevOps Project',
            prompt: 'Enter your Azure DevOps project name',
            placeHolder: 'MyProject',
            value: currentProject,
            ignoreFocusOut: true,
            validateInput: (value) => {
                if (!value) {
                    return 'Project name is required';
                }
                return null;
            }
        });

        if (project === undefined) {
            vscode.window.showWarningMessage('Setup cancelled.');
            return false;
        }

        // Handle authentication based on method
        if (authMethod.value === 'microsoft') {
            return await SetupWizard.setupMicrosoftAuth(organization, project);
        } else {
            return await SetupWizard.setupPATAuth(organization, project);
        }
    }

    /**
     * Setup Microsoft SSO authentication
     */
    static async setupMicrosoftAuth(organization: string, project: string): Promise<boolean> {
        const config = vscode.workspace.getConfiguration('micy');

        try {
            // Request Microsoft authentication
            // Scopes for Azure DevOps: https://docs.microsoft.com/en-us/azure/devops/integrate/get-started/authentication/oauth?view=azure-devops
            const session = await vscode.authentication.getSession(
                'microsoft',
                [
                    'https://app.vssps.visualstudio.com/user_impersonation',  // Azure DevOps user impersonation
                    'offline_access'  // For refresh tokens
                ],
                { createIfNone: true }
            );

            if (!session) {
                vscode.window.showErrorMessage('❌ Microsoft authentication was cancelled or failed.');
                return false;
            }

            // Store the session
            microsoftSession = session;

            // Save configuration
            await config.update('adoOrganization', organization, vscode.ConfigurationTarget.Global);
            await config.update('adoProject', project, vscode.ConfigurationTarget.Global);
            await config.update('adoAuthMethod', 'microsoft', vscode.ConfigurationTarget.Global);
            await config.update('adoPat', '', vscode.ConfigurationTarget.Global);  // Clear PAT if previously set

            // Test connection
            const testConnection = await vscode.window.showInformationMessage(
                `✅ Signed in as ${session.account.label}! Would you like to test the connection?`,
                { modal: false },
                'Test Connection',
                'Skip'
            );

            if (testConnection === 'Test Connection') {
                return await SetupWizard.testConnection();
            }

            vscode.window.showInformationMessage('🎉 Micy setup complete! You can now use @micy commands.');
            return true;

        } catch (error) {
            vscode.window.showErrorMessage(`❌ Authentication failed: ${error instanceof Error ? error.message : 'Unknown error'}`);
            return false;
        }
    }

    /**
     * Setup PAT authentication (original flow)
     */
    static async setupPATAuth(organization: string, project: string): Promise<boolean> {
        const config = vscode.workspace.getConfiguration('micy');

        // Show PAT guidance
        const patHelp = await vscode.window.showInformationMessage(
            '🔑 Next: Personal Access Token (PAT)\n\nA PAT is required for Micy to access Azure DevOps.',
            { modal: false },
            'I have a PAT',
            'How to create PAT?',
            'Cancel'
        );

        if (patHelp === 'Cancel' || patHelp === undefined) {
            vscode.window.showWarningMessage('Setup cancelled.');
            return false;
        }

        if (patHelp === 'How to create PAT?') {
            await SetupWizard.showPATGuide(organization);
        }

        // Get Personal Access Token
        const pat = await vscode.window.showInputBox({
            title: 'Personal Access Token (PAT)',
            prompt: 'Paste your Azure DevOps Personal Access Token',
            placeHolder: 'Enter your PAT (it will be stored securely)',
            password: true,
            ignoreFocusOut: true,
            validateInput: (value) => {
                if (!value) {
                    return 'PAT is required for authentication';
                }
                if (value.length < 20) {
                    return 'PAT seems too short. Please check your token.';
                }
                return null;
            }
        });

        if (pat === undefined) {
            vscode.window.showWarningMessage('Setup cancelled.');
            return false;
        }

        // Save configuration
        try {
            await config.update('adoOrganization', organization, vscode.ConfigurationTarget.Global);
            await config.update('adoProject', project, vscode.ConfigurationTarget.Global);
            await config.update('adoPat', pat, vscode.ConfigurationTarget.Global);
            await config.update('adoAuthMethod', 'pat', vscode.ConfigurationTarget.Global);

            // Test connection
            const testConnection = await vscode.window.showInformationMessage(
                '✅ Configuration saved! Would you like to test the connection?',
                { modal: false },
                'Test Connection',
                'Skip'
            );

            if (testConnection === 'Test Connection') {
                return await SetupWizard.testConnection();
            }

            vscode.window.showInformationMessage('🎉 Micy setup complete! You can now use @micy commands.');
            return true;

        } catch (error) {
            vscode.window.showErrorMessage(`Failed to save configuration: ${error}`);
            return false;
        }
    }

    /**
     * Show guide for creating a Personal Access Token
     */
    static async showPATGuide(organization: string): Promise<void> {
        const patUrl = organization.includes('visualstudio.com')
            ? `${organization}/_usersSettings/tokens`
            : `${organization}/_usersSettings/tokens`;

        // Create a detailed guide
        const guide = `
# How to Create a Personal Access Token (PAT)

## Step 1: Open Azure DevOps Token Settings
Click the button below to open your PAT settings page, or navigate manually:
- Go to Azure DevOps → User Settings (top right) → Personal Access Tokens

## Step 2: Create New Token
1. Click **"+ New Token"**
2. Give it a name like **"Micy VS Code Extension"**
3. Set **Organization** to your organization (or "All accessible organizations")
4. Set **Expiration** (recommend: 90 days or custom)

## Step 3: Select Scopes (Permissions)
Micy needs these minimum permissions:

| Scope | Permission | Why Needed |
|-------|------------|------------|
| **Work Items** | Read | To fetch bug details |
| **Code** | Read | To review PR code |
| **Pull Request Threads** | Read & Write | To add review comments |

### Quick Setup: Select "Custom defined" and check:
- ✅ Work Items → Read
- ✅ Code → Read  
- ✅ Pull Request Threads → Read & Write

## Step 4: Create & Copy
1. Click **"Create"**
2. **⚠️ IMPORTANT: Copy the token immediately!** You won't see it again.
3. Paste it in the next step of Micy setup

---
**Security Note:** Your PAT is stored locally in VS Code settings and is never shared.
`;

        // Show the guide in a new document
        const doc = await vscode.workspace.openTextDocument({
            content: guide,
            language: 'markdown'
        });
        await vscode.window.showTextDocument(doc, { preview: true, viewColumn: vscode.ViewColumn.Beside });

        // Also offer to open the ADO page directly
        const openBrowser = await vscode.window.showInformationMessage(
            '📖 PAT Guide opened. Would you like to open Azure DevOps to create your token?',
            { modal: false },
            'Open Azure DevOps',
            'Continue Setup'
        );

        if (openBrowser === 'Open Azure DevOps') {
            vscode.env.openExternal(vscode.Uri.parse(patUrl));
            
            // Wait for user to create PAT
            await vscode.window.showInformationMessage(
                '⏳ Create your PAT in Azure DevOps, then click Continue when ready.',
                { modal: false },
                'Continue'
            );
        }
    }

    /**
     * Test the ADO connection with current settings
     */
    static async testConnection(): Promise<boolean> {
        const config = vscode.workspace.getConfiguration('micy');
        const organization = config.get<string>('adoOrganization', '');
        const project = config.get<string>('adoProject', '');
        const authMethod = config.get<string>('adoAuthMethod', 'pat');
        const pat = config.get<string>('adoPat', '');

        if (!organization || !project) {
            vscode.window.showErrorMessage('Missing configuration. Please run setup first.');
            return false;
        }

        // Check authentication is configured
        if (authMethod === 'pat' && !pat) {
            vscode.window.showErrorMessage('PAT not configured. Please run setup first.');
            return false;
        }

        return vscode.window.withProgress({
            location: vscode.ProgressLocation.Notification,
            title: 'Testing Azure DevOps connection...',
            cancellable: false
        }, async () => {
            try {
                // Get authorization header based on auth method
                const authHeader = await SetupWizard.getAuthHeader();
                
                if (!authHeader) {
                    vscode.window.showErrorMessage('❌ Failed to get authentication. Please run setup again.');
                    return false;
                }

                // Test API call to get project info
                const response = await fetch(
                    `${organization}/_apis/projects/${project}?api-version=7.0`,
                    {
                        headers: {
                            'Authorization': authHeader,
                            'Content-Type': 'application/json'
                        }
                    }
                );

                if (response.ok) {
                    const data = await response.json() as { name: string };
                    vscode.window.showInformationMessage(
                        `✅ Connection successful! Connected to project: ${data.name}`
                    );
                    return true;
                } else if (response.status === 401) {
                    const authType = authMethod === 'microsoft' ? 'Microsoft account' : 'PAT';
                    vscode.window.showErrorMessage(
                        `❌ Authentication failed. Please check your ${authType} has the correct permissions.`
                    );
                    return false;
                } else if (response.status === 404) {
                    vscode.window.showErrorMessage(
                        '❌ Project not found. Please check your organization URL and project name.'
                    );
                    return false;
                } else {
                    vscode.window.showErrorMessage(
                        `❌ Connection failed: ${response.status} ${response.statusText}`
                    );
                    return false;
                }
            } catch (error) {
                vscode.window.showErrorMessage(
                    `❌ Connection error: ${error instanceof Error ? error.message : 'Unknown error'}`
                );
                return false;
            }
        });
    }

    /**
     * Get the authorization header based on configured auth method
     */
    static async getAuthHeader(): Promise<string | null> {
        const config = vscode.workspace.getConfiguration('micy');
        const authMethod = config.get<string>('adoAuthMethod', 'pat');
        
        if (authMethod === 'microsoft') {
            // Try to get Microsoft auth session
            try {
                const session = await vscode.authentication.getSession(
                    'microsoft',
                    ['https://app.vssps.visualstudio.com/user_impersonation'],
                    { createIfNone: false }  // Don't prompt, just check
                );
                
                if (session) {
                    microsoftSession = session;
                    return `Bearer ${session.accessToken}`;
                }
                
                // Session expired or not found, try to get a new one
                const newSession = await vscode.authentication.getSession(
                    'microsoft',
                    ['https://app.vssps.visualstudio.com/user_impersonation'],
                    { createIfNone: true }
                );
                
                if (newSession) {
                    microsoftSession = newSession;
                    return `Bearer ${newSession.accessToken}`;
                }
                
                return null;
            } catch (error) {
                console.error('Microsoft auth error:', error);
                return null;
            }
        } else {
            // PAT authentication
            const pat = config.get<string>('adoPat', '');
            if (!pat) {
                return null;
            }
            const authString = `:${pat}`;
            const encoded = Buffer.from(authString).toString('base64');
            return `Basic ${encoded}`;
        }
    }

    /**
     * Check if ADO is configured
     */
    static isConfigured(): boolean {
        const config = vscode.workspace.getConfiguration('micy');
        const organization = config.get<string>('adoOrganization', '');
        const project = config.get<string>('adoProject', '');
        const authMethod = config.get<string>('adoAuthMethod', 'pat');
        const pat = config.get<string>('adoPat', '');

        // Must have org and project
        if (!organization || !project) {
            return false;
        }

        // Check auth based on method
        if (authMethod === 'microsoft') {
            // For Microsoft auth, we just need org and project configured
            // Token will be fetched when needed
            return true;
        } else {
            // For PAT, we need the token
            return !!pat;
        }
    }

    /**
     * Get current configuration
     */
    static getConfig(): ADOConfig {
        const config = vscode.workspace.getConfiguration('micy');
        return {
            organization: config.get<string>('adoOrganization', ''),
            project: config.get<string>('adoProject', ''),
            pat: config.get<string>('adoPat', ''),
            authMethod: config.get<string>('adoAuthMethod', 'pat') as 'pat' | 'microsoft'
        };
    }

    /**
     * Get access token for API calls (handles both auth methods)
     */
    static async getAccessToken(): Promise<string | null> {
        const config = vscode.workspace.getConfiguration('micy');
        const authMethod = config.get<string>('adoAuthMethod', 'pat');
        
        if (authMethod === 'microsoft') {
            try {
                const session = await vscode.authentication.getSession(
                    'microsoft',
                    ['https://app.vssps.visualstudio.com/user_impersonation'],
                    { createIfNone: true }
                );
                return session?.accessToken || null;
            } catch {
                return null;
            }
        } else {
            return config.get<string>('adoPat', '') || null;
        }
    }

    /**
     * Sign out from Microsoft account
     */
    static async signOut(): Promise<void> {
        const config = vscode.workspace.getConfiguration('micy');
        const authMethod = config.get<string>('adoAuthMethod', 'pat');
        
        if (authMethod === 'microsoft') {
            microsoftSession = null;
            await config.update('adoAuthMethod', '', vscode.ConfigurationTarget.Global);
            vscode.window.showInformationMessage('Signed out from Microsoft account. Run /setup to reconfigure.');
        } else {
            await config.update('adoPat', '', vscode.ConfigurationTarget.Global);
            vscode.window.showInformationMessage('PAT cleared. Run /setup to reconfigure.');
        }
    }

    /**
     * Show quick setup prompt if not configured
     */
    static async promptSetupIfNeeded(): Promise<boolean> {
        if (SetupWizard.isConfigured()) {
            return true;
        }

        const result = await vscode.window.showWarningMessage(
            'Azure DevOps is not configured. Would you like to set it up now?',
            'Run Setup',
            'Open Settings',
            'Later'
        );

        if (result === 'Run Setup') {
            return await SetupWizard.runSetup();
        } else if (result === 'Open Settings') {
            vscode.commands.executeCommand('workbench.action.openSettings', 'micy');
            return false;
        }

        return false;
    }
}
