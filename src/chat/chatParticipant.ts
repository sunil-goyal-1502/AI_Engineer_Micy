import * as vscode from 'vscode';
import { PythonBridge } from '../bridge/pythonBridge';
import { TodoTreeProvider } from '../views/todoTreeProvider';
import { SetupWizard } from '../setup/setupWizard';

const PARTICIPANT_ID = 'micy.aiEngineer';

// Store review comments for posting to PR
interface ReviewComment {
    filePath: string;
    line: number;
    comment: string;
    severity: 'critical' | 'warning' | 'suggestion';
    suggestedCode?: string;
    sfiPillar?: string;      // SFI Pillar (e.g., "Protect Identities and Secrets")
    sfiPrinciple?: string;   // SFI Engineering Principle (e.g., "Secure by Default")
    isDuplicate?: boolean;   // Whether this comment duplicates an existing PR comment
    existingAuthor?: string; // Who already made a similar comment
}

// Existing comments from PR threads
interface ExistingPRComment {
    id: number;
    threadId: number;
    author: string;
    content: string;
    filePath?: string;
    line?: number;
    status: string;
}

// Microsoft Secure Future Initiative (SFI) Reference
const SFI_PILLARS = {
    IDENTITIES: 'Protect Identities and Secrets',
    TENANTS: 'Protect Tenants and Isolate Production Systems', 
    NETWORKS: 'Protect Networks',
    ENGINEERING: 'Protect Engineering Systems',
    THREATS: 'Monitor and Detect Threats',
    RESPONSE: 'Accelerate Response and Remediation'
};

const SFI_PRINCIPLES = {
    SECURE_BY_DEFAULT: 'Secure by Default',
    SECURE_BY_DESIGN: 'Secure by Design', 
    SECURE_OPERATIONS: 'Secure Operations'
};

interface PRReviewData {
    prId: string;
    repoId: string;
    comments: ReviewComment[];
    files?: Array<{ path: string; changeType: string; content?: string }>;
    title?: string;
}

// Global storage for the last review (to enable posting comments)
let lastReviewData: PRReviewData | null = null;

// Global storage for the last Mermaid diagram
let lastMermaidDiagram: string | null = null;



export class MicyChatParticipant implements vscode.Disposable {
    private participant: vscode.ChatParticipant;
    private pythonBridge: PythonBridge;
    private todoTreeProvider: TodoTreeProvider;
    private context: vscode.ExtensionContext;

    constructor(
        context: vscode.ExtensionContext,
        pythonBridge: PythonBridge,
        todoTreeProvider: TodoTreeProvider
    ) {
        this.context = context;
        this.pythonBridge = pythonBridge;
        this.todoTreeProvider = todoTreeProvider;

        // Create chat participant
        this.participant = vscode.chat.createChatParticipant(PARTICIPANT_ID, this.handleRequest.bind(this));
        this.participant.iconPath = vscode.Uri.joinPath(context.extensionUri, 'resources', 'micy-icon.svg');
        
        // Register command to post review comments
        context.subscriptions.push(
            vscode.commands.registerCommand('micy.postReviewComments', () => this.postReviewComments())
        );

        // Register command to open Mermaid diagram
        context.subscriptions.push(
            vscode.commands.registerCommand('micy.openFlowDiagram', () => this.openMermaidDiagram())
        );

        // Register command to open PR Review View (ADO-style)
        context.subscriptions.push(
            vscode.commands.registerCommand('micy.openPRReviewView', () => this.openPRReviewView())
        );
        
        context.subscriptions.push(this.participant);
    }

    private openMermaidDiagram(): void {
        if (!lastMermaidDiagram) {
            vscode.window.showWarningMessage('No flow diagram available. Run a PR review first.');
            return;
        }

        // Create a webview panel
        const panel = vscode.window.createWebviewPanel(
            'micyFlowDiagram',
            '📊 PR Call Flow Diagram',
            vscode.ViewColumn.Beside,
            {
                enableScripts: true,
                retainContextWhenHidden: true
            }
        );

        // Handle messages from the webview
        panel.webview.onDidReceiveMessage(
            message => {
                if (message.command === 'openExternal') {
                    vscode.env.openExternal(vscode.Uri.parse(message.url));
                }
            },
            undefined,
            this.context.subscriptions
        );

        // HTML with Mermaid.js
        panel.webview.html = this.getMermaidHtml(lastMermaidDiagram);
    }

    private getMermaidHtml(mermaidCode: string): string {
        return `<!DOCTYPE html>
<html lang="en">
<head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <title>PR Call Flow Diagram</title>
    <script src="https://cdn.jsdelivr.net/npm/mermaid/dist/mermaid.min.js"></script>
    <style>
        body {
            font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Oxygen, Ubuntu, sans-serif;
            padding: 20px;
            background-color: var(--vscode-editor-background, #1e1e1e);
            color: var(--vscode-editor-foreground, #d4d4d4);
        }
        h1 {
            font-size: 1.5em;
            margin-bottom: 20px;
            color: var(--vscode-editor-foreground, #d4d4d4);
        }
        .mermaid {
            background: var(--vscode-editor-background, #1e1e1e);
        }
        .controls {
            margin-bottom: 20px;
        }
        button {
            background: var(--vscode-button-background, #0e639c);
            color: var(--vscode-button-foreground, white);
            border: none;
            padding: 8px 16px;
            margin-right: 10px;
            cursor: pointer;
            border-radius: 4px;
        }
        button:hover {
            background: var(--vscode-button-hoverBackground, #1177bb);
        }
        .code-block {
            background: var(--vscode-textCodeBlock-background, #2d2d2d);
            padding: 15px;
            border-radius: 4px;
            margin-top: 20px;
            display: none;
        }
        .code-block.visible {
            display: block;
        }
        pre {
            margin: 0;
            white-space: pre-wrap;
            font-family: 'Consolas', 'Courier New', monospace;
        }
    </style>
</head>
<body>
    <h1>📊 PR Call Flow Diagram</h1>
    <div class="controls">
        <button onclick="copyToClipboard()">📋 Copy Mermaid Code</button>
        <button onclick="toggleCode()">👁️ Toggle Code View</button>
        <button onclick="openInMermaidLive()">🔗 Open in Mermaid Live</button>
    </div>
    <div class="mermaid">
${mermaidCode}
    </div>
    <div class="code-block" id="codeBlock">
        <pre>${mermaidCode.replace(/</g, '&lt;').replace(/>/g, '&gt;')}</pre>
    </div>
    <script>
        const vscode = acquireVsCodeApi();
        const mermaidCode = ${JSON.stringify(mermaidCode)};
        
        mermaid.initialize({ 
            startOnLoad: true, 
            theme: 'dark',
            flowchart: {
                useMaxWidth: true,
                htmlLabels: true,
                curve: 'basis'
            }
        });

        function copyToClipboard() {
            navigator.clipboard.writeText(mermaidCode);
            alert('Mermaid code copied to clipboard!');
        }

        function toggleCode() {
            const codeBlock = document.getElementById('codeBlock');
            codeBlock.classList.toggle('visible');
        }

        function openInMermaidLive() {
            try {
                // Properly encode for base64 (handle Unicode)
                const encoded = btoa(unescape(encodeURIComponent(mermaidCode)));
                const url = 'https://mermaid.live/edit#base64:' + encoded;
                // Use VS Code API to open external URL
                vscode.postMessage({ command: 'openExternal', url: url });
            } catch (e) {
                console.error('Failed to encode:', e);
                alert('Failed to open Mermaid Live. Try copying the code instead.');
            }
        }
    </script>
</body>
</html>`;
    }

    private openPRReviewView(): void {
        if (!lastReviewData || !lastReviewData.files || lastReviewData.files.length === 0) {
            vscode.window.showWarningMessage('No PR review data available. Run a PR review first using @micy /review <PR-URL>');
            return;
        }

        const panel = vscode.window.createWebviewPanel(
            'micyPRReview',
            `📝 PR Review: #${lastReviewData.prId}`,
            vscode.ViewColumn.One,
            {
                enableScripts: true,
                retainContextWhenHidden: true
            }
        );

        panel.webview.onDidReceiveMessage(
            message => {
                if (message.command === 'postComment') {
                    this.postSingleComment(message.comment);
                } else if (message.command === 'postAllComments') {
                    this.postReviewComments();
                }
            },
            undefined,
            this.context.subscriptions
        );

        panel.webview.html = this.getPRReviewHtml(lastReviewData);
    }

    private async postSingleComment(comment: ReviewComment): Promise<void> {
        if (!lastReviewData) {
            vscode.window.showWarningMessage('No review data available.');
            return;
        }

        const config = SetupWizard.getConfig();
        const authString = `:${config.pat}`;
        const encoded = Buffer.from(authString).toString('base64');
        const headers = {
            'Authorization': `Basic ${encoded}`,
            'Content-Type': 'application/json'
        };

        try {
            const threadBody = {
                comments: [{
                    parentCommentId: 0,
                    content: this.formatCommentForADO(comment),
                    commentType: 1
                }],
                status: comment.severity === 'critical' ? 1 : 0,
                threadContext: {
                    filePath: comment.filePath,
                    rightFileStart: { line: comment.line, offset: 1 },
                    rightFileEnd: { line: comment.line, offset: 1 }
                }
            };

            const response = await fetch(
                `${config.organization}/${config.project}/_apis/git/repositories/${lastReviewData.repoId}/pullRequests/${lastReviewData.prId}/threads?api-version=7.0`,
                {
                    method: 'POST',
                    headers,
                    body: JSON.stringify(threadBody)
                }
            );

            if (response.ok) {
                vscode.window.showInformationMessage(`✅ Comment posted to ${comment.filePath}:${comment.line}`);
            } else {
                vscode.window.showErrorMessage(`Failed to post comment: ${response.statusText}`);
            }
        } catch (error) {
            vscode.window.showErrorMessage(`Error posting comment: ${error}`);
        }
    }

