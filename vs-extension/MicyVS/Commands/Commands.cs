using System;
using System.ComponentModel.Design;
using System.IO;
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

            // Open the main Micy tool window for PR review
            await MicyToolWindow.ShowAsync();
            await OutputWindowHelper.WriteLineAsync("Opened Micy window for PR review.");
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
            _package = package ?? throw new ArgumentNullException(nameof(package));
            commandService = commandService ?? throw new ArgumentNullException(nameof(commandService));

            var menuCommandID = new CommandID(CommandSet, CommandId);
            var menuItem = new MenuCommand(Execute, menuCommandID);
            commandService.AddCommand(menuItem);
        }

        public static FixBugCommand? Instance { get; private set; }

        public static async Task InitializeAsync(AsyncPackage package)
        {
            await ThreadHelper.JoinableTaskFactory.SwitchToMainThreadAsync(package.DisposalToken);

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

            // Open the main Micy tool window for bug fixing
            await MicyToolWindow.ShowAsync();
            await OutputWindowHelper.WriteLineAsync("Opened Micy window for bug fixing.");
        }
    }

    /// <summary>
    /// Command to review local changes
    /// </summary>
    internal sealed class ReviewLocalCommand
    {
        public const int CommandId = 0x0102;
        public static readonly Guid CommandSet = new Guid("a1b2c3d4-e5f6-7890-abcd-ef1234567892");

        private readonly AsyncPackage _package;

        private ReviewLocalCommand(AsyncPackage package, OleMenuCommandService commandService)
        {
            _package = package ?? throw new ArgumentNullException(nameof(package));
            commandService = commandService ?? throw new ArgumentNullException(nameof(commandService));

            var menuCommandID = new CommandID(CommandSet, CommandId);
            var menuItem = new MenuCommand(Execute, menuCommandID);
            commandService.AddCommand(menuItem);
        }

        public static ReviewLocalCommand? Instance { get; private set; }

        public static async Task InitializeAsync(AsyncPackage package)
        {
            await ThreadHelper.JoinableTaskFactory.SwitchToMainThreadAsync(package.DisposalToken);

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

            await OutputWindowHelper.WriteLineAsync("Starting local changes review...");

            try
            {
                // Get current solution directory
                var dte = Package.GetGlobalService(typeof(EnvDTE.DTE)) as EnvDTE.DTE;
                if (dte?.Solution?.FullName == null)
                {
                    await OutputWindowHelper.WriteLineAsync("❌ Please open a solution first.");
                    return;
                }

                var solutionDir = Path.GetDirectoryName(dte.Solution.FullName);
                
                // Get git diff
                var gitDiff = await GetGitDiffAsync(solutionDir);
                if (string.IsNullOrEmpty(gitDiff))
                {
                    await OutputWindowHelper.WriteLineAsync("ℹ️ No uncommitted changes found.");
                    return;
                }

                // Review changes
                var comments = await SemanticKernelService.ReviewLocalChangesAsync(gitDiff);
                await OutputWindowHelper.WriteLineAsync($"✅ Review complete. Found {comments.Count} issues.");

                // Open tool window
                await MicyToolWindow.ShowAsync();
            }
            catch (Exception ex)
            {
                await OutputWindowHelper.WriteLineAsync($"❌ Error: {ex.Message}");
            }
        }

        private static async Task<string?> GetGitDiffAsync(string? workingDir)
        {
            if (string.IsNullOrEmpty(workingDir))
                return null;

            return await Task.Run(() =>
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
    }

    /// <summary>
    /// Command to analyze the repository
    /// </summary>
    internal sealed class AnalyzeRepoCommand
    {
        public const int CommandId = 0x0103;
        public static readonly Guid CommandSet = new Guid("a1b2c3d4-e5f6-7890-abcd-ef1234567892");

        private readonly AsyncPackage _package;

        private AnalyzeRepoCommand(AsyncPackage package, OleMenuCommandService commandService)
        {
            _package = package ?? throw new ArgumentNullException(nameof(package));
            commandService = commandService ?? throw new ArgumentNullException(nameof(commandService));

            var menuCommandID = new CommandID(CommandSet, CommandId);
            var menuItem = new MenuCommand(Execute, menuCommandID);
            commandService.AddCommand(menuItem);
        }

        public static AnalyzeRepoCommand? Instance { get; private set; }

        public static async Task InitializeAsync(AsyncPackage package)
        {
            await ThreadHelper.JoinableTaskFactory.SwitchToMainThreadAsync(package.DisposalToken);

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

            await OutputWindowHelper.WriteLineAsync("Opening Micy for repository analysis...");
            await MicyToolWindow.ShowAsync();
        }
    }

    /// <summary>
    /// Command to open setup/settings
    /// </summary>
    internal sealed class SetupCommand
    {
        public const int CommandId = 0x0104;
        public static readonly Guid CommandSet = new Guid("a1b2c3d4-e5f6-7890-abcd-ef1234567892");

        private readonly AsyncPackage _package;

        private SetupCommand(AsyncPackage package, OleMenuCommandService commandService)
        {
            _package = package ?? throw new ArgumentNullException(nameof(package));
            commandService = commandService ?? throw new ArgumentNullException(nameof(commandService));

            var menuCommandID = new CommandID(CommandSet, CommandId);
            var menuItem = new MenuCommand(Execute, menuCommandID);
            commandService.AddCommand(menuItem);
        }

        public static SetupCommand? Instance { get; private set; }

        public static async Task InitializeAsync(AsyncPackage package)
        {
            await ThreadHelper.JoinableTaskFactory.SwitchToMainThreadAsync(package.DisposalToken);

            var commandService = await package.GetServiceAsync(typeof(IMenuCommandService)) as OleMenuCommandService;
            Instance = new SetupCommand(package, commandService!);
        }

        private void Execute(object sender, EventArgs e)
        {
            ThreadHelper.ThrowIfNotOnUIThread();

            // Open VS Options dialog to Micy settings page
            var dte = Package.GetGlobalService(typeof(EnvDTE.DTE)) as EnvDTE.DTE;
            dte?.ExecuteCommand("Tools.Options", "AI Engineer Micy");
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
            _package = package ?? throw new ArgumentNullException(nameof(package));
            commandService = commandService ?? throw new ArgumentNullException(nameof(commandService));

            var menuCommandID = new CommandID(CommandSet, CommandId);
            var menuItem = new MenuCommand(Execute, menuCommandID);
            commandService.AddCommand(menuItem);
        }

        public static OpenMicyWindowCommand? Instance { get; private set; }

        public static async Task InitializeAsync(AsyncPackage package)
        {
            await ThreadHelper.JoinableTaskFactory.SwitchToMainThreadAsync(package.DisposalToken);

            var commandService = await package.GetServiceAsync(typeof(IMenuCommandService)) as OleMenuCommandService;
            Instance = new OpenMicyWindowCommand(package, commandService!);
        }

        private void Execute(object sender, EventArgs e)
        {
            _ = MicyToolWindow.ShowAsync();
        }
    }
}
