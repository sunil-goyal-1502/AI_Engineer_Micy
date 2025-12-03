package com.micy.actions

import com.intellij.openapi.actionSystem.AnAction
import com.intellij.openapi.actionSystem.AnActionEvent
import com.intellij.openapi.project.Project
import com.intellij.openapi.ui.Messages
import com.intellij.openapi.wm.ToolWindowManager
import com.micy.services.AzureDevOpsService
import com.micy.services.SemanticKernelService
import com.micy.settings.MicySettings

/**
 * Action to review a Pull Request from Azure DevOps
 */
class ReviewPRAction : AnAction() {
    
    override fun actionPerformed(e: AnActionEvent) {
        val project = e.project ?: return
        
        val prUrl = Messages.showInputDialog(
            project,
            "Enter Azure DevOps Pull Request URL:",
            "Review Pull Request",
            Messages.getQuestionIcon()
        )
        
        if (prUrl.isNullOrEmpty()) return
        
        // Open the tool window and trigger review
        openToolWindow(project)
        
        // The actual review will be handled by the tool window
        // For now, show a message that the URL was received
        Messages.showInfoMessage(
            project,
            "Opening PR review for: $prUrl\n\nPlease use the Micy tool window for the full review experience.",
            "Review Started"
        )
    }
    
    override fun update(e: AnActionEvent) {
        e.presentation.isEnabled = e.project != null
    }
    
    private fun openToolWindow(project: Project) {
        val toolWindow = ToolWindowManager.getInstance(project).getToolWindow("AI Engineer Micy")
        toolWindow?.show()
    }
}

/**
 * Action to fix a bug from Azure DevOps
 */
class FixBugAction : AnAction() {
    
    override fun actionPerformed(e: AnActionEvent) {
        val project = e.project ?: return
        
        val bugUrl = Messages.showInputDialog(
            project,
            "Enter Azure DevOps Bug/Work Item URL:",
            "Fix Bug",
            Messages.getQuestionIcon()
        )
        
        if (bugUrl.isNullOrEmpty()) return
        
        openToolWindow(project)
        
        Messages.showInfoMessage(
            project,
            "Opening bug analysis for: $bugUrl\n\nPlease use the Micy tool window for the full experience.",
            "Bug Analysis Started"
        )
    }
    
    override fun update(e: AnActionEvent) {
        e.presentation.isEnabled = e.project != null
    }
    
    private fun openToolWindow(project: Project) {
        val toolWindow = ToolWindowManager.getInstance(project).getToolWindow("AI Engineer Micy")
        toolWindow?.show()
    }
}

/**
 * Action to review local files in the current project
 */
class ReviewLocalAction : AnAction() {
    
    override fun actionPerformed(e: AnActionEvent) {
        val project = e.project ?: return
        
        openToolWindow(project)
        
        Messages.showInfoMessage(
            project,
            "Local file review is coming soon.\n\nPlease use the Micy tool window.",
            "Review Local Files"
        )
    }
    
    override fun update(e: AnActionEvent) {
        e.presentation.isEnabled = e.project != null
    }
    
    private fun openToolWindow(project: Project) {
        val toolWindow = ToolWindowManager.getInstance(project).getToolWindow("AI Engineer Micy")
        toolWindow?.show()
    }
}

/**
 * Action to test Azure DevOps connection
 */
class TestConnectionAction : AnAction() {
    
    override fun actionPerformed(e: AnActionEvent) {
        val project = e.project ?: return
        
        val settings = MicySettings.getInstance()
        if (settings.organizationUrl.isEmpty()) {
            Messages.showWarningDialog(
                project,
                "Azure DevOps organization URL is not configured.\n\nGo to Settings > Tools > AI Engineer Micy to configure.",
                "Configuration Required"
            )
            return
        }
        
        try {
            val adoService = AzureDevOpsService.getInstance()
            val success = adoService.testConnection()
            
            if (success) {
                Messages.showInfoMessage(
                    project,
                    "✅ Azure DevOps connection successful!\n\nConnected to: ${settings.organizationUrl}",
                    "Connection Test"
                )
            } else {
                Messages.showErrorDialog(
                    project,
                    "❌ Azure DevOps connection failed.\n\nPlease check your configuration in Settings > Tools > AI Engineer Micy.",
                    "Connection Test Failed"
                )
            }
        } catch (ex: Exception) {
            Messages.showErrorDialog(
                project,
                "❌ Connection error: ${ex.message}",
                "Connection Test Failed"
            )
        }
    }
    
    override fun update(e: AnActionEvent) {
        e.presentation.isEnabled = e.project != null
    }
}

/**
 * Action to test Azure OpenAI connection
 */
class TestAIAction : AnAction() {
    
    override fun actionPerformed(e: AnActionEvent) {
        val project = e.project ?: return
        
        val skService = SemanticKernelService.getInstance()
        
        if (!skService.isAIAvailable()) {
            Messages.showWarningDialog(
                project,
                "Azure OpenAI is not configured.\n\n" +
                "Please:\n" +
                "1. Configure endpoint in Settings > Tools > AI Engineer Micy\n" +
                "2. Set MICY_AZURE_OPENAI_KEY environment variable\n" +
                "3. Restart Android Studio",
                "AI Not Configured"
            )
            return
        }
        
        try {
            val success = skService.testAIConnection()
            
            if (success) {
                val settings = MicySettings.getInstance()
                Messages.showInfoMessage(
                    project,
                    "✅ Azure OpenAI connection successful!\n\n" +
                    "Endpoint: ${settings.azureOpenAIEndpoint}\n" +
                    "Deployment: ${settings.azureOpenAIDeployment}",
                    "AI Connection Test"
                )
            } else {
                Messages.showErrorDialog(
                    project,
                    "❌ Azure OpenAI connection failed.\n\nThe AI endpoint responded but the test failed.",
                    "AI Connection Test Failed"
                )
            }
        } catch (ex: Exception) {
            Messages.showErrorDialog(
                project,
                "❌ AI connection error: ${ex.message}",
                "AI Connection Test Failed"
            )
        }
    }
    
    override fun update(e: AnActionEvent) {
        e.presentation.isEnabled = e.project != null
    }
}

/**
 * Action to open Micy settings
 */
class OpenSettingsAction : AnAction() {
    
    override fun actionPerformed(e: AnActionEvent) {
        val project = e.project ?: return
        
        com.intellij.openapi.options.ShowSettingsUtil.getInstance()
            .showSettingsDialog(project, "AI Engineer Micy")
    }
    
    override fun update(e: AnActionEvent) {
        e.presentation.isEnabled = e.project != null
    }
}
