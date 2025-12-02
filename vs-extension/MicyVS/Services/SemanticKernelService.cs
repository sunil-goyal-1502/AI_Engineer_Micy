using System;
using System.Collections.Generic;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading.Tasks;
using Microsoft.SemanticKernel;
using Microsoft.VisualStudio.Shell;

namespace MicyVS.Services
{
    /// <summary>
    /// Service for AI-powered code analysis using Semantic Kernel
    /// </summary>
    public static class SemanticKernelService
    {
        private static MicyPackage? _package;
        private static Kernel? _kernel;

        public static async Task InitializeAsync(MicyPackage package)
        {
            await ThreadHelper.JoinableTaskFactory.SwitchToMainThreadAsync();
            _package = package;

            // Note: Kernel initialization requires API key configuration
            // This is a placeholder - actual implementation would use Azure OpenAI or OpenAI
            await OutputWindowHelper.WriteLineAsync("Semantic Kernel service initialized.");
        }

        /// <summary>
        /// Perform multi-agent code review on PR files
        /// </summary>
        public static async Task<List<ReviewComment>> ReviewCodeAsync(
            PullRequestData pr,
            IProgress<string>? progress = null)
        {
            var comments = new List<ReviewComment>();

            progress?.Report("Starting multi-agent code review...");

            foreach (var file in pr.Files)
            {
                if (string.IsNullOrEmpty(file.Content))
                    continue;

                progress?.Report($"Reviewing {file.Path}...");

                // Run specialized agents
                var bugsComments = await RunBugsAndQualityAgentAsync(file);
                var securityComments = await RunSecurityAgentAsync(file);
                var dryComments = await RunDRYAgentAsync(file);
                var testComments = await RunTestingAgentAsync(file);

                comments.AddRange(bugsComments);
                comments.AddRange(securityComments);
                comments.AddRange(dryComments);
                comments.AddRange(testComments);
            }

            progress?.Report($"Review complete. Found {comments.Count} issues.");
            return comments;
        }

