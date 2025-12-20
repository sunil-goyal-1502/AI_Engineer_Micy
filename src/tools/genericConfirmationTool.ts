/**
 * Generic Confirmation Tool with Native VS Code UI
 * 
 * This tool provides a generic way for agents to request user confirmation
 * for ANY action. It supports:
 * - Custom action types
 * - Preview of what will happen
 * - Callback to execute after confirmation
 * 
 * Use this when:
 * - You need confirmation for an action that doesn't fit file-edit or terminal-command
 * - You want to show a custom preview to the user
 * - You need to chain multiple confirmations together
 */

import * as vscode from 'vscode';

/**
 * Action types supported by the confirmation tool
 */
export type ActionType = 
    | 'file-read'       // Reading sensitive files
    | 'api-call'        // Making API calls
    | 'git-operation'   // Git operations (push, commit, etc.)
    | 'install'         // Installing packages/dependencies
    | 'delete'          // Deleting files or resources
    | 'deploy'          // Deployment actions
    | 'custom';         // Custom action

/**
 * Input for the generic confirmation tool
 */
export interface ConfirmationInput {
    /** Type of action being performed */
    actionType: ActionType;
    
    /** Short title for the action */
    title: string;
    
    /** Detailed description of what will happen */
    description: string;
    
    /** Optional preview content (code, data, etc.) */
    preview?: {
        content: string;
        language?: string;  // For code blocks
    };
    
    /** Optional warning message */
    warning?: string;
    
    /** Data to pass to the action executor */
    actionData: Record<string, unknown>;
}

export interface ConfirmationResult {
    /** Whether user confirmed the action */
    confirmed: boolean;
    
    /** The action data that was passed in */
    actionData: Record<string, unknown>;
    
    /** Error message if something went wrong */
    error?: string;
}

/**
 * Map of action type to emoji
 */
const actionEmojis: Record<ActionType, string> = {
    'file-read': '📖',
    'api-call': '🌐',
    'git-operation': '📦',
    'install': '📥',
    'delete': '🗑️',
    'deploy': '🚀',
    'custom': '⚙️'
};

/**
 * Language Model Tool for generic confirmation
 */
class GenericConfirmationTool implements vscode.LanguageModelTool<ConfirmationInput> {
    
    async prepareInvocation(
        options: vscode.LanguageModelToolInvocationPrepareOptions<ConfirmationInput>,
        _token: vscode.CancellationToken
    ): Promise<vscode.PreparedToolInvocation> {
        
        const input = options.input;
        const emoji = actionEmojis[input.actionType] || '⚙️';
        
        // Build preview message
        const preview = new vscode.MarkdownString();
        preview.appendMarkdown(`### ${emoji} ${input.title}\n\n`);
        preview.appendMarkdown(`${input.description}\n\n`);
        
        // Add warning if present
        if (input.warning) {
            preview.appendMarkdown(`> ⚠️ **Warning:** ${input.warning}\n\n`);
        }
        
        // Add content preview if present
        if (input.preview) {
            preview.appendMarkdown(`**Preview:**\n`);
            if (input.preview.language) {
                preview.appendCodeblock(input.preview.content, input.preview.language);
            } else {
                preview.appendMarkdown(`\`\`\`\n${input.preview.content}\n\`\`\`\n`);
            }
        }
        
        // Show what action data will be used
        if (Object.keys(input.actionData).length > 0) {
            const safeData = Object.entries(input.actionData)
                .filter(([_, v]) => typeof v !== 'function')
                .map(([k, v]) => `- **${k}:** ${truncate(String(v), 100)}`)
                .join('\n');
            
            if (safeData) {
                preview.appendMarkdown(`\n**Details:**\n${safeData}\n`);
            }
        }
        
        return {
            confirmationMessages: {
                title: `${emoji} Confirm: ${input.title}`,
                message: preview
            }
        };
    }
    
    async invoke(
        options: vscode.LanguageModelToolInvocationOptions<ConfirmationInput>,
        _token: vscode.CancellationToken
    ): Promise<vscode.LanguageModelToolResult> {
        
        // If we get here, user confirmed
        const input = options.input;
        
        return new vscode.LanguageModelToolResult([
            new vscode.LanguageModelTextPart(JSON.stringify({
                confirmed: true,
                actionData: input.actionData
            }))
        ]);
    }
}

/**
 * Helper to truncate long strings
 */
function truncate(str: string, maxLen: number): string {
    if (str.length <= maxLen) return str;
    return str.substring(0, maxLen - 3) + '...';
}

/**
 * Register the generic confirmation tool
 */
