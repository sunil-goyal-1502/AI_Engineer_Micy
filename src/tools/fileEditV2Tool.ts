/**
 * File Edit Tool V2 for Language Model
 *
 * Adds a more robust edit primitive than micy_fileEdit:
 * - mode=replace: exact oldText -> newText (same as v1)
 * - mode=lineRange: replace an inclusive 1-based line range with replacementText
 *
 * All edits require explicit user confirmation via VS Code's LanguageModelTool UI.
 */

import * as vscode from 'vscode';

export type FileEditV2Mode = 'replace' | 'lineRange';

export interface FileEditV2Input {
    filePath: string;
    mode: FileEditV2Mode;
    description: string;

    // replace mode
    oldText?: string;
    newText?: string;

    // lineRange mode
    startLine?: number; // 1-based
    endLine?: number;   // 1-based inclusive
    replacementText?: string;

    // optional display fields
    packageName?: string;
    newVersion?: string;
}

export interface FileEditV2Result {
    success: boolean;
    message: string;
    filePath?: string;
    error?: string;
}

function clamp(n: number, min: number, max: number): number {
    return Math.max(min, Math.min(max, n));
}

function getLines(text: string): string[] {
    // Preserve empty trailing line semantics reasonably
    return text.split(/\r?\n/);
}

function getLineRangePreview(lines: string[], startLine: number, endLine: number, maxLines: number = 40): string {
    const startIdx = clamp(startLine - 1, 0, Math.max(0, lines.length - 1));
    const endIdx = clamp(endLine - 1, 0, Math.max(0, lines.length - 1));
    const slice = lines.slice(startIdx, endIdx + 1);

    if (slice.length <= maxLines) {
        return slice.join('\n');
    }

    const head = slice.slice(0, Math.floor(maxLines / 2)).join('\n');
    const tail = slice.slice(slice.length - Math.floor(maxLines / 2)).join('\n');
    return `${head}\n...(${slice.length - maxLines} lines omitted)...\n${tail}`;
}

class FileEditV2Tool implements vscode.LanguageModelTool<FileEditV2Input> {
    async prepareInvocation(
        options: vscode.LanguageModelToolInvocationPrepareOptions<FileEditV2Input>,
        _token: vscode.CancellationToken
    ): Promise<vscode.PreparedToolInvocation> {
        const input = options.input;
        const relativePath = vscode.workspace.asRelativePath(input.filePath);

        let title = '📝 Confirm File Edit (V2)';
        if (input.packageName && input.newVersion) {
            title = `📦 Update ${input.packageName}`;
        }

        const preview = new vscode.MarkdownString();
        preview.appendMarkdown(`**File:** \`${relativePath}\`\n\n`);
        preview.appendMarkdown(`**Mode:** \`${input.mode}\`\n\n`);
        preview.appendMarkdown(`**Description:** ${input.description}\n\n`);

        if (input.mode === 'replace') {
            preview.appendMarkdown('---\n\n');
            preview.appendMarkdown('**Before (snippet):**\n');
            preview.appendCodeblock((input.oldText || '').substring(0, 400) + ((input.oldText || '').length > 400 ? '\n...(truncated)...' : ''), 'text');
            preview.appendMarkdown('\n**After (snippet):**\n');
            preview.appendCodeblock((input.newText || '').substring(0, 400) + ((input.newText || '').length > 400 ? '\n...(truncated)...' : ''), 'text');
        } else {
            const startLine = input.startLine ?? 1;
            const endLine = input.endLine ?? startLine;
            preview.appendMarkdown(`---\n\n**Line Range:** ${startLine}-${endLine}\n\n`);
            preview.appendMarkdown('**Replacement (snippet):**\n');
            preview.appendCodeblock((input.replacementText || '').substring(0, 800) + ((input.replacementText || '').length > 800 ? '\n...(truncated)...' : ''), 'text');
        }

        return {
            invocationMessage: `Editing ${relativePath}...`,
            confirmationMessages: {
                title,
                message: preview
            }
        };
    }

