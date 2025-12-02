using System;
using System.Windows;
using System.Windows.Controls;
using Microsoft.VisualStudio.Shell;
using MicyVS.Services;

namespace MicyVS.ToolWindows
{
    /// <summary>
    /// Interaction logic for MicyToolWindowControl.xaml
    /// </summary>
    public partial class MicyToolWindowControl : UserControl
    {
        private readonly AzureDevOpsService _adoService;
        private readonly SemanticKernelService _skService;

        public MicyToolWindowControl()
        {
            InitializeComponent();
            
            _adoService = new AzureDevOpsService();
            _skService = new SemanticKernelService();
        }

        private async void BtnReviewPR_Click(object sender, RoutedEventArgs e)
        {
            await ThreadHelper.JoinableTaskFactory.SwitchToMainThreadAsync();
            
            // Prompt for PR URL
            var prUrl = PromptForInput("Review Pull Request", "Enter the Azure DevOps PR URL:");
            if (string.IsNullOrEmpty(prUrl))
                return;

            txtStatus.Text = "Fetching PR details...";
            bugDetailsPanel.Visibility = Visibility.Collapsed;

            try
            {
                // Parse the URL
                var parseResult = _adoService.ParseADOUrl(prUrl);
                if (parseResult == null)
                {
                    txtStatus.Text = "❌ Invalid ADO URL format. Please provide a valid PR URL.";
                    return;
                }

                // Fetch PR details
                var pr = await _adoService.FetchPullRequestAsync(
                    parseResult.Organization, 
                    parseResult.Project, 
                    parseResult.PullRequestId);

                if (pr == null)
                {
                    txtStatus.Text = "❌ Could not fetch PR details. Please check the URL and your credentials.";
                    return;
                }

                // Get PR diff/changes
                var changes = await _adoService.FetchPullRequestChangesAsync(
                    parseResult.Organization,
                    parseResult.Project,
                    pr.Repository,
                    parseResult.PullRequestId);

                txtStatus.Text = $"✅ Loaded PR #{parseResult.PullRequestId}: {pr.Title}\n\nAnalyzing code changes...";

                // Use SK to analyze
                var review = await _skService.ReviewCodeAsync(pr.Title, pr.Description, changes);

                // Open review window with results
                var reviewWindow = new MicyReviewWindowControl();
                reviewWindow.SetReviewData(pr, review, parseResult);
                
                // Show in new tool window
                OpenReviewWindow(reviewWindow);
            }
            catch (Exception ex)
            {
                txtStatus.Text = $"❌ Error: {ex.Message}";
                OutputWindowHelper.WriteLine($"Error reviewing PR: {ex}");
            }
        }

