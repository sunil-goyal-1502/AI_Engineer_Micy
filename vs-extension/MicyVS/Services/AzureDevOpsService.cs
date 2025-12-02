using System;
using System.Net.Http;
using System.Net.Http.Headers;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
using Azure.Core;
using Azure.Identity;
using Microsoft.VisualStudio.Shell;
using Newtonsoft.Json;
using Newtonsoft.Json.Linq;

namespace MicyVS.Services
{
    /// <summary>
    /// Service for interacting with Azure DevOps REST API
    /// </summary>
    public static class AzureDevOpsService
    {
        private static MicyPackage? _package;
        private static HttpClient? _httpClient;
        private static string? _cachedToken;
        private static DateTime _tokenExpiry = DateTime.MinValue;
        private static readonly string[] AzureDevOpsScopes = new[] { "499b84ac-1321-427f-aa17-267ca6975798/.default" }; // Azure DevOps scope

        public static async Task InitializeAsync(MicyPackage package)
        {
            await ThreadHelper.JoinableTaskFactory.SwitchToMainThreadAsync();
            _package = package;
            _httpClient = new HttpClient();
        }

        /// <summary>
        /// Get the authorization header for API calls
        /// </summary>
        public static async Task<AuthenticationHeaderValue?> GetAuthHeaderAsync()
        {
            await ThreadHelper.JoinableTaskFactory.SwitchToMainThreadAsync();

            var options = _package?.GetOptions();
            if (options == null) return null;

            if (options.AuthenticationMethod == AuthMethod.MicrosoftSSO)
            {
                // For SSO, we need to use Visual Studio's built-in authentication
                var token = await GetMicrosoftSSOTokenAsync();
                if (!string.IsNullOrEmpty(token))
                {
                    return new AuthenticationHeaderValue("Bearer", token);
                }
            }
            else if (options.AuthenticationMethod == AuthMethod.PAT)
            {
                if (!string.IsNullOrWhiteSpace(options.AdoPat))
                {
                    var credentials = Convert.ToBase64String(Encoding.ASCII.GetBytes($":{options.AdoPat}"));
                    return new AuthenticationHeaderValue("Basic", credentials);
                }
            }

            return null;
        }

        /// <summary>
        /// Get Microsoft SSO token using Azure Identity with Visual Studio credential chain
        /// </summary>
        private static async Task<string?> GetMicrosoftSSOTokenAsync()
        {
            try
            {
                // Check if we have a valid cached token
                if (!string.IsNullOrEmpty(_cachedToken) && DateTime.UtcNow < _tokenExpiry)
                {
                    return _cachedToken;
                }

                await OutputWindowHelper.WriteLineAsync("SSO: Acquiring token using Visual Studio credentials...");

                // Use a credential chain that tries Visual Studio credentials first,
                // then falls back to other Azure identity mechanisms
                var credentialOptions = new DefaultAzureCredentialOptions
                {
                    ExcludeEnvironmentCredential = true,
                    ExcludeWorkloadIdentityCredential = true,
                    ExcludeManagedIdentityCredential = true,
                    ExcludeAzureCliCredential = false,       // Allow Azure CLI as backup
                    ExcludeVisualStudioCredential = false,   // Use VS credentials (primary)
                    ExcludeVisualStudioCodeCredential = false, // Allow VS Code as backup
                    ExcludeInteractiveBrowserCredential = false, // Allow browser login as last resort
                    ExcludeSharedTokenCacheCredential = false,
                    // Tenant ID can be set if needed
                    // TenantId = "your-tenant-id"
                };

                var credential = new DefaultAzureCredential(credentialOptions);
                
                // Request token for Azure DevOps
                var tokenRequestContext = new TokenRequestContext(AzureDevOpsScopes);
                var token = await credential.GetTokenAsync(tokenRequestContext, CancellationToken.None);

                _cachedToken = token.Token;
                _tokenExpiry = token.ExpiresOn.UtcDateTime.AddMinutes(-5); // Refresh 5 minutes early

                await OutputWindowHelper.WriteLineAsync("SSO: Token acquired successfully!");
                return _cachedToken;
            }
            catch (CredentialUnavailableException ex)
            {
                await OutputWindowHelper.WriteLineAsync($"SSO: No credentials available - {ex.Message}");
                await OutputWindowHelper.WriteLineAsync("SSO: Please sign in to Visual Studio with your Microsoft account (File > Account Settings)");
                return null;
            }
            catch (AuthenticationFailedException ex)
            {
                await OutputWindowHelper.WriteLineAsync($"SSO: Authentication failed - {ex.Message}");
                return null;
            }
            catch (Exception ex)
            {
                await OutputWindowHelper.WriteLineAsync($"SSO authentication error: {ex.Message}");
                return null;
            }
        }

