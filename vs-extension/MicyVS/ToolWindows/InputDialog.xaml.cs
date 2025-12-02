using System;
using System.Runtime.InteropServices;
using System.Windows;
using System.Windows.Input;
using System.Windows.Interop;
using Microsoft.VisualStudio.Shell;

namespace MicyVS.ToolWindows
{
    /// <summary>
    /// A simple input dialog window.
    /// </summary>
    public partial class InputDialog : Window
    {
        [DllImport("user32.dll")]
        private static extern bool SetForegroundWindow(IntPtr hWnd);
        
        [DllImport("user32.dll")]
        private static extern IntPtr SetFocus(IntPtr hWnd);

        public string ResponseText => txtInput.Text;

        public InputDialog(string title, string prompt)
        {
            InitializeComponent();
            
            Title = title;
            txtTitle.Text = title;
            txtPrompt.Text = prompt;

            // Set the owner to Visual Studio's main window
            ThreadHelper.ThrowIfNotOnUIThread();
            var vsHwnd = System.Diagnostics.Process.GetCurrentProcess().MainWindowHandle;
            if (vsHwnd != IntPtr.Zero)
            {
                var helper = new WindowInteropHelper(this);
                helper.Owner = vsHwnd;
            }

            // Multiple focus attempts
            Loaded += OnLoaded;
            Activated += OnActivated;
            ContentRendered += OnContentRendered;
        }

        private void OnLoaded(object sender, RoutedEventArgs e)
        {
            FocusTextBox();
        }

        private void OnActivated(object sender, EventArgs e)
        {
            FocusTextBox();
        }

        private void OnContentRendered(object sender, EventArgs e)
        {
            // Force window to foreground and focus textbox
            var hwnd = new WindowInteropHelper(this).Handle;
            if (hwnd != IntPtr.Zero)
            {
                SetForegroundWindow(hwnd);
            }
            
            FocusTextBox();
        }

        private void FocusTextBox()
        {
            txtInput.Focus();
            Keyboard.Focus(txtInput);
            txtInput.SelectAll();
        }

        private void BtnOK_Click(object sender, RoutedEventArgs e)
        {
            DialogResult = true;
            Close();
        }

        private void BtnCancel_Click(object sender, RoutedEventArgs e)
        {
            DialogResult = false;
            Close();
        }
    }
}
