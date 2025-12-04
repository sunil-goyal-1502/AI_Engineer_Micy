/**
 * Setup Agent
 * 
 * Handles fetching documentation from URLs, extracting setup steps,
 * and executing them in VS Code (terminal commands, file creation, etc.)
 */

import * as vscode from 'vscode';
import * as path from 'path';
import * as os from 'os';
import * as fs from 'fs';
import { execSync, exec, spawn } from 'child_process';
import { BaseAgent } from './baseAgent';
import {
    AgentConfig,
    AgentExecutionContext,
    TaskResult,
    AgentTask,
    AgentCapability,
    ChatOutputStream
} from './types';
import { SetupWizard } from '../setup/setupWizard';

/**
 * Command execution result
 */
interface CommandResult {
    success: boolean;
    exitCode: number;
    stdout: string;
    stderr: string;
    error?: string;
}

/**
 * LLM analysis of command execution result
 */
interface CommandAnalysis {
    success: boolean;
    reason: string;
    errorType?: string;
    suggestedFix?: {
        description: string;
        command?: string;
        adminCommand?: string;  // The exact command to run with elevated privileges
        requiresAdmin?: boolean;
        requiresManualAction?: boolean;
        manualSteps?: string[];
    };
}

/**
 * Error pattern and fix suggestion (kept for fallback)
 */
interface ErrorPattern {
    pattern: RegExp;
    errorType: string;
    fix?: {
        description: string;
        command?: string;
        requiresAdmin?: boolean;
        alternativeCommand?: string;
        skipStep?: boolean;  // If true, mark step as completed and move on
        searchForScript?: boolean;  // If true, search for script in cloned repos and docs
    };
}

/**
 * Simple stream interface for setup step execution
 */
interface SetupStream {
    markdown(content: string): void | Thenable<void>;
}

/**
 * Represents a setup step extracted from documentation
 */
export interface SetupStep {
    id: number;
    type: 'command' | 'file_create' | 'file_edit' | 'extension_install' | 'auth' | 'manual' | 'verify';
    description: string;
    command?: string;           // For command type
    workingDirectory?: string;  // Directory to run command from (e.g., the cloned repo)
    scriptPath?: string;        // Full path to script if mentioned in docs
    filePath?: string;          // For file operations
    fileContent?: string;       // For file creation
    extensionId?: string;       // For extension install
    authType?: string;          // For auth (e.g., 'az login', 'npm login')
    optional?: boolean;
    status: 'pending' | 'running' | 'completed' | 'failed' | 'skipped';
    error?: string;
    output?: string;            // Command output for validation
}

/**
 * Parsed documentation result
 */
export interface ParsedDocumentation {
    title: string;
    description: string;
    prerequisites: string[];
    steps: SetupStep[];
    configFiles: { path: string; content: string }[];
    /** Key paths and directories mentioned in the documentation */
    knownPaths: {
        repoPath?: string;         // Where the repo should be cloned to
        scriptsDir?: string;       // Directory containing scripts
        scriptLocations: { name: string; path: string }[];  // Script name -> full path mappings
    };
    /** Raw documentation content for intelligent searching */
    rawContent?: string;
}

/**
 * Agent configuration for SetupAgent
 */
const SETUP_AGENT_CONFIG: AgentConfig = {
    id: 'setup-agent',
    name: 'Setup Agent',
    description: 'Fetches documentation and executes setup steps for repositories and tools',
    capabilities: ['research', 'code'] as AgentCapability[]
};

/**
 * System prompt for LLM-based step extraction (not part of config)
 */
const SETUP_SYSTEM_PROMPT = `You are a setup automation agent. Your job is to:
1. Parse documentation from GitHub READMEs and other sources
2. Extract clear, actionable setup steps
3. Identify prerequisites, installation commands, and configuration files
4. Present steps to the user and execute them

When extracting steps, categorize them as:
- command: Shell commands to run (pip install, npm install, git clone, etc.)
- file_create: Configuration files to create (JSON, YAML, etc.)
- extension_install: VS Code extensions to install
- auth: Authentication steps (az login, npm login, etc.)
- verify: Verification steps to confirm success
- manual: Steps that require manual user action`;

/**
 * Setup Agent for automating repository setup from documentation
 */
export class SetupAgent extends BaseAgent {
    private terminals: Map<string, vscode.Terminal> = new Map();
    /** Tracks recently cloned repositories: repo name -> local path */
    private clonedRepos: Map<string, string> = new Map();
    /** Current parsed documentation for intelligent command resolution */
    private currentParsedDoc: ParsedDocumentation | null = null;
    /** Current LLM model for intelligent analysis */
    private currentModel: vscode.LanguageModelChat | null = null;
    /** Current cancellation token */
    private currentToken: vscode.CancellationToken | null = null;

    constructor(workspaceFolder?: string) {
        super(SETUP_AGENT_CONFIG, workspaceFolder);
    }