        /// <summary>
        /// Force re-authentication by clearing cached token
        /// </summary>
        public static void ClearCachedToken()
        {
            _cachedToken = null;
            _tokenExpiry = DateTime.MinValue;
        }

        /// <summary>
        /// Get Azure DevOps token using VS account manager
        /// </summary>
        private static async Task<string?> GetAzureDevOpsTokenFromVSAsync()
        {
            // Delegate to the SSO method
            return await GetMicrosoftSSOTokenAsync();
        }

        /// <summary>
        /// Parse an Azure DevOps URL to extract components
        /// </summary>
        public static ParsedAdoUrl? ParseUrl(string url)
        {
            try
            {
                if (!url.Contains("dev.azure.com") && !url.Contains("visualstudio.com"))
                    return null;

                var uri = new Uri(url);
                var pathParts = uri.AbsolutePath.Split(new[] { '/' }, StringSplitOptions.RemoveEmptyEntries);

                var result = new ParsedAdoUrl();

                // Parse dev.azure.com format: /org/project/_git/repo/pullrequest/123
                if (url.Contains("dev.azure.com"))
                {
                    if (pathParts.Length >= 1)
                        result.Organization = $"https://dev.azure.com/{pathParts[0]}";
                    if (pathParts.Length >= 2)
                        result.Project = pathParts[1];

                    // Extract repo name
                    var gitIndex = Array.IndexOf(pathParts, "_git");
                    if (gitIndex != -1 && pathParts.Length > gitIndex + 1)
                        result.RepoName = pathParts[gitIndex + 1].Split('?')[0];

                    // Extract PR ID
                    var prIndex = Array.IndexOf(pathParts, "pullrequest");
                    if (prIndex != -1 && pathParts.Length > prIndex + 1)
                        result.PullRequestId = pathParts[prIndex + 1].Split('?')[0];

                    // Extract Work Item ID
                    var editIndex = Array.IndexOf(pathParts, "edit");
                    if (Array.IndexOf(pathParts, "_workitems") != -1 && editIndex != -1 && pathParts.Length > editIndex + 1)
                        result.WorkItemId = pathParts[editIndex + 1].Split('?')[0];
                }
                // Parse visualstudio.com format: /project/_git/repo/pullrequest/123
                else if (url.Contains("visualstudio.com"))
                {
                    var hostParts = uri.Host.Split('.');
                    result.Organization = $"https://{hostParts[0]}.visualstudio.com";

                    if (pathParts.Length >= 1)
                        result.Project = pathParts[0];

                    // Extract repo name
                    var gitIndex = Array.IndexOf(pathParts, "_git");
                    if (gitIndex != -1 && pathParts.Length > gitIndex + 1)
                        result.RepoName = pathParts[gitIndex + 1].Split('?')[0];

                    // Extract PR ID
                    var prIndex = Array.IndexOf(pathParts, "pullrequest");
                    if (prIndex != -1 && pathParts.Length > prIndex + 1)
                        result.PullRequestId = pathParts[prIndex + 1].Split('?')[0];

                    // Extract Work Item ID
                    var editIndex = Array.IndexOf(pathParts, "edit");
                    if (Array.IndexOf(pathParts, "_workitems") != -1 && editIndex != -1 && pathParts.Length > editIndex + 1)
                        result.WorkItemId = pathParts[editIndex + 1].Split('?')[0];
                }

                return result;
            }
            catch
            {
                return null;
            }
        }

