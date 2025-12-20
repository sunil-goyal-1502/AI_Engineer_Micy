/**
 * Review Guidelines Service
 * 
 * Manages repository-specific code review guidelines:
 * 1. Loads guidelines from .micy/review-guidelines.md if present
 * 2. Creates and initializes guidelines file if not present
 * 3. Updates guidelines based on learning from review patterns
 * 
 * The guidelines file serves as a living document that improves
 * code review quality over time through a learning loop.
 */

import * as vscode from 'vscode';
import * as path from 'path';
import * as fs from 'fs';

/**
 * A guideline item with optional example and must-have flag
 */
export interface GuidelineItem {
    /** The guideline text */
    text: string;
    /** Optional concrete code example from actual reviews */
    example?: string;
    /** Whether this is a MUST HAVE guideline (critical, strictly enforced) */
    isMustHave?: boolean;
    /** Severity: critical (must follow), warning (should follow), suggestion */
    severity?: 'critical' | 'warning' | 'suggestion';
}

/**
 * Structure for parsed guidelines
 */
export interface ReviewGuidelines {
    /** Raw markdown content of the guidelines file */
    rawContent: string;
    
    // === CORE CATEGORIES (each may contain must-have items marked with isMustHave: true) ===
    /** Parsed coding standards */
    codingStandards: GuidelineItem[];
    /** Parsed security guidelines */
    securityGuidelines: GuidelineItem[];
    /** Parsed naming conventions */
    namingConventions: GuidelineItem[];
    /** Parsed testing requirements */
    testingRequirements: GuidelineItem[];
    /** Parsed architectural guidelines */
    architecturalGuidelines: GuidelineItem[];
    
    // === ENHANCED CATEGORIES ===
    /** Performance optimization guidelines */
    performanceGuidelines: GuidelineItem[];
    /** Telemetry, logging, and observability guidelines */
    telemetryGuidelines: GuidelineItem[];
    /** Code modularity and reusability guidelines */
    modularityGuidelines: GuidelineItem[];
    /** Documentation and code comments guidelines */
    documentationGuidelines: GuidelineItem[];
    /** Error handling and resilience guidelines */
    errorHandlingGuidelines: GuidelineItem[];
    
    // === LEARNED PATTERNS ===
    /** Learned patterns from previous reviews */
    learnedPatterns: GuidelineItem[];
    
    // === METADATA ===
    /** File path to the guidelines */
    filePath: string;
    /** Whether the guidelines were just created (not pre-existing) */
    isNewlyCreated: boolean;
}

/**
 * Review comment summary for learning
 */
export interface ReviewCommentSummary {
    severity: 'critical' | 'warning' | 'suggestion';
    category: string;
    pattern: string;
    frequency: number;
}

/**
 * Default guidelines template for new repositories
 */
const DEFAULT_GUIDELINES_TEMPLATE = `# Code Review Guidelines

> 📚 **This file is managed by Micy AI Engineer**
> 
> These guidelines help ensure consistent, high-quality code reviews.
> Micy will automatically update this file with learned patterns from your code reviews.

---

## 🚨 MUST HAVE Guidelines (Critical - Strictly Enforced)

> ⚠️ These guidelines are **mandatory** and must be followed in every code review.
> Violations of these guidelines should block PR approval.

<!-- MUST_HAVE_START -->
*No critical guidelines defined yet. Add must-have rules here or let Micy learn them from reviews.*
<!-- MUST_HAVE_END -->

---

## 🎯 Coding Standards

<!-- Add your team's coding standards here -->
- Follow consistent code formatting and style
- Use meaningful variable and function names
- Keep functions small and focused (single responsibility)
- Add comments for complex logic

## 🔒 Security Guidelines

<!-- Security practices for your codebase -->
- Never hardcode secrets, API keys, or credentials
- Validate and sanitize all user inputs
- Use parameterized queries for database operations
- Follow the principle of least privilege
- Implement proper authentication and authorization

## ⚡ Performance Guidelines

<!-- Performance optimization practices -->
- Avoid N+1 query problems in database operations
- Use appropriate data structures for the use case
- Consider memory allocation and garbage collection impact
- Profile and measure before optimizing
- Cache expensive computations when appropriate

## 📊 Telemetry & Logging Guidelines

<!-- Logging and observability practices -->
- Log meaningful events with appropriate log levels
- Include correlation IDs for request tracing
- Never log sensitive data (PII, credentials, tokens)
- Add metrics for key business and performance indicators
- Ensure logs are structured and searchable

## 📦 Code Modularity Guidelines

<!-- Code organization and reusability -->
- Keep modules focused on a single responsibility
- Avoid circular dependencies between modules
- Use dependency injection for loose coupling
- Extract reusable logic into shared utilities
- Keep public API surface minimal

## 📝 Naming Conventions

<!-- Naming patterns for your project -->
- Use PascalCase for classes and interfaces
- Use camelCase for variables and functions
- Use UPPER_SNAKE_CASE for constants
- Use descriptive names that convey intent

## 🧪 Testing Requirements

<!-- Testing standards for the project -->
- Write unit tests for all new functionality
- Maintain minimum code coverage requirements
- Include edge cases in test coverage
- Mock external dependencies appropriately
- Use descriptive test names explaining what is being tested

## 🏗️ Architectural Guidelines

<!-- Architecture and design patterns -->
- Follow established project architecture patterns
- Maintain separation of concerns
- Use dependency injection where appropriate
- Document architectural decisions

## 📖 Documentation Guidelines

<!-- Documentation and code comments -->
- Add XML/JSDoc comments for public APIs
- Document complex algorithms and business logic
- Keep README files up to date
- Include usage examples for utilities and libraries
- Document environment variables and configuration

## 🛡️ Error Handling Guidelines

<!-- Error handling and resilience -->
- Use specific exception types, not generic exceptions
- Always log errors with sufficient context
- Implement proper retry logic for transient failures
- Fail fast and fail gracefully
- Clean up resources in finally blocks or using patterns

---

## 🧠 Learned Patterns

> This section is automatically updated by Micy based on recurring review feedback.
> These patterns represent common issues found in code reviews.

<!-- LEARNED_PATTERNS_START -->
*No patterns learned yet. Patterns will be added as code reviews are performed.*
<!-- LEARNED_PATTERNS_END -->

---

## 📊 Review Statistics

| Metric | Value |
|--------|-------|
| Last Updated | \${new Date().toISOString().split('T')[0]} |
| Reviews Analyzed | 0 |
| Patterns Learned | 0 |
| Must-Have Rules | 0 |

---

*💡 Tip: Customize the sections above with your team's specific guidelines. Micy will use these to provide more relevant code review feedback.*
`;

