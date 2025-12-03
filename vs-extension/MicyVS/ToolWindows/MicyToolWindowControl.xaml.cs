using System;
using System.Collections.Generic;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Input;
using Microsoft.VisualStudio.Shell;
using MicyVS.Services;

namespace MicyVS.ToolWindows
{
    /// <summary>
    /// Interaction logic for MicyToolWindowControl.xaml
    /// </summary>
    public partial class MicyToolWindowControl : UserControl
    {
        private Action<string>? _inputCallback;
        private string _currentInputMode = "";

        public MicyToolWindowControl()
        {
            InitializeComponent();
        }

        #region Inline Input Handling

        private void ShowInputPanel(string prompt, string mode, Action<string> callback)
        {
            txtInputPrompt.Text = prompt;
            txtInputBox.Text = "";
            _inputCallback = callback;
            _currentInputMode = mode;
            inputPanel.Visibility = Visibility.Visible;
            txtInputBox.Focus();
        }

        private void HideInputPanel()
        {
            inputPanel.Visibility = Visibility.Collapsed;
            _inputCallback = null;
            _currentInputMode = "";
        }

        private void BtnInputSubmit_Click(object sender, RoutedEventArgs e)
        {
            var input = txtInputBox.Text?.Trim();
            if (!string.IsNullOrEmpty(input))
            {
                var callback = _inputCallback;
                HideInputPanel();
                callback?.Invoke(input);
            }
        }

        private void BtnInputCancel_Click(object sender, RoutedEventArgs e)
        {
            HideInputPanel();
            txtStatus.Text = "Cancelled.";
        }

        private void TxtInputBox_KeyDown(object sender, KeyEventArgs e)
        {
            if (e.Key == Key.Enter)
            {
                BtnInputSubmit_Click(sender, e);
            }
            else if (e.Key == Key.Escape)
            {
                BtnInputCancel_Click(sender, e);
            }
        }

        #endregion

        private void BtnReviewPR_Click(object sender, RoutedEventArgs e)
        {
            ShowInputPanel("Enter the Azure DevOps PR URL:", "reviewPR", async (prUrl) =>
            {
                await ThreadHelper.JoinableTaskFactory.SwitchToMainThreadAsync();
                
                txtStatus.Text = "Fetching PR details...";
                bugDetailsPanel.Visibility = Visibility.Collapsed;

                try
                {
                    // Open the dedicated streaming review window (larger, floating)
                    var window = await MicyPackage.Instance?.ShowToolWindowAsync(
                        typeof(StreamingReviewWindow), 
                        0, 
                        true, 
                        MicyPackage.Instance.DisposalToken) as StreamingReviewWindow;

                    if (window?.Viewer == null)
                    {
                        txtStatus.Text = "❌ Could not open review window.";
                        return;
                    }

                    var streamViewer = window.Viewer;
                    streamViewer.Clear();

                    // Start streaming output
                    streamViewer.ShowProgress("Fetching PR details...", "📥");
                    streamViewer.AppendHeading("🤖 AI Code Review by Micy");
                    streamViewer.AppendLine();

                    var pr = await AzureDevOpsService.FetchPullRequestAsync(prUrl);

                    if (pr == null)
                    {
                        streamViewer.HideProgress();
                        streamViewer.AppendLine("❌ **Could not fetch PR details.** Please check the URL and your credentials.");
                        txtStatus.Text = "❌ Could not fetch PR details.";
                        return;
                    }

                    // Stream PR info
                    streamViewer.AppendLine($"**PR #{pr.Id}:** {pr.Title}");
                    streamViewer.AppendLine($"**Author:** {pr.Author}");
                    streamViewer.AppendLine($"**Files:** {pr.Files?.Count ?? 0} changed");
                    streamViewer.AppendLine();
                    streamViewer.AppendHorizontalRule();

                    txtStatus.Text = $"✅ Loaded PR #{pr.Id}: {pr.Title}";

                    // Run multi-agent review with streaming
                    streamViewer.ShowProgress("Running multi-agent code review...", "🤖");
                    
                    // Use streaming review
                    var comments = await SemanticKernelService.ReviewCodeWithStreamingAsync(
                        pr,
                        (message) =>
                        {
                            streamViewer.Dispatcher.Invoke(() =>
                            {
                                streamViewer.ShowProgress(message, "🔍");
                            });
                        },
                        (markdown) =>
                        {
                            streamViewer.Dispatcher.Invoke(() =>
                            {
                                streamViewer.AppendMarkdown(markdown);
                            });
                        });

                    // Update context with results
                    streamViewer.SetContext(pr, comments, null);

                    // Show summary
                    streamViewer.HideProgress();
                    streamViewer.AppendHorizontalRule();
                    streamViewer.AppendHeading("📊 Review Summary", 2);
                    streamViewer.AppendLine();

                    var criticalCount = comments.FindAll(c => c.Severity == "critical").Count;
                    var warningCount = comments.FindAll(c => c.Severity == "warning").Count;
                    var suggestionCount = comments.FindAll(c => c.Severity == "suggestion").Count;

                    streamViewer.AppendTable(
                        new[] { "Severity", "Count" },
                        new System.Collections.Generic.List<string[]>
                        {
                            new[] { "🔴 Critical", criticalCount.ToString() },
                            new[] { "🟡 Warning", warningCount.ToString() },
                            new[] { "🔵 Suggestion", suggestionCount.ToString() },
                            new[] { "**Total**", $"**{comments.Count}**" }
                        });

                    streamViewer.AppendLine();
                    streamViewer.AppendLine("✅ **Review complete!** You can now post comments to the PR or copy the markdown.");
                    streamViewer.ShowActions();

                    txtStatus.Text = $"✅ Review complete: {comments.Count} findings.";
                }
                catch (Exception ex)
                {
                    txtStatus.Text = $"❌ Error: {ex.Message}";
                    await OutputWindowHelper.WriteLineAsync($"Error reviewing PR: {ex}");
                }
            });
        }