    private getPRReviewHtml(reviewData: PRReviewData): string {
        const files = reviewData.files || [];
        const comments = reviewData.comments || [];

        // Group comments by file
        const commentsByFile: { [key: string]: ReviewComment[] } = {};
        for (const comment of comments) {
            const normalizedPath = comment.filePath.replace(/\\/g, '/');
            if (!commentsByFile[normalizedPath]) {
                commentsByFile[normalizedPath] = [];
            }
            commentsByFile[normalizedPath].push(comment);
        }

        // Generate file tabs and content
        const fileTabsHtml = files.map((file, index) => {
            const normalizedPath = file.path.replace(/\\/g, '/');
            const fileComments = commentsByFile[normalizedPath] || [];
            const hasComments = fileComments.length > 0;
            const changeIcon = file.changeType === 'add' ? '🆕' : file.changeType === 'delete' ? '🗑️' : '✏️';
            const fileName = file.path.split('/').pop() || file.path;
            const commentBadge = hasComments ? `<span class="comment-badge">${fileComments.length}</span>` : '';
            
            return `<button class="file-tab ${index === 0 ? 'active' : ''}" data-file="${index}">
                ${changeIcon} ${fileName} ${commentBadge}
            </button>`;
        }).join('');

        const fileContentsHtml = files.map((file, fileIndex) => {
            const normalizedPath = file.path.replace(/\\/g, '/');
            const fileComments = commentsByFile[normalizedPath] || [];
            const lines = (file.content || '// Content not available').split('\n');
            
            // Create a map of comments by line number
            const commentsByLine: { [key: number]: ReviewComment[] } = {};
            for (const comment of fileComments) {
                if (!commentsByLine[comment.line]) {
                    commentsByLine[comment.line] = [];
                }
                commentsByLine[comment.line].push(comment);
            }

            const linesHtml = lines.map((line, lineIndex) => {
                const lineNum = lineIndex + 1;
                const lineComments = commentsByLine[lineNum] || [];
                const hasComment = lineComments.length > 0;
                const escapedLine = line
                    .replace(/&/g, '&amp;')
                    .replace(/</g, '&lt;')
                    .replace(/>/g, '&gt;')
                    .replace(/"/g, '&quot;');

                let commentsHtml = '';
                if (hasComment) {
                    commentsHtml = lineComments.map(c => {
                        const severityClass = c.severity === 'critical' ? 'critical' : c.severity === 'warning' ? 'warning' : 'suggestion';
                        const severityIcon = c.severity === 'critical' ? '🔴' : c.severity === 'warning' ? '🟡' : '🔵';
                        const isDuplicate = c.isDuplicate || false;
                        const duplicateClass = isDuplicate ? 'is-duplicate' : '';
                        
                        const suggestedCodeHtml = c.suggestedCode ? 
                            `<div class="suggested-code">
                                <div class="suggested-header">💡 Suggested Fix:</div>
                                <pre>${c.suggestedCode.replace(/</g, '&lt;').replace(/>/g, '&gt;')}</pre>
                            </div>` : '';
                        
                        // SFI (Secure Future Initiative) badge for security issues
                        const sfiHtml = (c.sfiPillar || c.sfiPrinciple) ? 
                            `<div class="sfi-badge">
                                <span class="sfi-icon">🛡️</span>
                                <span class="sfi-label">SFI:</span>
                                ${c.sfiPillar ? `<span class="sfi-pillar" title="SFI Pillar">${c.sfiPillar}</span>` : ''}
                                ${c.sfiPrinciple ? `<span class="sfi-principle" title="SFI Principle">| ${c.sfiPrinciple}</span>` : ''}
                            </div>` : '';
                        
                        // Duplicate badge showing who already made the comment
                        const duplicateBadgeHtml = isDuplicate ? 
                            `<div class="duplicate-badge">
                                <span class="duplicate-icon">🔄</span>
                                <span class="duplicate-text">Already commented by <strong>${c.existingAuthor || 'another reviewer'}</strong></span>
                            </div>` : '';
                        
                        // Disable post button for duplicates
                        const postBtnHtml = isDuplicate 
                            ? `<span class="post-btn disabled" title="Already commented by ${c.existingAuthor}">✓ Already Posted</span>`
                            : `<button class="post-btn" onclick="postComment(${JSON.stringify(c).replace(/"/g, '&quot;')})">📤 Post to PR</button>`;
                        
                        return `<div class="inline-comment ${severityClass} ${duplicateClass}">
                            <div class="comment-header">
                                <span class="severity-icon">${severityIcon}</span>
                                <span class="severity-label">${c.severity.toUpperCase()}</span>
                                ${postBtnHtml}
                            </div>
                            ${duplicateBadgeHtml}
                            ${sfiHtml}
                            <div class="comment-body">${c.comment.replace(/</g, '&lt;').replace(/>/g, '&gt;')}</div>
                            ${suggestedCodeHtml}
                        </div>`;
                    }).join('');
                }

                return `<div class="line-wrapper ${hasComment ? 'has-comment' : ''}">
                    <div class="line">
                        <span class="line-number">${lineNum}</span>
                        <span class="line-content">${escapedLine || ' '}</span>
                    </div>
                    ${commentsHtml}
                </div>`;
            }).join('');

            return `<div class="file-content ${fileIndex === 0 ? 'active' : ''}" data-file="${fileIndex}">
                <div class="file-header">
                    <span class="file-path">${file.path}</span>
                    <span class="change-type ${file.changeType}">${file.changeType.toUpperCase()}</span>
                    ${fileComments.length > 0 ? `<span class="file-comments-count">${fileComments.length} comments</span>` : ''}
                </div>
                <div class="code-container">
                    ${linesHtml}
                </div>
            </div>`;
        }).join('');

        return `<!DOCTYPE html>
<html lang="en">
<head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <title>PR Review</title>
    <style>
        * {
            box-sizing: border-box;
            margin: 0;
            padding: 0;
        }
        body {
            font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;
            background: var(--vscode-editor-background, #1e1e1e);
            color: var(--vscode-editor-foreground, #d4d4d4);
            padding: 0;
        }
        .header {
            background: var(--vscode-titleBar-activeBackground, #3c3c3c);
            padding: 15px 20px;
            border-bottom: 1px solid var(--vscode-panel-border, #454545);
            display: flex;
            justify-content: space-between;
            align-items: center;
        }
        .header h1 {
            font-size: 1.2em;
            font-weight: 500;
        }
        .header-actions {
            display: flex;
            gap: 10px;
        }
        .header-btn {
            background: var(--vscode-button-background, #0e639c);
            color: var(--vscode-button-foreground, white);
            border: none;
            padding: 8px 16px;
            border-radius: 4px;
            cursor: pointer;
            font-size: 13px;
        }
        .header-btn:hover {
            background: var(--vscode-button-hoverBackground, #1177bb);
        }
        .stats {
            display: flex;
            gap: 20px;
            padding: 10px 20px;
            background: var(--vscode-sideBar-background, #252526);
            border-bottom: 1px solid var(--vscode-panel-border, #454545);
            font-size: 13px;
        }
        .stat-item {
            display: flex;
            align-items: center;
            gap: 5px;
        }
        .file-tabs {
            display: flex;
            flex-wrap: wrap;
            gap: 2px;
            padding: 10px 20px;
            background: var(--vscode-sideBar-background, #252526);
            border-bottom: 1px solid var(--vscode-panel-border, #454545);
            overflow-x: auto;
        }
        .file-tab {
            background: var(--vscode-tab-inactiveBackground, #2d2d2d);
            border: none;
            color: var(--vscode-tab-inactiveForeground, #888);
            padding: 8px 16px;
            cursor: pointer;
            border-radius: 4px 4px 0 0;
            font-size: 13px;
            display: flex;
            align-items: center;
            gap: 6px;
            white-space: nowrap;
        }
        .file-tab:hover {
            background: var(--vscode-tab-hoverBackground, #383838);
        }
        .file-tab.active {
            background: var(--vscode-tab-activeBackground, #1e1e1e);
            color: var(--vscode-tab-activeForeground, #fff);
            border-bottom: 2px solid var(--vscode-focusBorder, #007fd4);
        }
        .comment-badge {
            background: var(--vscode-badge-background, #4d4d4d);
            color: var(--vscode-badge-foreground, #fff);
            padding: 2px 6px;
            border-radius: 10px;
            font-size: 11px;
            min-width: 18px;
            text-align: center;
        }
        .file-content {
            display: none;
        }
        .file-content.active {
            display: block;
        }
        .file-header {
            padding: 10px 20px;
            background: var(--vscode-editorGroupHeader-tabsBackground, #252526);
            border-bottom: 1px solid var(--vscode-panel-border, #454545);
            display: flex;
            align-items: center;
            gap: 15px;
        }
        .file-path {
            font-family: 'Consolas', monospace;
            font-size: 13px;
        }
        .change-type {
            font-size: 11px;
            padding: 2px 8px;
            border-radius: 3px;
            font-weight: 600;
        }
        .change-type.add { background: #2ea043; color: white; }
        .change-type.edit { background: #d29922; color: black; }
        .change-type.delete { background: #f85149; color: white; }
        .file-comments-count {
            margin-left: auto;
            font-size: 12px;
            color: var(--vscode-descriptionForeground, #888);
        }
        .code-container {
            font-family: 'Consolas', 'Courier New', monospace;
            font-size: 13px;
            line-height: 1.5;
            overflow-x: auto;
        }
        .line-wrapper {
            border-left: 3px solid transparent;
        }
        .line-wrapper.has-comment {
            border-left-color: var(--vscode-editorWarning-foreground, #cca700);
            background: rgba(204, 167, 0, 0.1);
        }
        .line {
            display: flex;
            min-height: 22px;
        }
        .line:hover {
            background: var(--vscode-list-hoverBackground, #2a2d2e);
        }
        .line-number {
            min-width: 50px;
            padding: 0 10px;
            text-align: right;
            color: var(--vscode-editorLineNumber-foreground, #858585);
            user-select: none;
            background: var(--vscode-editorGutter-background, #1e1e1e);
            border-right: 1px solid var(--vscode-panel-border, #454545);
        }
        .line-content {
            padding: 0 10px;
            white-space: pre;
            flex: 1;
        }
        .inline-comment {
            margin: 5px 0 5px 50px;
            padding: 12px 15px;
            border-radius: 6px;
            border-left: 4px solid;
        }
        .inline-comment.critical {
            background: rgba(248, 81, 73, 0.15);
            border-left-color: #f85149;
        }
        .inline-comment.warning {
            background: rgba(210, 153, 34, 0.15);
            border-left-color: #d29922;
        }
        .inline-comment.suggestion {
            background: rgba(56, 139, 253, 0.15);
            border-left-color: #388bfd;
        }
        .comment-header {
            display: flex;
            align-items: center;
            gap: 8px;
            margin-bottom: 8px;
        }
        .severity-icon {
            font-size: 14px;
        }
        .severity-label {
            font-size: 11px;
            font-weight: 600;
            text-transform: uppercase;
        }
        .post-btn {
            margin-left: auto;
            background: var(--vscode-button-secondaryBackground, #3a3d41);
            color: var(--vscode-button-secondaryForeground, #fff);
            border: none;
            padding: 4px 10px;
            border-radius: 3px;
            cursor: pointer;
            font-size: 11px;
        }
        .post-btn:hover {
            background: var(--vscode-button-secondaryHoverBackground, #45494e);
        }
        .comment-body {
            font-size: 13px;
            line-height: 1.5;
            color: var(--vscode-editor-foreground, #d4d4d4);
        }
        .suggested-code {
            margin-top: 10px;
            background: var(--vscode-textCodeBlock-background, #2d2d2d);
            border-radius: 4px;
            overflow: hidden;
        }
        .suggested-header {
            padding: 6px 10px;
            background: rgba(255,255,255,0.05);
            font-size: 11px;
            font-weight: 600;
            color: var(--vscode-textLink-foreground, #3794ff);
        }
        .suggested-code pre {
            padding: 10px;
            margin: 0;
            font-size: 12px;
            overflow-x: auto;
            white-space: pre-wrap;
        }
        /* SFI (Secure Future Initiative) Badge Styles */
        .sfi-badge {
            display: flex;
            align-items: center;
            gap: 6px;
            padding: 6px 10px;
            margin: 8px 0;
            background: linear-gradient(135deg, rgba(0, 120, 212, 0.15), rgba(138, 43, 226, 0.15));
            border: 1px solid rgba(0, 120, 212, 0.3);
            border-radius: 4px;
            font-size: 11px;
        }
        .sfi-icon {
            font-size: 14px;
        }
        .sfi-label {
            font-weight: 700;
            color: var(--vscode-textLink-foreground, #3794ff);
            text-transform: uppercase;
            letter-spacing: 0.5px;
        }
        .sfi-pillar {
            color: #ff9500;
            font-weight: 600;
        }
        .sfi-principle {
            color: #a855f7;
            font-weight: 500;
        }
        /* Duplicate comment styles */
        .inline-comment.is-duplicate {
            opacity: 0.7;
            border-style: dashed;
        }
        .duplicate-badge {
            display: flex;
            align-items: center;
            gap: 6px;
            padding: 6px 10px;
            margin: 8px 0;
            background: linear-gradient(135deg, rgba(128, 128, 128, 0.2), rgba(100, 100, 100, 0.2));
            border: 1px dashed rgba(128, 128, 128, 0.5);
            border-radius: 4px;
            font-size: 11px;
            color: var(--vscode-descriptionForeground, #888);
        }
        .duplicate-icon {
            font-size: 14px;
        }
        .duplicate-text {
            color: var(--vscode-descriptionForeground, #888);
        }
        .duplicate-text strong {
            color: var(--vscode-textLink-foreground, #3794ff);
        }
        .post-btn.disabled {
            background: var(--vscode-button-secondaryBackground, #3a3d41);
            color: var(--vscode-descriptionForeground, #888);
            cursor: not-allowed;
            opacity: 0.6;
            padding: 4px 10px;
            border-radius: 4px;
            font-size: 11px;
        }
        .summary-panel {
            padding: 15px 20px;
            background: var(--vscode-sideBar-background, #252526);
            border-bottom: 1px solid var(--vscode-panel-border, #454545);
        }
        .summary-title {
            font-size: 14px;
            font-weight: 600;
            margin-bottom: 10px;
        }
        .summary-grid {
            display: grid;
            grid-template-columns: repeat(auto-fit, minmax(150px, 1fr));
            gap: 10px;
        }
        .summary-item {
            display: flex;
            align-items: center;
            gap: 8px;
            font-size: 13px;
        }
    </style>
</head>
<body>
    <div class="header">
        <h1>📝 PR #${reviewData.prId}: ${reviewData.title || 'Code Review'}</h1>
        <div class="header-actions">
            <button class="header-btn" onclick="postAllComments()">📤 Post All Comments to PR</button>
        </div>
    </div>
    
    <div class="stats">
        <div class="stat-item">📁 <strong>${files.length}</strong> files</div>
        <div class="stat-item">💬 <strong>${comments.length}</strong> comments</div>
        <div class="stat-item">🔴 <strong>${comments.filter(c => c.severity === 'critical').length}</strong> critical</div>
        <div class="stat-item">🟡 <strong>${comments.filter(c => c.severity === 'warning').length}</strong> warnings</div>
        <div class="stat-item">🔵 <strong>${comments.filter(c => c.severity === 'suggestion').length}</strong> suggestions</div>
    </div>

    <div class="file-tabs">
        ${fileTabsHtml}
    </div>

    ${fileContentsHtml}

    <script>
        const vscode = acquireVsCodeApi();

        // Tab switching
        document.querySelectorAll('.file-tab').forEach(tab => {
            tab.addEventListener('click', () => {
                const fileIndex = tab.dataset.file;
                
                // Update active tab
                document.querySelectorAll('.file-tab').forEach(t => t.classList.remove('active'));
                tab.classList.add('active');
                
                // Update active content
                document.querySelectorAll('.file-content').forEach(c => c.classList.remove('active'));
                document.querySelector(\`.file-content[data-file="\${fileIndex}"]\`).classList.add('active');
            });
        });

        function postComment(comment) {
            vscode.postMessage({ command: 'postComment', comment: comment });
        }

        function postAllComments() {
            vscode.postMessage({ command: 'postAllComments' });
        }
    </script>
</body>
</html>`;
    }

    private async handleRequest(
        request: vscode.ChatRequest,
        context: vscode.ChatContext,
        stream: vscode.ChatResponseStream,
        token: vscode.CancellationToken
    ): Promise<vscode.ChatResult> {
        const command = request.command;

        try {
            switch (command) {
                case 'bug':
                    return await this.handleBugCommand(request, stream, token);
                case 'review':
                    return await this.handleReviewCommand(request, stream, token);
                case 'task':
                    return await this.handleTaskCommand(request, stream, token);
                case 'setup':
                    return await this.handleSetupCommand(stream);
                default:
                    return await this.handleGeneralQuery(request, stream, token);
            }
        } catch (error) {
            stream.markdown(`❌ **Error**: ${error instanceof Error ? error.message : 'Unknown error occurred'}`);
            return { errorDetails: { message: String(error) } };
        }
    }

    private async handleBugCommand(
        request: vscode.ChatRequest,
        stream: vscode.ChatResponseStream,
        token: vscode.CancellationToken
    ): Promise<vscode.ChatResult> {
        const bugId = request.prompt.trim();
        
        if (!bugId) {
            stream.markdown('⚠️ Please provide an ADO Bug ID. Usage: `/bug <ADO-BUG-ID>`');
            return {};
        }

        stream.markdown(`🔍 **Fetching bug details for ID: ${bugId}**\n\n`);
        stream.progress('Connecting to Azure DevOps...');

        // Call Python backend for bug analysis
        const result = await this.pythonBridge.analyzeBug(bugId, (update: string) => {
            stream.markdown(update);
        });

        if (result.todoList) {
            this.todoTreeProvider.updateTodos(result.todoList);
        }

        stream.markdown('\n\n---\n');
        stream.markdown('📋 **TODO List updated** - Check the Micy panel for task progress\n');

        if (result.suggestedFix) {
            stream.markdown('\n### Suggested Fix:\n');
            stream.markdown('```' + result.language + '\n' + result.suggestedFix + '\n```\n');
        }

        return {
            metadata: {
                command: 'bug',
                bugId: bugId,
                status: result.status
            }
        };
    }

    private async handleReviewCommand(
        request: vscode.ChatRequest,
        stream: vscode.ChatResponseStream,
        token: vscode.CancellationToken
    ): Promise<vscode.ChatResult> {
        const prUrl = request.prompt.trim();
        
        if (!prUrl) {
            stream.markdown('⚠️ Please provide an ADO PR URL. Usage: `/review <ADO-PR-URL>`');
            return {};
        }

        stream.markdown(`🔍 **Reviewing PR: ${prUrl}**\n\n`);
        stream.progress('Fetching PR details from Azure DevOps...');

        // Check if ADO is configured
        if (!SetupWizard.isConfigured()) {
            stream.markdown('⚠️ **Azure DevOps not configured**\n\n');
            stream.markdown('Please run `/setup` first to configure your ADO connection.\n');
            return {};
        }

        // Fetch PR details and changes
        const prData = await this.fetchPRData(prUrl);
        
        if (!prData.success) {
            stream.markdown(`❌ **Error**: ${prData.error}\n`);
            return { errorDetails: { message: prData.error || 'Unknown error' } };
        }

        stream.markdown(`### PR #${prData.prId}: ${prData.title}\n\n`);
        stream.markdown(`**Author**: ${prData.author}\n`);
        stream.markdown(`**Branch**: ${prData.sourceBranch} → ${prData.targetBranch}\n`);
        stream.markdown(`**Files Changed**: ${prData.files?.length || 0}\n\n`);

        if (!prData.files || prData.files.length === 0) {
            stream.markdown('⚠️ No file changes found in this PR.\n');
            return {};
        }

        // Show files being reviewed
        stream.markdown('---\n\n');
        stream.markdown('**Files in this PR:**\n');
        for (const file of prData.files.slice(0, 10)) {
            stream.markdown(`- \`${file.path}\` (${file.changeType})\n`);
        }
        if (prData.files.length > 10) {
            stream.markdown(`- ... and ${prData.files.length - 10} more files\n`);
        }
        stream.markdown('\n---\n\n');

        // Fetch existing comments from the PR to avoid duplicates
        stream.progress('Fetching existing PR comments...');
        let existingComments: ExistingPRComment[] = [];
        try {
            existingComments = await this.fetchExistingPRComments(prData.repoId || '', prData.prId || '');
            if (existingComments.length > 0) {
                stream.markdown(`📝 **Found ${existingComments.length} existing comments** from other reviewers. Will check for duplicates.\n\n`);
            }
        } catch (error) {
            console.error('Error fetching existing comments:', error);
            // Continue with review even if we can't fetch existing comments
        }

        // First, generate PR Score Card
        stream.progress('Step 1/5: Analyzing PR quality metrics...');
        stream.markdown('### ⏳ Review Progress\n\n');
        stream.markdown('- [🔄] Analyzing PR quality metrics...\n');
        try {
            await this.generatePRScoreCard(request, stream, token, prData);
            stream.markdown('- [✅] PR Score Card generated\n');
        } catch (error) {
            console.error('Error generating PR score card:', error);
            stream.markdown('- [⚠️] PR Score Card skipped\n');
        }

        // Generate PR Summary explaining what the PR is trying to achieve
        stream.progress('Step 2/5: Understanding PR intent...');
        stream.markdown('- [🔄] Generating PR summary...\n');
        try {
            await this.generatePRSummary(request, stream, token, prData);
            stream.markdown('- [✅] PR Summary generated\n');
        } catch (error) {
            console.error('Error generating PR summary:', error);
            stream.markdown('- [⚠️] PR Summary skipped\n');
        }

        // Generate call flow diagram if we have enough data
        stream.progress('Step 3/5: Analyzing code interactions...');
        stream.markdown('- [🔄] Creating call flow diagram...\n');
        try {
            await this.generateCallFlowDiagram(request, stream, token, prData);
            stream.markdown('- [✅] Call flow diagram generated\n');
        } catch (error) {
            console.error('Error generating call flow:', error);
            stream.markdown('- [⚠️] Call flow diagram skipped\n');
        }

        // Now use AI to review the code and collect structured comments
        stream.markdown('- [🔄] Running AI code analysis...\n\n');
        stream.markdown('---\n\n');
        stream.markdown('## 🤖 Step 4/5: AI Code Review\n\n');
        stream.markdown('> ⏳ **Please wait...** The AI is analyzing your code for bugs, security issues, performance problems, and more.\n');
        stream.markdown('> This typically takes 30-60 seconds depending on the number of files.\n\n');
        stream.progress('Step 4/5: AI is reviewing code (this may take a moment)...');

        // Initialize review data storage with files for diff view
        lastReviewData = {
            prId: prData.prId || '',
            repoId: prData.repoId || '',
            comments: [],
            files: (prData.files || []).map(f => ({
                path: f.path,
                changeType: f.changeType,
                content: f.content || ''
            })),
            title: prData.title || ''
        };

        let reviewComments: ReviewComment[] = [];
        
        try {
            reviewComments = await this.performAIReviewWithComments(request, stream, token, prData, existingComments);
        } catch (error) {
            stream.markdown(`\n⚠️ AI review encountered an issue: ${error instanceof Error ? error.message : 'Unknown error'}\n`);
        }

        // Force UI update by changing progress indicator FIRST
        stream.progress('Step 5/5: Checking for duplicate comments...');
        
        // Small delay to allow UI to update and show the progress change
        await new Promise(resolve => setTimeout(resolve, 100));

        // STEP 5: Duplicate detection - Now shows separately after progress update
        stream.markdown('\n\n---\n\n');
        stream.markdown('## 🔄 Step 5/5: Analyzing Existing Comments\n\n');
        
        if (existingComments.length === 0) {
            stream.markdown('ℹ️ No existing comments found on this PR. All suggestions are new.\n\n');
        } else {
            stream.markdown(`🔍 Comparing **${reviewComments.length}** AI suggestions against **${existingComments.length}** existing PR comments...\n\n`);
        }

        // Another small delay to ensure the header is visible
        await new Promise(resolve => setTimeout(resolve, 50));
        
        // Check for duplicates and mark them
        let duplicateCount = 0;
        let newCommentCount = 0;
        
        stream.progress('Analyzing comments for duplicates...');
        
        for (const comment of reviewComments) {
            const duplicateCheck = this.checkForDuplicateComment(comment, existingComments);
            if (duplicateCheck.isDuplicate) {
                comment.isDuplicate = true;
                comment.existingAuthor = duplicateCheck.author;
                duplicateCount++;
            } else {
                newCommentCount++;
            }
        }
        
        lastReviewData.comments = reviewComments;
        
        // Show completion status
        stream.progress('Preparing results...');
        await new Promise(resolve => setTimeout(resolve, 50));
        
        // Show duplicate summary
        stream.markdown(`### 📊 Duplicate Detection Results\n\n`);
        stream.markdown(`| Status | Count |\n`);
        stream.markdown(`|--------|-------|\n`);
        stream.markdown(`| ✅ New unique suggestions | **${newCommentCount}** |\n`);
        stream.markdown(`| 🔄 Already commented by others | **${duplicateCount}** |\n`);
        stream.markdown(`| 📝 Total suggestions | **${reviewComments.length}** |\n\n`);
        
        // List the duplicate comments if any
        if (duplicateCount > 0) {
            stream.markdown(`<details>\n<summary>🔍 View duplicates (${duplicateCount} items)</summary>\n\n`);
            stream.markdown(`| File | Line | Already Commented By |\n`);
            stream.markdown(`|------|------|---------------------|\n`);
            const duplicates = reviewComments.filter(c => c.isDuplicate);
            for (const dup of duplicates) {
                stream.markdown(`| \`${dup.filePath.split('/').pop()}\` | ${dup.line} | **${dup.existingAuthor}** |\n`);
            }
            stream.markdown(`\n</details>\n\n`);
        }

        stream.markdown('\n---\n');
        stream.markdown('✅ **Review Complete**\n\n');

        // Show option to post comments if any non-duplicate were found
        const newComments = lastReviewData.comments.filter(c => !c.isDuplicate);
        if (newComments.length > 0) {
            stream.markdown(`📝 **${newComments.length} new review comments** ready to post to PR.\n\n`);
            
            // Create a button to post comments
            stream.button({
                command: 'micy.postReviewComments',
                title: `📤 Post ${newComments.length} New Comments to PR`
            });
            
            stream.markdown('\n\n*Click the button above to add these comments directly to the PR in Azure DevOps.*\n');
        } else if (lastReviewData.comments.length > 0) {
            stream.markdown(`ℹ️ All ${lastReviewData.comments.length} suggestions have already been made by other reviewers.\n\n`);
        }

        // Show option to view PR in diff view
        if (lastReviewData.files && lastReviewData.files.length > 0) {
            stream.markdown('\n\n');
            stream.button({
                command: 'micy.openPRReviewView',
                title: '📄 View PR Changes (Diff View)'
            });
            stream.markdown('\n*Open an ADO-style diff view with inline review comments.*\n');
        }

        return {
            metadata: {
                command: 'review',
                prUrl: prUrl,
                status: 'success',
                commentsCount: lastReviewData.comments.length
            }
        };
    }

    private async postReviewComments(): Promise<void> {
        if (!lastReviewData || lastReviewData.comments.length === 0) {
            vscode.window.showWarningMessage('No review comments to post. Run a review first.');
            return;
        }

        const config = SetupWizard.getConfig();
        const { prId, repoId, comments } = lastReviewData;

        // Filter out duplicate comments (already made by other reviewers)
        const newComments = comments.filter(c => !c.isDuplicate);
        
        if (newComments.length === 0) {
            vscode.window.showInformationMessage('All suggestions have already been made by other reviewers. No new comments to post.');
            return;
        }

        // Ask user to confirm
        const duplicateNote = comments.length !== newComments.length 
            ? ` (${comments.length - newComments.length} duplicates excluded)` 
            : '';
        const confirm = await vscode.window.showInformationMessage(
            `Post ${newComments.length} new review comments to PR #${prId}?${duplicateNote}`,
            { modal: false },
            'Post All New Comments',
            'Select Comments',
            'Cancel'
        );

        if (confirm === 'Cancel' || !confirm) {
            return;
        }

        let commentsToPost = newComments;

        if (confirm === 'Select Comments') {
            // Let user pick which comments to post
            const items = newComments.map((c, i) => ({
                label: `${c.severity === 'critical' ? '🔴' : c.severity === 'warning' ? '🟡' : '🔵'} ${c.filePath}:${c.line}`,
                description: c.comment.substring(0, 80) + (c.comment.length > 80 ? '...' : ''),
                picked: true,
                index: i
            }));

            const selected = await vscode.window.showQuickPick(items, {
                canPickMany: true,
                title: 'Select comments to post',
                placeHolder: 'Choose which comments to add to the PR'
            });

            if (!selected || selected.length === 0) {
                return;
            }

            commentsToPost = selected.map(s => newComments[s.index]);
        }

        // Post comments to ADO
        await vscode.window.withProgress({
            location: vscode.ProgressLocation.Notification,
            title: 'Posting review comments to PR...',
            cancellable: false
        }, async (progress) => {
            const authString = `:${config.pat}`;
            const encoded = Buffer.from(authString).toString('base64');
            const headers = {
                'Authorization': `Basic ${encoded}`,
                'Content-Type': 'application/json'
            };

            let successCount = 0;
            let failCount = 0;

            for (let i = 0; i < commentsToPost.length; i++) {
                const comment = commentsToPost[i];
                progress.report({ 
                    message: `Posting comment ${i + 1}/${commentsToPost.length}...`,
                    increment: (100 / commentsToPost.length)
                });

                try {
                    // Create a thread with the comment
                    const threadBody = {
                        comments: [{
                            parentCommentId: 0,
                            content: this.formatCommentForADO(comment),
                            commentType: 1  // Text comment
                        }],
                        status: comment.severity === 'critical' ? 1 : 0,  // 1 = Active, 0 = Unknown
                        threadContext: {
                            filePath: comment.filePath,
                            rightFileStart: { line: comment.line, offset: 1 },
                            rightFileEnd: { line: comment.line, offset: 1 }
                        }
                    };

                    const response = await fetch(
                        `${config.organization}/${config.project}/_apis/git/repositories/${repoId}/pullRequests/${prId}/threads?api-version=7.0`,
                        {
                            method: 'POST',
                            headers,
                            body: JSON.stringify(threadBody)
                        }
                    );

                    if (response.ok) {
                        successCount++;
                    } else {
                        failCount++;
                        console.error(`Failed to post comment: ${response.status} ${response.statusText}`);
                    }
                } catch (error) {
                    failCount++;
                    console.error('Error posting comment:', error);
                }
            }

            if (failCount === 0) {
                vscode.window.showInformationMessage(
                    `✅ Successfully posted ${successCount} comments to PR #${prId}`
                );
            } else {
                vscode.window.showWarningMessage(
                    `Posted ${successCount} comments, ${failCount} failed. Check the PR for details.`
                );
            }
        });
    }

    private formatCommentForADO(comment: ReviewComment): string {
        const severityIcon = comment.severity === 'critical' ? '🔴 **Critical**' 
            : comment.severity === 'warning' ? '🟡 **Warning**' 
            : '🔵 **Suggestion**';
        
        let content = `${severityIcon} - *Micy AI Review*\n\n${comment.comment}`;
        
        if (comment.suggestedCode) {
            content += `\n\n**Suggested Fix:**\n\`\`\`\n${comment.suggestedCode}\n\`\`\``;
        }
        
        return content;
    }

    private async generatePRScoreCard(
        request: vscode.ChatRequest,
        stream: vscode.ChatResponseStream,
        token: vscode.CancellationToken,
        prData: {
            prId?: string;
            title?: string;
            description?: string;
            files?: Array<{ path: string; changeType: string; content?: string }>;
        }
    ): Promise<void> {
        // Build context for the AI
        const filesWithContent = (prData.files || []).filter(f => f.content && f.content.length > 0);
        
        let filesContext = '';
        for (const file of filesWithContent.slice(0, 15)) {
            if (file.content) {
                const truncatedContent = file.content.split('\n').slice(0, 150).join('\n');
                filesContext += `\n### File: ${file.path} (${file.changeType})\n\`\`\`\n${truncatedContent}\n\`\`\`\n`;
            }
        }

        const scorePrompt = `You are an expert code quality analyst. Analyze this Pull Request and provide quality scores.

## Pull Request Information
- **Title**: ${prData.title || 'Unknown'}
- **Description**: ${prData.description || 'No description provided'}

## Files Changed
${filesContext || 'No file contents available'}

## Your Task
Analyze the code and provide scores for each category. Each score MUST be from 1 to 5 where:
- 5 = Excellent (no issues found)
- 4 = Good (minor issues)
- 3 = Acceptable (some issues that should be addressed)
- 2 = Needs Improvement (significant issues)
- 1 = Poor (critical issues that must be fixed)

Provide your response in EXACTLY this format (replace X with actual scores 1-5):

SCORES_START
UNIT_TEST_COVERAGE: X
SECURITY_ISSUES: X
PERFORMANCE_ISSUES: X
ERROR_HANDLING: X
CODE_DUPLICACY: X
LOGICAL_ERRORS: X
CODE_MODULARITY: X
OVERALL_SCORE: X
SCORES_END

BRIEF_ANALYSIS_START
[2-3 sentences summarizing the main quality observations]
BRIEF_ANALYSIS_END

Scoring Guidelines:
1. **Unit Test Coverage**: Are there tests? Do they cover edge cases? (5=comprehensive tests, 1=no tests)
2. **Security Issues**: Any vulnerabilities, exposed secrets, injection risks? (5=no issues, 1=critical vulnerabilities)
3. **Performance Issues**: Any N+1 queries, memory leaks, inefficient algorithms? (5=optimized, 1=severe performance problems)
4. **Error Handling**: Proper try-catch, null checks, error propagation? (5=robust handling, 1=no error handling)
5. **Code Duplicacy**: DRY principle followed? (5=no duplication, 1=significant copy-paste)
6. **Logical/Syntax Errors**: Any bugs, incorrect logic, typos? (5=no errors, 1=critical bugs)
7. **Code Modularity**: Well-structured, single responsibility, reusable? (5=highly modular, 1=monolithic/tangled)
8. **Overall Score**: Weighted average considering all factors

Be strict but fair in your scoring.`;

        const messages = [
            vscode.LanguageModelChatMessage.User(scorePrompt)
        ];

        try {
            const chatResponse = await request.model.sendRequest(messages, {}, token);
            
            let fullResponse = '';
            for await (const fragment of chatResponse.text) {
                fullResponse += fragment;
            }

            // Parse scores from response
            const scoresMatch = fullResponse.match(/SCORES_START\s*([\s\S]*?)\s*SCORES_END/);
            const analysisMatch = fullResponse.match(/BRIEF_ANALYSIS_START\s*([\s\S]*?)\s*BRIEF_ANALYSIS_END/);

            if (scoresMatch) {
                const scoresText = scoresMatch[1];
                
                const getScore = (key: string): number => {
                    const match = scoresText.match(new RegExp(`${key}:\\s*(\\d)`));
                    return match ? parseInt(match[1], 10) : 0;
                };

                const scores = {
                    unitTest: getScore('UNIT_TEST_COVERAGE'),
                    security: getScore('SECURITY_ISSUES'),
                    performance: getScore('PERFORMANCE_ISSUES'),
                    errorHandling: getScore('ERROR_HANDLING'),
                    duplicacy: getScore('CODE_DUPLICACY'),
                    logical: getScore('LOGICAL_ERRORS'),
                    modularity: getScore('CODE_MODULARITY'),
                    overall: getScore('OVERALL_SCORE')
                };

                // Helper function to render score bar
                const renderScore = (score: number): string => {
                    const filled = '█'.repeat(score);
                    const empty = '░'.repeat(5 - score);
                    const emoji = score >= 4 ? '✅' : score >= 3 ? '⚠️' : '❌';
                    return `${emoji} ${filled}${empty} **${score}/5**`;
                };

                // Helper function to get score color indicator
                const getScoreLabel = (score: number): string => {
                    if (score >= 4) return '(Good)';
                    if (score >= 3) return '(Acceptable)';
                    if (score >= 2) return '(Needs Work)';
                    return '(Critical)';
                };

                // Render the score card
                stream.markdown('## 📊 PR Quality Score Card\n\n');
                
                // Overall score with large display
                const overallEmoji = scores.overall >= 4 ? '🟢' : scores.overall >= 3 ? '🟡' : '🔴';
                stream.markdown(`### Overall Score: ${overallEmoji} **${scores.overall}/5** ${getScoreLabel(scores.overall)}\n\n`);
                
                stream.markdown('| Category | Score | Rating |\n');
                stream.markdown('|----------|-------|--------|\n');
                stream.markdown(`| 🧪 Unit Test Coverage | ${renderScore(scores.unitTest)} | ${getScoreLabel(scores.unitTest)} |\n`);
                stream.markdown(`| 🔒 Security Issues | ${renderScore(scores.security)} | ${getScoreLabel(scores.security)} |\n`);
                stream.markdown(`| ⚡ Performance Issues | ${renderScore(scores.performance)} | ${getScoreLabel(scores.performance)} |\n`);
                stream.markdown(`| 🛡️ Error Handling | ${renderScore(scores.errorHandling)} | ${getScoreLabel(scores.errorHandling)} |\n`);
                stream.markdown(`| 🔄 Code Duplicacy | ${renderScore(scores.duplicacy)} | ${getScoreLabel(scores.duplicacy)} |\n`);
                stream.markdown(`| 🐛 Logical/Syntax Errors | ${renderScore(scores.logical)} | ${getScoreLabel(scores.logical)} |\n`);
                stream.markdown(`| 📦 Code Modularity | ${renderScore(scores.modularity)} | ${getScoreLabel(scores.modularity)} |\n`);

                // Brief analysis
                if (analysisMatch && analysisMatch[1]) {
                    stream.markdown(`\n**Quick Summary:** ${analysisMatch[1].trim()}\n`);
                }

                stream.markdown('\n---\n\n');
            } else {
                stream.markdown('*Could not generate score card. Continuing with detailed review...*\n\n');
            }
        } catch (error) {
            console.error('Error generating PR score card:', error);
            stream.markdown('*Could not generate score card. Continuing with detailed review...*\n\n');
        }
    }

    private async generatePRSummary(
        request: vscode.ChatRequest,
        stream: vscode.ChatResponseStream,
        token: vscode.CancellationToken,
        prData: {
            prId?: string;
            title?: string;
            description?: string;
            files?: Array<{ path: string; changeType: string; content?: string }>;
        }
    ): Promise<void> {
        // Build context for the AI
        const filesWithContent = (prData.files || []).filter(f => f.content && f.content.length > 0);
        
        let filesContext = '';
        for (const file of filesWithContent.slice(0, 10)) { // Limit to first 10 files for summary
            if (file.content) {
                // Only include first 100 lines of each file for summary
                const truncatedContent = file.content.split('\n').slice(0, 100).join('\n');
                filesContext += `\n### File: ${file.path} (${file.changeType})\n\`\`\`\n${truncatedContent}\n\`\`\`\n`;
            }
        }

        const summaryPrompt = `You are an expert code reviewer. Analyze this Pull Request and provide a clear, concise summary of what it's trying to achieve.

## Pull Request Information
- **Title**: ${prData.title || 'Unknown'}
- **Description**: ${prData.description || 'No description provided'}

## Files Changed
${filesContext || 'No file contents available'}

## Your Task
Provide a comprehensive summary of this PR in the following format:

### 🎯 Purpose
[One or two sentences explaining the main goal/objective of this PR]

### 📝 What This PR Does
[Bullet points describing the key changes and functionality being added/modified/removed]

### 🔧 Technical Approach
[Brief explanation of the technical implementation approach]

### 📦 Components Affected
[List the main components, modules, or areas of the codebase affected]

### ⚠️ Potential Impact
[Any potential risks, breaking changes, or areas that might need extra attention]

### 🔗 Dependencies
[Any new dependencies added or changes to existing dependencies, if applicable]

Be concise but thorough. Focus on helping a reviewer quickly understand what this PR is about and what to look for during review.`;

        const messages = [
            vscode.LanguageModelChatMessage.User(summaryPrompt)
        ];

        try {
            stream.markdown('## 📋 PR Summary\n\n');
            
            const chatResponse = await request.model.sendRequest(messages, {}, token);
            
            for await (const fragment of chatResponse.text) {
                stream.markdown(fragment);
            }
            
            stream.markdown('\n\n---\n\n');
        } catch (error) {
            console.error('Error generating PR summary:', error);
            stream.markdown('*Could not generate PR summary. Continuing with review...*\n\n---\n\n');
        }
    }

    private async generateCallFlowDiagram(
        request: vscode.ChatRequest,
        stream: vscode.ChatResponseStream,
        token: vscode.CancellationToken,
        prData: {
            prId?: string;
            title?: string;
            description?: string;
            files?: Array<{ path: string; changeType: string; content?: string }>;
        }
    ): Promise<void> {
        // Only generate if we have multiple files with content
        const filesWithContent = (prData.files || []).filter(f => f.content && f.content.length > 0);
        
        if (filesWithContent.length < 2) {
            // Not enough files to show meaningful interactions
            return;
        }

        // Build context for the AI with change type information
        let filesContext = '';
        const fileChangeTypes: { [key: string]: string } = {};
        
        for (const file of filesWithContent) {
            const changeLabel = file.changeType === 'add' ? '🆕 ADDED' 
                : file.changeType === 'edit' ? '✏️ MODIFIED' 
                : file.changeType === 'delete' ? '🗑️ DELETED'
                : '📄 CHANGED';
            fileChangeTypes[file.path] = file.changeType;
            filesContext += `\n### File: ${file.path} [${changeLabel}]\n\`\`\`\n${file.content}\n\`\`\`\n`;
        }

        // Create a list of files by change type for the prompt
        const addedFiles = filesWithContent.filter(f => f.changeType === 'add').map(f => f.path);
        const modifiedFiles = filesWithContent.filter(f => f.changeType === 'edit').map(f => f.path);

        const flowPrompt = `You are analyzing code files from a Pull Request to create BOTH an ASCII diagram AND a Mermaid diagram.

## Files in this PR:
${filesContext}

## Change Summary:
- **🆕 NEW FILES (Added in this PR)**: ${addedFiles.length > 0 ? addedFiles.join(', ') : 'None'}
- **✏️ MODIFIED FILES**: ${modifiedFiles.length > 0 ? modifiedFiles.join(', ') : 'None'}

## Your Task:
Analyze how these files interact with each other. Look for:
- Function/method calls between files
- Class inheritance and implementations  
- Import/export relationships
- API endpoint calls
- Event handlers and callbacks
- Data flow between components

**CRITICAL: You MUST visually highlight/distinguish files that are NEW or MODIFIED in this PR!**

If there are NO meaningful interactions between files (e.g., all independent utility files), respond with exactly: NO_FLOW_DIAGRAM

Otherwise, provide BOTH diagrams in the following format:

### ASCII DIAGRAM:
\`\`\`ascii
[Your ASCII art diagram with highlighted PR changes]
\`\`\`

ASCII diagram requirements:
- Use box-drawing characters: ┌ ┐ └ ┘ │ ─ ├ ┤ ┬ ┴ ┼
- Use arrows: ──▶ ◀── │ ▼ ▲
- Label connections with what's being called/passed
- Maximum width of 80 characters
- **HIGHLIGHT NEW/MODIFIED FILES** using these patterns:
  - NEW files: Use ╔ ╗ ╚ ╝ ║ ═ (double lines) OR add [NEW] label OR use ★ marker
  - MODIFIED files: Use asterisks ** around the name OR add [MOD] label
  - Existing/unchanged files: Use regular ┌ ┐ └ ┘ │ ─

Example ASCII with highlights:
\`\`\`
┌─────────────────┐
│   existing.ts   │  (unchanged)
└────────┬────────┘
         │
         ▼
╔═══════════════════╗
║ ★ newFile.ts [NEW]║  ◄── NEW FILE
╚════════╤══════════╝
         │
         ▼
┌─────────────────────┐
│ **modified.ts** [MOD]│  ◄── MODIFIED
└─────────────────────┘
\`\`\`

### MERMAID DIAGRAM:
\`\`\`mermaid
[Your Mermaid flowchart with styled PR changes]
\`\`\`

Mermaid diagram requirements:
- Use flowchart TD (top-down) or LR (left-right)
- Use descriptive node IDs
- Label edges with method/function names
- Use subgraphs for logical groupings
- **MUST USE STYLES TO HIGHLIGHT PR CHANGES:**
  - NEW files: Use green fill - style nodeId fill:#2ecc71,stroke:#27ae60,stroke-width:3px
  - MODIFIED files: Use yellow/orange fill - style nodeId fill:#f39c12,stroke:#e67e22,stroke-width:3px
  - Existing files: Default style (no special styling)
- Add a legend subgraph explaining the colors

Example Mermaid with highlighting:
\`\`\`mermaid
flowchart TD
    subgraph Legend
        L1[🆕 New File]
        L2[✏️ Modified]
        L3[📄 Existing]
    end
    
    subgraph App["Application"]
        A[existing.ts]
        B[newFile.ts]
        C[modified.ts]
    end
    
    A -->|calls| B
    B -->|uses| C
    
    style B fill:#2ecc71,stroke:#27ae60,stroke-width:3px
    style C fill:#f39c12,stroke:#e67e22,stroke-width:3px
    style L1 fill:#2ecc71,stroke:#27ae60,stroke-width:2px
    style L2 fill:#f39c12,stroke:#e67e22,stroke-width:2px
\`\`\`

Now analyze the PR files and generate both diagrams with proper highlighting of changes:`;

        const messages = [
            vscode.LanguageModelChatMessage.User(flowPrompt)
        ];

        try {
            const chatResponse = await request.model.sendRequest(messages, {}, token);
            
            let fullResponse = '';
            for await (const fragment of chatResponse.text) {
                fullResponse += fragment;
            }

            // Check if AI determined there's no meaningful flow
            if (fullResponse.includes('NO_FLOW_DIAGRAM')) {
                return;
            }

            // Extract ASCII diagram
            const asciiMatch = fullResponse.match(/```ascii\s*\n([\s\S]*?)```/i) ||
                              fullResponse.match(/### ASCII DIAGRAM:[\s\S]*?```\s*\n([\s\S]*?)```/i);
            
            // Extract Mermaid diagram
            const mermaidMatch = fullResponse.match(/```mermaid\s*\n([\s\S]*?)```/i);

            // Fallback: try to find any ASCII-looking content
            let asciiDiagram = asciiMatch ? asciiMatch[1].trim() : null;
            if (!asciiDiagram) {
                const genericMatch = fullResponse.match(/```(?:\w*\n)?([\s\S]*?)```/);
                if (genericMatch && (genericMatch[1].includes('┌') || genericMatch[1].includes('│'))) {
                    asciiDiagram = genericMatch[1].trim();
                }
            }

            // Store Mermaid diagram for the webview
            if (mermaidMatch && mermaidMatch[1]) {
                lastMermaidDiagram = mermaidMatch[1].trim();
            }

            // Display ASCII diagram in chat
            if (asciiDiagram && asciiDiagram.length > 20) {
                stream.markdown('## 📊 Call Flow Diagram\n\n');
                stream.markdown('*This diagram shows how files in this PR interact with each other.*\n\n');
                
                // Add legend for ASCII diagram
                stream.markdown('**Legend:**\n');
                stream.markdown('- `╔══╗` Double lines + ★ = 🆕 **NEW FILE** (added in this PR)\n');
                stream.markdown('- `┌──┐` with `**name**` or `[MOD]` = ✏️ **MODIFIED FILE**\n');
                stream.markdown('- `┌──┐` Regular box = 📄 Existing file (unchanged)\n\n');
                
                stream.markdown('```\n' + asciiDiagram + '\n```\n\n');
                
                // Show button to open interactive Mermaid diagram
                if (lastMermaidDiagram) {
                    stream.markdown('💡 *For a color-coded version, click below:*\n\n');
                    stream.button({
                        command: 'micy.openFlowDiagram',
                        title: '🔍 Open Interactive Diagram (with colors)'
                    });
                }
                
                stream.markdown('\n---\n\n');
            } else if (lastMermaidDiagram) {
                // If we only got Mermaid, show a button to view it
                stream.markdown('## 📊 Call Flow Diagram\n\n');
                stream.markdown('*An interactive diagram was generated for this PR:*\n\n');
                stream.button({
                    command: 'micy.openFlowDiagram',
                    title: '🔍 Open Interactive Diagram'
                });
                stream.markdown('\n---\n\n');
            }
        } catch (error) {
            console.error('Error generating call flow diagram:', error);
            // Silently skip if we can't generate the diagram
        }
    }

    private async performAIReviewWithComments(
        request: vscode.ChatRequest,
        stream: vscode.ChatResponseStream,
        token: vscode.CancellationToken,
        prData: {
            prId?: string;
            title?: string;
            description?: string;
            files?: Array<{ path: string; changeType: string; content?: string }>;
        },
        existingComments: ExistingPRComment[] = []
    ): Promise<ReviewComment[]> {
        // Build context of existing comments to avoid duplicates
        let existingCommentsContext = '';
        if (existingComments.length > 0) {
            existingCommentsContext = `\n## ⚠️ EXISTING REVIEW COMMENTS (Already made by other reviewers - DO NOT REPEAT)\n`;
            existingCommentsContext += `The following comments have already been made on this PR. Acknowledge them but DO NOT include duplicate suggestions:\n\n`;
            
            for (const comment of existingComments) {
                existingCommentsContext += `- **${comment.author}**`;
                if (comment.filePath) {
                    existingCommentsContext += ` on \`${comment.filePath}\``;
                }
                if (comment.line) {
                    existingCommentsContext += ` (line ${comment.line})`;
                }
                existingCommentsContext += `: "${comment.content.substring(0, 200)}${comment.content.length > 200 ? '...' : ''}"\n`;
            }
            existingCommentsContext += `\n`;
        }

        // Build the review prompt with file contents
        let filesContext = '';
        for (const file of prData.files || []) {
            if (file.content) {
                // Add line numbers to content
                const numberedContent = file.content.split('\n')
                    .map((line, i) => `${i + 1}: ${line}`)
                    .join('\n');
                filesContext += `\n### File: ${file.path} (${file.changeType})\n\`\`\`\n${numberedContent}\n\`\`\`\n`;
            } else {
                filesContext += `\n### File: ${file.path} (${file.changeType}) - Content not available\n`;
            }
        }

        const reviewPrompt = `You are an experienced senior full-stack engineer conducting a thorough code review.

## Pull Request Information
- **Title**: ${prData.title || 'Unknown'}
- **Description**: ${prData.description || 'No description provided'}
${existingCommentsContext}
## Files Changed (with line numbers)
${filesContext || 'No file contents available'}

## Your Task
Provide a comprehensive code review. Present your findings in a readable format with:

1. **Brief Summary** - Overall assessment of the PR
2. **Detailed Findings** - For EACH issue, provide:
   - The file and line number
   - Severity (🔴 Critical, 🟡 Warning, or 🔵 Suggestion)
   - Clear explanation of the issue
   - **Suggested code fix** when applicable

3. **🧪 Unit Tests Section** - IMPORTANT: For any functions/methods that lack tests or have insufficient test coverage:
   - Identify the function/method that needs testing
   - Write COMPLETE, RUNNABLE unit test code (not just suggestions)
   - Use the appropriate testing framework based on the language:
     - TypeScript/JavaScript: Jest or Mocha
     - Python: pytest or unittest
     - C#: xUnit or NUnit
     - Java: JUnit
   - Include multiple test cases covering:
     - Happy path scenarios
     - Edge cases (null, empty, boundary values)
     - Error scenarios
   - Provide the full test file content that can be directly used

4. **🔄 Duplicate Code Detection** - IMPORTANT: Analyze the code for duplications:
   - **Within File Duplicates**: Look for repeated code blocks, similar functions, or copy-pasted logic within the same file
   - **Cross-File Duplicates**: Identify similar code patterns across different files in the PR
   - **Near Duplicates**: Find code that is almost identical with minor variations (different variable names, slight logic changes)
   
   For each duplicate found:
   - Identify ALL locations where the duplicate exists (file paths and line numbers)
   - Calculate approximate duplication (e.g., "~15 lines duplicated")
   - Provide a REFACTORED solution that eliminates the duplication:
     - Extract to a shared utility function/method
     - Create a base class or mixin
     - Use a helper module
     - Apply DRY (Don't Repeat Yourself) principle
   - Show the complete refactored code that can replace the duplicates

After your readable review, include a STRUCTURED DATA section at the end using this EXACT format for EACH issue (this allows posting comments to the PR):

<!-- REVIEW_DATA
[ISSUE]
FILE: <exact file path>
LINE: <line number>
SEVERITY: <critical|warning|suggestion>
SFI_PILLAR: <SFI pillar if security-related, or NONE>
SFI_PRINCIPLE: <SFI principle if security-related, or NONE>
COMMENT: <your detailed comment>
SUGGESTED_CODE: <corrected code snippet, or NONE if no code change needed>
[/ISSUE]
REVIEW_DATA -->

**Microsoft Secure Future Initiative (SFI) Mapping:**
For security-related issues, include the relevant SFI pillar and principle:

SFI Pillars:
- **Protect Identities and Secrets**: Hardcoded credentials, weak auth, token exposure, secret management
- **Protect Tenants and Isolate Production Systems**: Tenant isolation, prod/dev separation, access controls
- **Protect Networks**: Network security, firewall rules, TLS/SSL, exposed endpoints
- **Protect Engineering Systems**: Supply chain, dependencies, build pipeline security
- **Monitor and Detect Threats**: Logging, monitoring, audit trails, threat detection
- **Accelerate Response and Remediation**: Incident response, vulnerability patching

SFI Engineering Principles:
- **Secure by Default**: Default configurations should be secure (e.g., HTTPS by default)
- **Secure by Design**: Architecture decisions that prevent vulnerabilities (e.g., parameterized queries)
- **Secure Operations**: Runtime security practices (e.g., least privilege, monitoring)

For unit test comments, use this format:
<!-- REVIEW_DATA
[ISSUE]
FILE: <path to the file that needs tests>
LINE: 1
SEVERITY: suggestion
COMMENT: Missing unit tests for this file. Here are comprehensive tests that should be added.
SUGGESTED_CODE:
// Test file: <suggested test file name>
<complete runnable test code>
[/ISSUE]
REVIEW_DATA -->

For duplicate code comments, use this format:
<!-- REVIEW_DATA
[ISSUE]
FILE: <path to first file with duplicate>
LINE: <starting line of duplicate>
SEVERITY: warning
COMMENT: 🔄 DUPLICATE CODE DETECTED: This code block (~X lines) is duplicated in [list other locations]. This violates the DRY principle and increases maintenance burden. Here's a refactored solution to eliminate the duplication.
SUGGESTED_CODE:
// Shared utility: <suggested utility file name>
<complete refactored code that eliminates duplication>

// Usage in <file1>:
<how to use the shared code>

// Usage in <file2>:
<how to use the shared code>
[/ISSUE]
REVIEW_DATA -->

Categories to review:
1. **🐛 Bugs & Issues**: Logic errors, potential runtime issues, null/undefined handling
2. **🔒 Security + SFI**: SQL injection, XSS, exposed secrets, authentication issues - MUST include SFI pillar and principle mapping
3. **⚡ Performance**: N+1 queries, unnecessary loops, memory leaks
4. **📝 Code Quality**: Naming, readability, code duplication
5. **🏗️ Architecture**: Design patterns, SOLID principles
6. **✅ Best Practices**: Error handling, logging, type safety
7. **🧪 Testing**: Missing tests - MUST provide actual test code, not just "add tests"
8. **🔄 Duplicates**: Code duplication within or across files - MUST provide refactored solution

CRITICAL INSTRUCTIONS:
- Include the exact file path from the files listed above
- Use actual line numbers shown in the code (the numbers before the colons)
- Be specific and actionable in your comments
- For testing suggestions, ALWAYS provide complete, runnable test code
- For duplicate code, ALWAYS provide the refactored solution with shared utility
- Never just say "add unit tests" or "remove duplicates" - write the actual code
- The REVIEW_DATA section at the end is REQUIRED for each issue

Start with your readable review, then end with the REVIEW_DATA section:`;

        const messages = [
            vscode.LanguageModelChatMessage.User(reviewPrompt)
        ];

        const comments: ReviewComment[] = [];
        let fullResponse = '';

        try {
            const chatResponse = await request.model.sendRequest(messages, {}, token);
            
            for await (const fragment of chatResponse.text) {
                stream.markdown(fragment);
                fullResponse += fragment;
            }

            // Parse the response for review comments from the REVIEW_DATA section
            const issueRegex = /\[ISSUE\]\s*\n?FILE:\s*(.+?)\s*\n?LINE:\s*(\d+)\s*\n?SEVERITY:\s*(critical|warning|suggestion)\s*\n?SFI_PILLAR:\s*(.+?)\s*\n?SFI_PRINCIPLE:\s*(.+?)\s*\n?COMMENT:\s*([\s\S]*?)\n?SUGGESTED_CODE:\s*([\s\S]*?)\[\/ISSUE\]/gi;
            
            let match;
            while ((match = issueRegex.exec(fullResponse)) !== null) {
                const sfiPillar = match[4].trim();
                const sfiPrinciple = match[5].trim();
                const suggestedCode = match[7].trim();
                comments.push({
                    filePath: match[1].trim(),
                    line: parseInt(match[2], 10),
                    severity: match[3].toLowerCase() as 'critical' | 'warning' | 'suggestion',
                    comment: match[6].trim(),
                    suggestedCode: suggestedCode.toLowerCase() === 'none' ? undefined : suggestedCode,
                    sfiPillar: sfiPillar.toLowerCase() === 'none' ? undefined : sfiPillar,
                    sfiPrinciple: sfiPrinciple.toLowerCase() === 'none' ? undefined : sfiPrinciple
                });
            }

        } catch (error) {
            stream.markdown('⚠️ Could not connect to AI model. Unable to generate review comments.\n\n');
            stream.markdown('Please check that you have a language model available in VS Code (e.g., GitHub Copilot).\n');
        }

        return comments;
    }

    private async fetchPRData(prUrl: string): Promise<{
        success: boolean;
        error?: string;
        prId?: string;
        repoId?: string;
        title?: string;
        description?: string;
        author?: string;
        sourceBranch?: string;
        targetBranch?: string;
        files?: Array<{ path: string; changeType: string; content?: string }>;
    }> {
        const config = SetupWizard.getConfig();
        
        // Extract PR ID from URL
        let prId = prUrl;
        if (prUrl.includes('/pullrequest/')) {
            const parts = prUrl.split('/pullrequest/');
            prId = parts[1]?.split('/')[0]?.split('?')[0] || prUrl;
        }

        // Extract repository info from URL if available
        let repoName = '';
        if (prUrl.includes('/_git/')) {
            const gitParts = prUrl.split('/_git/');
            if (gitParts[1]) {
                repoName = gitParts[1].split('/')[0];
            }
        }

        try {
            const authString = `:${config.pat}`;
            const encoded = Buffer.from(authString).toString('base64');
            const headers = {
                'Authorization': `Basic ${encoded}`,
                'Content-Type': 'application/json'
            };

            // Fetch PR details
            const prResponse = await fetch(
                `${config.organization}/${config.project}/_apis/git/pullrequests/${prId}?api-version=7.0`,
                { headers }
            );

            if (!prResponse.ok) {
                return { success: false, error: `Failed to fetch PR: ${prResponse.status} ${prResponse.statusText}` };
            }

            const prDetails = await prResponse.json() as {
                pullRequestId: number;
                title: string;
                description: string;
                createdBy: { displayName: string };
                sourceRefName: string;
                targetRefName: string;
                repository: { id: string; name: string };
                lastMergeSourceCommit?: { commitId: string };
                lastMergeTargetCommit?: { commitId: string };
            };

            // Fetch PR iterations to get file changes
            const repoId = prDetails.repository.id;
            const iterationsResponse = await fetch(
                `${config.organization}/${config.project}/_apis/git/repositories/${repoId}/pullrequests/${prId}/iterations?api-version=7.0`,
                { headers }
            );

            const files: Array<{ path: string; changeType: string; content?: string }> = [];

            if (iterationsResponse.ok) {
                const iterations = await iterationsResponse.json() as { value: Array<{ id: number }> };
                if (iterations.value && iterations.value.length > 0) {
                    const latestIteration = iterations.value[iterations.value.length - 1].id;
                    
                    // Get changes from latest iteration
                    const changesResponse = await fetch(
                        `${config.organization}/${config.project}/_apis/git/repositories/${repoId}/pullrequests/${prId}/iterations/${latestIteration}/changes?api-version=7.0`,
                        { headers }
                    );

                    if (changesResponse.ok) {
                        const changes = await changesResponse.json() as { 
                            changeEntries: Array<{ 
                                item: { path: string; objectId?: string }; 
                                changeType: number;
                            }> 
                        };
                        
                        // Fetch content for each changed file (limit to first 5 for performance)
                        const changeTypeMap: Record<number, string> = {
                            1: 'add', 2: 'edit', 4: 'encoding', 8: 'rename',
                            16: 'delete', 32: 'undelete', 64: 'branch', 128: 'merge',
                            256: 'lock', 512: 'rollback', 1024: 'sourceRename', 2048: 'targetRename'
                        };

                        for (const change of changes.changeEntries?.slice(0, 8) || []) {
                            const filePath = change.item?.path || '';
                            const changeType = changeTypeMap[change.changeType] || 'unknown';
                            
                            let content = '';
                            
                            // Fetch file content for non-deleted files
                            if (changeType !== 'delete' && change.item?.objectId) {
                                try {
                                    const contentResponse = await fetch(
                                        `${config.organization}/${config.project}/_apis/git/repositories/${repoId}/blobs/${change.item.objectId}?api-version=7.0&$format=text`,
                                        { headers }
                                    );
                                    if (contentResponse.ok) {
                                        content = await contentResponse.text();
                                        // Limit content size
                                        if (content.length > 5000) {
                                            content = content.substring(0, 5000) + '\n... (truncated)';
                                        }
                                    }
                                } catch {
                                    // Ignore content fetch errors
                                }
                            }

                            files.push({ path: filePath, changeType, content });
                        }
                    }
                }
            }

            return {
                success: true,
                prId: String(prDetails.pullRequestId),
                repoId: prDetails.repository.id,
                title: prDetails.title,
                description: prDetails.description,
                author: prDetails.createdBy?.displayName || 'Unknown',
                sourceBranch: prDetails.sourceRefName?.replace('refs/heads/', '') || '',
                targetBranch: prDetails.targetRefName?.replace('refs/heads/', '') || '',
                files
            };

        } catch (error) {
            return { 
                success: false, 
                error: error instanceof Error ? error.message : 'Failed to fetch PR data' 
            };
        }
    }

    private async fetchExistingPRComments(repoId: string, prId: string): Promise<ExistingPRComment[]> {
        const config = SetupWizard.getConfig();
        const existingComments: ExistingPRComment[] = [];

        try {
            const authString = `:${config.pat}`;
            const encoded = Buffer.from(authString).toString('base64');
            const headers = {
                'Authorization': `Basic ${encoded}`,
                'Content-Type': 'application/json'
            };

            // Fetch all threads (comments) on the PR
            const threadsResponse = await fetch(
                `${config.organization}/${config.project}/_apis/git/repositories/${repoId}/pullrequests/${prId}/threads?api-version=7.0`,
                { headers }
            );

            if (!threadsResponse.ok) {
                console.error('Failed to fetch PR threads:', threadsResponse.status);
                return existingComments;
            }

            const threadsData = await threadsResponse.json() as {
                value: Array<{
                    id: number;
                    status: string;
                    threadContext?: {
                        filePath?: string;
                        rightFileStart?: { line: number };
                    };
                    comments: Array<{
                        id: number;
                        content: string;
                        author: { displayName: string };
                        commentType: string;
                    }>;
                }>;
            };

            for (const thread of threadsData.value || []) {
                // Skip system-generated threads
                const firstComment = thread.comments?.[0];
                if (!firstComment || firstComment.commentType === 'system') {
                    continue;
                }

                for (const comment of thread.comments || []) {
                    if (comment.commentType === 'system') {
                        continue;
                    }

                    existingComments.push({
                        id: comment.id,
                        threadId: thread.id,
                        author: comment.author?.displayName || 'Unknown',
                        content: comment.content || '',
                        filePath: thread.threadContext?.filePath,
                        line: thread.threadContext?.rightFileStart?.line,
                        status: thread.status || 'active'
                    });
                }
            }

        } catch (error) {
            console.error('Error fetching existing PR comments:', error);
        }

        return existingComments;
    }

    private checkForDuplicateComment(
        newComment: ReviewComment,
        existingComments: ExistingPRComment[]
    ): { isDuplicate: boolean; author?: string } {
        // Normalize the new comment text for comparison
        const normalizeText = (text: string) => 
            text.toLowerCase()
                .replace(/[^\w\s]/g, ' ')
                .replace(/\s+/g, ' ')
                .trim();

        const newCommentNormalized = normalizeText(newComment.comment);
        const newCommentWords = new Set(newCommentNormalized.split(' ').filter(w => w.length > 3));

        for (const existing of existingComments) {
            // Check if same file and similar line (within 5 lines)
            const sameFile = existing.filePath && 
                existing.filePath.replace(/\\/g, '/').toLowerCase() === 
                newComment.filePath.replace(/\\/g, '/').toLowerCase();
            
            const similarLine = existing.line !== undefined && 
                Math.abs(existing.line - newComment.line) <= 5;

            // Calculate text similarity using word overlap (Jaccard similarity)
            const existingNormalized = normalizeText(existing.content);
            const existingWords = new Set(existingNormalized.split(' ').filter(w => w.length > 3));
            
            const intersection = new Set([...newCommentWords].filter(w => existingWords.has(w)));
            const union = new Set([...newCommentWords, ...existingWords]);
            const similarity = union.size > 0 ? intersection.size / union.size : 0;

            // Consider duplicate if:
            // 1. Same file + similar line + 30%+ text similarity, OR
            // 2. 50%+ text similarity regardless of location
            if ((sameFile && similarLine && similarity > 0.3) || similarity > 0.5) {
                return { isDuplicate: true, author: existing.author };
            }

            // Also check for common code review patterns/keywords
            const codeReviewKeywords = [
                'null check', 'error handling', 'exception', 'validation',
                'security', 'injection', 'hardcoded', 'credential', 'secret',
                'performance', 'memory leak', 'unused', 'dead code',
                'naming', 'refactor', 'duplicate', 'dry principle'
            ];

            for (const keyword of codeReviewKeywords) {
                if (newCommentNormalized.includes(keyword) && 
                    existingNormalized.includes(keyword) &&
                    sameFile && similarLine) {
                    return { isDuplicate: true, author: existing.author };
                }
            }
        }

        return { isDuplicate: false };
    }

    private async handleTaskCommand(
        request: vscode.ChatRequest,
        stream: vscode.ChatResponseStream,
        token: vscode.CancellationToken
    ): Promise<vscode.ChatResult> {
        const taskDescription = request.prompt.trim();
        
        if (!taskDescription) {
            stream.markdown('⚠️ Please provide a task description. Usage: `/task <description>`');
            return {};
        }

        stream.markdown(`📋 **Planning task: ${taskDescription}**\n\n`);
        stream.progress('Analyzing workspace and planning...');

        // Call Python backend for task planning
        const result = await this.pythonBridge.planTask(taskDescription, (update: string) => {
            stream.markdown(update);
        });

        if (result.todoList) {
            this.todoTreeProvider.updateTodos(result.todoList);
        }

        stream.markdown('\n\n---\n');
        stream.markdown('📋 **Task plan created** - Check the Micy panel for detailed steps\n');

        return {
            metadata: {
                command: 'task',
                taskDescription: taskDescription,
                status: result.status
            }
        };
    }

    private async handleGeneralQuery(
        request: vscode.ChatRequest,
        stream: vscode.ChatResponseStream,
        token: vscode.CancellationToken
    ): Promise<vscode.ChatResult> {
        stream.markdown('👋 **Hello! I\'m Micy, your AI Engineering Assistant.**\n\n');
        stream.markdown('I can help you with:\n\n');
        stream.markdown('- **`/setup`** - Configure Azure DevOps connection\n');
        stream.markdown('- **`/bug <ADO-BUG-ID>`** - Fetch bug details, analyze, and prepare a fix\n');
        stream.markdown('- **`/review <ADO-PR-URL>`** - Review code in a Pull Request\n');
        stream.markdown('- **`/task <description>`** - Plan and execute complex tasks\n\n');

        // Show configuration status
        if (!SetupWizard.isConfigured()) {
            stream.markdown('⚠️ **Azure DevOps not configured** - Run `/setup` to get started\n\n');
        } else {
            stream.markdown('✅ **Azure DevOps configured** - Ready to work!\n\n');
        }

        if (request.prompt.trim()) {
            stream.markdown('---\n\n');
            stream.markdown(`You asked: *${request.prompt}*\n\n`);
            
            // Use the language model to respond
            const messages = [
                vscode.LanguageModelChatMessage.User(
                    `You are Micy, an AI engineering assistant. Help the user with their query. 
                    Be concise and helpful. If they need to use specific commands, guide them.
                    
                    User query: ${request.prompt}`
                )
            ];

            try {
                const chatResponse = await request.model.sendRequest(messages, {}, token);
                for await (const fragment of chatResponse.text) {
                    stream.markdown(fragment);
                }
            } catch (error) {
                stream.markdown('I can help you better if you use one of my specific commands listed above.');
            }
        }

        return {};
    }

    private async handleSetupCommand(
        stream: vscode.ChatResponseStream
    ): Promise<vscode.ChatResult> {
        stream.markdown('⚙️ **Azure DevOps Setup**\n\n');
        
        // Check current configuration status
        if (SetupWizard.isConfigured()) {
            const config = SetupWizard.getConfig();
            stream.markdown('✅ **Current Configuration:**\n');
            stream.markdown(`- **Organization**: ${config.organization}\n`);
            stream.markdown(`- **Project**: ${config.project}\n`);
            stream.markdown(`- **PAT**: ${'*'.repeat(20)} (hidden)\n\n`);
            stream.markdown('---\n\n');
            stream.markdown('Would you like to reconfigure? The setup wizard will open shortly...\n');
        } else {
            stream.markdown('No Azure DevOps configuration found.\n\n');
            stream.markdown('The setup wizard will guide you through:\n');
            stream.markdown('1. 🏢 **Organization URL** - Your ADO organization\n');
            stream.markdown('2. 📁 **Project Name** - The project to work with\n');
            stream.markdown('3. 🔑 **Personal Access Token** - For authentication\n\n');
            stream.markdown('---\n\n');
            stream.markdown('Opening setup wizard...\n');
        }

        // Trigger the setup wizard
        setTimeout(() => {
            vscode.commands.executeCommand('micy.setup');
        }, 500);

        return {
            metadata: {
                command: 'setup'
            }
        };
    }

    dispose(): void {
        this.participant.dispose();
    }
}
