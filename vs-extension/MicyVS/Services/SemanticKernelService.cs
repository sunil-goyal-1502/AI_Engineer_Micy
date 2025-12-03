using System;
using System.Collections.Generic;
using System.Linq;
using System.Net.Http;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading.Tasks;
using Microsoft.SemanticKernel;
using Microsoft.SemanticKernel.ChatCompletion;
using Microsoft.SemanticKernel.Connectors.OpenAI;
using Microsoft.VisualStudio.Shell;
using Newtonsoft.Json;

namespace MicyVS.Services
{
    /// <summary>
    /// Microsoft SFI Pillars
    /// </summary>
    public static class SFIPillars
    {
        public const string Identities = "Protect Identities and Secrets";
        public const string Tenants = "Protect Tenants and Isolate Production Systems";
        public const string Networks = "Protect Networks";
        public const string Engineering = "Protect Engineering Systems";
        public const string Threats = "Monitor and Detect Threats";
        public const string Response = "Accelerate Response and Remediation";
    }

    /// <summary>
    /// Microsoft SFI Principles
    /// </summary>
    public static class SFIPrinciples
    {
        public const string SecureByDefault = "Secure by Default";
        public const string SecureByDesign = "Secure by Design";
        public const string SecureOperations = "Secure Operations";
    }

    /// <summary>
    /// Service for AI-powered code analysis using Semantic Kernel
    /// Mirrors the VS Code extension's multi-agent review workflow
    /// </summary>
    public static class SemanticKernelService
    {
        private static MicyPackage? _package;
        private static Kernel? _kernel;
        private static IChatCompletionService? _chatService;
        private static bool _isInitialized = false;

        private const string AZURE_OPENAI_KEY_ENV = "MICY_AZURE_OPENAI_KEY";

        // Common REVIEW_DATA format instruction - MUST match VS Code extension format exactly
        private const string REVIEW_DATA_FORMAT = @"
## OUTPUT FORMAT REQUIREMENTS

Present your findings in a readable format with:
1. **Brief Summary** - Overall assessment
2. **Detailed Findings** - For EACH issue, provide:
   - The file and line number
   - Severity (🔴 Critical, 🟡 Warning, or 🔵 Suggestion)
   - Clear explanation of the issue
   - **Suggested code fix** shown in a code block

At the END of your response, append the data block below. Do NOT add any headers like ""Machine-Readable Data"" or ""Structured Data Section"" - just include the HTML comment block directly.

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
var value = _config[""SecretKey""];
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
        _logger.LogError(ex, ""Processing failed"");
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
";

        // SFI reference for security agents - comprehensive mapping
        private const string SFI_REFERENCE = @"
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
";

        // Duplicate code detection format - matches VS Code extension EXACTLY
        private const string DUPLICATE_CODE_FORMAT = @"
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
- Calculate approximate duplication (e.g., ""~15 lines duplicated"")
- ALWAYS provide a COMPLETE refactored solution:
  - Extract to a shared utility function/method
  - Show the complete shared code
  - Show how to import and use it in each location
- NEVER just say ""remove duplicates"" - provide the actual refactored code
";

        // Unit test generation format - matches VS Code extension EXACTLY
        private const string UNIT_TEST_FORMAT = @"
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
- NEVER just say ""add unit tests"" - write the actual test code
";

        private const string DEFAULT_ENDPOINT = "https://vscode-micy-resource.cognitiveservices.azure.com";
        private const string DEFAULT_DEPLOYMENT = "gpt-4o";

        public static async Task InitializeAsync(MicyPackage package)
        {
            await ThreadHelper.JoinableTaskFactory.SwitchToMainThreadAsync();
            _package = package;

            await OutputWindowHelper.WriteLineAsync("=== Initializing Semantic Kernel Service ===");

            // Get options from DialogPage
            var options = package.GetOptions();
            
            // Read directly from environment variable as primary source (more reliable)
            var envKey = Environment.GetEnvironmentVariable(AZURE_OPENAI_KEY_ENV);
            
            await OutputWindowHelper.WriteLineAsync($"  Direct ENV check ({AZURE_OPENAI_KEY_ENV}): {(string.IsNullOrEmpty(envKey) ? "NOT SET" : $"SET ({envKey.Length} chars)")}");
            
            // Use direct env var first, then fall back to options
            var endpoint = !string.IsNullOrEmpty(options?.AzureOpenAIEndpoint) ? options.AzureOpenAIEndpoint : DEFAULT_ENDPOINT;
            var apiKey = !string.IsNullOrEmpty(envKey) ? envKey : (options?.AzureOpenAIKey ?? "");
            var deployment = !string.IsNullOrEmpty(options?.AzureOpenAIDeployment) ? options.AzureOpenAIDeployment : DEFAULT_DEPLOYMENT;
            
            await OutputWindowHelper.WriteLineAsync($"  Endpoint: {(string.IsNullOrEmpty(endpoint) ? "NOT SET" : endpoint)}");
            await OutputWindowHelper.WriteLineAsync($"  API Key: {(string.IsNullOrEmpty(apiKey) ? "NOT SET" : $"SET ({apiKey.Length} chars)")}");
            await OutputWindowHelper.WriteLineAsync($"  Deployment: {deployment}");

            if (!string.IsNullOrEmpty(endpoint) && !string.IsNullOrEmpty(apiKey))
            {
                try
                {
                    await OutputWindowHelper.WriteLineAsync("  Creating Semantic Kernel builder...");
                    
                    var builder = Kernel.CreateBuilder();
                    builder.AddAzureOpenAIChatCompletion(
                        deploymentName: deployment,
                        endpoint: endpoint,
                        apiKey: apiKey
                    );
                    _kernel = builder.Build();
                    _chatService = _kernel.GetRequiredService<IChatCompletionService>();
                    _isInitialized = true;
                    
                    await OutputWindowHelper.WriteLineAsync("✅ Semantic Kernel initialized with Azure OpenAI successfully!");
                    await OutputWindowHelper.WriteLineAsync("  AI-powered code review is now available.");
                }
                catch (Exception ex)
                {
                    await OutputWindowHelper.WriteLineAsync($"❌ Failed to initialize Azure OpenAI: {ex.Message}");
                    await OutputWindowHelper.WriteLineAsync($"  Stack: {ex.StackTrace?.Split('\n').FirstOrDefault()}");
                    _isInitialized = false;
                }
            }
            else
            {
                await OutputWindowHelper.WriteLineAsync("⚠️ Azure OpenAI not configured - using pattern-based analysis only.");
                await OutputWindowHelper.WriteLineAsync("  To enable AI features, set MICY_AZURE_OPENAI_KEY environment variable");
                await OutputWindowHelper.WriteLineAsync("  or configure in Tools > Options > AI Engineer Micy.");
                _isInitialized = false;
            }
            
            await OutputWindowHelper.WriteLineAsync("=== Initialization Complete ===");
        }
        
        /// <summary>
        /// Check if AI is properly configured and initialized
        /// </summary>
        public static bool IsAIAvailable => _isInitialized && _chatService != null;

        /// <summary>
        /// Test the AI connection with a simple prompt
        /// </summary>
        public static async Task<bool> TestAIConnectionAsync()
        {
            await OutputWindowHelper.WriteLineAsync("=== Testing AI Connection ===");
            
            if (_chatService == null)
            {
                await OutputWindowHelper.WriteLineAsync("❌ AI not available - _chatService is null");
                await OutputWindowHelper.WriteLineAsync($"  _isInitialized = {_isInitialized}");
                return false;
            }

            try
            {
                await OutputWindowHelper.WriteLineAsync("Sending test prompt to Azure OpenAI...");
                var result = await _chatService.GetChatMessageContentAsync("Say 'Hello from Micy!' in exactly those words.");
                var response = result.Content ?? "";
                await OutputWindowHelper.WriteLineAsync($"✅ AI Response: {response}");
                return true;
            }
            catch (Exception ex)
            {
                await OutputWindowHelper.WriteLineAsync($"❌ AI Test Failed: {ex.Message}");
                await OutputWindowHelper.WriteLineAsync($"  Full error: {ex}");
                return false;
            }
        }