        /// <summary>
        /// Bugs & Quality Agent - Find logic errors, code quality issues
        /// </summary>
        private static async Task<List<ReviewComment>> RunBugsAndQualityAgentAsync(FileChange file)
        {
            var comments = new List<ReviewComment>();

            await Task.Run(() =>
            {
                // Pattern-based analysis (placeholder for LLM-based analysis)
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
                            // Check if there's null checking nearby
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
                            Comment = "Empty catch block swallows exceptions silently. Consider logging the error or rethrowing.",
                            SuggestedCode = "catch (Exception ex)\n{\n    // Log the exception\n    logger.LogError(ex, \"Error occurred\");\n    throw;\n}"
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
                            Comment = "Found TODO/FIXME comment. Consider addressing this before merging or creating a work item to track it."
                        });
                    }
                }
            });

            return comments;
        }

        /// <summary>
        /// Security Agent - Find security vulnerabilities with SFI mapping
        /// </summary>
        private static async Task<List<ReviewComment>> RunSecurityAgentAsync(FileChange file)
        {
            var comments = new List<ReviewComment>();

            await Task.Run(() =>
            {
                var lines = file.Content?.Split('\n') ?? Array.Empty<string>();

                for (int i = 0; i < lines.Length; i++)
                {
                    var line = lines[i];
                    var lineNum = i + 1;

                    // Hardcoded secrets
                    if (Regex.IsMatch(line, @"(password|secret|api[_-]?key|token)\s*=\s*[""'][^""']+[""']", RegexOptions.IgnoreCase))
                    {
                        comments.Add(new ReviewComment
                        {
                            FilePath = file.Path,
                            Line = lineNum,
                            Severity = "critical",
                            Comment = "Potential hardcoded secret detected. Secrets should be stored in secure configuration (Azure Key Vault, environment variables).",
                            SfiPillar = "Protect Identities and Secrets",
                            SfiPrinciple = "Secure by Default"
                        });
                    }

                    // SQL Injection
                    if (Regex.IsMatch(line, @"(SELECT|INSERT|UPDATE|DELETE).*\+.*\+", RegexOptions.IgnoreCase) ||
                        Regex.IsMatch(line, @"\$"".*SELECT.*\{", RegexOptions.IgnoreCase))
                    {
                        comments.Add(new ReviewComment
                        {
                            FilePath = file.Path,
                            Line = lineNum,
                            Severity = "critical",
                            Comment = "Potential SQL injection vulnerability. Use parameterized queries instead of string concatenation.",
                            SfiPillar = "Protect Engineering Systems",
                            SfiPrinciple = "Secure by Design",
                            SuggestedCode = "// Use parameterized queries:\nvar cmd = new SqlCommand(\"SELECT * FROM Users WHERE Id = @id\");\ncmd.Parameters.AddWithValue(\"@id\", userId);"
                        });
                    }

                    // Insecure HTTP
                    if (Regex.IsMatch(line, @"http://(?!localhost|127\.0\.0\.1)", RegexOptions.IgnoreCase))
                    {
                        comments.Add(new ReviewComment
                        {
                            FilePath = file.Path,
                            Line = lineNum,
                            Severity = "warning",
                            Comment = "Insecure HTTP URL detected. Use HTTPS for secure communication.",
                            SfiPillar = "Protect Networks",
                            SfiPrinciple = "Secure by Default",
                            SuggestedCode = line.Replace("http://", "https://")
                        });
                    }

                    // Weak cryptography
                    if (Regex.IsMatch(line, @"(MD5|SHA1|DES)\.", RegexOptions.IgnoreCase))
                    {
                        comments.Add(new ReviewComment
                        {
                            FilePath = file.Path,
                            Line = lineNum,
                            Severity = "critical",
                            Comment = "Weak cryptographic algorithm detected. Use SHA-256 or stronger.",
                            SfiPillar = "Protect Identities and Secrets",
                            SfiPrinciple = "Secure by Design"
                        });
                    }
                }
            });

            return comments;
        }

        /// <summary>
        /// DRY Agent - Find code duplication
        /// </summary>
        private static async Task<List<ReviewComment>> RunDRYAgentAsync(FileChange file)
        {
            var comments = new List<ReviewComment>();

            await Task.Run(() =>
            {
                var lines = file.Content?.Split('\n') ?? Array.Empty<string>();
                var lineHashes = new Dictionary<string, List<int>>();

                // Find duplicate lines (simplified - real implementation would use AST)
                for (int i = 0; i < lines.Length; i++)
                {
                    var trimmed = lines[i].Trim();
                    if (trimmed.Length > 30 && !trimmed.StartsWith("//") && !trimmed.StartsWith("*"))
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
                            Comment = $"Duplicate code detected on lines {string.Join(", ", kvp.Value)}. Consider extracting to a shared method.",
                            SuggestedCode = $"// Extract to a reusable method:\nprivate void ExtractedMethod()\n{{\n    {kvp.Key}\n}}"
                        });
                    }
                }
            });

            return comments;
        }

        /// <summary>
        /// Testing Agent - Suggest unit tests
        /// </summary>
        private static async Task<List<ReviewComment>> RunTestingAgentAsync(FileChange file)
        {
            var comments = new List<ReviewComment>();

            await Task.Run(() =>
            {
                var content = file.Content ?? "";
                
                // Find public methods that might need tests
                var methodMatches = Regex.Matches(content, @"public\s+(?:async\s+)?(?:Task<)?(\w+)>?\s+(\w+)\s*\(([^)]*)\)");
                
                foreach (Match match in methodMatches)
                {
                    var returnType = match.Groups[1].Value;
                    var methodName = match.Groups[2].Value;
                    var parameters = match.Groups[3].Value;

                    // Skip constructors, getters, etc.
                    if (methodName == "Dispose" || methodName.StartsWith("Get") || methodName.StartsWith("Set"))
                        continue;

                    var lineNum = content.Substring(0, match.Index).Split('\n').Length;

                    var testCode = new StringBuilder();
                    testCode.AppendLine("[TestMethod]");
                    testCode.AppendLine($"public async Task {methodName}_Should_WhenCondition()");
                    testCode.AppendLine("{");
                    testCode.AppendLine("    // Arrange");
                    testCode.AppendLine("    var sut = new YourClass();");
                    testCode.AppendLine();
                    testCode.AppendLine("    // Act");
                    testCode.AppendLine($"    var result = await sut.{methodName}(/* parameters */);");
                    testCode.AppendLine();
                    testCode.AppendLine("    // Assert");
                    testCode.AppendLine("    Assert.IsNotNull(result);");
                    testCode.AppendLine("}");

                    comments.Add(new ReviewComment
                    {
                        FilePath = file.Path,
                        Line = lineNum,
                        Severity = "suggestion",
                        Comment = $"Consider adding unit tests for '{methodName}' method.",
                        SuggestedCode = testCode.ToString()
                    });
                }
            });

            // Limit test suggestions
            if (comments.Count > 3)
                return comments.GetRange(0, 3);

            return comments;
        }

        /// <summary>
        /// Analyze local file changes
        /// </summary>
        public static async Task<List<ReviewComment>> ReviewLocalChangesAsync(
            List<FileChange> changes,
            IProgress<string>? progress = null)
        {
            var comments = new List<ReviewComment>();

            progress?.Report("Reviewing local changes...");

            foreach (var file in changes)
            {
                if (string.IsNullOrEmpty(file.Content))
                    continue;

                progress?.Report($"Analyzing {file.Path}...");

                var bugsComments = await RunBugsAndQualityAgentAsync(file);
                var securityComments = await RunSecurityAgentAsync(file);
                var dryComments = await RunDRYAgentAsync(file);

                comments.AddRange(bugsComments);
                comments.AddRange(securityComments);
                comments.AddRange(dryComments);
            }

            progress?.Report($"Local review complete. Found {comments.Count} issues.");
            return comments;
        }
    }
}
