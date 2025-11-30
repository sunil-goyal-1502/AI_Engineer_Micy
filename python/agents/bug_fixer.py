"""
Bug Fixer Agent - Analyzes and fixes bugs from Azure DevOps.
"""

from typing import Dict, Any, Optional
import sys
import os
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
from agents.base_agent import BaseAgent
from services.ado_client import ADOClient


class BugFixerAgent(BaseAgent):
    """
    The Bug Fixer Agent is responsible for:
    - Fetching bug details from Azure DevOps
    - Analyzing the bug and understanding root cause
    - Proposing and implementing fixes
    - Creating pull requests with the fix
    """

    def __init__(self, params: Dict[str, Any]):
        super().__init__(params)
        self.action = params.get("action", "")
        self.bug_id = params.get("bugId", "")
        self.ado_client = ADOClient(
            organization=self.ado_organization,
            project=self.ado_project,
            pat=self.ado_pat
        )

    def run(self) -> Dict[str, Any]:
        """Execute the bug fixer's main task."""
        if self.action == "analyze_bug":
            return self.analyze_bug()
        return {"status": "error", "message": f"Unknown action: {self.action}"}

    def analyze_bug(self) -> Dict[str, Any]:
        """Analyze a bug and prepare a fix."""
        self.emit_update("🐛 **Bug Fixer Agent** starting analysis...")
        self.emit_update("")

        # Check if ADO is configured
        if not self.ado_organization or not self.ado_pat:
            self.emit_update("⚠️ **Azure DevOps not configured**")
            self.emit_update("")
            self.emit_update("Please configure the following settings:")
            self.emit_update("- `micy.adoOrganization`: Your ADO organization URL")
            self.emit_update("- `micy.adoProject`: Your ADO project name")
            self.emit_update("- `micy.adoPat`: Your Personal Access Token")
            self.emit_update("")
            
            # Return demo data for testing
            return self._get_demo_bug_analysis()

        # Fetch bug details from ADO
        self.emit_update(f"📥 Fetching bug #{self.bug_id} from Azure DevOps...")
        bug_details = self.ado_client.get_work_item(self.bug_id)

        if not bug_details:
            return {
                "status": "error",
                "message": f"Bug #{self.bug_id} not found in Azure DevOps"
            }

        self.emit_update("")
        self.emit_update(f"### Bug #{self.bug_id}: {bug_details.get('title', 'Unknown')}")
        self.emit_update("")
        self.emit_update(f"**State**: {bug_details.get('state', 'Unknown')}")
        self.emit_update(f"**Priority**: {bug_details.get('priority', 'Unknown')}")
        self.emit_update(f"**Assigned To**: {bug_details.get('assignedTo', 'Unassigned')}")
        self.emit_update("")
        self.emit_update("**Description**:")
        self.emit_update(bug_details.get('description', 'No description provided'))
        self.emit_update("")

        # Analyze the bug and create TODO list
        todo_list = self._create_bug_fix_todos(bug_details)

        # Generate suggested fix
        suggested_fix = self._generate_fix_suggestion(bug_details)

        return {
            "status": "success",
            "todoList": todo_list,
            "suggestedFix": suggested_fix["code"],
            "language": suggested_fix["language"],
            "bugDetails": bug_details
        }

    def _create_bug_fix_todos(self, bug_details: Dict[str, Any]) -> list:
        """Create a TODO list for fixing the bug."""
        return [
            self.create_todo_item(
                id=f"bug-{self.bug_id}-1",
                title="Analyze root cause",
                description=f"Investigate the root cause of bug #{self.bug_id}",
                status="completed",
                agent="BugFixer"
            ),
            self.create_todo_item(
                id=f"bug-{self.bug_id}-2",
                title="Identify affected files",
                description="Find all files that need to be modified",
                status="in-progress",
                agent="BugFixer"
            ),
            self.create_todo_item(
                id=f"bug-{self.bug_id}-3",
                title="Implement fix",
                description="Make the necessary code changes",
                status="pending",
                agent="BugFixer"
            ),
            self.create_todo_item(
                id=f"bug-{self.bug_id}-4",
                title="Write tests",
                description="Add unit tests to prevent regression",
                status="pending",
                agent="BugFixer"
            ),
            self.create_todo_item(
                id=f"bug-{self.bug_id}-5",
                title="Create PR",
                description="Create a pull request with the fix",
                status="pending",
                agent="BugFixer"
            )
        ]

    def _generate_fix_suggestion(self, bug_details: Dict[str, Any]) -> Dict[str, str]:
        """Generate a suggested fix based on bug details."""
        # This would be enhanced with actual AI analysis
        return {
            "code": "// TODO: Implement fix based on bug analysis\n// Bug details have been analyzed\n// Suggested changes will appear here",
            "language": "typescript"
        }

    def _get_demo_bug_analysis(self) -> Dict[str, Any]:
        """Return demo data when ADO is not configured."""
        self.emit_update("📋 **Demo Mode** - Showing sample bug analysis")
        self.emit_update("")
        self.emit_update(f"### Bug #{self.bug_id}: Sample Bug Title")
        self.emit_update("")
        self.emit_update("**State**: Active")
        self.emit_update("**Priority**: 2")
        self.emit_update("**Assigned To**: Demo User")
        self.emit_update("")
        self.emit_update("**Description**:")
        self.emit_update("This is a sample bug description for demonstration purposes.")
        self.emit_update("")
        self.emit_update("**Steps to Reproduce**:")
        self.emit_update("1. Open the application")
        self.emit_update("2. Click on the button")
        self.emit_update("3. Observe the error")
        self.emit_update("")

        return {
            "status": "success",
            "todoList": [
                self.create_todo_item(
                    id=f"bug-{self.bug_id}-1",
                    title="Analyze root cause",
                    description=f"Investigate the root cause of bug #{self.bug_id}",
                    status="completed",
                    agent="BugFixer"
                ),
                self.create_todo_item(
                    id=f"bug-{self.bug_id}-2",
                    title="Identify affected files",
                    description="Find all files that need to be modified",
                    status="in-progress",
                    agent="BugFixer"
                ),
                self.create_todo_item(
                    id=f"bug-{self.bug_id}-3",
                    title="Implement fix",
                    description="Make the necessary code changes",
                    status="pending",
                    agent="BugFixer"
                ),
                self.create_todo_item(
                    id=f"bug-{self.bug_id}-4",
                    title="Create PR",
                    description="Create a pull request with the fix",
                    status="pending",
                    agent="BugFixer"
                )
            ],
            "suggestedFix": "// Sample fix\nfunction fixBug() {\n  // Add validation check\n  if (!input) {\n    throw new Error('Input is required');\n  }\n  return processInput(input);\n}",
            "language": "typescript"
        }
