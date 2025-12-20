/**
 * Agent Tools with Native VS Code Confirmation UI
 * 
 * These tools use VS Code's LanguageModelTool API to provide native
 * confirmation dialogs for any action that requires user approval.
 * 
 * Key Pattern:
 * - prepareInvocation() returns confirmationMessages → VS Code shows dialog
 * - invoke() only runs AFTER user clicks "Continue"
 * - User can click "Cancel" to deny the action
 * 
 * This solves the multi-agent handoff problem where permission prompts
 * weren't visible when the extension runs in the chat window.
 */

export { 
    registerFileEditTool, 
    invokeFileEditWithConfirmation,
    FileEditInput,
    FileEditResult 
} from './fileEditTool';

export {
    registerFileEditV2Tool
} from './fileEditV2Tool.js';

export { 
    registerTerminalCommandTool,
    invokeTerminalCommandWithConfirmation,
    TerminalCommandInput,
    TerminalCommandResult
} from './terminalCommandTool';

export {
    registerGenericConfirmationTool,
    invokeWithConfirmation,
    ConfirmationInput,
    ConfirmationResult
} from './genericConfirmationTool';

export {
    registerAllAgentTools
} from './registerTools';

export {
    registerDGrepQueryTool
} from './dgrepQueryTool.js';
