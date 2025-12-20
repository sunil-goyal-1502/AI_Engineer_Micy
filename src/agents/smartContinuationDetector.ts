/**
 * SmartContinuationDetector - Novel Solution for Copilot Handoff Continuation
 * 
 * This implements a multi-signal detection system that infers when GitHub Copilot
 * has finished its work, without requiring any explicit communication from Copilot.
 * 
 * Key Innovation: Instead of waiting for a callback (which doesn't exist), we use
 * passive observation of multiple signals to build a "completion confidence score".
 * When the score exceeds a threshold, we automatically resume orchestration.
 * 
 * Signals monitored:
 * 1. Target file modifications (high weight)
 * 2. Target file saves (high weight)  
 * 3. Diagnostic errors decreasing (medium weight)
 * 4. Git status changes (medium weight)
 * 5. User inactivity after changes (low weight)
 * 6. Terminal activity (build/restore commands) (medium weight)
 * 
 * The system uses a weighted scoring algorithm with decay to determine
 * when it's safe to resume the orchestration workflow.
 */

import * as vscode from 'vscode';

/**
 * Signal types that can indicate Copilot completion
 */
export enum ContinuationSignal {
    FILE_MODIFIED = 'file_modified',
    FILE_SAVED = 'file_saved',
    DIAGNOSTICS_IMPROVED = 'diagnostics_improved',
    GIT_STAGED = 'git_staged',
    TERMINAL_COMMAND = 'terminal_command',
    INACTIVITY = 'inactivity',
    MANUAL_TRIGGER = 'manual_trigger'
}

/**
 * Configuration for the smart continuation detector
 */
export interface SmartContinuationConfig {
    /** Target files to watch for changes */
    targetFiles: string[];
    
    /** Component name being fixed (for diagnostic matching) */
    componentName: string;
    
    /** Maximum time to wait before giving up (ms) */
    maxWaitTime: number;
    
    /** Confidence threshold to trigger continuation (0-100) */
    confidenceThreshold: number;
    
    /** Callback when continuation is triggered */
    onContinuation: (signals: SignalEvent[]) => Promise<void>;
    
    /** Optional: Callback for progress updates */
    onProgress?: (confidence: number, signals: SignalEvent[]) => void;
}

/**
 * A recorded signal event
 */
export interface SignalEvent {
    type: ContinuationSignal;
    timestamp: number;
    weight: number;
    detail: string;
    file?: string;
}

/**
 * Signal weight configuration
 */
const SIGNAL_WEIGHTS: Record<ContinuationSignal, number> = {
    [ContinuationSignal.FILE_MODIFIED]: 25,
    [ContinuationSignal.FILE_SAVED]: 35,
    [ContinuationSignal.DIAGNOSTICS_IMPROVED]: 20,
    [ContinuationSignal.GIT_STAGED]: 15,
    [ContinuationSignal.TERMINAL_COMMAND]: 20,
    [ContinuationSignal.INACTIVITY]: 10,
    [ContinuationSignal.MANUAL_TRIGGER]: 100  // Instant trigger
};

/**
 * Decay factor for signals over time (reduces weight of old signals)
 */
const SIGNAL_DECAY_RATE = 0.95;  // 5% decay per second

/**
 * SmartContinuationDetector - Infers Copilot completion from observable signals
 */
export class SmartContinuationDetector implements vscode.Disposable {
    
    private disposables: vscode.Disposable[] = [];
    private signals: SignalEvent[] = [];
    private isActive: boolean = false;
    private startTime: number = 0;
    private checkInterval: NodeJS.Timeout | null = null;
    private inactivityTimeout: NodeJS.Timeout | null = null;
    private lastActivityTime: number = 0;
    private initialDiagnosticCount: number = 0;
    private config: SmartContinuationConfig;
    private hasTriggered: boolean = false;
    
    // Status bar item to show detection progress
    private statusBarItem: vscode.StatusBarItem;
    
    constructor(config: SmartContinuationConfig) {
        this.config = config;
        
        // Create status bar item
        this.statusBarItem = vscode.window.createStatusBarItem(
            vscode.StatusBarAlignment.Right,
            100
        );
        this.statusBarItem.tooltip = 'Micy: Waiting for Copilot to complete...';
    }
    
