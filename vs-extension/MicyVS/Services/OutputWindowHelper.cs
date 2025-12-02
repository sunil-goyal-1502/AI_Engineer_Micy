using System;
using System.Threading.Tasks;
using Microsoft.VisualStudio.Shell;
using Microsoft.VisualStudio.Shell.Interop;

namespace MicyVS.Services
{
    /// <summary>
    /// Helper for writing to the Visual Studio Output Window
    /// </summary>
    public static class OutputWindowHelper
    {
        private static IVsOutputWindowPane? _outputPane;
        private static readonly Guid _paneGuid = new Guid("A1B2C3D4-E5F6-7890-ABCD-EF1234567891");

        /// <summary>
        /// Write a line to the Micy output pane
        /// </summary>
        public static async Task WriteLineAsync(string message)
        {
            await ThreadHelper.JoinableTaskFactory.SwitchToMainThreadAsync();

            if (_outputPane == null)
            {
                var outputWindow = await VS.Services.GetOutputWindowAsync();
                if (outputWindow != null)
                {
                    outputWindow.CreatePane(ref Unsafe.AsRef(_paneGuid), "AI Engineer Micy", 1, 1);
                    outputWindow.GetPane(ref Unsafe.AsRef(_paneGuid), out _outputPane);
                }
            }

            if (_outputPane != null)
            {
                var timestamp = DateTime.Now.ToString("HH:mm:ss");
                _outputPane.OutputStringThreadSafe($"[{timestamp}] {message}\n");
                _outputPane.Activate();
            }
        }

        /// <summary>
        /// Clear the output pane
        /// </summary>
        public static async Task ClearAsync()
        {
            await ThreadHelper.JoinableTaskFactory.SwitchToMainThreadAsync();
            _outputPane?.Clear();
        }

        /// <summary>
        /// Helper class for ref handling
        /// </summary>
        private static class Unsafe
        {
            public static ref T AsRef<T>(in T source) => ref System.Runtime.CompilerServices.Unsafe.AsRef(source);
        }
    }
}
