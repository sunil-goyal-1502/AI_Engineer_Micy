package com.micy.toolwindow

import com.intellij.openapi.application.ApplicationManager
import com.intellij.openapi.diagnostic.Logger
import com.intellij.openapi.project.Project
import com.intellij.openapi.ui.Messages
import com.intellij.openapi.wm.ToolWindow
import com.intellij.ui.components.JBScrollPane
import com.intellij.ui.components.JBTextField
import com.intellij.util.ui.JBUI
import com.micy.services.AzureDevOpsService
import com.micy.services.SemanticKernelService
import com.micy.settings.MicySettings
import java.awt.*
import java.util.concurrent.Executors
import javax.swing.*

/**
 * Main tool window for AI Engineer Micy
 * Provides buttons for PR review, bug fix, and settings access
 */
class MicyToolWindow(private val project: Project, private val toolWindow: ToolWindow) {
    
    private val logger = Logger.getInstance(MicyToolWindow::class.java)
    private val executor = Executors.newSingleThreadExecutor()
    
    // UI Components
    private val mainPanel = JPanel(BorderLayout())
    private val statusLabel = JLabel("Ready")
    private val markdownViewer = MarkdownViewer(project)  // Pass project for dialog support
    private var inputPanel: JPanel? = null
    private var inputField: JBTextField? = null
    private var inputCallback: ((String) -> Unit)? = null
    
    val content: JComponent
        get() = mainPanel
    
    init {
        createUI()
    }
    
    private fun createUI() {
        mainPanel.border = JBUI.Borders.empty(10)
        
        // Header panel with logo and title
        val headerPanel = JPanel(BorderLayout()).apply {
            border = JBUI.Borders.emptyBottom(10)
            
            val titleLabel = JLabel("<html><b>🤖 AI Engineer Micy</b></html>").apply {
                font = font.deriveFont(Font.BOLD, 16f)
            }
            add(titleLabel, BorderLayout.WEST)
            
            // Settings button
            val settingsButton = JButton("⚙️").apply {
                toolTipText = "Open Settings"
                addActionListener { openSettings() }
            }
            add(settingsButton, BorderLayout.EAST)
        }
        mainPanel.add(headerPanel, BorderLayout.NORTH)
        
        // Action buttons panel
        val buttonsPanel = JPanel(GridLayout(3, 2, 10, 10)).apply {
            border = JBUI.Borders.emptyBottom(10)
            
            add(createActionButton("📋 Review PR", "Review a Pull Request from Azure DevOps") {
                showInputDialog("Enter Azure DevOps PR URL:", "Review PR") { prUrl ->
                    reviewPullRequest(prUrl)
                }
            })
            
            add(createActionButton("🐛 Fix Bug", "Analyze and fix a bug from Azure DevOps") {
                showInputDialog("Enter Azure DevOps Bug URL:", "Fix Bug") { bugUrl ->
                    fixBug(bugUrl)
                }
            })
            
            add(createActionButton("📄 Review Local", "Review files in current project") {
                reviewLocalFiles()
            })
            
            add(createActionButton("🔐 Azure Login", "Login to Azure (opens browser)") {
                triggerAzureLogin()
            })
            
            add(createActionButton("🔧 Test Connection", "Test Azure DevOps connection") {
                testConnection()
            })
            
            add(createActionButton("🤖 Test AI", "Test Azure OpenAI connection") {
                testAIConnection()
            })
            
            add(createActionButton("🔄 Clear", "Clear the output panel") {
                markdownViewer.clear()
                updateStatus("Cleared")
            })
        }
        
        // Center panel with input and markdown viewer
        val centerPanel = JPanel(BorderLayout())
        
        // Inline input panel (hidden by default)
        inputPanel = createInputPanel()
        inputPanel?.isVisible = false
        centerPanel.add(inputPanel, BorderLayout.NORTH)
        
        // Markdown viewer - it already has its own scroll pane, don't wrap again
        val viewerContainer = JPanel(BorderLayout()).apply {
            border = JBUI.Borders.customLine(Color.GRAY, 1)
            // Allow the viewer to expand and fill available space
            minimumSize = Dimension(300, 200)
            preferredSize = Dimension(600, 400)
        }
        viewerContainer.add(markdownViewer.component, BorderLayout.CENTER)
        centerPanel.add(viewerContainer, BorderLayout.CENTER)
        
        // Combine buttons and center
        val contentPanel = JPanel(BorderLayout())
        contentPanel.add(buttonsPanel, BorderLayout.NORTH)
        contentPanel.add(centerPanel, BorderLayout.CENTER)
        
        mainPanel.add(contentPanel, BorderLayout.CENTER)
        
        // Status bar at bottom
        val statusPanel = JPanel(BorderLayout()).apply {
            border = JBUI.Borders.emptyTop(10)
            add(statusLabel, BorderLayout.WEST)
        }
        mainPanel.add(statusPanel, BorderLayout.SOUTH)
        
        // Initialize with welcome message
        showWelcomeMessage()
    }
    