        /// <summary>
        /// Fetch PR data from Azure DevOps
        /// </summary>
        public static async Task<PullRequestData?> FetchPullRequestAsync(string prUrl)
        {
            var parsed = ParseUrl(prUrl);
            if (parsed == null || string.IsNullOrEmpty(parsed.PullRequestId))
            {
                await OutputWindowHelper.WriteLineAsync("Invalid PR URL format");
                return null;
            }

            var authHeader = await GetAuthHeaderAsync();
            if (authHeader == null)
            {
                await OutputWindowHelper.WriteLineAsync("Authentication failed. Please configure in Tools > Options > AI Engineer Micy");
                return null;
            }

            try
            {
                _httpClient!.DefaultRequestHeaders.Authorization = authHeader;
                _httpClient.DefaultRequestHeaders.Accept.Add(new MediaTypeWithQualityHeaderValue("application/json"));

                var apiUrl = $"{parsed.Organization}/{parsed.Project}/_apis/git/pullrequests/{parsed.PullRequestId}?api-version=7.0";
                var response = await _httpClient.GetStringAsync(apiUrl);
                var json = JObject.Parse(response);

                var prData = new PullRequestData
                {
                    Id = json["pullRequestId"]?.ToString() ?? "",
                    Title = json["title"]?.ToString() ?? "",
                    Description = json["description"]?.ToString() ?? "",
                    Author = json["createdBy"]?["displayName"]?.ToString() ?? "",
                    SourceBranch = json["sourceRefName"]?.ToString()?.Replace("refs/heads/", "") ?? "",
                    TargetBranch = json["targetRefName"]?.ToString()?.Replace("refs/heads/", "") ?? "",
                    RepoId = json["repository"]?["id"]?.ToString() ?? "",
                    Organization = parsed.Organization,
                    Project = parsed.Project
                };

                // Fetch file changes
                prData.Files = await FetchPRFilesAsync(parsed, prData.RepoId);

                return prData;
            }
            catch (Exception ex)
            {
                await OutputWindowHelper.WriteLineAsync($"Error fetching PR: {ex.Message}");
                return null;
            }
        }

