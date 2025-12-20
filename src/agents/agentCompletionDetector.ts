/**
 * Agent Completion Detector
 * 
 * Event-driven mechanism to detect when an external agent (like Copilot)
 * has completed its work. This enables true multi-agent coordination where
 * our orchestrator can hand off tasks and regain control when done.
 * 
 * Detection Strategies:
 * 1. Document Change Debounce - No changes for X seconds = done
 * 2. Content Verification - Expected changes are present
 * 3. File Marker Detection - Look for completion markers
 * 4. Timeout Fallback - Maximum wait time
 */

import * as vscode from 'vscode';

/**
 * Options for completion detection
 */
export interface CompletionDetectorOptions {
    /** Files to monitor for changes */
    targetFiles?: string[];
    
    /** Glob patterns to monitor */
    targetPatterns?: string[];
    
    /** Time of no changes before assuming completion (ms) */
    debounceMs?: number;
    
    /** Maximum time to wait for completion (ms) */
    timeoutMs?: number;
    
    /** Content patterns to verify (regex strings) */
    expectedPatterns?: string[];
    
    /** Content that should be removed/changed */
    contentToChange?: string[];
    
    /** Marker text that signals completion */
    completionMarker?: string;
    
    /** Minimum changes required before completion */
    minChangesRequired?: number;
    
    /** Callback for progress updates */
    onProgress?: (message: string) => void;
}

/**
 * Result of completion detection
 */
export interface CompletionResult {
    /** Whether completion was detected */
    completed: boolean;
    
    /** How completion was detected */
    reason: 'debounce' | 'verification' | 'marker' | 'timeout' | 'cancelled' | 'error';
    
    /** Files that were modified */
    modifiedFiles: string[];
    
    /** Number of changes detected */
    changeCount: number;
    
    /** Time taken to complete (ms) */
    duration: number;
    
    /** Error message if failed */
    error?: string;
}

/**
 * Tracks changes to a document
 */
interface ChangeEvent {
    uri: vscode.Uri;
    timestamp: number;
    contentBefore?: string;
}

/**
 * Agent Completion Detector
 * 
 * Monitors for file/document changes and determines when an external
 * agent has completed its work, allowing the orchestrator to resume control.
 */
export class AgentCompletionDetector implements vscode.Disposable {
    private disposables: vscode.Disposable[] = [];
    private changes: ChangeEvent[] = [];
    private modifiedFiles: Set<string> = new Set();
    private isMonitoring = false;
    private startTime = 0;
    
    private debounceTimer: NodeJS.Timeout | null = null;
    private timeoutTimer: NodeJS.Timeout | null = null;
    
    private resolveCompletion?: (result: CompletionResult) => void;
    private rejectCompletion?: (error: Error) => void;
    
    private options: Required<CompletionDetectorOptions>;
    private contentSnapshots: Map<string, string> = new Map();
    
    constructor(options: CompletionDetectorOptions = {}) {
        this.options = {
            targetFiles: options.targetFiles || [],
            targetPatterns: options.targetPatterns || ['**/*.{cs,csproj,props,json,ts,js,py,xml}'],
            debounceMs: options.debounceMs || 3000,
            timeoutMs: options.timeoutMs || 60000,
            expectedPatterns: options.expectedPatterns || [],
            contentToChange: options.contentToChange || [],
            completionMarker: options.completionMarker || '',
            minChangesRequired: options.minChangesRequired || 1,
            onProgress: options.onProgress || (() => {})
        };
    }
    
