/**
 * Semantic Kernel Plugins for Micy Agents
 * 
 * Each plugin contains functions that can be invoked by the orchestrator
 * or called directly. Plugins are organized by capability.
 * 
 * IMPORTANT: These plugins use comprehensive prompts with structured REVIEW_DATA
 * format to ensure comments can be displayed in PR diff views.
 */

import * as vscode from 'vscode';
import { 
    KernelPlugin, 
    kernelFunction,
    KernelFunction,
    Kernel
} from 'semantic-kernel';
import { MicySemanticKernel } from './skKernel';

// Common REVIEW_DATA format instruction - MUST match original performAIReviewWithComments format exactly
const REVIEW_DATA_FORMAT = `
## OUTPUT FORMAT REQUIREMENTS

Present your findings in a readable format with:
1. **Brief Summary** - Overall assessment
2. **Detailed Findings** - For EACH issue, provide:
   - The file and line number
   - Severity (🔴 Critical, 🟡 Warning, or 🔵 Suggestion)
   - Clear explanation of the issue
   - **Suggested code fix** shown in a code block

At the END of your response, append the data block below. Do NOT add any headers like "Machine-Readable Data" or "Structured Data Section" - just include the HTML comment block directly.

USE THIS EXACT FORMAT (copy precisely, no extra headers):

<!-- REVIEW_DATA
[ISSUE]
FILE: path/to/file.ts
LINE: 42
SEVERITY: critical
SFI_PILLAR: Protect Identities and Secrets
SFI_PRINCIPLE: Secure by Default
COMMENT: Description of the issue found
SUGGESTED_CODE: 
private readonly IConfiguration _config;
public MyClass(IConfiguration config) {
    _config = config;
}
var value = _config["SecretKey"];
[/ISSUE]
[ISSUE]
FILE: another/file.cs
LINE: 100
SEVERITY: warning
SFI_PILLAR: NONE
SFI_PRINCIPLE: NONE
COMMENT: Another issue description
SUGGESTED_CODE:
public async Task<Result> ProcessAsync() {
    try {
        return await _service.ExecuteAsync();
    } catch (Exception ex) {
        _logger.LogError(ex, "Processing failed");
        throw;
    }
}
[/ISSUE]
REVIEW_DATA -->

CRITICAL REQUIREMENTS:
- Start with <!-- REVIEW_DATA (exactly as shown)
- End with REVIEW_DATA --> (exactly as shown)  
- Each issue wrapped in [ISSUE] and [/ISSUE] tags
- Use EXACT file paths from the code shown above
- Use ACTUAL line numbers (the numbers before colons in the code)
- ALL fields are required: FILE, LINE, SEVERITY, SFI_PILLAR, SFI_PRINCIPLE, COMMENT, SUGGESTED_CODE
- Use NONE for SFI_PILLAR/SFI_PRINCIPLE if not security-related
- **ALWAYS provide actual working code in SUGGESTED_CODE** - do not just describe what to do
- SUGGESTED_CODE must contain the COMPLETE fixed code snippet, not instructions
- Only use NONE for SUGGESTED_CODE if it's purely a documentation/comment issue with no code change
`;

// SFI reference for security agents - comprehensive mapping
const SFI_REFERENCE = `
**Microsoft Secure Future Initiative (SFI) Mapping:**

For security-related issues, you MUST include the relevant SFI pillar and principle:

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

For EVERY security finding, map it to the appropriate SFI Pillar AND SFI Principle.
`;

// Unit test format instructions
const UNIT_TEST_FORMAT = `
For unit test suggestions, use this EXACT format:

<!-- REVIEW_DATA
[ISSUE]
FILE: <path to the file that needs tests>
LINE: 1
SEVERITY: suggestion
SFI_PILLAR: NONE
SFI_PRINCIPLE: NONE
COMMENT: Missing unit tests for this file. Here are comprehensive tests that should be added.
SUGGESTED_CODE:
// Test file: <suggested test file name, e.g., myFile.test.ts>
import { describe, it, expect, jest } from '@jest/globals';
// ... complete runnable test code with multiple test cases ...
[/ISSUE]
REVIEW_DATA -->

IMPORTANT for tests:
- Write COMPLETE, RUNNABLE unit test code (not just suggestions)
- Use the appropriate testing framework:
  - TypeScript/JavaScript: Jest or Mocha
  - Python: pytest or unittest
  - C#: xUnit or NUnit
  - Java: JUnit
- Include multiple test cases covering:
  - ✅ Happy path scenarios
  - ⚠️ Edge cases (null, empty, boundary values)
  - ❌ Error scenarios
- Provide the FULL test file content that can be directly used
- NEVER just say "add unit tests" - write the actual test code
`;

// Duplicate code format instructions  
const DUPLICATE_CODE_FORMAT = `
For duplicate code findings, use this EXACT format:

<!-- REVIEW_DATA
[ISSUE]
FILE: <path to first file with duplicate>
LINE: <starting line of duplicate>
SEVERITY: warning
SFI_PILLAR: NONE
SFI_PRINCIPLE: NONE
COMMENT: 🔄 DUPLICATE CODE DETECTED: This code block (~X lines) is duplicated in [list other locations with file:line]. This violates the DRY principle and increases maintenance burden. Here's a refactored solution to eliminate the duplication.
SUGGESTED_CODE:
// Shared utility: <suggested utility file name>
<complete refactored code that eliminates duplication>

// Usage in <file1>:
import { sharedFunction } from './shared';
<how to use the shared code>

// Usage in <file2>:
import { sharedFunction } from './shared';
<how to use the shared code>
[/ISSUE]
REVIEW_DATA -->

IMPORTANT for duplicates:
- Identify ALL locations where the duplicate exists (file paths and line numbers)
- Calculate approximate duplication (e.g., "~15 lines duplicated")
- ALWAYS provide a COMPLETE refactored solution:
  - Extract to a shared utility function/method
  - Show the complete shared code
  - Show how to import and use it in each location
- NEVER just say "remove duplicates" - provide the actual refactored code
`;

