/**
 * Repository Context Service
 *
 * Provides local repository context when reviewing PRs from the current workspace.
 * This enables more grounded code reviews by understanding:
 * - Related files and their relationships
 * - Existing patterns and conventions
 * - Interface definitions and contracts
 * - Architecture and code organization
 */

import * as vscode from 'vscode';
import * as path from 'path';
import * as fs from 'fs';

/**
 * Context gathered from the local repository
 */
export interface RepositoryContext {
    /** Whether the PR is from the current workspace repository */
    isLocalRepo: boolean;
    /** Repository name */
    repoName?: string;
    /** Related files found in the workspace */
    relatedFiles: RelatedFile[];
    /** Interface/type definitions relevant to changed files */
    interfaces: InterfaceDefinition[];
    /** Detected patterns and conventions */
    patterns: CodePattern[];
    /** Architecture summary */
    architectureSummary?: string;
    /** Dependencies and imports context */
    dependencyContext: DependencyInfo[];
}

/**
 * Related file from the local repository
 */
export interface RelatedFile {
    /** File path relative to workspace */
    path: string;
    /** How this file relates to the PR (imports, imported-by, same-directory, test-file, etc.) */
    relationship: 'imports' | 'imported-by' | 'same-directory' | 'test-file' | 'interface' | 'base-class' | 'config';
    /** Relevant content snippet (limited) */
    snippet?: string;
    /** Why this file is relevant */
    relevanceReason: string;
}

/**
 * Interface or type definition
 */
export interface InterfaceDefinition {
    /** Name of the interface/type/class */
    name: string;
    /** File where it's defined */
    filePath: string;
    /** The definition code */
    definition: string;
    /** Type: interface, type, class, enum */
    kind: 'interface' | 'type' | 'class' | 'enum' | 'abstract-class';
}

/**
 * Code pattern detected in the repository
 */
export interface CodePattern {
    /** Pattern name */
    name: string;
    /** Description of the pattern */
    description: string;
    /** Example file demonstrating the pattern */
    exampleFile?: string;
}

/**
 * Dependency information
 */
export interface DependencyInfo {
    /** File that has the dependency */
    file: string;
    /** What it imports/depends on */
    imports: string[];
    /** What imports this file */
    importedBy: string[];
}

/**
 * Service for gathering repository context for code reviews
 */
export class RepositoryContextService {
    private workspaceFolder: string | undefined;
    private cachedRepoInfo: { repoName: string; remoteUrl: string } | null = null;

    constructor(workspaceFolder?: string) {
        this.workspaceFolder = workspaceFolder || vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
    }

    /**
     * Check if a PR is from the current workspace repository
     */
    async isPRFromCurrentWorkspace(prRepoName: string, prOrganization?: string, prProject?: string): Promise<boolean> {
        const repoInfo = await this.getCurrentRepoInfo();
        if (!repoInfo) {
            return false;
        }

        // Compare repository names (case-insensitive)
        const localRepoName = repoInfo.repoName.toLowerCase();
        const prRepoNameLower = prRepoName.toLowerCase();

        // Direct name match
        if (localRepoName === prRepoNameLower) {
            return true;
        }

        // Check if the remote URL contains the PR's org/project/repo combination
        const remoteUrlLower = repoInfo.remoteUrl.toLowerCase();
        if (prOrganization && prProject) {
            const expectedPath = `/${prProject.toLowerCase()}/_git/${prRepoNameLower}`;
            if (remoteUrlLower.includes(expectedPath)) {
                return true;
            }
        }

        return false;
    }