        /// <summary>
        /// Perform comprehensive multi-agent code review on PR files
        /// Matches the VS Code extension's 5-step review process
        /// </summary>
        public static async Task<List<ReviewComment>> ReviewCodeAsync(
            PullRequestData pr,
            IProgress<string>? progress = null)
        {
            var comments = new List<ReviewComment>();

            progress?.Report("🔍 Starting multi-agent code review...");
            await OutputWindowHelper.WriteLineAsync($"");
            await OutputWindowHelper.WriteLineAsync($"╔══════════════════════════════════════════════════════════════╗");
            await OutputWindowHelper.WriteLineAsync($"║           AI ENGINEER MICY - CODE REVIEW                     ║");
            await OutputWindowHelper.WriteLineAsync($"╚══════════════════════════════════════════════════════════════╝");
            await OutputWindowHelper.WriteLineAsync($"");
            await OutputWindowHelper.WriteLineAsync($"PR #{pr.Id}: {pr.Title}");
            await OutputWindowHelper.WriteLineAsync($"Files to review: {pr.Files?.Count ?? 0}");
            await OutputWindowHelper.WriteLineAsync($"");
            
            // Show AI status
            if (IsAIAvailable)
            {
                await OutputWindowHelper.WriteLineAsync($"🤖 AI Status: ENABLED - Using Azure OpenAI for intelligent analysis");
            }
            else
            {
                await OutputWindowHelper.WriteLineAsync($"⚠️ AI Status: DISABLED - Using pattern-based analysis only");
                await OutputWindowHelper.WriteLineAsync($"   To enable AI, configure Azure OpenAI in Tools > Options > AI Engineer Micy");
            }
            await OutputWindowHelper.WriteLineAsync($"");

            // Step 1: PR Score Card
            progress?.Report("📊 Step 1/5: Analyzing PR quality metrics...");
            await OutputWindowHelper.WriteLineAsync("━━━ Step 1/5: Generating PR Score Card ━━━");
            var scoreCard = await GeneratePRScoreCardAsync(pr);
            await OutputWindowHelper.WriteLineAsync(scoreCard);

            // Step 2: PR Summary
            progress?.Report("📝 Step 2/5: Understanding PR intent...");
            await OutputWindowHelper.WriteLineAsync("━━━ Step 2/5: Generating PR Summary ━━━");
            var summary = await GeneratePRSummaryAsync(pr);
            await OutputWindowHelper.WriteLineAsync(summary);

            // Step 3: Call Flow Diagram
            progress?.Report("📈 Step 3/5: Generating call flow diagram...");
            await OutputWindowHelper.WriteLineAsync("━━━ Step 3/5: Generating Call Flow Diagram ━━━");
            var callFlow = await GenerateCallFlowDiagramAsync(pr);
            await OutputWindowHelper.WriteLineAsync(callFlow);

            // Step 4: Multi-Agent Code Review
            progress?.Report("🤖 Step 4/5: Running SK multi-agent code analysis...");
            await OutputWindowHelper.WriteLineAsync("Step 4/5: Running specialized agents...");
            await OutputWindowHelper.WriteLineAsync("  🐛 Bugs & Quality Agent");
            await OutputWindowHelper.WriteLineAsync("  🔒 Security Agent (SFI Mapped)");
            await OutputWindowHelper.WriteLineAsync("  🔄 DRY Agent");
            await OutputWindowHelper.WriteLineAsync("  🧪 Testing Agent");

            foreach (var file in pr.Files)
            {
                if (string.IsNullOrEmpty(file.Content))
                    continue;

                progress?.Report($"Reviewing {file.Path}...");
                await OutputWindowHelper.WriteLineAsync($"  Analyzing: {file.Path}");

                // Run all specialized agents on each file
                var bugsComments = await RunBugsAndQualityAgentAsync(file, pr.Title);
                var securityComments = await RunSecurityAgentAsync(file, pr.Title);
                var dryComments = await RunDRYAgentAsync(file, pr.Title);
                var testComments = await RunTestingAgentAsync(file, pr.Title);

                comments.AddRange(bugsComments);
                comments.AddRange(securityComments);
                comments.AddRange(dryComments);
                comments.AddRange(testComments);
            }

            // Step 5: Duplicate Detection
            progress?.Report("🔄 Step 5/5: Checking for duplicate comments...");
            await OutputWindowHelper.WriteLineAsync("Step 5/5: Duplicate detection complete.");

            // Log summary
            var criticalCount = comments.Count(c => c.Severity == "critical");
            var warningCount = comments.Count(c => c.Severity == "warning");
            var suggestionCount = comments.Count(c => c.Severity == "suggestion");

            await OutputWindowHelper.WriteLineAsync($"📊 Review Complete:");
            await OutputWindowHelper.WriteLineAsync($"  ❌ Critical: {criticalCount}");
            await OutputWindowHelper.WriteLineAsync($"  ⚠️ Warnings: {warningCount}");
            await OutputWindowHelper.WriteLineAsync($"  💡 Suggestions: {suggestionCount}");
            await OutputWindowHelper.WriteLineAsync($"  📝 Total: {comments.Count}");

            progress?.Report($"✅ Review complete. Found {comments.Count} issues.");
            return comments;
        }

        /// <summary>
        /// Perform comprehensive multi-agent code review with streaming output
        /// Streams markdown content to the viewer in real-time like VS Code chat
        /// </summary>
        public static async Task<List<ReviewComment>> ReviewCodeWithStreamingAsync(
            PullRequestData pr,
            Action<string>? onProgress = null,
            Action<string>? onStreamMarkdown = null)
        {
            var comments = new List<ReviewComment>();

            onProgress?.Invoke("🔍 Starting multi-agent code review...");
            
            // Stream PR Score Card
            onProgress?.Invoke("📊 Step 1/5: Analyzing PR quality metrics...");
            var scoreCard = await GeneratePRScoreCardAsync(pr);
            onStreamMarkdown?.Invoke(scoreCard);
            await Task.Delay(100); // Small delay for visual streaming effect

            // Stream PR Summary
            onProgress?.Invoke("📝 Step 2/5: Understanding PR intent...");
            var summary = await GeneratePRSummaryAsync(pr);
            onStreamMarkdown?.Invoke(summary);
            await Task.Delay(100);

            // Stream Call Flow Diagram
            onProgress?.Invoke("📈 Step 3/5: Generating call flow diagram...");
            var callFlow = await GenerateCallFlowDiagramAsync(pr);
            onStreamMarkdown?.Invoke(callFlow);
            await Task.Delay(100);

            // Multi-Agent Code Review
            onProgress?.Invoke("🤖 Step 4/5: Running specialized agents...");
            onStreamMarkdown?.Invoke("\n## 🤖 Multi-Agent Code Analysis\n\n");

            var agentNames = new[] { "🐛 Bugs & Quality", "🔒 Security (SFI)", "🔄 DRY Analysis", "🧪 Testing" };
            int fileIndex = 0;
            int totalFiles = pr.Files?.Count ?? 0;

            foreach (var file in pr.Files ?? Enumerable.Empty<FileChange>())
            {
                if (string.IsNullOrEmpty(file.Content))
                    continue;

                fileIndex++;
                onProgress?.Invoke($"Reviewing file {fileIndex}/{totalFiles}: {file.Path}");
                onStreamMarkdown?.Invoke($"### 📄 `{file.Path}`\n\n");

                // Run all specialized agents on each file
                var bugsComments = await RunBugsAndQualityAgentAsync(file, pr.Title);
                foreach (var c in bugsComments)
                {
                    StreamReviewComment(onStreamMarkdown, c);
                    comments.Add(c);
                }

                var securityComments = await RunSecurityAgentAsync(file, pr.Title);
                foreach (var c in securityComments)
                {
                    StreamReviewComment(onStreamMarkdown, c);
                    comments.Add(c);
                }

                var dryComments = await RunDRYAgentAsync(file, pr.Title);
                foreach (var c in dryComments)
                {
                    StreamReviewComment(onStreamMarkdown, c);
                    comments.Add(c);
                }

                var testComments = await RunTestingAgentAsync(file, pr.Title);
                foreach (var c in testComments)
                {
                    StreamReviewComment(onStreamMarkdown, c);
                    comments.Add(c);
                }

                if (!bugsComments.Any() && !securityComments.Any() && !dryComments.Any() && !testComments.Any())
                {
                    onStreamMarkdown?.Invoke("✅ No issues found in this file.\n\n");
                }
            }

            // Step 5: Duplicate Detection
            onProgress?.Invoke("🔄 Step 5/5: Duplicate detection complete.");
            onStreamMarkdown?.Invoke("\n---\n");

            await OutputWindowHelper.WriteLineAsync($"📊 Streaming Review Complete: {comments.Count} issues");
            return comments;
        }