/**
 * Create the Analyzer Plugin
 * Capabilities: analyze code, bugs, requirements, architecture
 */
export function createAnalyzerPlugin(sk: MicySemanticKernel): KernelPlugin {
    const analyzeBug = kernelFunction(
        async (args: { bugTitle: string; bugDescription: string; stackTrace?: string }, kernel?: Kernel) => {
            const context = sk.buildContext();
            
            const systemPrompt = `You are an expert bug analyst. Analyze the bug thoroughly and provide insights.

${context}

IMPORTANT:
- Do NOT override previous decisions
- Avoid patterns that led to previous errors
- Be specific and provide actionable insights`;

            const userPrompt = `Analyze this bug:

**Title:** ${args.bugTitle}
**Description:** ${args.bugDescription}
${args.stackTrace ? `**Stack Trace:**\n${args.stackTrace}` : ''}

Provide:
1. Root cause analysis
2. Impact assessment
3. Affected components
4. Recommended fix approach`;

            const result = await sk.chat(systemPrompt, userPrompt);
            
            // Log key insights as decisions
            if (result.toLowerCase().includes('root cause')) {
                sk.logDecision('analyzer', `Identified root cause for bug: ${args.bugTitle}`);
            }

            return result;
        },
        {
            name: 'analyzeBug',
            description: 'Analyze a bug to understand its root cause and impact',
            schema: {
                type: 'object',
                properties: {
                    bugTitle: { type: 'string', description: 'Title of the bug' },
                    bugDescription: { type: 'string', description: 'Description of the bug' },
                    stackTrace: { type: 'string', description: 'Stack trace if available' }
                },
                required: ['bugTitle', 'bugDescription']
            } as const
        }
    );

    const analyzeCode = kernelFunction(
        async (args: { code: string; filePath: string; analysisType: string }, kernel?: Kernel) => {
            const context = sk.buildContext();
            
            const systemPrompt = `You are an expert code analyst. Analyze the code thoroughly.

${context}

Provide clear, actionable insights about the code quality, patterns, and potential issues.`;

            const userPrompt = `Analyze this code (${args.analysisType} analysis):

**File:** ${args.filePath}
\`\`\`
${args.code}
\`\`\`

Provide analysis covering:
1. Code quality assessment
2. Potential bugs or issues
3. Security concerns
4. Performance considerations
5. Recommendations`;

            const result = await sk.chat(systemPrompt, userPrompt);
            sk.logDecision('analyzer', `Analyzed code in ${args.filePath}`);
            
            return result;
        },
        {
            name: 'analyzeCode',
            description: 'Analyze code for quality, bugs, security, and performance',
            schema: {
                type: 'object',
                properties: {
                    code: { type: 'string', description: 'Code to analyze' },
                    filePath: { type: 'string', description: 'File path of the code' },
                    analysisType: { type: 'string', description: 'Type of analysis: quality, security, performance' }
                },
                required: ['code', 'filePath', 'analysisType']
            } as const
        }
    );

    return {
        name: 'AnalyzerPlugin',
        description: 'Functions for analyzing code, bugs, and requirements',
        functions: [analyzeBug, analyzeCode]
    };
}

/**
 * Create the Coder Plugin
 * Capabilities: write code, implement fixes, refactor
 */