    async invoke(
        options: vscode.LanguageModelToolInvocationOptions<FileEditV2Input>,
        _token: vscode.CancellationToken
    ): Promise<vscode.LanguageModelToolResult> {
        const input = options.input;

        try {
            const uri = vscode.Uri.file(input.filePath);
            const currentContent = (await vscode.workspace.fs.readFile(uri)).toString();

            if (input.mode === 'replace') {
                const oldText = input.oldText ?? '';
                const newText = input.newText ?? '';

                if (!oldText) {
                    return new vscode.LanguageModelToolResult([
                        new vscode.LanguageModelTextPart(JSON.stringify({
                            success: false,
                            message: 'Missing oldText for replace mode',
                            error: 'Invalid input'
                        } satisfies FileEditV2Result))
                    ]);
                }

                if (!currentContent.includes(oldText)) {
                    return new vscode.LanguageModelToolResult([
                        new vscode.LanguageModelTextPart(JSON.stringify({
                            success: false,
                            message: 'Could not find the text to replace',
                            error: 'Text not found in file'
                        } satisfies FileEditV2Result))
                    ]);
                }

                const newContent = currentContent.replace(oldText, newText);
                await vscode.workspace.fs.writeFile(uri, new TextEncoder().encode(newContent));

                return new vscode.LanguageModelToolResult([
                    new vscode.LanguageModelTextPart(JSON.stringify({
                        success: true,
                        message: `Successfully updated ${vscode.workspace.asRelativePath(uri)}`,
                        filePath: input.filePath
                    } satisfies FileEditV2Result))
                ]);
            }

            // lineRange mode
            const startLine = input.startLine;
            const endLine = input.endLine;
            const replacementText = input.replacementText ?? '';

            if (!startLine || !endLine || startLine < 1 || endLine < startLine) {
                return new vscode.LanguageModelToolResult([
                    new vscode.LanguageModelTextPart(JSON.stringify({
                        success: false,
                        message: 'Invalid startLine/endLine for lineRange mode',
                        error: 'Invalid input'
                    } satisfies FileEditV2Result))
                ]);
            }

            const lines = getLines(currentContent);
            if (startLine > lines.length) {
                return new vscode.LanguageModelToolResult([
                    new vscode.LanguageModelTextPart(JSON.stringify({
                        success: false,
                        message: `startLine ${startLine} exceeds file length (${lines.length})`,
                        error: 'Line out of range'
                    } satisfies FileEditV2Result))
                ]);
            }

            const safeEndLine = Math.min(endLine, lines.length);

            const before = lines.slice(0, startLine - 1);
            const after = lines.slice(safeEndLine);
            const replacementLines = getLines(replacementText);

            const newLines = [...before, ...replacementLines, ...after];
            const newContent = newLines.join('\n');

            await vscode.workspace.fs.writeFile(uri, new TextEncoder().encode(newContent));

            return new vscode.LanguageModelToolResult([
                new vscode.LanguageModelTextPart(JSON.stringify({
                    success: true,
                    message: `Successfully updated ${vscode.workspace.asRelativePath(uri)} (lines ${startLine}-${safeEndLine})`,
                    filePath: input.filePath
                } satisfies FileEditV2Result))
            ]);

        } catch (error) {
            const errorMessage = error instanceof Error ? error.message : String(error);
            return new vscode.LanguageModelToolResult([
                new vscode.LanguageModelTextPart(JSON.stringify({
                    success: false,
                    message: 'Failed to edit file',
                    error: errorMessage
                } satisfies FileEditV2Result))
            ]);
        }
    }
}

let toolRegistration: vscode.Disposable | undefined;

export function registerFileEditV2Tool(): vscode.Disposable {
    if (toolRegistration) {
        return toolRegistration;
    }

    toolRegistration = vscode.lm.registerTool('micy_fileEditV2', new FileEditV2Tool());
    return toolRegistration;
}
