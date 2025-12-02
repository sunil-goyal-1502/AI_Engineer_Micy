using System;
using System.Collections.Generic;
using System.Collections.ObjectModel;
using System.ComponentModel;
using System.Linq;
using System.Runtime.CompilerServices;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Input;
using Microsoft.VisualStudio.Shell;
using MicyVS.Services;

namespace MicyVS.ToolWindows
{
    /// <summary>
    /// Interaction logic for MicyReviewWindowControl.xaml
    /// </summary>
    public partial class MicyReviewWindowControl : UserControl
    {
        private readonly AzureDevOpsService _adoService;
        private ReviewViewModel _viewModel;
        private PullRequestData _prData;
        private ADOUrlParseResult _parseResult;

        public MicyReviewWindowControl()
        {
            InitializeComponent();
            _adoService = new AzureDevOpsService();
            _viewModel = new ReviewViewModel();
            DataContext = _viewModel;
        }

        public void SetReviewData(PullRequestData pr, string reviewContent, ADOUrlParseResult parseResult)
        {
            _prData = pr;
            _parseResult = parseResult;

            // Update header
            txtPRTitle.Text = pr.Title;
            txtPRId.Text = $"PR #{parseResult.PullRequestId}";
            txtPRAuthor.Text = $"Author: {pr.Author}";
            txtPRDescription.Text = pr.Description ?? "(No description)";

            // Parse review content into comments
            var comments = ParseReviewComments(reviewContent);
            _viewModel.Comments = new ObservableCollection<ReviewComment>(comments);

            // Update stats
            UpdateStats();

            // Bind to ItemsControl
            commentsPanel.ItemsSource = _viewModel.Comments;
        }

        private List<ReviewComment> ParseReviewComments(string reviewContent)
        {
            var comments = new List<ReviewComment>();
            
            if (string.IsNullOrEmpty(reviewContent))
                return comments;

            // Parse the AI review output
            // Expected format:
            // [CRITICAL] category | file:line - comment
            // [WARNING] category | file:line - comment
            // [INFO] category | file:line - comment
            
            var lines = reviewContent.Split(new[] { '\n', '\r' }, StringSplitOptions.RemoveEmptyEntries);
            
            foreach (var line in lines)
            {
                var comment = new ReviewComment();
                
                // Determine severity
                if (line.Contains("[CRITICAL]") || line.ToLower().Contains("critical:") || line.ToLower().Contains("🔴"))
                {
                    comment.Severity = "Critical";
                }
                else if (line.Contains("[WARNING]") || line.ToLower().Contains("warning:") || line.ToLower().Contains("⚠️") || line.ToLower().Contains("🟡"))
                {
                    comment.Severity = "Warning";
                }
                else if (line.Contains("[INFO]") || line.ToLower().Contains("suggestion:") || line.ToLower().Contains("info:") || line.ToLower().Contains("🔵"))
                {
                    comment.Severity = "Info";
                }
                else
                {
                    // Skip lines that don't look like review comments
                    if (line.Trim().Length < 10 || line.StartsWith("#") || line.StartsWith("---"))
                        continue;
                    comment.Severity = "Info";
                }

                // Try to extract file path
                var fileMatch = System.Text.RegularExpressions.Regex.Match(line, @"([a-zA-Z0-9_\-./\\]+\.[a-zA-Z0-9]+)(?::(\d+))?");
                if (fileMatch.Success)
                {
                    comment.FilePath = fileMatch.Groups[1].Value;
                    if (fileMatch.Groups[2].Success)
                    {
                        int.TryParse(fileMatch.Groups[2].Value, out int lineNum);
                        comment.LineNumber = lineNum;
                    }
                }
                else
                {
                    comment.FilePath = "(General)";
                }

                // Extract category if present
                var categoryMatch = System.Text.RegularExpressions.Regex.Match(line, @"\[(\w+)\]");
                if (categoryMatch.Success && categoryMatch.Groups[1].Value != "CRITICAL" && 
                    categoryMatch.Groups[1].Value != "WARNING" && categoryMatch.Groups[1].Value != "INFO")
                {
                    comment.Category = categoryMatch.Groups[1].Value;
                }
                else
                {
                    comment.Category = InferCategory(line);
                }

                // Clean up the comment text
                comment.Comment = CleanCommentText(line);
                
                if (!string.IsNullOrWhiteSpace(comment.Comment))
                {
                    comments.Add(comment);
                }
            }

            return comments;
        }

