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
 * A guideline item with optional example
 */
export interface GuidelineItem {
    /** The guideline text */
    text: string;
    /** Optional concrete code example */
    example?: string;
    /** Severity: critical (must follow), warning (should follow), suggestion */
    severity?: 'critical' | 'warning' | 'suggestion';
}

/**
 * Structure for parsed guidelines
 */
export interface ReviewGuidelines {
    /** Raw markdown content of the guidelines file */
    rawContent: string;
    
    // === MUST HAVE GUIDELINES (Critical - Strictly Enforced) ===
    /** Critical guidelines that must always be followed */
    mustHaveGuidelines: GuidelineItem[];
    
    // === CORE CATEGORIES ===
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
                    
                    const bulletContent = trimmed.substring(1).trim();
                    if (bulletContent && !bulletContent.startsWith('<!--') && !bulletContent.startsWith('*No patterns')) {
                        currentItem = { text: bulletContent };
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
         * Extract must-have guidelines (special format with ### headers)
         */
        const extractMustHaveGuidelines = (): GuidelineItem[] => {
            const startMarker = '<!-- MUST_HAVE_START -->';
            const endMarker = '<!-- MUST_HAVE_END -->';
            const startIdx = content.indexOf(startMarker);
            const endIdx = content.indexOf(endMarker);
            
            if (startIdx === -1 || endIdx === -1 || startIdx >= endIdx) {
                // Fall back to extracting from section header
                return extractSection('MUST HAVE');
            }

            const section = content.substring(startIdx + startMarker.length, endIdx);
            const items: GuidelineItem[] = [];
            
            // Parse ### headers as individual must-have rules
            const ruleRegex = /###\s*\d+\.\s*🚫?\s*(.+?)(?=###|\n\n\*\*Example|\n\n---|\n*$)/gs;
            const exampleRegex = /\*\*Example:\*\*\n```[\s\S]*?```/g;
            
            let ruleMatch;
            while ((ruleMatch = ruleRegex.exec(section)) !== null) {
                const text = ruleMatch[1].trim();
                if (text && !text.startsWith('*No')) {
                    items.push({ text });
                }
            }
            
            // Also extract simple bullet points
            const lines = section.split('\n');
            for (const line of lines) {
                const trimmed = line.trim();
                if ((trimmed.startsWith('-') || trimmed.startsWith('*')) && !trimmed.startsWith('*No')) {
                    const bulletContent = trimmed.substring(1).trim();
                    if (bulletContent && !items.find(i => i.text === bulletContent)) {
                        items.push({ text: bulletContent });
                    }
                }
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
            // Must-have guidelines
            mustHaveGuidelines: extractMustHaveGuidelines(),
            // Core categories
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
     * Enhanced version with all categories and must-have emphasis
     */
    getGuidelinesForPrompt(): string {
        if (!this.cachedGuidelines) {
            return '';
        }

        const sections: string[] = [];

        // Helper to format guideline items
        const formatItems = (items: GuidelineItem[]): string => {
            return items.map(item => {
                let line = `- ${item.text}`;
                if (item.example) {
                    line += ` (Example: ${item.example.replace(/\\n/g, ' ')})`;
                }
                return line;
            }).join('\n');
        };

        // MUST HAVE guidelines - emphasized at the top
        if (this.cachedGuidelines.mustHaveGuidelines.length > 0) {
            sections.push(`🚨 **MUST HAVE (Critical - Strictly Enforced):**\n${formatItems(this.cachedGuidelines.mustHaveGuidelines)}`);
        }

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

        // Group comments by type/category using LLM
        const categorizedPatterns = await this.categorizeCommentsWithLLM(
            prComments,
            model,
            token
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
     * Enhanced pattern result with examples and severity
     */
    private createEnhancedPatternResult() {
        return {
            mustHaveGuidelines: [] as Array<{ text: string; example?: string }>,
            codingStandards: [] as Array<{ text: string; example?: string }>,
            securityGuidelines: [] as Array<{ text: string; example?: string }>,
            namingConventions: [] as Array<{ text: string; example?: string }>,
            testingRequirements: [] as Array<{ text: string; example?: string }>,
            architecturalGuidelines: [] as Array<{ text: string; example?: string }>,
            performanceGuidelines: [] as Array<{ text: string; example?: string }>,
            telemetryGuidelines: [] as Array<{ text: string; example?: string }>,
            modularityGuidelines: [] as Array<{ text: string; example?: string }>,
            documentationGuidelines: [] as Array<{ text: string; example?: string }>,
            errorHandlingGuidelines: [] as Array<{ text: string; example?: string }>,
            learnedPatterns: [] as Array<{ text: string; example?: string }>
        };
    }

    /**
     * Use LLM to categorize and extract patterns from PR comments
     * Enhanced version with more categories, examples, and must-have detection
     */
    private async categorizeCommentsWithLLM(
        comments: Array<{ prId: string; author: string; content: string; filePath?: string; isResolved?: boolean }>,
        model: vscode.LanguageModelChat,
        token: vscode.CancellationToken
    ): Promise<ReturnType<typeof ReviewGuidelinesService.prototype.createEnhancedPatternResult>> {
        // Sample comments if there are too many (to stay within context limits)
        const maxComments = 150;
        const sampledComments = comments.length > maxComments 
            ? comments.sort(() => Math.random() - 0.5).slice(0, maxComments)
            : comments;

        const commentsText = sampledComments.map((c, i) => 
            `[${i + 1}] ${c.author}${c.filePath ? ` on ${c.filePath}` : ''}: "${c.content}"`
        ).join('\n');

        const prompt = `You are an expert code review analyst. Analyze these ${sampledComments.length} code review comments from the team's PR history and extract comprehensive guidelines.

## REVIEW COMMENTS TO ANALYZE:

${commentsText}

## YOUR TASK:

Extract REUSABLE patterns that should become team guidelines. For each guideline:
1. Create a clear, actionable rule
2. Provide a concrete code example when possible
3. Identify MUST-HAVE guidelines (critical issues that appeared frequently or were emphasized strongly)

## CATEGORIES TO EXTRACT:

1. **MUST HAVE Guidelines** (Critical - for comments showing blocking issues, repeated mistakes, or strong emphasis like "always", "never", "must", "required")
2. **Coding Standards**: Code style, formatting, best practices
3. **Security Guidelines**: Vulnerabilities, auth, data protection, secrets
4. **Naming Conventions**: Variable/function/class naming patterns
5. **Testing Requirements**: Unit tests, coverage, test quality
6. **Architectural Guidelines**: Design patterns, architecture, code organization
7. **Performance Guidelines**: Optimization, efficiency, resource usage, N+1 queries, caching
8. **Telemetry & Logging**: Logging practices, metrics, tracing, observability
9. **Code Modularity**: Reusability, dependencies, coupling, SOLID principles
10. **Documentation**: Comments, docs, README, API documentation
11. **Error Handling**: Exception handling, resilience, retry logic, cleanup
12. **Other Patterns**: Any other recurring themes

## RESPONSE FORMAT (JSON):

{
    "mustHaveGuidelines": [
        {"text": "Never commit hardcoded credentials", "example": "// BAD: const apiKey = 'sk-xxx'\\n// GOOD: const apiKey = process.env.API_KEY"}
    ],
    "codingStandards": [
        {"text": "Use early returns to reduce nesting", "example": "// Instead of nested if-else, return early for invalid cases"}
    ],
    "securityGuidelines": [{"text": "...", "example": "..."}],
    "namingConventions": [{"text": "...", "example": "..."}],
    "testingRequirements": [{"text": "...", "example": "..."}],
    "architecturalGuidelines": [{"text": "...", "example": "..."}],
    "performanceGuidelines": [{"text": "...", "example": "..."}],
    "telemetryGuidelines": [{"text": "...", "example": "..."}],
    "modularityGuidelines": [{"text": "...", "example": "..."}],
    "documentationGuidelines": [{"text": "...", "example": "..."}],
    "errorHandlingGuidelines": [{"text": "...", "example": "..."}],
    "learnedPatterns": [{"text": "...", "example": "..."}]
}

Extract 2-5 guidelines per category where patterns exist. Leave category empty [] if no relevant comments.
Include concrete code examples when the comment suggests a specific pattern.
RESPOND ONLY WITH THE JSON OBJECT, no additional text.`;

        try {
            console.log(`[ReviewGuidelines] Sending ${sampledComments.length} comments to LLM for enhanced pattern analysis...`);
            
            const messages = [vscode.LanguageModelChatMessage.User(prompt)];
            const response = await model.sendRequest(messages, {}, token);

            let responseText = '';
            for await (const chunk of response.text) {
                responseText += chunk;
            }

            console.log(`[ReviewGuidelines] LLM response length: ${responseText.length} chars`);
            console.log(`[ReviewGuidelines] LLM response preview: ${responseText.substring(0, 500)}...`);

            // Parse JSON from response - try to find the JSON object
            const jsonMatch = responseText.match(/\{[\s\S]*\}/);
            if (jsonMatch) {
                try {
                    const parsed = JSON.parse(jsonMatch[0]);
                    
                    // Helper to normalize array items to {text, example} format
                    const normalizeItems = (items: any[]): Array<{ text: string; example?: string }> => {
                        if (!Array.isArray(items)) return [];
                        return items.map(item => {
                            if (typeof item === 'string') {
                                return { text: item };
                            }
                            return { text: item.text || String(item), example: item.example };
                        });
                    };

                    const result = {
                        mustHaveGuidelines: normalizeItems(parsed.mustHaveGuidelines),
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
                    
                    const totalPatterns = Object.values(result).flat().length;
                    console.log(`[ReviewGuidelines] Successfully extracted ${totalPatterns} patterns (including ${result.mustHaveGuidelines.length} must-have rules)`);
                    return result;
                } catch (parseError) {
                    console.error('[ReviewGuidelines] JSON parse error:', parseError);
                    console.error('[ReviewGuidelines] Attempted to parse:', jsonMatch[0].substring(0, 500));
                }
            } else {
                console.warn('[ReviewGuidelines] No JSON object found in response');
                console.warn('[ReviewGuidelines] Full response:', responseText);
            }
        } catch (error) {
            console.error('[ReviewGuidelines] Error during LLM request:', error);
            // Show user-visible error
            vscode.window.showWarningMessage(`Pattern extraction encountered an issue: ${error instanceof Error ? error.message : 'Unknown error'}`);
        }

        // Return empty categories if parsing fails
        console.warn('[ReviewGuidelines] Returning empty patterns due to parsing failure');
        return this.createEnhancedPatternResult();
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
        const mustHaveCount = patterns.mustHaveGuidelines.length;

        /**
         * Format a section with guidelines and optional examples
         */
        const formatSection = (items: Array<{ text: string; example?: string }>): string => {
            if (items.length === 0) {
                return '*No patterns identified yet*';
            }
            return items.map(item => {
                let formatted = `- ${item.text}`;
                if (item.example) {
                    // Add example as a code block
                    formatted += `\n  \`\`\`\n  ${item.example.replace(/\\n/g, '\n  ')}\n  \`\`\``;
                }
                return formatted;
            }).join('\n\n');
        };

        /**
         * Format must-have guidelines with extra emphasis
         */
        const formatMustHave = (items: Array<{ text: string; example?: string }>): string => {
            if (items.length === 0) {
                return '*No critical guidelines defined yet. Add must-have rules here or let Micy learn them from reviews.*';
            }
            return items.map((item, index) => {
                let formatted = `### ${index + 1}. 🚫 ${item.text}`;
                if (item.example) {
                    formatted += `\n\n**Example:**\n\`\`\`\n${item.example.replace(/\\n/g, '\n')}\n\`\`\``;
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
> Micy will continue to update this file with learned patterns from future code reviews.

---

## 🚨 MUST HAVE Guidelines (Critical - Strictly Enforced)

> ⚠️ These guidelines are **mandatory** and must be followed in every code review.
> Violations of these guidelines should block PR approval.

<!-- MUST_HAVE_START -->
${formatMustHave(patterns.mustHaveGuidelines)}
<!-- MUST_HAVE_END -->

---

## 🎯 Coding Standards

${formatSection(patterns.codingStandards)}

## 🔒 Security Guidelines

${formatSection(patterns.securityGuidelines)}

## ⚡ Performance Guidelines

${formatSection(patterns.performanceGuidelines)}

## 📊 Telemetry & Logging Guidelines

${formatSection(patterns.telemetryGuidelines)}

## 📦 Code Modularity Guidelines

${formatSection(patterns.modularityGuidelines)}

## 📝 Naming Conventions

${formatSection(patterns.namingConventions)}

## 🧪 Testing Requirements

${formatSection(patterns.testingRequirements)}

## 🏗️ Architectural Guidelines

${formatSection(patterns.architecturalGuidelines)}

## 📖 Documentation Guidelines

${formatSection(patterns.documentationGuidelines)}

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

*💡 Tip: Review and customize these guidelines based on your team's specific needs. Micy will continue learning from future code reviews and update the "Learned Patterns" section automatically.*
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
