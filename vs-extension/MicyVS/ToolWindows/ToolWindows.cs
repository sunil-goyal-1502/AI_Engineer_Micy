using System;
using System.Runtime.InteropServices;
using System.Threading;
using System.Threading.Tasks;
using Community.VisualStudio.Toolkit;
using Microsoft.VisualStudio.Imaging;
using Microsoft.VisualStudio.Shell;

namespace MicyVS.ToolWindows
{
    /// <summary>
    /// Main Micy Tool Window
    /// </summary>
    public class MicyToolWindow : BaseToolWindow<MicyToolWindow>
    {
        public override string GetTitle(int toolWindowId) => "AI Engineer Micy";

        public override Type PaneType => typeof(Pane);

        public override async Task<System.Windows.FrameworkElement> CreateAsync(int toolWindowId, CancellationToken cancellationToken)
        {
            await Task.Yield();
            return new MicyToolWindowControl();
        }

        [Guid("a1b2c3d4-e5f6-7890-abcd-ef1234567893")]
        internal class Pane : ToolWindowPane
        {
            public Pane()
            {
                BitmapImageMoniker = KnownMonikers.StatusInformation;
            }
        }
    }

    /// <summary>
    /// Review Results Tool Window
    /// </summary>
    public class ReviewResultsWindow : BaseToolWindow<ReviewResultsWindow>
    {
        public override string GetTitle(int toolWindowId) => "Code Review Results";

        public override Type PaneType => typeof(Pane);

        public override async Task<System.Windows.FrameworkElement> CreateAsync(int toolWindowId, CancellationToken cancellationToken)
        {
            await Task.Yield();
            return new MicyReviewWindowControl();
        }

        [Guid("a1b2c3d4-e5f6-7890-abcd-ef1234567894")]
        internal class Pane : ToolWindowPane
        {
            public Pane()
            {
                BitmapImageMoniker = KnownMonikers.CodeReview;
            }
        }
    }
}
