/**
 * Copilot Agent Loop - True Agentic Execution
 * 
 * This module implements a proper agentic loop where the LM has full control:
 * 1. We describe the task to the LM
 * 2. We provide tools (file edit, terminal, etc.)
 * 3. The LM decides what to do and which tools to call
 * 4. We execute the tools and return results to the LM
 * 5. Loop until the LM signals completion
 * 
 * This is fundamentally different from the previous approach where we:
 * - Asked the LM for JSON with find/replace
 * - Did the actual work ourselves
 * 
 * Now the LM is in the driver's seat, just like real GitHub Copilot agent.
 */

import * as vscode from 'vscode';

/**
 * Task definition for the agent
 */
export interface AgentTask {
    /** Main instruction for the agent */
    instruction: string;
    /** Files that are relevant to the task */
    targetFiles: string[];
    /** Additional context */
    context?: string;
    /** Current state (for retries) */
    previousAttemptError?: string;
}

/**
 * Result from the agent loop
 */
export interface AgentLoopResult {
    success: boolean;
    filesModified: string[];
    commandsRun: string[];
    summary?: string;
    error?: string;
}

/**
 * Stream interface for agent output
 */
export interface AgentStream {
    markdown: (content: string) => void;
    toolInvocationToken?: vscode.ChatParticipantToolToken;
}

/**
 * Tool definition for the LM
 */
interface LMTool {
    name: string;
    description: string;
    inputSchema: Record<string, unknown>;
}

/**
 * Run the Copilot agent loop with true tool calling
 * 
 * This is the main entry point for agentic execution. The LM will:
 * 1. Analyze the task and files
 * 2. Decide what tools to call
 * 3. Make tool calls (file edits, commands, etc.)
 * 4. Continue until the task is complete
 */