    /**
     * Main execution method
     */
    async execute(context: AgentExecutionContext): Promise<TaskResult> {
        const { task, stream, model, token } = context;
        this.currentTask = task;
        this.currentModel = model;
        this.currentToken = token;

        const docUrl = task.context?.metadata?.documentUrl;
        if (!docUrl) {
            return {
                success: false,
                errors: ['No documentation URL provided'],
                artifacts: []
            };
        }

        try {
            // Detect source type for better feedback
            let sourceType = '🌐 Web Page';
            if (docUrl.includes('github.com')) {
                sourceType = '📦 GitHub';
            } else if (docUrl.includes('visualstudio.com') || (docUrl.includes('dev.azure.com') && docUrl.includes('/_wiki'))) {
                sourceType = '📘 Azure DevOps Wiki';
                stream.markdown(`> Using Microsoft SSO authentication for ADO Wiki...\n\n`);
            } else if (docUrl.includes('npmjs.com')) {
                sourceType = '📦 npm';
            } else if (docUrl.includes('pypi.org')) {
                sourceType = '🐍 PyPI';
            }

            // Step 1: Fetch documentation
            stream.progress(`Fetching from ${sourceType}...`);
            let docContent = await this.fetchDocumentation(docUrl);
            
            if (!docContent) {
                stream.markdown(`\n❌ **Failed to fetch content from ${sourceType}**\n\n`);
                if (docUrl.includes('visualstudio.com') || docUrl.includes('dev.azure.com')) {
                    stream.markdown(`**Troubleshooting:**\n`);
                    stream.markdown(`1. Run \`@micy /setup\` and sign in with Microsoft SSO\n`);
                    stream.markdown(`2. Ensure you have access to this wiki in Azure DevOps\n`);
                    stream.markdown(`3. Check the URL is correct and the wiki page exists\n\n`);
                }
                return {
                    success: false,
                    errors: ['Failed to fetch documentation from URL'],
                    artifacts: []
                };
            }

            // Check if we got a login page or error page instead of actual content
            const contentLower = docContent.toLowerCase();
            const isLoginPage = (contentLower.includes('sign in') && contentLower.includes('microsoft') && docContent.length < 5000) ||
                               (contentLower.includes('enhanced security configuration') || contentLower.includes('internet explorer'));
            
            if (isLoginPage && (docUrl.includes('visualstudio.com') || docUrl.includes('dev.azure.com'))) {
                stream.markdown(`\n🔄 **Authentication token expired - requesting fresh sign-in...**\n\n`);
                
                // Force a new SSO session
                const freshToken = await this.getMicrosoftAuthTokenForced();
                if (freshToken) {
                    stream.markdown(`✅ Re-authenticated successfully. Retrying fetch...\n\n`);
                    
                    // Retry fetching with fresh token
                    try {
                        docContent = await this.fetchADOWikiWithAuth(docUrl, freshToken);
                        if (docContent) {
                            stream.markdown(`✅ Successfully fetched wiki content after re-authentication.\n\n`);
                        }
                    } catch (retryError: any) {
                        stream.markdown(`\n❌ **Still failed after re-authentication**\n\n`);
                        stream.markdown(`Error: ${retryError?.message || 'Unknown error'}\n\n`);
                        stream.markdown(`**Please try:**\n`);
                        stream.markdown(`1. Open the wiki URL in your browser to verify access\n`);
                        stream.markdown(`2. Make sure you're using the correct Microsoft account\n`);
                        stream.markdown(`3. Check if you have permission to view this wiki\n\n`);
                        return {
                            success: false,
                            errors: ['Failed to fetch wiki content even after re-authentication'],
                            artifacts: []
                        };
                    }
                } else {
                    stream.markdown(`\n❌ **Re-authentication failed or was cancelled**\n\n`);
                    stream.markdown(`Please try again and complete the Microsoft sign-in when prompted.\n\n`);
                    return {
                        success: false,
                        errors: ['Re-authentication was not completed'],
                        artifacts: []
                    };
                }
                
                // Check again if we still got a login page
                const newContentLower = docContent?.toLowerCase() || '';
                if ((newContentLower.includes('sign in') && newContentLower.includes('microsoft') && (docContent?.length || 0) < 5000) ||
                    newContentLower.includes('enhanced security configuration') || newContentLower.includes('internet explorer')) {
                    stream.markdown(`\n❌ **Authentication Issue Persists**\n\n`);
                    stream.markdown(`The API is still returning a login page even after fresh authentication.\n\n`);
                    stream.markdown(`**This might mean:**\n`);
                    stream.markdown(`- Your account doesn't have access to this wiki\n`);
                    stream.markdown(`- The wiki requires different permissions\n`);
                    stream.markdown(`- There's an issue with the ADO organization's authentication setup\n\n`);
                    return {
                        success: false,
                        errors: ['Cannot access wiki content - permission issue'],
                        artifacts: []
                    };
                }
            } else if (isLoginPage) {
                stream.markdown(`\n❌ **Authentication Issue Detected**\n\n`);
                stream.markdown(`The response appears to be a login page, not the actual content.\n\n`);
                return {
                    success: false,
                    errors: ['Received login page instead of content'],
                    artifacts: []
                };
            }

            stream.markdown(`## 📄 Fetched Documentation\n\n`);
            stream.markdown(`**Source:** ${sourceType} - ${docUrl}\n\n`);
            stream.markdown(`**Content length:** ${docContent?.length || 0} characters\n\n`);
            
            // Show a preview of what we fetched for debugging
            const preview = (docContent || '').substring(0, 500).replace(/[#*`]/g, '');
            stream.markdown(`<details>\n<summary>📋 Content Preview (first 500 chars)</summary>\n\n\`\`\`\n${preview}...\n\`\`\`\n</details>\n\n`);

            // Step 2: Parse and extract steps using LLM
            stream.progress('Analyzing documentation for setup steps...');
            const parsedDoc = await this.parseDocumentationWithLLM(docContent || '', model, token);
            
            if (!parsedDoc || parsedDoc.steps.length === 0) {
                stream.markdown('⚠️ Could not extract any setup steps from the documentation.\n');
                return {
                    success: false,
                    errors: ['No setup steps found in documentation'],
                    artifacts: []
                };
            }

            // Step 3: Present the plan to the user
            stream.markdown(`## 📋 Setup Plan: ${parsedDoc.title}\n\n`);
            stream.markdown(`${parsedDoc.description}\n\n`);
            
            if (parsedDoc.prerequisites.length > 0) {
                stream.markdown(`### Prerequisites\n`);
                parsedDoc.prerequisites.forEach(prereq => {
                    stream.markdown(`- ${prereq}\n`);
                });
                stream.markdown('\n');
            }

            stream.markdown(`### Setup Steps (${parsedDoc.steps.length} total)\n\n`);
            parsedDoc.steps.forEach((step, index) => {
                const icon = this.getStepIcon(step.type);
                const optional = step.optional ? ' _(optional)_' : '';
                stream.markdown(`${index + 1}. ${icon} **${step.description}**${optional}\n`);
                if (step.command) {
                    stream.markdown(`   \`\`\`bash\n   ${step.command}\n   \`\`\`\n`);
                }
                if (step.workingDirectory) {
                    stream.markdown(`   📂 Working dir: \`${step.workingDirectory}\`\n`);
                }
                if (step.filePath) {
                    stream.markdown(`   📁 File: \`${step.filePath}\`\n`);
                }
            });
            stream.markdown('\n');

            // Step 4: Execute steps (with user confirmation via progress)
            stream.markdown(`## 🚀 Executing Setup Steps\n\n`);
            
            // Store parsed doc for intelligent command resolution
            this.currentParsedDoc = parsedDoc;
            
            const results = await this.executeSteps(parsedDoc.steps, stream, token);
            
            // Step 5: Report results summary
            const successCount = results.filter(r => r.status === 'completed').length;
            const failedCount = results.filter(r => r.status === 'failed').length;
            const skippedCount = results.filter(r => r.status === 'skipped').length;

            stream.markdown(`\n## 📊 Setup Complete\n\n`);
            stream.markdown(`| Status | Count |\n|--------|-------|\n`);
            stream.markdown(`| ✅ Completed | ${successCount} |\n`);
            stream.markdown(`| ❌ Failed | ${failedCount} |\n`);
            stream.markdown(`| ⏭️ Skipped | ${skippedCount} |\n\n`);

            // Step 6: Detailed execution log for validation
            stream.markdown(`## 📋 Detailed Execution Log\n\n`);
            stream.markdown(`<details>\n<summary>Click to expand full execution details</summary>\n\n`);
            
            for (const step of results) {
                const statusIcon = step.status === 'completed' ? '✅' : 
                                   step.status === 'failed' ? '❌' : 
                                   step.status === 'skipped' ? '⏭️' : '⏳';
                const statusColor = step.status === 'completed' ? 'green' : 
                                    step.status === 'failed' ? 'red' : 'gray';
                
                stream.markdown(`### ${statusIcon} Step ${step.id}: ${step.description}\n\n`);
                stream.markdown(`| Property | Value |\n|----------|-------|\n`);
                stream.markdown(`| **Status** | ${step.status.toUpperCase()} |\n`);
                stream.markdown(`| **Type** | ${step.type} |\n`);
                
                if (step.command) {
                    stream.markdown(`| **Command** | \`${step.command.substring(0, 100)}${step.command.length > 100 ? '...' : ''}\` |\n`);
                }
                if (step.workingDirectory) {
                    stream.markdown(`| **Working Dir** | \`${step.workingDirectory}\` |\n`);
                }
                if (step.filePath) {
                    stream.markdown(`| **File** | \`${step.filePath}\` |\n`);
                }
                if (step.extensionId) {
                    stream.markdown(`| **Extension** | \`${step.extensionId}\` |\n`);
                }
                
                // Show output if available
                if (step.output) {
                    stream.markdown(`\n**Output:**\n\`\`\`\n${step.output.substring(0, 500)}${step.output.length > 500 ? '\n... (truncated)' : ''}\n\`\`\`\n`);
                }
                
                // Show error if failed
                if (step.error) {
                    stream.markdown(`\n**Error:** \`${step.error}\`\n`);
                }
                
                stream.markdown(`\n---\n\n`);
            }
            
            stream.markdown(`</details>\n\n`);

            // Quick validation checklist
            stream.markdown(`## ✔️ Quick Validation Checklist\n\n`);
            
            for (const step of results) {
                const checkbox = step.status === 'completed' ? '- [x]' : 
                                 step.status === 'skipped' ? '- [~]' : '- [ ]';
                const note = step.status === 'failed' ? ` ⚠️ *${step.error}*` : 
                             step.status === 'skipped' ? ' *(skipped)*' : '';
                stream.markdown(`${checkbox} **Step ${step.id}:** ${step.description}${note}\n`);
            }
            stream.markdown('\n');

            if (failedCount > 0) {
                stream.markdown(`### ⚠️ Action Required for Failed Steps\n\n`);
                results.filter(r => r.status === 'failed').forEach(step => {
                    stream.markdown(`- **${step.description}**\n`);
                    stream.markdown(`  - Error: ${step.error}\n`);
                    if (step.command) {
                        stream.markdown(`  - Command: \`${step.command}\`\n`);
                    }
                    stream.markdown(`  - 💡 Try running manually or check prerequisites\n\n`);
                });
            }

            return {
                success: failedCount === 0,
                output: `Setup completed: ${successCount} succeeded, ${failedCount} failed, ${skippedCount} skipped`,
                artifacts: [{
                    type: 'analysis',
                    name: 'setup-results',
                    content: JSON.stringify(results, null, 2)
                }]
            };

        } catch (error) {
            const errorMsg = error instanceof Error ? error.message : String(error);
            stream.markdown(`\n❌ **Setup Error**: ${errorMsg}\n`);
            return {
                success: false,
                errors: [errorMsg],
                artifacts: []
            };
        }
    }

    /**
     * Describe the approach for a task
     */
    describeApproach(task: AgentTask): string {
        return `I will fetch the documentation from the provided URL, extract setup steps, and execute them in your VS Code environment. This includes running terminal commands, creating configuration files, and installing extensions as needed.`;
    }

    /**
     * Fetch documentation from a URL - supports various sources:
     * - GitHub repos (auto-converts to raw README)
     * - GitHub blob URLs (specific files)
     * - Raw GitHub URLs
     * - Azure DevOps Wiki pages (with auth)
     * - Generic web pages (extracts text content)
     * - Documentation sites (npm, PyPI, etc.)
     */
    private async fetchDocumentation(url: string): Promise<string | null> {
        const axios = require('axios');
        
        try {
            let fetchUrl = url;
            let headers: Record<string, string> = {
                'Accept': 'text/plain, text/markdown, text/html, application/json',
                'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36'
            };
            
            // Azure DevOps / VisualStudio Wiki URLs
            if (url.includes('visualstudio.com/_wiki') || url.includes('dev.azure.com') && url.includes('/_wiki')) {
                return await this.fetchADOWikiContent(url);
            }
            
            // GitHub repository main page -> fetch README
            if (url.match(/github\.com\/[^\/]+\/[^\/]+\/?$/) && !url.includes('raw.githubusercontent.com')) {
                const match = url.match(/github\.com\/([^\/]+)\/([^\/]+)/);
                if (match) {
                    const [, owner, repo] = match;
                    fetchUrl = `https://raw.githubusercontent.com/${owner}/${repo}/main/README.md`;
                }
            }
            // GitHub blob URL (specific file) -> convert to raw
            else if (url.includes('github.com') && url.includes('/blob/')) {
                fetchUrl = url
                    .replace('github.com', 'raw.githubusercontent.com')
                    .replace('/blob/', '/');
            }
            // npm package page
            else if (url.includes('npmjs.com/package/')) {
                const packageName = url.split('/package/')[1]?.split(/[?#/]/)[0];
                if (packageName) {
                    try {
                        const registryResponse = await axios.get(
                            `https://registry.npmjs.org/${packageName}`,
                            { timeout: 10000 }
                        );
                        const readme = registryResponse.data.readme || '';
                        const description = registryResponse.data.description || '';
                        return `# ${packageName}\n\n${description}\n\n${readme}`;
                    } catch {
                        // Fall through to regular fetch
                    }
                }
            }
            // PyPI package page
            else if (url.includes('pypi.org/project/')) {
                const packageName = url.split('/project/')[1]?.split(/[?#/]/)[0];
                if (packageName) {
                    try {
                        const pypiResponse = await axios.get(
                            `https://pypi.org/pypi/${packageName}/json`,
                            { timeout: 10000 }
                        );
                        const info = pypiResponse.data.info || {};
                        const description = info.description || info.summary || '';
                        return `# ${info.name || packageName}\n\n${info.summary || ''}\n\n## Installation\n\n\`\`\`bash\npip install ${packageName}\n\`\`\`\n\n${description}`;
                    } catch {
                        // Fall through to regular fetch
                    }
                }
            }

            // Fetch the content
            const response = await axios.get(fetchUrl, { 
                timeout: 15000,
                headers,
                maxRedirects: 5
            });
            
            let content = response.data;
            
            // If response is HTML, extract text content
            if (typeof content === 'string' && (content.includes('<!DOCTYPE html') || content.includes('<html'))) {
                content = this.extractTextFromHtml(content);
            }
            
            // If response is JSON, stringify it
            if (typeof content === 'object') {
                content = JSON.stringify(content, null, 2);
            }
            
            return content;
            
        } catch (error: any) {
            console.error('Failed to fetch documentation:', error?.message || error);
            
            // Try master branch if main failed for GitHub
            if (url.includes('github.com') && !url.includes('/blob/')) {
                try {
                    const axios = require('axios');
                    const match = url.match(/github\.com\/([^\/]+)\/([^\/]+)/);
                    if (match) {
                        const [, owner, repo] = match;
                        const response = await axios.get(
                            `https://raw.githubusercontent.com/${owner}/${repo}/master/README.md`,
                            { timeout: 10000 }
                        );
                        return response.data;
                    }
                } catch {
                    // Both branches failed
                }
            }
            
            return null;
        }
    }

    /**
     * Fetch content from Azure DevOps Wiki with authentication
     * Will automatically trigger SSO sign-in if not authenticated or token expired
     * 
     * Wiki URL format:
     * https://{org}.visualstudio.com/{project}/_wiki/wikis/{wikiName}/{pageId}/{pagePath}
     * https://dev.azure.com/{org}/{project}/_wiki/wikis/{wikiName}/{pageId}/{pagePath}
     */
    private async fetchADOWikiContent(url: string): Promise<string | null> {
        const axios = require('axios');
        
        // Log the URL we're trying to fetch
        console.log('[SetupAgent] Fetching ADO Wiki URL:', url);
        
        // For ADO Wiki, always use Microsoft SSO (more reliable than PAT for wiki access)
        // This will prompt for sign-in if no session exists
        let authHeader = await this.getMicrosoftAuthToken(true); // true = prompt if needed
        console.log('[SetupAgent] Microsoft auth header obtained:', authHeader ? 'Yes' : 'No');
        
        if (!authHeader) {
            throw new Error('Azure DevOps authentication is required to access wiki content. Please sign in when prompted and try again.');
        }

        try {
            return await this.fetchADOWikiWithAuth(url, authHeader);
        } catch (error: any) {
            // If we get 401/403, the token might be expired - try to re-authenticate
            if (error?.response?.status === 401 || error?.response?.status === 403) {
                console.log('[SetupAgent] Auth failed (401/403), forcing new SSO session...');
                vscode.window.showWarningMessage('🔄 Session expired. Please sign in again...');
                
                // Force a new session by using forceNewSession option
                authHeader = await this.getMicrosoftAuthTokenForced();
                if (!authHeader) {
                    throw new Error('Failed to refresh authentication. Please try again.');
                }
                
                // Retry with new auth
                console.log('[SetupAgent] Retrying with refreshed auth...');
                return await this.fetchADOWikiWithAuth(url, authHeader);
            }
            throw error;
        }
    }

    /**
     * Get a forced new Microsoft auth token (for when existing token is expired)
     */
    private async getMicrosoftAuthTokenForced(): Promise<string | null> {
        try {
            console.log('[SetupAgent] Forcing new Microsoft session...');
            
            const session = await vscode.authentication.getSession(
                'microsoft',
                ['https://app.vssps.visualstudio.com/user_impersonation'],
                { forceNewSession: true }
            );
            
            if (session) {
                console.log('[SetupAgent] Forced new session obtained:', session.account.label);
                vscode.window.showInformationMessage(`✅ Re-authenticated as ${session.account.label}`);
                return `Bearer ${session.accessToken}`;
            }
            return null;
        } catch (error: any) {
            console.error('[SetupAgent] getMicrosoftAuthTokenForced error:', error?.message || error);
            return null;
        }
    }

    /**
     * Get Microsoft auth token directly (bypasses config-based auth method)
     * This ensures we always use Microsoft SSO for ADO Wiki access
     * Will prompt user to sign in if no session exists
     */
    private async getMicrosoftAuthToken(promptIfNeeded: boolean = true): Promise<string | null> {
        try {
            console.log('[SetupAgent] Getting Microsoft auth token, promptIfNeeded:', promptIfNeeded);
            
            // First try to get existing session without prompting
            let session = await vscode.authentication.getSession(
                'microsoft',
                ['https://app.vssps.visualstudio.com/user_impersonation'],
                { createIfNone: false }
            );
            
            if (session) {
                console.log('[SetupAgent] Found existing Microsoft session for:', session.account.label);
                return `Bearer ${session.accessToken}`;
            }
            
            console.log('[SetupAgent] No existing Microsoft session found');
            
            // If no session and we should prompt, request new session
            if (promptIfNeeded) {
                console.log('[SetupAgent] Prompting for Microsoft sign-in...');
                
                // Show info message to user
                vscode.window.showInformationMessage('🔐 Sign in to Azure DevOps to access wiki content...');
                
                session = await vscode.authentication.getSession(
                    'microsoft',
                    ['https://app.vssps.visualstudio.com/user_impersonation'],
                    { createIfNone: true }
                );
                
                if (session) {
                    console.log('[SetupAgent] Microsoft sign-in successful:', session.account.label);
                    vscode.window.showInformationMessage(`✅ Signed in as ${session.account.label}`);
                    return `Bearer ${session.accessToken}`;
                } else {
                    console.log('[SetupAgent] Microsoft sign-in returned no session (user may have cancelled)');
                }
            }
            
            return null;
        } catch (error: any) {
            console.error('[SetupAgent] getMicrosoftAuthToken error:', error?.message || error);
            // Show error to user
            if (error?.message?.includes('cancelled')) {
                vscode.window.showWarningMessage('Sign-in was cancelled. Please try again.');
            }
            return null;
        }
    }

    /**
     * Initiate Microsoft SSO authentication for ADO
     */
    private async initiateADOAuth(forceNew: boolean = false): Promise<boolean> {
        try {
            const vscode = require('vscode');
            
            // Show progress notification
            return await vscode.window.withProgress({
                location: vscode.ProgressLocation.Notification,
                title: 'Signing in to Azure DevOps...',
                cancellable: false
            }, async () => {
                // Request Microsoft authentication session
                const session = await vscode.authentication.getSession(
                    'microsoft',
                    ['https://app.vssps.visualstudio.com/user_impersonation'],
                    { createIfNone: true, forceNewSession: forceNew }
                );
                
                if (session) {
                    console.log('[SetupAgent] SSO sign-in successful:', session.account.label);
                    
                    // Update config to use Microsoft auth
                    const config = vscode.workspace.getConfiguration('micy');
                    await config.update('adoAuthMethod', 'microsoft', vscode.ConfigurationTarget.Global);
                    
                    vscode.window.showInformationMessage(`✅ Signed in as ${session.account.label}`);
                    return true;
                }
                return false;
            });
        } catch (error) {
            console.error('[SetupAgent] SSO sign-in error:', error);
            return false;
        }
    }

    /**
     * Fetch ADO Wiki content with the provided auth header
     */
    private async fetchADOWikiWithAuth(url: string, authHeader: string): Promise<string | null> {
        const axios = require('axios');
        
        try {
            // Parse the Wiki URL to extract components
            let organization: string;
            let project: string;
            let wikiIdentifier: string;
            let pageId: string;
            let pagePath: string;

            // Handle visualstudio.com format
            // Example: https://o365exchange.visualstudio.com/O365%20Core/_wiki/wikis/Enterprise%20Sydney%20WIKI/502111/Setup-Compliant-Sydney-Developer-Environment
            if (url.includes('visualstudio.com')) {
                const vsMatch = url.match(/https:\/\/([^\.]+)\.visualstudio\.com\/([^\/]+)\/_wiki\/wikis\/([^\/]+)\/(\d+)\/?(.*)?/);
                if (!vsMatch) {
                    console.error('[SetupAgent] Failed to parse visualstudio.com wiki URL');
                    throw new Error('Invalid Azure DevOps Wiki URL format. Expected: https://{org}.visualstudio.com/{project}/_wiki/wikis/{wikiName}/{pageId}/{pagePath}');
                }
                const [, org, proj, wiki, pid, path] = vsMatch;
                organization = `https://${org}.visualstudio.com`;
                project = decodeURIComponent(proj);
                wikiIdentifier = decodeURIComponent(wiki);
                pageId = pid;
                pagePath = path ? decodeURIComponent(path) : '';
                
                console.log('[SetupAgent] Parsed Wiki URL:', { organization, project, wikiIdentifier, pageId, pagePath });
            }
            // Handle dev.azure.com format
            else if (url.includes('dev.azure.com')) {
                const devMatch = url.match(/https:\/\/dev\.azure\.com\/([^\/]+)\/([^\/]+)\/_wiki\/wikis\/([^\/]+)\/(\d+)\/?(.*)?/);
                if (!devMatch) {
                    console.error('[SetupAgent] Failed to parse dev.azure.com wiki URL');
                    throw new Error('Invalid Azure DevOps Wiki URL format. Expected: https://dev.azure.com/{org}/{project}/_wiki/wikis/{wikiName}/{pageId}/{pagePath}');
                }
                const [, org, proj, wiki, pid, path] = devMatch;
                organization = `https://dev.azure.com/${org}`;
                project = decodeURIComponent(proj);
                wikiIdentifier = decodeURIComponent(wiki);
                pageId = pid;
                pagePath = path ? decodeURIComponent(path) : '';
                
                console.log('[SetupAgent] Parsed Wiki URL:', { organization, project, wikiIdentifier, pageId, pagePath });
            }
            else {
                throw new Error('Unsupported Azure DevOps URL format');
            }

            // Try multiple API approaches to fetch wiki content
            const headers = {
                'Authorization': authHeader,
                'Accept': 'application/json',
                'Content-Type': 'application/json'
            };

            // Approach 1: Fetch by page ID directly
            // API: GET {org}/{project}/_apis/wiki/wikis/{wikiIdentifier}/pages/{pageId}?includeContent=true&api-version=7.1-preview.1
            const apiUrl1 = `${organization}/${encodeURIComponent(project)}/_apis/wiki/wikis/${encodeURIComponent(wikiIdentifier)}/pages/${pageId}?includeContent=true&api-version=7.1-preview.1`;
            console.log('[SetupAgent] Trying API URL 1:', apiUrl1);
            
            try {
                const response = await axios.get(apiUrl1, { timeout: 20000, headers });
                console.log('[SetupAgent] API 1 response status:', response.status);
                
                if (response.data?.content) {
                    console.log('[SetupAgent] Successfully fetched wiki content via API 1');
                    return response.data.content;
                }
            } catch (err1: any) {
                console.log('[SetupAgent] API 1 failed:', err1?.response?.status, err1?.message);
            }

            // Approach 2: Fetch by path 
            // API: GET {org}/{project}/_apis/wiki/wikis/{wikiIdentifier}/pages?path=/{pagePath}&includeContent=true&api-version=7.1-preview.1
            const wikiPath = `/${pagePath}`;
            const apiUrl2 = `${organization}/${encodeURIComponent(project)}/_apis/wiki/wikis/${encodeURIComponent(wikiIdentifier)}/pages?path=${encodeURIComponent(wikiPath)}&includeContent=true&api-version=7.1-preview.1`;
            console.log('[SetupAgent] Trying API URL 2:', apiUrl2);
            
            try {
                const response = await axios.get(apiUrl2, { timeout: 20000, headers });
                console.log('[SetupAgent] API 2 response status:', response.status);
                
                if (response.data?.content) {
                    console.log('[SetupAgent] Successfully fetched wiki content via API 2');
                    return response.data.content;
                }
            } catch (err2: any) {
                console.log('[SetupAgent] API 2 failed:', err2?.response?.status, err2?.message);
            }

            // Approach 3: Try with text/plain Accept header to get raw content
            const apiUrl3 = `${organization}/${encodeURIComponent(project)}/_apis/wiki/wikis/${encodeURIComponent(wikiIdentifier)}/pages/${pageId}?api-version=7.1-preview.1`;
            console.log('[SetupAgent] Trying API URL 3 (text/plain):', apiUrl3);
            
            try {
                const response = await axios.get(apiUrl3, { 
                    timeout: 20000, 
                    headers: {
                        'Authorization': authHeader,
                        'Accept': 'text/plain'
                    }
                });
                console.log('[SetupAgent] API 3 response status:', response.status);
                
                if (response.data) {
                    console.log('[SetupAgent] Successfully fetched wiki content via API 3');
                    return typeof response.data === 'string' ? response.data : JSON.stringify(response.data, null, 2);
                }
            } catch (err3: any) {
                console.log('[SetupAgent] API 3 failed:', err3?.response?.status, err3?.message);
                
                // If all approaches failed, throw the last error with details
                const status = err3?.response?.status;
                const statusText = err3?.response?.statusText;
                const errorData = err3?.response?.data;
                
                console.error('[SetupAgent] All API approaches failed. Last error:', { status, statusText, errorData });
                
                if (status === 401) {
                    throw new Error(`Authentication failed (401). Your session may have expired. Please run @micy /setup and sign in again with Microsoft SSO.`);
                }
                if (status === 403) {
                    throw new Error(`Access denied (403). You may not have permission to access this wiki. Please check your ADO permissions.`);
                }
                if (status === 404) {
                    throw new Error(`Wiki page not found (404). Please verify the URL is correct and the wiki exists.`);
                }
                
                throw new Error(`Failed to fetch wiki content: ${status} ${statusText || err3?.message}`);
            }

            throw new Error('Failed to fetch wiki content after trying all API approaches');
            
        } catch (error: any) {
            console.error('[SetupAgent] fetchADOWikiContent error:', error?.message || error);
            throw error;
        }
    }

    /**
     * Extract readable text from HTML content
     */
    private extractTextFromHtml(html: string): string {
        // Remove script and style elements
        let text = html
            .replace(/<script\b[^<]*(?:(?!<\/script>)<[^<]*)*<\/script>/gi, '')
            .replace(/<style\b[^<]*(?:(?!<\/style>)<[^<]*)*<\/style>/gi, '')
            .replace(/<nav\b[^<]*(?:(?!<\/nav>)<[^<]*)*<\/nav>/gi, '')
            .replace(/<footer\b[^<]*(?:(?!<\/footer>)<[^<]*)*<\/footer>/gi, '')
            .replace(/<header\b[^<]*(?:(?!<\/header>)<[^<]*)*<\/header>/gi, '');
        
        // Convert common elements to markdown-like format
        text = text
            .replace(/<h1[^>]*>(.*?)<\/h1>/gi, '\n# $1\n')
            .replace(/<h2[^>]*>(.*?)<\/h2>/gi, '\n## $1\n')
            .replace(/<h3[^>]*>(.*?)<\/h3>/gi, '\n### $1\n')
            .replace(/<h4[^>]*>(.*?)<\/h4>/gi, '\n#### $1\n')
            .replace(/<li[^>]*>(.*?)<\/li>/gi, '- $1\n')
            .replace(/<code[^>]*>(.*?)<\/code>/gi, '`$1`')
            .replace(/<pre[^>]*>(.*?)<\/pre>/gis, '\n```\n$1\n```\n')
            .replace(/<br\s*\/?>/gi, '\n')
            .replace(/<p[^>]*>(.*?)<\/p>/gi, '\n$1\n');
        
        // Remove remaining HTML tags
        text = text.replace(/<[^>]+>/g, '');
        
        // Decode HTML entities
        text = text
            .replace(/&nbsp;/g, ' ')
            .replace(/&amp;/g, '&')
            .replace(/&lt;/g, '<')
            .replace(/&gt;/g, '>')
            .replace(/&quot;/g, '"')
            .replace(/&#39;/g, "'")
            .replace(/&copy;/g, '©');
        
        // Clean up whitespace
        text = text
            .replace(/\n\s*\n\s*\n/g, '\n\n')
            .replace(/[ \t]+/g, ' ')
            .trim();
        
        return text;
    }

    /**
     * Parse documentation using LLM to extract setup steps
     */
    private async parseDocumentationWithLLM(
        docContent: string, 
        model: vscode.LanguageModelChat,
        token: vscode.CancellationToken
    ): Promise<ParsedDocumentation | null> {
        const prompt = `Analyze the following documentation and extract all setup/installation steps.

Return a JSON object with this exact structure:
{
    "title": "Name of the tool/repo",
    "description": "Brief description of what it does",
    "prerequisites": ["List of prerequisites like Python 3.10+, Node.js, etc."],
    "steps": [
        {
            "id": 1,
            "type": "command|file_create|extension_install|auth|verify|manual",
            "description": "Human readable description of the step",
            "command": "The shell command to run (for command type)",
            "workingDirectory": "Directory to run the command from (if specified in docs, e.g., after cd into cloned repo)",
            "scriptPath": "Full path to script if mentioned in docs (e.g., 'C:\\\\Sydney\\\\SetupScript.ps1')",
            "filePath": "Path for file operations (use %APPDATA%, ~, etc.)",
            "fileContent": "JSON or text content for file_create",
            "extensionId": "publisher.extensionName for extension_install",
            "authType": "az|npm|docker for auth type",
            "optional": false
        }
    ],
    "configFiles": [
        {
            "path": "path/to/config.json",
            "content": "{ json content }"
        }
    ],
    "knownPaths": {
        "repoPath": "Where the repo should be cloned (e.g., 'C:\\\\Sydney' or '~/Sydney')",
        "scriptsDir": "Directory containing setup scripts if mentioned",
        "scriptLocations": [
            {"name": "ScriptName.ps1", "path": "Full path to script as mentioned in docs"}
        ]
    }
}

CRITICAL rules:
1. Extract ALL installation commands (pip install, npm install, git clone, etc.)
2. Extract ALL configuration files with their full content
3. For VS Code setup, look for mcp.json, settings.json configurations
4. Include authentication steps (az login, etc.)
5. Include verification steps to confirm success
6. Mark truly optional steps as optional: true
7. Use proper paths: %APPDATA% for Windows, ~ for Unix
8. **IMPORTANT**: When docs say to "cd into the repo" or "run from the cloned directory", capture that as workingDirectory
9. **IMPORTANT**: When docs mention script locations (like "the script is located at C:\\Sydney\\Setup.ps1"), capture in knownPaths.scriptLocations
10. **IMPORTANT**: If docs show "git clone <url> C:\\Sydney", then subsequent .\\Script.ps1 commands should have workingDirectory: "C:\\\\Sydney"
11. For relative paths like ".\\Script.ps1", figure out the actual directory from context (cloned repo path)

Documentation:
${docContent.substring(0, 15000)}

Return ONLY the JSON object, no other text.`;

        try {
            const messages = [vscode.LanguageModelChatMessage.User(prompt)];
            const response = await model.sendRequest(messages, {}, token);
            
            let fullResponse = '';
            for await (const chunk of response.text) {
                fullResponse += chunk;
            }

            // Extract JSON from response (handle markdown code blocks)
            let jsonStr = fullResponse;
            const jsonMatch = fullResponse.match(/```(?:json)?\s*([\s\S]*?)```/);
            if (jsonMatch) {
                jsonStr = jsonMatch[1];
            }

            const parsed = JSON.parse(jsonStr.trim());
            
            // Add status to each step
            parsed.steps = parsed.steps.map((step: any, index: number) => ({
                ...step,
                id: index + 1,
                status: 'pending' as const
            }));

            // Ensure knownPaths exists with defaults
            if (!parsed.knownPaths) {
                parsed.knownPaths = { scriptLocations: [] };
            }
            if (!parsed.knownPaths.scriptLocations) {
                parsed.knownPaths.scriptLocations = [];
            }

            // Store raw content for intelligent searching later
            parsed.rawContent = docContent;

            return parsed as ParsedDocumentation;
        } catch (error) {
            console.error('Failed to parse documentation with LLM:', error);
            return null;
        }
    }

    /**
     * Execute the setup steps
     */
    private async executeSteps(
        steps: SetupStep[], 
        stream: SetupStream,
        token: vscode.CancellationToken
    ): Promise<SetupStep[]> {
        for (const step of steps) {
            if (token.isCancellationRequested) {
                step.status = 'skipped';
                step.error = 'Cancelled by user';
                continue;
            }

            stream.markdown(`### Step ${step.id}: ${step.description}\n`);
            step.status = 'running';

            try {
                // Preprocess command if needed (install dependencies, configure environment, etc.)
                if (step.type === 'command' && step.command) {
                    const preprocessedCommand = await this.preprocessCommand(step.command, stream);
                    if (preprocessedCommand) {
                        step.command = preprocessedCommand;
                    }
                }

                switch (step.type) {
                    case 'command':
                        await this.executeCommand(step, stream);
                        break;
                    case 'file_create':
                        await this.createFile(step, stream);
                        break;
                    case 'extension_install':
                        await this.installExtension(step, stream);
                        break;
                    case 'auth':
                        await this.handleAuth(step, stream);
                        break;
                    case 'verify':
                        await this.verifyStep(step, stream);
                        break;
                    case 'manual':
                        await this.handleManualStep(step, stream);
                        break;
                    default:
                        step.status = 'skipped';
                        stream.markdown(`⏭️ Unknown step type: ${step.type}\n\n`);
                }
            } catch (error) {
                step.status = 'failed';
                step.error = error instanceof Error ? error.message : String(error);
                stream.markdown(`❌ **Failed**: ${step.error}\n\n`);
            }
        }

        return steps;
    }

    /**
     * Known error patterns and their fixes
     */
    private readonly errorPatterns: ErrorPattern[] = [
        // Git clone - directory already exists (NOT an error, just skip)
        {
            pattern: /destination path .* already exists|fatal: destination path .* already exists and is not an empty directory/i,
            errorType: 'git-repo-exists',
            fix: {
                description: 'Repository already cloned, skipping clone step',
                skipStep: true  // Special flag to skip gracefully
            }
        },
        // Git clone - already up to date
        {
            pattern: /Already up to date|Already up-to-date/i,
            errorType: 'git-up-to-date',
            fix: {
                description: 'Repository is already up to date',
                skipStep: true
            }
        },
        // Permission denied errors - but NOT for git operations that have other causes
        {
            pattern: /could not lock config file.*Permission denied/i,
            errorType: 'git-config-permission',
            fix: {
                description: 'Git config requires admin privileges - running as admin',
                requiresAdmin: true
                // No fix command - will run the original command as admin
            }
        },
        // General permission denied (but check it's not a git clone issue)
        {
            pattern: /(?<!destination path.*)permission denied|access is denied/i,
            errorType: 'permission',
            fix: {
                description: 'Run with administrator/elevated privileges',
                requiresAdmin: true
            }
        },
        // Git long paths issue
        {
            pattern: /filename too long|error: unable to create file.*File name too long/i,
            errorType: 'git-longpaths',
            fix: {
                description: 'Enable Git long paths support',
                command: 'git config --global core.longpaths true',
                alternativeCommand: 'git config --system core.longpaths true'  // Needs admin
            }
        },
        // Git fetch failures
        {
            pattern: /unexpected disconnect while reading sideband|early EOF|fetch-pack/i,
            errorType: 'git-fetch',
            fix: {
                description: 'Configure Git for large repos',
                command: 'git config --global http.postBuffer 524288000; git config --global core.compression 0; git config --global http.lowSpeedLimit 0; git config --global http.lowSpeedTime 999999'
            }
        },
        // Module/Command not found
        {
            pattern: /is not recognized as|command not found|not recognized as the name of a cmdlet/i,
            errorType: 'command-not-found',
            fix: {
                description: 'Install the required module or tool first'
            }
        },
        // PowerShell module not installed
        {
            pattern: /was not updated because no valid module was found|Module.*was not installed/i,
            errorType: 'ps-module-not-installed',
            fix: {
                description: 'Install the PowerShell module first'
            }
        },
        // npm/node not found
        {
            pattern: /npm.*not recognized|node.*not recognized|'npm' is not recognized/i,
            errorType: 'node-not-found',
            fix: {
                description: 'Install Node.js from https://nodejs.org/',
                command: 'winget install OpenJS.NodeJS.LTS'
            }
        },
        // Python not found
        {
            pattern: /python.*not recognized|python.*not found|'python' is not recognized/i,
            errorType: 'python-not-found',
            fix: {
                description: 'Install Python from https://python.org/',
                command: 'winget install Python.Python.3.11'
            }
        },
        // Azure CLI not found
        {
            pattern: /az.*not recognized|'az' is not recognized/i,
            errorType: 'az-not-found',
            fix: {
                description: 'Install Azure CLI',
                command: 'winget install Microsoft.AzureCLI'
            }
        },
        // Execution policy restriction
        {
            pattern: /cannot be loaded because running scripts is disabled|execution of scripts is disabled|ExecutionPolicy/i,
            errorType: 'execution-policy',
            fix: {
                description: 'Enable PowerShell script execution',
                command: 'Set-ExecutionPolicy -ExecutionPolicy RemoteSigned -Scope CurrentUser -Force'
            }
        },
        // Script not found (PowerShell .ps1)
        {
            pattern: /\.ps1['"]?\s*is not recognized|\.ps1['"]?\s*:.*not recognized|cannot find path.*\.ps1/i,
            errorType: 'script-not-found',
            fix: {
                description: 'Script not found - will search in cloned repos and documentation paths',
                searchForScript: true  // Custom flag to trigger intelligent script search
            }
        },
        // File not found (general)
        {
            pattern: /cannot find path|file not found|no such file or directory/i,
            errorType: 'file-not-found',
            fix: {
                description: 'Ensure you are in the correct directory or the file exists'
            }
        }
    ];

    /**
     * Execute a shell command with proper error handling and LLM-based analysis
     */
    private async executeCommand(step: SetupStep, stream: SetupStream): Promise<void> {
        if (!step.command) {
            throw new Error('No command specified');
        }

        const isWindows = os.platform() === 'win32';
        let command = step.command;
        
        // Adapt command for platform if needed
        command = this.adaptCommandForPlatform(command);
        
        // If step has a working directory, wrap the command to run from there
        if (step.workingDirectory) {
            const workDir = this.resolvePathVariables(step.workingDirectory);
            if (fs.existsSync(workDir)) {
                stream.markdown(`📂 Running from: \`${workDir}\`\n`);
                command = isWindows 
                    ? `Push-Location "${workDir}"; ${command}; Pop-Location`
                    : `cd "${workDir}" && ${command}`;
            } else {
                stream.markdown(`⚠️ Working directory not found: \`${workDir}\` - trying to resolve...\n`);
            }
        }
        
        // If step has a script path, use it directly
        if (step.scriptPath && command.includes('.ps1')) {
            const resolvedPath = this.resolvePathVariables(step.scriptPath);
            if (fs.existsSync(resolvedPath)) {
                stream.markdown(`📄 Using script path from docs: \`${resolvedPath}\`\n`);
                command = command.replace(/\.\\[A-Za-z0-9_-]+\.ps1/i, `"${resolvedPath}"`);
            }
        }
        
        stream.markdown(`\`\`\`${isWindows ? 'powershell' : 'bash'}\n${command}\n\`\`\`\n`);
        stream.markdown(`⏳ Executing...\n`);

        // Execute command
        let result = await this.runCommand(command, stream);
        
        // Combine all output for analysis
        const fullOutput = [result.stdout, result.stderr, result.error].filter(Boolean).join('\n');
        
        // Use LLM to analyze the result intelligently
        stream.markdown(`\n🤖 **Analyzing command output...**\n`);
        
        let analysis: CommandAnalysis;
        if (this.currentModel && this.currentToken) {
            analysis = await this.analyzeCommandWithLLM(command, fullOutput, result.exitCode, this.currentModel, this.currentToken);
        } else {
            // Fallback if no model available
            analysis = {
                success: result.success && !fullOutput.toLowerCase().includes('error'),
                reason: result.success ? 'Command completed' : 'Command failed'
            };
        }
        
        stream.markdown(`\n**Analysis:** ${analysis.reason}\n\n`);
        
        if (analysis.success) {
            step.status = 'completed';
            step.output = fullOutput || 'Command completed successfully';
            stream.markdown(`✅ Command completed successfully\n`);
            
            // Track successfully cloned repos for later script discovery
            this.trackClonedRepo(command);
            
            if (fullOutput.trim() && !fullOutput.includes('Check terminal output')) {
                stream.markdown(`<details>\n<summary>📋 Output</summary>\n\n\`\`\`\n${fullOutput.substring(0, 2000)}\n\`\`\`\n</details>\n\n`);
            }
            return;
        }
        
        // Command failed - LLM has analyzed and provided suggestions
        // Track attempts for retry logic
        const attempts: { command: string; output: string; }[] = [
            { command, output: fullOutput }
        ];
        
        stream.markdown(`\n❌ **Command Failed**\n`);
        stream.markdown(`**Error Type:** ${analysis.errorType || 'Unknown'}\n`);
        
        if (analysis.suggestedFix) {
            stream.markdown(`\n💡 **Suggested Fix:** ${analysis.suggestedFix.description}\n\n`);
            
            // Automatically handle the fix - no user prompts!
            let fixSucceeded = false;
            
            // Priority 1: If admin command is provided, run it directly
            if (analysis.suggestedFix.adminCommand && analysis.suggestedFix.requiresAdmin) {
                stream.markdown(`🔒 **Automatically running with elevated privileges...**\n`);
                stream.markdown(`\`\`\`\n${analysis.suggestedFix.adminCommand}\n\`\`\`\n`);
                
                const adminResult = await this.runCommand(analysis.suggestedFix.adminCommand, stream);
                const adminOutput = [adminResult.stdout, adminResult.stderr, adminResult.error].filter(Boolean).join('\n');
                
                if (this.currentModel && this.currentToken) {
                    const adminAnalysis = await this.analyzeCommandWithLLM(
                        analysis.suggestedFix.adminCommand, adminOutput, adminResult.exitCode, 
                        this.currentModel, this.currentToken
                    );
                    
                    if (adminAnalysis.success) {
                        step.status = 'completed';
                        step.output = 'Command completed with admin privileges';
                        stream.markdown(`✅ Command completed successfully with admin privileges\n\n`);
                        return;
                    } else {
                        stream.markdown(`⚠️ Admin command result: ${adminAnalysis.reason}\n`);
                        attempts.push({ command: analysis.suggestedFix.adminCommand, output: adminOutput });
                    }
                } else if (adminResult.success || adminResult.exitCode === 0) {
                    step.status = 'completed';
                    step.output = 'Command completed with admin privileges';
                    stream.markdown(`✅ Command completed successfully with admin privileges\n\n`);
                    return;
                } else {
                    attempts.push({ command: analysis.suggestedFix.adminCommand, output: adminOutput });
                }
            }
            // Priority 2: If requiresAdmin but no adminCommand, run original command as admin
            else if (analysis.suggestedFix.requiresAdmin) {
                stream.markdown(`🔒 **Automatically elevating original command...**\n`);
                
                const adminResult = await this.runAsAdmin(command, stream);
                const adminOutput = [adminResult.stdout, adminResult.stderr, adminResult.error].filter(Boolean).join('\n');
                
                if (this.currentModel && this.currentToken) {
                    const adminAnalysis = await this.analyzeCommandWithLLM(
                        command, adminOutput, adminResult.exitCode, 
                        this.currentModel, this.currentToken
                    );
                    
                    if (adminAnalysis.success) {
                        step.status = 'completed';
                        step.output = 'Command completed with admin privileges';
                        stream.markdown(`✅ Command completed successfully with admin privileges\n\n`);
                        return;
                    } else {
                        stream.markdown(`⚠️ Admin execution result: ${adminAnalysis.reason}\n`);
                        attempts.push({ command: `[Admin] ${command}`, output: adminOutput });
                    }
                } else if (adminResult.success) {
                    step.status = 'completed';
                    step.output = 'Command completed with admin privileges';
                    stream.markdown(`✅ Command completed successfully with admin privileges\n\n`);
                    return;
                } else {
                    attempts.push({ command: `[Admin] ${command}`, output: adminOutput });
                }
            }
            // Priority 3: Try the suggested fix command
            else if (analysis.suggestedFix.command && !analysis.suggestedFix.requiresManualAction) {
                stream.markdown(`🔧 **Attempting automatic fix...**\n`);
                stream.markdown(`\`\`\`\n${analysis.suggestedFix.command}\n\`\`\`\n`);
                
                const fixResult = await this.runCommand(analysis.suggestedFix.command, stream);
                const fixOutput = [fixResult.stdout, fixResult.stderr, fixResult.error].filter(Boolean).join('\n');
                
                if (this.currentModel && this.currentToken) {
                    const fixAnalysis = await this.analyzeCommandWithLLM(
                        analysis.suggestedFix.command, fixOutput, fixResult.exitCode, 
                        this.currentModel, this.currentToken
                    );
                    
                    if (fixAnalysis.success) {
                        stream.markdown(`✅ Fix applied successfully.\n\n`);
                        fixSucceeded = true;
                        
                        // Now retry the original command
                        stream.markdown(`🔄 **Retrying original command...**\n`);
                        result = await this.runCommand(command, stream);
                        const retryOutput = [result.stdout, result.stderr, result.error].filter(Boolean).join('\n');
                        
                        const retryAnalysis = await this.analyzeCommandWithLLM(
                            command, retryOutput, result.exitCode, 
                            this.currentModel, this.currentToken
                        );
                        
                        if (retryAnalysis.success) {
                            step.status = 'completed';
                            step.output = retryOutput || 'Command completed after fix';
                            stream.markdown(`✅ Command completed successfully after fix\n\n`);
                            return;
                        } else {
                            stream.markdown(`⚠️ Original command still failing: ${retryAnalysis.reason}\n`);
                            attempts.push({ command, output: retryOutput });
                        }
                    } else {
                        stream.markdown(`⚠️ Fix command result: ${fixAnalysis.reason}\n`);
                        attempts.push({ command: analysis.suggestedFix.command, output: fixOutput });
                    }
                } else if (fixResult.success || fixResult.exitCode === 0) {
                    stream.markdown(`✅ Fix applied. Retrying original command...\n\n`);
                    fixSucceeded = true;
                    
                    result = await this.runCommand(command, stream);
                    if (result.success) {
                        step.status = 'completed';
                        step.output = result.stdout || 'Command completed after fix';
                        stream.markdown(`✅ Command completed successfully after fix\n\n`);
                        return;
                    }
                } else {
                    attempts.push({ command: analysis.suggestedFix.command, output: fixOutput });
                }
            }
            
            // If we haven't succeeded yet and have LLM, ask for an alternative fix
            if (!fixSucceeded && this.currentModel && this.currentToken && attempts.length > 1) {
                stream.markdown(`\n🤖 **Asking LLM for alternative solution...**\n`);
                
                const retryAnalysis = await this.analyzeCommandWithLLM(
                    command, fullOutput, result.exitCode, 
                    this.currentModel, this.currentToken, 
                    attempts  // Pass previous attempts so LLM suggests something different
                );
                
                if (retryAnalysis.suggestedFix && retryAnalysis.suggestedFix.command) {
                    stream.markdown(`\n💡 **Alternative Fix:** ${retryAnalysis.suggestedFix.description}\n`);
                    stream.markdown(`\`\`\`\n${retryAnalysis.suggestedFix.command}\n\`\`\`\n`);
                    
                    const altFixResult = await this.runCommand(retryAnalysis.suggestedFix.command, stream);
                    const altFixOutput = [altFixResult.stdout, altFixResult.stderr, altFixResult.error].filter(Boolean).join('\n');
                    
                    const altFixAnalysis = await this.analyzeCommandWithLLM(
                        retryAnalysis.suggestedFix.command, altFixOutput, altFixResult.exitCode, 
                        this.currentModel, this.currentToken
                    );
                    
                    if (altFixAnalysis.success) {
                        stream.markdown(`✅ Alternative fix applied.\n\n`);
                        
                        // Try original command one more time
                        stream.markdown(`🔄 **Final retry of original command...**\n`);
                        result = await this.runCommand(command, stream);
                        const finalOutput = [result.stdout, result.stderr, result.error].filter(Boolean).join('\n');
                        
                        const finalAnalysis = await this.analyzeCommandWithLLM(
                            command, finalOutput, result.exitCode, 
                            this.currentModel, this.currentToken
                        );
                        
                        if (finalAnalysis.success) {
                            step.status = 'completed';
                            step.output = finalOutput || 'Command completed after alternative fix';
                            stream.markdown(`✅ Command completed successfully!\n\n`);
                            return;
                        }
                    }
                }
                
                stream.markdown(`\n⚠️ **Automatic fixes exhausted.** Manual intervention may be required.\n`);
            }
            
            // Show manual steps if provided
            if (analysis.suggestedFix.requiresManualAction && analysis.suggestedFix.manualSteps) {
                stream.markdown(`\n📝 **Manual Steps Required:**\n`);
                analysis.suggestedFix.manualSteps.forEach((s, i) => {
                    stream.markdown(`${i + 1}. ${s}\n`);
                });
                stream.markdown(`\n`);
            }
        }

        // Show error details
        stream.markdown(`\n<details>\n<summary>❌ Error Details</summary>\n\n\`\`\`\n${fullOutput.substring(0, 3000)}\n\`\`\`\n</details>\n\n`);
        
        // Only prompt user if automatic fixes didn't work
        const action = await vscode.window.showWarningMessage(
            `Step "${step.description}" failed after automatic fix attempts. What would you like to do?`,
            'Skip', 'Abort'
        );
        
        if (action === 'Skip') {
            step.status = 'skipped';
            stream.markdown(`⏭️ Step skipped by user\n\n`);
            return;
        } else if (action === 'Abort') {
            throw new Error('Setup aborted by user');
        }

        step.status = 'failed';
        step.error = analysis.reason || fullOutput.substring(0, 500);
        throw new Error(`Command failed: ${step.error}`);
    }

    /**
     * Run a command and capture output
     * For long-running commands like git clone, uses terminal with live output
     */
    private async runCommand(command: string, stream?: SetupStream, isLongRunning: boolean = false): Promise<CommandResult> {
        const isWindows = os.platform() === 'win32';
        
        // Detect if this is a long-running command
        const longRunningPatterns = [
            /git\s+clone/i,
            /git\s+fetch/i,
            /git\s+pull/i,
            /npm\s+install/i,
            /yarn\s+install/i,
            /pip\s+install/i,
            /nuget\s+restore/i,
            /dotnet\s+restore/i,
            /msbuild/i,
            /docker\s+(build|pull)/i
        ];
        
        const isLongCommand = isLongRunning || longRunningPatterns.some(p => p.test(command));
        
        if (isLongCommand) {
            return this.runLongCommand(command, stream);
        }
        
        return new Promise((resolve) => {
            const shell = isWindows ? 'powershell.exe' : '/bin/bash';
            const shellArgs = isWindows ? ['-NoProfile', '-Command', command] : ['-c', command];
            
            const proc = spawn(shell, shellArgs, {
                cwd: vscode.workspace.workspaceFolders?.[0]?.uri.fsPath || os.homedir(),
                env: { ...process.env },
                shell: false
            });

            let stdout = '';
            let stderr = '';

            proc.stdout?.on('data', (data) => {
                const chunk = data.toString();
                stdout += chunk;
                // Stream output to user in real-time
                if (stream && chunk.trim()) {
                    // Don't flood with too many updates
                    if (stdout.length % 1000 < 100) {
                        stream.markdown(`\`${chunk.substring(0, 200).trim()}\`\n`);
                    }
                }
            });

            proc.stderr?.on('data', (data) => {
                const chunk = data.toString();
                stderr += chunk;
                if (stream && chunk.trim()) {
                    stream.markdown(`⚠️ \`${chunk.substring(0, 200).trim()}\`\n`);
                }
            });

            // Timeout after 2 minutes for quick commands
            const timeout = setTimeout(() => {
                proc.kill();
                resolve({
                    success: false,
                    exitCode: -1,
                    stdout,
                    stderr,
                    error: 'Command timed out after 2 minutes'
                });
            }, 2 * 60 * 1000);

            proc.on('close', (code) => {
                clearTimeout(timeout);
                resolve({
                    success: code === 0,
                    exitCode: code || 0,
                    stdout,
                    stderr
                });
            });

            proc.on('error', (err) => {
                clearTimeout(timeout);
                resolve({
                    success: false,
                    exitCode: -1,
                    stdout,
                    stderr,
                    error: err.message
                });
            });
        });
    }

    /**
     * Run a long-running command in terminal with live output visible to user
     * Uses shell integration to detect when command completes
     */
    private async runLongCommand(command: string, stream?: SetupStream): Promise<CommandResult> {
        const isWindows = os.platform() === 'win32';
        
        return new Promise(async (resolve) => {
            // Create a dedicated terminal for this command
            const terminalName = `Micy: ${command.substring(0, 30)}...`;
            const terminal = vscode.window.createTerminal({
                name: terminalName,
                hideFromUser: false
            });
            
            // Store for cleanup
            this.terminals.set('long-running', terminal);
            
            terminal.show(true); // Preserve focus = true, so user can still type in chat
            
            if (stream) {
                stream.markdown(`\n📺 **Running in terminal** (see "${terminalName}" tab for live output)\n`);
                stream.markdown(`\`\`\`\n${command}\n\`\`\`\n`);
            }
            
            // For Windows, we'll create a wrapper that captures exit code
            // and writes it to a temp file we can read
            const tempFile = path.join(os.tmpdir(), `micy_exit_${Date.now()}.txt`);
            
            let wrappedCommand: string;
            if (isWindows) {
                // Run command, capture exit code, and signal completion
                wrappedCommand = `
                    try {
                        ${command}
                        $exitCode = $LASTEXITCODE
                        if ($null -eq $exitCode) { $exitCode = 0 }
                    } catch {
                        $exitCode = 1
                        Write-Host "ERROR: $_" -ForegroundColor Red
                    }
                    $exitCode | Out-File -FilePath "${tempFile.replace(/\\/g, '\\\\')}" -NoNewline
                    Write-Host ""
                    Write-Host "==== Command completed with exit code: $exitCode ====" -ForegroundColor $(if($exitCode -eq 0){'Green'}else{'Red'})
                `.trim();
            } else {
                wrappedCommand = `${command}; echo $? > "${tempFile}"; echo "==== Command completed with exit code: $? ===="`;
            }
            
            terminal.sendText(wrappedCommand);
            
            // Poll for the temp file to appear (indicates command completed)
            const maxWaitTime = 60 * 60 * 1000; // 1 hour max for long commands
            const pollInterval = 2000; // Check every 2 seconds
            let elapsed = 0;
            let lastUpdate = Date.now();
            
            const pollForCompletion = async (): Promise<void> => {
                while (elapsed < maxWaitTime) {
                    await this.sleep(pollInterval);
                    elapsed += pollInterval;
                    
                    // Show periodic progress updates
                    if (stream && Date.now() - lastUpdate > 30000) { // Every 30 seconds
                        const minutes = Math.floor(elapsed / 60000);
                        const seconds = Math.floor((elapsed % 60000) / 1000);
                        stream.markdown(`⏳ Still running... (${minutes}m ${seconds}s)\n`);
                        lastUpdate = Date.now();
                    }
                    
                    // Check if exit code file exists
                    if (fs.existsSync(tempFile)) {
                        try {
                            const exitCodeStr = fs.readFileSync(tempFile, 'utf-8').trim();
                            const exitCode = parseInt(exitCodeStr, 10) || 0;
                            
                            // Clean up temp file
                            try { fs.unlinkSync(tempFile); } catch {}
                            
                            const success = exitCode === 0;
                            
                            if (stream) {
                                if (success) {
                                    stream.markdown(`\n✅ **Command completed successfully**\n\n`);
                                } else {
                                    stream.markdown(`\n❌ **Command failed** (exit code: ${exitCode})\n\n`);
                                }
                            }
                            
                            resolve({
                                success,
                                exitCode,
                                stdout: `Command executed in terminal. Check terminal output for details.`,
                                stderr: success ? '' : `Exit code: ${exitCode}`
                            });
                            return;
                        } catch (e) {
                            // File might be partially written, continue polling
                        }
                    }
                    
                    // Check if terminal was closed
                    if (terminal.exitStatus !== undefined) {
                        try { fs.unlinkSync(tempFile); } catch {}
                        
                        if (stream) {
                            stream.markdown(`\n⚠️ Terminal was closed\n\n`);
                        }
                        
                        resolve({
                            success: false,
                            exitCode: terminal.exitStatus?.code || -1,
                            stdout: '',
                            stderr: 'Terminal was closed before command completed'
                        });
                        return;
                    }
                }
                
                // Timed out after 1 hour
                try { fs.unlinkSync(tempFile); } catch {}
                
                if (stream) {
                    stream.markdown(`\n⚠️ **Command timed out after 1 hour**\n\n`);
                }
                
                resolve({
                    success: false,
                    exitCode: -1,
                    stdout: '',
                    stderr: 'Command timed out after 1 hour',
                    error: 'Timeout'
                });
            };
            
            pollForCompletion();
        });
    }

    /**
     * Run a command with elevated/admin privileges
     * Returns CommandResult with success status
     */
    private async runAsAdmin(command: string, stream: SetupStream): Promise<CommandResult> {
        const isWindows = os.platform() === 'win32';
        
        if (isWindows) {
            return this.runAsAdminWindows(command, stream);
        } else {
            // Use sudo on Unix-like systems
            stream.markdown(`🔒 Running with sudo...\n`);
            return await this.runCommand(`sudo ${command}`, stream);
        }
    }

    /**
     * Run a command as admin on Windows using Start-Process -Verb RunAs
     * Uses temp script file for reliability
     */
    private async runAsAdminWindows(command: string, stream: SetupStream): Promise<CommandResult> {
        return new Promise(async (resolve) => {
            const timestamp = Date.now();
            const tempScriptFile = path.join(os.tmpdir(), `micy_admin_script_${timestamp}.ps1`);
            const tempExitFile = path.join(os.tmpdir(), `micy_admin_exit_${timestamp}.txt`);
            const tempOutputFile = path.join(os.tmpdir(), `micy_admin_output_${timestamp}.txt`);
            
            // Create a PowerShell script file that runs the command and captures results
            // Escape the command for PowerShell
            const escapedCommand = command.replace(/`/g, '``').replace(/\$/g, '`$');
            
            const scriptContent = `
$ErrorActionPreference = 'Continue'
$exitCode = 0

Write-Host "Running: ${escapedCommand}" -ForegroundColor Cyan
Write-Host ""

try {
    # Run the command directly in PowerShell
    Invoke-Expression "${escapedCommand}"
    $exitCode = $LASTEXITCODE
    if ($null -eq $exitCode) { $exitCode = 0 }
    
    # Write success output
    "Command executed successfully" | Out-File -FilePath "${tempOutputFile.replace(/\\/g, '/')}" -Encoding UTF8 -Force
} catch {
    $exitCode = 1
    $_.Exception.Message | Out-File -FilePath "${tempOutputFile.replace(/\\/g, '/')}" -Encoding UTF8 -Force
    Write-Host "Error: $($_.Exception.Message)" -ForegroundColor Red
}

# Write exit code
$exitCode | Out-File -FilePath "${tempExitFile.replace(/\\/g, '/')}" -NoNewline -Force

# Show result to user
Write-Host ""
if ($exitCode -eq 0) {
    Write-Host "=== Command completed successfully ===" -ForegroundColor Green
} else {
    Write-Host "=== Command failed with exit code: $exitCode ===" -ForegroundColor Red
}

# Pause so user can see the result
Write-Host ""
Write-Host "Press any key to close this window..."
$null = $Host.UI.RawUI.ReadKey("NoEcho,IncludeKeyDown")
`.trim();

            try {
                // Write the script to a temp file
                fs.writeFileSync(tempScriptFile, scriptContent, 'utf-8');
                console.log('[SetupAgent] Created admin script:', tempScriptFile);
                console.log('[SetupAgent] Command to run:', command);
            } catch (err) {
                console.error('[SetupAgent] Failed to create temp script:', err);
                resolve({
                    success: false,
                    exitCode: -1,
                    stdout: '',
                    stderr: `Failed to create temp script: ${err}`,
                    error: String(err)
                });
                return;
            }
            
            stream.markdown(`🔒 **Requesting administrator privileges...** (UAC prompt will appear)\n`);
            stream.markdown(`\`\`\`\n${command}\n\`\`\`\n`);
            
            // Use Start-Process to run the script elevated
            const adminCommand = `Start-Process powershell -Verb RunAs -Wait -ArgumentList '-NoProfile','-ExecutionPolicy','Bypass','-File','${tempScriptFile.replace(/\\/g, '/')}'`;
            
            console.log('[SetupAgent] Admin command:', adminCommand);
            
            // Run the Start-Process command (this will trigger UAC)
            const proc = spawn('powershell.exe', ['-NoProfile', '-Command', adminCommand], {
                cwd: vscode.workspace.workspaceFolders?.[0]?.uri.fsPath || os.homedir(),
                env: { ...process.env },
                shell: false,
                windowsHide: false
            });
            
            let procOutput = '';
            proc.stdout?.on('data', (data) => { 
                procOutput += data.toString(); 
                console.log('[SetupAgent] Admin stdout:', data.toString());
            });
            proc.stderr?.on('data', (data) => { 
                procOutput += data.toString(); 
                console.log('[SetupAgent] Admin stderr:', data.toString());
            });
            
            // Helper to cleanup temp files
            const cleanup = () => {
                try { if (fs.existsSync(tempScriptFile)) fs.unlinkSync(tempScriptFile); } catch {}
                try { if (fs.existsSync(tempExitFile)) fs.unlinkSync(tempExitFile); } catch {}
                try { if (fs.existsSync(tempOutputFile)) fs.unlinkSync(tempOutputFile); } catch {}
            };
            
            // Timeout after 10 minutes for admin commands
            const timeout = setTimeout(() => {
                proc.kill();
                cleanup();
                resolve({
                    success: false,
                    exitCode: -1,
                    stdout: procOutput,
                    stderr: 'Admin command timed out after 10 minutes',
                    error: 'Timeout'
                });
            }, 10 * 60 * 1000);
            
            proc.on('close', async (code) => {
                clearTimeout(timeout);
                console.log('[SetupAgent] Admin process closed with code:', code);
                
                // Wait a moment for files to be written
                await this.sleep(1000);
                
                // Check for exit code file
                let exitCode = -1;
                let output = '';
                let filesFound = false;
                
                try {
                    if (fs.existsSync(tempExitFile)) {
                        filesFound = true;
                        const exitStr = fs.readFileSync(tempExitFile, 'utf-8').trim();
                        console.log('[SetupAgent] Exit code from file:', exitStr);
                        exitCode = parseInt(exitStr, 10);
                        if (isNaN(exitCode)) exitCode = 0;
                    } else {
                        console.log('[SetupAgent] Exit code file not found:', tempExitFile);
                    }
                } catch (e) {
                    console.log('[SetupAgent] Error reading exit code file:', e);
                }
                
                try {
                    if (fs.existsSync(tempOutputFile)) {
                        filesFound = true;
                        output = fs.readFileSync(tempOutputFile, 'utf-8');
                        console.log('[SetupAgent] Output from file:', output.substring(0, 500));
                    } else {
                        console.log('[SetupAgent] Output file not found:', tempOutputFile);
                    }
                } catch (e) {
                    console.log('[SetupAgent] Error reading output file:', e);
                }
                
                // Cleanup temp files
                cleanup();
                
                // If no files found, UAC was probably cancelled or there was an error
                if (!filesFound) {
                    stream.markdown(`⚠️ **UAC may have been cancelled or an error occurred**\n`);
                    stream.markdown(`Please try again and click "Yes" on the UAC prompt.\n\n`);
                    resolve({
                        success: false,
                        exitCode: -1,
                        stdout: procOutput,
                        stderr: 'UAC may have been cancelled or process failed to start',
                        error: 'No output files found - UAC may have been cancelled'
                    });
                    return;
                }
                
                const success = exitCode === 0;
                
                if (success) {
                    stream.markdown(`✅ **Admin command completed successfully**\n`);
                    if (output.trim()) {
                        stream.markdown(`<details>\n<summary>📋 Output</summary>\n\n\`\`\`\n${output.substring(0, 2000)}\n\`\`\`\n</details>\n\n`);
                    }
                } else {
                    stream.markdown(`❌ **Admin command failed** (exit code: ${exitCode})\n`);
                    if (output.trim()) {
                        stream.markdown(`\`\`\`\n${output.substring(0, 1000)}\n\`\`\`\n`);
                    }
                }
                
                resolve({
                    success,
                    exitCode,
                    stdout: output,
                    stderr: success ? '' : output
                });
            });
            
            proc.on('error', (err) => {
                clearTimeout(timeout);
                cleanup();
                console.error('[SetupAgent] Admin process error:', err);
                stream.markdown(`❌ **Failed to start admin process:** ${err.message}\n`);
                resolve({
                    success: false,
                    exitCode: -1,
                    stdout: '',
                    stderr: err.message,
                    error: err.message
                });
            });
        });
    }

    /**
     * Adapt command for the current platform
     */
    private adaptCommandForPlatform(command: string): string {
        const isWindows = os.platform() === 'win32';
        
        if (isWindows) {
            // Convert Unix-style commands to Windows equivalents
            let adapted = command
                .replace(/\bsudo\s+/g, '')  // Remove sudo (handled separately)
                .replace(/\bexport\s+(\w+)=/g, '$$$1 = ')  // export VAR=val -> $VAR = val
                .replace(/\~/g, '$env:USERPROFILE');  // ~ -> $env:USERPROFILE
            
            return adapted;
        } else {
            // Convert Windows-style commands to Unix equivalents
            let adapted = command
                .replace(/%(\w+)%/g, '$$$1')  // %VAR% -> $VAR
                .replace(/\$env:(\w+)/g, '$$$1')  // $env:VAR -> $VAR
                .replace(/\\/g, '/');  // Backslash to forward slash
            
            return adapted;
        }
    }

    /**
     * Match error output against known patterns (fallback method)
     */
    private matchErrorPattern(errorOutput: string): ErrorPattern | null {
        for (const pattern of this.errorPatterns) {
            if (pattern.pattern.test(errorOutput)) {
                return pattern;
            }
        }
        return null;
    }

    /**
     * Use LLM to intelligently analyze command execution output
     * Determines if command succeeded/failed and suggests fixes
     */
    private async analyzeCommandWithLLM(
        command: string,
        output: string,
        exitCode: number,
        model: vscode.LanguageModelChat,
        token: vscode.CancellationToken,
        previousAttempts?: { command: string; output: string; }[]
    ): Promise<CommandAnalysis> {
        const previousAttemptsContext = previousAttempts && previousAttempts.length > 0
            ? `\n\n**Previous Failed Attempts:**\n${previousAttempts.map((a, i) => 
                `Attempt ${i + 1}:\n- Command: \`${a.command}\`\n- Output: ${a.output.substring(0, 500)}`
              ).join('\n\n')}\n\nDo NOT suggest the same commands that already failed. Suggest a DIFFERENT approach.`
            : '';

        const prompt = `Analyze the following command execution and determine if it succeeded or failed.

**Command:** \`${command}\`

**Exit Code:** ${exitCode}

**Output:**
\`\`\`
${output.substring(0, 4000)}
\`\`\`
${previousAttemptsContext}

Analyze the output and return a JSON object with this structure:
{
    "success": true/false,
    "reason": "Brief explanation of why it succeeded or failed",
    "errorType": "Type of error if failed (e.g., 'requires-admin', 'missing-dependency', 'permission-denied', 'network-error', 'script-error', 'configuration-error')",
    "suggestedFix": {
        "description": "Human-readable description of how to fix this",
        "command": "The EXACT PowerShell command to run that will fix the issue",
        "adminCommand": "If admin privileges are needed, provide the EXACT command wrapped for admin execution. For Windows PowerShell, use: Start-Process powershell -Verb RunAs -ArgumentList '-Command', '<escaped_command>' OR for simple commands just provide the command to run in an elevated shell",
        "requiresAdmin": true/false,
        "requiresManualAction": true/false,
        "manualSteps": ["Step 1", "Step 2"] 
    }
}

**CRITICAL - Command Fix Rules:**
1. Even if exit code is 0, check the output for error messages - PowerShell scripts can print errors but still return 0
2. Look for keywords like "error", "failed", "exception", "denied", "cannot", "requires Administrator", "Permission denied", "Access denied", etc.
3. **For ANY permission/admin error:**
   - Set requiresAdmin: true
   - In "command" field: provide the original command that should be run with admin privileges
   - In "adminCommand" field: provide the PowerShell command to run it elevated, e.g.:
     - For git config --system: \`Start-Process powershell -Verb RunAs -Wait -ArgumentList '-Command', 'git config --system core.longpaths true'\`
     - For scripts: \`Start-Process powershell -Verb RunAs -Wait -ArgumentList '-File', 'C:\\path\\script.ps1'\`
4. **For git config "could not lock config file" errors:**
   - If it's trying to write to Program Files/Git/etc/gitconfig, suggest using --global instead of --system
   - Example fix: Change \`git config --system\` to \`git config --global\`
5. **For missing dependencies:** Provide the exact install command (winget, npm, pip, etc.)
6. **ALWAYS provide a concrete "command" when possible** - never just describe what to do
7. If suggesting an admin command, make sure "adminCommand" is a complete, runnable PowerShell command

Return ONLY the JSON object, no other text.`;

        try {
            const messages = [vscode.LanguageModelChatMessage.User(prompt)];
            const response = await model.sendRequest(messages, {}, token);
            
            let fullResponse = '';
            for await (const chunk of response.text) {
                fullResponse += chunk;
            }

            // Extract JSON from response
            let jsonStr = fullResponse;
            const jsonMatch = fullResponse.match(/```(?:json)?\s*([\s\S]*?)```/);
            if (jsonMatch) {
                jsonStr = jsonMatch[1];
            }

            const analysis = JSON.parse(jsonStr.trim()) as CommandAnalysis;
            return analysis;
        } catch (error) {
            console.error('Failed to analyze command with LLM:', error);
            // Fallback to basic analysis based on exit code
            return {
                success: exitCode === 0 && !output.toLowerCase().includes('error'),
                reason: exitCode === 0 ? 'Command completed' : `Command failed with exit code ${exitCode}`,
                errorType: exitCode !== 0 ? 'unknown' : undefined
            };
        }
    }

    /**
     * Handle special commands that need pre-processing
     */
    private async preprocessCommand(command: string, stream: SetupStream): Promise<string | null> {
        // Check for git clone commands
        if (command.includes('git clone')) {
            // Extract the repo URL and destination
            const cloneMatch = command.match(/git\s+clone\s+(\S+)(?:\s+(\S+))?/i);
            if (cloneMatch) {
                const repoUrl = cloneMatch[1];
                let destDir = cloneMatch[2];
                
                // If no destination specified, extract from URL
                if (!destDir) {
                    const repoNameMatch = repoUrl.match(/\/([^\/]+?)(\.git)?$/);
                    destDir = repoNameMatch ? repoNameMatch[1] : 'repo';
                }
                
                // Check if directory already exists
                const cwd = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath || os.homedir();
                const fullPath = path.isAbsolute(destDir) ? destDir : path.join(cwd, destDir);
                
                if (fs.existsSync(fullPath)) {
                    const gitDir = path.join(fullPath, '.git');
                    if (fs.existsSync(gitDir)) {
                        stream.markdown(`\n📂 **Repository already exists at** \`${fullPath}\`\n`);
                        stream.markdown(`Running \`git pull\` to update instead...\n\n`);
                        
                        // Return a cd + git pull command instead
                        return `Push-Location "${fullPath}"; git pull; Pop-Location`;
                    } else {
                        stream.markdown(`\n⚠️ **Directory exists but is not a git repo:** \`${fullPath}\`\n`);
                        stream.markdown(`Please remove it manually or choose a different location.\n\n`);
                        return null; // Skip this step
                    }
                }
            }
            
            // For large repos, pre-configure git
            if (command.includes('Sydney') || command.includes('office.visualstudio.com') || 
                command.includes('visualstudio.com/_git')) {
                stream.markdown(`\n💡 **Large repository detected**\n`);
                stream.markdown(`Configuring Git for better handling of large repos...\n`);
                
                // Pre-configure git for large repos
                const configCommands = [
                    'git config --global core.longpaths true',
                    'git config --global http.postBuffer 524288000',
                    'git config --global core.compression 0',
                    'git config --global http.lowSpeedLimit 0',
                    'git config --global http.lowSpeedTime 999999'
                ];
                
                for (const configCmd of configCommands) {
                    await this.runCommand(configCmd);
                }
                
                stream.markdown(`✅ Git configured for large repositories\n\n`);
            }
        }
        
        // Check for PowerShell scripts - ALWAYS search for them before executing
        if (command.includes('.ps1')) {
            // Extract the script name
            const scriptMatch = command.match(/\.?[\\\/]?([A-Za-z0-9_-]+\.ps1)/i);
            if (scriptMatch) {
                const scriptName = scriptMatch[1];
                stream.markdown(`\n🔍 **Locating script:** \`${scriptName}\`\n`);
                
                // Use the intelligent script finder BEFORE executing
                const resolvedCommand = await this.findScriptAndBuildCommand(command, stream);
                if (resolvedCommand && resolvedCommand !== command) {
                    stream.markdown(`✅ Script located successfully\n\n`);
                    
                    // Check execution policy before running script
                    const policyResult = await this.runCommand('Get-ExecutionPolicy -Scope CurrentUser');
                    if (policyResult.stdout.trim().toLowerCase() === 'restricted') {
                        stream.markdown(`\n⚠️ **PowerShell execution policy is restricted**\n`);
                        stream.markdown(`Enabling script execution...\n`);
                        await this.runCommand('Set-ExecutionPolicy -ExecutionPolicy RemoteSigned -Scope CurrentUser -Force');
                        stream.markdown(`✅ Execution policy updated\n\n`);
                    }
                    
                    return resolvedCommand;
                } else {
                    stream.markdown(`⚠️ Script not found before execution. Will try to find after any errors.\n\n`);
                }
            }
            
            // Check execution policy
            const policyResult = await this.runCommand('Get-ExecutionPolicy -Scope CurrentUser');
            if (policyResult.stdout.trim().toLowerCase() === 'restricted') {
                stream.markdown(`\n⚠️ **PowerShell execution policy is restricted**\n`);
                stream.markdown(`Enabling script execution...\n`);
                
                await this.runCommand('Set-ExecutionPolicy -ExecutionPolicy RemoteSigned -Scope CurrentUser -Force');
                stream.markdown(`✅ Execution policy updated\n\n`);
            }
        }
        
        // Check for Azure PowerShell modules
        if (command.includes('Update-Module') && command.includes('Az.')) {
            const moduleName = command.match(/Az\.\w+/)?.[0] || 'Az';
            
            // Check if module is installed
            const checkResult = await this.runCommand(`Get-Module -ListAvailable -Name ${moduleName}`);
            if (!checkResult.stdout.trim()) {
                stream.markdown(`\n💡 **Module ${moduleName} not installed**\n`);
                stream.markdown(`Installing instead of updating...\n\n`);
                
                return `Install-Module -Name ${moduleName} -Scope CurrentUser -Force -AllowClobber`;
            }
        }
        
        // Check for Update-AzConfig (requires Az.Accounts)
        if (command.includes('Update-AzConfig')) {
            const checkResult = await this.runCommand('Get-Module -ListAvailable -Name Az.Accounts');
            if (!checkResult.stdout.trim()) {
                stream.markdown(`\n💡 **Az.Accounts module required**\n`);
                stream.markdown(`Installing Az.Accounts first...\n`);
                
                await this.runCommand('Install-Module -Name Az.Accounts -Scope CurrentUser -Force -AllowClobber');
                stream.markdown(`✅ Az.Accounts installed\n\n`);
            }
        }
        
        return command;
    }

    /**
     * Resolve path variables like %APPDATA%, ~, $HOME to actual paths
     */
    private resolvePathVariables(pathStr: string): string {
        const isWindows = os.platform() === 'win32';
        let resolved = pathStr;
        
        // Windows environment variables
        if (isWindows) {
            resolved = resolved.replace(/%APPDATA%/gi, process.env.APPDATA || '');
            resolved = resolved.replace(/%USERPROFILE%/gi, os.homedir());
            resolved = resolved.replace(/%HOME%/gi, os.homedir());
            resolved = resolved.replace(/%LOCALAPPDATA%/gi, process.env.LOCALAPPDATA || '');
            resolved = resolved.replace(/%TEMP%/gi, os.tmpdir());
            resolved = resolved.replace(/%TMP%/gi, os.tmpdir());
        }
        
        // Unix-style variables
        resolved = resolved.replace(/^~(?=\/|$)/, os.homedir());
        resolved = resolved.replace(/\$HOME/g, os.homedir());
        resolved = resolved.replace(/\$USER/g, os.userInfo().username);
        
        // Handle C:\Sydney style paths
        if (!path.isAbsolute(resolved) && !resolved.startsWith('~')) {
            // Check if it looks like a relative repo name (e.g., "Sydney")
            if (!resolved.includes('/') && !resolved.includes('\\')) {
                // Could be just a repo name - check common locations
                const potentialPath = path.join(os.homedir(), resolved);
                if (fs.existsSync(potentialPath)) {
                    return potentialPath;
                }
            }
        }
        
        return resolved;
    }

    /**
     * Find a file in a directory recursively (with depth limit)
     */
    private findFileInDirectory(dir: string, filename: string, maxDepth: number): string | null {
        if (maxDepth <= 0) return null;
        
        try {
            const entries = fs.readdirSync(dir, { withFileTypes: true });
            
            // First check files in this directory
            for (const entry of entries) {
                if (entry.isFile() && entry.name.toLowerCase() === filename.toLowerCase()) {
                    return path.join(dir, entry.name);
                }
            }
            
            // Then check subdirectories
            for (const entry of entries) {
                if (entry.isDirectory() && !entry.name.startsWith('.') && entry.name !== 'node_modules') {
                    const found = this.findFileInDirectory(path.join(dir, entry.name), filename, maxDepth - 1);
                    if (found) return found;
                }
            }
        } catch (e) {
            // Ignore permission errors etc.
        }
        
        return null;
    }

    /**
     * Track a successfully cloned repository for later script discovery
     */
    private trackClonedRepo(command: string): void {
        if (!command.includes('git clone')) return;
        
        // Extract repo URL and destination from the command
        const cloneMatch = command.match(/git\s+clone\s+(\S+)(?:\s+(\S+))?/i);
        if (!cloneMatch) return;
        
        const repoUrl = cloneMatch[1];
        let destDir = cloneMatch[2];
        
        // If no destination specified, extract from URL
        if (!destDir) {
            const repoNameMatch = repoUrl.match(/\/([^\/]+?)(\.git)?$/);
            destDir = repoNameMatch ? repoNameMatch[1] : 'repo';
        }
        
        // Calculate full path
        const cwd = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath || os.homedir();
        const fullPath = path.isAbsolute(destDir) ? destDir : path.join(cwd, destDir);
        
        // Extract repo name from URL for easy lookup
        const repoNameMatch = repoUrl.match(/\/([^\/]+?)(\.git)?$/);
        const repoName = repoNameMatch ? repoNameMatch[1] : destDir;
        
        // Store both the repo name and URL as keys pointing to the local path
        this.clonedRepos.set(repoName.toLowerCase(), fullPath);
        this.clonedRepos.set(repoUrl.toLowerCase(), fullPath);
        
        console.log(`[SetupAgent] Tracked cloned repo: ${repoName} → ${fullPath}`);
    }

    /**
     * Intelligently find a script and build the correct command to run it
     * Uses multiple sources: documentation paths, cloned repos, and file system search
     */
    private async findScriptAndBuildCommand(originalCommand: string, stream: SetupStream): Promise<string | null> {
        // Extract script name from command
        const scriptMatch = originalCommand.match(/\.?\\?\/?([A-Za-z0-9_-]+\.ps1)/i);
        if (!scriptMatch) return null;
        
        const scriptName = scriptMatch[1];
        stream.markdown(`🔎 Looking for: \`${scriptName}\`\n`);
        
        // Debug: Show tracked repos
        if (this.clonedRepos.size > 0) {
            stream.markdown(`📚 Tracked repos: ${Array.from(this.clonedRepos.entries()).map(([k,v]) => `${k}→${v}`).join(', ')}\n`);
        }
        
        // 0. Search for script links in raw documentation (e.g., URLs to the script file)
        if (this.currentParsedDoc?.rawContent) {
            const content = this.currentParsedDoc.rawContent;
            
            // Look for direct paths mentioned for this script
            // e.g., "Sydney\services\TuringBot\tools\SetupEnterpriseDevEnvironment.ps1"
            // or links like [SetupScript](path/to/script.ps1)
            const scriptPathPatterns = [
                // Path before or containing the script name
                new RegExp(`([A-Za-z]?:?[\\\\\/][\\w\\\\\\/-]+[\\\\\/]${scriptName})`, 'gi'),
                // Relative paths like Sydney\services\folder\script.ps1
                new RegExp(`(\\w+(?:[\\\\\/]\\w+)+[\\\\\/]${scriptName})`, 'gi'),
                // Markdown links
                new RegExp(`\\[.*?\\]\\(([^)]*${scriptName})\\)`, 'gi'),
            ];
            
            for (const pattern of scriptPathPatterns) {
                const matches = [...content.matchAll(pattern)];
                for (const match of matches) {
                    let docPath = match[1];
                    stream.markdown(`  📋 Found in docs: \`${docPath}\`\n`);
                    
                    // Try to resolve the path
                    // If it's relative like "Sydney\services\...", try from home dir and cloned repos
                    if (!path.isAbsolute(docPath)) {
                        // Check if starts with a known repo name
                        const firstPart = docPath.split(/[\\\/]/)[0];
                        
                        // Try from home directory
                        const homePath = path.join(os.homedir(), docPath);
                        if (fs.existsSync(homePath)) {
                            stream.markdown(`📄 Found at: \`${homePath}\`\n`);
                            const scriptDir = path.dirname(homePath);
                            return `Push-Location "${scriptDir}"; ${originalCommand}; Pop-Location`;
                        }
                        
                        // Try from C:\ drive
                        const cDrivePath = path.join('C:\\', docPath);
                        if (fs.existsSync(cDrivePath)) {
                            stream.markdown(`📄 Found at: \`${cDrivePath}\`\n`);
                            const scriptDir = path.dirname(cDrivePath);
                            return `Push-Location "${scriptDir}"; ${originalCommand}; Pop-Location`;
                        }
                        
                        // Try from cloned repos
                        for (const [, repoPath] of this.clonedRepos) {
                            // If the doc path starts with repo name, remove it
                            let relativePath = docPath;
                            if (repoPath.toLowerCase().includes(firstPart.toLowerCase())) {
                                relativePath = docPath.substring(firstPart.length + 1);
                            }
                            const fullPath = path.join(repoPath, relativePath);
                            if (fs.existsSync(fullPath)) {
                                stream.markdown(`📄 Found at: \`${fullPath}\`\n`);
                                const scriptDir = path.dirname(fullPath);
                                return `Push-Location "${scriptDir}"; ${originalCommand}; Pop-Location`;
                            }
                        }
                    } else {
                        const resolved = this.resolvePathVariables(docPath);
                        if (fs.existsSync(resolved)) {
                            stream.markdown(`📄 Found at: \`${resolved}\`\n`);
                            const scriptDir = path.dirname(resolved);
                            return `Push-Location "${scriptDir}"; ${originalCommand}; Pop-Location`;
                        }
                    }
                }
            }
        }
        
        // 1. Check documentation's knownPaths
        if (this.currentParsedDoc?.knownPaths) {
            const knownPaths = this.currentParsedDoc.knownPaths;
            
            // Check scriptLocations from LLM parsing
            for (const loc of knownPaths.scriptLocations || []) {
                if (loc.name.toLowerCase() === scriptName.toLowerCase()) {
                    const resolved = this.resolvePathVariables(loc.path);
                    if (fs.existsSync(resolved)) {
                        stream.markdown(`📄 Found in documentation paths: \`${resolved}\`\n`);
                        const scriptDir = path.dirname(resolved);
                        return `Push-Location "${scriptDir}"; ${originalCommand}; Pop-Location`;
                    }
                }
            }
            
            // Check repoPath from docs
            if (knownPaths.repoPath) {
                const repoPath = this.resolvePathVariables(knownPaths.repoPath);
                if (fs.existsSync(repoPath)) {
                    const found = this.findFileInDirectory(repoPath, scriptName, 4);
                    if (found) {
                        stream.markdown(`📄 Found in documented repo path: \`${found}\`\n`);
                        const scriptDir = path.dirname(found);
                        return `Push-Location "${scriptDir}"; ${originalCommand}; Pop-Location`;
                    }
                }
            }
            
            // Check scriptsDir from docs
            if (knownPaths.scriptsDir) {
                const scriptsDir = this.resolvePathVariables(knownPaths.scriptsDir);
                if (fs.existsSync(scriptsDir)) {
                    const found = this.findFileInDirectory(scriptsDir, scriptName, 2);
                    if (found) {
                        stream.markdown(`📄 Found in documented scripts dir: \`${found}\`\n`);
                        const scriptDir = path.dirname(found);
                        return `Push-Location "${scriptDir}"; ${originalCommand}; Pop-Location`;
                    }
                }
            }
        }
        
        // 2. Search raw documentation content for path hints
        if (this.currentParsedDoc?.rawContent) {
            const content = this.currentParsedDoc.rawContent;
            
            // Look for path patterns like C:\Sydney, ~/Sydney, etc. near the script name
            const pathPatterns = [
                // Windows paths
                new RegExp(`([A-Za-z]:\\\\[\\w\\\\-]+)(?:[\\s\\S]{0,100}${scriptName})`, 'gi'),
                new RegExp(`(${scriptName}[\\s\\S]{0,100}[A-Za-z]:\\\\[\\w\\\\-]+)`, 'gi'),
                // Unix paths  
                new RegExp(`(~?\\/[\\w\\/-]+)(?:[\\s\\S]{0,100}${scriptName})`, 'gi'),
                // Git clone destinations
                /git\s+clone\s+\S+\s+([A-Za-z]:\\[^\s]+|~?\/[^\s]+)/gi
            ];
            
            for (const pattern of pathPatterns) {
                const matches = content.matchAll(pattern);
                for (const match of matches) {
                    const potentialPath = match[1];
                    const resolved = this.resolvePathVariables(potentialPath);
                    if (fs.existsSync(resolved)) {
                        const found = this.findFileInDirectory(resolved, scriptName, 4);
                        if (found) {
                            stream.markdown(`📄 Found via documentation analysis: \`${found}\`\n`);
                            const scriptDir = path.dirname(found);
                            return `Push-Location "${scriptDir}"; ${originalCommand}; Pop-Location`;
                        }
                    }
                }
            }
        }
        
        // 3. Search in recently cloned repos
        for (const [repoKey, repoPath] of this.clonedRepos) {
            if (fs.existsSync(repoPath)) {
                const found = this.findFileInDirectory(repoPath, scriptName, 5);
                if (found) {
                    stream.markdown(`📄 Found in cloned repo (${repoKey}): \`${found}\`\n`);
                    const scriptDir = path.dirname(found);
                    return `Push-Location "${scriptDir}"; ${originalCommand}; Pop-Location`;
                }
            }
        }
        
        // 4. Search common repo locations
        const commonLocations = [
            path.join(os.homedir(), 'Sydney'),
            path.join(os.homedir(), 'repos'),
            path.join(os.homedir(), 'source', 'repos'),
            'C:\\Sydney',
            'C:\\src',
            'D:\\src',
            'C:\\repos'
        ];
        
        for (const loc of commonLocations) {
            if (fs.existsSync(loc)) {
                const found = this.findFileInDirectory(loc, scriptName, 4);
                if (found) {
                    stream.markdown(`📄 Found in common location: \`${found}\`\n`);
                    const scriptDir = path.dirname(found);
                    return `Push-Location "${scriptDir}"; ${originalCommand}; Pop-Location`;
                }
            }
        }
        
        // 5. Last resort: Check if documentation mentions any paths we can try
        stream.markdown(`⚠️ Script \`${scriptName}\` not found in any known location.\n`);
        stream.markdown(`💡 Tip: Check that the git clone step completed successfully.\n`);
        
        return null;
    }

    /**
     * Create a configuration file
     */
    private async createFile(step: SetupStep, stream: SetupStream): Promise<void> {
        if (!step.filePath || !step.fileContent) {
            throw new Error('File path or content not specified');
        }

        // Expand environment variables
        let expandedPath = this.expandPath(step.filePath);
        
        stream.markdown(`📁 Creating: \`${expandedPath}\`\n`);
        
        // Ensure directory exists
        const dir = path.dirname(expandedPath);
        if (!fs.existsSync(dir)) {
            fs.mkdirSync(dir, { recursive: true });
        }

        // Parse content if it's JSON
        let content = step.fileContent;
        if (typeof content === 'object') {
            content = JSON.stringify(content, null, 2);
        }

        // Check if file exists and handle merge for JSON
        if (fs.existsSync(expandedPath)) {
            try {
                const existingContent = fs.readFileSync(expandedPath, 'utf-8');
                const existingJson = JSON.parse(existingContent);
                const newJson = JSON.parse(content);
                const mergedJson = { ...existingJson, ...newJson };
                content = JSON.stringify(mergedJson, null, 2);
                stream.markdown(`🔀 Merging with existing file\n`);
            } catch {
                // Not JSON or can't parse, just overwrite
            }
        }

        fs.writeFileSync(expandedPath, content, 'utf-8');
        
        step.status = 'completed';
        step.output = `File created at: ${expandedPath}`;
        stream.markdown(`✅ File created\n\n`);
    }

    /**
     * Install a VS Code extension
     */
    private async installExtension(step: SetupStep, stream: SetupStream): Promise<void> {
        if (!step.extensionId) {
            throw new Error('Extension ID not specified');
        }

        stream.markdown(`📦 Installing extension: \`${step.extensionId}\`\n`);
        
        try {
            await vscode.commands.executeCommand('workbench.extensions.installExtension', step.extensionId);
            step.status = 'completed';
            step.output = `Extension ${step.extensionId} installed successfully`;
            stream.markdown(`✅ Extension installed\n\n`);
        } catch (error) {
            throw new Error(`Failed to install extension: ${error}`);
        }
    }

    /**
     * Handle authentication step
     */
    private async handleAuth(step: SetupStep, stream: SetupStream): Promise<void> {
        stream.markdown(`🔐 **Authentication Required**\n`);
        
        if (step.authType === 'az') {
            stream.markdown(`Please run \`az login\` in the terminal if not already authenticated.\n`);
            
            // Check if Azure CLI is available
            const terminal = vscode.window.createTerminal({
                name: 'Azure Auth',
                hideFromUser: false
            });
            terminal.show();
            terminal.sendText('az account show || az login');
        } else if (step.command) {
            stream.markdown(`Running: \`${step.command}\`\n`);
            const terminal = vscode.window.createTerminal('Auth');
            terminal.show();
            terminal.sendText(step.command);
        }
        
        step.status = 'completed';
        step.output = `Authentication step initiated for ${step.authType || 'login'}`;
        stream.markdown(`✅ Authentication step initiated\n\n`);
    }

    /**
     * Verify a setup step
     */
    private async verifyStep(step: SetupStep, stream: SetupStream): Promise<void> {
        if (step.command) {
            stream.markdown(`🔍 Verifying: \`${step.command}\`\n`);
            const terminal = vscode.window.createTerminal('Verify');
            terminal.show();
            terminal.sendText(step.command);
        }
        
        step.status = 'completed';
        step.output = `Verification command: ${step.command || 'manual check'}`;
        stream.markdown(`✅ Verification initiated\n\n`);
    }

    /**
     * Handle manual step
     */
    private async handleManualStep(step: SetupStep, stream: SetupStream): Promise<void> {
        stream.markdown(`📝 **Manual Action Required**\n`);
        stream.markdown(`Please complete this step manually.\n`);
        
        // Show info message
        vscode.window.showInformationMessage(
            `Micy Setup: ${step.description}`,
            'Done'
        );
        
        step.status = 'completed';
        step.output = 'Manual step acknowledged by user';
        stream.markdown(`✅ Manual step acknowledged\n\n`);
    }

    /**
     * Expand path variables
     */
    private expandPath(filePath: string): string {
        let expanded = filePath;
        
        // Windows paths
        if (process.platform === 'win32') {
            expanded = expanded.replace(/%APPDATA%/gi, process.env.APPDATA || '');
            expanded = expanded.replace(/%USERPROFILE%/gi, process.env.USERPROFILE || os.homedir());
            expanded = expanded.replace(/%HOME%/gi, os.homedir());
            expanded = expanded.replace(/^~/, os.homedir());
        } else {
            // Unix paths
            expanded = expanded.replace(/^~/, os.homedir());
            expanded = expanded.replace(/\$HOME/g, os.homedir());
        }
        
        return path.normalize(expanded);
    }

    /**
     * Get icon for step type
     */
    private getStepIcon(type: string): string {
        const icons: Record<string, string> = {
            'command': '💻',
            'file_create': '📁',
            'file_edit': '✏️',
            'extension_install': '📦',
            'auth': '🔐',
            'verify': '🔍',
            'manual': '📝'
        };
        return icons[type] || '▶️';
    }

    /**
     * Sleep utility
     */
    private sleep(ms: number): Promise<void> {
        return new Promise(resolve => setTimeout(resolve, ms));
    }

    /**
     * Cleanup terminals
     */
    dispose(): void {
        this.terminals.forEach(terminal => terminal.dispose());
        this.terminals.clear();
    }
}

/**
 * Create a setup agent instance
 */
export function createSetupAgent(workspaceFolder?: string): SetupAgent {
    return new SetupAgent(workspaceFolder);
}