    /**
     * Start monitoring for continuation signals
     */
    async start(): Promise<void> {
        if (this.isActive) {
            return;
        }
        
        this.isActive = true;
        this.hasTriggered = false;
        this.startTime = Date.now();
        this.lastActivityTime = Date.now();
        this.signals = [];
        
        // Capture initial diagnostic count for target files
        this.initialDiagnosticCount = this.getDiagnosticCount();
        
        // Set up file watchers
        this.setupFileWatchers();
        
        // Set up diagnostic watcher
        this.setupDiagnosticWatcher();
        
        // Set up document change watcher
        this.setupDocumentWatcher();
        
        // Set up terminal watcher
        this.setupTerminalWatcher();
        
        // Start periodic confidence check
        this.startConfidenceCheck();
        
        // Start inactivity timer
        this.startInactivityTimer();
        
        // Show status bar
        this.updateStatusBar(0);
        this.statusBarItem.show();
        
        console.log(`[SmartContinuationDetector] Started monitoring ${this.config.targetFiles.length} files`);
    }
    
    /**
     * Stop monitoring and clean up
     */
    stop(): void {
        this.isActive = false;
        
        if (this.checkInterval) {
            clearInterval(this.checkInterval);
            this.checkInterval = null;
        }
        
        if (this.inactivityTimeout) {
            clearTimeout(this.inactivityTimeout);
            this.inactivityTimeout = null;
        }
        
        this.disposables.forEach(d => d.dispose());
        this.disposables = [];
        
        this.statusBarItem.hide();
        
        console.log('[SmartContinuationDetector] Stopped monitoring');
    }
    
    /**
     * Manually trigger continuation (e.g., from /verify command)
     */
    manualTrigger(): void {
        this.recordSignal(ContinuationSignal.MANUAL_TRIGGER, 'User triggered continuation');
    }
    
    /**
     * Get current confidence score
     */
    getConfidence(): number {
        return this.calculateConfidence();
    }
    
    /**
     * Get recorded signals
     */
    getSignals(): SignalEvent[] {
        return [...this.signals];
    }
    
    /**
     * Set up file system watchers for target files
     */
    private setupFileWatchers(): void {
        for (const filePath of this.config.targetFiles) {
            // Create a pattern for this specific file
            const relativePath = vscode.workspace.asRelativePath(filePath);
            const pattern = new vscode.RelativePattern(
                vscode.workspace.workspaceFolders![0],
                relativePath
            );
            
            const watcher = vscode.workspace.createFileSystemWatcher(pattern);
            
            watcher.onDidChange(uri => {
                if (this.isActive) {
                    this.recordSignal(
                        ContinuationSignal.FILE_MODIFIED,
                        `File modified: ${vscode.workspace.asRelativePath(uri)}`,
                        uri.fsPath
                    );
                }
            });
            
            this.disposables.push(watcher);
        }
    }
    
    /**
     * Set up document save watcher
     */
    private setupDocumentWatcher(): void {
        // Watch for saves on target files
        const saveWatcher = vscode.workspace.onDidSaveTextDocument(doc => {
            if (this.isActive && this.isTargetFile(doc.uri.fsPath)) {
                this.recordSignal(
                    ContinuationSignal.FILE_SAVED,
                    `File saved: ${vscode.workspace.asRelativePath(doc.uri)}`,
                    doc.uri.fsPath
                );
            }
        });
        
        this.disposables.push(saveWatcher);
        
        // Watch for any document changes (to reset inactivity timer)
        const changeWatcher = vscode.workspace.onDidChangeTextDocument(event => {
            if (this.isActive) {
                this.lastActivityTime = Date.now();
                
                if (this.isTargetFile(event.document.uri.fsPath)) {
                    // Only record if there are actual changes
                    if (event.contentChanges.length > 0) {
                        this.recordSignal(
                            ContinuationSignal.FILE_MODIFIED,
                            `Content changed: ${vscode.workspace.asRelativePath(event.document.uri)}`,
                            event.document.uri.fsPath
                        );
                    }
                }
            }
        });
        
        this.disposables.push(changeWatcher);
    }
    
