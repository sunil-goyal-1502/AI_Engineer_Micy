/**
 * Semantic Kernel Plugins for Micy Agents
 * 
 * Each plugin contains functions that can be invoked by the orchestrator
 * or called directly. Plugins are organized by capability.
 */

import * as vscode from 'vscode';
import { 
    KernelPlugin, 
    kernelFunction,
    KernelFunction,
    Kernel
} from 'semantic-kernel';
import { MicySemanticKernel } from './skKernel';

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
 * Capabilities: review code, provide feedback
 */
export function createReviewerPlugin(sk: MicySemanticKernel): KernelPlugin {
    const reviewCode = kernelFunction(
        async (args: { code: string; filePath: string; context?: string }, kernel?: Kernel) => {
            const memContext = sk.buildContext();
            
            const systemPrompt = `You are an expert code reviewer with years of experience. Review the code thoroughly.

${memContext}

IMPORTANT:
- Check for bugs, security issues, performance problems
- Verify the code follows previous decisions
- Categorize issues by severity: Critical, High, Medium, Low
- Be constructive and specific`;

            const userPrompt = `Review this code:

**File:** ${args.filePath}
\`\`\`
${args.code}
\`\`\`

${args.context ? `**Context:** ${args.context}` : ''}

Provide:
## Summary
Brief overall assessment

## Issues Found
### Critical
- List critical issues

### High  
- List high priority issues

### Medium
- List medium priority issues

## Suggestions
- Improvement suggestions

## Verdict
APPROVE / REQUEST_CHANGES / NEEDS_DISCUSSION`;

            const result = await sk.chat(systemPrompt, userPrompt);
            
            // Log critical issues as errors to prevent repetition
            if (result.toLowerCase().includes('critical')) {
                sk.logError('reviewer', `Critical issues found in ${args.filePath}`);
            }
            
            sk.logDecision('reviewer', `Reviewed code in ${args.filePath}`);
            
            return result;
        },
        {
            name: 'reviewCode',
            description: 'Review code for quality, bugs, and best practices',
            schema: {
                type: 'object',
                properties: {
                    code: { type: 'string', description: 'Code to review' },
                    filePath: { type: 'string', description: 'File path of the code' },
                    context: { type: 'string', description: 'Additional context about the changes' }
                },
                required: ['code', 'filePath']
            } as const
        }
    );

    // PR Review function - Reviews multiple files with security focus
    const reviewPRFiles = kernelFunction(
        async (args: { 
            files: Array<{ path: string; content: string; changeType: string }>;
            prTitle: string;
            prDescription?: string;
            existingComments?: string;
        }, kernel?: Kernel) => {
            const memContext = sk.buildContext();
            
            const filesContext = args.files.map(f => {
                const numberedContent = f.content.split('\n')
                    .map((line, i) => `${i + 1}: ${line}`)
                    .join('\n');
                return `### File: ${f.path} (${f.changeType})\n\`\`\`\n${numberedContent}\n\`\`\`\n`;
            }).join('\n');
            
            const systemPrompt = `You are an experienced senior engineer conducting a thorough PR code review.

${memContext}

Focus on:
1. **Security Issues** - SQL injection, XSS, hardcoded secrets, auth problems
2. **Bugs** - Logic errors, null handling, edge cases
3. **Performance** - N+1 queries, unnecessary loops, memory leaks
4. **Code Quality** - Naming, readability, duplication
5. **Best Practices** - Error handling, logging, type safety

For each issue, provide:
- File and line number
- Severity (Critical/Warning/Suggestion)
- Clear explanation
- Suggested fix with code`;

            const userPrompt = `Review this Pull Request:

**Title:** ${args.prTitle}
**Description:** ${args.prDescription || 'No description'}

${args.existingComments ? `## Existing Comments (Don't duplicate):\n${args.existingComments}\n` : ''}

## Files Changed:
${filesContext}

Provide a comprehensive review with specific line-by-line feedback.`;

            const result = await sk.chat(systemPrompt, userPrompt);
            sk.logDecision('reviewer', `Reviewed PR: ${args.prTitle}`);
            
            return result;
        },
        {
            name: 'reviewPRFiles',
            description: 'Review multiple files in a PR for quality, security, and best practices',
            schema: {
                type: 'object',
                properties: {
                    files: { 
                        type: 'array', 
                        description: 'Files to review with path, content, and changeType',
                        items: {
                            type: 'object',
                            properties: {
                                path: { type: 'string' },
                                content: { type: 'string' },
                                changeType: { type: 'string' }
                            }
                        }
                    },
                    prTitle: { type: 'string', description: 'PR title' },
                    prDescription: { type: 'string', description: 'PR description' },
                    existingComments: { type: 'string', description: 'Existing comments to avoid duplicates' }
                },
                required: ['files', 'prTitle']
            } as const
        }
    );

    // Security-focused review
    const reviewSecurity = kernelFunction(
        async (args: { code: string; filePath: string }, kernel?: Kernel) => {
            const memContext = sk.buildContext();
            
            const systemPrompt = `You are a security expert reviewing code for vulnerabilities.

${memContext}

Focus on Microsoft Secure Future Initiative (SFI) pillars:
1. **Protect Identities and Secrets** - Hardcoded credentials, token exposure
2. **Protect Tenants and Isolate Production** - Access controls, tenant isolation
3. **Protect Networks** - TLS/SSL, exposed endpoints
4. **Protect Engineering Systems** - Supply chain, dependencies
5. **Monitor and Detect Threats** - Logging, audit trails
6. **Accelerate Response** - Incident response readiness

For each finding, map to the relevant SFI pillar and principle.`;

            const userPrompt = `Security review for: ${args.filePath}

\`\`\`
${args.code}
\`\`\`

Identify all security vulnerabilities and map them to SFI pillars.`;

            const result = await sk.chat(systemPrompt, userPrompt);
            
            if (result.toLowerCase().includes('critical') || result.toLowerCase().includes('vulnerability')) {
                sk.logError('security-reviewer', `Security issues in ${args.filePath}`);
            }
            
            sk.logDecision('security-reviewer', `Security review complete for ${args.filePath}`);
            
            return result;
        },
        {
            name: 'reviewSecurity',
            description: 'Security-focused code review with SFI mapping',
            schema: {
                type: 'object',
                properties: {
                    code: { type: 'string', description: 'Code to review' },
                    filePath: { type: 'string', description: 'File path' }
                },
                required: ['code', 'filePath']
            } as const
        }
    );

    // Generate unit tests for code
    const suggestTests = kernelFunction(
        async (args: { code: string; filePath: string; language: string }, kernel?: Kernel) => {
            const memContext = sk.buildContext();
            
            const systemPrompt = `You are a testing expert. Generate comprehensive unit tests.

${memContext}

Use the appropriate testing framework:
- TypeScript/JavaScript: Jest
- Python: pytest
- C#: xUnit
- Java: JUnit

Include:
1. Happy path tests
2. Edge cases (null, empty, boundary)
3. Error scenarios
4. Mocks for dependencies`;

            const userPrompt = `Generate unit tests for:

**File:** ${args.filePath}
**Language:** ${args.language}

\`\`\`
${args.code}
\`\`\`

Provide complete, runnable test code.`;

            const result = await sk.chat(systemPrompt, userPrompt);
            sk.logDecision('test-generator', `Generated tests for ${args.filePath}`);
            
            return result;
        },
        {
            name: 'suggestTests',
            description: 'Generate unit tests for code',
            schema: {
                type: 'object',
                properties: {
                    code: { type: 'string', description: 'Code to test' },
                    filePath: { type: 'string', description: 'File path' },
                    language: { type: 'string', description: 'Programming language' }
                },
                required: ['code', 'filePath', 'language']
            } as const
        }
    );

    // Detect duplicate code
    const detectDuplicates = kernelFunction(
        async (args: { files: Array<{ path: string; content: string }> }, kernel?: Kernel) => {
            const memContext = sk.buildContext();
            
            const filesContext = args.files.map(f => 
                `### ${f.path}\n\`\`\`\n${f.content}\n\`\`\``
            ).join('\n\n');
            
            const systemPrompt = `You are a code quality expert detecting code duplication.

${memContext}

Look for:
1. **Within-file duplicates** - Repeated code blocks in same file
2. **Cross-file duplicates** - Similar code across files
3. **Near duplicates** - Almost identical with minor variations

For each duplicate:
- Identify all locations
- Calculate approximate duplication
- Provide refactored solution`;

            const userPrompt = `Analyze these files for code duplication:

${filesContext}

Find all duplicates and provide DRY refactoring suggestions.`;

            const result = await sk.chat(systemPrompt, userPrompt);
            sk.logDecision('duplicate-detector', `Analyzed ${args.files.length} files for duplicates`);
            
            return result;
        },
        {
            name: 'detectDuplicates',
            description: 'Detect duplicate code across files',
            schema: {
                type: 'object',
                properties: {
                    files: { 
                        type: 'array', 
                        description: 'Files to analyze',
                        items: {
                            type: 'object',
                            properties: {
                                path: { type: 'string' },
                                content: { type: 'string' }
                            }
                        }
                    }
                },
                required: ['files']
            } as const
        }
    );

    return {
        name: 'ReviewerPlugin',
        description: 'Functions for reviewing code',
        functions: [reviewCode, reviewPRFiles, reviewSecurity, suggestTests, detectDuplicates]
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