/**
 * Known guidelines file names to search for in repositories
 */
const KNOWN_GUIDELINES_FILES = [
    '.micy/review-guidelines.md',
    '.github/REVIEW_GUIDELINES.md',
    '.github/CONTRIBUTING.md',
    'CONTRIBUTING.md',
    'CODE_REVIEW.md',
    'docs/code-review.md',
    'docs/CONTRIBUTING.md',
    '.github/copilot-instructions.md'
];

/**
 * Service for managing repository-specific code review guidelines
 */
export class ReviewGuidelinesService {
    private workspaceFolder: string | undefined;
    private cachedGuidelines: ReviewGuidelines | null = null;
    private guidelinesFilePath: string | null = null;

    constructor(workspaceFolder?: string) {
        this.workspaceFolder = workspaceFolder || vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
    }

    /**
     * Get the guidelines file path for the current workspace
     */
    private getGuidelinesFilePath(): string {
        if (!this.workspaceFolder) {
            throw new Error('No workspace folder available');
        }
        return path.join(this.workspaceFolder, '.micy', 'review-guidelines.md');
    }

    /**
     * Load guidelines from a specific file path
     * 
     * @param customPath Path to the custom guidelines file (relative to workspace or absolute)
     * @returns Parsed review guidelines
     */
    async loadGuidelinesFromPath(customPath: string): Promise<ReviewGuidelines> {
        if (!this.workspaceFolder) {
            throw new Error('No workspace folder available');
        }

        // Resolve path (relative to workspace or absolute)
        const fullPath = path.isAbsolute(customPath) 
            ? customPath 
            : path.join(this.workspaceFolder, customPath);

        if (!fs.existsSync(fullPath)) {
            throw new Error(`Guidelines file not found: ${customPath}`);
        }

        const content = fs.readFileSync(fullPath, 'utf-8');
        const guidelines = this.parseGuidelines(content, fullPath, false);
        
        // Cache the loaded guidelines
        this.cachedGuidelines = guidelines;
        this.guidelinesFilePath = fullPath;

        return guidelines;
    }

    /**
     * Load guidelines from the workspace
     * 
     * This method:
     * 1. Searches for existing guidelines files
     * 2. If found, parses and returns them
     * 3. If not found, creates a new guidelines file
     * 
     * @returns Parsed review guidelines
     */
    async loadGuidelines(): Promise<ReviewGuidelines> {
        if (this.cachedGuidelines) {
            return this.cachedGuidelines;
        }

        if (!this.workspaceFolder) {
            throw new Error('No workspace folder available');
        }

        // Search for existing guidelines files
        let guidelinesContent: string | null = null;
        let foundFilePath: string | null = null;
        let isNewlyCreated = false;

        for (const relativePath of KNOWN_GUIDELINES_FILES) {
            const fullPath = path.join(this.workspaceFolder, relativePath);
            if (fs.existsSync(fullPath)) {
                guidelinesContent = fs.readFileSync(fullPath, 'utf-8');
                foundFilePath = fullPath;
                break;
            }
        }

        // If no guidelines found, create the default file
        if (!guidelinesContent) {
            const defaultPath = this.getGuidelinesFilePath();
            await this.createGuidelinesFile(defaultPath);
            guidelinesContent = DEFAULT_GUIDELINES_TEMPLATE;
            foundFilePath = defaultPath;
            isNewlyCreated = true;
        }

        // Parse the guidelines
        const guidelines = this.parseGuidelines(guidelinesContent, foundFilePath!, isNewlyCreated);
        this.cachedGuidelines = guidelines;
        this.guidelinesFilePath = foundFilePath;

        return guidelines;
    }

    /**
     * Create the guidelines file with default template
     */
    private async createGuidelinesFile(filePath: string): Promise<void> {
        const dir = path.dirname(filePath);
        
        // Create directory if it doesn't exist
        if (!fs.existsSync(dir)) {
            fs.mkdirSync(dir, { recursive: true });
        }

        // Write the default template
        fs.writeFileSync(filePath, DEFAULT_GUIDELINES_TEMPLATE, 'utf-8');

        // Show notification to user
        vscode.window.showInformationMessage(
            `📚 Created review guidelines file at ${path.relative(this.workspaceFolder!, filePath)}`,
            'Open File'
        ).then(selection => {
            if (selection === 'Open File') {
                vscode.workspace.openTextDocument(filePath).then(doc => {
                    vscode.window.showTextDocument(doc);
                });
            }
        });
    }

