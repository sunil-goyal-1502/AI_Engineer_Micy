package com.micy.settings

import com.intellij.openapi.options.Configurable
import com.intellij.openapi.options.ConfigurationException
import com.intellij.ui.components.JBCheckBox
import com.intellij.ui.components.JBLabel
import com.intellij.ui.components.JBPasswordField
import com.intellij.ui.components.JBTextField
import com.intellij.util.ui.FormBuilder
import javax.swing.JComponent
import javax.swing.JPanel
import javax.swing.JComboBox
import javax.swing.DefaultComboBoxModel

/**
 * Settings UI for AI Engineer Micy
 * Accessible via Settings > Tools > AI Engineer Micy
 */
class MicyConfigurable : Configurable {
    
    private var mainPanel: JPanel? = null
    
    // Azure DevOps fields
    private val organizationUrlField = JBTextField()
    private val defaultProjectField = JBTextField()
    private val useAzureAuthCheckbox = JBCheckBox("Use Azure CLI Authentication")
    private val patField = JBPasswordField()
    
    // AI Provider selection
    private val aiProviderCombo = JComboBox<String>()
    
    // Azure OpenAI fields
    private val endpointField = JBTextField()
    private val deploymentField = JBTextField()
    private val apiVersionField = JBTextField()
    
    // Anthropic fields
    private val anthropicModelField = JBTextField()
    
    // Agent toggles
    private val enableBugsAgentCheckbox = JBCheckBox("Enable Bugs & Quality Agent")
    private val enableSecurityAgentCheckbox = JBCheckBox("Enable Security Agent (SFI)")
    private val enableDRYAgentCheckbox = JBCheckBox("Enable DRY Agent")
    private val enableTestingAgentCheckbox = JBCheckBox("Enable Testing Agent")
    private val autoPostCommentsCheckbox = JBCheckBox("Auto-post comments to PR")
    
    override fun getDisplayName(): String = "AI Engineer Micy"
    
    override fun createComponent(): JComponent {
        val settings = MicySettings.getInstance()
        
        // Load current values
        organizationUrlField.text = settings.organizationUrl
        defaultProjectField.text = settings.defaultProject
        useAzureAuthCheckbox.isSelected = settings.useAzureAuth
        patField.text = settings.personalAccessToken
        
        // AI Provider setup
        aiProviderCombo.model = DefaultComboBoxModel(arrayOf("ANTHROPIC", "AZURE_OPENAI"))
        aiProviderCombo.selectedItem = settings.aiProvider
        
        endpointField.text = settings.azureOpenAIEndpoint
        deploymentField.text = settings.azureOpenAIDeployment
        apiVersionField.text = settings.azureOpenAIApiVersion
        
        anthropicModelField.text = settings.anthropicModel
        
        enableBugsAgentCheckbox.isSelected = settings.enableBugsAgent
        enableSecurityAgentCheckbox.isSelected = settings.enableSecurityAgent
        enableDRYAgentCheckbox.isSelected = settings.enableDRYAgent
        enableTestingAgentCheckbox.isSelected = settings.enableTestingAgent
        autoPostCommentsCheckbox.isSelected = settings.autoPostComments
        
        // Check API key status for Azure OpenAI
        val azureKeyStatus = if (MicySettings.getAzureOpenAIKey().isNullOrEmpty()) {
            "⚠️ Not Set - Set MICY_AZURE_OPENAI_KEY env var"
        } else {
            "✅ Configured"
        }
        
        // Check API key status for Anthropic
        val anthropicKeyStatus = if (MicySettings.getAnthropicKey().isNullOrEmpty()) {
            "⚠️ Not Set - Set MICY_ANTHROPIC_KEY env var"
        } else {
            "✅ Configured"
        }
        
        mainPanel = FormBuilder.createFormBuilder()
            // Azure DevOps Section
            .addSeparator()
            .addComponent(JBLabel("<html><b>🔷 Azure DevOps Configuration</b></html>"))
            .addLabeledComponent("Organization URL:", organizationUrlField)
            .addTooltip("e.g., https://dev.azure.com/your-org")
            .addLabeledComponent("Default Project:", defaultProjectField)
            .addComponent(useAzureAuthCheckbox)
            .addTooltip("Use 'az login' credentials (recommended)")
            .addLabeledComponent("Personal Access Token:", patField)
            .addTooltip("Used when Azure CLI auth is disabled")
            
            // AI Provider Section
            .addSeparator()
            .addComponent(JBLabel("<html><b>🤖 AI Provider Selection</b></html>"))
            .addLabeledComponent("AI Provider:", aiProviderCombo)
            .addTooltip("Choose between Anthropic Claude or Azure OpenAI")
            
            // Anthropic Section
            .addSeparator()
            .addComponent(JBLabel("<html><b>🟠 Anthropic Claude Configuration</b></html>"))
            .addLabeledComponent("Model:", anthropicModelField)
            .addTooltip("e.g., claude-sonnet-4-20250514, claude-3-5-sonnet-20241022")
            .addComponent(JBLabel("API Key: $anthropicKeyStatus"))
            .addTooltip("Set MICY_ANTHROPIC_KEY env var or use built-in key")
            
            // Azure OpenAI Section
            .addSeparator()
            .addComponent(JBLabel("<html><b>🔵 Azure OpenAI Configuration</b></html>"))
            .addLabeledComponent("Endpoint:", endpointField)
            .addLabeledComponent("Deployment:", deploymentField)
            .addLabeledComponent("API Version:", apiVersionField)
            .addComponent(JBLabel("API Key: $azureKeyStatus"))
            .addTooltip("Set MICY_AZURE_OPENAI_KEY environment variable and restart IDE")
            
            // Agent Settings
            .addSeparator()
            .addComponent(JBLabel("<html><b>🔧 Agent Settings</b></html>"))
            .addComponent(enableBugsAgentCheckbox)
            .addTooltip("Detect bugs, logic errors, and code quality issues")
            .addComponent(enableSecurityAgentCheckbox)
            .addTooltip("Find security vulnerabilities with Microsoft SFI mapping")
            .addComponent(enableDRYAgentCheckbox)
            .addTooltip("Detect duplicate code and suggest refactoring")
            .addComponent(enableTestingAgentCheckbox)
            .addTooltip("Generate unit test suggestions")
            .addComponent(autoPostCommentsCheckbox)
            .addTooltip("Automatically post review comments to PR (use with caution)")
            
            .addComponentFillVertically(JPanel(), 0)
            .panel
        
        return mainPanel!!
    }
    