    private fun createActionButton(text: String, tooltip: String, action: () -> Unit): JButton {
        return JButton(text).apply {
            toolTipText = tooltip
            addActionListener { action() }
        }
    }
    
    private fun createInputPanel(): JPanel {
        return JPanel(BorderLayout(5, 5)).apply {
            border = JBUI.Borders.empty(5)
            background = Color(240, 240, 255)
            
            val promptLabel = JLabel("Enter input:")
            add(promptLabel, BorderLayout.WEST)
            
            inputField = JBTextField().apply {
                addActionListener { submitInput() }
            }
            add(inputField, BorderLayout.CENTER)
            
            val buttonPanel = JPanel(FlowLayout(FlowLayout.RIGHT, 5, 0))
            buttonPanel.isOpaque = false
            
            buttonPanel.add(JButton("Submit").apply {
                addActionListener { submitInput() }
            })
            buttonPanel.add(JButton("Cancel").apply {
                addActionListener { hideInputPanel() }
            })
            add(buttonPanel, BorderLayout.EAST)
        }
    }
    
    private fun showInputDialog(prompt: String, title: String, callback: (String) -> Unit) {
        val input = Messages.showInputDialog(
            project,
            prompt,
            title,
            Messages.getQuestionIcon()
        )
        if (!input.isNullOrEmpty()) {
            callback(input)
        }
    }
    
    private fun submitInput() {
        val input = inputField?.text?.trim() ?: ""
        if (input.isNotEmpty()) {
            val callback = inputCallback
            hideInputPanel()
            callback?.invoke(input)
        }
    }
    
    private fun hideInputPanel() {
        inputPanel?.isVisible = false
        inputCallback = null
    }
    
    private fun showWelcomeMessage() {
        markdownViewer.setContent("""
# 🤖 Welcome to AI Engineer Micy

Your AI-powered code review assistant for Android Studio.

## Features

- **📋 Review PR**: Fetch and analyze Pull Requests from Azure DevOps
- **🐛 Fix Bug**: Analyze bugs and suggest fixes
- **📄 Review Local**: Review files in your current project
- **🔧 Test Connection**: Verify Azure DevOps connectivity
- **🤖 Test AI**: Verify Azure OpenAI connectivity

## Getting Started

1. Open **Settings > Tools > AI Engineer Micy**
2. Configure your Azure DevOps organization and authentication
3. Configure your Azure OpenAI endpoint
4. Set the `MICY_AZURE_OPENAI_KEY` environment variable

## Multi-Agent Review

Micy uses four specialized AI agents:
- 🐛 **Bugs & Quality Agent** - Logic errors, code quality
- 🔒 **Security Agent** - Vulnerabilities with SFI mapping
- 🔄 **DRY Agent** - Duplicate code detection
- 🧪 **Testing Agent** - Unit test suggestions

---
*Powered by Azure OpenAI and Microsoft SFI*
        """.trimIndent())
    }
    
    private fun updateStatus(message: String) {
        SwingUtilities.invokeLater {
            statusLabel.text = message
        }
    }
    