    /**
     * Parse guidelines content into structured format
     * Enhanced to parse all categories and extract examples
     */
    private parseGuidelines(content: string, filePath: string, isNewlyCreated: boolean): ReviewGuidelines {
        /**
         * Extract bullet points from a section, including examples
         */
        const extractSection = (header: string): GuidelineItem[] => {
            const regex = new RegExp(`##\\s*[^#]*${header}[\\s\\S]*?(?=##|$)`, 'i');
            const match = content.match(regex);
            if (!match) return [];

            // Extract bullet points from the section
            const lines = match[0].split('\n');
            const items: GuidelineItem[] = [];
            let currentItem: GuidelineItem | null = null;
            let inCodeBlock = false;
            let codeBlockContent = '';

            for (const line of lines) {
                const trimmed = line.trim();
                
                // Track code blocks for examples
                if (trimmed.startsWith('```')) {
                    if (inCodeBlock && currentItem) {
                        currentItem.example = codeBlockContent.trim();
                        codeBlockContent = '';
                    }
                    inCodeBlock = !inCodeBlock;
                    continue;
                }

                if (inCodeBlock) {
                    codeBlockContent += line + '\n';
                    continue;
                }

                if (trimmed.startsWith('-') || trimmed.startsWith('*')) {
                    // Save previous item if exists
                    if (currentItem) {
                        items.push(currentItem);
                    }
                    
                    let bulletContent = trimmed.substring(1).trim();
                    if (bulletContent && !bulletContent.startsWith('<!--') && !bulletContent.startsWith('*No patterns')) {
                        // Check if this is a MUST HAVE item (marked with 🚨 [MUST HAVE] or similar)
                        const isMustHave = bulletContent.includes('[MUST HAVE]') || bulletContent.includes('🚨');
                        
                        // Clean up the text by removing the markers
                        bulletContent = bulletContent
                            .replace(/🚨\s*/g, '')
                            .replace(/\*?\*?\[MUST HAVE\]\*?\*?\s*/g, '')
                            .trim();
                        
                        currentItem = { text: bulletContent, isMustHave };
                    } else {
                        currentItem = null;
                    }
                }
            }
            
            // Don't forget the last item
            if (currentItem) {
                items.push(currentItem);
            }
            
            return items;
        };

        /**
         * Extract learned patterns (special section with markers)
         */
        const extractLearnedPatterns = (): GuidelineItem[] => {
            const startMarker = '<!-- LEARNED_PATTERNS_START -->';
            const endMarker = '<!-- LEARNED_PATTERNS_END -->';
            const startIdx = content.indexOf(startMarker);
            const endIdx = content.indexOf(endMarker);
            
            if (startIdx === -1 || endIdx === -1 || startIdx >= endIdx) {
                return [];
            }

            const patternSection = content.substring(startIdx + startMarker.length, endIdx);
            const lines = patternSection.split('\n');
            const patterns: GuidelineItem[] = [];
            
            for (const line of lines) {
                const trimmed = line.trim();
                if (trimmed.startsWith('-') || trimmed.startsWith('*')) {
                    const patternContent = trimmed.substring(1).trim();
                    if (patternContent && !patternContent.startsWith('*No patterns') && !patternContent.startsWith('*Patterns from')) {
                        patterns.push({ text: patternContent });
                    }
                }
            }
            return patterns;
        };

        return {
            rawContent: content,
            // Core categories (may contain isMustHave items)
            codingStandards: extractSection('Coding Standards'),
            securityGuidelines: extractSection('Security'),
            namingConventions: extractSection('Naming'),
            testingRequirements: extractSection('Testing'),
            architecturalGuidelines: extractSection('Architectural'),
            // Enhanced categories
            performanceGuidelines: extractSection('Performance'),
            telemetryGuidelines: extractSection('Telemetry'),
            modularityGuidelines: extractSection('Modularity'),
            documentationGuidelines: extractSection('Documentation'),
            errorHandlingGuidelines: extractSection('Error Handling'),
            // Learned patterns
            learnedPatterns: extractLearnedPatterns(),
            // Metadata
            filePath,
            isNewlyCreated
        };
    }

    /**
     * Update the learned patterns section with new insights from code reviews
     * 
     * @param reviewComments Array of review comments from recent review
     * @param model Language model for summarization
     * @param token Cancellation token
     */
    async updateLearnedPatterns(
        reviewComments: Array<{
            severity: 'critical' | 'warning' | 'suggestion';
            comment: string;
            filePath?: string;
            category?: string;
        }>,
        model: vscode.LanguageModelChat,
        token: vscode.CancellationToken
    ): Promise<void> {
        if (!this.guidelinesFilePath || !this.cachedGuidelines) {
            console.log('No guidelines file to update');
            return;
        }

        // Only process significant comments (critical and warning)
        const significantComments = reviewComments.filter(
            c => c.severity === 'critical' || c.severity === 'warning'
        );

        if (significantComments.length === 0) {
            return; // Nothing significant to learn from
        }

        try {
            // Use LLM to summarize patterns from comments
            const prompt = `You are analyzing code review comments to extract reusable guidelines.

Given these code review comments from a recent review:
${significantComments.map((c, i) => `${i + 1}. [${c.severity.toUpperCase()}] ${c.comment}`).join('\n')}

Current learned patterns in the guidelines:
${this.cachedGuidelines.learnedPatterns.length > 0 
    ? this.cachedGuidelines.learnedPatterns.map((p, i) => `${i + 1}. ${p.text}`).join('\n')
    : 'None yet'}

Extract 1-3 NEW, GENERAL patterns that would help prevent similar issues in future code reviews.
Rules:
- Only add patterns that are NOT already covered by existing patterns
- Make patterns general and reusable (not specific to file names or variable names)
- Focus on actionable guidelines
- If no new patterns are worth adding, respond with "NO_NEW_PATTERNS"

Respond in this exact format (one pattern per line, starting with -):
- Pattern 1 description
- Pattern 2 description

Or respond with just: NO_NEW_PATTERNS`;

            const messages = [vscode.LanguageModelChatMessage.User(prompt)];
            const response = await model.sendRequest(messages, {}, token);

            let newPatterns: string[] = [];
            let responseText = '';
            
            for await (const chunk of response.text) {
                responseText += chunk;
            }

            if (responseText.includes('NO_NEW_PATTERNS')) {
                return; // Nothing new to add
            }

            // Parse patterns from response
            const lines = responseText.split('\n');
            for (const line of lines) {
                const trimmed = line.trim();
                if (trimmed.startsWith('-') || trimmed.startsWith('*')) {
                    const pattern = trimmed.substring(1).trim();
                    if (pattern && pattern.length > 10) {
                        newPatterns.push(pattern);
                    }
                }
            }

            if (newPatterns.length === 0) {
                return;
            }

            // Update the guidelines file
            await this.appendLearnedPatterns(newPatterns);

        } catch (error) {
            console.error('Error updating learned patterns:', error);
            // Don't fail the review if pattern learning fails
        }
    }