        private string InferCategory(string line)
        {
            var lower = line.ToLower();
            
            if (lower.Contains("security") || lower.Contains("vulnerab") || lower.Contains("injection") || lower.Contains("xss"))
                return "Security";
            if (lower.Contains("performance") || lower.Contains("slow") || lower.Contains("optimi") || lower.Contains("cache"))
                return "Performance";
            if (lower.Contains("error") || lower.Contains("exception") || lower.Contains("catch") || lower.Contains("throw"))
                return "Error Handling";
            if (lower.Contains("test") || lower.Contains("coverage") || lower.Contains("mock") || lower.Contains("assert"))
                return "Testing";
            if (lower.Contains("style") || lower.Contains("naming") || lower.Contains("format") || lower.Contains("indent"))
                return "Code Style";
            if (lower.Contains("document") || lower.Contains("comment") || lower.Contains("readme"))
                return "Documentation";
            if (lower.Contains("logic") || lower.Contains("bug") || lower.Contains("incorrect") || lower.Contains("wrong"))
                return "Logic";
            
            return "General";
        }

        private string CleanCommentText(string line)
        {
            // Remove severity tags
            var cleaned = line;
            cleaned = System.Text.RegularExpressions.Regex.Replace(cleaned, @"\[(CRITICAL|WARNING|INFO)\]", "");
            cleaned = System.Text.RegularExpressions.Regex.Replace(cleaned, @"^[\s\-\*:]+", "");
            cleaned = cleaned.Trim();
            
            return cleaned;
        }

        private void UpdateStats()
        {
            var comments = _viewModel.Comments;
            
            txtTotalComments.Text = comments.Count.ToString();
            txtCritical.Text = comments.Count(c => c.Severity == "Critical").ToString();
            txtWarnings.Text = comments.Count(c => c.Severity == "Warning").ToString();
            txtSuggestions.Text = comments.Count(c => c.Severity == "Info").ToString();
        }

        private async void BtnPostAll_Click(object sender, RoutedEventArgs e)
        {
            await ThreadHelper.JoinableTaskFactory.SwitchToMainThreadAsync();
            
            if (_prData == null || _parseResult == null)
            {
                MessageBox.Show("No PR data available.", "Error", MessageBoxButton.OK, MessageBoxImage.Error);
                return;
            }

            try
            {
                btnPostAll.IsEnabled = false;
                btnPostAll.Content = "📤 Posting...";

                // Combine all comments into one summary comment
                var summary = BuildReviewSummary();
                
                await _adoService.PostPRCommentAsync(
                    _parseResult.Organization,
                    _parseResult.Project,
                    _prData.Repository,
                    _parseResult.PullRequestId,
                    summary);

                MessageBox.Show("Review comments posted to PR successfully!", "Success", 
                    MessageBoxButton.OK, MessageBoxImage.Information);
                
                // Clear comments after posting
                _viewModel.Comments.Clear();
                UpdateStats();
            }
            catch (Exception ex)
            {
                MessageBox.Show($"Error posting comments: {ex.Message}", "Error", 
                    MessageBoxButton.OK, MessageBoxImage.Error);
                OutputWindowHelper.WriteLine($"Error posting PR comments: {ex}");
            }
            finally
            {
                btnPostAll.IsEnabled = true;
                btnPostAll.Content = "📤 Post All Comments";
            }
        }