    /**
     * Get information about the current workspace's git repository
     */
    async getCurrentRepoInfo(): Promise<{ repoName: string; remoteUrl: string } | null> {
        if (this.cachedRepoInfo) {
            return this.cachedRepoInfo;
        }

        if (!this.workspaceFolder) {
            return null;
        }

        try {
            const { exec } = require('child_process');
            const execPromise = (cmd: string, cwd: string): Promise<string> => {
                return new Promise((resolve, reject) => {
                    exec(cmd, { cwd, encoding: 'utf8' }, (error: Error | null, stdout: string) => {
                        if (error) {
                            reject(error);
                        } else {
                            resolve(stdout?.trim() || '');
                        }
                    });
                });
            };

            // Get the remote URL
            const remoteUrl = await execPromise('git remote get-url origin', this.workspaceFolder);

            if (!remoteUrl) {
                return null;
            }

            // Parse the URL to get repo name
            let repoName: string | undefined;

            if (remoteUrl.includes('/_git/')) {
                // HTTPS format: https://dev.azure.com/org/project/_git/reponame
                const match = remoteUrl.match(/\/_git\/([^\/\?]+)/);
                repoName = match?.[1];
            } else if (remoteUrl.includes(':v3/')) {
                // SSH format: git@ssh.dev.azure.com:v3/org/project/reponame
                const parts = remoteUrl.split('/');
                repoName = parts[parts.length - 1]?.replace('.git', '');
            } else if (remoteUrl.includes('visualstudio.com')) {
                // Old VSTS format
                const match = remoteUrl.match(/\/([^\/]+)\/?$/);
                repoName = match?.[1]?.replace('.git', '');
            }

            if (repoName) {
                this.cachedRepoInfo = { repoName, remoteUrl };
                return this.cachedRepoInfo;
            }

            return null;
        } catch (error) {
            console.warn('Could not detect repo from workspace:', error);
            return null;
        }
    }

    /**
     * Gather repository context for a set of changed files
     */
    async gatherContext(changedFilePaths: string[]): Promise<RepositoryContext> {
        const context: RepositoryContext = {
            isLocalRepo: true,
            relatedFiles: [],
            interfaces: [],
            patterns: [],
            dependencyContext: []
        };

        if (!this.workspaceFolder) {
            context.isLocalRepo = false;
            return context;
        }

        const repoInfo = await this.getCurrentRepoInfo();
        context.repoName = repoInfo?.repoName;

        // Gather context for each changed file
        for (const filePath of changedFilePaths.slice(0, 10)) { // Limit to avoid too much context
            await this.gatherFileContext(filePath, context);
        }

        // Deduplicate related files
        const seenPaths = new Set<string>();
        context.relatedFiles = context.relatedFiles.filter(rf => {
            if (seenPaths.has(rf.path)) return false;
            seenPaths.add(rf.path);
            return true;
        }).slice(0, 15); // Limit to 15 related files

        // Deduplicate interfaces
        const seenInterfaces = new Set<string>();
        context.interfaces = context.interfaces.filter(iface => {
            const key = `${iface.filePath}:${iface.name}`;
            if (seenInterfaces.has(key)) return false;
            seenInterfaces.add(key);
            return true;
        }).slice(0, 10); // Limit to 10 interfaces

        // Detect patterns
        context.patterns = await this.detectPatterns(changedFilePaths);

        return context;
    }

    /**
     * Gather context for a specific file
     */
    private async gatherFileContext(filePath: string, context: RepositoryContext): Promise<void> {
        if (!this.workspaceFolder) return;

        // Normalize the path (remove leading slash if present)
        const normalizedPath = filePath.startsWith('/') ? filePath.substring(1) : filePath;
        const absolutePath = path.join(this.workspaceFolder, normalizedPath);
        const dirPath = path.dirname(absolutePath);

        // 1. Find related files in the same directory
        try {
            if (fs.existsSync(dirPath)) {
                const siblings = fs.readdirSync(dirPath);
                const ext = path.extname(filePath);

                for (const sibling of siblings.slice(0, 5)) {
                    const siblingPath = path.join(dirPath, sibling);
                    const relativePath = path.relative(this.workspaceFolder, siblingPath);

                    if (sibling !== path.basename(filePath) && fs.statSync(siblingPath).isFile()) {
                        // Check for test files
                        if (sibling.includes('.test.') || sibling.includes('.spec.') || sibling.includes('_test.')) {
                            context.relatedFiles.push({
                                path: relativePath,
                                relationship: 'test-file',
                                relevanceReason: 'Test file for code in this directory'
                            });
                        }
                        // Check for interface files
                        else if (sibling.toLowerCase().includes('interface') || sibling.toLowerCase().includes('types') || sibling.endsWith('.d.ts')) {
                            const content = await this.readFileSnippet(siblingPath, 50);
                            context.relatedFiles.push({
                                path: relativePath,
                                relationship: 'interface',
                                snippet: content,
                                relevanceReason: 'Interface/type definitions used by changed code'
                            });
                            // Extract interfaces
                            await this.extractInterfaces(siblingPath, relativePath, context);
                        }
                        // Same directory files with same extension
                        else if (path.extname(sibling) === ext) {
                            context.relatedFiles.push({
                                path: relativePath,
                                relationship: 'same-directory',
                                relevanceReason: 'Related code in the same module/directory'
                            });
                        }
                    }
                }
            }
        } catch (error) {
            // Ignore errors reading directories
        }

        // 2. Find imports/dependencies from the changed file
        if (fs.existsSync(absolutePath)) {
            await this.analyzeImports(absolutePath, normalizedPath, context);
        }

        // 3. Look for configuration files
        await this.findConfigFiles(normalizedPath, context);
    }