    /**
     * Append new patterns to the guidelines file
     */
    private async appendLearnedPatterns(newPatterns: string[]): Promise<void> {
        if (!this.guidelinesFilePath || !this.cachedGuidelines) {
            return;
        }

        let content = fs.readFileSync(this.guidelinesFilePath, 'utf-8');
        
        const startMarker = '<!-- LEARNED_PATTERNS_START -->';
        const endMarker = '<!-- LEARNED_PATTERNS_END -->';
        
        const startIdx = content.indexOf(startMarker);
        const endIdx = content.indexOf(endMarker);

        if (startIdx === -1 || endIdx === -1) {
            return; // Markers not found, can't update
        }

        // Build the new patterns section
        const existingPatterns = this.cachedGuidelines.learnedPatterns;
        const newPatternItems: GuidelineItem[] = newPatterns.map(p => ({ text: p }));
        const allPatterns = [...existingPatterns, ...newPatternItems];
        
        // Limit to last 20 patterns to keep file manageable
        const patternsToKeep = allPatterns.slice(-20);

        let patternsMarkdown = '\n';
        if (patternsToKeep.length === 0) {
            patternsMarkdown += '*No patterns learned yet. Patterns will be added as code reviews are performed.*\n';
        } else {
            for (const pattern of patternsToKeep) {
                patternsMarkdown += `- ${pattern.text}\n`;
            }
        }

        // Replace the patterns section
        const newContent = 
            content.substring(0, startIdx + startMarker.length) +
            patternsMarkdown +
            content.substring(endIdx);

        // Update statistics
        const updatedContent = this.updateStatistics(newContent, allPatterns.length);

        // Write back to file
        fs.writeFileSync(this.guidelinesFilePath, updatedContent, 'utf-8');

        // Update cache
        this.cachedGuidelines.learnedPatterns = patternsToKeep;
        this.cachedGuidelines.rawContent = updatedContent;

        // Notify user
        vscode.window.showInformationMessage(
            `📚 Learned ${newPatterns.length} new pattern(s) from code review`,
            'View Guidelines'
        ).then(selection => {
            if (selection === 'View Guidelines') {
                vscode.workspace.openTextDocument(this.guidelinesFilePath!).then(doc => {
                    vscode.window.showTextDocument(doc);
                });
            }
        });
    }

    /**
     * Update statistics section in guidelines
     */
    private updateStatistics(content: string, totalPatterns: number): string {
        const today = new Date().toISOString().split('T')[0];
        
        // Update Last Updated
        content = content.replace(
            /\| Last Updated \| .* \|/,
            `| Last Updated | ${today} |`
        );

        // Increment Reviews Analyzed
        const reviewsMatch = content.match(/\| Reviews Analyzed \| (\d+) \|/);
        if (reviewsMatch) {
            const currentCount = parseInt(reviewsMatch[1], 10);
            content = content.replace(
                /\| Reviews Analyzed \| \d+ \|/,
                `| Reviews Analyzed | ${currentCount + 1} |`
            );
        }

        // Update Patterns Learned
        content = content.replace(
            /\| Patterns Learned \| \d+ \|/,
            `| Patterns Learned | ${totalPatterns} |`
        );

        return content;
    }

    /**
     * Get a formatted string of guidelines for use in review prompts
     * Enhanced version with all categories and must-have items integrated
     */
    getGuidelinesForPrompt(): string {
        if (!this.cachedGuidelines) {
            return '';
        }

        const sections: string[] = [];

        /**
         * Helper to format guideline items with must-have emphasis
         */
        const formatItems = (items: GuidelineItem[]): string => {
            // Sort: must-have items first
            const sorted = [...items].sort((a, b) => {
                if (a.isMustHave && !b.isMustHave) return -1;
                if (!a.isMustHave && b.isMustHave) return 1;
                return 0;
            });

            return sorted.map(item => {
                let line = item.isMustHave ? `- 🚨 [MUST HAVE] ${item.text}` : `- ${item.text}`;
                if (item.example) {
                    line += ` (Example: ${item.example.replace(/\\n/g, ' ').substring(0, 100)}...)`;
                }
                return line;
            }).join('\n');
        };

        if (this.cachedGuidelines.codingStandards.length > 0) {
            sections.push(`**Coding Standards:**\n${formatItems(this.cachedGuidelines.codingStandards)}`);
        }

        if (this.cachedGuidelines.securityGuidelines.length > 0) {
            sections.push(`**Security Guidelines:**\n${formatItems(this.cachedGuidelines.securityGuidelines)}`);
        }

        if (this.cachedGuidelines.performanceGuidelines.length > 0) {
            sections.push(`**Performance Guidelines:**\n${formatItems(this.cachedGuidelines.performanceGuidelines)}`);
        }

        if (this.cachedGuidelines.telemetryGuidelines.length > 0) {
            sections.push(`**Telemetry & Logging Guidelines:**\n${formatItems(this.cachedGuidelines.telemetryGuidelines)}`);
        }

        if (this.cachedGuidelines.modularityGuidelines.length > 0) {
            sections.push(`**Code Modularity Guidelines:**\n${formatItems(this.cachedGuidelines.modularityGuidelines)}`);
        }

        if (this.cachedGuidelines.namingConventions.length > 0) {
            sections.push(`**Naming Conventions:**\n${formatItems(this.cachedGuidelines.namingConventions)}`);
        }

        if (this.cachedGuidelines.testingRequirements.length > 0) {
            sections.push(`**Testing Requirements:**\n${formatItems(this.cachedGuidelines.testingRequirements)}`);
        }

        if (this.cachedGuidelines.architecturalGuidelines.length > 0) {
            sections.push(`**Architectural Guidelines:**\n${formatItems(this.cachedGuidelines.architecturalGuidelines)}`);
        }

        if (this.cachedGuidelines.documentationGuidelines.length > 0) {
            sections.push(`**Documentation Guidelines:**\n${formatItems(this.cachedGuidelines.documentationGuidelines)}`);
        }

        if (this.cachedGuidelines.errorHandlingGuidelines.length > 0) {
            sections.push(`**Error Handling Guidelines:**\n${formatItems(this.cachedGuidelines.errorHandlingGuidelines)}`);
        }

        if (this.cachedGuidelines.learnedPatterns.length > 0) {
            sections.push(`**Learned Patterns (from previous reviews):**\n${formatItems(this.cachedGuidelines.learnedPatterns)}`);
        }

        if (sections.length === 0) {
            return '';
        }

        return `## Repository Review Guidelines\n\n${sections.join('\n\n')}`;
    }