export function createCoderPlugin(sk: MicySemanticKernel): KernelPlugin {
    const implementFix = kernelFunction(
        async (args: { bugAnalysis: string; targetFile: string; existingCode?: string }, kernel?: Kernel) => {
            const context = sk.buildContext();
            
            const systemPrompt = `You are an expert software developer. Implement a fix based on the analysis.

${context}

IMPORTANT:
- Follow all previous decisions
- Learn from previous errors
- Write clean, well-documented code
- Include error handling`;

            const userPrompt = `Implement a fix based on this analysis:

${args.bugAnalysis}

**Target File:** ${args.targetFile}
${args.existingCode ? `**Existing Code:**\n\`\`\`\n${args.existingCode}\n\`\`\`` : ''}

Provide:
1. The complete code fix
2. Explanation of the changes
3. Any additional considerations`;

            const result = await sk.chat(systemPrompt, userPrompt);
            sk.logDecision('coder', `Implemented fix for ${args.targetFile}`);
            
            return result;
        },
        {
            name: 'implementFix',
            description: 'Implement a code fix based on bug analysis',
            schema: {
                type: 'object',
                properties: {
                    bugAnalysis: { type: 'string', description: 'Analysis of the bug to fix' },
                    targetFile: { type: 'string', description: 'File to apply the fix to' },
                    existingCode: { type: 'string', description: 'Existing code in the file' }
                },
                required: ['bugAnalysis', 'targetFile']
            } as const
        }
    );

    const writeCode = kernelFunction(
        async (args: { task: string; language: string; constraints?: string }, kernel?: Kernel) => {
            const context = sk.buildContext();
            
            const systemPrompt = `You are an expert ${args.language} developer. Write clean, maintainable code.

${context}

Follow best practices and include appropriate comments.`;

            const userPrompt = `Write code to accomplish this task:

**Task:** ${args.task}
**Language:** ${args.language}
${args.constraints ? `**Constraints:** ${args.constraints}` : ''}

Provide:
1. Complete, working code
2. Brief explanation
3. Usage example`;

            const result = await sk.chat(systemPrompt, userPrompt);
            sk.logDecision('coder', `Wrote code for: ${args.task.substring(0, 50)}...`);
            
            return result;
        },
        {
            name: 'writeCode',
            description: 'Write new code for a given task',
            schema: {
                type: 'object',
                properties: {
                    task: { type: 'string', description: 'Task description' },
                    language: { type: 'string', description: 'Programming language' },
                    constraints: { type: 'string', description: 'Any constraints or requirements' }
                },
                required: ['task', 'language']
            } as const
        }
    );

    return {
        name: 'CoderPlugin',
        description: 'Functions for writing and modifying code',
        functions: [implementFix, writeCode]
    };
}

/**
 * Create the Reviewer Plugin
 * Capabilities: review code, provide feedback with structured REVIEW_DATA format
 * 
 * This plugin produces structured output that can be parsed for PR diff view comments
 */
export function createReviewerPlugin(sk: MicySemanticKernel): KernelPlugin {

    const formatPossiblyNumberedContent = (content: string): string => {
        const text = content ?? '';
        const head = text.split('\n').slice(0, 5);
        const alreadyNumbered = head.some(l => /^\d+:\s/.test(l));
        if (alreadyNumbered) {
            return text;
        }
        return text.split('\n').map((line, i) => `${i + 1}: ${line}`).join('\n');
    };
    
    // Bugs & Code Quality Review Agent
    const reviewBugsAndQuality = kernelFunction(
        async (args: {
            files: Array<{ path: string; content: string; changeType: string }>;
            prTitle: string;
            existingComments?: string;
            guidelines?: string;
            // Enhanced context parameters
            prDescription?: string;
            sourceBranch?: string;
            targetBranch?: string;
            prSummary?: string;
            allFilesInPr?: string;
            author?: string;
            prContextSection?: string;
            crossFileContext?: string;
            // Local repository context
            repositoryContext?: string;
        }, kernel?: Kernel) => {
            const memContext = sk.buildContext();

            const filesContext = args.files.map(f => {
                const numberedContent = formatPossiblyNumberedContent(f.content);
                return `### File: ${f.path} (${f.changeType})\n\`\`\`\n${numberedContent}\n\`\`\`\n`;
            }).join('\n');

            // Build guidelines context
            const guidelinesContext = args.guidelines
                ? `\n## 📚 REPOSITORY REVIEW GUIDELINES\nFollow these team-specific guidelines when reviewing:\n\n${args.guidelines}\n`
                : '';

            // Build repository context (for local workspace PRs)
            const repoContext = args.repositoryContext
                ? `\n${args.repositoryContext}\n`
                : '';

            // Use pre-built PR context if provided, otherwise build minimal context
            const prContext = args.prContextSection || (args.prDescription ? `
## 📋 PR CONTEXT & INTENT

**Description:**
${args.prDescription}

**Branch:** ${args.sourceBranch || '?'} → ${args.targetBranch || '?'}

**Author:** ${args.author || 'Unknown'}

${args.prSummary ? `**PR Summary:**\n${args.prSummary}\n` : ''}
` : '');

            // Use pre-built cross-file context if provided
            const crossFileCtx = args.crossFileContext || '';

            const systemPrompt = `You are an expert code reviewer focusing on BUGS, CORRECTNESS, and ENGINEERING QUALITY.

${memContext}
${prContext}
${crossFileCtx}
${guidelinesContext}
${repoContext}

CRITICAL SCOPE RULES:
1) You are ONLY given CHANGED hunks from this PR (with original right-side line numbers).
2) You MUST ONLY produce issues on lines that appear in the provided snippets. Do NOT comment on untouched code.
3) Avoid stylistic noise (formatting, minor naming, personal preference). Only mention style if it directly causes defects, ambiguity, or policy violations.
4) **Review changes IN CONTEXT of the PR's stated goal and intent** - understand WHY the change was made.
5) **Consider cross-file impacts** - if other files in the PR might complete an implementation, note it rather than flagging as incomplete.

Your SPECIFIC responsibilities:
1. **🐛 Bugs & Issues**: Logic errors, runtime issues, null/undefined handling, type mismatches
2. **🎯 Intent Alignment**: Do changes actually accomplish the PR's stated goal?
3. **🧩 Completeness**: Based on PR description, is anything critical missing?
4. **🧠 Correctness & Contracts**: Behavior changes, edge cases, API/contract breaking changes
5. **⚡ Performance**: Clear regressions caused by the change
6. **✅ Reliability**: Error handling, telemetry/logging where needed, defensive coding
7. **🔗 Integration**: Do changes properly integrate with other modified files in the PR?
${args.guidelines ? '\n8. **📚 Team Guidelines**: Ensure code follows the repository-specific guidelines above' : ''}

${args.existingComments ? `\n## ⚠️ EXISTING COMMENTS (Don\'t duplicate):\n${args.existingComments}\n` : ''}

${REVIEW_DATA_FORMAT}

CRITICAL: Include exact file paths and line numbers. Every issue MUST have a [ISSUE]...[/ISSUE] block.`;

            const userPrompt = `Review this PR for BUGS and ENGINEERING QUALITY issues (changed lines only):

**PR Title:** ${args.prTitle}

## Files to Review (with line numbers):
${filesContext}

**Your Task:**
1. Understand the PR's INTENT from the context above
2. Check if changes ACHIEVE that intent correctly
3. Look for bugs, edge cases, and integration issues
4. Identify MISSING pieces (error handling, tests, docs) based on PR description
5. Consider how THIS batch integrates with OTHER changed files