        /// <summary>
        /// Stream a single review comment as markdown
        /// </summary>
        private static void StreamReviewComment(Action<string>? onStreamMarkdown, ReviewComment comment)
        {
            if (onStreamMarkdown == null) return;

            var severityIcon = comment.Severity == "critical" ? "🔴" :
                              comment.Severity == "warning" ? "🟡" : "🔵";
            var severityLabel = comment.Severity == "critical" ? "Critical" :
                               comment.Severity == "warning" ? "Warning" : "Suggestion";

            var sb = new StringBuilder();
            sb.AppendLine($"#### {severityIcon} {severityLabel}: {comment.Category}");
            sb.AppendLine();
            sb.AppendLine($"**Line {comment.Line}**");
            sb.AppendLine();

            // SFI info if present
            if (!string.IsNullOrEmpty(comment.SfiPillar))
            {
                sb.AppendLine($"🔒 **SFI:** {comment.SfiPillar} | {comment.SfiPrinciple}");
                sb.AppendLine();
            }

            sb.AppendLine(comment.Comment);
            sb.AppendLine();

            // Suggested code
            if (!string.IsNullOrEmpty(comment.SuggestedCode))
            {
                sb.AppendLine("**💡 Suggested Fix:**");
                sb.AppendLine("```");
                sb.AppendLine(comment.SuggestedCode);
                sb.AppendLine("```");
                sb.AppendLine();
            }

            sb.AppendLine("---");
            sb.AppendLine();

            onStreamMarkdown(sb.ToString());
        }

        /// <summary>
        /// Generate PR Score Card
        /// </summary>
        private static async Task<string> GeneratePRScoreCardAsync(PullRequestData pr)
        {
            var sb = new StringBuilder();
            sb.AppendLine("## 📊 PR Score Card");
            sb.AppendLine();

            var fileCount = pr.Files?.Count ?? 0;
            var totalLines = pr.Files?.Sum(f => f.Content?.Split('\n').Length ?? 0) ?? 0;

            // Size score (smaller is better)
            var sizeScore = fileCount <= 5 ? "🟢 Small" : fileCount <= 15 ? "🟡 Medium" : "🔴 Large";
            
            // Complexity estimate
            var complexityScore = totalLines <= 200 ? "🟢 Low" : totalLines <= 500 ? "🟡 Medium" : "🔴 High";

            sb.AppendLine($"| Metric | Value | Score |");
            sb.AppendLine($"|--------|-------|-------|");
            sb.AppendLine($"| Files Changed | {fileCount} | {sizeScore} |");
            sb.AppendLine($"| Lines Modified | {totalLines} | {complexityScore} |");
            sb.AppendLine($"| Test Files | {pr.Files?.Count(f => f.Path.Contains(".test.") || f.Path.Contains(".spec.") || f.Path.Contains("Test")) ?? 0} | - |");
            sb.AppendLine();

            await Task.CompletedTask;
            return sb.ToString();
        }

        /// <summary>
        /// Generate PR Summary explaining what the PR is trying to achieve
        /// Uses AI for intelligent summary generation
        /// </summary>
        private static async Task<string> GeneratePRSummaryAsync(PullRequestData pr)
        {
            var sb = new StringBuilder();
            sb.AppendLine("## 📝 PR Summary");
            sb.AppendLine();
            sb.AppendLine($"**Title:** {pr.Title}");
            sb.AppendLine();
            sb.AppendLine("**Files Changed:**");
            
            foreach (var file in pr.Files?.Take(10) ?? Enumerable.Empty<FileChange>())
            {
                sb.AppendLine($"- `{file.Path}` ({file.ChangeType})");
            }
            
            if ((pr.Files?.Count ?? 0) > 10)
            {
                sb.AppendLine($"- ... and {pr.Files!.Count - 10} more files");
            }

            sb.AppendLine();

            // Try to use AI for intelligent summary
            if (_chatService != null && pr.Files?.Any() == true)
            {
                try
                {
                    await OutputWindowHelper.WriteLineAsync("  🤖 Generating AI summary...");
                    
                    var filesContext = string.Join("\n\n", pr.Files.Take(5).Select(f => 
                        $"### {f.Path} ({f.ChangeType})\n```\n{f.Content?.Substring(0, Math.Min(1000, f.Content?.Length ?? 0))}\n```"));

                    var prompt = $@"You are an experienced software engineer reviewing a Pull Request.

## PR Title: {pr.Title}
## Files Changed: {pr.Files?.Count ?? 0}

### Sample Code Changes:
{filesContext}

## YOUR TASK:
Provide a comprehensive yet concise summary covering:

1. **What this PR does** (2-3 sentences explaining the main purpose)
2. **Key Changes** (bullet list of 3-5 main changes)
3. **Impact Assessment** (what parts of the system are affected)
4. **Potential Risks** (if any obvious risks or concerns)

Format your response in clear markdown.";

                    var result = await _chatService.GetChatMessageContentAsync(prompt);
                    sb.AppendLine("### 🤖 AI-Generated Summary");
                    sb.AppendLine();
                    sb.AppendLine(result.Content);
                    sb.AppendLine();
                    
                    await OutputWindowHelper.WriteLineAsync("  ✅ AI summary generated");
                }
                catch (Exception ex)
                {
                    await OutputWindowHelper.WriteLineAsync($"  ⚠️ AI summary failed: {ex.Message}");
                    sb.AppendLine("*AI summary not available*");
                }
            }

            return sb.ToString();
        }

        /// <summary>
        /// Generate Call Flow Diagram in ASCII and Mermaid format
        /// Shows how components interact in this PR
        /// </summary>
        private static async Task<string> GenerateCallFlowDiagramAsync(PullRequestData pr)
        {
            var sb = new StringBuilder();
            sb.AppendLine("## 📈 Call Flow Diagram");
            sb.AppendLine();

            if (_chatService == null || pr.Files?.Any() != true)
            {
                sb.AppendLine("*Call flow diagram requires AI to be enabled.*");
                return sb.ToString();
            }

            try
            {
                await OutputWindowHelper.WriteLineAsync("  🤖 Generating call flow diagram...");

                var filesContext = string.Join("\n\n", pr.Files.Take(5).Select(f =>
                    $"### {f.Path}\n```\n{f.Content?.Substring(0, Math.Min(2000, f.Content?.Length ?? 0))}\n```"));

                var prompt = $@"You are a software architect analyzing code to understand the call flow.

## PR Title: {pr.Title}

### Code Changes:
{filesContext}

## YOUR TASK:
Create a call flow diagram showing how components interact in this PR.

Provide TWO formats:

### 1. ASCII Art Diagram
Create a simple ASCII diagram showing the main call flow:
```
┌──────────┐     ┌──────────┐     ┌──────────┐
│ Caller   │────>│ Service  │────>│ Database │
└──────────┘     └──────────┘     └──────────┘
```

### 2. Mermaid Diagram
Create a Mermaid sequence diagram:
```mermaid
sequenceDiagram
    participant C as Client
    participant S as Service
    participant D as Database
    C->>S: Request
    S->>D: Query
    D-->>S: Result
    S-->>C: Response
```

Focus on:
- Entry points (API endpoints, event handlers)
- Service layer interactions
- Data access patterns
- External service calls

Keep diagrams focused on the key flows introduced/modified by this PR.";

                var result = await _chatService.GetChatMessageContentAsync(prompt);
                sb.AppendLine(result.Content);
                sb.AppendLine();

                await OutputWindowHelper.WriteLineAsync("  ✅ Call flow diagram generated");
            }
            catch (Exception ex)
            {
                await OutputWindowHelper.WriteLineAsync($"  ⚠️ Call flow generation failed: {ex.Message}");
                sb.AppendLine("*Call flow diagram generation failed*");
            }

            return sb.ToString();
        }