        private string BuildReviewSummary()
        {
            var sb = new System.Text.StringBuilder();
            sb.AppendLine("## 🤖 AI Code Review by Micy");
            sb.AppendLine();
            sb.AppendLine($"**Summary:** {_viewModel.Comments.Count} findings");
            sb.AppendLine($"- 🔴 Critical: {_viewModel.Comments.Count(c => c.Severity == "Critical")}");
            sb.AppendLine($"- ⚠️ Warnings: {_viewModel.Comments.Count(c => c.Severity == "Warning")}");
            sb.AppendLine($"- 🔵 Info: {_viewModel.Comments.Count(c => c.Severity == "Info")}");
            sb.AppendLine();
            sb.AppendLine("---");
            sb.AppendLine();

            // Group by severity
            var criticals = _viewModel.Comments.Where(c => c.Severity == "Critical");
            var warnings = _viewModel.Comments.Where(c => c.Severity == "Warning");
            var infos = _viewModel.Comments.Where(c => c.Severity == "Info");

            if (criticals.Any())
            {
                sb.AppendLine("### 🔴 Critical Issues");
                foreach (var c in criticals)
                {
                    sb.AppendLine($"- **{c.FilePath}**: {c.Comment}");
                }
                sb.AppendLine();
            }

            if (warnings.Any())
            {
                sb.AppendLine("### ⚠️ Warnings");
                foreach (var c in warnings)
                {
                    sb.AppendLine($"- **{c.FilePath}**: {c.Comment}");
                }
                sb.AppendLine();
            }

            if (infos.Any())
            {
                sb.AppendLine("### 🔵 Suggestions");
                foreach (var c in infos)
                {
                    sb.AppendLine($"- **{c.FilePath}**: {c.Comment}");
                }
                sb.AppendLine();
            }

            return sb.ToString();
        }

        private void BtnIgnoreAll_Click(object sender, RoutedEventArgs e)
        {
            var result = MessageBox.Show(
                "Are you sure you want to clear all review comments?", 
                "Confirm Clear", 
                MessageBoxButton.YesNo, 
                MessageBoxImage.Question);

            if (result == MessageBoxResult.Yes)
            {
                _viewModel.Comments.Clear();
                UpdateStats();
            }
        }

        private void BtnBack_Click(object sender, RoutedEventArgs e)
        {
            // Navigate back - the parent control should handle this
            if (Parent is Panel panel)
            {
                panel.Children.Clear();
                panel.Children.Add(new TextBlock 
                { 
                    Text = "Ready. Select an action to get started.",
                    Opacity = 0.7
                });
            }
        }
    }

    #region View Models and Data Classes

    public class ReviewViewModel : INotifyPropertyChanged
    {
        private ObservableCollection<ReviewComment> _comments;

        public ObservableCollection<ReviewComment> Comments
        {
            get => _comments;
            set
            {
                _comments = value;
                OnPropertyChanged();
            }
        }

        public ICommand PostCommentCommand { get; }
        public ICommand IgnoreCommentCommand { get; }

        public ReviewViewModel()
        {
            Comments = new ObservableCollection<ReviewComment>();
            
            PostCommentCommand = new RelayCommand<ReviewComment>(async c =>
            {
                // Post individual comment - would need async command support
                MessageBox.Show($"Would post: {c.Comment}", "Post Comment", 
                    MessageBoxButton.OK, MessageBoxImage.Information);
            });
            
            IgnoreCommentCommand = new RelayCommand<ReviewComment>(c =>
            {
                Comments.Remove(c);
            });
        }

        public event PropertyChangedEventHandler PropertyChanged;

        protected void OnPropertyChanged([CallerMemberName] string name = null)
        {
            PropertyChanged?.Invoke(this, new PropertyChangedEventArgs(name));
        }
    }

    public class ReviewComment
    {
        public string Severity { get; set; }
        public string Category { get; set; }
        public string FilePath { get; set; }
        public int LineNumber { get; set; }
        public string Comment { get; set; }
    }

    public class RelayCommand<T> : ICommand
    {
        private readonly Action<T> _execute;
        private readonly Func<T, bool> _canExecute;

        public RelayCommand(Action<T> execute, Func<T, bool> canExecute = null)
        {
            _execute = execute ?? throw new ArgumentNullException(nameof(execute));
            _canExecute = canExecute;
        }

        public bool CanExecute(object parameter) => _canExecute?.Invoke((T)parameter) ?? true;

        public void Execute(object parameter) => _execute((T)parameter);

        public event EventHandler CanExecuteChanged
        {
            add => CommandManager.RequerySuggested += value;
            remove => CommandManager.RequerySuggested -= value;
        }
    }

    #endregion
}
