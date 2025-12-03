using System;
using System.Collections.Generic;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading.Tasks;
using System.Windows;
using System.Windows.Controls;
using Microsoft.VisualStudio.Shell;
using MicyVS.Services;

namespace MicyVS.ToolWindows
{
    /// <summary>
    /// Streaming Markdown Viewer - renders markdown content like VS Code chat
    /// Supports real-time streaming updates with syntax highlighted code blocks
    /// </summary>
    public partial class MarkdownStreamViewer : UserControl
    {
        private StringBuilder _markdownContent = new StringBuilder();
        private PullRequestData? _prData;
        private List<ReviewComment>? _comments;
        private Action? _onClose;

        // VS Code-like dark theme colors
        private const string BACKGROUND_COLOR = "#1e1e1e";
        private const string TEXT_COLOR = "#d4d4d4";
        private const string HEADING_COLOR = "#569cd6";
        private const string CODE_BG_COLOR = "#2d2d2d";
        private const string CODE_BORDER_COLOR = "#404040";
        private const string LINK_COLOR = "#4ec9b0";
        private const string CRITICAL_COLOR = "#f44336";
        private const string WARNING_COLOR = "#ff9800";
        private const string SUGGESTION_COLOR = "#2196f3";
        private const string SUCCESS_COLOR = "#4caf50";

        public MarkdownStreamViewer()
        {
            InitializeComponent();
            InitializeViewer();
        }

        private void InitializeViewer()
        {
            // Initialize with empty content
            UpdateHtmlContent();
        }

        /// <summary>
        /// Set context data for the review
        /// </summary>
        public void SetContext(PullRequestData? prData, List<ReviewComment>? comments, Action? onClose = null)
        {
            _prData = prData;
            _comments = comments;
            _onClose = onClose;
        }

        /// <summary>
        /// Show the progress header with a message
        /// </summary>
        public void ShowProgress(string message, string icon = "⏳")
        {
            Dispatcher.Invoke(() =>
            {
                txtProgressIcon.Text = icon;
                txtProgressText.Text = message;
                progressHeader.Visibility = Visibility.Visible;
            });
        }

        /// <summary>
        /// Hide the progress header
        /// </summary>
        public void HideProgress()
        {
            Dispatcher.Invoke(() =>
            {
                progressHeader.Visibility = Visibility.Collapsed;
            });
        }

        /// <summary>
        /// Show the action footer
        /// </summary>
        public void ShowActions()
        {
            Dispatcher.Invoke(() =>
            {
                actionFooter.Visibility = Visibility.Visible;
            });
        }

        /// <summary>
        /// Clear all content
        /// </summary>
        public void Clear()
        {
            _markdownContent.Clear();
            UpdateHtmlContent();
            HideProgress();
            Dispatcher.Invoke(() =>
            {
                actionFooter.Visibility = Visibility.Collapsed;
            });
        }

        /// <summary>
        /// Append markdown content (streaming style)
        /// </summary>
        public void AppendMarkdown(string markdown)
        {
            _markdownContent.Append(markdown);
            UpdateHtmlContent();
        }

        /// <summary>
        /// Append a line of markdown
        /// </summary>
        public void AppendLine(string markdown = "")
        {
            _markdownContent.AppendLine(markdown);
            UpdateHtmlContent();
        }

        /// <summary>
        /// Set the entire markdown content
        /// </summary>
        public void SetMarkdown(string markdown)
        {
            _markdownContent.Clear();
            _markdownContent.Append(markdown);
            UpdateHtmlContent();
        }

        /// <summary>
        /// Append a horizontal rule
        /// </summary>
        public void AppendHorizontalRule()
        {
            _markdownContent.AppendLine("\n---\n");
            UpdateHtmlContent();
        }

        /// <summary>
        /// Append a heading
        /// </summary>
        public void AppendHeading(string text, int level = 2)
        {
            var prefix = new string('#', level);
            _markdownContent.AppendLine($"\n{prefix} {text}\n");
            UpdateHtmlContent();
        }

        /// <summary>
        /// Append a code block
        /// </summary>
        public void AppendCodeBlock(string code, string language = "")
        {
            _markdownContent.AppendLine($"```{language}");
            _markdownContent.AppendLine(code);
            _markdownContent.AppendLine("```\n");
            UpdateHtmlContent();
        }