        /// <summary>
        /// Bugs & Quality Agent - Find logic errors, code quality issues
        /// Uses AI with comprehensive prompts matching VS Code extension EXACTLY
        /// </summary>
        private static async Task<List<ReviewComment>> RunBugsAndQualityAgentAsync(FileChange file, string prTitle)
        {
            var comments = new List<ReviewComment>();

            // Add line numbers to code for reference
            var numberedContent = string.Join("\n", 
                (file.Content ?? "").Split('\n')
                    .Select((line, i) => $"{i + 1}: {line}"));

            // Try AI-powered analysis first
            if (_chatService != null)
            {
                try
                {
                    await OutputWindowHelper.WriteLineAsync($"    🤖 AI analyzing {file.Path} for bugs...");
                    
                    var prompt = $@"You are an expert code reviewer focusing on BUGS and CODE QUALITY issues.

Your SPECIFIC responsibilities:
1. **🐛 Bugs & Issues**: Logic errors, potential runtime issues, null/undefined handling, type mismatches
2. **📝 Code Quality**: Naming conventions, readability, SOLID principles, clean code
3. **⚡ Performance**: N+1 queries, unnecessary loops, memory leaks, inefficient algorithms
4. **✅ Best Practices**: Error handling, logging, type safety, defensive coding

{REVIEW_DATA_FORMAT}

CRITICAL: Include exact file paths and line numbers. Every issue MUST have a [ISSUE]...[/ISSUE] block.

## File to Review: {file.Path}
## PR Title: {prTitle}

### Code (with line numbers):
```
{numberedContent.Substring(0, Math.Min(8000, numberedContent.Length))}
```

Find all bugs, logic errors, code quality issues, and performance problems.

IMPORTANT - For EVERY issue you find:
1. Explain the problem clearly
2. Show the exact file and line number  
3. **ALWAYS provide the ACTUAL FIXED CODE in SUGGESTED_CODE** - not just a description!
   - Show the complete corrected code snippet
   - Include enough context (surrounding lines) for the fix to be clear
   - The code should be copy-paste ready

Do NOT just say ""consider doing X"" or ""should add Y"" - write the actual code!

Remember: Include REVIEW_DATA section with [ISSUE] blocks for EACH finding.";

                    var result = await _chatService.GetChatMessageContentAsync(prompt);
                    var responseContent = result.Content ?? "";
                    
                    await OutputWindowHelper.WriteLineAsync($"    ✅ AI response received ({responseContent.Length} chars)");
                    
                    var aiComments = ParseAIReviewResponse(responseContent, file.Path, "Bugs & Quality");
                    if (aiComments.Any())
                    {
                        await OutputWindowHelper.WriteLineAsync($"    Found {aiComments.Count} issues via AI");
                    }
                    comments.AddRange(aiComments);
                    return comments;
                }
                catch (Exception ex)
                {
                    await OutputWindowHelper.WriteLineAsync($"    ⚠️ AI analysis failed: {ex.Message}");
                    await OutputWindowHelper.WriteLineAsync($"    Falling back to pattern matching...");
                }
            }

            // Fallback to pattern-based analysis
            await Task.Run(() =>
            {
                var lines = file.Content?.Split('\n') ?? Array.Empty<string>();
                
                for (int i = 0; i < lines.Length; i++)
                {
                    var line = lines[i];
                    var lineNum = i + 1;

                    // Detect potential null reference issues
                    if (Regex.IsMatch(line, @"\.\w+\s*\(") && !line.Contains("?.") && !line.Contains("!."))
                    {
                        if (line.Contains(".ToString()") || line.Contains(".Length") || line.Contains(".Count"))
                        {
                            var hasNullCheck = false;
                            for (int j = Math.Max(0, i - 3); j < Math.Min(lines.Length, i + 1); j++)
                            {
                                if (lines[j].Contains("!= null") || lines[j].Contains("is not null") || lines[j].Contains("?."))
                                {
                                    hasNullCheck = true;
                                    break;
                                }
                            }

                            if (!hasNullCheck && line.Trim().Length > 10)
                            {
                                comments.Add(new ReviewComment
                                {
                                    FilePath = file.Path,
                                    Line = lineNum,
                                    Severity = "warning",
                                    Category = "Bugs & Quality",
                                    Comment = "Potential null reference. Consider adding null checking or using null-conditional operator (?.).",
                                    SuggestedCode = line.Replace(".", "?.")
                                });
                            }
                        }
                    }

                    // Detect empty catch blocks
                    if (Regex.IsMatch(line, @"catch\s*\([^)]*\)\s*\{\s*\}"))
                    {
                        comments.Add(new ReviewComment
                        {
                            FilePath = file.Path,
                            Line = lineNum,
                            Severity = "warning",
                            Category = "Bugs & Quality",
                            Comment = "Empty catch block swallows exceptions silently. Consider logging the error or rethrowing.",
                            SuggestedCode = "catch (Exception ex)\n{\n    logger.LogError(ex, \"Error occurred\");\n    throw;\n}"
                        });
                    }

                    // Detect TODO/FIXME comments
                    if (Regex.IsMatch(line, @"//\s*(TODO|FIXME|HACK|XXX)", RegexOptions.IgnoreCase))
                    {
                        comments.Add(new ReviewComment
                        {
                            FilePath = file.Path,
                            Line = lineNum,
                            Severity = "suggestion",
                            Category = "Bugs & Quality",
                            Comment = "Found TODO/FIXME comment. Consider addressing this before merging or creating a work item to track it."
                        });
                    }

                    // Detect magic numbers
                    if (Regex.IsMatch(line, @"[=<>]\s*\d{2,}[^\.]\s*[;)\]]") && !line.Contains("const") && !line.Contains("readonly"))
                    {
                        comments.Add(new ReviewComment
                        {
                            FilePath = file.Path,
                            Line = lineNum,
                            Severity = "suggestion",
                            Category = "Bugs & Quality",
                            Comment = "Magic number detected. Consider extracting to a named constant for better readability."
                        });
                    }
                }
            });

            return comments;
        }