        private void BtnFixBug_Click(object sender, RoutedEventArgs e)
        {
            ShowInputPanel("Enter the Azure DevOps Bug URL or Work Item ID:", "fixBug", async (bugInput) =>
            {
                await ThreadHelper.JoinableTaskFactory.SwitchToMainThreadAsync();
                
                txtStatus.Text = "Fetching bug details...";
                bugDetailsPanel.Visibility = Visibility.Collapsed;

                try
                {
                    BugData? bug = null;

                    if (bugInput.Contains("dev.azure.com") || bugInput.Contains("visualstudio.com"))
                    {
                        bug = await AzureDevOpsService.FetchBugAsync(bugInput);
                    }
                    else if (int.TryParse(bugInput, out int bugId))
                    {
                        var options = MicyOptionsPage.GetOptions();
                        if (string.IsNullOrEmpty(options.OrganizationUrl))
                        {
                            txtStatus.Text = "❌ Please configure your ADO Organization URL in Settings first.";
                            return;
                        }
                        
                        // Show input for project name
                        ShowInputPanel("Enter the project name:", "projectForBug", async (project) =>
                        {
                            await ThreadHelper.JoinableTaskFactory.SwitchToMainThreadAsync();
                            
                            var parsed = AzureDevOpsService.ParseUrl(options.OrganizationUrl);
                            if (parsed != null)
                            {
                                var bugUrl = $"{parsed.Organization}/{project}/_workitems/edit/{bugId}";
                                bug = await AzureDevOpsService.FetchBugAsync(bugUrl);
                                DisplayBugDetails(bug);
                            }
                        });
                        return;
                    }
                    else
                    {
                        txtStatus.Text = "❌ Invalid input. Please provide a valid URL or numeric bug ID.";
                        return;
                    }

                    DisplayBugDetails(bug);
                }
                catch (Exception ex)
                {
                    txtStatus.Text = $"❌ Error: {ex.Message}";
                    await OutputWindowHelper.WriteLineAsync($"Error fetching bug: {ex}");
                }
            });
        }

        private void DisplayBugDetails(BugData? bug)
        {
            if (bug == null)
            {
                txtStatus.Text = "❌ Could not fetch bug details. Please check the URL/ID and your credentials.";
                return;
            }

            txtStatus.Text = $"✅ Loaded Bug #{bug.Id}";
            txtBugTitle.Text = bug.Title;
            txtBugId.Text = $"ID: {bug.Id} | State: {bug.State}";
            txtBugSeverity.Text = $"Severity: {bug.Severity} | Priority: {bug.Priority}";
            txtBugDescription.Text = bug.Description ?? "(No description provided)";
            txtBugReproSteps.Text = bug.ReproSteps ?? "(No repro steps provided)";
            
            bugDetailsPanel.Visibility = Visibility.Visible;
            bugDetailsPanel.Tag = bug;
        }

