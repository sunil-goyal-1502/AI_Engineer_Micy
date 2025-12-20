/**
 * Register All Agent Tools
 * 
 * This module registers all the agent tools with VS Code.
 * Call this once during extension activation.
 */

import * as vscode from 'vscode';
import { registerFileEditTool } from './fileEditTool';
import { registerTerminalCommandTool } from './terminalCommandTool';
import { registerGenericConfirmationTool } from './genericConfirmationTool';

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
    
    console.log(`Registered ${disposables.length} agent tools`);
    
    return vscode.Disposable.from(...disposables);
}

/**
 * Tool names for reference
 */
export const TOOL_NAMES = {
    FILE_EDIT: 'micy_fileEdit',
    RUN_COMMAND: 'micy_runCommand',
    CONFIRM: 'micy_confirm'
} as const;
