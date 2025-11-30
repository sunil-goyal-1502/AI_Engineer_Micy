# AI Engineer Micy - VS Code Extension

## Project Overview
This is a VS Code extension that provides an AI-powered engineering assistant called "Micy". It integrates with VS Code's chat interface and provides intelligent code analysis, bug fixing, and task planning capabilities.

## Features
- **@micy** chat participant for VS Code Chat
- **/bug** command - Takes ADO bug ID, fetches details, prepares fix, and raises PR
- **/review** command - Takes ADO PR link, reviews code, provides experienced engineer feedback
- **/task** command - Takes user query, creates action plan, orchestrates sub-agents

## Architecture
- **Orchestrator Agent** - Plans TODO lists and delegates tasks to sub-agents
- **Bug Fixer Agent** - Handles bug analysis and fix implementation
- **Code Reviewer Agent** - Performs thorough code reviews
- **Task Planner Agent** - Creates comprehensive action plans

## Development Guidelines
- Use TypeScript for all source code
- Follow VS Code extension best practices
- Use proper error handling for ADO API calls
- Maintain clean separation between agents

## Running the Extension
1. Press F5 to open a new Extension Development Host window
2. Open the Chat view (Ctrl+Alt+I)
3. Type @micy followed by a command

## Commands
- `@micy /bug <ADO-BUG-ID>` - Fix a bug from Azure DevOps
- `@micy /review <ADO-PR-URL>` - Review a pull request
- `@micy /task <description>` - Plan and execute a task
