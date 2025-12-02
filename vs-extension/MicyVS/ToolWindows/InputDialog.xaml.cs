using System.Windows;

namespace MicyVS.ToolWindows
{
    /// <summary>
    /// A simple input dialog window.
    /// </summary>
    public partial class InputDialog : Window
    {
        public string ResponseText => txtInput.Text;

        public InputDialog(string title, string prompt)
        {
            InitializeComponent();
            
            Title = title;
            txtTitle.Text = title;
            txtPrompt.Text = prompt;
            
            txtInput.Focus();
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