        /// <summary>
        /// Fetch files changed in a PR
        /// </summary>
        private static async Task<System.Collections.Generic.List<FileChange>> FetchPRFilesAsync(ParsedAdoUrl parsed, string repoId)
        {
            var files = new System.Collections.Generic.List<FileChange>();

            await OutputWindowHelper.WriteLineAsync($"[FetchPRFiles] ===== STARTING =====");
            await OutputWindowHelper.WriteLineAsync($"[FetchPRFiles] Repo ID: {repoId}");
            await OutputWindowHelper.WriteLineAsync($"[FetchPRFiles] PR ID: {parsed.PullRequestId}");
            
            try
            {
                var authHeader = await GetAuthHeaderAsync();
                _httpClient!.DefaultRequestHeaders.Authorization = authHeader;

                // Get iterations
                var iterUrl = $"{parsed.Organization}/{parsed.Project}/_apis/git/repositories/{repoId}/pullrequests/{parsed.PullRequestId}/iterations?api-version=7.0";
                await OutputWindowHelper.WriteLineAsync($"[FetchPRFiles] Fetching iterations from: {iterUrl}");
                
                var iterResponse = await _httpClient.GetStringAsync(iterUrl);
                await OutputWindowHelper.WriteLineAsync($"[FetchPRFiles] Got iteration response ({iterResponse.Length} chars)");
                
                var iterJson = JObject.Parse(iterResponse);
                var iterations = iterJson["value"] as JArray;

                if (iterations == null || iterations.Count == 0)
                {
                    await OutputWindowHelper.WriteLineAsync($"[FetchPRFiles] No iterations found");
                    return files;
                }

                await OutputWindowHelper.WriteLineAsync($"[FetchPRFiles] Found {iterations.Count} iterations");
                var latestIteration = iterations[iterations.Count - 1]["id"]?.ToString();
                await OutputWindowHelper.WriteLineAsync($"[FetchPRFiles] Latest iteration ID: {latestIteration}");

                // Get changes
                var changesUrl = $"{parsed.Organization}/{parsed.Project}/_apis/git/repositories/{repoId}/pullrequests/{parsed.PullRequestId}/iterations/{latestIteration}/changes?api-version=7.0";
                await OutputWindowHelper.WriteLineAsync($"[FetchPRFiles] Fetching changes from: {changesUrl}");
                
                var changesResponse = await _httpClient.GetStringAsync(changesUrl);
                await OutputWindowHelper.WriteLineAsync($"[FetchPRFiles] Got changes response ({changesResponse.Length} chars)");
                
                var changesJson = JObject.Parse(changesResponse);
                var changeEntries = changesJson["changeEntries"] as JArray;

                if (changeEntries == null)
                {
                    await OutputWindowHelper.WriteLineAsync($"[FetchPRFiles] No changeEntries found in response");
                    return files;
                }
                
                await OutputWindowHelper.WriteLineAsync($"[FetchPRFiles] Found {changeEntries.Count} change entries");

                int entryIndex = 0;
                foreach (var change in changeEntries)
                {
                    try
                    {
                        await OutputWindowHelper.WriteLineAsync($"[FetchPRFiles] Processing entry {entryIndex}: {change.ToString().Substring(0, Math.Min(200, change.ToString().Length))}...");
                        
                        // Handle changeType - it can be int or string depending on API version
                        var changeTypeValue = change["changeType"];
                        int changeTypeInt = 2; // default to "edit"
                        if (changeTypeValue != null)
                        {
                            await OutputWindowHelper.WriteLineAsync($"[FetchPRFiles] changeType value: {changeTypeValue}, type: {changeTypeValue.Type}");
                            
                            if (changeTypeValue.Type == Newtonsoft.Json.Linq.JTokenType.Integer)
                            {
                                changeTypeInt = changeTypeValue.Value<int>();
                            }
                            else if (changeTypeValue.Type == Newtonsoft.Json.Linq.JTokenType.String)
                            {
                                // Map string values to int
                                var changeTypeStr = changeTypeValue.Value<string>()?.ToLower() ?? "";
                                changeTypeInt = changeTypeStr switch
                                {
                                    "add" => 1,
                                    "edit" => 2,
                                    "delete" => 16,
                                    "rename" => 4,
                                    _ => 2
                                };
                            }
                            else
                            {
                                // Try to parse as string first
                                await OutputWindowHelper.WriteLineAsync($"[FetchPRFiles] Unknown changeType format, using default");
                            }
                        }

                        var file = new FileChange
                        {
                            Path = change["item"]?["path"]?.ToString() ?? "",
                            ChangeType = GetChangeTypeLabel(changeTypeInt),
                            ObjectId = change["item"]?["objectId"]?.ToString()
                        };
                        
                        await OutputWindowHelper.WriteLineAsync($"[FetchPRFiles] Created file: {file.Path} ({file.ChangeType})");

                        // Fetch content for non-deleted files (limit to first 8)
                        if (files.Count < 8 && file.ChangeType != "delete" && !string.IsNullOrEmpty(file.ObjectId))
                        {
                            try
                            {
                                var contentUrl = $"{parsed.Organization}/{parsed.Project}/_apis/git/repositories/{repoId}/blobs/{file.ObjectId}?api-version=7.0&$format=text";
                                file.Content = await _httpClient.GetStringAsync(contentUrl);
                                if (file.Content.Length > 5000)
                                    file.Content = file.Content.Substring(0, 5000) + "\n... (truncated)";
                            }
                            catch (Exception contentEx)
                            {
                                await OutputWindowHelper.WriteLineAsync($"[FetchPRFiles] Error fetching content: {contentEx.Message}");
                            }
                        }

                        files.Add(file);
                        entryIndex++;
                    }
                    catch (Exception entryEx)
                    {
                        await OutputWindowHelper.WriteLineAsync($"[FetchPRFiles] Error processing entry {entryIndex}: {entryEx.Message}");
                        await OutputWindowHelper.WriteLineAsync($"[FetchPRFiles] Entry content: {change}");
                        entryIndex++;
                    }
                }
            }
            catch (Exception ex)
            {
                await OutputWindowHelper.WriteLineAsync($"[v2] Error fetching PR files: {ex.Message}");
                await OutputWindowHelper.WriteLineAsync($"[v2] Stack trace: {ex.StackTrace}");
                await OutputWindowHelper.WriteLineAsync($"[v2] Full exception: {ex}");
            }

            return files;
        }

