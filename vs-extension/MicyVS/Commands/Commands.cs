using System;
using System.ComponentModel.Design;
using System.Threading.Tasks;
using Community.VisualStudio.Toolkit;
using Microsoft.VisualStudio.Shell;
using MicyVS.Services;
using MicyVS.ToolWindows;
using Task = System.Threading.Tasks.Task;

namespace MicyVS.Commands
{
    /// <summary>
    /// Command to review a Pull Request
    /// </summary>
    internal sealed class ReviewPRCommand
    {
        public const int CommandId = 0x0100;
        public static readonly Guid CommandSet = new Guid("a1b2c3d4-e5f6-7890-abcd-ef1234567892");

        private readonly AsyncPackage _package;

        private ReviewPRCommand(AsyncPackage package, OleMenuCommandService commandService)
        {
            _package = package ?? throw new ArgumentNullException(nameof(package));
            commandService = commandService ?? throw new ArgumentNullException(nameof(commandService));

            var menuCommandID = new CommandID(CommandSet, CommandId);
            var menuItem = new MenuCommand(Execute, menuCommandID);
            commandService.AddCommand(menuItem);
        }

        public static ReviewPRCommand? Instance { get; private set; }

        public static async Task InitializeAsync(AsyncPackage package)
        {
            await ThreadHelper.JoinableTaskFactory.SwitchToMainThreadAsync(package.DisposalToken);

            var commandService = await package.GetServiceAsync(typeof(IMenuCommandService)) as OleMenuCommandService;
            Instance = new ReviewPRCommand(package, commandService!);
        }

        private void Execute(object sender, EventArgs e)
        {
            _ = ExecuteAsync();
        }

        private async Task ExecuteAsync()
        {
            await ThreadHelper.JoinableTaskFactory.SwitchToMainThreadAsync();

            // Show input dialog for PR URL
            var prUrl = await VS.MessageBox.ShowPromptAsync(
                "Review Pull Request",
                "Enter the Azure DevOps PR URL:",
                OLEMSGICON.OLEMSGICON_INFO);

            if (string.IsNullOrWhiteSpace(prUrl))
                return;

            await OutputWindowHelper.WriteLineAsync($"Starting review of PR: {prUrl}");

            try
            {
                // Fetch PR data
                var prData = await AzureDevOpsService.FetchPullRequestAsync(prUrl);
                if (prData == null)
                {
                    await VS.MessageBox.ShowErrorAsync("Error", "Failed to fetch PR data. Check the URL and your authentication settings.");
                    return;
                }

                await OutputWindowHelper.WriteLineAsync($"PR #{prData.Id}: {prData.Title}");
                await OutputWindowHelper.WriteLineAsync($"Files changed: {prData.Files.Count}");

                // Run code review
                var comments = await SemanticKernelService.ReviewCodeAsync(prData, new Progress<string>(async msg =>
                {
                    await OutputWindowHelper.WriteLineAsync(msg);
                }));

                await OutputWindowHelper.WriteLineAsync($"Review complete. Found {comments.Count} issues.");

                // Show results in tool window
                var window = await ReviewResultsWindow.ShowAsync();
                if (window?.Content is ReviewResultsWindowControl control)
                {
                    control.LoadReviewResults(prData, comments);
                }
            }
            catch (Exception ex)
            {
                await OutputWindowHelper.WriteLineAsync($"Error: {ex.Message}");
                await VS.MessageBox.ShowErrorAsync("Error", $"Review failed: {ex.Message}");
            }
        }
    }

    /// <summary>
    /// Command to fix a bug from ADO
    /// </summary>
    internal sealed class FixBugCommand
    {
        public const int CommandId = 0x0101;
        public static readonly Guid CommandSet = new Guid("a1b2c3d4-e5f6-7890-abcd-ef1234567892");

        private readonly AsyncPackage _package;

        private FixBugCommand(AsyncPackage package, OleMenuCommandService commandService)
        {
            _package = package;
            var menuCommandID = new CommandID(CommandSet, CommandId);
            var menuItem = new MenuCommand(Execute, menuCommandID);
            commandService.AddCommand(menuItem);
        }

        public static FixBugCommand? Instance { get; private set; }

        public static async Task InitializeAsync(AsyncPackage package)
        {
            await ThreadHelper.JoinableTaskFactory.SwitchToMainThreadAsync();
            var commandService = await package.GetServiceAsync(typeof(IMenuCommandService)) as OleMenuCommandService;
            Instance = new FixBugCommand(package, commandService!);
        }

        private void Execute(object sender, EventArgs e)
        {
            _ = ExecuteAsync();
        }

