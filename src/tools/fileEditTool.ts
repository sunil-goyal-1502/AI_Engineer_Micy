/**
 * File Edit Tool for Language Model
 * 
 * This tool is registered with VS Code's Language Model API and provides
 * file editing capabilities with NATIVE USER CONFIRMATION dialogs.
 * 
 * When the LM invokes this tool, VS Code automatically shows:
 * - A confirmation dialog with "Continue" and "Cancel" buttons
 * - The user MUST approve before the edit happens
 * 
 * This solves the handoff problem where Copilot's permission prompts
 * weren't being surfaced to the user.
 */

import * as vscode from 'vscode';

/**
 * Input schema for the file edit tool
 */
export interface FileEditInput {
    /** Absolute path to the file to edit */
    filePath: string;
    /** Exact text to find and replace */
    oldText: string;
    /** New text to replace with */
    newText: string;
    /** Description of what this edit does */
    description: string;
    /** Package name being updated (for display) */
    packageName?: string;
    /** Version being updated to (for display) */
    newVersion?: string;
}

/**
 * Result of the file edit tool
 */
export interface FileEditResult {
    success: boolean;
    message: string;
    filePath?: string;
    error?: string;
}

/**
 * File Edit Tool implementation
 */
export class FileEditTool implements vscode.LanguageModelTool<FileEditInput> {
    
    /**
     * Prepare the tool invocation - this is where we add confirmation messages
     * that VS Code will surface to the user
     */
    async prepareInvocation(
        options: vscode.LanguageModelToolInvocationPrepareOptions<FileEditInput>,
        token: vscode.CancellationToken
    ): Promise<vscode.PreparedToolInvocation> {
        const input = options.input;
        const relativePath = vscode.workspace.asRelativePath(input.filePath);
        
        // Build a user-friendly confirmation message
        let title = '📝 Confirm File Edit';
        let message = `**File:** \`${relativePath}\`\n\n`;
        
        if (input.packageName && input.newVersion) {
            title = `📦 Update ${input.packageName}`;
            message += `**Action:** Update package version to \`${input.newVersion}\`\n\n`;
        }
        
        message += `**Description:** ${input.description}\n\n`;
        message += `---\n\n`;
        message += `**Before:**\n\`\`\`\n${input.oldText.substring(0, 200)}${input.oldText.length > 200 ? '...' : ''}\n\`\`\`\n\n`;
        message += `**After:**\n\`\`\`\n${input.newText.substring(0, 200)}${input.newText.length > 200 ? '...' : ''}\n\`\`\``;
        
        return {
            invocationMessage: `Editing ${relativePath}...`,
            confirmationMessages: {
                title,
                message: new vscode.MarkdownString(message)
            }
        };
    }
    
    /**
     * Invoke the tool - actually perform the edit
     * This only runs AFTER user confirms via the dialog
     */
    async invoke(
        options: vscode.LanguageModelToolInvocationOptions<FileEditInput>,
        token: vscode.CancellationToken
    ): Promise<vscode.LanguageModelToolResult> {
        const input = options.input;
        
        try {
            const uri = vscode.Uri.file(input.filePath);
            
            // Read current content
            const currentContent = (await vscode.workspace.fs.readFile(uri)).toString();
            
            // Check if oldText exists
            if (!currentContent.includes(input.oldText)) {
                return new vscode.LanguageModelToolResult([
                    new vscode.LanguageModelTextPart(JSON.stringify({
                        success: false,
                        message: 'Could not find the text to replace',
                        error: 'Text not found in file'
                    } as FileEditResult))
                ]);
            }
            
            // Apply the replacement
            const newContent = currentContent.replace(input.oldText, input.newText);
            
            // Write back
            const encoder = new TextEncoder();
            await vscode.workspace.fs.writeFile(uri, encoder.encode(newContent));
            
            const relativePath = vscode.workspace.asRelativePath(uri);
            
            return new vscode.LanguageModelToolResult([
                new vscode.LanguageModelTextPart(JSON.stringify({
                    success: true,
                    message: `Successfully updated ${relativePath}`,
                    filePath: input.filePath
                } as FileEditResult))
            ]);
            
        } catch (error) {
            const errorMessage = error instanceof Error ? error.message : String(error);
            return new vscode.LanguageModelToolResult([
                new vscode.LanguageModelTextPart(JSON.stringify({
                    success: false,
                    message: 'Failed to edit file',
                    error: errorMessage
                } as FileEditResult))
            ]);
        }
    }
}

/**
 * Tool registration disposable
 */
let toolRegistration: vscode.Disposable | undefined;

/**
 * Register the file edit tool with VS Code
 */
export function registerFileEditTool(): vscode.Disposable {
    if (toolRegistration) {
        return toolRegistration;
    }
    
    toolRegistration = vscode.lm.registerTool('micy_fileEdit', new FileEditTool());
    
    return toolRegistration;
}

/**
 * Invoke the file edit tool programmatically through the LM
 * This triggers the native VS Code confirmation UI
 */
export async function invokeFileEditWithConfirmation(
    input: FileEditInput,
    toolToken: vscode.ChatParticipantToolToken | undefined,
    cancellationToken: vscode.CancellationToken
): Promise<FileEditResult> {
    try {
        // Use vscode.lm.invokeTool to invoke our registered tool
        // This will trigger the prepareInvocation confirmation dialog
        const result = await vscode.lm.invokeTool('micy_fileEdit', {
            input,
            toolInvocationToken: toolToken,
            tokenizationOptions: undefined
        }, cancellationToken);
        
        // Parse the result
        for (const part of result.content) {
            if (part instanceof vscode.LanguageModelTextPart) {
                try {
                    return JSON.parse(part.value) as FileEditResult;
                } catch {
                    // Continue
                }
            }
        }
        
        return {
            success: false,
            message: 'No result from tool',
            error: 'Empty response'
        };
        
    } catch (error) {
        const errorMessage = error instanceof Error ? error.message : String(error);
        
        // Check if user cancelled
        if (errorMessage.includes('cancelled') || errorMessage.includes('denied')) {
            return {
                success: false,
                message: 'User cancelled the edit',
                error: 'User denied'
            };
        }
        
        return {
            success: false,
            message: 'Failed to invoke edit tool',
            error: errorMessage
        };
    }
}