        /// <summary>
        /// Append a table
        /// </summary>
        public void AppendTable(string[] headers, List<string[]> rows)
        {
            _markdownContent.AppendLine();
            _markdownContent.AppendLine("| " + string.Join(" | ", headers) + " |");
            _markdownContent.AppendLine("|" + string.Join("|", Array.ConvertAll(headers, _ => "---")) + "|");
            foreach (var row in rows)
            {
                _markdownContent.AppendLine("| " + string.Join(" | ", row) + " |");
            }
            _markdownContent.AppendLine();
            UpdateHtmlContent();
        }

        /// <summary>
        /// Append a review comment in styled format
        /// </summary>
        public void AppendReviewComment(ReviewComment comment)
        {
            var severityIcon = comment.Severity == "critical" ? "🔴" : 
                              comment.Severity == "warning" ? "🟡" : "🔵";
            var severityColor = comment.Severity == "critical" ? CRITICAL_COLOR : 
                               comment.Severity == "warning" ? WARNING_COLOR : SUGGESTION_COLOR;

            _markdownContent.AppendLine($"### {severityIcon} {comment.Category}\n");
            _markdownContent.AppendLine($"**File:** `{comment.FilePath}` (Line {comment.Line})\n");
            
            if (!string.IsNullOrEmpty(comment.SfiPillar))
            {
                _markdownContent.AppendLine($"🔒 **SFI:** {comment.SfiPillar} | {comment.SfiPrinciple}\n");
            }
            
            _markdownContent.AppendLine(comment.Comment + "\n");
            
            if (!string.IsNullOrEmpty(comment.SuggestedCode))
            {
                _markdownContent.AppendLine("**💡 Suggested Fix:**\n");
                _markdownContent.AppendLine("```");
                _markdownContent.AppendLine(comment.SuggestedCode);
                _markdownContent.AppendLine("```\n");
            }
            
            _markdownContent.AppendLine("---\n");
            UpdateHtmlContent();
        }

        /// <summary>
        /// Convert markdown to HTML and update the WebBrowser
        /// </summary>
        private void UpdateHtmlContent()
        {
            Dispatcher.Invoke(() =>
            {
                var html = ConvertMarkdownToHtml(_markdownContent.ToString());
                var fullHtml = WrapInHtmlDocument(html);
                webBrowser.NavigateToString(fullHtml);
            });
        }

        /// <summary>
        /// Convert markdown to HTML with syntax highlighting
        /// </summary>
        private string ConvertMarkdownToHtml(string markdown)
        {
            if (string.IsNullOrEmpty(markdown))
                return "<p style='opacity: 0.5;'>Waiting for content...</p>";

            var html = markdown;

            // Escape HTML first
            html = System.Net.WebUtility.HtmlEncode(html);

            // Code blocks with syntax highlighting
            html = Regex.Replace(html, @"```(\w*)\n([\s\S]*?)```", match =>
            {
                var language = match.Groups[1].Value;
                var code = match.Groups[2].Value.Trim();
                return $@"<pre class=""code-block""><code class=""language-{language}"">{code}</code></pre>";
            });

            // Inline code
            html = Regex.Replace(html, @"`([^`]+)`", @"<code class=""inline-code"">$1</code>");

            // Headers
            html = Regex.Replace(html, @"^### (.+)$", @"<h3>$1</h3>", RegexOptions.Multiline);
            html = Regex.Replace(html, @"^## (.+)$", @"<h2>$1</h2>", RegexOptions.Multiline);
            html = Regex.Replace(html, @"^# (.+)$", @"<h1>$1</h1>", RegexOptions.Multiline);

            // Bold
            html = Regex.Replace(html, @"\*\*([^*]+)\*\*", @"<strong>$1</strong>");

            // Italic
            html = Regex.Replace(html, @"\*([^*]+)\*", @"<em>$1</em>");

            // Horizontal rules
            html = Regex.Replace(html, @"^---$", @"<hr/>", RegexOptions.Multiline);

            // Tables
            html = ConvertTablesToHtml(html);

            // Line breaks
            html = Regex.Replace(html, @"\n\n", "</p><p>");
            html = Regex.Replace(html, @"\n", "<br/>");

            // Wrap in paragraph
            html = "<p>" + html + "</p>";

            // Clean up empty paragraphs
            html = Regex.Replace(html, @"<p>\s*</p>", "");
            html = Regex.Replace(html, @"<p><hr/></p>", "<hr/>");
            html = Regex.Replace(html, @"<p>(<h[1-6]>)", "$1");
            html = Regex.Replace(html, @"(</h[1-6]>)</p>", "$1");

            return html;
        }