    /**
     * Build guidelines from historical PR comments
     * 
     * Analyzes comments from multiple PRs to generate initial guidelines
     * based on the team's actual review patterns.
     * 
     * @param prComments Array of PR comments with metadata
     * @param model Language model for analysis
     * @param token Cancellation token
     * @param progressCallback Optional callback for progress updates
     * @returns Generated guidelines content
     */
    async buildGuidelinesFromPRHistory(
        prComments: Array<{
            prId: string;
            author: string;
            content: string;
            filePath?: string;
            isResolved?: boolean;
        }>,
        model: vscode.LanguageModelChat,
        token: vscode.CancellationToken,
        progressCallback?: (message: string) => void
    ): Promise<{ success: boolean; guidelinesPath: string; stats: { prsAnalyzed: number; commentsAnalyzed: number; patternsExtracted: number } }> {
        if (!this.workspaceFolder) {
            throw new Error('No workspace folder available');
        }

        const filePath = this.getGuidelinesFilePath();
        const dir = path.dirname(filePath);

        // Create directory if it doesn't exist
        if (!fs.existsSync(dir)) {
            fs.mkdirSync(dir, { recursive: true });
        }

        progressCallback?.('Analyzing PR comments for patterns...');

        // Group comments by type/category using LLM (batched processing)
        const categorizedPatterns = await this.categorizeCommentsWithLLM(
            prComments,
            model,
            token,
            progressCallback
        );

        const totalPatterns = Object.values(categorizedPatterns).flat().length;
        progressCallback?.(`Extracted ${totalPatterns} patterns, generating guidelines...`);

        if (totalPatterns === 0) {
            console.warn('[ReviewGuidelines] No patterns extracted from LLM analysis');
            progressCallback?.('⚠️ No patterns could be extracted - check the output log');
        }

        // Build the guidelines content
        const guidelinesContent = this.generateGuidelinesFromPatterns(
            categorizedPatterns,
            prComments.length,
            new Set(prComments.map(c => c.prId)).size
        );

        // Write to file
        fs.writeFileSync(filePath, guidelinesContent, 'utf-8');

        // Clear cache
        this.clearCache();

        // Show notification
        vscode.window.showInformationMessage(
            `📚 Generated review guidelines from ${prComments.length} PR comments`,
            'Open File'
        ).then(selection => {
            if (selection === 'Open File') {
                vscode.workspace.openTextDocument(filePath).then(doc => {
                    vscode.window.showTextDocument(doc);
                });
            }
        });

        return {
            success: true,
            guidelinesPath: filePath,
            stats: {
                prsAnalyzed: new Set(prComments.map(c => c.prId)).size,
                commentsAnalyzed: prComments.length,
                patternsExtracted: Object.values(categorizedPatterns).flat().length
            }
        };
    }

    /**
     * Enhanced pattern result with examples and isMustHave flag
     * Must-have items are integrated into each category, not separate
     */
    private createEnhancedPatternResult() {
        return {
            codingStandards: [] as Array<{ text: string; example?: string; isMustHave?: boolean }>,
            securityGuidelines: [] as Array<{ text: string; example?: string; isMustHave?: boolean }>,
            namingConventions: [] as Array<{ text: string; example?: string; isMustHave?: boolean }>,
            testingRequirements: [] as Array<{ text: string; example?: string; isMustHave?: boolean }>,
            architecturalGuidelines: [] as Array<{ text: string; example?: string; isMustHave?: boolean }>,
            performanceGuidelines: [] as Array<{ text: string; example?: string; isMustHave?: boolean }>,
            telemetryGuidelines: [] as Array<{ text: string; example?: string; isMustHave?: boolean }>,
            modularityGuidelines: [] as Array<{ text: string; example?: string; isMustHave?: boolean }>,
            documentationGuidelines: [] as Array<{ text: string; example?: string; isMustHave?: boolean }>,
            errorHandlingGuidelines: [] as Array<{ text: string; example?: string; isMustHave?: boolean }>,
            learnedPatterns: [] as Array<{ text: string; example?: string; isMustHave?: boolean }>
        };
    }

    /**
     * Use LLM to categorize and extract patterns from PR comments
     * Enhanced version with BATCHED processing for large comment sets
     */
    private async categorizeCommentsWithLLM(
        comments: Array<{ prId: string; author: string; content: string; filePath?: string; isResolved?: boolean }>,
        model: vscode.LanguageModelChat,
        token: vscode.CancellationToken,
        progressCallback?: (message: string) => void
    ): Promise<ReturnType<typeof ReviewGuidelinesService.prototype.createEnhancedPatternResult>> {
        const BATCH_SIZE = 50; // Process 50 comments at a time
        const totalComments = comments.length;
        
        // Split comments into batches
        const batches: Array<typeof comments> = [];
        for (let i = 0; i < comments.length; i += BATCH_SIZE) {
            batches.push(comments.slice(i, i + BATCH_SIZE));
        }

        console.log(`[ReviewGuidelines] Processing ${totalComments} comments in ${batches.length} batches of ~${BATCH_SIZE}`);
        progressCallback?.(`Processing ${totalComments} comments in ${batches.length} batches...`);

        // Process each batch and collect results
        const batchResults: Array<ReturnType<typeof this.createEnhancedPatternResult>> = [];

        for (let batchIndex = 0; batchIndex < batches.length; batchIndex++) {
            if (token.isCancellationRequested) {
                console.log('[ReviewGuidelines] Cancellation requested, stopping batch processing');
                break;
            }

            const batch = batches[batchIndex];
            progressCallback?.(`Analyzing batch ${batchIndex + 1}/${batches.length} (${batch.length} comments)...`);

            const batchResult = await this.processSingleBatch(batch, model, token, batchIndex + 1, batches.length);
            batchResults.push(batchResult);

            // Small delay between batches to avoid rate limiting
            if (batchIndex < batches.length - 1) {
                await new Promise(resolve => setTimeout(resolve, 500));
            }
        }

        // Merge all batch results
        progressCallback?.('Merging patterns from all batches...');
        const mergedPatterns = this.mergeBatchResults(batchResults);

        // If we had multiple batches, run a consolidation pass to deduplicate and refine
        if (batches.length > 1) {
            progressCallback?.('Consolidating and deduplicating guidelines...');
            const consolidatedPatterns = await this.consolidatePatterns(mergedPatterns, model, token);
            return consolidatedPatterns;
        }

        return mergedPatterns;
    }