Find meaningful issues introduced by these changes. If something is fine, do not invent problems.

IMPORTANT - For EVERY issue you find:
1. Explain the problem clearly
2. Show the exact file and line number
3. Provide **SUGGESTED_CODE** when you can propose a concrete, safe fix. Otherwise use NONE.

Remember: Include REVIEW_DATA section with [ISSUE] blocks for EACH finding.`;

            const result = await sk.chat(systemPrompt, userPrompt);
            sk.logDecision('bugs-quality-reviewer', `Reviewed ${args.files.length} files for bugs and quality`);

            return result;
        },
        {
            name: 'reviewBugsAndQuality',
            description: 'Review code for bugs, logic errors, and code quality issues',
            schema: {
                type: 'object',
                properties: {
                    files: { type: 'array', description: 'Files to review' },
                    prTitle: { type: 'string', description: 'PR title' },
                    existingComments: { type: 'string', description: 'Existing comments to avoid' },
                    guidelines: { type: 'string', description: 'Repository review guidelines' },
                    prDescription: { type: 'string', description: 'PR description' },
                    sourceBranch: { type: 'string', description: 'Source branch name' },
                    targetBranch: { type: 'string', description: 'Target branch name' },
                    prSummary: { type: 'string', description: 'AI-generated PR summary' },
                    allFilesInPr: { type: 'string', description: 'JSON stringified list of all files in PR' },
                    author: { type: 'string', description: 'PR author' },
                    prContextSection: { type: 'string', description: 'Pre-built PR context section' },
                    crossFileContext: { type: 'string', description: 'Pre-built cross-file context' },
                    repositoryContext: { type: 'string', description: 'Local repository context for grounded reviews' }
                },
                required: ['files', 'prTitle']
            } as const
        }
    );

    // Security Review Agent with SFI mapping
    const reviewSecurity = kernelFunction(
        async (args: {
            files: Array<{ path: string; content: string; changeType: string }>;
            prTitle: string;
            existingComments?: string;
            guidelines?: string;
            // Enhanced context parameters
            prDescription?: string;
            sourceBranch?: string;
            targetBranch?: string;
            prSummary?: string;
            allFilesInPr?: string;
            author?: string;
            prContextSection?: string;
            crossFileContext?: string;
            // Local repository context
            repositoryContext?: string;
        }, kernel?: Kernel) => {
            const memContext = sk.buildContext();

            const filesContext = args.files.map(f => {
                const numberedContent = formatPossiblyNumberedContent(f.content);
                return `### File: ${f.path} (${f.changeType})\n\`\`\`\n${numberedContent}\n\`\`\`\n`;
            }).join('\n');

            // Build guidelines context for security
            const guidelinesContext = args.guidelines
                ? `\n## 📚 REPOSITORY SECURITY GUIDELINES\nFollow these team-specific security guidelines:\n\n${args.guidelines}\n`
                : '';

            // Build repository context (for local workspace PRs)
            const repoContext = args.repositoryContext
                ? `\n${args.repositoryContext}\n`
                : '';

            // Use pre-built PR context if provided
            const prContext = args.prContextSection || (args.prDescription ? `
## 📋 PR CONTEXT & INTENT

**Description:**
${args.prDescription}

**Branch:** ${args.sourceBranch || '?'} → ${args.targetBranch || '?'}
${(args.targetBranch || '').toLowerCase().includes('main') || (args.targetBranch || '').toLowerCase().includes('release') ? '\n⚠️ **HIGH-STAKES BRANCH**: Extra security scrutiny required for production-bound code.\n' : ''}

${args.prSummary ? `**PR Summary:**\n${args.prSummary}\n` : ''}
` : '');

            // Use pre-built cross-file context if provided
            const crossFileCtx = args.crossFileContext || '';

            const systemPrompt = `You are a SECURITY EXPERT reviewing ONLY the CHANGED hunks of a PR for vulnerabilities with Microsoft SFI mapping.

${memContext}
${prContext}
${crossFileCtx}
${guidelinesContext}
${repoContext}

CRITICAL SCOPE RULES:
1) You are ONLY given CHANGED hunks from this PR (with original right-side line numbers).
2) You MUST ONLY produce issues on lines that appear in the provided snippets.
3) Avoid policy-irrelevant style comments. Focus on real security impact.
4) **Consider the PR's intent** - security review should be proportional to the change type.
5) **For auth/security-related PRs** - apply extra scrutiny as these are high-risk changes.
6) **Use local repository context** if provided to understand authentication/authorization patterns already in use.

Your SPECIFIC responsibilities - Security Review with SFI Mapping:
1. **🔒 SQL Injection** - Unsanitized inputs in database queries
2. **🔒 XSS (Cross-Site Scripting)** - Unescaped user input in HTML/JS
3. **🔒 Hardcoded Secrets** - API keys, passwords, tokens in code
4. **🔒 Authentication Issues** - Weak auth, missing validation, token exposure
5. **🔒 Authorization Flaws** - Missing access controls, privilege escalation
6. **🔒 Insecure Dependencies** - Known vulnerable packages
7. **🔒 Data Exposure** - Sensitive data in logs, responses, or errors
8. **🔗 Cross-File Security** - Check if security controls span multiple files in this PR

${SFI_REFERENCE}

${args.existingComments ? `\n## ⚠️ EXISTING COMMENTS (Don't duplicate):\n${args.existingComments}\n` : ''}

For EVERY security issue, you MUST:
1. Identify the exact file and line number
2. Map to the appropriate SFI Pillar
3. Map to the appropriate SFI Principle
4. Provide the secure code fix

