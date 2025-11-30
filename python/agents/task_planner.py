"""
Task Planner Agent - Creates comprehensive action plans.
"""

import os
import sys
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
from typing import Dict, Any, List
from agents.base_agent import BaseAgent


class TaskPlannerAgent(BaseAgent):
    """
    The Task Planner Agent is responsible for:
    - Understanding complex user requests
    - Breaking down tasks into actionable steps
    - Assigning tasks to appropriate agents
    - Estimating effort and dependencies
    """

    def __init__(self, params: Dict[str, Any]):
        super().__init__(params)
        self.action = params.get("action", "")
        self.task_description = params.get("taskDescription", "")
        self.workspace_path = params.get("workspacePath", "")

    def run(self) -> Dict[str, Any]:
        """Execute the task planner's main task."""
        if self.action == "plan_task":
            plan = self.create_plan()
            return {
                "status": "success",
                "plan": plan,
                "todoList": self._plan_to_todos(plan)
            }
        return {"status": "error", "message": f"Unknown action: {self.action}"}

    def create_plan(self) -> Dict[str, Any]:
        """Create a comprehensive plan for the task."""
        # Analyze the task description to understand what's needed
        task_type = self._categorize_task()
        
        # Get workspace context if available
        workspace_context = self._analyze_workspace()
        
        # Generate steps based on task type
        steps = self._generate_steps(task_type, workspace_context)
        
        # Estimate total time
        estimated_time = self._estimate_time(steps)
        
        return {
            "taskType": task_type,
            "steps": steps,
            "estimatedTime": estimated_time,
            "workspaceContext": workspace_context
        }

    def _categorize_task(self) -> str:
        """Categorize the task based on description."""
        description_lower = self.task_description.lower()
        
        if any(word in description_lower for word in ['bug', 'fix', 'error', 'issue', 'crash']):
            return "bug_fix"
        elif any(word in description_lower for word in ['feature', 'add', 'implement', 'create', 'build']):
            return "feature"
        elif any(word in description_lower for word in ['refactor', 'improve', 'optimize', 'clean']):
            return "refactor"
        elif any(word in description_lower for word in ['test', 'testing', 'unit test', 'e2e']):
            return "testing"
        elif any(word in description_lower for word in ['review', 'analyze', 'check']):
            return "review"
        elif any(word in description_lower for word in ['document', 'docs', 'readme']):
            return "documentation"
        else:
            return "general"

    def _analyze_workspace(self) -> Dict[str, Any]:
        """Analyze the workspace to understand the project structure."""
        context = {
            "projectType": "unknown",
            "languages": [],
            "frameworks": [],
            "hasTests": False,
            "hasCI": False
        }
        
        if not self.workspace_path or not os.path.exists(self.workspace_path):
            return context
        
        # Check for common project files
        files_to_check = {
            "package.json": {"projectType": "node", "languages": ["javascript", "typescript"]},
            "requirements.txt": {"projectType": "python", "languages": ["python"]},
            "setup.py": {"projectType": "python", "languages": ["python"]},
            "pom.xml": {"projectType": "java", "languages": ["java"]},
            "build.gradle": {"projectType": "java", "languages": ["java"]},
            "*.csproj": {"projectType": "dotnet", "languages": ["csharp"]},
            "Cargo.toml": {"projectType": "rust", "languages": ["rust"]},
            "go.mod": {"projectType": "go", "languages": ["go"]}
        }
        
        try:
            workspace_files = os.listdir(self.workspace_path)
            
            for file_pattern, config in files_to_check.items():
                if file_pattern.startswith("*"):
                    ext = file_pattern[1:]
                    if any(f.endswith(ext) for f in workspace_files):
                        context.update(config)
                elif file_pattern in workspace_files:
                    context.update(config)
            
            # Check for test directories
            if any(d in workspace_files for d in ['test', 'tests', '__tests__', 'spec']):
                context["hasTests"] = True
            
            # Check for CI configuration
            if '.github' in workspace_files or '.gitlab-ci.yml' in workspace_files:
                context["hasCI"] = True
                
        except Exception:
            pass
        
        return context

    def _generate_steps(self, task_type: str, context: Dict[str, Any]) -> List[Dict[str, Any]]:
        """Generate steps based on task type."""
        steps = []
        
        if task_type == "bug_fix":
            steps = [
                {"title": "Analyze bug report", "description": "Understand the issue from bug details", "agent": "BugFixer"},
                {"title": "Reproduce the issue", "description": "Verify the bug can be reproduced", "agent": "BugFixer"},
                {"title": "Identify root cause", "description": "Debug and find the source of the problem", "agent": "BugFixer"},
                {"title": "Implement fix", "description": "Make the necessary code changes", "agent": "BugFixer"},
                {"title": "Add tests", "description": "Write tests to prevent regression", "agent": "BugFixer"},
                {"title": "Create PR", "description": "Submit changes for review", "agent": "BugFixer"}
            ]
        
        elif task_type == "feature":
            steps = [
                {"title": "Analyze requirements", "description": "Understand what needs to be built", "agent": "TaskPlanner"},
                {"title": "Design solution", "description": "Plan the implementation approach", "agent": "TaskPlanner"},
                {"title": "Identify affected files", "description": "Find files that need modification", "agent": "TaskPlanner"},
                {"title": "Implement feature", "description": "Write the new functionality", "agent": "TaskPlanner"},
                {"title": "Write unit tests", "description": "Add tests for new code", "agent": "TaskPlanner"},
                {"title": "Update documentation", "description": "Document the new feature", "agent": "TaskPlanner"},
                {"title": "Code review", "description": "Get feedback on changes", "agent": "CodeReviewer"},
                {"title": "Create PR", "description": "Submit changes for merge", "agent": "TaskPlanner"}
            ]
        
        elif task_type == "refactor":
            steps = [
                {"title": "Identify refactor scope", "description": "Determine what needs refactoring", "agent": "TaskPlanner"},
                {"title": "Analyze dependencies", "description": "Find all affected code", "agent": "TaskPlanner"},
                {"title": "Plan refactoring", "description": "Design the improved structure", "agent": "TaskPlanner"},
                {"title": "Implement changes", "description": "Refactor the code", "agent": "TaskPlanner"},
                {"title": "Update tests", "description": "Ensure tests still pass", "agent": "TaskPlanner"},
                {"title": "Review changes", "description": "Verify improvements", "agent": "CodeReviewer"}
            ]
        
        elif task_type == "testing":
            steps = [
                {"title": "Analyze test coverage", "description": "Identify areas needing tests", "agent": "TaskPlanner"},
                {"title": "Plan test cases", "description": "Design test scenarios", "agent": "TaskPlanner"},
                {"title": "Write unit tests", "description": "Implement unit tests", "agent": "TaskPlanner"},
                {"title": "Write integration tests", "description": "Add integration tests", "agent": "TaskPlanner"},
                {"title": "Run test suite", "description": "Execute all tests", "agent": "TaskPlanner"},
                {"title": "Review coverage", "description": "Verify coverage improvement", "agent": "CodeReviewer"}
            ]
        
        elif task_type == "review":
            steps = [
                {"title": "Fetch code changes", "description": "Get the code to review", "agent": "CodeReviewer"},
                {"title": "Analyze architecture", "description": "Review overall design", "agent": "CodeReviewer"},
                {"title": "Check code quality", "description": "Look for issues and improvements", "agent": "CodeReviewer"},
                {"title": "Verify tests", "description": "Ensure adequate test coverage", "agent": "CodeReviewer"},
                {"title": "Provide feedback", "description": "Document review comments", "agent": "CodeReviewer"}
            ]
        
        elif task_type == "documentation":
            steps = [
                {"title": "Analyze codebase", "description": "Understand what needs documenting", "agent": "TaskPlanner"},
                {"title": "Write API docs", "description": "Document public interfaces", "agent": "TaskPlanner"},
                {"title": "Update README", "description": "Improve project documentation", "agent": "TaskPlanner"},
                {"title": "Add code comments", "description": "Improve inline documentation", "agent": "TaskPlanner"},
                {"title": "Review docs", "description": "Verify documentation quality", "agent": "CodeReviewer"}
            ]
        
        else:  # general
            steps = [
                {"title": "Understand requirements", "description": f"Analyze: {self.task_description}", "agent": "TaskPlanner"},
                {"title": "Plan implementation", "description": "Design the approach", "agent": "TaskPlanner"},
                {"title": "Execute task", "description": "Perform the required work", "agent": "TaskPlanner"},
                {"title": "Verify completion", "description": "Ensure task is done correctly", "agent": "TaskPlanner"},
                {"title": "Review work", "description": "Quality check the output", "agent": "CodeReviewer"}
            ]
        
        return steps

    def _estimate_time(self, steps: List[Dict[str, Any]]) -> str:
        """Estimate total time based on number of steps."""
        num_steps = len(steps)
        
        if num_steps <= 3:
            return "15-30 minutes"
        elif num_steps <= 5:
            return "30 minutes - 1 hour"
        elif num_steps <= 8:
            return "1-2 hours"
        else:
            return "2+ hours"

    def _plan_to_todos(self, plan: Dict[str, Any]) -> List[Dict[str, Any]]:
        """Convert a plan to TODO items."""
        todos = []
        for i, step in enumerate(plan["steps"], 1):
            todos.append(self.create_todo_item(
                id=f"task-{i}",
                title=step["title"],
                description=step["description"],
                status="pending",
                agent=step["agent"]
            ))
        return todos