    /**
     * Process a single batch of comments
     */
    private async processSingleBatch(
        comments: Array<{ prId: string; author: string; content: string; filePath?: string; isResolved?: boolean }>,
        model: vscode.LanguageModelChat,
        token: vscode.CancellationToken,
        batchNum: number,
        totalBatches: number
    ): Promise<ReturnType<typeof this.createEnhancedPatternResult>> {
        const commentsText = comments.map((c, i) => 
            `[${i + 1}] ${c.author}${c.filePath ? ` on ${c.filePath}` : ''}: "${c.content}"`
        ).join('\n');

        const prompt = `You are an expert code review analyst. Analyze these ${comments.length} code review comments (batch ${batchNum}/${totalBatches}) from a team's PR history and extract comprehensive guidelines.

## REVIEW COMMENTS TO ANALYZE:

${commentsText}

## YOUR TASK:

Extract REUSABLE patterns that should become team guidelines. For each guideline:
1. Create a clear, actionable rule
2. **EXTRACT CONCRETE CODE EXAMPLES directly from the review comments when available** - copy actual code snippets mentioned in comments
3. Mark guidelines as "isMustHave: true" if they are CRITICAL (comments with "always", "never", "must", "required", "blocking", or repeated across multiple comments)

## CATEGORIES TO EXTRACT (each category can have must-have items):

1. **Coding Standards**: Code style, formatting, best practices - mark critical ones as isMustHave
2. **Security Guidelines**: Vulnerabilities, auth, data protection, secrets - mark critical ones as isMustHave
3. **Naming Conventions**: Variable/function/class naming patterns - mark critical ones as isMustHave
4. **Testing Requirements**: Unit tests, coverage, test quality - mark critical ones as isMustHave
5. **Architectural Guidelines**: Design patterns, architecture, code organization - mark critical ones as isMustHave
6. **Performance Guidelines**: Optimization, efficiency, N+1 queries, caching - mark critical ones as isMustHave
7. **Telemetry & Logging**: Logging practices, metrics, tracing - mark critical ones as isMustHave
8. **Code Modularity**: Reusability, dependencies, SOLID principles - mark critical ones as isMustHave
9. **Documentation**: Comments, docs, README, API docs - mark critical ones as isMustHave
10. **Error Handling**: Exception handling, resilience, retry logic - mark critical ones as isMustHave
11. **Other Patterns**: Any other recurring themes

## RESPONSE FORMAT (JSON):

{
    "codingStandards": [
        {"text": "Use early returns to reduce nesting", "example": "// BAD:\\nif (condition) {\\n  doSomething();\\n}\\n// GOOD:\\nif (!condition) return;\\ndoSomething();", "isMustHave": false},
        {"text": "Never use var, always use const or let", "example": "// BAD: var x = 1;\\n// GOOD: const x = 1;", "isMustHave": true}
    ],
    "securityGuidelines": [{"text": "...", "example": "actual code from review", "isMustHave": true/false}],
    "namingConventions": [],
    "testingRequirements": [],
    "architecturalGuidelines": [],
    "performanceGuidelines": [],
    "telemetryGuidelines": [],
    "modularityGuidelines": [],
    "documentationGuidelines": [],
    "errorHandlingGuidelines": [],
    "learnedPatterns": []
}

IMPORTANT:
- Extract ACTUAL CODE from the review comments as examples when reviewers mentioned specific code patterns
- Set "isMustHave": true for critical/blocking guidelines within each category
- Extract 1-3 guidelines per category where patterns exist in THIS BATCH
- Leave category empty [] if no relevant comments
RESPOND ONLY WITH THE JSON OBJECT, no additional text.`;

        try {
            console.log(`[ReviewGuidelines] Processing batch ${batchNum}/${totalBatches} with ${comments.length} comments...`);
            
            const messages = [vscode.LanguageModelChatMessage.User(prompt)];
            const response = await model.sendRequest(messages, {}, token);

            let responseText = '';
            for await (const chunk of response.text) {
                responseText += chunk;
            }

            // Parse JSON from response
            const jsonMatch = responseText.match(/\{[\s\S]*\}/);
            if (jsonMatch) {
                try {
                    const parsed = JSON.parse(jsonMatch[0]);
                    const result = this.normalizePatternResult(parsed);
                    const totalPatterns = Object.values(result).flat().length;
                    console.log(`[ReviewGuidelines] Batch ${batchNum}: extracted ${totalPatterns} patterns`);
                    return result;
                } catch (parseError) {
                    console.error(`[ReviewGuidelines] Batch ${batchNum} JSON parse error:`, parseError);
                }
            } else {
                console.warn(`[ReviewGuidelines] Batch ${batchNum}: No JSON found in response`);
            }
        } catch (error) {
            console.error(`[ReviewGuidelines] Batch ${batchNum} error:`, error);
        }

        return this.createEnhancedPatternResult();
    }

