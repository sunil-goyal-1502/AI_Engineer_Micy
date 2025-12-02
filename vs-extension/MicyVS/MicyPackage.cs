using System;
using System.Runtime.InteropServices;
using System.Threading;
using System.Threading.Tasks;
using Community.VisualStudio.Toolkit;
using Microsoft.VisualStudio;
using Microsoft.VisualStudio.Shell;
using Microsoft.VisualStudio.Shell.Interop;
using MicyVS.Commands;
using MicyVS.Services;
using MicyVS.ToolWindows;
using Task = System.Threading.Tasks.Task;

namespace MicyVS
{
    /// <summary>
    /// AI Engineer Micy - Visual Studio Extension Package
    /// Provides AI-powered engineering assistance for bug fixing, code review, and task planning
    /// </summary>
    [PackageRegistration(UseManagedResourcesOnly = true, AllowsBackgroundLoading = true)]
    [Guid(PackageGuidString)]
    [ProvideMenuResource("Menus.ctmenu", 1)]
    [ProvideToolWindow(typeof(MicyToolWindow), Style = VsDockStyle.Tabbed, Window = "3ae79031-e1bc-11d0-8f78-00a0c9110057")]
    [ProvideToolWindow(typeof(ReviewResultsWindow), Style = VsDockStyle.Tabbed, Window = "34E76E81-EE4A-11D0-AE2E-00A0C90FFFC3")]
    [ProvideOptionPage(typeof(MicyOptionsPage), "AI Engineer Micy", "General", 0, 0, true)]
    [ProvideAutoLoad(VSConstants.UICONTEXT.SolutionExistsAndFullyLoaded_string, PackageAutoLoadFlags.BackgroundLoad)]
    public sealed class MicyPackage : AsyncPackage
    {
        public const string PackageGuidString = "a1b2c3d4-e5f6-7890-abcd-ef1234567890";

        /// <summary>
        /// Static instance for access from other parts
        /// </summary>
        public static MicyPackage? Instance { get; private set; }

        /// <summary>
        /// Package initialization
        /// </summary>
        protected override async Task InitializeAsync(CancellationToken cancellationToken, IProgress<ServiceProgressData> progress)
        {
            await JoinableTaskFactory.SwitchToMainThreadAsync(cancellationToken);

            Instance = this;

            // Initialize services
            await AzureDevOpsService.InitializeAsync(this);
            await SemanticKernelService.InitializeAsync(this);

            // Register commands
            await ReviewPRCommand.InitializeAsync(this);
            await FixBugCommand.InitializeAsync(this);
            await ReviewLocalCommand.InitializeAsync(this);
            await AnalyzeRepoCommand.InitializeAsync(this);
            await SetupCommand.InitializeAsync(this);
            await OpenMicyWindowCommand.InitializeAsync(this);

            // Log initialization
            await OutputWindowHelper.WriteLineAsync("AI Engineer Micy extension initialized successfully.");
        }

        /// <summary>
        /// Get the Micy options
        /// </summary>
        public MicyOptionsPage GetOptions()
        {
            return (MicyOptionsPage)GetDialogPage(typeof(MicyOptionsPage));
        }
    }
}
