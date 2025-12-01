# AI Engineer Micy - VS Code Extension

An AI-powered full-stack engineering assistant that integrates directly with VS Code chat interface. Micy can fix bugs, review code, and plan complex tasks using Azure DevOps integration.

## Features

### 🐛 Bug Fixing (`/bug`)
- Fetch bug details from Azure DevOps
- Analyze root cause
- Generate fix suggestions
- Create pull requests automatically

### 👀 Code Review (`/review`)
- Review PRs from Azure DevOps
- Provide experienced engineer feedback
- Identify issues and suggest improvements
- Support for multiple languages (TypeScript, Python, C#, Java)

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

## Architecture

```
┌─────────────────────────────────────────────────────────┐
│                    VS Code Extension                     │
│  ┌─────────────────────────────────────────────────┐   │
│  │              @micy Chat Participant              │   │
│  │   /bug    │    /review    │    /task            │   │
│  └─────────────────────────────────────────────────┘   │
│                          │                              │
│  ┌─────────────────────────────────────────────────┐   │
│  │              Python Bridge (IPC)                 │   │
│  └─────────────────────────────────────────────────┘   │
└─────────────────────────────────────────────────────────┘
                           │
┌─────────────────────────────────────────────────────────┐
│                   Python Backend                         │
│  ┌──────────────────────────────────────────────────┐  │
│  │              Orchestrator Agent                   │  │
│  │     (Plans TODO, delegates, tracks progress)      │  │
│  └──────────────────────────────────────────────────┘  │
│           │              │              │               │
│  ┌────────────┐  ┌────────────┐  ┌────────────┐       │
│  │ Bug Fixer  │  │  Code      │  │   Task     │       │
│  │   Agent    │  │  Reviewer  │  │  Planner   │       │
│  └────────────┘  └────────────┘  └────────────┘       │
│                          │                              │
│  ┌──────────────────────────────────────────────────┐  │
│  │           Azure DevOps Client                     │  │
│  │     (Bugs, PRs, Work Items, Git)                  │  │
│  └──────────────────────────────────────────────────┘  │
└─────────────────────────────────────────────────────────┘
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

3. **Configure Azure DevOps (optional):**
   Open VS Code Settings and configure:
   - `micy.adoOrganization`: Your ADO organization URL (e.g., `https://dev.azure.com/myorg`)
   - `micy.adoProject`: Your project name
   - `micy.adoPat`: Your Personal Access Token

## Usage

### Running the Extension

1. Press `F5` to open a new Extension Development Host window
2. Open the Chat view (`Ctrl+Alt+I` or `Cmd+Alt+I`)
3. Type `@micy` followed by a command

### Commands

#### Fix a Bug
```
@micy /bug 12345
```
This will:
1. Fetch bug #12345 from Azure DevOps
2. Analyze the bug details
3. Create a TODO list for fixing
4. Suggest code changes
5. (Optionally) Create a PR with the fix

#### Review a PR
```
@micy /review https://dev.azure.com/org/project/_git/repo/pullrequest/789
```
or simply:
```
@micy /review 789
```
This will:
1. Fetch PR details from Azure DevOps
2. Analyze code changes
3. Provide detailed review comments
4. Highlight issues by severity (errors, warnings, suggestions)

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
| `micy.adoProject` | Azure DevOps project name | `""` |
| `micy.adoPat` | Personal Access Token for ADO | `""` |
| `micy.pythonPath` | Path to Python executable | `"python"` |

## Development

### Project Structure

```
AI_Engineer_Micy/
├── src/                          # TypeScript source (VS Code extension)
│   ├── extension.ts              # Extension entry point
│   ├── chat/
│   │   └── chatParticipant.ts    # Chat participant handler
│   ├── bridge/
│   │   └── pythonBridge.ts       # Python IPC bridge
│   └── views/
│       ├── agentPanelProvider.ts # Agent status tree view
│       └── todoTreeProvider.ts   # TODO list tree view
├── python/                       # Python source (AI backend)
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

## Contributing

1. Fork the repository
2. Create a feature branch
3. Make your changes
4. Submit a pull request

## License

MIT