export function registerGenericConfirmationTool(): vscode.Disposable {
    return vscode.lm.registerTool('micy_confirm', new GenericConfirmationTool());
}

/**
 * Helper to invoke confirmation and get result
 * 
 * This is the main way agents should request user confirmation for actions.
 * 
 * @param input - What to show to the user
 * @param toolInvocationToken - Token from chat request
 * @param cancellationToken - Cancellation token
 * @returns Result with confirmed=true if user approved, or error if denied
 * 
 * @example
 * ```typescript
 * const result = await invokeWithConfirmation({
 *     actionType: 'api-call',
 *     title: 'Post Comment to PR',
 *     description: 'This will post a review comment to the pull request.',
 *     preview: { content: commentText },
 *     actionData: { prId: '12345', comment: commentText }
 * }, stream.toolInvocationToken, token);
 * 
 * if (result.confirmed) {
 *     // User approved - do the action
 *     await postComment(result.actionData.prId, result.actionData.comment);
 * }
 * ```
 */
export async function invokeWithConfirmation(
    input: ConfirmationInput,
    toolInvocationToken: vscode.ChatParticipantToolToken | undefined,
    cancellationToken: vscode.CancellationToken
): Promise<ConfirmationResult> {
    
    if (!toolInvocationToken) {
        // No token - fall back to modal dialog
        console.warn('No toolInvocationToken - using modal dialog for confirmation');
        return confirmViaDialog(input);
    }
    
    try {
        const result = await vscode.lm.invokeTool('micy_confirm', {
            input: input,
            toolInvocationToken: toolInvocationToken
        }, cancellationToken);
        
        // Parse result from tool content
        for (const part of result.content) {
            if (part instanceof vscode.LanguageModelTextPart) {
                try {
                    return JSON.parse(part.value) as ConfirmationResult;
                } catch {
                    // Continue
                }
            }
        }
        
        return { confirmed: false, actionData: input.actionData, error: 'No result from tool' };
        
    } catch (error) {
        const errorMsg = error instanceof Error ? error.message : String(error);
        
        // Check if user denied
        if (errorMsg.includes('denied') || errorMsg.includes('cancelled') || errorMsg.includes('User')) {
            return {
                confirmed: false,
                actionData: input.actionData,
                error: 'User denied'
            };
        }
        
        return {
            confirmed: false,
            actionData: input.actionData,
            error: errorMsg
        };
    }
}

/**
 * Fallback: confirm via modal dialog
 */
async function confirmViaDialog(input: ConfirmationInput): Promise<ConfirmationResult> {
    const emoji = actionEmojis[input.actionType] || '⚙️';
    
    let detail = input.description;
    if (input.warning) {
        detail += `\n\n⚠️ ${input.warning}`;
    }
    if (input.preview) {
        detail += `\n\nPreview:\n${input.preview.content.substring(0, 200)}`;
    }
    
    const choice = await vscode.window.showWarningMessage(
        `${emoji} ${input.title}`,
        { modal: true, detail: detail },
        'Continue',
        'Cancel'
    );
    
    if (choice === 'Continue') {
        return {
            confirmed: true,
            actionData: input.actionData
        };
    }
    
    return {
        confirmed: false,
        actionData: input.actionData,
        error: 'User denied'
    };
}

/**
 * Batch confirmation - ask user to confirm multiple actions at once
 */
export async function invokeMultipleWithConfirmation(
    inputs: ConfirmationInput[],
    toolInvocationToken: vscode.ChatParticipantToolToken | undefined,
    cancellationToken: vscode.CancellationToken
): Promise<ConfirmationResult[]> {
    
    const results: ConfirmationResult[] = [];
    
    for (const input of inputs) {
        if (cancellationToken.isCancellationRequested) {
            results.push({
                confirmed: false,
                actionData: input.actionData,
                error: 'Cancelled'
            });
            continue;
        }
        
        const result = await invokeWithConfirmation(input, toolInvocationToken, cancellationToken);
        results.push(result);
        
        // If user denies, ask if they want to skip rest
        if (!result.confirmed && inputs.indexOf(input) < inputs.length - 1) {
            const skipRest = await vscode.window.showQuickPick(['Continue with next action', 'Skip remaining actions'], {
                placeHolder: 'Action was skipped. What would you like to do?'
            });
            
            if (skipRest === 'Skip remaining actions') {
                // Add skipped results for remaining items
                for (let i = inputs.indexOf(input) + 1; i < inputs.length; i++) {
                    results.push({
                        confirmed: false,
                        actionData: inputs[i].actionData,
                        error: 'Skipped'
                    });
                }
                break;
            }
        }
    }
    
    return results;
}