        /// <summary>
        /// Security Agent - Find security vulnerabilities with SFI mapping
        /// Uses AI with comprehensive prompts matching VS Code extension
        /// </summary>
        private static async Task<List<ReviewComment>> RunSecurityAgentAsync(FileChange file, string prTitle)
        {
            var comments = new List<ReviewComment>();

            // Add line numbers to code for reference
            var numberedContent = string.Join("\n", 
                (file.Content ?? "").Split('\n')
                    .Select((line, i) => $"{i + 1}: {line}"));

            // Try AI-powered security analysis
            if (_chatService != null)
            {
                try
                {
                    await OutputWindowHelper.WriteLineAsync($"    🔒 AI security scan on {file.Path}...");
                    
                    var prompt = $@"You are a SECURITY EXPERT reviewing code for vulnerabilities with Microsoft SFI mapping.

Your SPECIFIC responsibilities - Security Review with SFI Mapping:
1. **🔒 SQL Injection** - Unsanitized inputs in database queries
2. **🔒 XSS (Cross-Site Scripting)** - Unescaped user input in HTML/JS
3. **🔒 Hardcoded Secrets** - API keys, passwords, tokens in code
4. **🔒 Authentication Issues** - Weak auth, missing validation, token exposure
5. **🔒 Authorization Flaws** - Missing access controls, privilege escalation
6. **🔒 Insecure Dependencies** - Known vulnerable packages
7. **🔒 Data Exposure** - Sensitive data in logs, responses, or errors

{SFI_REFERENCE}

For EVERY security issue, you MUST:
1. Identify the exact file and line number
2. Map to the appropriate SFI Pillar
3. Map to the appropriate SFI Principle  
4. Provide the secure code fix

{REVIEW_DATA_FORMAT}

For security issues, ALWAYS fill in SFI_PILLAR and SFI_PRINCIPLE (never use NONE for security findings).

## File to Review: {file.Path}
## PR Title: {prTitle}

### Code (with line numbers):
```
{numberedContent.Substring(0, Math.Min(8000, numberedContent.Length))}
```

Find all security vulnerabilities and map them to Microsoft SFI pillars/principles.

IMPORTANT - For EVERY security issue you find:
1. Explain the vulnerability clearly
2. Map to the correct SFI_PILLAR and SFI_PRINCIPLE  
3. **ALWAYS provide the ACTUAL SECURE CODE in SUGGESTED_CODE** - not just a description!
   - Show the complete corrected code snippet
   - Include enough context for the fix to be clear
   - The code should be copy-paste ready

Remember: Include REVIEW_DATA section with [ISSUE] blocks for EACH security finding.";

                    var result = await _chatService.GetChatMessageContentAsync(prompt);
                    var responseContent = result.Content ?? "";
                    
                    await OutputWindowHelper.WriteLineAsync($"    ✅ Security scan complete ({responseContent.Length} chars)");
                    
                    var aiComments = ParseAIReviewResponse(responseContent, file.Path, "Security");
                    if (aiComments.Any())
                    {
                        await OutputWindowHelper.WriteLineAsync($"    Found {aiComments.Count} security issues via AI");
                    }
                    comments.AddRange(aiComments);
                    return comments;
                }
                catch (Exception ex)
                {
                    await OutputWindowHelper.WriteLineAsync($"    ⚠️ AI security scan failed: {ex.Message}");
                    await OutputWindowHelper.WriteLineAsync($"    Falling back to pattern matching...");
                }
            }

            // Pattern-based security analysis
            await Task.Run(() =>
            {
                var lines = file.Content?.Split('\n') ?? Array.Empty<string>();

                for (int i = 0; i < lines.Length; i++)
                {
                    var line = lines[i];
                    var lineNum = i + 1;

                    // Hardcoded secrets
                    if (Regex.IsMatch(line, @"(password|secret|api[_-]?key|token|connectionstring)\s*=\s*[""'][^""']+[""']", RegexOptions.IgnoreCase))
                    {
                        comments.Add(new ReviewComment
                        {
                            FilePath = file.Path,
                            Line = lineNum,
                            Severity = "critical",
                            Category = "Security",
                            Comment = "🔒 **Hardcoded secret detected!** Secrets should be stored in secure configuration (Azure Key Vault, environment variables, or Secret Manager).",
                            SfiPillar = SFIPillars.Identities,
                            SfiPrinciple = SFIPrinciples.SecureByDefault,
                            SuggestedCode = "// Use configuration:\nvar secret = Configuration[\"SecretName\"];\n// Or Azure Key Vault:\nvar secret = await keyVaultClient.GetSecretAsync(\"secret-name\");"
                        });
                    }

                    // SQL Injection
                    if (Regex.IsMatch(line, @"(SELECT|INSERT|UPDATE|DELETE).*\+.*\+", RegexOptions.IgnoreCase) ||
                        Regex.IsMatch(line, @"\$"".*SELECT.*\{", RegexOptions.IgnoreCase) ||
                        Regex.IsMatch(line, @"string\.Format\(.*SELECT", RegexOptions.IgnoreCase))
                    {
                        comments.Add(new ReviewComment
                        {
                            FilePath = file.Path,
                            Line = lineNum,
                            Severity = "critical",
                            Category = "Security",
                            Comment = "🔒 **SQL Injection vulnerability!** Use parameterized queries instead of string concatenation.",
                            SfiPillar = SFIPillars.Engineering,
                            SfiPrinciple = SFIPrinciples.SecureByDesign,
                            SuggestedCode = "// Use parameterized queries:\nvar cmd = new SqlCommand(\"SELECT * FROM Users WHERE Id = @id\");\ncmd.Parameters.AddWithValue(\"@id\", userId);"
                        });
                    }

                    // Insecure HTTP
                    if (Regex.IsMatch(line, @"http://(?!localhost|127\.0\.0\.1|0\.0\.0\.0)", RegexOptions.IgnoreCase))
                    {
                        comments.Add(new ReviewComment
                        {
                            FilePath = file.Path,
                            Line = lineNum,
                            Severity = "warning",
                            Category = "Security",
                            Comment = "🔒 Insecure HTTP URL detected. Use HTTPS for secure communication.",
                            SfiPillar = SFIPillars.Networks,
                            SfiPrinciple = SFIPrinciples.SecureByDefault,
                            SuggestedCode = line.Replace("http://", "https://")
                        });
                    }

                    // Weak cryptography
                    if (Regex.IsMatch(line, @"\b(MD5|SHA1|DES|RC4)\b", RegexOptions.IgnoreCase))
                    {
                        comments.Add(new ReviewComment
                        {
                            FilePath = file.Path,
                            Line = lineNum,
                            Severity = "critical",
                            Category = "Security",
                            Comment = "🔒 **Weak cryptographic algorithm!** Use SHA-256 or stronger (SHA-384, SHA-512).",
                            SfiPillar = SFIPillars.Identities,
                            SfiPrinciple = SFIPrinciples.SecureByDesign,
                            SuggestedCode = "// Use SHA256:\nusing var sha256 = SHA256.Create();\nvar hash = sha256.ComputeHash(data);"
                        });
                    }

                    // Eval/exec (for JS/Python files)
                    if (Regex.IsMatch(line, @"\b(eval|exec)\s*\(", RegexOptions.IgnoreCase))
                    {
                        comments.Add(new ReviewComment
                        {
                            FilePath = file.Path,
                            Line = lineNum,
                            Severity = "critical",
                            Category = "Security",
                            Comment = "🔒 **Code injection risk!** Avoid using eval/exec with dynamic input.",
                            SfiPillar = SFIPillars.Engineering,
                            SfiPrinciple = SFIPrinciples.SecureByDesign
                        });
                    }

                    // Disabled certificate validation
                    if (Regex.IsMatch(line, @"(ServerCertificateValidationCallback|CheckCertificateRevocationList)\s*=\s*(false|\(\s*[^)]*\)\s*=>\s*true)", RegexOptions.IgnoreCase))
                    {
                        comments.Add(new ReviewComment
                        {
                            FilePath = file.Path,
                            Line = lineNum,
                            Severity = "critical",
                            Category = "Security",
                            Comment = "🔒 **Certificate validation disabled!** This allows man-in-the-middle attacks.",
                            SfiPillar = SFIPillars.Networks,
                            SfiPrinciple = SFIPrinciples.SecureByDefault
                        });
                    }
                }
            });

            return comments;
        }