${REVIEW_DATA_FORMAT}

For security issues, ALWAYS fill in SFI_PILLAR and SFI_PRINCIPLE (never use NONE for security findings).`;

            const userPrompt = `SECURITY REVIEW for PR: ${args.prTitle}

## Files to Review (with line numbers):
${filesContext}

**Your Task:**
1. Understand the PR's INTENT and identify security-sensitive changes
2. Apply EXTRA scrutiny if this is an auth/security-related PR
3. Consider if security controls span MULTIPLE files in this PR
4. Find ALL security vulnerabilities and map each to Microsoft SFI pillars/principles

IMPORTANT - For EVERY security issue you find:
1. Explain the vulnerability and its potential impact
2. Map to SFI Pillar and Principle
3. **ALWAYS provide the SECURE FIXED CODE in SUGGESTED_CODE** - not just advice!
   - Show the complete secure code implementation
   - Include parameterized queries, proper encoding, config-based secrets, etc.
   - The code should be copy-paste ready when possible

Do NOT just say "use parameterized queries" - show the actual parameterized query code!
Do NOT just say "move to config" - show the actual IConfiguration injection code!

Remember: Include REVIEW_DATA section with [ISSUE] blocks for EACH security finding.
Security issues should have severity "critical" or "warning".`;

            const result = await sk.chat(systemPrompt, userPrompt);

            if (result.toLowerCase().includes('critical') || result.toLowerCase().includes('vulnerability')) {
                sk.logError('security-reviewer', `Security vulnerabilities found in PR`);
            }

            sk.logDecision('security-reviewer', `Security review complete for ${args.files.length} files`);

            return result;
        },
        {
            name: 'reviewSecurity',
            description: 'Security-focused review with Microsoft SFI pillar mapping',
            schema: {
                type: 'object',
                properties: {
                    files: { type: 'array', description: 'Files to review' },
                    prTitle: { type: 'string', description: 'PR title' },
                    existingComments: { type: 'string', description: 'Existing comments to avoid' },
                    guidelines: { type: 'string', description: 'Repository security guidelines' },
                    prDescription: { type: 'string', description: 'PR description' },
                    sourceBranch: { type: 'string', description: 'Source branch name' },
                    targetBranch: { type: 'string', description: 'Target branch name' },
                    prSummary: { type: 'string', description: 'AI-generated PR summary' },
                    allFilesInPr: { type: 'string', description: 'JSON stringified list of all files in PR' },
                    author: { type: 'string', description: 'PR author' },
                    prContextSection: { type: 'string', description: 'Pre-built PR context section' },
                    crossFileContext: { type: 'string', description: 'Pre-built cross-file context' },
                    repositoryContext: { type: 'string', description: 'Local repository context for grounded reviews' }
                },
                required: ['files', 'prTitle']
            } as const
        }
    );

    // Unit Test Suggestion Agent
    const suggestUnitTests = kernelFunction(
        async (args: {
            files: Array<{ path: string; content: string; changeType: string }>;
            prTitle: string;
            guidelines?: string;
            // Enhanced context parameters
            prDescription?: string;
            sourceBranch?: string;
            targetBranch?: string;
            allFilesInPr?: string;
            prContextSection?: string;
            crossFileContext?: string;
            // Local repository context
            repositoryContext?: string;
        }, kernel?: Kernel) => {
            const memContext = sk.buildContext();

            const filesContext = args.files.map(f => {
                const numberedContent = formatPossiblyNumberedContent(f.content);
                return `### File: ${f.path} (${f.changeType})\n\`\`\`\n${numberedContent}\n\`\`\`\n`;
            }).join('\n');

            // Detect language from file extensions
            const getTestFramework = (path: string): string => {
                if (path.endsWith('.ts') || path.endsWith('.tsx')) return 'Jest (TypeScript)';
                if (path.endsWith('.js') || path.endsWith('.jsx')) return 'Jest (JavaScript)';
                if (path.endsWith('.py')) return 'pytest (Python)';
                if (path.endsWith('.cs')) return 'xUnit (C#)';
                if (path.endsWith('.java')) return 'JUnit (Java)';
                return 'Jest';
            };

            const frameworks = [...new Set(args.files.map(f => getTestFramework(f.path)))].join(', ');

            // Determine test type based on PR context
            const getTestGuidanceForPR = (title: string, description?: string, branch?: string): string => {
                const t = title.toLowerCase();
                const d = (description || '').toLowerCase();
                const b = (branch || '').toLowerCase();

                const guidance: string[] = [];

                if (t.includes('fix') || t.includes('bug') || b.includes('fix') || b.includes('hotfix')) {
                    guidance.push('🐛 **BUG FIX PR**: Generate REGRESSION TEST that reproduces the bug scenario');
                    guidance.push('   - Test should fail before the fix, pass after');
                    guidance.push('   - Include edge cases that could cause similar bugs');
                }
                if (t.includes('feature') || t.includes('add') || b.includes('feature')) {
                    guidance.push('✨ **FEATURE PR**: Generate COMPREHENSIVE tests for new functionality');
                    guidance.push('   - Happy path for all new features');
                    guidance.push('   - Error handling and validation');
                    guidance.push('   - Integration with existing code');
                }
                if (t.includes('api') || d.includes('endpoint') || d.includes('controller')) {
                    guidance.push('🔌 **API CHANGE**: Generate API CONTRACT tests');
                    guidance.push('   - Request/response validation');
                    guidance.push('   - Error response formats');
                    guidance.push('   - Authentication/authorization scenarios');
                }
                if (t.includes('auth') || d.includes('authentication') || d.includes('login')) {
                    guidance.push('🔒 **AUTH CHANGE**: Generate SECURITY-FOCUSED tests');
                    guidance.push('   - Valid/invalid credentials');
                    guidance.push('   - Token expiration and refresh');
                    guidance.push('   - Permission denial scenarios');
                }
                if (t.includes('refactor')) {
                    guidance.push('🔄 **REFACTOR PR**: Ensure existing behavior is preserved');
                    guidance.push('   - Tests should match pre-refactor behavior exactly');
                    guidance.push('   - Add snapshot tests if applicable');
                }

                return guidance.length > 0 ? guidance.join('\n') : 'Standard unit tests covering happy path, edge cases, and errors';
            };

            const testGuidance = getTestGuidanceForPR(args.prTitle, args.prDescription, args.sourceBranch);

            // Use pre-built PR context if provided
            const prContext = args.prContextSection || (args.prDescription ? `
## 📋 PR CONTEXT

**Description:**
${args.prDescription}

**Branch:** ${args.sourceBranch || '?'} → ${args.targetBranch || '?'}
` : '');

            // Use pre-built cross-file context if provided
            const crossFileCtx = args.crossFileContext || '';

            // Build repository context (for local workspace PRs)
            const repoContext = args.repositoryContext
                ? `\n${args.repositoryContext}\n`
                : '';

            const systemPrompt = `You are a TESTING EXPERT. Your job is to write COMPLETE, RUNNABLE unit tests.

${memContext}
${prContext}
${crossFileCtx}
${repoContext}

CRITICAL SCOPE RULES:
1) You are ONLY given CHANGED hunks from this PR (with original right-side line numbers).
2) Propose tests that validate the behavior introduced/modified by these changes. Do not invent unrelated tests.
3) **Generate tests appropriate for the PR TYPE** - see guidance below.

## 🎯 CONTEXT-AWARE TEST GUIDANCE FOR THIS PR

${testGuidance}

MISSING TESTS EMPHASIS:
- If the PR changes production code, actively look for gaps and suggest missing unit tests for the new/changed behavior.
- Only focus on improving existing test files if the PR primarily changes tests or the missing coverage is clearly in those tests.

Your SPECIFIC responsibilities - Generate Unit Tests:
1. Identify functions/methods that lack test coverage
2. Write COMPLETE test files (not just suggestions)
3. Use the appropriate testing framework: ${frameworks}
4. Include test cases APPROPRIATE FOR THE PR TYPE:
   - ✅ Happy path scenarios
   - ⚠️ Edge cases (null, empty, boundary values)
   - ❌ Error scenarios
   - 🔄 Async handling if applicable
   - 🐛 Regression tests for bug fixes
   - 🔒 Security tests for auth changes
5. Include proper mocking for dependencies
6. Follow testing best practices (Arrange-Act-Assert)

IMPORTANT: Write ACTUAL test code, not just "add tests for X".

${REVIEW_DATA_FORMAT}

For test suggestions, use this format:
FILE: <path to the file that needs tests>
LINE: 1
SEVERITY: suggestion
COMMENT: Missing unit tests for [function/class]. Here are comprehensive tests.
SUGGESTED_CODE:
// Test file: <filename>.test.ts (or .spec.ts, _test.py, etc.)
<complete runnable test code>`;

            const userPrompt = `Generate UNIT TESTS for PR: ${args.prTitle}

## Files to Analyze (with line numbers):
${filesContext}

**Your Task:**
1. Understand the PR's INTENT from the context above
2. Generate tests APPROPRIATE for the PR type (bug fix → regression test, feature → comprehensive tests, etc.)
3. For each file that needs tests:
   - Identify testable functions/methods/classes
   - Write COMPLETE, RUNNABLE test code
   - Include scenarios relevant to the PR's purpose

DO NOT just say "add tests" - write the actual test code!
Include REVIEW_DATA section with [ISSUE] blocks containing full test code in SUGGESTED_CODE.`;

            const result = await sk.chat(systemPrompt, userPrompt);
            sk.logDecision('test-suggester', `Generated test suggestions for ${args.files.length} files`);

            return result;
        },
        {
            name: 'suggestUnitTests',
            description: 'Generate complete, runnable unit tests for code',
            schema: {
                type: 'object',
                properties: {
                    files: { type: 'array', description: 'Files to generate tests for' },
                    prTitle: { type: 'string', description: 'PR title' },
                    guidelines: { type: 'string', description: 'Repository testing guidelines' },
                    prDescription: { type: 'string', description: 'PR description' },
                    sourceBranch: { type: 'string', description: 'Source branch name' },
                    targetBranch: { type: 'string', description: 'Target branch name' },
                    allFilesInPr: { type: 'string', description: 'JSON stringified list of all files in PR' },
                    prContextSection: { type: 'string', description: 'Pre-built PR context section' },
                    crossFileContext: { type: 'string', description: 'Pre-built cross-file context' },
                    repositoryContext: { type: 'string', description: 'Local repository context for grounded reviews' }
                },
                required: ['files', 'prTitle']
            } as const
        }
    );

    // Duplicate Code Detection Agent
    const detectDuplicates = kernelFunction(
        async (args: {
            files: Array<{ path: string; content: string; changeType: string }>;
            prTitle: string;
            guidelines?: string;
            // Enhanced context parameters
            prDescription?: string;
            sourceBranch?: string;
            targetBranch?: string;
            allFilesInPr?: string;
            prContextSection?: string;
            crossFileContext?: string;
            // Local repository context
            repositoryContext?: string;
        }, kernel?: Kernel) => {
            const memContext = sk.buildContext();

            const filesContext = args.files.map(f => {
                const numberedContent = formatPossiblyNumberedContent(f.content);
                return `### File: ${f.path} (${f.changeType})\n\`\`\`\n${numberedContent}\n\`\`\`\n`;
            }).join('\n');

            // Use pre-built PR context if provided
            const prContext = args.prContextSection || (args.prDescription ? `
## 📋 PR CONTEXT

**Description:**
${args.prDescription}

**Branch:** ${args.sourceBranch || '?'} → ${args.targetBranch || '?'}
` : '');

            // Use pre-built cross-file context if provided
            const crossFileCtx = args.crossFileContext || '';

            // Build repository context (for local workspace PRs)
            const repoContext = args.repositoryContext
                ? `\n${args.repositoryContext}\n`
                : '';

            // Adjust DRY analysis based on PR type
            const getDryGuidance = (title: string, description?: string, branch?: string): string => {
                const t = title.toLowerCase();
                const d = (description || '').toLowerCase();
                const b = (branch || '').toLowerCase();

                if (t.includes('hotfix') || b.includes('hotfix')) {
                    return '⚠️ **HOTFIX PR**: Be conservative with refactoring suggestions. Only flag duplicates that directly impact the fix.';
                }
                if (t.includes('refactor')) {
                    return '✅ **REFACTOR PR**: Ideal opportunity for DRY improvements. Be thorough in identifying duplicates.';
                }
                if (t.includes('feature') || b.includes('feature')) {
                    return '📋 **FEATURE PR**: Look for duplicates between new code and existing patterns in the PR.';
                }
                return 'Standard DRY analysis - flag significant duplications that impact maintainability.';
            };

            const dryGuidance = getDryGuidance(args.prTitle, args.prDescription, args.sourceBranch);

            const systemPrompt = `You are a CODE DUPLICATION EXPERT. Your job is to find duplicate code and provide refactored solutions.

${memContext}
${prContext}
${crossFileCtx}
${repoContext}

## 🎯 DRY ANALYSIS GUIDANCE FOR THIS PR

${dryGuidance}

CRITICAL SCOPE RULES:
1) You are ONLY given CHANGED hunks from this PR (with original right-side line numbers).
2) Only flag duplicates that are visible in the provided snippets (do not speculate about unseen code).
3) Avoid refactor churn: only recommend refactors if it clearly improves maintainability for this PR.
4) **Consider PR context** - for hotfixes, be conservative; for refactors, be thorough.
5) **Check cross-file patterns** - if multiple files in this PR have similar code, flag it.

Your SPECIFIC responsibilities - Duplicate Code Detection:
1. **Within-File Duplicates**: Repeated code blocks in the same file
2. **Cross-File Duplicates**: Similar code across different files in this PR
3. **Near Duplicates**: Almost identical code with minor variations (different variable names, slight logic changes)
4. **Pattern Violations**: New code that duplicates existing patterns from other files in the PR

For EACH duplicate found:
1. Identify ALL locations (file paths and line numbers)
2. Calculate approximate lines duplicated
3. Provide a COMPLETE refactored solution:
   - Extract to shared utility function/method
   - Create base class or mixin if appropriate
   - Show the new shared code
   - Show how to use it in each location

IMPORTANT: Don't just say "remove duplicates" - provide the actual refactored code!

${REVIEW_DATA_FORMAT}

For duplicate code, use this format:
FILE: <path to first file with duplicate>
LINE: <starting line of duplicate>
SEVERITY: warning
COMMENT: 🔄 DUPLICATE CODE DETECTED: This code block (~X lines) is duplicated in [list locations]. Violates DRY principle.
SUGGESTED_CODE:
// Shared utility: <suggested utility file name>
<complete refactored shared code>

// Usage in <file1>:
<how to use the shared code>

// Usage in <file2>:
<how to use the shared code>`;

            const userPrompt = `DUPLICATE CODE DETECTION for PR: ${args.prTitle}

## Files to Analyze (with line numbers):
${filesContext}

**Your Task:**
1. Understand the PR's context and apply appropriate DRY rigor
2. For hotfixes/urgent changes - be conservative, only flag critical duplicates
3. For feature/refactor PRs - be thorough in identifying patterns

Find ALL code duplications:
1. Within-file duplicates
2. Cross-file duplicates (especially between files in this PR)
3. Near-duplicates (similar with minor variations)

IMPORTANT - For EACH duplicate you find:
1. List all locations where the duplicate exists
2. State approximate lines duplicated
3. **ALWAYS provide COMPLETE REFACTORED CODE in SUGGESTED_CODE**:
   - Create a shared utility function/method
   - Show the FULL implementation of the shared code
   - Show exactly how to call it from each original location
   - The code should be copy-paste ready

Do NOT just say "extract to shared method" - write the actual shared method!
Do NOT just say "create utility class" - write the actual utility class code!

Include REVIEW_DATA section with [ISSUE] blocks containing full refactored code in SUGGESTED_CODE.`;

            const result = await sk.chat(systemPrompt, userPrompt);
            sk.logDecision('duplicate-detector', `Analyzed ${args.files.length} files for duplicates`);

            return result;
        },
        {
            name: 'detectDuplicates',
            description: 'Detect duplicate code and provide DRY refactoring solutions',
            schema: {
                type: 'object',
                properties: {
                    files: { type: 'array', description: 'Files to analyze' },
                    prTitle: { type: 'string', description: 'PR title' },
                    guidelines: { type: 'string', description: 'Repository guidelines' },
                    prDescription: { type: 'string', description: 'PR description' },
                    sourceBranch: { type: 'string', description: 'Source branch name' },
                    targetBranch: { type: 'string', description: 'Target branch name' },
                    allFilesInPr: { type: 'string', description: 'JSON stringified list of all files in PR' },
                    prContextSection: { type: 'string', description: 'Pre-built PR context section' },
                    crossFileContext: { type: 'string', description: 'Pre-built cross-file context' },
                    repositoryContext: { type: 'string', description: 'Local repository context for grounded reviews' }
                },
                required: ['files', 'prTitle']
            } as const
        }
    );

    // Legacy single-file review (for bug command compatibility)
    const reviewCode = kernelFunction(
        async (args: { code: string; filePath: string; context?: string }, kernel?: Kernel) => {
            const memContext = sk.buildContext();
            
            const numberedCode = formatPossiblyNumberedContent(args.code);
            
            const systemPrompt = `You are an expert code reviewer. Review thoroughly and provide structured feedback.

${memContext}

${REVIEW_DATA_FORMAT}`;

            const userPrompt = `Review this code:

**File:** ${args.filePath}
\`\`\`
${numberedCode}
\`\`\`

${args.context ? `**Context:** ${args.context}` : ''}

Find issues and include REVIEW_DATA section with [ISSUE] blocks.`;

            const result = await sk.chat(systemPrompt, userPrompt);
            sk.logDecision('reviewer', `Reviewed ${args.filePath}`);
            
            return result;
        },
        {
            name: 'reviewCode',
            description: 'Review single file for all issues',
            schema: {
                type: 'object',
                properties: {
                    code: { type: 'string', description: 'Code to review' },
                    filePath: { type: 'string', description: 'File path' },
                    context: { type: 'string', description: 'Additional context' }
                },
                required: ['code', 'filePath']
            } as const
        }
    );

    return {
        name: 'ReviewerPlugin',
        description: 'Functions for comprehensive code review with structured output',
        functions: [reviewBugsAndQuality, reviewSecurity, suggestUnitTests, detectDuplicates, reviewCode]
    };
}