    /**
     * Normalize parsed JSON to our pattern result format
     * Now includes isMustHave flag for each item
     */
    private normalizePatternResult(parsed: any): ReturnType<typeof this.createEnhancedPatternResult> {
        const normalizeItems = (items: any[]): Array<{ text: string; example?: string; isMustHave?: boolean }> => {
            if (!Array.isArray(items)) return [];
            return items.map(item => {
                if (typeof item === 'string') {
                    return { text: item, isMustHave: false };
                }
                return { 
                    text: item.text || String(item), 
                    example: item.example,
                    isMustHave: item.isMustHave === true
                };
            }).filter(item => item.text && item.text.length > 0);
        };

        return {
            codingStandards: normalizeItems(parsed.codingStandards),
            securityGuidelines: normalizeItems(parsed.securityGuidelines),
            namingConventions: normalizeItems(parsed.namingConventions),
            testingRequirements: normalizeItems(parsed.testingRequirements),
            architecturalGuidelines: normalizeItems(parsed.architecturalGuidelines),
            performanceGuidelines: normalizeItems(parsed.performanceGuidelines),
            telemetryGuidelines: normalizeItems(parsed.telemetryGuidelines),
            modularityGuidelines: normalizeItems(parsed.modularityGuidelines),
            documentationGuidelines: normalizeItems(parsed.documentationGuidelines),
            errorHandlingGuidelines: normalizeItems(parsed.errorHandlingGuidelines),
            learnedPatterns: normalizeItems(parsed.learnedPatterns)
        };
    }

    /**
     * Merge results from multiple batches
     */
    private mergeBatchResults(
        batchResults: Array<ReturnType<typeof this.createEnhancedPatternResult>>
    ): ReturnType<typeof this.createEnhancedPatternResult> {
        const merged = this.createEnhancedPatternResult();

        for (const batch of batchResults) {
            merged.codingStandards.push(...batch.codingStandards);
            merged.securityGuidelines.push(...batch.securityGuidelines);
            merged.namingConventions.push(...batch.namingConventions);
            merged.testingRequirements.push(...batch.testingRequirements);
            merged.architecturalGuidelines.push(...batch.architecturalGuidelines);
            merged.performanceGuidelines.push(...batch.performanceGuidelines);
            merged.telemetryGuidelines.push(...batch.telemetryGuidelines);
            merged.modularityGuidelines.push(...batch.modularityGuidelines);
            merged.documentationGuidelines.push(...batch.documentationGuidelines);
            merged.errorHandlingGuidelines.push(...batch.errorHandlingGuidelines);
            merged.learnedPatterns.push(...batch.learnedPatterns);
        }

        const totalPatterns = Object.values(merged).flat().length;
        console.log(`[ReviewGuidelines] Merged ${batchResults.length} batches: ${totalPatterns} total patterns`);

        return merged;
    }

    /**
     * Consolidate and deduplicate patterns from multiple batches using LLM
     * Updated to preserve isMustHave flags within each category
     */
    private async consolidatePatterns(
        patterns: ReturnType<typeof this.createEnhancedPatternResult>,
        model: vscode.LanguageModelChat,
        token: vscode.CancellationToken
    ): Promise<ReturnType<typeof this.createEnhancedPatternResult>> {
        const totalPatterns = Object.values(patterns).flat().length;
        
        // If not many patterns, skip consolidation
        if (totalPatterns <= 20) {
            console.log('[ReviewGuidelines] Few patterns, skipping consolidation');
            return patterns;
        }

        // Build a summary of all patterns for consolidation, including isMustHave info
        const formatCategory = (name: string, items: Array<{ text: string; example?: string; isMustHave?: boolean }>): string => {
            if (items.length === 0) return '';
            return `## ${name}\n${items.map((item, i) => `${i + 1}. ${item.isMustHave ? '[MUST HAVE] ' : ''}${item.text}${item.example ? ` (example: ${item.example.substring(0, 100)}...)` : ''}`).join('\n')}`;
        };

        const patternsSummary = [
            formatCategory('Coding Standards', patterns.codingStandards),
            formatCategory('Security', patterns.securityGuidelines),
            formatCategory('Naming Conventions', patterns.namingConventions),
            formatCategory('Testing', patterns.testingRequirements),
            formatCategory('Architecture', patterns.architecturalGuidelines),
            formatCategory('Performance', patterns.performanceGuidelines),
            formatCategory('Telemetry & Logging', patterns.telemetryGuidelines),
            formatCategory('Code Modularity', patterns.modularityGuidelines),
            formatCategory('Documentation', patterns.documentationGuidelines),
            formatCategory('Error Handling', patterns.errorHandlingGuidelines),
            formatCategory('Other Patterns', patterns.learnedPatterns)
        ].filter(s => s.length > 0).join('\n\n');

        const prompt = `You are consolidating code review guidelines extracted from multiple batches of PR comments.

## RAW PATTERNS (may have duplicates and overlaps - items marked [MUST HAVE] are critical):

${patternsSummary}

## YOUR TASK:

1. **Deduplicate**: Merge similar or overlapping guidelines
2. **Prioritize**: Keep the most important 3-5 guidelines per category
3. **Preserve MUST HAVE**: Keep isMustHave: true for critical guidelines (marked [MUST HAVE] above)
4. **Preserve examples**: Keep the best concrete code examples
5. **Refine**: Make guidelines clear, concise, and actionable

## RESPONSE FORMAT (JSON):

{
    "codingStandards": [
        {"text": "consolidated rule", "example": "code example", "isMustHave": true},
        {"text": "another rule", "example": null, "isMustHave": false}
    ],
    "securityGuidelines": [{"text": "...", "example": "...", "isMustHave": true/false}],
    "namingConventions": [],
    "testingRequirements": [],
    "architecturalGuidelines": [],
    "performanceGuidelines": [],
    "telemetryGuidelines": [],
    "modularityGuidelines": [],
    "documentationGuidelines": [],
    "errorHandlingGuidelines": [],
    "learnedPatterns": []
}

IMPORTANT:
- Keep max 5 guidelines per category
- Preserve isMustHave: true for critical/blocking guidelines
- Keep the best code examples from actual reviews
RESPOND ONLY WITH THE JSON OBJECT, no additional text.`;

        try {
            console.log(`[ReviewGuidelines] Consolidating ${totalPatterns} patterns...`);
            
            const messages = [vscode.LanguageModelChatMessage.User(prompt)];
            const response = await model.sendRequest(messages, {}, token);

            let responseText = '';
            for await (const chunk of response.text) {
                responseText += chunk;
            }

            const jsonMatch = responseText.match(/\{[\s\S]*\}/);
            if (jsonMatch) {
                try {
                    const parsed = JSON.parse(jsonMatch[0]);
                    const result = this.normalizePatternResult(parsed);
                    const consolidatedCount = Object.values(result).flat().length;
                    console.log(`[ReviewGuidelines] Consolidated ${totalPatterns} → ${consolidatedCount} patterns`);
                    return result;
                } catch (parseError) {
                    console.error('[ReviewGuidelines] Consolidation parse error:', parseError);
                }
            }
        } catch (error) {
            console.error('[ReviewGuidelines] Consolidation error:', error);
        }

        // Return original if consolidation fails
        return patterns;
    }

