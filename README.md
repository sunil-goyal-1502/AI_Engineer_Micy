# AI Engineer Micy - VS Code Extension

An AI-powered full-stack engineering assistant that integrates directly with VS Code chat interface. Micy can fix bugs, review code (both PRs and local changes), build custom review guidelines, and plan complex tasks using Azure DevOps integration and Semantic Kernel multi-agent orchestration.

## Features

### 🐛 Bug Fixing (`/bug`)
- Fetch bug details from Azure DevOps
- Analyze root cause using SK multi-agent system
- Generate fix suggestions with code
- Create pull requests automatically

### 👀 Code Review (`/review`)
- Review PRs from Azure DevOps
- **Custom Guidelines Support**: Use `--guidelines=path/to/file.md` to specify custom review rules
- **SK Multi-Agent Review System:**
  - 🐛 **Bugs & Quality Agent**: Logic errors, code quality, performance issues
  - 🔒 **Security Agent**: Vulnerabilities with Microsoft SFI (Secure Future Initiative) mapping
  - 🔄 **DRY Agent**: Code duplication detection with refactored solutions
  - 🧪 **Testing Agent**: Complete runnable unit test suggestions
- **PR Score Card**: Quality metrics at a glance
- **PR Summary**: AI-generated explanation of what the PR achieves
- **Call Flow Diagrams**: ASCII visualization of code interactions
- **Duplicate Detection**: Avoids posting comments already made by other reviewers
- **Inline Ignore Buttons**: Exclude specific comments from being posted
- Support for multiple languages (TypeScript, Python, C#, Java, Go, Rust, etc.)

### 🔍 Local Code Review (`/review_local`)
- Review local uncommitted changes before raising a PR
- Same powerful SK multi-agent review as PR review
- **Custom Guidelines Support**: Use `--guidelines=path/to/file.md` for custom rules
- **Scope options:**
  - `staged` - Review only staged changes
  - `unstaged` - Review only unstaged changes  
  - `all` - Review all changes (default)
- **Apply Fix Buttons**: Apply suggested fixes directly to your files
- **Bulk Actions**: Apply all fixes at once or review one-by-one

### 📚 Build Code Review Guidelines (`/build_code_review_guidelines`) - NEW!
- Automatically generate review guidelines from your team's PR history
- Analyzes comments from recent PRs to extract patterns
- Creates `.micy/review-guidelines.md` with:
  - **Must-Have Rules**: Critical guidelines that must always be followed (marked with 🚨)
  - **Coding Standards**: Code style, formatting, best practices
  - **Security Guidelines**: Vulnerabilities, auth, data protection
  - **Performance Guidelines**: Optimization patterns
  - **Telemetry & Logging**: Observability practices
  - **Code Modularity**: Reusability and SOLID principles
  - **And more categories...**
- Includes concrete code examples extracted from actual review comments
- Learning loop: Guidelines improve with each review

### 🛠️ Setup Repository (`/setup_repo`) - NEW!
- Setup development environment from any documentation URL
- Supports: GitHub, npm, PyPI, and general web pages
- Automatically extracts and executes setup steps

### 📊 S360 Integration (`/s360`)
- Fetch and analyze S360 action items
- Auto-fix code-related S360 items with `/s360 fix`
- Configure service tree mapping with `/s360 configure`

### 🔬 Repository Analysis (`/analyze`)
- Analyze any Azure DevOps repository in detail
- Understand what the codebase does at a high level
- Identify architecture patterns and key components
- Get integration and onboarding guidance
- Learn about prerequisites and whitelisting requirements

### 📋 Task Planning (`/task`)
- Break down complex tasks into actionable steps
- Create TODO lists with agent assignments
- Orchestrate work across sub-agents
- Track progress visually

### 🔐 Authentication
- **Microsoft SSO (NEW!)**: Sign in with your organizational Microsoft account
- **Personal Access Token (PAT)**: Traditional authentication method
- Run `/setup` to configure authentication

## Architecture

```
┌─────────────────────────────────────────────────────────────────┐
│                      VS Code Extension                           │
│  ┌───────────────────────────────────────────────────────────┐  │
│  │                @micy Chat Participant                      │  │
│  │  /bug  │  /review  │  /review_local  │  /analyze  │ /task │  │
│  └───────────────────────────────────────────────────────────┘  │
│                              │                                   │
│  ┌───────────────────────────────────────────────────────────┐  │
│  │            Semantic Kernel Orchestrator                    │  │
│  │     (Multi-agent coordination, plugin management)          │  │
│  └───────────────────────────────────────────────────────────┘  │
│           │              │              │              │         │
│  ┌────────────┐  ┌────────────┐  ┌────────────┐  ┌──────────┐  │
│  │   Bugs &   │  │  Security  │  │    DRY     │  │  Testing │  │
│  │  Quality   │  │   Agent    │  │   Agent    │  │  Agent   │  │
│  │   Agent    │  │  (SFI)     │  │            │  │          │  │
│  └────────────┘  └────────────┘  └────────────┘  └──────────┘  │
│                              │                                   │
│  ┌───────────────────────────────────────────────────────────┐  │
│  │                 Authentication Layer                       │  │
│  │         Microsoft SSO  │  Personal Access Token           │  │
│  └───────────────────────────────────────────────────────────┘  │
│                              │                                   │
│  ┌───────────────────────────────────────────────────────────┐  │
│  │                Azure DevOps Client                         │  │
│  │        (Bugs, PRs, Work Items, Git, Comments)             │  │
│  └───────────────────────────────────────────────────────────┘  │
└─────────────────────────────────────────────────────────────────┘
```

## Installation

### Prerequisites
- VS Code 1.95.0 or higher
- Node.js 18.x or higher
- Python 3.9 or higher

### Setup

1. **Install Node.js dependencies:**
   ```bash
   npm install
   ```

2. **Install Python dependencies:**
   ```bash
   pip install -r python/requirements.txt
   ```

3. **Configure Azure DevOps:**
   
   Run the setup wizard in VS Code Chat:
   ```
   @micy /setup
   ```
   
   This will:
   - Prompt for your Azure DevOps organization URL
   - Sign you in with Microsoft SSO (no PAT needed!)
   
   Or manually configure in VS Code Settings:
   - `micy.adoOrganization`: Your ADO organization URL (e.g., `https://dev.azure.com/myorg`)
   
   **Note**: Project is automatically inferred from PR/Bug URLs - no need to configure it!

## Usage

### Running the Extension

1. Press `F5` to open a new Extension Development Host window
2. Open the Chat view (`Ctrl+Alt+I` or `Cmd+Alt+I`)
3. Type `@micy` followed by a command

### Commands

#### Setup Authentication
```
@micy /setup
```
This will guide you through:
1. Choose authentication method (Microsoft SSO or PAT)
2. Enter your Azure DevOps organization URL
3. Sign in or enter PAT
4. Test the connection

**Project is automatically inferred** from the URLs you provide in commands!

#### Fix a Bug
```
@micy /bug <ADO-BUG-URL>
```
Example:
```
@micy /bug https://dev.azure.com/myorg/myproject/_workitems/edit/12345
```
This will:
1. Fetch bug details from Azure DevOps
2. Analyze the bug details
3. Create a TODO list for fixing
4. Suggest code changes
5. (Optionally) Create a PR with the fix

#### Review a PR
```
@micy /review https://dev.azure.com/org/project/_git/repo/pullrequest/789
```
or with visualstudio.com format:
```
@micy /review https://org.visualstudio.com/project/_git/repo/pullrequest/789
```
With custom guidelines:
```
@micy /review https://dev.azure.com/org/project/_git/repo/pullrequest/789 --guidelines=docs/review-rules.md
```
**Note**: The project is automatically extracted from the URL - works across any project!

This will:
1. Fetch PR details from Azure DevOps
2. Generate PR Score Card with quality metrics
3. Generate PR Summary explaining what the PR achieves
4. Create call flow diagrams
5. Run SK multi-agent code review:
   - Bugs & Quality analysis
   - Security review with SFI mapping
   - DRY/duplication check
   - Unit test suggestions
6. Detect duplicate comments already on the PR
7. Display review comments with inline ignore buttons
8. Option to post comments to ADO PR

#### Review Local Changes (Pre-PR Review)
```
@micy /review_local
```
or with scope:
```
@micy /review_local staged
@micy /review_local unstaged
@micy /review_local all
```
With custom guidelines:
```
@micy /review_local staged --guidelines=.github/CODE_REVIEW.md
```
This will:
1. Get your local git changes (staged, unstaged, or all)
2. Run the same SK multi-agent review as PR review
3. Display findings with severity levels
4. Provide "Apply Fix" buttons to apply suggestions directly
5. Option to apply all fixes at once

#### Build Code Review Guidelines (NEW!)
```
@micy /build_code_review_guidelines
```
or with options:
```
@micy /build_code_review_guidelines --prs=30
```
This will:
1. Fetch recent completed PRs from your Azure DevOps project
2. Extract review comments from all PRs
3. Use AI to categorize patterns into guidelines
4. Generate `.micy/review-guidelines.md` with:
   - Must-have rules (marked with 🚨)
   - Coding standards, security, performance, etc.
   - Concrete code examples from actual reviews
5. Future `/review` and `/review_local` commands will use these guidelines

#### Setup Repository (NEW!)
```
@micy /setup_repo https://github.com/some-org/some-library
```
or any documentation URL:
```
@micy /setup_repo https://www.npmjs.com/package/some-package
```
This will:
1. Fetch the documentation from the URL
2. Extract setup instructions
3. Create a step-by-step execution plan
4. Optionally execute setup commands

#### S360 Analysis
```
@micy /s360
```
Configure service tree mapping:
```
@micy /s360 configure
```
Auto-fix code-related S360 items:
```
@micy /s360 fix
```

#### Analyze a Repository
```
@micy /analyze https://dev.azure.com/org/project/_git/my-repo
```
or simply:
```
@micy /analyze my-repo
```
This will:
1. Fetch repository structure from Azure DevOps
2. Analyze folder organization and key files
3. Generate an AI-powered analysis including:
   - **Executive Summary**: What the repository does
   - **Architecture Overview**: Technologies, patterns, and components
   - **Key Components**: Main modules and their purposes
   - **Dependencies**: External and internal dependencies
   - **Security Considerations**: Security-sensitive areas identified
   - **Code Quality Indicators**: Tests, CI/CD, documentation
4. Generate an Onboarding Guide:
   - Quick start instructions
   - Prerequisites and setup
   - Configuration requirements
   - Whitelisting and access requirements
   - Integration guide for using the repo as a dependency
   - Common gotchas and tips

#### Plan a Task
```
@micy /task Add user authentication with OAuth2 support
```
This will:
1. Analyze the task requirements
2. Determine the task type (feature, bug fix, refactor, etc.)
3. Create a step-by-step plan
4. Assign steps to appropriate agents
5. Estimate completion time

### Viewing Agent Status

Click on the **AI Engineer Micy** icon in the Activity Bar to see:
- **Agent Status**: Current status of all agents (idle, working, completed)
- **TODO List**: Tasks and their progress

## Configuration

| Setting | Description | Default |
|---------|-------------|---------|
| `micy.adoOrganization` | Azure DevOps organization URL | `""` |
| `micy.adoProject` | Azure DevOps project name (optional - inferred from URLs) | `""` |
| `micy.pythonPath` | Path to Python executable | `"python"` |

**Note:** Authentication is handled automatically via Microsoft SSO. No PAT configuration needed!

## Development

### Project Structure

```
AI_Engineer_Micy/
├── src/                          # TypeScript source (VS Code extension)
│   ├── extension.ts              # Extension entry point
│   ├── chat/
│   │   └── chatParticipant.ts    # Chat participant handler
│   ├── agents/
│   │   └── sk/                   # Semantic Kernel agents
│   │       ├── skOrchestrator.ts # SK multi-agent orchestrator
│   │       ├── skPlugins.ts      # SK plugins for review tasks
│   │       └── skKernel.ts       # SK kernel configuration
│   ├── bridge/
│   │   └── pythonBridge.ts       # Python IPC bridge (legacy)
│   ├── setup/
│   │   └── setupWizard.ts        # ADO setup & authentication
│   └── views/
│       ├── agentPanelProvider.ts # Agent status tree view
│       └── todoTreeProvider.ts   # TODO list tree view
├── python/                       # Python source (legacy backend)
│   ├── main.py                   # Python entry point
│   ├── agents/
│   │   ├── base_agent.py         # Base agent class
│   │   ├── orchestrator.py       # Task orchestration
│   │   ├── bug_fixer.py          # Bug analysis & fixing
│   │   ├── code_reviewer.py      # Code review
│   │   └── task_planner.py       # Task planning
│   ├── services/
│   │   └── ado_client.py         # Azure DevOps API client
│   └── requirements.txt          # Python dependencies
├── resources/
│   └── micy-icon.svg             # Extension icon
├── package.json                  # Extension manifest
└── tsconfig.json                 # TypeScript config
```

### Building

```bash
# Compile TypeScript
npm run compile

# Watch mode
npm run watch
```

### Testing

Press `F5` in VS Code to launch the Extension Development Host.

## Microsoft Secure Future Initiative (SFI) Integration

The Security Agent maps findings to Microsoft SFI pillars and principles:

### SFI Pillars
- **Protect Identities and Secrets**: Credential handling, secret management
- **Protect Tenants and Isolate Production Systems**: Multi-tenancy, isolation
- **Protect Networks**: Network security, data in transit
- **Protect Engineering Systems**: Build pipeline security, supply chain
- **Monitor and Detect Threats**: Logging, monitoring, alerting
- **Accelerate Response and Remediation**: Incident response capabilities

### SFI Principles
- **Secure by Default**: Security enabled out of the box
- **Secure by Design**: Security built into architecture
- **Secure Operations**: Operational security practices

## Contributing

1. Fork the repository
2. Create a feature branch
3. Make your changes
4. Submit a pull request

## License

MIT