    private fun reviewPullRequest(prUrl: String) {
        updateStatus("Fetching PR details...")
        markdownViewer.clear()
        markdownViewer.appendHeading("🤖 AI Code Review by Micy")
        markdownViewer.appendLine()
        markdownViewer.showProgress("Fetching PR details...")
        
        executor.submit {
            try {
                val adoService = AzureDevOpsService.getInstance()
                val pr = adoService.fetchPullRequest(prUrl)
                
                if (pr == null) {
                    SwingUtilities.invokeLater {
                        markdownViewer.hideProgress()
                        markdownViewer.appendLine("❌ **Could not fetch PR details.** Please check the URL and your credentials.")
                        updateStatus("❌ Could not fetch PR details")
                    }
                    return@submit
                }
                
                SwingUtilities.invokeLater {
                    markdownViewer.appendLine("**PR #${pr.id}:** ${pr.title}")
                    markdownViewer.appendLine("**Author:** ${pr.author}")
                    markdownViewer.appendLine("**Files:** ${pr.files.size} changed")
                    markdownViewer.appendLine()
                    markdownViewer.appendHorizontalRule()
                    updateStatus("✅ Loaded PR #${pr.id}")
                }
                
                // Run multi-agent review
                SwingUtilities.invokeLater {
                    markdownViewer.showProgress("Running multi-agent code review...")
                }
                
                val skService = SemanticKernelService.getInstance()
                val comments = skService.reviewCodeWithStreaming(
                    pr,
                    onProgress = { message ->
                        SwingUtilities.invokeLater {
                            markdownViewer.showProgress(message)
                        }
                    },
                    onStreamMarkdown = { markdown ->
                        SwingUtilities.invokeLater {
                            markdownViewer.appendMarkdown(markdown)
                        }
                    }
                )
                
                SwingUtilities.invokeLater {
                    markdownViewer.hideProgress()
                    updateStatus("✅ Review complete: ${comments.size} issues found")
                    
                    // Ask to post comments if auto-post is enabled
                    val settings = MicySettings.getInstance()
                    if (settings.autoPostComments && comments.isNotEmpty()) {
                        val result = Messages.showYesNoDialog(
                            project,
                            "Found ${comments.size} issues. Post comments to PR?",
                            "Post Review Comments",
                            Messages.getQuestionIcon()
                        )
                        if (result == Messages.YES) {
                            postCommentsToPR(pr, comments)
                        }
                    }
                }
            } catch (e: Exception) {
                logger.error("Error reviewing PR", e)
                SwingUtilities.invokeLater {
                    markdownViewer.hideProgress()
                    markdownViewer.appendLine("❌ **Error:** ${e.message}")
                    updateStatus("❌ Error: ${e.message}")
                }
            }
        }
    }
    
    private fun postCommentsToPR(pr: com.micy.models.PullRequestData, comments: List<com.micy.models.ReviewComment>) {
        executor.submit {
            val adoService = AzureDevOpsService.getInstance()
            var successCount = 0
            var failCount = 0
            
            for (comment in comments) {
                if (adoService.postPRComment(pr, comment)) {
                    successCount++
                } else {
                    failCount++
                }
            }
            
            SwingUtilities.invokeLater {
                updateStatus("Posted $successCount comments ($failCount failed)")
                markdownViewer.appendLine("\n---\n✅ Posted $successCount comments to PR ($failCount failed)")
            }
        }
    }
    
