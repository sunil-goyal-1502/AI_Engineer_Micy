import * as vscode from 'vscode';

/**
 * ADO Configuration interface
 * Note: project is optional - it will be inferred from URLs when needed
 * Authentication is always via Microsoft SSO
 */
export interface ADOConfig {
    organization: string;
    project?: string;  // Optional - inferred from PR/Bug URLs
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
            '🚀 Welcome to AI Engineer Micy Setup!\n\nThis wizard will help you configure Azure DevOps integration using Microsoft SSO.',
            { modal: false },
            'Start Setup',
            'Cancel'
        );

        if (startSetup !== 'Start Setup') {
            return false;
        }

        // Step 2: Get ADO Organization URL
        const currentOrg = config.get<string>('adoOrganization', '');
        const organization = await vscode.window.showInputBox({
            title: 'Step 1/2: Azure DevOps Organization',
            prompt: 'Enter your Azure DevOps organization URL (project will be inferred from PR/Bug URLs)',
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

        // Step 3: Microsoft SSO Authentication
        return await SetupWizard.setupMicrosoftAuth(organization);
    }

    /**
     * Setup Microsoft SSO authentication
     */
    static async setupMicrosoftAuth(organization: string): Promise<boolean> {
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

            // Save configuration (project is not required - will be inferred from URLs)
            await config.update('adoOrganization', organization, vscode.ConfigurationTarget.Global);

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
     * Test the ADO connection with current settings
     */
    static async testConnection(): Promise<boolean> {
        const config = vscode.workspace.getConfiguration('micy');
        const organization = config.get<string>('adoOrganization', '');

        if (!organization) {
            vscode.window.showErrorMessage('Missing organization configuration. Please run setup first.');
            return false;
        }

        return vscode.window.withProgress({
            location: vscode.ProgressLocation.Notification,
            title: 'Testing Azure DevOps connection...',
            cancellable: false
        }, async () => {
            try {
                // Get authorization header
                const authHeader = await SetupWizard.getAuthHeader();
                
                if (!authHeader) {
                    vscode.window.showErrorMessage('❌ Failed to get authentication. Please run setup again.');
                    return false;
                }

                // Test API call to list projects (no specific project required)
                const response = await fetch(
                    `${organization}/_apis/projects?api-version=7.0&$top=1`,
                    {
                        headers: {
                            'Authorization': authHeader,
                            'Content-Type': 'application/json'
                        }
                    }
                );

                if (response.ok) {
                    const data = await response.json() as { count: number; value: Array<{ name: string }> };
                    const projectCount = data.count || data.value?.length || 0;
                    vscode.window.showInformationMessage(
                        `✅ Connection successful! Found ${projectCount} accessible project(s).`
                    );
                    return true;
                } else if (response.status === 401) {
                    vscode.window.showErrorMessage(
                        `❌ Authentication failed. Please check your Microsoft account has the correct permissions.`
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
     * Get the authorization header using Microsoft SSO
     */
    static async getAuthHeader(): Promise<string | null> {
        try {
            // Try to get existing session
            let session = await vscode.authentication.getSession(
                'microsoft',
                ['https://app.vssps.visualstudio.com/user_impersonation'],
                { createIfNone: false }
            );
            
            if (session) {
                microsoftSession = session;
                return `Bearer ${session.accessToken}`;
            }
            
            // Session expired or not found, try to get a new one
            session = await vscode.authentication.getSession(
                'microsoft',
                ['https://app.vssps.visualstudio.com/user_impersonation'],
                { createIfNone: true }
            );
            
            if (session) {
                microsoftSession = session;
                return `Bearer ${session.accessToken}`;
            }
            
            return null;
        } catch (error) {
            console.error('Microsoft auth error:', error);
            return null;
        }
    }

    /**
     * Check if ADO is configured
     * Only requires organization - Microsoft SSO token is fetched when needed
     */
    static isConfigured(): boolean {
        const config = vscode.workspace.getConfiguration('micy');
        const organization = config.get<string>('adoOrganization', '');
        return !!organization;
    }

    /**
     * Get current configuration
     */
    static getConfig(): ADOConfig {
        const config = vscode.workspace.getConfiguration('micy');
        return {
            organization: config.get<string>('adoOrganization', ''),
            project: config.get<string>('adoProject', '')
        };
    }

    /**
     * Get access token for API calls
     */
    static async getAccessToken(): Promise<string | null> {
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
    }

    /**
     * Sign out from Microsoft account
     */
    static async signOut(): Promise<void> {
        microsoftSession = null;
        const config = vscode.workspace.getConfiguration('micy');
        await config.update('adoOrganization', '', vscode.ConfigurationTarget.Global);
        vscode.window.showInformationMessage('Signed out from Microsoft account. Run /setup to reconfigure.');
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