    /**
     * Set up diagnostic change watcher
     */
    private setupDiagnosticWatcher(): void {
        const diagWatcher = vscode.languages.onDidChangeDiagnostics(event => {
            if (!this.isActive) return;
            
            // Check if any target files are in the changed URIs
            const relevantUris = event.uris.filter(uri => 
                this.isTargetFile(uri.fsPath)
            );
            
            if (relevantUris.length > 0) {
                const currentCount = this.getDiagnosticCount();
                
                if (currentCount < this.initialDiagnosticCount) {
                    this.recordSignal(
                        ContinuationSignal.DIAGNOSTICS_IMPROVED,
                        `Diagnostics improved: ${this.initialDiagnosticCount} → ${currentCount}`,
                        relevantUris[0].fsPath
                    );
                    this.initialDiagnosticCount = currentCount;
                }
            }
        });
        
        this.disposables.push(diagWatcher);
    }
    
    /**
     * Set up terminal watcher for build/restore commands
     */
    private setupTerminalWatcher(): void {
        // Watch for terminal creation (might indicate command execution)
        const terminalWatcher = vscode.window.onDidOpenTerminal(terminal => {
            if (this.isActive) {
                // Check terminal name for common patterns
                const name = terminal.name.toLowerCase();
                if (name.includes('restore') || 
                    name.includes('build') || 
                    name.includes('install') ||
                    name.includes('dotnet') ||
                    name.includes('npm')) {
                    this.recordSignal(
                        ContinuationSignal.TERMINAL_COMMAND,
                        `Terminal opened: ${terminal.name}`
                    );
                }
            }
        });
        
        this.disposables.push(terminalWatcher);
        
        // Also watch for terminal close (command completed)
        const terminalCloseWatcher = vscode.window.onDidCloseTerminal(terminal => {
            if (this.isActive) {
                const name = terminal.name.toLowerCase();
                if (name.includes('task') || 
                    name.includes('restore') || 
                    name.includes('build')) {
                    this.recordSignal(
                        ContinuationSignal.TERMINAL_COMMAND,
                        `Terminal closed: ${terminal.name}`
                    );
                }
            }
        });
        
        this.disposables.push(terminalCloseWatcher);
    }
    
    /**
     * Start periodic confidence check
     */
    private startConfidenceCheck(): void {
        // Check every second
        this.checkInterval = setInterval(() => {
            if (!this.isActive || this.hasTriggered) return;
            
            const confidence = this.calculateConfidence();
            const elapsed = Date.now() - this.startTime;
            
            // Update status bar
            this.updateStatusBar(confidence);
            
            // Notify progress if callback provided
            if (this.config.onProgress) {
                this.config.onProgress(confidence, this.signals);
            }
            
            // Check if we should trigger continuation
            if (confidence >= this.config.confidenceThreshold) {
                this.triggerContinuation('Confidence threshold reached');
            }
            
            // Check for timeout
            if (elapsed >= this.config.maxWaitTime) {
                this.stop();
                console.log('[SmartContinuationDetector] Timed out waiting for completion signals');
            }
            
        }, 1000);
    }
    
    /**
     * Start inactivity timer
     * Triggers after sustained period of no activity following initial changes
     */
    private startInactivityTimer(): void {
        const INACTIVITY_THRESHOLD = 30000; // 30 seconds of inactivity after changes
        
        const checkInactivity = () => {
            if (!this.isActive || this.hasTriggered) return;
            
            // Only consider inactivity if we have at least one high-value signal
            const hasSignificantSignals = this.signals.some(s => 
                s.type === ContinuationSignal.FILE_SAVED ||
                s.type === ContinuationSignal.FILE_MODIFIED
            );
            
            if (hasSignificantSignals) {
                const inactivityDuration = Date.now() - this.lastActivityTime;
                
                if (inactivityDuration >= INACTIVITY_THRESHOLD) {
                    this.recordSignal(
                        ContinuationSignal.INACTIVITY,
                        `No activity for ${(inactivityDuration / 1000).toFixed(0)}s after changes`
                    );
                    
                    // If we have enough signals, trigger continuation
                    const confidence = this.calculateConfidence();
                    if (confidence >= this.config.confidenceThreshold * 0.8) {
                        this.triggerContinuation('Inactivity after changes');
                    }
                }
            }
            
            // Schedule next check
            this.inactivityTimeout = setTimeout(checkInactivity, 5000);
        };
        
        this.inactivityTimeout = setTimeout(checkInactivity, INACTIVITY_THRESHOLD);
    }
    