    private fun fixBug(bugUrl: String) {
        updateStatus("Fetching bug details...")
        markdownViewer.clear()
        markdownViewer.appendHeading("🐛 Bug Analysis by Micy")
        markdownViewer.appendLine()
        markdownViewer.showProgress("Fetching bug details...")
        
        executor.submit {
            try {
                val adoService = AzureDevOpsService.getInstance()
                val bug = adoService.fetchBug(bugUrl)
                
                if (bug == null) {
                    SwingUtilities.invokeLater {
                        markdownViewer.hideProgress()
                        markdownViewer.appendLine("❌ **Could not fetch bug details.** Please check the URL and your credentials.")
                        updateStatus("❌ Could not fetch bug details")
                    }
                    return@submit
                }
                
                SwingUtilities.invokeLater {
                    markdownViewer.appendLine("**Bug #${bug.id}:** ${bug.title}")
                    markdownViewer.appendLine("**Severity:** ${bug.severity}")
                    markdownViewer.appendLine()
                    
                    if (!bug.description.isNullOrEmpty()) {
                        markdownViewer.appendLine("**Description:**")
                        markdownViewer.appendLine(bug.description!!)
                        markdownViewer.appendLine()
                    }
                    
                    if (!bug.reproSteps.isNullOrEmpty()) {
                        markdownViewer.appendLine("**Repro Steps:**")
                        markdownViewer.appendLine(bug.reproSteps!!)
                        markdownViewer.appendLine()
                    }
                    
                    markdownViewer.appendHorizontalRule()
                    markdownViewer.hideProgress()
                    updateStatus("✅ Loaded Bug #${bug.id}")
                    
                    // TODO: Implement bug fix workflow with AI analysis
                    markdownViewer.appendLine("\n*Bug fix workflow coming soon - analyzing code to suggest fixes...*")
                }
            } catch (e: Exception) {
                logger.error("Error fetching bug", e)
                SwingUtilities.invokeLater {
                    markdownViewer.hideProgress()
                    markdownViewer.appendLine("❌ **Error:** ${e.message}")
                    updateStatus("❌ Error: ${e.message}")
                }
            }
        }
    }
    
    private fun reviewLocalFiles() {
        markdownViewer.clear()
        markdownViewer.appendHeading("📄 Local Code Review")
        markdownViewer.appendLine()
        markdownViewer.appendLine("*Local file review coming soon...*")
        markdownViewer.appendLine()
        markdownViewer.appendLine("This feature will analyze files in your current project using the same multi-agent workflow.")
        updateStatus("Local review not yet implemented")
    }
    
    private fun testConnection() {
        updateStatus("Testing Azure DevOps connection...")
        markdownViewer.clear()
        markdownViewer.appendHeading("🔧 Connection Test")
        markdownViewer.appendLine()
        markdownViewer.showProgress("Testing Azure DevOps connection...")
        
        executor.submit {
            try {
                val adoService = AzureDevOpsService.getInstance()
                val (success, message) = adoService.testConnectionWithDetails()
                
                SwingUtilities.invokeLater {
                    markdownViewer.hideProgress()
                    if (success) {
                        markdownViewer.appendLine("✅ **Azure DevOps connection successful!**")
                        markdownViewer.appendLine()
                        markdownViewer.appendLine(message)
                        updateStatus("✅ Connection successful")
                    } else {
                        markdownViewer.appendLine("❌ **Azure DevOps connection failed.**")
                        markdownViewer.appendLine()
                        markdownViewer.appendLine(message)
                        updateStatus("❌ Connection failed")
                    }
                }
            } catch (e: Exception) {
                SwingUtilities.invokeLater {
                    markdownViewer.hideProgress()
                    markdownViewer.appendLine("❌ **Error:** ${e.message}")
                    updateStatus("❌ Error: ${e.message}")
                }
            }
        }
    }
    
