/**
 * Register All Agent Tools
 * 
 * This module registers all the agent tools with VS Code.
 * Call this once during extension activation.
 */

import * as vscode from 'vscode';
import { registerFileEditTool } from './fileEditTool';
import { registerFileEditV2Tool } from './fileEditV2Tool.js';
import { registerDGrepQueryTool } from './dgrepQueryTool.js';
import { registerTerminalCommandTool } from './terminalCommandTool';
import { registerGenericConfirmationTool } from './genericConfirmationTool';
import { registerHandoffCompleteTool } from './handoffCompleteTool';

/**
 * Register all agent tools with VS Code
 * 
 * Returns a composite disposable that disposes all tools when disposed.
 */
export function registerAllAgentTools(): vscode.Disposable {
    const disposables: vscode.Disposable[] = [];
    
    // Register file edit tool
    try {
        disposables.push(registerFileEditTool());
        console.log('Registered micy_fileEdit tool');
    } catch (error) {
        console.error('Failed to register micy_fileEdit tool:', error);
    }

    // Register file edit tool v2 (supports line-range edits)
    try {
        disposables.push(registerFileEditV2Tool());
        console.log('Registered micy_fileEditV2 tool');
    } catch (error) {
        console.error('Failed to register micy_fileEditV2 tool:', error);
    }

    // Register DGrep query tool
    try {
        disposables.push(registerDGrepQueryTool());
        console.log('Registered micy_dgrepQuery tool');
    } catch (error) {
        console.error('Failed to register micy_dgrepQuery tool:', error);
    }
    
    // Register terminal command tool
    try {
        disposables.push(registerTerminalCommandTool());
        console.log('Registered micy_runCommand tool');
    } catch (error) {
        console.error('Failed to register micy_runCommand tool:', error);
    }
    
    // Register generic confirmation tool
    try {
        disposables.push(registerGenericConfirmationTool());
        console.log('Registered micy_confirm tool');
    } catch (error) {
        console.error('Failed to register micy_confirm tool:', error);
    }

    // Register handoff complete tool (Copilot Chat -> Micy callback)
    try {
        disposables.push(registerHandoffCompleteTool());
        console.log('Registered micy_handoffComplete tool');
    } catch (error) {
        console.error('Failed to register micy_handoffComplete tool:', error);
    }
    
    console.log(`Registered ${disposables.length} agent tools`);
    
    return vscode.Disposable.from(...disposables);
}

/**
 * Tool names for reference
 */
export const TOOL_NAMES = {
    FILE_EDIT: 'micy_fileEdit',
    FILE_EDIT_V2: 'micy_fileEditV2',
    DGREP_QUERY: 'micy_dgrepQuery',
    RUN_COMMAND: 'micy_runCommand',
    CONFIRM: 'micy_confirm',
    HANDOFF_COMPLETE: 'micy_handoffComplete'
} as const;
