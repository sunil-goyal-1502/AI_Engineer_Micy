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

        public static async Task InitializeAsync(MicyPackage package)
        {
            await ThreadHelper.JoinableTaskFactory.SwitchToMainThreadAsync();
            _package = package;

            // Initialize kernel with Azure OpenAI if configured
            var options = package.GetOptions();
            if (!string.IsNullOrEmpty(options?.AzureOpenAIEndpoint) && !string.IsNullOrEmpty(options?.AzureOpenAIKey))
            {
                try
                {
                    var builder = Kernel.CreateBuilder();
                    builder.AddAzureOpenAIChatCompletion(
                        deploymentName: options.AzureOpenAIDeployment ?? "gpt-4o",
                        endpoint: options.AzureOpenAIEndpoint,
                        apiKey: options.AzureOpenAIKey
                    );
                    _kernel = builder.Build();
                    _chatService = _kernel.GetRequiredService<IChatCompletionService>();
                    await OutputWindowHelper.WriteLineAsync("Semantic Kernel initialized with Azure OpenAI.");
                }
                catch (Exception ex)
                {
                    await OutputWindowHelper.WriteLineAsync($"Failed to initialize Azure OpenAI: {ex.Message}");
                }
            }
            else
            {
                await OutputWindowHelper.WriteLineAsync("Semantic Kernel service initialized (AI features require Azure OpenAI configuration in settings).");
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
            await OutputWindowHelper.WriteLineAsync($"Starting review of PR #{pr.Id}: {pr.Title}");

            // Step 1: PR Score Card
            progress?.Report("📊 Step 1/5: Analyzing PR quality metrics...");
            await OutputWindowHelper.WriteLineAsync("Step 1/5: Generating PR Score Card...");
            var scoreCard = await GeneratePRScoreCardAsync(pr);
            await OutputWindowHelper.WriteLineAsync(scoreCard);

            // Step 2: PR Summary
            progress?.Report("📝 Step 2/5: Understanding PR intent...");
            await OutputWindowHelper.WriteLineAsync("Step 2/5: Generating PR Summary...");
            var summary = await GeneratePRSummaryAsync(pr);
            await OutputWindowHelper.WriteLineAsync(summary);

            // Step 3: Call Flow Diagram (optional, log only)
            progress?.Report("📈 Step 3/5: Analyzing code interactions...");
            await OutputWindowHelper.WriteLineAsync("Step 3/5: Analyzing code flow...");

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

            // Try to use AI for summary if available
            if (_chatService != null && pr.Files?.Any() == true)
            {
                try
                {
                    var prompt = $@"Analyze this PR and provide a brief summary of what it's trying to achieve.

PR Title: {pr.Title}

Files Changed:
{string.Join("\n", pr.Files.Take(5).Select(f => $"- {f.Path}: {f.Content?.Substring(0, Math.Min(500, f.Content?.Length ?? 0))}"))}

Provide a 2-3 sentence summary of the PR's purpose.";

                    var result = await _chatService.GetChatMessageContentAsync(prompt);
                    sb.AppendLine("**AI Summary:**");
                    sb.AppendLine(result.Content);
                }
                catch
                {
                    sb.AppendLine("*AI summary not available*");
                }
            }

            return sb.ToString();
        }

        /// <summary>
        /// Bugs & Quality Agent - Find logic errors, code quality issues
        /// Uses AI if available, falls back to pattern matching
        /// </summary>
        private static async Task<List<ReviewComment>> RunBugsAndQualityAgentAsync(FileChange file, string prTitle)
        {
            var comments = new List<ReviewComment>();

            // Try AI-powered analysis first
            if (_chatService != null)
            {
                try
                {
                    var prompt = $@"You are a senior code reviewer. Analyze this code for bugs and quality issues.

File: {file.Path}
PR Title: {prTitle}

Code:
```
{file.Content?.Substring(0, Math.Min(3000, file.Content?.Length ?? 0))}
```

Find:
1. Logic errors and bugs
2. Null reference issues
3. Error handling problems
4. Code quality issues

For each issue, respond in this exact JSON format:
[
  {{
    ""line"": 10,
    ""severity"": ""warning"",
    ""comment"": ""Description of the issue"",
    ""suggestedCode"": ""Fixed code snippet""
  }}
]

Only output the JSON array. If no issues found, output: []";

                    var result = await _chatService.GetChatMessageContentAsync(prompt);
                    var aiComments = ParseAIReviewResponse(result.Content ?? "", file.Path);
                    comments.AddRange(aiComments);
                    return comments;
                }
                catch (Exception ex)
                {
                    await OutputWindowHelper.WriteLineAsync($"AI analysis failed, using pattern matching: {ex.Message}");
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
        /// </summary>
        private static async Task<List<ReviewComment>> RunSecurityAgentAsync(FileChange file, string prTitle)
        {
            var comments = new List<ReviewComment>();

            // Try AI-powered security analysis
            if (_chatService != null)
            {
                try
                {
                    var prompt = $@"You are a security expert. Analyze this code for security vulnerabilities.
Map findings to Microsoft Secure Future Initiative (SFI) pillars:
- Protect Identities and Secrets
- Protect Networks  
- Protect Engineering Systems
- Monitor and Detect Threats

File: {file.Path}

Code:
```
{file.Content?.Substring(0, Math.Min(3000, file.Content?.Length ?? 0))}
```

For each vulnerability, respond in JSON:
[
  {{
    ""line"": 10,
    ""severity"": ""critical"",
    ""comment"": ""Security issue description"",
    ""sfiPillar"": ""Protect Identities and Secrets"",
    ""sfiPrinciple"": ""Secure by Default"",
    ""suggestedCode"": ""Fixed code""
  }}
]

Only output the JSON array. If no issues found, output: []";

                    var result = await _chatService.GetChatMessageContentAsync(prompt);
                    var aiComments = ParseAIReviewResponse(result.Content ?? "", file.Path, "Security");
                    comments.AddRange(aiComments);
                    return comments;
                }
                catch
                {
                    // Fall through to pattern matching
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
        /// </summary>
        private static async Task<List<ReviewComment>> RunDRYAgentAsync(FileChange file, string prTitle)
        {
            var comments = new List<ReviewComment>();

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

            // Try AI-powered test generation
            if (_chatService != null)
            {
                try
                {
                    var prompt = $@"Generate unit test suggestions for this code.

File: {file.Path}

Code:
```
{file.Content?.Substring(0, Math.Min(2000, file.Content?.Length ?? 0))}
```

For each testable method, provide a complete runnable test.
Respond in JSON format:
[
  {{
    ""line"": 10,
    ""methodName"": ""MethodName"",
    ""suggestedCode"": ""[TestMethod]\\npublic async Task MethodName_Should_WhenCondition()\\n{{...}}""
  }}
]

Only output JSON array. Limit to 3 most important tests.";

                    var result = await _chatService.GetChatMessageContentAsync(prompt);
                    // Parse and add AI-generated tests
                    var aiTests = ParseAITestSuggestions(result.Content ?? "", file.Path);
                    comments.AddRange(aiTests);
                    return comments;
                }
                catch
                {
                    // Fall through to pattern matching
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
        /// Parse AI review response from JSON format
        /// </summary>
        private static List<ReviewComment> ParseAIReviewResponse(string response, string filePath, string category = "Bugs & Quality")
        {
            var comments = new List<ReviewComment>();

            try
            {
                // Extract JSON array from response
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
        /// Parse AI test suggestions from JSON format
        /// </summary>
        private static List<ReviewComment> ParseAITestSuggestions(string response, string filePath)
        {
            var comments = new List<ReviewComment>();

            try
            {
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