    /**
     * Record a new signal event
     */
    private recordSignal(
        type: ContinuationSignal, 
        detail: string, 
        file?: string
    ): void {
        // Avoid duplicate signals in quick succession (debounce)
        const recentSimilar = this.signals.find(s => 
            s.type === type && 
            s.file === file &&
            (Date.now() - s.timestamp) < 2000
        );
        
        if (recentSimilar) {
            return; // Skip duplicate
        }
        
        const signal: SignalEvent = {
            type,
            timestamp: Date.now(),
            weight: SIGNAL_WEIGHTS[type],
            detail,
            file
        };
        
        this.signals.push(signal);
        this.lastActivityTime = Date.now();
        
        console.log(`[SmartContinuationDetector] Signal: ${type} - ${detail}`);
    }
    
    /**
     * Calculate current confidence score (0-100)
     */
    private calculateConfidence(): number {
        if (this.signals.length === 0) {
            return 0;
        }
        
        const now = Date.now();
        let totalScore = 0;
        const uniqueFiles = new Set<string>();
        
        for (const signal of this.signals) {
            // Apply time decay
            const ageSeconds = (now - signal.timestamp) / 1000;
            const decayFactor = Math.pow(SIGNAL_DECAY_RATE, ageSeconds);
            
            let adjustedWeight = signal.weight * decayFactor;
            
            // Bonus for multiple unique files being modified
            if (signal.file) {
                uniqueFiles.add(signal.file);
            }
            
            totalScore += adjustedWeight;
        }
        
        // Bonus for covering multiple target files
        const coverageBonus = Math.min(
            (uniqueFiles.size / this.config.targetFiles.length) * 20,
            20
        );
        
        // Bonus for having both modify and save signals
        const hasModify = this.signals.some(s => s.type === ContinuationSignal.FILE_MODIFIED);
        const hasSave = this.signals.some(s => s.type === ContinuationSignal.FILE_SAVED);
        const sequenceBonus = (hasModify && hasSave) ? 15 : 0;
        
        const finalScore = totalScore + coverageBonus + sequenceBonus;
        
        // Cap at 100
        return Math.min(finalScore, 100);
    }
    
    /**
     * Trigger continuation callback
     */
    private async triggerContinuation(reason: string): Promise<void> {
        if (this.hasTriggered) return;
        
        this.hasTriggered = true;
        console.log(`[SmartContinuationDetector] Triggering continuation: ${reason}`);
        
        // Update status bar to show completion detected
        this.statusBarItem.text = `$(check) Micy: Changes Detected!`;
        this.statusBarItem.backgroundColor = new vscode.ThemeColor('statusBarItem.warningBackground');
        this.statusBarItem.tooltip = 'Click to verify changes and continue workflow';
        this.statusBarItem.command = 'micy.forceContinuation';
        
        // Show a persistent progress notification with action buttons
        // This stays visible until user interacts with it
        await this.showPersistentContinuationPrompt();
        
        // Don't stop monitoring yet - keep status bar visible
        // Only clear the intervals
        if (this.checkInterval) {
            clearInterval(this.checkInterval);
            this.checkInterval = null;
        }
        if (this.inactivityTimeout) {
            clearTimeout(this.inactivityTimeout);
            this.inactivityTimeout = null;
        }
        
        // Invoke continuation callback
        try {
            await this.config.onContinuation(this.signals);
        } catch (error) {
            console.error('[SmartContinuationDetector] Continuation callback error:', error);
        }
    }
    
    /**
     * Show a persistent prompt that keeps reappearing until user takes action
     */
    private async showPersistentContinuationPrompt(): Promise<void> {
        // Get modified files from signals
        const modifiedFiles = this.signals
            .filter(s => s.file && (s.type === ContinuationSignal.FILE_SAVED || s.type === ContinuationSignal.FILE_MODIFIED))
            .map(s => s.file!)
            .filter((v, i, a) => a.indexOf(v) === i); // Unique
        
        const showPrompt = async (): Promise<'continue' | 'view' | 'dismiss' | 'remind'> => {
            const action = await vscode.window.showInformationMessage(
                `🎉 Micy detected ${modifiedFiles.length} file(s) modified! Ready to verify?`,
                { modal: false },
                'Verify & Create PR',
                'View Changes',
                'Remind in 30s',
                'Dismiss'
            );
            
            if (action === 'Verify & Create PR') return 'continue';
            if (action === 'View Changes') return 'view';
            if (action === 'Remind in 30s') return 'remind';
            return 'dismiss';
        };
        
        let result = await showPrompt();
        
        // Keep showing until user makes a decision
        while (result === 'remind' || result === 'view') {
            if (result === 'view') {
                // Show git changes, then ask again
                if (modifiedFiles.length > 0) {
                    await vscode.commands.executeCommand('git.openChange', vscode.Uri.file(modifiedFiles[0]));
                }
                result = await showPrompt();
            } else if (result === 'remind') {
                // Wait 30 seconds then show again
                await new Promise(resolve => setTimeout(resolve, 30000));
                result = await showPrompt();
            }
        }
        
        if (result === 'continue') {
            // Trigger the verification command
            await vscode.commands.executeCommand('micy.verifyAndCreatePR', {
                modifiedFiles,
                signals: this.signals
            });
        }
        
        // Now we can fully stop
        this.stop();
    }
    