        /// <summary>
        /// Fetch bug/work item details from Azure DevOps
        /// </summary>
        public static async Task<WorkItemData?> FetchWorkItemAsync(string workItemIdOrUrl)
        {
            string? workItemId;
            string? organization;
            string? project;

            var parsed = ParseUrl(workItemIdOrUrl);
            if (parsed != null && !string.IsNullOrEmpty(parsed.WorkItemId))
            {
                workItemId = parsed.WorkItemId;
                organization = parsed.Organization;
                project = parsed.Project;
            }
            else
            {
                // Assume it's just an ID - use configured org
                await ThreadHelper.JoinableTaskFactory.SwitchToMainThreadAsync();
                var options = _package?.GetOptions();
                if (options == null || !options.IsConfigured)
                {
                    await OutputWindowHelper.WriteLineAsync("ADO not configured. Please set up in Tools > Options > AI Engineer Micy");
                    return null;
                }

                workItemId = workItemIdOrUrl;
                organization = options.AdoOrganization;
                project = null; // Will fail if just ID without project
            }

            if (string.IsNullOrEmpty(project))
            {
                await OutputWindowHelper.WriteLineAsync("Could not determine project. Please provide a full ADO work item URL.");
                return null;
            }

            var authHeader = await GetAuthHeaderAsync();
            if (authHeader == null)
            {
                await OutputWindowHelper.WriteLineAsync("Authentication failed.");
                return null;
            }

            try
            {
                _httpClient!.DefaultRequestHeaders.Authorization = authHeader;

                var apiUrl = $"{organization}/{project}/_apis/wit/workitems/{workItemId}?api-version=7.0";
                var response = await _httpClient.GetStringAsync(apiUrl);
                var json = JObject.Parse(response);
                var fields = json["fields"] as JObject;

                return new WorkItemData
                {
                    Id = json["id"]?.ToString() ?? workItemId,
                    Title = fields?["System.Title"]?.ToString() ?? "",
                    Description = fields?["System.Description"]?.ToString() ?? fields?["Microsoft.VSTS.TCM.ReproSteps"]?.ToString() ?? "",
                    ReproSteps = fields?["Microsoft.VSTS.TCM.ReproSteps"]?.ToString(),
                    StackTrace = fields?["Microsoft.VSTS.TCM.SystemInfo"]?.ToString(),
                    Severity = fields?["Microsoft.VSTS.Common.Severity"]?.ToString(),
                    AreaPath = fields?["System.AreaPath"]?.ToString(),
                    Organization = organization,
                    Project = project
                };
            }
            catch (Exception ex)
            {
                await OutputWindowHelper.WriteLineAsync($"Error fetching work item: {ex.Message}");
                return null;
            }
        }

        /// <summary>
        /// Post a review comment to a PR
        /// </summary>
        public static async Task<bool> PostPRCommentAsync(PullRequestData pr, ReviewComment comment)
        {
            var authHeader = await GetAuthHeaderAsync();
            if (authHeader == null) return false;

            try
            {
                _httpClient!.DefaultRequestHeaders.Authorization = authHeader;

                var threadBody = new
                {
                    comments = new[]
                    {
                        new
                        {
                            parentCommentId = 0,
                            content = FormatCommentForADO(comment),
                            commentType = 1
                        }
                    },
                    status = comment.Severity == "critical" ? 1 : 0,
                    threadContext = new
                    {
                        filePath = comment.FilePath,
                        rightFileStart = new { line = comment.Line, offset = 1 },
                        rightFileEnd = new { line = comment.Line, offset = 1 }
                    }
                };

                var content = new StringContent(JsonConvert.SerializeObject(threadBody), Encoding.UTF8, "application/json");
                var apiUrl = $"{pr.Organization}/{pr.Project}/_apis/git/repositories/{pr.RepoId}/pullRequests/{pr.Id}/threads?api-version=7.0";
                
                var response = await _httpClient.PostAsync(apiUrl, content);
                return response.IsSuccessStatusCode;
            }
            catch (Exception ex)
            {
                await OutputWindowHelper.WriteLineAsync($"Error posting comment: {ex.Message}");
                return false;
            }
        }

