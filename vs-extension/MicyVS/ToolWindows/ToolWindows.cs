using System;
using System.Runtime.InteropServices;
using Microsoft.VisualStudio.Shell;

namespace MicyVS.ToolWindows
{
    /// <summary>
    /// Main Micy Tool Window
    /// </summary>
    [Guid("a1b2c3d4-e5f6-7890-abcd-ef1234567893")]
    public class MicyToolWindow : ToolWindowPane
    {
        public MicyToolWindow() : base(null)
        {
            Caption = "AI Engineer Micy";
            Content = new MicyToolWindowControl();
        }
    }

    /// <summary>
    /// Review Results Tool Window
    /// </summary>
    [Guid("a1b2c3d4-e5f6-7890-abcd-ef1234567894")]
    public class ReviewResultsWindow : ToolWindowPane
    {
        public ReviewResultsWindow() : base(null)
        {
            Caption = "Code Review Results";
            Content = new MicyReviewWindowControl();
        }
    }
}