        /// <summary>
        /// Convert markdown tables to HTML
        /// </summary>
        private string ConvertTablesToHtml(string html)
        {
            var tablePattern = @"\|(.+)\|[\r\n]+\|[-\s|]+\|[\r\n]+((?:\|.+\|[\r\n]*)+)";
            
            return Regex.Replace(html, tablePattern, match =>
            {
                var headerRow = match.Groups[1].Value;
                var bodyRows = match.Groups[2].Value;

                var headers = headerRow.Split('|');
                var headerHtml = "<tr>" + string.Join("", Array.ConvertAll(headers, h => 
                    $"<th>{h.Trim()}</th>")) + "</tr>";

                var rows = bodyRows.Trim().Split('\n');
                var bodyHtml = "";
                foreach (var row in rows)
                {
                    var cells = row.Trim().Trim('|').Split('|');
                    bodyHtml += "<tr>" + string.Join("", Array.ConvertAll(cells, c => 
                        $"<td>{c.Trim()}</td>")) + "</tr>";
                }

                return $@"<table class=""md-table"">{headerHtml}{bodyHtml}</table>";
            });
        }

        /// <summary>
        /// Wrap HTML content in a full document with styles
        /// </summary>
        private string WrapInHtmlDocument(string bodyContent)
        {
            return $@"
<!DOCTYPE html>
<html>
<head>
    <meta charset=""utf-8"">
    <style>
        * {{
            box-sizing: border-box;
        }}
        body {{
            font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Oxygen, Ubuntu, sans-serif;
            font-size: 13px;
            line-height: 1.6;
            color: {TEXT_COLOR};
            background-color: {BACKGROUND_COLOR};
            padding: 16px;
            margin: 0;
        }}
        h1, h2, h3, h4 {{
            color: {HEADING_COLOR};
            margin-top: 20px;
            margin-bottom: 10px;
            font-weight: 600;
        }}
        h1 {{ font-size: 24px; }}
        h2 {{ font-size: 20px; }}
        h3 {{ font-size: 16px; }}
        p {{
            margin: 8px 0;
        }}
        hr {{
            border: none;
            border-top: 1px solid {CODE_BORDER_COLOR};
            margin: 16px 0;
        }}
        .code-block {{
            background-color: {CODE_BG_COLOR};
            border: 1px solid {CODE_BORDER_COLOR};
            border-radius: 6px;
            padding: 12px 16px;
            margin: 12px 0;
            overflow-x: auto;
            font-family: 'Cascadia Code', 'Fira Code', Consolas, monospace;
            font-size: 12px;
            line-height: 1.5;
        }}
        .code-block code {{
            color: {TEXT_COLOR};
            white-space: pre;
        }}
        .inline-code {{
            background-color: {CODE_BG_COLOR};
            border: 1px solid {CODE_BORDER_COLOR};
            border-radius: 3px;
            padding: 2px 6px;
            font-family: 'Cascadia Code', 'Fira Code', Consolas, monospace;
            font-size: 12px;
        }}
        strong {{
            color: #ffffff;
            font-weight: 600;
        }}
        em {{
            font-style: italic;
        }}
        a {{
            color: {LINK_COLOR};
            text-decoration: none;
        }}
        a:hover {{
            text-decoration: underline;
        }}
        .md-table {{
            border-collapse: collapse;
            width: 100%;
            margin: 12px 0;
            font-size: 12px;
        }}
        .md-table th, .md-table td {{
            border: 1px solid {CODE_BORDER_COLOR};
            padding: 8px 12px;
            text-align: left;
        }}
        .md-table th {{
            background-color: {CODE_BG_COLOR};
            font-weight: 600;
            color: {HEADING_COLOR};
        }}
        .md-table tr:nth-child(even) {{
            background-color: rgba(255,255,255,0.03);
        }}
        .severity-critical {{
            color: {CRITICAL_COLOR};
        }}
        .severity-warning {{
            color: {WARNING_COLOR};
        }}
        .severity-suggestion {{
            color: {SUGGESTION_COLOR};
        }}
        .success {{
            color: {SUCCESS_COLOR};
        }}
        /* Scrollbar styling */
        ::-webkit-scrollbar {{
            width: 10px;
            height: 10px;
        }}
        ::-webkit-scrollbar-track {{
            background: {BACKGROUND_COLOR};
        }}
        ::-webkit-scrollbar-thumb {{
            background: {CODE_BORDER_COLOR};
            border-radius: 5px;
        }}
        ::-webkit-scrollbar-thumb:hover {{
            background: #555;
        }}
    </style>
</head>
<body>
    {bodyContent}
    <script>
        // Auto-scroll to bottom on content update
        window.scrollTo(0, document.body.scrollHeight);
    </script>
</body>
</html>";
        }

