using System;
using System.ComponentModel.Design;
using System.Threading.Tasks;
using Microsoft.VisualStudio.Shell;
using Microsoft.VisualStudio.Shell.Interop;
using MicyVS.Services;
using MicyVS.ToolWindows;
using Task = System.Threading.Tasks.Task;

namespace MicyVS.Commands
{
    /// <summary>
    /// Package GUIDs
    /// </summary>
    internal static class PackageGuids
    {
        public const string guidMicyPackageString = "a1b2c3d4-e5f6-7890-abcd-ef1234567890";
        public const string guidMicyCmdSetString = "a1b2c3d4-e5f6-7890-abcd-ef1234567891";
        public static readonly Guid guidMicyPackage = new Guid(guidMicyPackageString);
        public static readonly Guid guidMicyCmdSet = new Guid(guidMicyCmdSetString);
    }

    /// <summary>
    /// Package-level command IDs - must match VSCT
    /// </summary>
    internal static class PackageIds
    {
        public const int MicySubMenu = 0x1000;
        public const int MicyMenuGroup = 0x1020;
        public const int OpenMicyWindowCommandId = 0x0100;
        public const int ReviewPRCommandId = 0x0101;
        public const int FixBugCommandId = 0x0102;
        public const int ReviewLocalCommandId = 0x0103;
        public const int AnalyzeRepoCommandId = 0x0104;
        public const int SetupCommandId = 0x0105;
    }

    /// <summary>
    /// Static command initializer that adds commands programmatically
    /// </summary>
    internal static class MicyCommandRegistration
    {
        private static AsyncPackage _package;

        public static async Task InitializeAsync(AsyncPackage package)
        {
            _package = package;
            await ThreadHelper.JoinableTaskFactory.SwitchToMainThreadAsync();

            var commandService = await package.GetServiceAsync(typeof(IMenuCommandService)) as OleMenuCommandService;
            if (commandService == null)
            {
                await OutputWindowHelper.WriteLineAsync("ERROR: Could not get IMenuCommandService");
                return;
            }

            // Add Open Micy Window command
            AddCommand(commandService, PackageIds.OpenMicyWindowCommandId, ExecuteOpenMicyWindow);

            // Add Review PR command
            AddCommand(commandService, PackageIds.ReviewPRCommandId, ExecuteReviewPR);

            // Add Fix Bug command
            AddCommand(commandService, PackageIds.FixBugCommandId, ExecuteFixBug);

            // Add Review Local Changes command
            AddCommand(commandService, PackageIds.ReviewLocalCommandId, ExecuteReviewLocal);

            // Add Analyze Repo command
            AddCommand(commandService, PackageIds.AnalyzeRepoCommandId, ExecuteAnalyzeRepo);

            // Add Setup command
            AddCommand(commandService, PackageIds.SetupCommandId, ExecuteSetup);

            await OutputWindowHelper.WriteLineAsync("All Micy commands registered successfully.");
        }

        private static void AddCommand(OleMenuCommandService commandService, int commandId, EventHandler handler)
        {
            var cmdId = new CommandID(PackageGuids.guidMicyCmdSet, commandId);
            var menuItem = new MenuCommand(handler, cmdId);
            commandService.AddCommand(menuItem);
        }

        private static void ExecuteOpenMicyWindow(object sender, EventArgs e)
        {
            ThreadHelper.ThrowIfNotOnUIThread();
            ShowToolWindow<MicyToolWindow>();
        }

        private static void ExecuteReviewPR(object sender, EventArgs e)
        {
            ThreadHelper.ThrowIfNotOnUIThread();
            ShowToolWindow<MicyToolWindow>();
        }

        private static void ExecuteFixBug(object sender, EventArgs e)
        {
            ThreadHelper.ThrowIfNotOnUIThread();
            var dialog = new InputDialog("Enter Bug ID", "Enter the Azure DevOps Bug ID:");
            if (dialog.ShowDialog() == true && !string.IsNullOrWhiteSpace(dialog.ResponseText))
            {
                ShowToolWindow<MicyToolWindow>();
            }
        }

        private static void ExecuteReviewLocal(object sender, EventArgs e)
        {
            ThreadHelper.ThrowIfNotOnUIThread();
            ShowToolWindow<MicyToolWindow>();
        }

        private static void ExecuteAnalyzeRepo(object sender, EventArgs e)
        {
            ThreadHelper.ThrowIfNotOnUIThread();
            ShowToolWindow<MicyToolWindow>();
        }

        private static void ExecuteSetup(object sender, EventArgs e)
        {
            ThreadHelper.ThrowIfNotOnUIThread();
            MicyPackage.Instance?.ShowOptionPage(typeof(MicyOptionsPage));
        }

        private static void ShowToolWindow<T>() where T : ToolWindowPane
        {
            ThreadHelper.ThrowIfNotOnUIThread();
            var window = _package.FindToolWindow(typeof(T), 0, true);
            if (window?.Frame == null)
            {
                throw new NotSupportedException("Cannot create tool window");
            }
            var windowFrame = (IVsWindowFrame)window.Frame;
            Microsoft.VisualStudio.ErrorHandler.ThrowOnFailure(windowFrame.Show());
        }
    }
}
