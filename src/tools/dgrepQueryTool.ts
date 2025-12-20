import * as vscode from 'vscode';
import { getDGrepConfig, runDGrepQueryRowSet } from '../services/dgrepService';

export interface DGrepQueryToolInput {
    startTimeUtc: string;
    endTimeUtc: string;
    query: string;
    queryType?: string;
    maxRows?: number;
}

class DGrepQueryTool implements vscode.LanguageModelTool<DGrepQueryToolInput> {
    async prepareInvocation(
        options: vscode.LanguageModelToolInvocationPrepareOptions<DGrepQueryToolInput>,
        _token: vscode.CancellationToken
    ): Promise<vscode.PreparedToolInvocation> {
        const input = options.input;

        let cfgSummary = 'Configuration missing';
        try {
            const cfg = getDGrepConfig();
            cfgSummary = `Endpoint: \`${cfg.endpoint}\`\n\nMDS: \`${cfg.mdsEndpoint}\`\n\nNamespaceRegex: \`${cfg.namespaceRegex}\``;
        } catch {
            // keep cfgSummary
        }

        const preview = new vscode.MarkdownString();
        preview.appendMarkdown('### 🔎 DGrep Query\n\n');
        preview.appendMarkdown(`**Time range (UTC):** ${input.startTimeUtc} → ${input.endTimeUtc}\n\n`);
        preview.appendMarkdown(`**Max rows:** ${typeof input.maxRows === 'number' ? input.maxRows : 2000}\n\n`);
        if (input.queryType) {
            preview.appendMarkdown(`**Query type:** \`${input.queryType}\`\n\n`);
        }
        preview.appendMarkdown('**Query:**\n');
        preview.appendCodeblock(input.query, 'text');
        preview.appendMarkdown('\n---\n\n');
        preview.appendMarkdown(cfgSummary);

        return {
            confirmationMessages: {
                title: 'Run DGrep Query?',
                message: preview
            }
        };
    }

    async invoke(
        options: vscode.LanguageModelToolInvocationOptions<DGrepQueryToolInput>,
        token: vscode.CancellationToken
    ): Promise<vscode.LanguageModelToolResult> {
        try {
            const result = await runDGrepQueryRowSet(options.input, token);
            return new vscode.LanguageModelToolResult([
                new vscode.LanguageModelTextPart(JSON.stringify(result))
            ]);
        } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            return new vscode.LanguageModelToolResult([
                new vscode.LanguageModelTextPart(JSON.stringify({
                    success: false,
                    error: { message }
                }))
            ]);
        }
    }
}

let toolRegistration: vscode.Disposable | undefined;

export function registerDGrepQueryTool(): vscode.Disposable {
    if (toolRegistration) {
        return toolRegistration;
    }

    toolRegistration = vscode.lm.registerTool('micy_dgrepQuery', new DGrepQueryTool());
    return toolRegistration;
}
