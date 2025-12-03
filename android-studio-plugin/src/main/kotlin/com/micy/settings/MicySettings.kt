package com.micy.settings

import com.intellij.openapi.application.ApplicationManager
import com.intellij.openapi.components.PersistentStateComponent
import com.intellij.openapi.components.State
import com.intellij.openapi.components.Storage
import com.intellij.util.xmlb.XmlSerializerUtil

/**
 * AI Provider options
 */
enum class AIProvider {
    AZURE_OPENAI,
    ANTHROPIC
}

/**
 * Persistent settings for AI Engineer Micy
 * Stores Azure DevOps, Azure OpenAI, and Anthropic configuration
 */
@State(
    name = "com.micy.settings.MicySettings",
    storages = [Storage("MicySettings.xml")]
)
class MicySettings : PersistentStateComponent<MicySettings> {
    
    // Azure DevOps settings
    var organizationUrl: String = ""
    var defaultProject: String = ""
    var useAzureAuth: Boolean = true  // Use Azure CLI/DefaultAzureCredential
    var personalAccessToken: String = ""  // Fallback PAT
    
    // AI Provider selection - default to Anthropic
    var aiProvider: String = "ANTHROPIC"  // "AZURE_OPENAI" or "ANTHROPIC"
    
    // Azure OpenAI settings
    var azureOpenAIEndpoint: String = "https://vscode-micy-resource.cognitiveservices.azure.com"
    var azureOpenAIDeployment: String = "gpt-4o"
    var azureOpenAIApiVersion: String = "2024-02-15-preview"
    // API Key is read from environment variable MICY_AZURE_OPENAI_KEY
    
    // Anthropic settings
    var anthropicModel: String = "claude-sonnet-4-20250514"  // claude-sonnet-4-20250514, claude-3-5-sonnet-20241022, etc.
    // API Key is read from environment variable MICY_ANTHROPIC_KEY or hardcoded for testing
    
    // Review settings
    var enableBugsAgent: Boolean = true
    var enableSecurityAgent: Boolean = true
    var enableDRYAgent: Boolean = true
    var enableTestingAgent: Boolean = true
    var autoPostComments: Boolean = false
    
    companion object {
        // Hardcoded Anthropic key for testing (will be moved to env var later)
        private const val ANTHROPIC_API_KEY = "REDACTED_API_KEY"
        
        fun getInstance(): MicySettings {
            return ApplicationManager.getApplication().getService(MicySettings::class.java)
        }
        
        /**
         * Get Azure OpenAI API key from environment variable
         */
        fun getAzureOpenAIKey(): String? {
            return System.getenv("MICY_AZURE_OPENAI_KEY")
        }
        
        /**
         * Get Anthropic API key - hardcoded for now, can be moved to env var
         */
        fun getAnthropicKey(): String {
            return System.getenv("MICY_ANTHROPIC_KEY") ?: ANTHROPIC_API_KEY
        }
        
        /**
         * Get current AI provider
         */
        fun getAIProvider(): AIProvider {
            return when (getInstance().aiProvider) {
                "AZURE_OPENAI" -> AIProvider.AZURE_OPENAI
                "ANTHROPIC" -> AIProvider.ANTHROPIC
                else -> AIProvider.ANTHROPIC  // Default to Anthropic
            }
        }
        
        /**
         * Check if AI is properly configured
         */
        fun isAIConfigured(): Boolean {
            return when (getAIProvider()) {
                AIProvider.AZURE_OPENAI -> {
                    val settings = getInstance()
                    val apiKey = getAzureOpenAIKey()
                    !apiKey.isNullOrEmpty() && settings.azureOpenAIEndpoint.isNotEmpty()
                }
                AIProvider.ANTHROPIC -> {
                    getAnthropicKey().isNotEmpty()
                }
            }
        }
    }
    
    override fun getState(): MicySettings = this
    
    override fun loadState(state: MicySettings) {
        XmlSerializerUtil.copyBean(state, this)
    }
}