    override fun isModified(): Boolean {
        val settings = MicySettings.getInstance()
        return organizationUrlField.text != settings.organizationUrl ||
               defaultProjectField.text != settings.defaultProject ||
               useAzureAuthCheckbox.isSelected != settings.useAzureAuth ||
               String(patField.password) != settings.personalAccessToken ||
               aiProviderCombo.selectedItem as String != settings.aiProvider ||
               endpointField.text != settings.azureOpenAIEndpoint ||
               deploymentField.text != settings.azureOpenAIDeployment ||
               apiVersionField.text != settings.azureOpenAIApiVersion ||
               anthropicModelField.text != settings.anthropicModel ||
               enableBugsAgentCheckbox.isSelected != settings.enableBugsAgent ||
               enableSecurityAgentCheckbox.isSelected != settings.enableSecurityAgent ||
               enableDRYAgentCheckbox.isSelected != settings.enableDRYAgent ||
               enableTestingAgentCheckbox.isSelected != settings.enableTestingAgent ||
               autoPostCommentsCheckbox.isSelected != settings.autoPostComments
    }
    
    @Throws(ConfigurationException::class)
    override fun apply() {
        val settings = MicySettings.getInstance()
        
        settings.organizationUrl = organizationUrlField.text
        settings.defaultProject = defaultProjectField.text
        settings.useAzureAuth = useAzureAuthCheckbox.isSelected
        settings.personalAccessToken = String(patField.password)
        
        settings.aiProvider = aiProviderCombo.selectedItem as String
        
        settings.azureOpenAIEndpoint = endpointField.text
        settings.azureOpenAIDeployment = deploymentField.text
        settings.azureOpenAIApiVersion = apiVersionField.text
        
        settings.anthropicModel = anthropicModelField.text
        
        settings.enableBugsAgent = enableBugsAgentCheckbox.isSelected
        settings.enableSecurityAgent = enableSecurityAgentCheckbox.isSelected
        settings.enableDRYAgent = enableDRYAgentCheckbox.isSelected
        settings.enableTestingAgent = enableTestingAgentCheckbox.isSelected
        settings.autoPostComments = autoPostCommentsCheckbox.isSelected
    }
    
    override fun reset() {
        val settings = MicySettings.getInstance()
        
        organizationUrlField.text = settings.organizationUrl
        defaultProjectField.text = settings.defaultProject
        useAzureAuthCheckbox.isSelected = settings.useAzureAuth
        patField.text = settings.personalAccessToken
        
        aiProviderCombo.selectedItem = settings.aiProvider
        
        endpointField.text = settings.azureOpenAIEndpoint
        deploymentField.text = settings.azureOpenAIDeployment
        apiVersionField.text = settings.azureOpenAIApiVersion
        
        anthropicModelField.text = settings.anthropicModel
        
        enableBugsAgentCheckbox.isSelected = settings.enableBugsAgent
        enableSecurityAgentCheckbox.isSelected = settings.enableSecurityAgent
        enableDRYAgentCheckbox.isSelected = settings.enableDRYAgent
        enableTestingAgentCheckbox.isSelected = settings.enableTestingAgent
        autoPostCommentsCheckbox.isSelected = settings.autoPostComments
    }
}