        private async void BtnGenerateFixPlan_Click(object sender, RoutedEventArgs e)
        {
            await ThreadHelper.JoinableTaskFactory.SwitchToMainThreadAsync();
            
            var bug = bugDetailsPanel.Tag as BugData;
            if (bug == null)
            {
                txtStatus.Text = "❌ No bug data available.";
                return;
            }

            txtStatus.Text = "🔧 Generating fix plan using AI...";

            try
            {
                var fixPlan = await SemanticKernelService.AnalyzeBugAsync(bug);
                
                txtStatus.Text = $"✅ Fix plan generated!\n\n{fixPlan}";
            }
            catch (Exception ex)
            {
                txtStatus.Text = $"❌ Error generating fix plan: {ex.Message}";
                await OutputWindowHelper.WriteLineAsync($"Error generating fix plan: {ex}");
            }
        }

        private async void BtnReviewLocal_Click(object sender, RoutedEventArgs e)
        {
            await ThreadHelper.JoinableTaskFactory.SwitchToMainThreadAsync();
            
            txtStatus.Text = "Analyzing local Git changes...";

            try
            {
                // Get current solution directory
                var dte = Package.GetGlobalService(typeof(EnvDTE.DTE)) as EnvDTE.DTE;
                if (dte?.Solution?.FullName == null)
                {
                    txtStatus.Text = "❌ Please open a solution first.";
                    return;
                }

                var solutionDir = System.IO.Path.GetDirectoryName(dte.Solution.FullName);
                
                // Get git diff
                var gitDiff = await GetGitDiffAsync(solutionDir);
                if (string.IsNullOrEmpty(gitDiff))
                {
                    txtStatus.Text = "ℹ️ No uncommitted changes found in the repository.";
                    return;
                }

                txtStatus.Text = "✅ Found local changes. Analyzing with AI...";

                // Use SK to review local changes
                var comments = await SemanticKernelService.ReviewLocalChangesAsync(gitDiff);

                txtStatus.Text = $"📝 Code Review Results:\n\nFound {comments.Count} items.";
                
                foreach (var comment in comments)
                {
                    txtStatus.Text += $"\n\n[{comment.Severity}] {comment.FilePath}\n{comment.Content}";
                }
            }
            catch (Exception ex)
            {
                txtStatus.Text = $"❌ Error: {ex.Message}";
                await OutputWindowHelper.WriteLineAsync($"Error reviewing local changes: {ex}");
            }
        }

        private async void BtnAnalyze_Click(object sender, RoutedEventArgs e)
        {
            await ThreadHelper.JoinableTaskFactory.SwitchToMainThreadAsync();
            
            txtStatus.Text = "Analyzing repository structure...";

            try
            {
                var dte = Package.GetGlobalService(typeof(EnvDTE.DTE)) as EnvDTE.DTE;
                if (dte?.Solution?.FullName == null)
                {
                    txtStatus.Text = "❌ Please open a solution first.";
                    return;
                }

                var solutionDir = System.IO.Path.GetDirectoryName(dte.Solution.FullName);
                
                // Gather repository info
                var repoInfo = GatherRepositoryInfo(solutionDir);
                
                txtStatus.Text = $"📊 Repository Analysis:\n\n{repoInfo}";
            }
            catch (Exception ex)
            {
                txtStatus.Text = $"❌ Error: {ex.Message}";
                await OutputWindowHelper.WriteLineAsync($"Error analyzing repository: {ex}");
            }
        }