        private async Task ExecuteAsync()
        {
            await ThreadHelper.JoinableTaskFactory.SwitchToMainThreadAsync();

            var bugUrl = await VS.MessageBox.ShowPromptAsync(
                "Fix Bug",
                "Enter the Azure DevOps Bug URL or Work Item ID:",
                OLEMSGICON.OLEMSGICON_INFO);

            if (string.IsNullOrWhiteSpace(bugUrl))
                return;

            await OutputWindowHelper.WriteLineAsync($"Fetching bug: {bugUrl}");

            try
            {
                var bugData = await AzureDevOpsService.FetchWorkItemAsync(bugUrl);
                if (bugData == null)
                {
                    await VS.MessageBox.ShowErrorAsync("Error", "Failed to fetch bug details.");
                    return;
                }

                await OutputWindowHelper.WriteLineAsync($"Bug #{bugData.Id}: {bugData.Title}");
                await OutputWindowHelper.WriteLineAsync($"Severity: {bugData.Severity}");

                // Show bug details in tool window
                var window = await MicyToolWindow.ShowAsync();
                if (window?.Content is MicyToolWindowControl control)
                {
                    control.ShowBugDetails(bugData);
                }
            }
            catch (Exception ex)
            {
                await OutputWindowHelper.WriteLineAsync($"Error: {ex.Message}");
                await VS.MessageBox.ShowErrorAsync("Error", ex.Message);
            }
        }
    }

    /// <summary>
    /// Command to review local uncommitted changes
    /// </summary>
    internal sealed class ReviewLocalCommand
    {
        public const int CommandId = 0x0102;
        public static readonly Guid CommandSet = new Guid("a1b2c3d4-e5f6-7890-abcd-ef1234567892");

        private readonly AsyncPackage _package;

        private ReviewLocalCommand(AsyncPackage package, OleMenuCommandService commandService)
        {
            _package = package;
            var menuCommandID = new CommandID(CommandSet, CommandId);
            var menuItem = new MenuCommand(Execute, menuCommandID);
            commandService.AddCommand(menuItem);
        }

        public static ReviewLocalCommand? Instance { get; private set; }

        public static async Task InitializeAsync(AsyncPackage package)
        {
            await ThreadHelper.JoinableTaskFactory.SwitchToMainThreadAsync();
            var commandService = await package.GetServiceAsync(typeof(IMenuCommandService)) as OleMenuCommandService;
            Instance = new ReviewLocalCommand(package, commandService!);
        }

        private void Execute(object sender, EventArgs e)
        {
            _ = ExecuteAsync();
        }

        private async Task ExecuteAsync()
        {
            await ThreadHelper.JoinableTaskFactory.SwitchToMainThreadAsync();

            await OutputWindowHelper.WriteLineAsync("Starting local code review...");

            try
            {
                // Get solution directory
                var solution = await VS.Solutions.GetCurrentSolutionAsync();
                if (solution == null)
                {
                    await VS.MessageBox.ShowWarningAsync("Warning", "No solution is open.");
                    return;
                }

                var solutionDir = System.IO.Path.GetDirectoryName(solution.FullPath);
                if (string.IsNullOrEmpty(solutionDir))
                    return;

                // Get git changes
                var changes = await GetLocalGitChangesAsync(solutionDir);
                if (changes.Count == 0)
                {
                    await VS.MessageBox.ShowAsync("No Changes", "No local changes found to review.");
                    return;
                }

                await OutputWindowHelper.WriteLineAsync($"Found {changes.Count} changed files.");

                // Review changes
                var comments = await SemanticKernelService.ReviewLocalChangesAsync(changes, new Progress<string>(async msg =>
                {
                    await OutputWindowHelper.WriteLineAsync(msg);
                }));

                await OutputWindowHelper.WriteLineAsync($"Local review complete. Found {comments.Count} issues.");

                // Show results
                var window = await ReviewResultsWindow.ShowAsync();
                if (window?.Content is ReviewResultsWindowControl control)
                {
                    control.LoadLocalReviewResults(changes, comments);
                }
            }
            catch (Exception ex)
            {
                await OutputWindowHelper.WriteLineAsync($"Error: {ex.Message}");
                await VS.MessageBox.ShowErrorAsync("Error", ex.Message);
            }
        }

        private async Task<System.Collections.Generic.List<FileChange>> GetLocalGitChangesAsync(string directory)
        {
            var changes = new System.Collections.Generic.List<FileChange>();

            try
            {
                var process = new System.Diagnostics.Process
                {
                    StartInfo = new System.Diagnostics.ProcessStartInfo
                    {
                        FileName = "git",
                        Arguments = "diff --name-status HEAD",
                        WorkingDirectory = directory,
                        RedirectStandardOutput = true,
                        UseShellExecute = false,
                        CreateNoWindow = true
                    }
                };

                process.Start();
                var output = await process.StandardOutput.ReadToEndAsync();
                process.WaitForExit();

                var lines = output.Split(new[] { '\n', '\r' }, StringSplitOptions.RemoveEmptyEntries);
                foreach (var line in lines)
                {
                    var parts = line.Split('\t');
                    if (parts.Length >= 2)
                    {
                        var status = parts[0] switch
                        {
                            "A" => "add",
                            "M" => "edit",
                            "D" => "delete",
                            _ => "edit"
                        };

                        var filePath = System.IO.Path.Combine(directory, parts[1]);
                        string? content = null;

                        if (status != "delete" && System.IO.File.Exists(filePath))
                        {
                            content = await System.IO.File.ReadAllTextAsync(filePath);
                            if (content.Length > 10000)
                                content = content.Substring(0, 10000) + "\n... (truncated)";
                        }

                        changes.Add(new FileChange
                        {
                            Path = parts[1],
                            ChangeType = status,
                            Content = content
                        });
                    }
                }
            }
            catch (Exception ex)
            {
                await OutputWindowHelper.WriteLineAsync($"Git error: {ex.Message}");
            }

            return changes;
        }
    }

