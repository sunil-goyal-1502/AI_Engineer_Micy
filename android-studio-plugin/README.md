# AI Engineer Micy - Android Studio Plugin

🤖 **Multi-Agent AI Code Review Assistant for Android Studio / IntelliJ IDEA**

This plugin brings the same powerful AI-powered code review capabilities from the VS Code extension to Android Studio and other JetBrains IDEs.

## Features

### Multi-Agent Code Review
- **🐛 Bugs & Quality Agent** - Logic errors, null handling, performance issues
- **🔒 Security Agent** - Vulnerability detection with Microsoft SFI mapping
- **🔄 DRY Agent** - Duplicate code detection and refactoring suggestions
- **🧪 Testing Agent** - Unit test recommendations

### Azure DevOps Integration
- Fetch Pull Request details and file contents
- Post review comments directly to PRs
- Fetch bug/work item details for analysis

### Real-time Streaming Output
- Watch AI analysis in real-time with streaming markdown
- Syntax-highlighted code blocks
- Interactive progress indicators

## Installation

### From Plugin Marketplace (Coming Soon)
1. Open Android Studio
2. Go to **Settings > Plugins > Marketplace**
3. Search for "AI Engineer Micy"
4. Click Install

### From Disk
1. Build the plugin: `./gradlew buildPlugin`
2. Go to **Settings > Plugins > ⚙️ > Install Plugin from Disk**
3. Select the `.zip` file from `build/distributions/`

## Configuration

### 1. Azure DevOps Settings
Go to **Settings > Tools > AI Engineer Micy**

- **Organization URL**: `https://dev.azure.com/your-org`
- **Default Project**: Your default project name
- **Authentication**: Azure CLI (recommended) or Personal Access Token

### 2. Azure OpenAI Settings
- **Endpoint**: Your Azure OpenAI endpoint URL
- **Deployment**: Model deployment name (e.g., `gpt-4o`)
- **API Key**: Set via environment variable `MICY_AZURE_OPENAI_KEY`

```bash
# Set environment variable (restart IDE after setting)
# Windows
setx MICY_AZURE_OPENAI_KEY "your-api-key"

# macOS/Linux
export MICY_AZURE_OPENAI_KEY="your-api-key"
```

## Usage

### Review a Pull Request
1. Open the **AI Engineer Micy** tool window (right side panel)
2. Click **📋 Review PR**
3. Enter the Azure DevOps PR URL
4. Watch the streaming AI analysis

### From Menu
- **Tools > AI Micy > 📝 Review Pull Request**
- **Tools > AI Micy > 🐛 Fix Bug from ADO**
- **Tools > AI Micy > 🔍 Review Local Changes**

### Test Connections
- **🔧 Test ADO Connection** - Verify Azure DevOps connectivity
- **🧪 Test AI Connection** - Verify Azure OpenAI connectivity

## Development

### Prerequisites
- JDK 17+
- Gradle 8.5+
- IntelliJ IDEA Community or Ultimate

### Build
```bash
cd android-studio-plugin
./gradlew build
```

### Run in Development
```bash
./gradlew runIde
```

### Package for Distribution
```bash
./gradlew buildPlugin
# Output: build/distributions/AI-Engineer-Micy-*.zip
```

## Project Structure

```
android-studio-plugin/
├── build.gradle.kts          # Gradle build configuration
├── settings.gradle.kts       # Project settings
├── gradle.properties         # Plugin version and metadata
└── src/main/
    ├── kotlin/com/micy/
    │   ├── actions/          # Menu actions
    │   ├── agents/           # Agent prompts (exact copy from VS Code)
    │   ├── models/           # Data models
    │   ├── services/         # ADO and AI services
    │   ├── settings/         # Configuration UI
    │   └── toolwindow/       # Main UI components
    └── resources/
        ├── META-INF/plugin.xml  # Plugin descriptor
        └── icons/               # Plugin icons
```

## Parity with VS Code Extension

This plugin maintains **exact parity** with the VS Code extension:

| Feature | VS Code | Android Studio |
|---------|---------|----------------|
| Multi-agent review | ✅ | ✅ |
| SFI mapping | ✅ | ✅ |
| Streaming output | ✅ | ✅ |
| ADO integration | ✅ | ✅ |
| Same prompts | ✅ | ✅ (verbatim copy) |
| Same output format | ✅ | ✅ |

## Supported IDEs

- Android Studio (2023.3+)
- IntelliJ IDEA Community (2023.3+)
- IntelliJ IDEA Ultimate (2023.3+)

## License

MIT License - See [LICENSE](../LICENSE)

---
*Powered by Azure OpenAI and Microsoft Secure Future Initiative (SFI)*