    private fun triggerAzureLogin() {
        val adoService = AzureDevOpsService.getInstance()
        
        // Check if Azure CLI is installed (with detailed status)
        val (cliInstalled, cliStatus) = adoService.getAzureCliStatus()
        if (!cliInstalled) {
            markdownViewer.clear()
            markdownViewer.appendHeading("🔐 Azure Login")
            markdownViewer.appendLine()
            markdownViewer.appendLine("❌ **Azure CLI is not installed or not found.**")
            markdownViewer.appendLine()
            markdownViewer.appendLine(cliStatus)
            markdownViewer.appendLine()
            markdownViewer.appendLine("**Alternative: Use Personal Access Token (PAT)**")
            markdownViewer.appendLine("1. Go to Settings → Tools → AI Engineer Micy")
            markdownViewer.appendLine("2. Disable 'Use Azure Auth'")
            markdownViewer.appendLine("3. Enter your PAT from Azure DevOps")
            updateStatus("Azure CLI not found")
            return
        }
        
        // Show CLI status
        markdownViewer.clear()
        markdownViewer.appendHeading("🔐 Azure Login")
        markdownViewer.appendLine()
        markdownViewer.appendLine("✅ $cliStatus")
        markdownViewer.appendLine()
        
        // Check if already logged in
        if (adoService.isAzureCliLoggedIn()) {
            markdownViewer.appendLine("✅ **You are already logged in to Azure!**")
            markdownViewer.appendLine()
            markdownViewer.appendLine("Click 'Test Connection' to verify Azure DevOps access.")
            updateStatus("Already logged in")
            return
        }
        
        // Trigger interactive login
        markdownViewer.appendLine("🌐 **Opening browser for Azure login...**")
        markdownViewer.appendLine()
        markdownViewer.appendLine("Please complete the sign-in in your browser.")
        markdownViewer.appendLine()
        markdownViewer.appendLine("_Note: A browser window should open automatically._")
        markdownViewer.appendLine("_If it doesn't, the command output will be shown below._")
        markdownViewer.showProgress("Waiting for browser authentication...")
        updateStatus("Waiting for login...")
        
        adoService.triggerInteractiveLogin { success, message ->
            SwingUtilities.invokeLater {
                markdownViewer.hideProgress()
                if (success) {
                    markdownViewer.appendLine()
                    markdownViewer.appendLine("✅ **$message**")
                    markdownViewer.appendLine()
                    markdownViewer.appendLine("You can now use Azure DevOps features. Click 'Test Connection' to verify.")
                    updateStatus("✅ Login successful")
                } else {
                    markdownViewer.appendLine()
                    markdownViewer.appendLine("❌ **$message**")
                    updateStatus("❌ Login failed")
                }
            }
        }
    }
    
    private fun testAIConnection() {
        updateStatus("Testing Azure OpenAI connection...")
        markdownViewer.clear()
        markdownViewer.appendHeading("🤖 AI Connection Test")
        markdownViewer.appendLine()
        
        val skService = SemanticKernelService.getInstance()
        
        if (!skService.isAIAvailable()) {
            markdownViewer.appendLine("⚠️ **AI is not configured.**")
            markdownViewer.appendLine()
            markdownViewer.appendLine("Please configure:")
            markdownViewer.appendLine("- Azure OpenAI endpoint in Settings")
            markdownViewer.appendLine("- Set `MICY_AZURE_OPENAI_KEY` environment variable")
            markdownViewer.appendLine("- Restart Android Studio after setting the environment variable")
            updateStatus("⚠️ AI not configured")
            return
        }
        
        markdownViewer.showProgress("Testing Azure OpenAI connection...")
        
        executor.submit {
            try {
                val success = skService.testAIConnection()
                
                SwingUtilities.invokeLater {
                    markdownViewer.hideProgress()
                    if (success) {
                        markdownViewer.appendLine("✅ **Azure OpenAI connection successful!**")
                        markdownViewer.appendLine()
                        markdownViewer.appendLine("AI-powered code review is ready.")
                        updateStatus("✅ AI connection successful")
                    } else {
                        markdownViewer.appendLine("❌ **Azure OpenAI connection failed.**")
                        markdownViewer.appendLine()
                        markdownViewer.appendLine("Please check:")
                        markdownViewer.appendLine("- Endpoint URL is correct")
                        markdownViewer.appendLine("- API key is valid")
                        markdownViewer.appendLine("- Deployment name is correct")
                        updateStatus("❌ AI connection failed")
                    }
                }
            } catch (e: Exception) {
                SwingUtilities.invokeLater {
                    markdownViewer.hideProgress()
                    markdownViewer.appendLine("❌ **Error:** ${e.message}")
                    updateStatus("❌ Error: ${e.message}")
                }
            }
        }
    }
    
    private fun openSettings() {
        com.intellij.openapi.options.ShowSettingsUtil.getInstance()
            .showSettingsDialog(project, "AI Engineer Micy")
    }
}