    /// <summary>
    /// Command to analyze a repository
    /// </summary>
    internal sealed class AnalyzeRepoCommand
    {
        public const int CommandId = 0x0103;
        public static readonly Guid CommandSet = new Guid("a1b2c3d4-e5f6-7890-abcd-ef1234567892");

        private readonly AsyncPackage _package;

        private AnalyzeRepoCommand(AsyncPackage package, OleMenuCommandService commandService)
        {
            _package = package;
            var menuCommandID = new CommandID(CommandSet, CommandId);
            var menuItem = new MenuCommand(Execute, menuCommandID);
            commandService.AddCommand(menuItem);
        }

        public static AnalyzeRepoCommand? Instance { get; private set; }

        public static async Task InitializeAsync(AsyncPackage package)
        {
            await ThreadHelper.JoinableTaskFactory.SwitchToMainThreadAsync();
            var commandService = await package.GetServiceAsync(typeof(IMenuCommandService)) as OleMenuCommandService;
            Instance = new AnalyzeRepoCommand(package, commandService!);
        }

        private void Execute(object sender, EventArgs e)
        {
            _ = ExecuteAsync();
        }

        private async Task ExecuteAsync()
        {
            await ThreadHelper.JoinableTaskFactory.SwitchToMainThreadAsync();

            var repoUrl = await VS.MessageBox.ShowPromptAsync(
                "Analyze Repository",
                "Enter the Azure DevOps repository URL:",
                OLEMSGICON.OLEMSGICON_INFO);

            if (string.IsNullOrWhiteSpace(repoUrl))
                return;

            await OutputWindowHelper.WriteLineAsync($"Analyzing repository: {repoUrl}");
            await OutputWindowHelper.WriteLineAsync("Repository analysis is in development...");
            
            // TODO: Implement full repo analysis
            await VS.MessageBox.ShowAsync("Analysis", "Repository analysis feature is coming soon!");
        }
    }

    /// <summary>
    /// Command to open the setup wizard
    /// </summary>
    internal sealed class SetupCommand
    {
        public const int CommandId = 0x0104;
        public static readonly Guid CommandSet = new Guid("a1b2c3d4-e5f6-7890-abcd-ef1234567892");

        private readonly AsyncPackage _package;

        private SetupCommand(AsyncPackage package, OleMenuCommandService commandService)
        {
            _package = package;
            var menuCommandID = new CommandID(CommandSet, CommandId);
            var menuItem = new MenuCommand(Execute, menuCommandID);
            commandService.AddCommand(menuItem);
        }

        public static SetupCommand? Instance { get; private set; }

        public static async Task InitializeAsync(AsyncPackage package)
        {
            await ThreadHelper.JoinableTaskFactory.SwitchToMainThreadAsync();
            var commandService = await package.GetServiceAsync(typeof(IMenuCommandService)) as OleMenuCommandService;
            Instance = new SetupCommand(package, commandService!);
        }

        private void Execute(object sender, EventArgs e)
        {
            _ = ExecuteAsync();
        }

        private async Task ExecuteAsync()
        {
            await ThreadHelper.JoinableTaskFactory.SwitchToMainThreadAsync();

            // Open the options page
            await VS.Commands.ExecuteAsync("Tools.Options", "AI Engineer Micy");
            
            await OutputWindowHelper.WriteLineAsync("Opened Micy settings. Configure your Azure DevOps connection.");
        }
    }

    /// <summary>
    /// Command to open the main Micy tool window
    /// </summary>
    internal sealed class OpenMicyWindowCommand
    {
        public const int CommandId = 0x0105;
        public static readonly Guid CommandSet = new Guid("a1b2c3d4-e5f6-7890-abcd-ef1234567892");

        private readonly AsyncPackage _package;

        private OpenMicyWindowCommand(AsyncPackage package, OleMenuCommandService commandService)
        {
            _package = package;
            var menuCommandID = new CommandID(CommandSet, CommandId);
            var menuItem = new MenuCommand(Execute, menuCommandID);
            commandService.AddCommand(menuItem);
        }

        public static OpenMicyWindowCommand? Instance { get; private set; }

        public static async Task InitializeAsync(AsyncPackage package)
        {
            await ThreadHelper.JoinableTaskFactory.SwitchToMainThreadAsync();
            var commandService = await package.GetServiceAsync(typeof(IMenuCommandService)) as OleMenuCommandService;
            Instance = new OpenMicyWindowCommand(package, commandService!);
        }

        private void Execute(object sender, EventArgs e)
        {
            _ = MicyToolWindow.ShowAsync();
        }
    }
}