        private static string FormatCommentForADO(ReviewComment comment)
        {
            var sb = new StringBuilder();
            
            var severityEmoji = comment.Severity switch
            {
                "critical" => "🔴",
                "warning" => "🟡",
                _ => "🔵"
            };

            sb.AppendLine($"{severityEmoji} **{comment.Severity?.ToUpper()}** - AI Review Comment");
            sb.AppendLine();
            sb.AppendLine(comment.Comment);

            if (!string.IsNullOrEmpty(comment.SuggestedCode))
            {
                sb.AppendLine();
                sb.AppendLine("**Suggested Fix:**");
                sb.AppendLine("```");
                sb.AppendLine(comment.SuggestedCode);
                sb.AppendLine("```");
            }

            if (!string.IsNullOrEmpty(comment.SfiPillar))
            {
                sb.AppendLine();
                sb.AppendLine($"**SFI Pillar:** {comment.SfiPillar}");
            }

            if (!string.IsNullOrEmpty(comment.SfiPrinciple))
            {
                sb.AppendLine($"**SFI Principle:** {comment.SfiPrinciple}");
            }

            sb.AppendLine();
            sb.AppendLine("---");
            sb.AppendLine("*Generated by AI Engineer Micy*");

            return sb.ToString();
        }

        private static string GetChangeTypeLabel(int changeType)
        {
            if (changeType == 1) return "add";
            if (changeType == 2) return "edit";
            if (changeType == 16) return "delete";
            if (changeType == 8) return "rename";
            if ((changeType & 1) != 0) return "add";
            if ((changeType & 16) != 0) return "delete";
            if ((changeType & 8) != 0) return "rename";
            if ((changeType & 2) != 0) return "edit";
            return "edit";
        }

        /// <summary>
        /// Test the ADO connection
        /// </summary>
        public static async Task<bool> TestConnectionAsync()
        {
            await ThreadHelper.JoinableTaskFactory.SwitchToMainThreadAsync();
            var options = _package?.GetOptions();
            
            if (options == null || string.IsNullOrWhiteSpace(options.AdoOrganization))
            {
                await OutputWindowHelper.WriteLineAsync("Organization not configured.");
                return false;
            }

            var authHeader = await GetAuthHeaderAsync();
            if (authHeader == null)
            {
                await OutputWindowHelper.WriteLineAsync("Authentication failed.");
                return false;
            }

            try
            {
                _httpClient!.DefaultRequestHeaders.Authorization = authHeader;
                var apiUrl = $"{options.AdoOrganization}/_apis/projects?api-version=7.0&$top=1";
                var response = await _httpClient.GetAsync(apiUrl);
                
                if (response.IsSuccessStatusCode)
                {
                    await OutputWindowHelper.WriteLineAsync("✅ Connection successful!");
                    return true;
                }
                else
                {
                    await OutputWindowHelper.WriteLineAsync($"❌ Connection failed: {response.StatusCode}");
                    return false;
                }
            }
            catch (Exception ex)
            {
                await OutputWindowHelper.WriteLineAsync($"❌ Connection error: {ex.Message}");
                return false;
            }
        }

        /// <summary>
        /// Test connection with a specific organization URL
        /// </summary>
        public static async Task<bool> TestConnectionAsync(string organizationUrl)
        {
            var authHeader = await GetAuthHeaderAsync();
            if (authHeader == null)
            {
                await OutputWindowHelper.WriteLineAsync("Authentication failed.");
                return false;
            }

            try
            {
                var parsed = ParseUrl(organizationUrl);
                var org = parsed?.Organization ?? organizationUrl;
                
                _httpClient!.DefaultRequestHeaders.Authorization = authHeader;
                var apiUrl = $"{org}/_apis/projects?api-version=7.0&$top=1";
                var response = await _httpClient.GetAsync(apiUrl);
                
                if (response.IsSuccessStatusCode)
                {
                    await OutputWindowHelper.WriteLineAsync("✅ Connection successful!");
                    return true;
                }
                else
                {
                    await OutputWindowHelper.WriteLineAsync($"❌ Connection failed: {response.StatusCode}");
                    return false;
                }
            }
            catch (Exception ex)
            {
                await OutputWindowHelper.WriteLineAsync($"❌ Connection error: {ex.Message}");
                return false;
            }
        }

