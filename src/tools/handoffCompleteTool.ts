/**
 * Handoff Complete Tool - Callback mechanism for Copilot to notify Micy
 * 
 * This tool is registered with VS Code's Language Model Tool API.
 * When we hand off work to Copilot, we instruct it to call this tool when done.
 * This allows us to resume the S360 workflow after Copilot completes its edits.
 */

import * as vscode from 'vscode';

/**
 * Input schema for the handoff complete tool
 */
export interface HandoffCompleteInput {
    /** The handoff ID provided by Micy when initiating the handoff */
    handoffId: string;
    /** Status of the work - 'success', 'partial', or 'failed' */
    status: 'success' | 'partial' | 'failed';
    /** Summary of what was done */
    summary: string;
    /** List of files that were modified */
    filesModified: string[];
    /** Any error message if status is not success */
    errorMessage?: string;
}

/**
 * Callback type for when handoff completes
 */
export type HandoffCompleteCallback = (result: HandoffCompleteInput) => Promise<void>;

/**
 * Global registry of pending handoff callbacks
 * Key is a unique handoff ID, value is the callback to invoke
 */
const pendingHandoffs = new Map<string, HandoffCompleteCallback>();

/**
 * Register a callback for when a handoff completes
 * @returns The handoff ID to include in the prompt
 */
export function registerHandoffCallback(callback: HandoffCompleteCallback): string {
    const handoffId = `handoff_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`;
    pendingHandoffs.set(handoffId, callback);
    console.log(`[Micy] Registered handoff callback: ${handoffId}`);
    return handoffId;
}

/**
 * Clear a handoff callback (e.g., on timeout or cancellation)
 */
export function clearHandoffCallback(handoffId: string): void {
    pendingHandoffs.delete(handoffId);
    console.log(`[Micy] Cleared handoff callback: ${handoffId}`);
}

/**
 * Implementation of the micy_handoffComplete tool
 */
class HandoffCompleteTool implements vscode.LanguageModelTool<HandoffCompleteInput> {
    
    async invoke(
        options: vscode.LanguageModelToolInvocationOptions<HandoffCompleteInput>,
        _token: vscode.CancellationToken
    ): Promise<vscode.LanguageModelToolResult> {
        const { handoffId, status, summary, filesModified, errorMessage } = options.input;
        
        console.log(`[Micy] Handoff complete tool invoked: handoffId=${handoffId}, status=${status}, files=${filesModified.length}`);
        
        // Find and execute the callback
        if (handoffId && pendingHandoffs.has(handoffId)) {
            const callback = pendingHandoffs.get(handoffId)!;
            
            try {
                await callback({
                    handoffId,
                    status,
                    summary,
                    filesModified,
                    errorMessage
                });
                
                // Clear the callback after successful invocation
                clearHandoffCallback(handoffId);
                
                return new vscode.LanguageModelToolResult([
                    new vscode.LanguageModelTextPart(
                        `✅ Micy has been notified. Status: ${status}. ` +
                        `${filesModified.length} file(s) reported. ` +
                        `The S360 workflow will continue automatically.`
                    )
                ]);
            } catch (err) {
                const errorMsg = err instanceof Error ? err.message : String(err);
                console.error(`[Micy] Handoff callback error:`, err);
                return new vscode.LanguageModelToolResult([
                    new vscode.LanguageModelTextPart(
                        `⚠️ Micy notification received but continuation failed: ${errorMsg}`
                    )
                ]);
            }
        } else {
            console.warn(`[Micy] No pending handoff found for callback`);
            return new vscode.LanguageModelToolResult([
                new vscode.LanguageModelTextPart(
                    `ℹ️ No pending Micy handoff found for handoffId="${handoffId}". This may have already been processed or timed out.`
                )
            ]);
        }
    }
    
    async prepareInvocation(
        options: vscode.LanguageModelToolInvocationPrepareOptions<HandoffCompleteInput>,
        _token: vscode.CancellationToken
    ): Promise<vscode.PreparedToolInvocation> {
        const { handoffId, status, filesModified } = options.input;
        
        // Show confirmation before invoking
        return {
            invocationMessage: `Micy: Completing handoff ${handoffId} (${status}, ${filesModified.length} files)`,
            confirmationMessages: {
                title: 'Notify Micy of Completion',
                message: new vscode.MarkdownString(
                    `**Handoff ID:** \`${handoffId}\`\n\n` +
                    `Copilot is reporting that the S360 fix work is **${status}**.\n\n` +
                    `**Files modified:** ${filesModified.length > 0 ? filesModified.join(', ') : 'None'}\n\n` +
                    `This will trigger Micy to continue with verification and PR creation.`
                )
            }
        };
    }
}

/**
 * Register the handoff complete tool with VS Code
 */
export function registerHandoffCompleteTool(): vscode.Disposable {
    const tool = new HandoffCompleteTool();
    
    return vscode.lm.registerTool('micy_handoffComplete', tool);
}

/**
 * Get instructions for Copilot on how to use the handoff tool
 * Uses #tool syntax so Copilot recognizes and can call the tool
 */
export function getHandoffInstructions(): string {
    return `
## CRITICAL: Notify Micy When Done

After completing the edits, you MUST use the #micy_handoffComplete tool to notify Micy.

Use #micy_handoffComplete with these parameters:
- handoffId: The handoff ID provided by Micy (required)
- status: "success" | "partial" | "failed"
- summary: Brief description of changes made
- filesModified: Array of modified file paths
- errorMessage: (optional) Error details if not success

Example usage:
#micy_handoffComplete handoffId="handoff_123" status="success" summary="Updated package version to 27.4.0" filesModified=["Directory.Build.props"]

DO NOT SKIP THIS STEP - Micy is waiting to continue the workflow!
`;
}