/**
 * Create the Planner Plugin
 * Capabilities: create action plans, break down tasks
 */
export function createPlannerPlugin(sk: MicySemanticKernel): KernelPlugin {
    const createPlan = kernelFunction(
        async (args: { task: string; constraints?: string }, kernel?: Kernel) => {
            const context = sk.buildContext();
            
            const systemPrompt = `You are an expert technical project planner. Create clear, actionable plans.

${context}

IMPORTANT:
- Incorporate all previous decisions
- Design the plan to avoid previous errors
- Be specific and detailed
- Include time estimates where possible`;

            const userPrompt = `Create an action plan for this task:

**Task:** ${args.task}
${args.constraints ? `**Constraints:** ${args.constraints}` : ''}

Provide a plan with:
## Overview
Brief summary of the approach

## Prerequisites
What needs to be in place before starting

## Step-by-Step Plan
### Step 1: [Title]
- **What:** Detailed description
- **Why:** Reasoning
- **How:** Specific instructions
- **Time Estimate:** Estimate

### Step 2: ...

## Risk Assessment
| Risk | Impact | Mitigation |
|------|--------|------------|

## Success Criteria
How to know the task is complete`;

            const result = await sk.chat(systemPrompt, userPrompt);
            sk.logDecision('planner', `Created plan for: ${args.task.substring(0, 50)}...`);
            
            return result;
        },
        {
            name: 'createPlan',
            description: 'Create a detailed action plan for a task',
            schema: {
                type: 'object',
                properties: {
                    task: { type: 'string', description: 'Task to plan' },
                    constraints: { type: 'string', description: 'Any constraints or requirements' }
                },
                required: ['task']
            } as const
        }
    );

    const decomposeTask = kernelFunction(
        async (args: { task: string; maxSubtasks?: number }, kernel?: Kernel) => {
            const context = sk.buildContext();
            const maxTasks = args.maxSubtasks || 7;
            
            const systemPrompt = `You are a task decomposition expert. Break down complex tasks into smaller, actionable subtasks.

${context}

Available capabilities for subtasks:
- analyze: Analyze code, requirements, bugs
- code: Write or modify code
- review: Review code changes
- plan: Create detailed plans

Output format (JSON array):
[
  {
    "title": "Brief task title",
    "description": "What needs to be done",
    "capability": "analyze|code|review|plan",
    "priority": "high|medium|low"
  }
]`;

            const userPrompt = `Decompose this task into ${maxTasks} or fewer subtasks:

**Task:** ${args.task}

Return ONLY a valid JSON array.`;

            const result = await sk.chat(systemPrompt, userPrompt);
            sk.logDecision('planner', `Decomposed task into subtasks: ${args.task.substring(0, 50)}...`);
            
            return result;
        },
        {
            name: 'decomposeTask',
            description: 'Break down a complex task into smaller subtasks',
            schema: {
                type: 'object',
                properties: {
                    task: { type: 'string', description: 'Task to decompose' },
                    maxSubtasks: { type: 'number', description: 'Maximum number of subtasks' }
                },
                required: ['task']
            } as const
        }
    );

    return {
        name: 'PlannerPlugin',
        description: 'Functions for planning and task decomposition',
        functions: [createPlan, decomposeTask]
    };
}

/**
 * Create all plugins and register them with the kernel
 */
export function registerAllPlugins(sk: MicySemanticKernel): void {
    sk.addPlugin(createAnalyzerPlugin(sk));
    sk.addPlugin(createCoderPlugin(sk));
    sk.addPlugin(createReviewerPlugin(sk));
    sk.addPlugin(createPlannerPlugin(sk));
}