        private async void BtnFixBug_Click(object sender, RoutedEventArgs e)
        {
            await ThreadHelper.JoinableTaskFactory.SwitchToMainThreadAsync();
            
            // Prompt for bug URL or ID
            var bugInput = PromptForInput("Fix Bug", "Enter the Azure DevOps Bug URL or Work Item ID:");
            if (string.IsNullOrEmpty(bugInput))
                return;

            txtStatus.Text = "Fetching bug details...";
            bugDetailsPanel.Visibility = Visibility.Collapsed;

            try
            {
                string organization;
                string project;
                int bugId;

                // Check if it's a URL or just an ID
                if (bugInput.Contains("dev.azure.com") || bugInput.Contains("visualstudio.com"))
                {
                    var parseResult = _adoService.ParseADOUrl(bugInput);
                    if (parseResult == null)
                    {
                        txtStatus.Text = "❌ Invalid ADO URL format.";
                        return;
                    }
                    organization = parseResult.Organization;
                    project = parseResult.Project;
                    bugId = parseResult.PullRequestId; // Reusing for work item ID
                }
                else if (int.TryParse(bugInput, out bugId))
                {
                    // Need org URL from settings
                    var options = MicyOptionsPage.GetOptions();
                    if (string.IsNullOrEmpty(options.OrganizationUrl))
                    {
                        txtStatus.Text = "❌ Please configure your ADO Organization URL in Settings first.";
                        return;
                    }
                    var parsed = _adoService.ParseADOUrl(options.OrganizationUrl);
                    organization = parsed?.Organization ?? "";
                    project = parsed?.Project ?? "";
                    
                    // Prompt for project if not in URL
                    if (string.IsNullOrEmpty(project))
                    {
                        project = PromptForInput("Project Required", "Enter the project name:");
                        if (string.IsNullOrEmpty(project))
                            return;
                    }
                }
                else
                {
                    txtStatus.Text = "❌ Invalid input. Please provide a valid URL or numeric bug ID.";
                    return;
                }

                // Fetch bug details
                var bug = await _adoService.FetchBugAsync(organization, project, bugId);

                if (bug == null)
                {
                    txtStatus.Text = "❌ Could not fetch bug details. Please check the URL/ID and your credentials.";
                    return;
                }

                // Display bug details
                txtStatus.Text = $"✅ Loaded Bug #{bugId}";
                txtBugTitle.Text = bug.Title;
                txtBugId.Text = $"ID: {bug.Id} | State: {bug.State}";
                txtBugSeverity.Text = $"Severity: {bug.Severity} | Priority: {bug.Priority}";
                txtBugDescription.Text = bug.Description ?? "(No description provided)";
                txtBugReproSteps.Text = bug.ReproSteps ?? "(No repro steps provided)";
                
                bugDetailsPanel.Visibility = Visibility.Visible;
                bugDetailsPanel.Tag = bug; // Store for later use
            }
            catch (Exception ex)
            {
                txtStatus.Text = $"❌ Error: {ex.Message}";
                OutputWindowHelper.WriteLine($"Error fetching bug: {ex}");
            }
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
                var fixPlan = await _skService.AnalyzeBugAsync(bug);
                
                txtStatus.Text = $"✅ Fix plan generated!\n\n{fixPlan}";
            }
            catch (Exception ex)
            {
                txtStatus.Text = $"❌ Error generating fix plan: {ex.Message}";
                OutputWindowHelper.WriteLine($"Error generating fix plan: {ex}");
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

                // Use SK to review
                var review = await _skService.ReviewCodeAsync(
                    "Local Changes Review",
                    "Review of uncommitted local changes",
                    gitDiff);

                txtStatus.Text = $"📝 Code Review Results:\n\n{review}";
            }
            catch (Exception ex)
            {
                txtStatus.Text = $"❌ Error: {ex.Message}";
                OutputWindowHelper.WriteLine($"Error reviewing local changes: {ex}");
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
                OutputWindowHelper.WriteLine($"Error analyzing repository: {ex}");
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

                var isConnected = await _adoService.TestConnectionAsync(options.OrganizationUrl);
                
                txtStatus.Text = isConnected 
                    ? "✅ Successfully connected to Azure DevOps!" 
                    : "❌ Connection failed. Please check your settings and credentials.";
            }
            catch (Exception ex)
            {
                txtStatus.Text = $"❌ Connection error: {ex.Message}";
            }
        }

        private string PromptForInput(string title, string prompt)
        {
            // Simple input dialog
            var dialog = new InputDialog(title, prompt);
            var result = dialog.ShowDialog();
            return result == true ? dialog.ResponseText : null;
        }

        private void OpenReviewWindow(MicyReviewWindowControl reviewControl)
        {
            // In a real implementation, this would open a new tool window
            // For now, we'll show in the content panel
            contentPanel.Children.Clear();
            contentPanel.Children.Add(reviewControl);
        }

        private async System.Threading.Tasks.Task<string> GetGitDiffAsync(string workingDir)
        {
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

        private string GatherRepositoryInfo(string solutionDir)
        {
            var info = new System.Text.StringBuilder();
            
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