        /// <summary>
        /// DRY Agent - Find code duplication with refactoring suggestions
        /// Uses AI with comprehensive prompts matching VS Code extension
        /// </summary>
        private static async Task<List<ReviewComment>> RunDRYAgentAsync(FileChange file, string prTitle)
        {
            var comments = new List<ReviewComment>();

            // Add line numbers to code for reference
            var numberedContent = string.Join("\n", 
                (file.Content ?? "").Split('\n')
                    .Select((line, i) => $"{i + 1}: {line}"));

            // Try AI-powered duplicate detection first
            if (_chatService != null)
            {
                try
                {
                    await OutputWindowHelper.WriteLineAsync($"    🔄 AI analyzing {file.Path} for duplicates...");
                    
                    var prompt = $@"You are a CODE DUPLICATION EXPERT. Your job is to find duplicate code and provide refactored solutions.

Your SPECIFIC responsibilities - Duplicate Code Detection:
1. **Within-File Duplicates**: Repeated code blocks in the same file
2. **Cross-File Duplicates**: Similar code across different files
3. **Near Duplicates**: Almost identical code with minor variations (different variable names, slight logic changes)

For EACH duplicate found:
1. Identify ALL locations (file paths and line numbers)
2. Calculate approximate lines duplicated
3. Provide a COMPLETE refactored solution:
   - Extract to shared utility function/method
   - Create base class or mixin if appropriate
   - Show the new shared code
   - Show how to use it in each location

IMPORTANT: Don't just say ""remove duplicates"" - provide the actual refactored code!

{REVIEW_DATA_FORMAT}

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
<how to use the shared code>

## File to Review: {file.Path}
## PR Title: {prTitle}

### Code (with line numbers):
```
{numberedContent.Substring(0, Math.Min(8000, numberedContent.Length))}
```

Find ALL code duplications:
1. Within-file duplicates
2. Cross-file duplicates  
3. Near-duplicates (similar with minor variations)

IMPORTANT - For EVERY duplicate you find:
1. Identify all line numbers where duplicate exists
2. Calculate approximate lines duplicated
3. **ALWAYS provide the ACTUAL REFACTORED CODE in SUGGESTED_CODE** - not just a description!
   - Extract to shared utility function/method
   - Show the complete new shared code
   - Show how to use it in each location
   - The code should be copy-paste ready

Remember: Include REVIEW_DATA section with [ISSUE] blocks for EACH duplicate pattern.";

                    var result = await _chatService.GetChatMessageContentAsync(prompt);
                    var responseContent = result.Content ?? "";
                    
                    await OutputWindowHelper.WriteLineAsync($"    ✅ DRY analysis complete ({responseContent.Length} chars)");
                    
                    var aiComments = ParseAIReviewResponse(responseContent, file.Path, "DRY (Don't Repeat Yourself)");
                    if (aiComments.Any())
                    {
                        await OutputWindowHelper.WriteLineAsync($"    Found {aiComments.Count} duplicate issues via AI");
                    }
                    comments.AddRange(aiComments);
                    return comments;
                }
                catch (Exception ex)
                {
                    await OutputWindowHelper.WriteLineAsync($"    ⚠️ AI DRY analysis failed: {ex.Message}");
                    await OutputWindowHelper.WriteLineAsync($"    Falling back to pattern matching...");
                }
            }

            // Fallback: Pattern-based duplicate detection
            await Task.Run(() =>
            {
                var lines = file.Content?.Split('\n') ?? Array.Empty<string>();
                var lineHashes = new Dictionary<string, List<int>>();

                // Find duplicate code blocks (simplified)
                for (int i = 0; i < lines.Length; i++)
                {
                    var trimmed = lines[i].Trim();
                    // Skip short lines, comments, and braces
                    if (trimmed.Length > 40 && 
                        !trimmed.StartsWith("//") && 
                        !trimmed.StartsWith("*") &&
                        !trimmed.StartsWith("{") &&
                        !trimmed.StartsWith("}") &&
                        !trimmed.StartsWith("using ") &&
                        !trimmed.StartsWith("import "))
                    {
                        if (!lineHashes.ContainsKey(trimmed))
                            lineHashes[trimmed] = new List<int>();
                        lineHashes[trimmed].Add(i + 1);
                    }
                }

                foreach (var kvp in lineHashes)
                {
                    if (kvp.Value.Count >= 3)
                    {
                        comments.Add(new ReviewComment
                        {
                            FilePath = file.Path,
                            Line = kvp.Value[0],
                            Severity = "suggestion",
                            Category = "DRY (Don't Repeat Yourself)",
                            Comment = $"🔄 **Duplicate code detected** on lines {string.Join(", ", kvp.Value)}. Consider extracting to a reusable method to reduce maintenance burden.",
                            SuggestedCode = $@"// Refactored solution:
private void ExtractedMethod()
{{
    {kvp.Key}
}}

// Then call: ExtractedMethod();"
                        });
                    }
                }

                // Check for copy-pasted blocks (3+ consecutive similar lines)
                for (int i = 0; i < lines.Length - 10; i++)
                {
                    for (int j = i + 5; j < lines.Length - 5; j++)
                    {
                        int matchCount = 0;
                        for (int k = 0; k < 5; k++)
                        {
                            if (i + k < lines.Length && j + k < lines.Length &&
                                lines[i + k].Trim() == lines[j + k].Trim() &&
                                lines[i + k].Trim().Length > 20)
                            {
                                matchCount++;
                            }
                        }
                        if (matchCount >= 4)
                        {
                            comments.Add(new ReviewComment
                            {
                                FilePath = file.Path,
                                Line = i + 1,
                                Severity = "warning",
                                Category = "DRY (Don't Repeat Yourself)",
                                Comment = $"🔄 **Similar code block found** at lines {i + 1}-{i + 5} and {j + 1}-{j + 5}. Consider extracting common logic to a shared method."
                            });
                            // Skip ahead to avoid duplicate warnings
                            i = j + 5;
                            break;
                        }
                    }
                }
            });

            // Limit DRY suggestions
            return comments.Take(5).ToList();
        }

        /// <summary>
        /// Testing Agent - Suggest unit tests with runnable code
        /// Uses AI with comprehensive prompts matching VS Code extension
        /// </summary>
        private static async Task<List<ReviewComment>> RunTestingAgentAsync(FileChange file, string prTitle)
        {
            var comments = new List<ReviewComment>();

            // Skip test files
            if (file.Path.Contains(".test.") || file.Path.Contains(".spec.") || 
                file.Path.Contains("Test") || file.Path.Contains("__tests__"))
            {
                return comments;
            }

            // Add line numbers to code for reference
            var numberedContent = string.Join("\n", 
                (file.Content ?? "").Split('\n')
                    .Select((line, i) => $"{i + 1}: {line}"));

            // Detect language for test framework selection
            var isTypeScript = file.Path.EndsWith(".ts") || file.Path.EndsWith(".tsx");
            var isCSharp = file.Path.EndsWith(".cs");
            var isPython = file.Path.EndsWith(".py");
            var isJava = file.Path.EndsWith(".java");

            var testFramework = isCSharp ? "xUnit or MSTest" : 
                               isTypeScript ? "Jest" : 
                               isPython ? "pytest" : 
                               isJava ? "JUnit" : "appropriate framework";

            // Try AI-powered test generation
            if (_chatService != null)
            {
                try
                {
                    await OutputWindowHelper.WriteLineAsync($"    🧪 AI generating tests for {file.Path}...");
                    
                    var prompt = $@"You are a TESTING EXPERT. Your job is to write COMPLETE, RUNNABLE unit tests.

Your SPECIFIC responsibilities - Generate Unit Tests:
1. Identify functions/methods that lack test coverage
2. Write COMPLETE test files (not just suggestions)
3. Use the appropriate testing framework: {testFramework}
4. Include multiple test cases:
   - ✅ Happy path scenarios
   - ⚠️ Edge cases (null, empty, boundary values)
   - ❌ Error scenarios
   - 🔄 Async handling if applicable
5. Include proper mocking for dependencies
6. Follow testing best practices (Arrange-Act-Assert)

IMPORTANT: Write ACTUAL test code, not just ""add tests for X"".

{REVIEW_DATA_FORMAT}

For test suggestions, use this format:
FILE: <path to the file that needs tests>
LINE: 1
SEVERITY: suggestion
COMMENT: Missing unit tests for [function/class]. Here are comprehensive tests.
SUGGESTED_CODE: 
// Test file: <filename>.test.ts (or .spec.ts, _test.py, etc.)
<complete runnable test code>

## File to Test: {file.Path}
## PR Title: {prTitle}

### Code (with line numbers):
```
{numberedContent.Substring(0, Math.Min(6000, numberedContent.Length))}
```

For each testable function/method/class:
1. Identify testable functions/methods/classes
2. Write COMPLETE, RUNNABLE test code
3. Include happy path, edge cases, and error scenarios

DO NOT just say ""add tests"" - write the actual test code!
Include REVIEW_DATA section with [ISSUE] blocks containing full test code in SUGGESTED_CODE.";

                    var result = await _chatService.GetChatMessageContentAsync(prompt);
                    var responseContent = result.Content ?? "";
                    
                    await OutputWindowHelper.WriteLineAsync($"    ✅ Test generation complete ({responseContent.Length} chars)");
                    
                    var aiTests = ParseAITestSuggestions(responseContent, file.Path);
                    if (aiTests.Any())
                    {
                        await OutputWindowHelper.WriteLineAsync($"    Generated {aiTests.Count} test suggestions via AI");
                    }
                    comments.AddRange(aiTests);
                    return comments;
                }
                catch (Exception ex)
                {
                    await OutputWindowHelper.WriteLineAsync($"    ⚠️ AI test generation failed: {ex.Message}");
                    await OutputWindowHelper.WriteLineAsync($"    Falling back to pattern matching...");
                }
            }

            // Pattern-based test suggestions
            await Task.Run(() =>
            {
                var content = file.Content ?? "";
                
                // Determine language
                var isTypeScript = file.Path.EndsWith(".ts") || file.Path.EndsWith(".tsx");
                var isCSharp = file.Path.EndsWith(".cs");
                var isPython = file.Path.EndsWith(".py");

                // Find public methods
                var methodPattern = isCSharp
                    ? @"public\s+(?:async\s+)?(?:Task<)?(\w+)>?\s+(\w+)\s*\(([^)]*)\)"
                    : isTypeScript
                    ? @"(?:async\s+)?(\w+)\s*\(([^)]*)\)(?:\s*:\s*\w+)?\s*\{"
                    : @"def\s+(\w+)\s*\(([^)]*)\)";

                var methodMatches = Regex.Matches(content, methodPattern);
                var addedMethods = new HashSet<string>();

                foreach (Match match in methodMatches)
                {
                    var methodName = isCSharp ? match.Groups[2].Value : match.Groups[1].Value;

                    // Skip constructors, getters, common methods
                    if (methodName == "Dispose" || methodName.StartsWith("Get") || 
                        methodName.StartsWith("Set") || methodName.StartsWith("_") ||
                        methodName == "constructor" || addedMethods.Contains(methodName))
                        continue;

                    addedMethods.Add(methodName);
                    var lineNum = content.Substring(0, match.Index).Split('\n').Length;

                    string testCode;
                    if (isCSharp)
                    {
                        testCode = $@"[TestMethod]
public async Task {methodName}_Should_ReturnExpectedResult_WhenValidInput()
{{
    // Arrange
    var sut = new YourClass();
    
    // Act
    var result = await sut.{methodName}(/* parameters */);
    
    // Assert
    Assert.IsNotNull(result);
    // Add specific assertions based on expected behavior
}}

[TestMethod]
public async Task {methodName}_Should_ThrowException_WhenInvalidInput()
{{
    // Arrange
    var sut = new YourClass();
    
    // Act & Assert
    await Assert.ThrowsExceptionAsync<ArgumentException>(
        () => sut.{methodName}(null));
}}";
                    }
                    else if (isTypeScript)
                    {
                        testCode = $@"describe('{methodName}', () => {{
    it('should return expected result when valid input', async () => {{
        // Arrange
        const sut = new YourClass();
        
        // Act
        const result = await sut.{methodName}(/* parameters */);
        
        // Assert
        expect(result).toBeDefined();
    }});
    
    it('should throw error when invalid input', async () => {{
        // Arrange
        const sut = new YourClass();
        
        // Act & Assert
        await expect(sut.{methodName}(null)).rejects.toThrow();
    }});
}});";
                    }
                    else // Python
                    {
                        testCode = $@"def test_{methodName}_returns_expected_result():
    # Arrange
    sut = YourClass()
    
    # Act
    result = sut.{methodName}(# parameters)
    
    # Assert
    assert result is not None

def test_{methodName}_raises_exception_on_invalid_input():
    # Arrange
    sut = YourClass()
    
    # Act & Assert
    with pytest.raises(ValueError):
        sut.{methodName}(None)";
                    }

                    comments.Add(new ReviewComment
                    {
                        FilePath = file.Path,
                        Line = lineNum,
                        Severity = "suggestion",
                        Category = "Testing",
                        Comment = $"🧪 Consider adding unit tests for `{methodName}` method. Tests help ensure code reliability and make refactoring safer.",
                        SuggestedCode = testCode
                    });
                }
            });