    /**
     * Generate the markdown guidelines file from categorized patterns (enhanced version)
     */
    private generateGuidelinesFromPatterns(
        patterns: ReturnType<typeof ReviewGuidelinesService.prototype.createEnhancedPatternResult>,
        totalComments: number,
        totalPRs: number
    ): string {
        const today = new Date().toISOString().split('T')[0];
        const totalPatterns = Object.values(patterns).flat().length;
        
        // Count must-have items across all categories
        const mustHaveCount = Object.values(patterns).flat().filter(item => item.isMustHave).length;

        /**
         * Format a section with guidelines, examples, and must-have emphasis
         * Must-have items are shown first with special formatting
         */
        const formatSection = (items: Array<{ text: string; example?: string; isMustHave?: boolean }>): string => {
            if (items.length === 0) {
                return '*No patterns identified yet*';
            }

            // Sort: must-have items first
            const sorted = [...items].sort((a, b) => {
                if (a.isMustHave && !b.isMustHave) return -1;
                if (!a.isMustHave && b.isMustHave) return 1;
                return 0;
            });

            return sorted.map(item => {
                let formatted = '';
                
                if (item.isMustHave) {
                    // Must-have items get special emphasis
                    formatted = `- 🚨 **[MUST HAVE]** ${item.text}`;
                } else {
                    formatted = `- ${item.text}`;
                }
                
                if (item.example) {
                    // Add example as a code block
                    const exampleCode = item.example.replace(/\\n/g, '\n');
                    formatted += `\n  \`\`\`\n  ${exampleCode.split('\n').join('\n  ')}\n  \`\`\``;
                }
                
                return formatted;
            }).join('\n\n');
        };

        return `# Code Review Guidelines

> 📚 **Generated by Micy AI Engineer**
> 
> These guidelines were automatically generated by analyzing **${totalComments}** review comments
> from **${totalPRs}** pull requests in this repository.
> 
> Items marked with 🚨 **[MUST HAVE]** are critical and must be strictly followed.
> Micy will continue to update this file with learned patterns from future code reviews.

---

## 🎯 Coding Standards

${formatSection(patterns.codingStandards)}

---

## 🔒 Security Guidelines

${formatSection(patterns.securityGuidelines)}

---

## ⚡ Performance Guidelines

${formatSection(patterns.performanceGuidelines)}

---

## 📊 Telemetry & Logging Guidelines

${formatSection(patterns.telemetryGuidelines)}

---

## 📦 Code Modularity Guidelines

${formatSection(patterns.modularityGuidelines)}

---

## 📝 Naming Conventions

${formatSection(patterns.namingConventions)}

---

## 🧪 Testing Requirements

${formatSection(patterns.testingRequirements)}

---

## 🏗️ Architectural Guidelines

${formatSection(patterns.architecturalGuidelines)}

---

## 📖 Documentation Guidelines

${formatSection(patterns.documentationGuidelines)}

---

## 🛡️ Error Handling Guidelines

${formatSection(patterns.errorHandlingGuidelines)}

---

## 🧠 Learned Patterns

> This section contains additional patterns extracted from your team's code review history.
> These patterns represent common feedback themes that Micy will enforce in future reviews.

<!-- LEARNED_PATTERNS_START -->
${patterns.learnedPatterns.length > 0 
    ? formatSection(patterns.learnedPatterns)
    : '*Patterns from this initial analysis are included in the sections above.*'}
<!-- LEARNED_PATTERNS_END -->

---

## 📊 Review Statistics

| Metric | Value |
|--------|-------|
| Generated On | ${today} |
| PRs Analyzed | ${totalPRs} |
| Comments Analyzed | ${totalComments} |
| Patterns Extracted | ${totalPatterns} |
| Must-Have Rules | ${mustHaveCount} |
| Last Updated | ${today} |
| Reviews Since Generation | 0 |

---

*💡 Tip: Review and customize these guidelines based on your team's specific needs. Items marked 🚨 [MUST HAVE] are critical rules that should block PR approval if violated. Micy will continue learning from future code reviews and update the sections automatically.*
`;
    }

    /**
     * Check if guidelines exist for the current workspace
     */
    hasGuidelines(): boolean {
        if (!this.workspaceFolder) {
            return false;
        }

        for (const relativePath of KNOWN_GUIDELINES_FILES) {
            const fullPath = path.join(this.workspaceFolder, relativePath);
            if (fs.existsSync(fullPath)) {
                return true;
            }
        }
        return false;
    }

    /**
     * Get the path to the guidelines file (if it exists)
     */
    getGuidelinesPath(): string | null {
        return this.guidelinesFilePath;
    }

    /**
     * Clear cached guidelines (useful when file is manually edited)
     */
    clearCache(): void {
        this.cachedGuidelines = null;
        this.guidelinesFilePath = null;
    }

    /**
     * Force refresh guidelines from disk
     */
    async refreshGuidelines(): Promise<ReviewGuidelines> {
        this.clearCache();
        return this.loadGuidelines();
    }
}

/**
 * Singleton instance for the service
 */
let guidelinesServiceInstance: ReviewGuidelinesService | null = null;

/**
 * Get or create the ReviewGuidelinesService instance
 */
export function getReviewGuidelinesService(workspaceFolder?: string): ReviewGuidelinesService {
    if (!guidelinesServiceInstance) {
        guidelinesServiceInstance = new ReviewGuidelinesService(workspaceFolder);
    }
    return guidelinesServiceInstance;
}

/**
 * Create a new ReviewGuidelinesService instance (for testing or fresh starts)
 */
export function createReviewGuidelinesService(workspaceFolder?: string): ReviewGuidelinesService {
    return new ReviewGuidelinesService(workspaceFolder);
}