    /**
     * Analyze imports in a file and find related files
     */
    private async analyzeImports(absolutePath: string, relativePath: string, context: RepositoryContext): Promise<void> {
        if (!this.workspaceFolder) return;

        try {
            const content = fs.readFileSync(absolutePath, 'utf-8');
            const imports: string[] = [];

            // TypeScript/JavaScript imports
            const tsImportRegex = /import\s+(?:(?:\{[^}]+\}|\*\s+as\s+\w+|\w+)\s+from\s+)?['"]([^'"]+)['"]/g;
            let match;
            while ((match = tsImportRegex.exec(content)) !== null) {
                imports.push(match[1]);
            }

            // C# using statements
            const csUsingRegex = /using\s+([\w.]+);/g;
            while ((match = csUsingRegex.exec(content)) !== null) {
                imports.push(match[1]);
            }

            // Python imports
            const pyImportRegex = /^(?:from\s+([\w.]+)\s+import|import\s+([\w.]+))/gm;
            while ((match = pyImportRegex.exec(content)) !== null) {
                imports.push(match[1] || match[2]);
            }

            // Store dependency info
            const depInfo: DependencyInfo = {
                file: relativePath,
                imports: imports.filter(i => i.startsWith('.') || !i.includes('/')), // Local imports
                importedBy: []
            };
            context.dependencyContext.push(depInfo);

            // Resolve relative imports to actual files
            const dirPath = path.dirname(absolutePath);
            for (const imp of imports) {
                if (imp.startsWith('.')) {
                    // Relative import
                    const possiblePaths = [
                        path.join(dirPath, imp),
                        path.join(dirPath, imp + '.ts'),
                        path.join(dirPath, imp + '.tsx'),
                        path.join(dirPath, imp + '.js'),
                        path.join(dirPath, imp, 'index.ts'),
                        path.join(dirPath, imp, 'index.js')
                    ];

                    for (const possiblePath of possiblePaths) {
                        if (fs.existsSync(possiblePath) && fs.statSync(possiblePath).isFile()) {
                            const importedRelPath = path.relative(this.workspaceFolder, possiblePath);

                            // Check if it contains interfaces
                            const importedContent = await this.readFileSnippet(possiblePath, 100);
                            const hasInterfaces = /\b(interface|type|abstract\s+class)\s+\w+/.test(importedContent || '');

                            context.relatedFiles.push({
                                path: importedRelPath,
                                relationship: hasInterfaces ? 'interface' : 'imports',
                                snippet: hasInterfaces ? importedContent : undefined,
                                relevanceReason: hasInterfaces
                                    ? 'Defines interfaces/types used by the changed code'
                                    : 'Imported by the changed file'
                            });

                            if (hasInterfaces) {
                                await this.extractInterfaces(possiblePath, importedRelPath, context);
                            }
                            break;
                        }
                    }
                }
            }
        } catch (error) {
            // Ignore errors analyzing imports
        }
    }

    /**
     * Extract interface/type definitions from a file
     */
    private async extractInterfaces(absolutePath: string, relativePath: string, context: RepositoryContext): Promise<void> {
        try {
            const content = fs.readFileSync(absolutePath, 'utf-8');

            // TypeScript interfaces
            const interfaceRegex = /export\s+(interface|type|abstract\s+class|class|enum)\s+(\w+)(?:<[^>]+>)?\s*(?:extends\s+[^{]+)?{[^}]*}/gs;
            let match;
            while ((match = interfaceRegex.exec(content)) !== null) {
                const kind = match[1].includes('interface') ? 'interface'
                    : match[1].includes('type') ? 'type'
                    : match[1].includes('abstract') ? 'abstract-class'
                    : match[1].includes('enum') ? 'enum'
                    : 'class';

                context.interfaces.push({
                    name: match[2],
                    filePath: relativePath,
                    definition: match[0].substring(0, 500), // Limit definition length
                    kind: kind as InterfaceDefinition['kind']
                });
            }

            // C# interfaces and classes
            const csInterfaceRegex = /public\s+(interface|abstract\s+class|class)\s+(\w+)(?:<[^>]+>)?[^{]*{[^}]*}/gs;
            while ((match = csInterfaceRegex.exec(content)) !== null) {
                const kind = match[1].includes('interface') ? 'interface'
                    : match[1].includes('abstract') ? 'abstract-class'
                    : 'class';

                context.interfaces.push({
                    name: match[2],
                    filePath: relativePath,
                    definition: match[0].substring(0, 500),
                    kind: kind as InterfaceDefinition['kind']
                });
            }
        } catch (error) {
            // Ignore errors extracting interfaces
        }
    }

    /**
     * Find configuration files relevant to the changed code
     */
    private async findConfigFiles(filePath: string, context: RepositoryContext): Promise<void> {
        if (!this.workspaceFolder) return;

        const configFiles = [
            'tsconfig.json',
            'package.json',
            '.eslintrc.json',
            '.eslintrc.js',
            'jest.config.js',
            'jest.config.ts',
            'appsettings.json',
            'appsettings.Development.json',
            'web.config',
            'Startup.cs',
            'Program.cs'
        ];

        const dirPath = path.dirname(path.join(this.workspaceFolder, filePath));
        let currentDir = dirPath;

        // Walk up to find config files
        while (currentDir.startsWith(this.workspaceFolder)) {
            for (const configFile of configFiles) {
                const configPath = path.join(currentDir, configFile);
                if (fs.existsSync(configPath)) {
                    const relativePath = path.relative(this.workspaceFolder, configPath);

                    // Check if already added
                    if (!context.relatedFiles.some(rf => rf.path === relativePath)) {
                        context.relatedFiles.push({
                            path: relativePath,
                            relationship: 'config',
                            relevanceReason: `Configuration file affecting the changed code`
                        });
                    }
                }
            }

            const parentDir = path.dirname(currentDir);
            if (parentDir === currentDir) break;
            currentDir = parentDir;
        }
    }

    /**
     * Detect code patterns in the repository
     */
    private async detectPatterns(changedFilePaths: string[]): Promise<CodePattern[]> {
        const patterns: CodePattern[] = [];

        if (!this.workspaceFolder) return patterns;

        // Check for common patterns based on file structure
        const hasControllers = changedFilePaths.some(p => p.toLowerCase().includes('controller'));
        const hasServices = changedFilePaths.some(p => p.toLowerCase().includes('service'));
        const hasRepositories = changedFilePaths.some(p => p.toLowerCase().includes('repository') || p.toLowerCase().includes('dal'));
        const hasModels = changedFilePaths.some(p => p.toLowerCase().includes('model') || p.toLowerCase().includes('entity'));
        const hasDtos = changedFilePaths.some(p => p.toLowerCase().includes('dto'));

        if (hasControllers && hasServices) {
            patterns.push({
                name: 'Controller-Service Pattern',
                description: 'Controllers delegate business logic to services. Ensure controllers only handle HTTP concerns (routing, validation, response formatting) while services contain business logic.'
            });
        }

        if (hasServices && hasRepositories) {
            patterns.push({
                name: 'Service-Repository Pattern',
                description: 'Services use repositories for data access. Services should not directly access databases; repositories handle all data persistence.'
            });
        }

        if (hasModels && hasDtos) {
            patterns.push({
                name: 'Model-DTO Separation',
                description: 'Domain models are separate from DTOs. Ensure proper mapping between domain models and DTOs; do not expose internal models directly.'
            });
        }

        // Check for dependency injection pattern
        const hasDI = await this.checkForPattern(
            /constructor\s*\([^)]*(?:private|readonly)[^)]+\)/,
            changedFilePaths
        );
        if (hasDI) {
            patterns.push({
                name: 'Dependency Injection',
                description: 'Dependencies are injected via constructors. New dependencies should follow this pattern; avoid creating instances directly (new Xyz()).'
            });
        }

        // Check for async/await pattern
        const hasAsync = await this.checkForPattern(
            /async\s+\w+\s*\([^)]*\)\s*(?::\s*Promise)?/,
            changedFilePaths
        );
        if (hasAsync) {
            patterns.push({
                name: 'Async/Await Pattern',
                description: 'Asynchronous operations use async/await. Ensure proper error handling with try/catch and avoid mixing callbacks with async/await.'
            });
        }

        return patterns;
    }

    /**
     * Check if a pattern exists in the changed files
     */
    private async checkForPattern(regex: RegExp, filePaths: string[]): Promise<boolean> {
        if (!this.workspaceFolder) return false;

        for (const filePath of filePaths.slice(0, 5)) {
            const normalizedPath = filePath.startsWith('/') ? filePath.substring(1) : filePath;
            const absolutePath = path.join(this.workspaceFolder, normalizedPath);

            if (fs.existsSync(absolutePath)) {
                try {
                    const content = fs.readFileSync(absolutePath, 'utf-8');
                    if (regex.test(content)) {
                        return true;
                    }
                } catch {
                    // Ignore read errors
                }
            }
        }
        return false;
    }

    /**
     * Read a snippet from a file
     */
    private async readFileSnippet(absolutePath: string, maxLines: number): Promise<string | undefined> {
        try {
            const content = fs.readFileSync(absolutePath, 'utf-8');
            const lines = content.split('\n').slice(0, maxLines);
            return lines.join('\n');
        } catch {
            return undefined;
        }
    }

    /**
     * Format repository context for inclusion in review prompts
     */
    formatContextForPrompt(context: RepositoryContext): string {
        if (!context.isLocalRepo) {
            return '';
        }

        const sections: string[] = [];

        sections.push(`## 📂 LOCAL REPOSITORY CONTEXT\n`);
        sections.push(`> This PR is from the **current workspace repository**. Using local context for grounded review.\n`);

        // Related files
        if (context.relatedFiles.length > 0) {
            sections.push(`\n### 🔗 Related Files in Repository\n`);
            for (const rf of context.relatedFiles) {
                const icon = rf.relationship === 'test-file' ? '🧪'
                    : rf.relationship === 'interface' ? '📋'
                    : rf.relationship === 'imports' ? '📥'
                    : rf.relationship === 'config' ? '⚙️'
                    : '📄';
                sections.push(`- ${icon} \`${rf.path}\` - ${rf.relevanceReason}`);
            }
        }

        // Interfaces
        if (context.interfaces.length > 0) {
            sections.push(`\n### 📋 Relevant Interface/Type Definitions\n`);
            sections.push(`> These interfaces are used by or related to the changed code:\n`);
            for (const iface of context.interfaces) {
                sections.push(`\n**${iface.kind}** \`${iface.name}\` (from \`${iface.filePath}\`):`);
                sections.push('```typescript');
                sections.push(iface.definition);
                sections.push('```');
            }
        }

        // Patterns
        if (context.patterns.length > 0) {
            sections.push(`\n### 🎯 Detected Code Patterns\n`);
            sections.push(`> The codebase follows these patterns - ensure changes align with them:\n`);
            for (const pattern of context.patterns) {
                sections.push(`- **${pattern.name}**: ${pattern.description}`);
            }
        }

        // Review guidance based on context
        sections.push(`\n### ⚠️ CONTEXT-AWARE REVIEW GUIDANCE\n`);
        sections.push(`Use the above local repository context to:`);
        sections.push(`1. **Verify interface compliance** - Ensure changes properly implement the interfaces defined above`);
        sections.push(`2. **Follow established patterns** - Changes should follow the same patterns used in related files`);
        sections.push(`3. **Check integration points** - Verify changes work correctly with related files`);
        sections.push(`4. **Maintain consistency** - Code style and structure should match the existing codebase`);

        return sections.join('\n');
    }

    /**
     * Clear cached repository info
     */
    clearCache(): void {
        this.cachedRepoInfo = null;
    }
}

// Singleton instance
let repositoryContextServiceInstance: RepositoryContextService | null = null;

/**
 * Get or create the RepositoryContextService instance
 */
export function getRepositoryContextService(workspaceFolder?: string): RepositoryContextService {
    if (!repositoryContextServiceInstance) {
        repositoryContextServiceInstance = new RepositoryContextService(workspaceFolder);
    }
    return repositoryContextServiceInstance;
}

/**
 * Create a new RepositoryContextService instance
 */
export function createRepositoryContextService(workspaceFolder?: string): RepositoryContextService {
    return new RepositoryContextService(workspaceFolder);
}