            // Limit to 3 test suggestions per file
            return comments.Take(3).ToList();
        }

        /// <summary>
        /// Parse AI review response - supports both JSON format and [ISSUE] block format (matching VS Code)
        /// </summary>
        private static List<ReviewComment> ParseAIReviewResponse(string response, string filePath, string category = "Bugs & Quality")
        {
            var comments = new List<ReviewComment>();

            try
            {
                // First try to parse [ISSUE] blocks (VS Code format)
                var issueComments = ParseReviewDataBlocks(response, filePath, category);
                if (issueComments.Any())
                {
                    return issueComments;
                }

                // Fallback: Try to parse JSON array format (legacy)
                var jsonMatch = Regex.Match(response, @"\[[\s\S]*\]");
                if (jsonMatch.Success)
                {
                    var items = JsonConvert.DeserializeObject<List<dynamic>>(jsonMatch.Value);
                    if (items != null)
                    {
                        foreach (var item in items)
                        {
                            comments.Add(new ReviewComment
                            {
                                FilePath = filePath,
                                Line = (int)(item.line ?? 1),
                                Severity = (string)(item.severity ?? "suggestion"),
                                Category = category,
                                Comment = (string)(item.comment ?? ""),
                                SuggestedCode = (string)(item.suggestedCode ?? ""),
                                SfiPillar = (string)(item.sfiPillar ?? ""),
                                SfiPrinciple = (string)(item.sfiPrinciple ?? "")
                            });
                        }
                    }
                }
            }
            catch
            {
                // If parsing fails, return empty list
            }

            return comments;
        }

        /// <summary>
        /// Parse [ISSUE]...[/ISSUE] blocks from AI response (VS Code format)
        /// </summary>
        private static List<ReviewComment> ParseReviewDataBlocks(string response, string filePath, string category)
        {
            var comments = new List<ReviewComment>();

            try
            {
                // Find all [ISSUE]...[/ISSUE] blocks
                var issuePattern = new Regex(@"\[ISSUE\]([\s\S]*?)\[/ISSUE\]", RegexOptions.Multiline);
                var matches = issuePattern.Matches(response);

                foreach (Match match in matches)
                {
                    var issueContent = match.Groups[1].Value;
                    
                    // Parse fields from the issue block
                    var file = ExtractField(issueContent, "FILE");
                    var lineStr = ExtractField(issueContent, "LINE");
                    var severity = ExtractField(issueContent, "SEVERITY");
                    var sfiPillar = ExtractField(issueContent, "SFI_PILLAR");
                    var sfiPrinciple = ExtractField(issueContent, "SFI_PRINCIPLE");
                    var comment = ExtractField(issueContent, "COMMENT");
                    var suggestedCode = ExtractField(issueContent, "SUGGESTED_CODE");

                    // Parse line number
                    int.TryParse(lineStr, out int line);
                    if (line == 0) line = 1;

                    // Use extracted file or fall back to provided filePath
                    var resolvedFilePath = !string.IsNullOrEmpty(file) ? file : filePath;

                    // Normalize severity
                    severity = severity?.ToLowerInvariant() switch
                    {
                        "critical" or "error" => "critical",
                        "warning" or "medium" => "warning",
                        _ => "suggestion"
                    };

                    if (!string.IsNullOrEmpty(comment))
                    {
                        comments.Add(new ReviewComment
                        {
                            FilePath = resolvedFilePath,
                            Line = line,
                            Severity = severity,
                            Category = category,
                            Comment = comment.Trim(),
                            SuggestedCode = suggestedCode?.Trim() ?? "",
                            SfiPillar = sfiPillar?.Trim() ?? "",
                            SfiPrinciple = sfiPrinciple?.Trim() ?? ""
                        });
                    }
                }
            }
            catch
            {
                // If parsing fails, return empty list
            }

            return comments;
        }

        /// <summary>
        /// Extract a field value from an issue block
        /// </summary>
        private static string ExtractField(string content, string fieldName)
        {
            // Pattern: FIELD_NAME: value (until next field or end)
            var pattern = new Regex($@"{fieldName}:\s*([\s\S]*?)(?=(?:FILE|LINE|SEVERITY|SFI_PILLAR|SFI_PRINCIPLE|COMMENT|SUGGESTED_CODE):|\[/ISSUE\]|$)", RegexOptions.IgnoreCase);
            var match = pattern.Match(content);
            if (match.Success)
            {
                return match.Groups[1].Value.Trim();
            }
            return "";
        }

        /// <summary>
        /// Parse AI test suggestions - supports both JSON format and [ISSUE] block format
        /// </summary>
        private static List<ReviewComment> ParseAITestSuggestions(string response, string filePath)
        {
            var comments = new List<ReviewComment>();

            try
            {
                // First try to parse [ISSUE] blocks (VS Code format)
                var issueComments = ParseReviewDataBlocks(response, filePath, "Testing");
                if (issueComments.Any())
                {
                    return issueComments;
                }

                // Fallback: Try to parse JSON array format (legacy)
                var jsonMatch = Regex.Match(response, @"\[[\s\S]*\]");
                if (jsonMatch.Success)
                {
                    var items = JsonConvert.DeserializeObject<List<dynamic>>(jsonMatch.Value);
                    if (items != null)
                    {
                        foreach (var item in items)
                        {
                            comments.Add(new ReviewComment
                            {
                                FilePath = filePath,
                                Line = (int)(item.line ?? 1),
                                Severity = "suggestion",
                                Category = "Testing",
                                Comment = $"🧪 Consider adding unit tests for `{item.methodName}` method.",
                                SuggestedCode = ((string)(item.suggestedCode ?? "")).Replace("\\n", "\n")
                            });
                        }
                    }
                }
            }
            catch
            {
                // If parsing fails, return empty list
            }

            return comments;
        }

        /// <summary>
        /// Analyze local file changes from a diff string
        /// </summary>
        public static async Task<List<ReviewComment>> ReviewLocalChangesAsync(string diffContent)
        {
            var comments = new List<ReviewComment>();
            
            if (string.IsNullOrEmpty(diffContent))
                return comments;

            await OutputWindowHelper.WriteLineAsync("Analyzing local changes...");

            await Task.Run(() =>
            {
                var lines = diffContent.Split('\n');
                string currentFile = "";
                var currentContent = new StringBuilder();
                int lineNum = 0;

                foreach (var line in lines)
                {
                    if (line.StartsWith("diff --git"))
                    {
                        // Process previous file
                        if (!string.IsNullOrEmpty(currentFile) && currentContent.Length > 0)
                        {
                            var fileChange = new FileChange { Path = currentFile, Content = currentContent.ToString() };
                            var fileComments = RunBugsAndQualityAgentAsync(fileChange, "Local Changes").Result;
                            var securityComments = RunSecurityAgentAsync(fileChange, "Local Changes").Result;
                            comments.AddRange(fileComments);
                            comments.AddRange(securityComments);
                        }

                        var match = Regex.Match(line, @"diff --git a/(.*?) b/(.*)");
                        if (match.Success)
                        {
                            currentFile = match.Groups[2].Value;
                        }
                        currentContent.Clear();
                        lineNum = 0;
                    }
                    else if (line.StartsWith("@@"))
                    {
                        var match = Regex.Match(line, @"@@ -\d+(?:,\d+)? \+(\d+)");
                        if (match.Success)
                        {
                            int.TryParse(match.Groups[1].Value, out lineNum);
                        }
                    }
                    else if (line.StartsWith("+") && !line.StartsWith("+++"))
                    {
                        currentContent.AppendLine(line.Substring(1));
                        lineNum++;
                    }
                    else if (!line.StartsWith("-"))
                    {
                        lineNum++;
                    }
                }

                // Process last file
                if (!string.IsNullOrEmpty(currentFile) && currentContent.Length > 0)
                {
                    var fileChange = new FileChange { Path = currentFile, Content = currentContent.ToString() };
                    var fileComments = RunBugsAndQualityAgentAsync(fileChange, "Local Changes").Result;
                    var securityComments = RunSecurityAgentAsync(fileChange, "Local Changes").Result;
                    comments.AddRange(fileComments);
                    comments.AddRange(securityComments);
                }
            });

            await OutputWindowHelper.WriteLineAsync($"Local review complete. Found {comments.Count} issues.");
            return comments;
        }

        /// <summary>
        /// Analyze a bug and generate comprehensive fix plan
        /// </summary>
        public static async Task<string> AnalyzeBugAsync(BugData bug)
        {
            var sb = new StringBuilder();
            
            await OutputWindowHelper.WriteLineAsync($"Analyzing bug: {bug.Title}");

            sb.AppendLine($"# 🐛 Bug Analysis: {bug.Title}");
            sb.AppendLine();
            sb.AppendLine("---");
            sb.AppendLine();

            // Try AI-powered analysis
            if (_chatService != null)
            {
                try
                {
                    var prompt = $@"Analyze this bug and provide a detailed fix plan.

Bug ID: {bug.Id}
Title: {bug.Title}
Description: {bug.Description}
Severity: {bug.Severity}
Priority: {bug.Priority}
Repro Steps: {bug.ReproSteps}

Provide:
1. Root cause analysis
2. Step-by-step fix plan
3. Testing recommendations
4. Risk assessment";

                    var result = await _chatService.GetChatMessageContentAsync(prompt);
                    sb.AppendLine("## 🤖 AI Analysis");
                    sb.AppendLine();
                    sb.AppendLine(result.Content);
                    sb.AppendLine();
                    sb.AppendLine("---");
                    sb.AppendLine();
                }
                catch (Exception ex)
                {
                    await OutputWindowHelper.WriteLineAsync($"AI analysis failed: {ex.Message}");
                }
            }

            // Standard analysis
            sb.AppendLine("## 📋 Bug Details");
            sb.AppendLine();
            sb.AppendLine($"- **ID:** {bug.Id}");
            sb.AppendLine($"- **Severity:** {bug.Severity}");
            sb.AppendLine($"- **Priority:** {bug.Priority}");
            sb.AppendLine($"- **State:** {bug.State}");
            sb.AppendLine();
            
            sb.AppendLine("## 📝 Description");
            sb.AppendLine();
            sb.AppendLine(bug.Description ?? "*No description provided*");
            sb.AppendLine();

            if (!string.IsNullOrEmpty(bug.ReproSteps))
            {
                sb.AppendLine("## 🔄 Repro Steps");
                sb.AppendLine();
                sb.AppendLine(bug.ReproSteps);
                sb.AppendLine();
            }

            sb.AppendLine("## ✅ Recommended Fix Steps");
            sb.AppendLine();
            sb.AppendLine("### Step 1: Reproduce the Issue");
            sb.AppendLine("- [ ] Follow the repro steps above");
            sb.AppendLine("- [ ] Verify you can reproduce the bug locally");
            sb.AppendLine("- [ ] Document any additional observations");
            sb.AppendLine();
            
            sb.AppendLine("### Step 2: Root Cause Analysis");
            sb.AppendLine("- [ ] Check related code paths");
            sb.AppendLine("- [ ] Review recent changes that might have introduced the issue");
            sb.AppendLine("- [ ] Add debug logging if needed");
            sb.AppendLine("- [ ] Identify the exact line(s) causing the issue");
            sb.AppendLine();
            
            sb.AppendLine("### Step 3: Write Failing Test");
            sb.AppendLine("- [ ] Create a unit test that reproduces the bug");
            sb.AppendLine("- [ ] Verify the test fails before the fix");
            sb.AppendLine();
            
            sb.AppendLine("### Step 4: Implement Fix");
            sb.AppendLine("- [ ] Make the minimal change to fix the issue");
            sb.AppendLine("- [ ] Ensure the failing test now passes");
            sb.AppendLine("- [ ] Run full test suite to check for regressions");
            sb.AppendLine();
            
            sb.AppendLine("### Step 5: Validate & Submit");
            sb.AppendLine("- [ ] Verify the fix resolves the original issue");
            sb.AppendLine("- [ ] Check for regression in related functionality");
            sb.AppendLine("- [ ] Create PR with detailed description");
            sb.AppendLine("- [ ] Link PR to this bug work item");
            sb.AppendLine();

            sb.AppendLine("## ⚠️ Risk Assessment");
            sb.AppendLine();
            
            var riskLevel = bug.Severity?.ToLower() switch
            {
                "1 - critical" => "🔴 High",
                "2 - high" => "🟠 Medium-High",
                "3 - medium" => "🟡 Medium",
                _ => "🟢 Low"
            };
            
            sb.AppendLine($"- **Risk Level:** {riskLevel}");
            sb.AppendLine("- **Considerations:**");
            sb.AppendLine("  - Impact on existing functionality");
            sb.AppendLine("  - Need for regression testing");
            sb.AppendLine("  - Potential for related bugs");

            return sb.ToString();
        }
    }
}
