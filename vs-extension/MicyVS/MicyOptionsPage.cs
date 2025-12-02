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