    /**
     * Start monitoring for changes and wait for completion
     * 
     * @param token Cancellation token
     * @returns Promise that resolves when agent work is complete
     */
    async waitForCompletion(token?: vscode.CancellationToken): Promise<CompletionResult> {
        if (this.isMonitoring) {
            throw new Error('Already monitoring for completion');
        }
        
        this.isMonitoring = true;
        this.startTime = Date.now();
        this.changes = [];
        this.modifiedFiles.clear();
        this.contentSnapshots.clear();
        
        // Take snapshots of target files
        await this.takeContentSnapshots();
        
        return new Promise<CompletionResult>((resolve, reject) => {
            this.resolveCompletion = resolve;
            this.rejectCompletion = reject;
            
            // Set up document change listener
            const docChangeListener = vscode.workspace.onDidChangeTextDocument(e => {
                this.handleDocumentChange(e);
            });
            this.disposables.push(docChangeListener);
            
            // Set up file system watcher for target patterns
            for (const pattern of this.options.targetPatterns) {
                const watcher = vscode.workspace.createFileSystemWatcher(pattern);
                watcher.onDidChange(uri => this.handleFileChange(uri, 'change'));
                watcher.onDidCreate(uri => this.handleFileChange(uri, 'create'));
                this.disposables.push(watcher);
            }
            
            // Set up timeout
            this.timeoutTimer = setTimeout(() => {
                this.complete({
                    completed: this.modifiedFiles.size >= this.options.minChangesRequired,
                    reason: 'timeout',
                    modifiedFiles: Array.from(this.modifiedFiles),
                    changeCount: this.changes.length,
                    duration: Date.now() - this.startTime
                });
            }, this.options.timeoutMs);
            
            // Set up cancellation listener
            if (token) {
                token.onCancellationRequested(() => {
                    this.complete({
                        completed: false,
                        reason: 'cancelled',
                        modifiedFiles: Array.from(this.modifiedFiles),
                        changeCount: this.changes.length,
                        duration: Date.now() - this.startTime
                    });
                });
            }
            
            this.options.onProgress('🔍 Monitoring for agent activity...');
        });
    }
    
    /**
     * Take content snapshots of target files for comparison
     */
    private async takeContentSnapshots(): Promise<void> {
        for (const filePath of this.options.targetFiles) {
            try {
                const uri = vscode.Uri.file(filePath);
                const content = (await vscode.workspace.fs.readFile(uri)).toString();
                this.contentSnapshots.set(filePath, content);
            } catch {
                // File might not exist yet
            }
        }
        
        // Also snapshot currently open documents matching patterns
        for (const doc of vscode.workspace.textDocuments) {
            if (!doc.isUntitled && this.isTargetFile(doc.uri)) {
                this.contentSnapshots.set(doc.uri.fsPath, doc.getText());
            }
        }
    }
    
    /**
     * Check if a file matches our target patterns
     */
    private isTargetFile(uri: vscode.Uri): boolean {
        const fsPath = uri.fsPath;
        
        // Check specific target files
        if (this.options.targetFiles.some(f => 
            fsPath.toLowerCase().includes(f.toLowerCase()))) {
            return true;
        }
        
        // Check against patterns (simple extension check)
        const ext = fsPath.split('.').pop()?.toLowerCase();
        const commonExts = ['cs', 'csproj', 'props', 'json', 'ts', 'js', 'py', 'xml', 'yaml', 'yml'];
        return commonExts.includes(ext || '');
    }
    
    /**
     * Handle a document change event
     */
    private handleDocumentChange(e: vscode.TextDocumentChangeEvent): void {
        if (!this.isMonitoring) return;
        if (e.contentChanges.length === 0) return;
        if (!this.isTargetFile(e.document.uri)) return;
        
        const change: ChangeEvent = {
            uri: e.document.uri,
            timestamp: Date.now()
        };
        
        this.changes.push(change);
        this.modifiedFiles.add(e.document.uri.fsPath);
        
        this.options.onProgress(`📝 Change detected in ${e.document.uri.fsPath.split(/[/\\]/).pop()}`);
        
        // Check for completion marker
        if (this.options.completionMarker) {
            const content = e.document.getText();
            if (content.includes(this.options.completionMarker)) {
                this.options.onProgress('✅ Completion marker detected');
                this.complete({
                    completed: true,
                    reason: 'marker',
                    modifiedFiles: Array.from(this.modifiedFiles),
                    changeCount: this.changes.length,
                    duration: Date.now() - this.startTime
                });
                return;
            }
        }
        
        // Reset debounce timer
        this.resetDebounceTimer();
    }
    
    /**
     * Handle a file system change event
     */
    private handleFileChange(uri: vscode.Uri, type: 'change' | 'create'): void {
        if (!this.isMonitoring) return;
        if (!this.isTargetFile(uri)) return;
        
        const change: ChangeEvent = {
            uri,
            timestamp: Date.now()
        };
        
        this.changes.push(change);
        this.modifiedFiles.add(uri.fsPath);
        
        this.options.onProgress(`📁 File ${type}: ${uri.fsPath.split(/[/\\]/).pop()}`);
        
        // Reset debounce timer
        this.resetDebounceTimer();
    }
    