        private async void BtnTestAI_Click(object sender, RoutedEventArgs e)
        {
            await ThreadHelper.JoinableTaskFactory.SwitchToMainThreadAsync();
            
            txtStatus.Text = "🧪 Testing AI Connection...\n\nCheck the Output window (View > Output > AI Engineer Micy) for details.";

            try
            {
                var success = await SemanticKernelService.TestAIConnectionAsync();
                
                if (success)
                {
                    txtStatus.Text = "✅ AI Connection Test Successful!\n\nAzure OpenAI is properly configured and responding.";
                }
                else
                {
                    txtStatus.Text = "❌ AI Connection Test Failed!\n\nPlease check:\n" +
                        "1. MICY_AZURE_OPENAI_KEY environment variable is set\n" +
                        "2. Restart Visual Studio after setting the variable\n" +
                        "3. Check the Output window for detailed error messages";
                }
            }
            catch (Exception ex)
            {
                txtStatus.Text = $"❌ AI Test Error: {ex.Message}\n\nCheck Output window for details.";
                await OutputWindowHelper.WriteLineAsync($"Error testing AI: {ex}");
            }
        }

        private void BtnSettings_Click(object sender, RoutedEventArgs e)
        {
            ThreadHelper.ThrowIfNotOnUIThread();
            
            // Open VS Options dialog to Micy settings page
            var dte = Package.GetGlobalService(typeof(EnvDTE.DTE)) as EnvDTE.DTE;
            dte?.ExecuteCommand("Tools.Options", "Micy");
        }

        private async void BtnTestConnection_Click(object sender, RoutedEventArgs e)
        {
            await ThreadHelper.JoinableTaskFactory.SwitchToMainThreadAsync();
            
            txtStatus.Text = "Testing connection...";

            try
            {
                var options = MicyOptionsPage.GetOptions();
                
                if (string.IsNullOrEmpty(options.OrganizationUrl))
                {
                    txtStatus.Text = "❌ Please configure your ADO Organization URL in Settings first.";
                    return;
                }

                var isConnected = await AzureDevOpsService.TestConnectionAsync(options.OrganizationUrl);
                
                txtStatus.Text = isConnected 
                    ? "✅ Successfully connected to Azure DevOps!" 
                    : "❌ Connection failed. Please check your settings and credentials.";
            }
            catch (Exception ex)
            {
                txtStatus.Text = $"❌ Connection error: {ex.Message}";
            }
        }

        private void OpenReviewWindow(MicyReviewWindowControl reviewControl)
        {
            // In a real implementation, this would open a new tool window
            // For now, we'll show in the content panel
            contentPanel.Children.Clear();
            contentPanel.Children.Add(reviewControl);
        }

        private async System.Threading.Tasks.Task<string?> GetGitDiffAsync(string? workingDir)
        {
            if (string.IsNullOrEmpty(workingDir))
                return null;
                
            return await System.Threading.Tasks.Task.Run(() =>
            {
                try
                {
                    var process = new System.Diagnostics.Process
                    {
                        StartInfo = new System.Diagnostics.ProcessStartInfo
                        {
                            FileName = "git",
                            Arguments = "diff --unified=5",
                            WorkingDirectory = workingDir,
                            UseShellExecute = false,
                            RedirectStandardOutput = true,
                            CreateNoWindow = true
                        }
                    };
                    process.Start();
                    var output = process.StandardOutput.ReadToEnd();
                    process.WaitForExit();
                    return output;
                }
                catch
                {
                    return null;
                }
            });
        }

        private string GatherRepositoryInfo(string? solutionDir)
        {
            var info = new System.Text.StringBuilder();
            
            if (string.IsNullOrEmpty(solutionDir))
            {
                info.AppendLine("No solution directory found.");
                return info.ToString();
            }
            
            try
            {
                // Count files by extension
                var files = System.IO.Directory.GetFiles(solutionDir, "*.*", System.IO.SearchOption.AllDirectories);
                var extensions = new System.Collections.Generic.Dictionary<string, int>();
                
                foreach (var file in files)
                {
                    var ext = System.IO.Path.GetExtension(file).ToLower();
                    if (!string.IsNullOrEmpty(ext))
                    {
                        if (!extensions.ContainsKey(ext))
                            extensions[ext] = 0;
                        extensions[ext]++;
                    }
                }

                info.AppendLine($"📁 Total Files: {files.Length}");
                info.AppendLine();
                info.AppendLine("📊 Files by Type:");
                
                foreach (var kvp in extensions)
                {
                    if (kvp.Value >= 5) // Only show extensions with 5+ files
                        info.AppendLine($"  {kvp.Key}: {kvp.Value}");
                }
            }
            catch (Exception ex)
            {
                info.AppendLine($"Error gathering info: {ex.Message}");
            }

            return info.ToString();
        }
    }
}