export async function runCopilotAgentLoop(
    task: AgentTask,
    stream: AgentStream,
    token: vscode.CancellationToken,
    maxIterations: number = 10
): Promise<AgentLoopResult> {
    
    stream.markdown(`🤖 **Starting Copilot Agent Loop**\n\n`);
    
    // Get the best available model
    const models = await vscode.lm.selectChatModels({ 
        vendor: 'copilot',
        family: 'gpt-4o' 
    });
    
    if (models.length === 0) {
        stream.markdown(`❌ No Copilot model available\n`);
        return {
            success: false,
            filesModified: [],
            commandsRun: [],
            error: 'No Copilot model available'
        };
    }
    
    const model = models[0];
    stream.markdown(`   Using model: ${model.name}\n`);
    
    // Define the tools available to the LM
    const tools: vscode.LanguageModelChatTool[] = [
        {
            name: 'micy_fileEdit',
            description: 'Edit a file by replacing old text with new text. Use this to update package versions, fix code, etc.',
            inputSchema: {
                type: 'object',
                properties: {
                    filePath: { type: 'string', description: 'Absolute path to the file' },
                    oldText: { type: 'string', description: 'Exact text to find and replace' },
                    newText: { type: 'string', description: 'Replacement text' },
                    description: { type: 'string', description: 'What this edit does' }
                },
                required: ['filePath', 'oldText', 'newText']
            }
        },
        {
            name: 'micy_runCommand',
            description: 'Run a terminal command. Use this for dotnet restore, npm install, build commands, etc.',
            inputSchema: {
                type: 'object',
                properties: {
                    command: { type: 'string', description: 'The command to run' },
                    cwd: { type: 'string', description: 'Working directory' },
                    description: { type: 'string', description: 'What this command does' }
                },
                required: ['command', 'description']
            }
        },
        {
            name: 'micy_readFile',
            description: 'Read the contents of a file to understand its structure',
            inputSchema: {
                type: 'object',
                properties: {
                    filePath: { type: 'string', description: 'Absolute path to the file' }
                },
                required: ['filePath']
            }
        },
        {
            name: 'micy_taskComplete',
            description: 'Signal that the task is complete. Call this when you have finished all required changes.',
            inputSchema: {
                type: 'object',
                properties: {
                    summary: { type: 'string', description: 'Summary of what was done' },
                    success: { type: 'boolean', description: 'Whether the task was successful' }
                },
                required: ['summary', 'success']
            }
        }
    ];
    
    // Build the initial prompt
    const fileContents = await loadFileContents(task.targetFiles);
    
    const systemPrompt = `You are an expert code editor agent. Your task is to:

${task.instruction}

${task.context ? `Additional context: ${task.context}` : ''}
${task.previousAttemptError ? `Previous attempt failed with: ${task.previousAttemptError}. Try a different approach.` : ''}

Target files:
${task.targetFiles.map(f => `- ${f}`).join('\n')}

File contents:
${fileContents}

You have access to tools for editing files and running commands. 
Use micy_readFile if you need to read more files.
Use micy_fileEdit to make changes (user will be asked for confirmation).
Use micy_runCommand to run any necessary commands (user will be asked for confirmation).
When you're done, call micy_taskComplete with a summary.

Think step by step and make the necessary changes.`;

    // Initialize conversation
    const messages: vscode.LanguageModelChatMessage[] = [
        vscode.LanguageModelChatMessage.User(systemPrompt)
    ];
    
    const result: AgentLoopResult = {
        success: false,
        filesModified: [],
        commandsRun: []
    };
    
    // Agentic loop
    for (let iteration = 0; iteration < maxIterations; iteration++) {
        if (token.isCancellationRequested) {
            result.error = 'Cancelled by user';
            break;
        }
        
        stream.markdown(`\n📍 **Iteration ${iteration + 1}**\n`);
        
        try {
            // Send request to LM with tools
            const response = await model.sendRequest(
                messages,
                { tools },
                token
            );
            
            // Process the response stream
            let textContent = '';
            const toolCalls: Array<{ name: string; input: Record<string, unknown>; callId: string }> = [];
            
            for await (const part of response.stream) {
                if (part instanceof vscode.LanguageModelTextPart) {
                    textContent += part.value;
                    stream.markdown(part.value);
                } else if (part instanceof vscode.LanguageModelToolCallPart) {
                    toolCalls.push({
                        name: part.name,
                        input: part.input as Record<string, unknown>,
                        callId: part.callId
                    });
                }
            }
            
            // If no tool calls, the LM is done thinking
            if (toolCalls.length === 0) {
                stream.markdown(`\n   ℹ️ No tool calls - LM completed reasoning\n`);
                result.success = true;
                result.summary = textContent;
                break;
            }
            
            // Add assistant message with tool calls
            const assistantMsg = vscode.LanguageModelChatMessage.Assistant('');
            // Note: We need to track the tool calls in the conversation
            messages.push(assistantMsg);
            
            // Process each tool call
            for (const toolCall of toolCalls) {
                stream.markdown(`\n🔧 **Tool Call: ${toolCall.name}**\n`);
                
                const toolResult = await executeToolCall(
                    toolCall.name,
                    toolCall.input,
                    stream,
                    token
                );
                
                // Handle task completion signal
                if (toolCall.name === 'micy_taskComplete') {
                    const input = toolCall.input as { summary: string; success: boolean };
                    result.success = input.success;
                    result.summary = input.summary;
                    stream.markdown(`\n✅ **Task Complete**: ${input.summary}\n`);
                    return result;
                }
                
                // Track results
                if (toolResult.filesModified) {
                    result.filesModified.push(...toolResult.filesModified);
                }
                if (toolResult.commandRun) {
                    result.commandsRun.push(toolResult.commandRun);
                }
                
                // Add tool result to conversation
                const resultMsg = vscode.LanguageModelChatMessage.User([
                    new vscode.LanguageModelToolResultPart(toolCall.callId, [
                        new vscode.LanguageModelTextPart(JSON.stringify(toolResult))
                    ])
                ]);
                messages.push(resultMsg);
            }
            
        } catch (error) {
            const errorMsg = error instanceof Error ? error.message : String(error);
            stream.markdown(`\n❌ Error in iteration: ${errorMsg}\n`);
            
            // Add error to conversation so LM can try to recover
            messages.push(vscode.LanguageModelChatMessage.User(
                `Error occurred: ${errorMsg}. Please try a different approach.`
            ));
        }
    }
    
    if (!result.success && !result.error) {
        result.error = `Max iterations (${maxIterations}) reached`;
    }
    
    return result;
}

/**
 * Load file contents for the initial context
 */
async function loadFileContents(filePaths: string[]): Promise<string> {
    const contents: string[] = [];
    
    for (const filePath of filePaths.slice(0, 5)) { // Limit to 5 files to avoid token limits
        try {
            const content = (await vscode.workspace.fs.readFile(vscode.Uri.file(filePath))).toString();
            const truncated = content.substring(0, 5000);
            contents.push(`\n--- ${filePath} ---\n${truncated}${content.length > 5000 ? '\n...(truncated)' : ''}`);
        } catch {
            contents.push(`\n--- ${filePath} ---\n(Could not read file)`);
        }
    }
    
    return contents.join('\n');
}

/**
 * Execute a tool call and return the result
 */