        #region Event Handlers

        private void WebBrowser_Navigating(object sender, System.Windows.Navigation.NavigatingCancelEventArgs e)
        {
            // Allow about:blank and data: URLs for our content
            if (e.Uri != null && !e.Uri.ToString().StartsWith("about:") && !e.Uri.ToString().StartsWith("data:"))
            {
                e.Cancel = true;
                // Open external links in default browser
                try
                {
                    System.Diagnostics.Process.Start(e.Uri.ToString());
                }
                catch { }
            }
        }

        private async void BtnPostComments_Click(object sender, RoutedEventArgs e)
        {
            if (_prData == null || _comments == null || _comments.Count == 0)
            {
                MessageBox.Show("No comments to post.", "Info", MessageBoxButton.OK, MessageBoxImage.Information);
                return;
            }

            try
            {
                btnPostComments.IsEnabled = false;
                btnPostComments.Content = "📤 Posting...";
                ShowProgress("Posting comments to PR...", "📤");

                var summary = BuildReviewSummary();
                await AzureDevOpsService.PostPRCommentAsync(_prData, summary);

                HideProgress();
                AppendLine("\n\n## ✅ Comments Posted Successfully!\n");
                AppendLine("Your review comments have been posted to the PR.\n");

                MessageBox.Show("Review comments posted to PR successfully!", "Success",
                    MessageBoxButton.OK, MessageBoxImage.Information);
            }
            catch (Exception ex)
            {
                HideProgress();
                AppendLine($"\n\n## ❌ Error Posting Comments\n");
                AppendLine($"Error: {ex.Message}\n");

                MessageBox.Show($"Error posting comments: {ex.Message}", "Error",
                    MessageBoxButton.OK, MessageBoxImage.Error);
            }
            finally
            {
                btnPostComments.IsEnabled = true;
                btnPostComments.Content = "📤 Post All Comments";
            }
        }

        private void BtnCopyMarkdown_Click(object sender, RoutedEventArgs e)
        {
            try
            {
                Clipboard.SetText(_markdownContent.ToString());
                MessageBox.Show("Markdown copied to clipboard!", "Success",
                    MessageBoxButton.OK, MessageBoxImage.Information);
            }
            catch (Exception ex)
            {
                MessageBox.Show($"Error copying: {ex.Message}", "Error",
                    MessageBoxButton.OK, MessageBoxImage.Error);
            }
        }

        private void BtnClose_Click(object sender, RoutedEventArgs e)
        {
            _onClose?.Invoke();
        }

        private string BuildReviewSummary()
        {
            if (_comments == null) return "";

            var sb = new StringBuilder();
            sb.AppendLine("## 🤖 AI Code Review by Micy");
            sb.AppendLine();
            sb.AppendLine($"**Summary:** {_comments.Count} findings");
            sb.AppendLine($"- 🔴 Critical: {_comments.FindAll(c => c.Severity == "critical").Count}");
            sb.AppendLine($"- ⚠️ Warnings: {_comments.FindAll(c => c.Severity == "warning").Count}");
            sb.AppendLine($"- 🔵 Suggestions: {_comments.FindAll(c => c.Severity == "suggestion").Count}");
            sb.AppendLine();
            sb.AppendLine("---");
            sb.AppendLine();

            foreach (var c in _comments)
            {
                var severityIcon = c.Severity == "critical" ? "🔴" : c.Severity == "warning" ? "🟡" : "🔵";
                sb.AppendLine($"### {severityIcon} {c.FilePath} (Line {c.Line})");
                sb.AppendLine();
                sb.AppendLine(c.Comment);
                sb.AppendLine();

                if (!string.IsNullOrEmpty(c.SfiPillar))
                {
                    sb.AppendLine($"🔒 **SFI**: {c.SfiPillar} | {c.SfiPrinciple}");
                    sb.AppendLine();
                }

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

            return sb.ToString();
        }

        #endregion
    }
}