    /**
     * Reset the debounce timer
     */
    private resetDebounceTimer(): void {
        if (this.debounceTimer) {
            clearTimeout(this.debounceTimer);
        }
        
        this.debounceTimer = setTimeout(async () => {
            // Check if enough changes have been made
            if (this.changes.length < this.options.minChangesRequired) {
                // Not enough changes yet, keep waiting
                return;
            }
            
            // Verify expected patterns if specified
            if (this.options.expectedPatterns.length > 0) {
                const verified = await this.verifyExpectedPatterns();
                if (!verified) {
                    this.options.onProgress('⏳ Waiting for expected changes...');
                    return;
                }
            }
            
            // Verify content actually changed
            if (this.options.contentToChange.length > 0) {
                const contentChanged = await this.verifyContentChanged();
                if (!contentChanged) {
                    this.options.onProgress('⏳ Waiting for content modifications...');
                    return;
                }
            }
            
            this.options.onProgress('✅ Agent activity complete (no changes for ' + 
                (this.options.debounceMs / 1000) + 's)');
            
            this.complete({
                completed: true,
                reason: 'debounce',
                modifiedFiles: Array.from(this.modifiedFiles),
                changeCount: this.changes.length,
                duration: Date.now() - this.startTime
            });
            
        }, this.options.debounceMs);
    }
    
    /**
     * Verify that expected patterns are present in modified files
     */
    private async verifyExpectedPatterns(): Promise<boolean> {
        for (const filePath of this.modifiedFiles) {
            try {
                const uri = vscode.Uri.file(filePath);
                const content = (await vscode.workspace.fs.readFile(uri)).toString();
                
                for (const patternStr of this.options.expectedPatterns) {
                    const pattern = new RegExp(patternStr, 'i');
                    if (pattern.test(content)) {
                        return true;
                    }
                }
            } catch {
                // File read error
            }
        }
        return false;
    }
    
    /**
     * Verify that specified content has actually changed
     */
    private async verifyContentChanged(): Promise<boolean> {
        for (const filePath of this.modifiedFiles) {
            const beforeContent = this.contentSnapshots.get(filePath);
            if (!beforeContent) continue;
            
            try {
                const uri = vscode.Uri.file(filePath);
                const afterContent = (await vscode.workspace.fs.readFile(uri)).toString();
                
                // Check if any of the content to change is now different
                for (const contentToCheck of this.options.contentToChange) {
                    const wasThere = beforeContent.includes(contentToCheck);
                    const stillThere = afterContent.includes(contentToCheck);
                    
                    if (wasThere && !stillThere) {
                        return true; // Content was removed/changed
                    }
                }
                
                // Check if content is different at all
                if (beforeContent !== afterContent) {
                    return true;
                }
            } catch {
                // File read error
            }
        }
        return false;
    }
    
    /**
     * Complete the monitoring and resolve the promise
     */
    private complete(result: CompletionResult): void {
        if (!this.isMonitoring) return;
        
        this.isMonitoring = false;
        
        // Clear timers
        if (this.debounceTimer) {
            clearTimeout(this.debounceTimer);
            this.debounceTimer = null;
        }
        if (this.timeoutTimer) {
            clearTimeout(this.timeoutTimer);
            this.timeoutTimer = null;
        }
        
        // Dispose listeners
        this.dispose();
        
        // Resolve promise
        if (this.resolveCompletion) {
            this.resolveCompletion(result);
        }
    }
    
    /**
     * Force completion with error
     */
    abort(error: string): void {
        this.complete({
            completed: false,
            reason: 'error',
            modifiedFiles: Array.from(this.modifiedFiles),
            changeCount: this.changes.length,
            duration: Date.now() - this.startTime,
            error
        });
    }
    
    /**
     * Get current monitoring status
     */
    getStatus(): { isMonitoring: boolean; changeCount: number; modifiedFiles: string[] } {
        return {
            isMonitoring: this.isMonitoring,
            changeCount: this.changes.length,
            modifiedFiles: Array.from(this.modifiedFiles)
        };
    }
    
    /**
     * Dispose all listeners
     */
    dispose(): void {
        for (const disposable of this.disposables) {
            disposable.dispose();
        }
        this.disposables = [];
    }
}

/**
 * Helper function to create and start completion detection
 */
export async function waitForAgentCompletion(
    options: CompletionDetectorOptions,
    token?: vscode.CancellationToken
): Promise<CompletionResult> {
    const detector = new AgentCompletionDetector(options);
    try {
        return await detector.waitForCompletion(token);
    } finally {
        detector.dispose();
    }
}