    /**
     * Update status bar with current confidence
     */
    private updateStatusBar(confidence: number): void {
        const elapsed = ((Date.now() - this.startTime) / 1000).toFixed(0);
        
        // Different display based on confidence level
        if (confidence >= this.config.confidenceThreshold) {
            // Changes detected - highlight in warning color
            this.statusBarItem.text = `$(bell) Micy: Changes Detected!`;
            this.statusBarItem.backgroundColor = new vscode.ThemeColor('statusBarItem.warningBackground');
            this.statusBarItem.tooltip = [
                '🎉 Micy detected changes from Copilot!',
                '',
                'Click to verify and create PR',
                '',
                `Confidence: ${confidence.toFixed(1)}%`,
                `Signals: ${this.signals.length}`,
                `Elapsed: ${elapsed}s`
            ].join('\n');
            this.statusBarItem.command = 'micy.showContinuationStatus';
        } else if (confidence > 0) {
            // Some activity detected
            this.statusBarItem.text = `$(sync~spin) Micy: ${confidence.toFixed(0)}% (${elapsed}s)`;
            this.statusBarItem.backgroundColor = undefined;
            this.statusBarItem.tooltip = [
                'Micy Smart Continuation Detector',
                '',
                `Confidence: ${confidence.toFixed(1)}%`,
                `Threshold: ${this.config.confidenceThreshold}%`,
                `Signals: ${this.signals.length}`,
                `Elapsed: ${elapsed}s`,
                '',
                'Click to show status or force continue'
            ].join('\n');
            this.statusBarItem.command = 'micy.showContinuationStatus';
        } else {
            // Waiting for first signal
            this.statusBarItem.text = `$(eye) Micy: Watching... (${elapsed}s)`;
            this.statusBarItem.backgroundColor = undefined;
            this.statusBarItem.tooltip = [
                'Micy is watching for Copilot changes',
                '',
                `Watching ${this.config.targetFiles.length} file(s)`,
                `Elapsed: ${elapsed}s`,
                '',
                'Click to show status'
            ].join('\n');
            this.statusBarItem.command = 'micy.showContinuationStatus';
        }
    }
    
    /**
     * Check if a file path is in the target files list
     */
    private isTargetFile(filePath: string): boolean {
        const normalizedPath = filePath.toLowerCase().replace(/\\/g, '/');
        return this.config.targetFiles.some(target => 
            normalizedPath.includes(target.toLowerCase().replace(/\\/g, '/')) ||
            target.toLowerCase().replace(/\\/g, '/').includes(normalizedPath)
        );
    }
    
    /**
     * Get count of error-level diagnostics for target files
     */
    private getDiagnosticCount(): number {
        let count = 0;
        
        for (const filePath of this.config.targetFiles) {
            const uri = vscode.Uri.file(filePath);
            const diagnostics = vscode.languages.getDiagnostics(uri);
            count += diagnostics.filter(d => 
                d.severity === vscode.DiagnosticSeverity.Error
            ).length;
        }
        
        return count;
    }
    
    /**
     * Dispose of all resources
     */
    dispose(): void {
        this.stop();
        this.statusBarItem.dispose();
    }
}

/**
 * Factory function to create a detector with default settings
 */
export function createSmartContinuationDetector(
    targetFiles: string[],
    componentName: string,
    onContinuation: (signals: SignalEvent[]) => Promise<void>,
    options?: Partial<SmartContinuationConfig>
): SmartContinuationDetector {
    return new SmartContinuationDetector({
        targetFiles,
        componentName,
        maxWaitTime: options?.maxWaitTime ?? 5 * 60 * 1000, // 5 minutes default
        confidenceThreshold: options?.confidenceThreshold ?? 70,
        onContinuation,
        onProgress: options?.onProgress
    });
}
