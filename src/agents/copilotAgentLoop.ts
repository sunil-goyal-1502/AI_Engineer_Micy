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
            name: 'micy_fileEditV2',
            description: 'Edit a file with user confirmation using either exact replace or a line-range replace (more robust). Prefer this when oldText matching is brittle.',
            inputSchema: {
                type: 'object',
                properties: {
                    filePath: { type: 'string', description: 'Absolute path to the file' },
                    mode: { type: 'string', enum: ['replace', 'lineRange'], description: 'Edit mode' },
                    description: { type: 'string', description: 'What this edit does' },
                    oldText: { type: 'string', description: '(mode=replace) Exact text to find and replace' },
                    newText: { type: 'string', description: '(mode=replace) Replacement text' },
                    startLine: { type: 'number', description: '(mode=lineRange) 1-based start line' },
                    endLine: { type: 'number', description: '(mode=lineRange) 1-based end line (inclusive)' },
                    replacementText: { type: 'string', description: '(mode=lineRange) Replacement text for the line range' }
                },
                required: ['filePath', 'mode', 'description']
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
            description: 'Read the contents of a file to understand its structure. Use this before editing if you need more context.',
            inputSchema: {
                type: 'object',
                properties: {
                    filePath: { type: 'string', description: 'Absolute path to the file' },
                    maxBytes: { type: 'number', description: 'Optional: max bytes to return (default 10000)' }
                },
                required: ['filePath']
            }
        },
        {
            name: 'micy_findFiles',
            description: 'Find files in the workspace by glob pattern (e.g. **/package.json). Use this to discover where dependencies are declared.',
            inputSchema: {
                type: 'object',
                properties: {
                    pattern: { type: 'string', description: 'Glob pattern relative to workspace (e.g. **/*.csproj)' },
                    exclude: { type: 'string', description: 'Optional exclude glob (e.g. **/node_modules/**)' },
                    maxResults: { type: 'number', description: 'Max results to return (default 50)' }
                },
                required: ['pattern']
            }
        },
        {
            name: 'micy_grep',
            description: 'Search for text in workspace files. Use this to locate the exact dependency line/version to change.',
            inputSchema: {
                type: 'object',
                properties: {
                    query: { type: 'string', description: 'Text or regex to search for' },
                    isRegex: { type: 'boolean', description: 'Whether query is a regex (default false)' },
                    include: { type: 'string', description: 'Optional include glob (e.g. **/*.csproj)' },
                    maxResults: { type: 'number', description: 'Max matches to return (default 50)' }
                },
                required: ['query']
            }
        },
        {
            name: 'micy_dgrepQuery',
            description: 'Run a DGrep query (logs) with user confirmation. Requires micy.dgrep.* settings and env MICY_DGREP_ACCESS_TOKEN.',
            inputSchema: {
                type: 'object',
                properties: {
                    startTimeUtc: { type: 'string', description: 'Start time ISO 8601 UTC (e.g. 2025-12-20T00:00:00Z)' },
                    endTimeUtc: { type: 'string', description: 'End time ISO 8601 UTC (e.g. 2025-12-20T01:00:00Z)' },
                    query: { type: 'string', description: 'DGrep server query text' },
                    queryType: { type: 'string', description: 'Optional DGrep QueryType enum name' },
                    maxRows: { type: 'number', description: 'Optional max rows (default 2000)' }
                },
                required: ['startTimeUtc', 'endTimeUtc', 'query']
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
    
    // Build the initial prompt (seed with a small amount of context; agent can use tools to discover more)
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
Use micy_findFiles and micy_grep to locate the right files/lines.
Use micy_readFile if you need to read more file context.
Prefer micy_fileEditV2 when exact oldText matching is brittle.
Use micy_fileEdit or micy_fileEditV2 to make changes (user will be asked for confirmation).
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
            const assistantParts: Array<vscode.LanguageModelTextPart | vscode.LanguageModelToolCallPart> = [];
            const toolCalls: vscode.LanguageModelToolCallPart[] = [];
            
            for await (const part of response.stream) {
                if (part instanceof vscode.LanguageModelTextPart) {
                    textContent += part.value;
                    stream.markdown(part.value);
                    assistantParts.push(part);
                } else if (part instanceof vscode.LanguageModelToolCallPart) {
                    toolCalls.push(part);
                    assistantParts.push(part);
                }
            }

            // Persist the assistant response (including tool calls!) into the conversation.
            // This is required so ToolResultPart messages are a valid response to tool_calls.
            if (assistantParts.length > 0) {
                messages.push(vscode.LanguageModelChatMessage.Assistant(assistantParts));
            } else if (textContent.trim().length > 0) {
                messages.push(vscode.LanguageModelChatMessage.Assistant(textContent));
            }
            
            // If no tool calls, the LM is done thinking
            if (toolCalls.length === 0) {
                stream.markdown(`\n   ℹ️ No tool calls - LM completed reasoning\n`);
                result.success = true;
                result.summary = textContent;
                break;
            }
            
            // Process each tool call
            for (const toolCall of toolCalls) {
                stream.markdown(`\n🔧 **Tool Call: ${toolCall.name}**\n`);
                
                const toolResult = await executeToolCall(
                    toolCall.name,
                    toolCall.input as Record<string, unknown>,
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

        case 'micy_fileEditV2': {
            const filePath = input.filePath as string;
            const mode = input.mode as string;
            const description = (input.description as string) || 'Edit file';

            stream.markdown(`   📝 Editing (V2): ${vscode.workspace.asRelativePath(filePath)}\n`);
            stream.markdown(`   ${description}\n`);

            try {
                const result = await vscode.lm.invokeTool('micy_fileEditV2', {
                    input: {
                        filePath,
                        mode,
                        description,
                        oldText: input.oldText,
                        newText: input.newText,
                        startLine: input.startLine,
                        endLine: input.endLine,
                        replacementText: input.replacementText,
                        packageName: input.packageName,
                        newVersion: input.newVersion
                    },
                    toolInvocationToken: stream.toolInvocationToken
                }, token);

                for (const part of result.content) {
                    if (part instanceof vscode.LanguageModelTextPart) {
                        const parsed = JSON.parse(part.value);
                        if (parsed.success) {
                            stream.markdown(`   ✅ Edit applied\n`);
                            return { success: true, filesModified: [filePath], message: 'Edit applied' };
                        } else {
                            stream.markdown(`   ❌ Edit failed: ${parsed.error}\n`);
                            return { success: false, error: parsed.error || 'Edit failed' };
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
            const maxBytes = typeof input.maxBytes === 'number' ? input.maxBytes : 10000;
            stream.markdown(`   📖 Reading: ${vscode.workspace.asRelativePath(filePath)}\n`);
            
            try {
                const content = (await vscode.workspace.fs.readFile(vscode.Uri.file(filePath))).toString();
                const truncated = content.substring(0, Math.max(1, maxBytes));
                stream.markdown(`   ✅ Read ${content.length} bytes\n`);
                return { 
                    success: true, 
                    content: truncated,
                    message: `File content (${content.length > maxBytes ? 'truncated' : 'full'})`
                };
            } catch (error) {
                const errMsg = error instanceof Error ? error.message : String(error);
                stream.markdown(`   ❌ Could not read: ${errMsg}\n`);
                return { success: false, error: errMsg };
            }
        }

        case 'micy_findFiles': {
            const pattern = input.pattern as string;
            const exclude = (input.exclude as string) || '**/node_modules/**';
            const maxResults = typeof input.maxResults === 'number' ? input.maxResults : 50;

            stream.markdown(`   🔎 Finding files: \`${pattern}\`\n`);

            const workspaceFolder = vscode.workspace.workspaceFolders?.[0];
            if (!workspaceFolder) {
                return { success: false, error: 'No workspace folder open' };
            }

            const uris = await vscode.workspace.findFiles(
                new vscode.RelativePattern(workspaceFolder, pattern),
                exclude,
                maxResults
            );

            const files = uris.map(u => u.fsPath);
            return {
                success: true,
                message: JSON.stringify({ count: files.length, files }, null, 2)
            };
        }

        case 'micy_grep': {
            const query = input.query as string;
            const isRegex = typeof input.isRegex === 'boolean' ? input.isRegex : false;
            const include = (input.include as string) || '**/*';
            const maxResults = typeof input.maxResults === 'number' ? input.maxResults : 50;

            stream.markdown(`   🔍 Searching: ${isRegex ? 'regex' : 'text'} \`${query}\`\n`);

            const workspaceFolder = vscode.workspace.workspaceFolders?.[0];
            if (!workspaceFolder) {
                return { success: false, error: 'No workspace folder open' };
            }

            const results: Array<{ filePath: string; line: number; preview: string }> = [];
            const includePattern = new vscode.RelativePattern(workspaceFolder, include);
            const defaultExclude = new vscode.RelativePattern(
                workspaceFolder,
                '**/{node_modules,out,dist,build,.git,.vscode-test}/**'
            );

            // VS Code typings in this repo do not include workspace.findTextInFiles,
            // so implement a lightweight grep using findFiles + fs.readFile.
            const uris = await vscode.workspace.findFiles(includePattern, defaultExclude);
            const decoder = new TextDecoder('utf-8');
            const maxFileBytes = 1_000_000; // avoid scanning very large files
            const lowerNeedle = query.toLowerCase();
            const regex = isRegex ? new RegExp(query, 'i') : undefined;

            for (const uri of uris) {
                if (results.length >= maxResults) break;

                let bytes: Uint8Array;
                try {
                    bytes = await vscode.workspace.fs.readFile(uri);
                } catch {
                    continue;
                }

                if (bytes.byteLength > maxFileBytes) continue;

                // Skip likely-binary files (simple NUL byte heuristic)
                if (bytes.includes(0)) continue;

                const text = decoder.decode(bytes);
                const lines = text.split(/\r?\n/);
                for (let i = 0; i < lines.length; i++) {
                    if (results.length >= maxResults) break;
                    const lineText = lines[i];

                    const matched = regex
                        ? regex.test(lineText)
                        : lineText.toLowerCase().includes(lowerNeedle);

                    if (!matched) continue;

                    results.push({
                        filePath: uri.fsPath,
                        line: i + 1,
                        preview: lineText.trim()
                    });
                }
            }

            return {
                success: true,
                message: JSON.stringify({ count: results.length, results }, null, 2)
            };
        }

        case 'micy_dgrepQuery': {
            const startTimeUtc = input.startTimeUtc as string;
            const endTimeUtc = input.endTimeUtc as string;
            const query = input.query as string;
            const queryType = input.queryType as string | undefined;
            const maxRows = typeof input.maxRows === 'number' ? input.maxRows : undefined;

            stream.markdown(`   🔎 DGrep query (UTC): ${startTimeUtc} → ${endTimeUtc}\n`);

            try {
                const result = await vscode.lm.invokeTool('micy_dgrepQuery', {
                    input: { startTimeUtc, endTimeUtc, query, queryType, maxRows },
                    toolInvocationToken: stream.toolInvocationToken
                }, token);

                for (const part of result.content) {
                    if (part instanceof vscode.LanguageModelTextPart) {
                        const text = part.value;
                        try {
                            const parsed = JSON.parse(text);
                            if (parsed?.success) {
                                stream.markdown(`   ✅ DGrep query succeeded\n`);
                                return { success: true, message: text, content: text };
                            }

                            stream.markdown(`   ❌ DGrep query failed\n`);
                            return { success: false, error: parsed?.error?.message || 'DGrep query failed', content: text };
                        } catch {
                            // If it isn't JSON, still return it as content.
                            return { success: true, message: text, content: text };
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
        
        case 'micy_taskComplete': {
            // Handled in the main loop
            return { success: true, message: 'Task marked complete' };
        }
        
        default:
            stream.markdown(`   ⚠️ Unknown tool: ${toolName}\n`);
            return { success: false, error: `Unknown tool: ${toolName}` };
    }
}