        /// <summary>
        /// Fetch bug data from a URL
        /// </summary>
        public static async Task<BugData?> FetchBugAsync(string bugUrl)
        {
            var parsed = ParseUrl(bugUrl);
            if (parsed == null || string.IsNullOrEmpty(parsed.WorkItemId))
            {
                await OutputWindowHelper.WriteLineAsync("Invalid bug URL format");
                return null;
            }

            var workItem = await FetchWorkItemAsync(bugUrl);
            if (workItem == null) return null;

            return new BugData
            {
                Id = workItem.Id,
                Title = workItem.Title,
                Description = workItem.Description,
                ReproSteps = workItem.ReproSteps,
                Severity = workItem.Severity ?? "Unknown",
                Priority = "Unknown",
                State = "Unknown",
                Organization = workItem.Organization,
                Project = workItem.Project
            };
        }

        /// <summary>
        /// Post a summary comment to PR
        /// </summary>
        public static async Task<bool> PostPRCommentAsync(PullRequestData pr, string summaryContent)
        {
            var authHeader = await GetAuthHeaderAsync();
            if (authHeader == null) return false;

            try
            {
                _httpClient!.DefaultRequestHeaders.Authorization = authHeader;

                var threadBody = new
                {
                    comments = new[]
                    {
                        new
                        {
                            parentCommentId = 0,
                            content = summaryContent,
                            commentType = 1
                        }
                    },
                    status = 1
                };

                var content = new StringContent(JsonConvert.SerializeObject(threadBody), Encoding.UTF8, "application/json");
                var apiUrl = $"{pr.Organization}/{pr.Project}/_apis/git/repositories/{pr.RepoId}/pullRequests/{pr.Id}/threads?api-version=7.0";
                
                var response = await _httpClient.PostAsync(apiUrl, content);
                return response.IsSuccessStatusCode;
            }
            catch (Exception ex)
            {
                await OutputWindowHelper.WriteLineAsync($"Error posting comment: {ex.Message}");
                return false;
            }
        }
    }

    #region Data Models

    public class ParsedAdoUrl
    {
        public string? Organization { get; set; }
        public string? Project { get; set; }
        public string? RepoName { get; set; }
        public string? PullRequestId { get; set; }
        public string? WorkItemId { get; set; }
    }

    public class PullRequestData
    {
        public string Id { get; set; } = "";
        public string Title { get; set; } = "";
        public string Description { get; set; } = "";
        public string Author { get; set; } = "";
        public string SourceBranch { get; set; } = "";
        public string TargetBranch { get; set; } = "";
        public string RepoId { get; set; } = "";
        public string? Organization { get; set; }
        public string? Project { get; set; }
        public System.Collections.Generic.List<FileChange> Files { get; set; } = new();
    }

    public class FileChange
    {
        public string Path { get; set; } = "";
        public string ChangeType { get; set; } = "";
        public string? Content { get; set; }
        public string? ObjectId { get; set; }
    }

    public class WorkItemData
    {
        public string Id { get; set; } = "";
        public string Title { get; set; } = "";
        public string Description { get; set; } = "";
        public string? ReproSteps { get; set; }
        public string? StackTrace { get; set; }
        public string? Severity { get; set; }
        public string? AreaPath { get; set; }
        public string? Organization { get; set; }
        public string? Project { get; set; }
    }

    public class BugData
    {
        public string Id { get; set; } = "";
        public string Title { get; set; } = "";
        public string? Description { get; set; }
        public string? ReproSteps { get; set; }
        public string Severity { get; set; } = "Unknown";
        public string Priority { get; set; } = "Unknown";
        public string State { get; set; } = "Unknown";
        public string? Organization { get; set; }
        public string? Project { get; set; }
    }

    public class ReviewComment
    {
        public string FilePath { get; set; } = "";
        public int Line { get; set; }
        public string Comment { get; set; } = "";
        public string Content { get => Comment; set => Comment = value; }
        public string Severity { get; set; } = "Info";
        public string Category { get; set; } = "General";
        public string? SuggestedCode { get; set; }
        public string? SfiPillar { get; set; }
        public string? SfiPrinciple { get; set; }
        public bool IsDuplicate { get; set; }
        public bool IsIgnored { get; set; }
    }

    #endregion
}
