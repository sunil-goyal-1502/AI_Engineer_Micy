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
        private ReviewViewModel _viewModel;
        private PullRequestData? _prData;

        public MicyReviewWindowControl()
        {
            InitializeComponent();
            _viewModel = new ReviewViewModel();
            DataContext = _viewModel;
        }

        public void SetReviewData(PullRequestData pr, List<ReviewComment> comments)
        {
            _prData = pr;

            // Update header
            txtPRTitle.Text = pr.Title;
            txtPRId.Text = $"PR #{pr.Id}";
            txtPRAuthor.Text = $"Author: {pr.Author}";
            txtPRDescription.Text = pr.Description ?? "(No description)";

            // Set comments
            _viewModel.Comments = new ObservableCollection<ReviewComment>(comments);

            // Update stats
            UpdateStats();

            // Bind to ItemsControl
            commentsPanel.ItemsSource = _viewModel.Comments;
        }

        private void UpdateStats()
        {
            var comments = _viewModel.Comments;
            
            txtTotalComments.Text = comments.Count.ToString();
            txtCritical.Text = comments.Count(c => c.Severity == "critical").ToString();
            txtWarnings.Text = comments.Count(c => c.Severity == "warning").ToString();
            txtSuggestions.Text = comments.Count(c => c.Severity == "suggestion").ToString();
        }

        private async void BtnPostAll_Click(object sender, RoutedEventArgs e)
        {
            await ThreadHelper.JoinableTaskFactory.SwitchToMainThreadAsync();
            
            if (_prData == null)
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
                
                await AzureDevOpsService.PostPRCommentAsync(_prData, summary);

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
                await OutputWindowHelper.WriteLineAsync($"Error posting PR comments: {ex}");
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
            sb.AppendLine($"- 🔴 Critical: {_viewModel.Comments.Count(c => c.Severity == "critical")}");
            sb.AppendLine($"- ⚠️ Warnings: {_viewModel.Comments.Count(c => c.Severity == "warning")}");
            sb.AppendLine($"- 🔵 Suggestions: {_viewModel.Comments.Count(c => c.Severity == "suggestion")}");
            sb.AppendLine();
            sb.AppendLine("---");
            sb.AppendLine();

            // Group by category for organized output
            var groupedComments = _viewModel.Comments.GroupBy(c => c.Category);
            
            foreach (var group in groupedComments)
            {
                sb.AppendLine($"### {group.Key}");
                sb.AppendLine();
                
                foreach (var c in group)
                {
                    // Severity icon
                    var severityIcon = c.Severity == "critical" ? "🔴" : c.Severity == "warning" ? "🟡" : "🔵";
                    
                    // File and line info
                    sb.AppendLine($"**{severityIcon} {c.FilePath}** (Line {c.Line})");
                    sb.AppendLine();
                    
                    // Comment
                    sb.AppendLine(c.Comment);
                    sb.AppendLine();
                    
                    // SFI info if present
                    if (!string.IsNullOrEmpty(c.SfiPillar))
                    {
                        sb.AppendLine($"🔒 **SFI**: {c.SfiPillar} | {c.SfiPrinciple}");
                        sb.AppendLine();
                    }
                    
                    // Suggested code with proper code block formatting
                    if (!string.IsNullOrEmpty(c.SuggestedCode))
                    {
                        sb.AppendLine("**💡 Suggested Fix:**");
                        sb.AppendLine("```");
                        sb.AppendLine(c.SuggestedCode);
                        sb.AppendLine("```");
                        sb.AppendLine();
                    }
                    
                    sb.AppendLine("---");
                    sb.AppendLine();
                }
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

    #region View Models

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
            _comments = new ObservableCollection<ReviewComment>();
            
            PostCommentCommand = new RelayCommand<ReviewComment>(c =>
            {
                MessageBox.Show($"Would post: {c.Content}", "Post Comment", 
                    MessageBoxButton.OK, MessageBoxImage.Information);
            });
            
            IgnoreCommentCommand = new RelayCommand<ReviewComment>(c =>
            {
                Comments.Remove(c);
            });
        }

        public event PropertyChangedEventHandler? PropertyChanged;

        protected void OnPropertyChanged([CallerMemberName] string? name = null)
        {
            PropertyChanged?.Invoke(this, new PropertyChangedEventArgs(name));
        }
    }

    public class RelayCommand<T> : ICommand
    {
        private readonly Action<T> _execute;
        private readonly Func<T, bool>? _canExecute;

        public RelayCommand(Action<T> execute, Func<T, bool>? canExecute = null)
        {
            _execute = execute ?? throw new ArgumentNullException(nameof(execute));
            _canExecute = canExecute;
        }

        public bool CanExecute(object? parameter) => _canExecute?.Invoke((T)parameter!) ?? true;

        public void Execute(object? parameter) => _execute((T)parameter!);

        public event EventHandler? CanExecuteChanged
        {
            add => CommandManager.RequerySuggested += value;
            remove => CommandManager.RequerySuggested -= value;
        }
    }

    #endregion
}
