using System;
using System.ComponentModel;
using System.Runtime.InteropServices;
using Microsoft.VisualStudio.Shell;

namespace MicyVS
{
    /// <summary>
    /// Options page for AI Engineer Micy settings
    /// </summary>
    [ComVisible(true)]
    [Guid("a1b2c3d4-e5f6-7890-abcd-ef1234567800")]
    public class MicyOptionsPage : DialogPage
    {
        private string _adoOrganization = string.Empty;
        private string _adoPat = string.Empty;
        private AuthMethod _authMethod = AuthMethod.MicrosoftSSO;
        private string _azureOpenAIEndpoint = "https://vscode-micy-resource.cognitiveservices.azure.com";
        private string _azureOpenAIKey = string.Empty;
        private string _azureOpenAIDeployment = "gpt-4o";

        // Environment variable name for Azure OpenAI Key
        private const string AZURE_OPENAI_KEY_ENV = "MICY_AZURE_OPENAI_KEY";

        [Category("Azure DevOps")]
        [DisplayName("Organization URL")]
        [Description("Your Azure DevOps organization URL (e.g., https://dev.azure.com/myorg or https://myorg.visualstudio.com)")]
        public string AdoOrganization
        {
            get => _adoOrganization;
            set => _adoOrganization = value;
        }

        // Alias for compatibility
        public string OrganizationUrl => AdoOrganization;

        [Category("Azure DevOps")]
        [DisplayName("Authentication Method")]
        [Description("Choose how to authenticate with Azure DevOps")]
        [DefaultValue(AuthMethod.MicrosoftSSO)]
        public AuthMethod AuthenticationMethod
        {
            get => _authMethod;
            set => _authMethod = value;
        }

        [Category("Azure DevOps")]
        [DisplayName("Personal Access Token")]
        [Description("Your Azure DevOps PAT (only required if using PAT authentication)")]
        [PasswordPropertyText(true)]
        public string AdoPat
        {
            get => _adoPat;
            set => _adoPat = value;
        }

        [Category("Azure OpenAI (Optional)")]
        [DisplayName("Endpoint")]
        [Description("Azure OpenAI endpoint URL (e.g., https://myresource.openai.azure.com). Leave empty to use pattern-based analysis only.")]
        public string AzureOpenAIEndpoint
        {
            get => _azureOpenAIEndpoint;
            set => _azureOpenAIEndpoint = value;
        }

        [Category("Azure OpenAI (Optional)")]
        [DisplayName("API Key")]
        [Description("Azure OpenAI API key. If empty, reads from MICY_AZURE_OPENAI_KEY environment variable.")]
        [PasswordPropertyText(true)]
        public string AzureOpenAIKey
        {
            get => !string.IsNullOrEmpty(_azureOpenAIKey) 
                ? _azureOpenAIKey 
                : Environment.GetEnvironmentVariable(AZURE_OPENAI_KEY_ENV) ?? string.Empty;
            set => _azureOpenAIKey = value;
        }

        [Category("Azure OpenAI (Optional)")]
        [DisplayName("Deployment Name")]
        [Description("Azure OpenAI deployment name (e.g., gpt-4o, gpt-4-turbo)")]
        [DefaultValue("gpt-4o")]
        public string AzureOpenAIDeployment
        {
            get => _azureOpenAIDeployment;
            set => _azureOpenAIDeployment = value;
        }

        /// <summary>
        /// Check if the extension is properly configured
        /// </summary>
        public bool IsConfigured
        {
            get
            {
                if (string.IsNullOrWhiteSpace(AdoOrganization))
                    return false;

                if (AuthenticationMethod == AuthMethod.PAT && string.IsNullOrWhiteSpace(AdoPat))
                    return false;

                return true;
            }
        }

        /// <summary>
        /// Check if Azure OpenAI is configured for AI-powered analysis
        /// </summary>
        public bool IsAIConfigured => 
            !string.IsNullOrWhiteSpace(AzureOpenAIEndpoint) && 
            !string.IsNullOrWhiteSpace(AzureOpenAIKey);

        /// <summary>
        /// Get the current options instance
        /// </summary>
        public static MicyOptionsPage GetOptions()
        {
            var package = MicyPackage.Instance;
            return package?.GetOptions() ?? new MicyOptionsPage();
        }
    }

    /// <summary>
    /// Authentication method options
    /// </summary>
    public enum AuthMethod
    {
        [Description("Microsoft SSO (Recommended)")]
        MicrosoftSSO,

        [Description("Personal Access Token")]
        PAT
    }
}