async function executeToolCall(
    toolName: string,
    input: Record<string, unknown>,
    stream: AgentStream,
    token: vscode.CancellationToken
): Promise<{
    success: boolean;
    message?: string;
    error?: string;
    filesModified?: string[];
    commandRun?: string;
    content?: string;
}> {
    
    switch (toolName) {
        case 'micy_fileEdit': {
            const filePath = input.filePath as string;
            const oldText = input.oldText as string;
            const newText = input.newText as string;
            const description = input.description as string || 'Edit file';
            
            stream.markdown(`   📝 Editing: ${vscode.workspace.asRelativePath(filePath)}\n`);
            stream.markdown(`   ${description}\n`);
            
            try {
                // Invoke the tool with confirmation
                const result = await vscode.lm.invokeTool('micy_fileEdit', {
                    input: { filePath, oldText, newText, description },
                    toolInvocationToken: stream.toolInvocationToken
                }, token);
                
                // Parse result
                for (const part of result.content) {
                    if (part instanceof vscode.LanguageModelTextPart) {
                        const parsed = JSON.parse(part.value);
                        if (parsed.success) {
                            stream.markdown(`   ✅ Edit applied\n`);
                            return { success: true, filesModified: [filePath], message: 'Edit applied' };
                        } else {
                            stream.markdown(`   ❌ Edit failed: ${parsed.error}\n`);
                            return { success: false, error: parsed.error };
                        }
                    }
                }
                return { success: false, error: 'No result from tool' };
            } catch (error) {
                const errMsg = error instanceof Error ? error.message : String(error);
                if (errMsg.includes('denied') || errMsg.includes('cancelled')) {
                    stream.markdown(`   ⏭️ Skipped by user\n`);
                    return { success: false, error: 'User denied' };
                }
                stream.markdown(`   ❌ Error: ${errMsg}\n`);
                return { success: false, error: errMsg };
            }
        }
        
        case 'micy_runCommand': {
            const command = input.command as string;
            const cwd = input.cwd as string;
            const description = input.description as string || 'Run command';
            
            stream.markdown(`   🖥️ Running: \`${command}\`\n`);
            
            try {
                const result = await vscode.lm.invokeTool('micy_runCommand', {
                    input: { command, cwd, description, showTerminal: false },
                    toolInvocationToken: stream.toolInvocationToken
                }, token);
                
                for (const part of result.content) {
                    if (part instanceof vscode.LanguageModelTextPart) {
                        const parsed = JSON.parse(part.value);
                        if (parsed.success) {
                            stream.markdown(`   ✅ Command completed\n`);
                            if (parsed.stdout) {
                                const short = parsed.stdout.substring(0, 300);
                                stream.markdown(`   \`\`\`\n${short}${parsed.stdout.length > 300 ? '\n...' : ''}\n\`\`\`\n`);
                            }
                            return { success: true, commandRun: command, message: parsed.stdout };
                        } else {
                            stream.markdown(`   ❌ Command failed: ${parsed.error}\n`);
                            if (parsed.stderr) {
                                stream.markdown(`   \`\`\`\n${parsed.stderr.substring(0, 500)}\n\`\`\`\n`);
                            }
                            return { success: false, error: `${parsed.error}. Stderr: ${parsed.stderr || 'none'}` };
                        }
                    }
                }
                return { success: false, error: 'No result from tool' };
            } catch (error) {
                const errMsg = error instanceof Error ? error.message : String(error);
                if (errMsg.includes('denied')) {
                    stream.markdown(`   ⏭️ Skipped by user\n`);
                    return { success: false, error: 'User denied' };
                }
                stream.markdown(`   ❌ Error: ${errMsg}\n`);
                return { success: false, error: errMsg };
            }
        }
        
        case 'micy_readFile': {
            const filePath = input.filePath as string;
            stream.markdown(`   📖 Reading: ${vscode.workspace.asRelativePath(filePath)}\n`);
            
            try {
                const content = (await vscode.workspace.fs.readFile(vscode.Uri.file(filePath))).toString();
                const truncated = content.substring(0, 10000);
                stream.markdown(`   ✅ Read ${content.length} bytes\n`);
                return { 
                    success: true, 
                    content: truncated,
                    message: `File content (${content.length > 10000 ? 'truncated' : 'full'})`
                };
            } catch (error) {
                const errMsg = error instanceof Error ? error.message : String(error);
                stream.markdown(`   ❌ Could not read: ${errMsg}\n`);
                return { success: false, error: errMsg };
            }
        }
        
        case 'micy_taskComplete': {
            // Handled in the main loop
            return { success: true, message: 'Task marked complete' };
        }
        
        default:
            stream.markdown(`   ⚠️ Unknown tool: ${toolName}\n`);
            return { success: false, error: `Unknown tool: ${toolName}` };
    }
}
