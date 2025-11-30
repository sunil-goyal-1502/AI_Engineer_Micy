"""
Code Reviewer Agent - Reviews pull requests from Azure DevOps.
"""

from typing import Dict, Any, List
import sys
import os
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
from agents.base_agent import BaseAgent
from services.ado_client import ADOClient


class CodeReviewerAgent(BaseAgent):
    """
    The Code Reviewer Agent is responsible for:
    - Fetching PR details from Azure DevOps
    - Analyzing code changes
    - Providing experienced engineer feedback
    - Suggesting improvements and catching issues
    """

    def __init__(self, params: Dict[str, Any]):
        super().__init__(params)
        self.action = params.get("action", "")
        self.pr_url = params.get("prUrl", "")
        self.ado_client = ADOClient(
            organization=self.ado_organization,
            project=self.ado_project,
            pat=self.ado_pat
        )

    def run(self) -> Dict[str, Any]:
        """Execute the code reviewer's main task."""
        if self.action == "review_pr":
            return self.review_pr()
        return {"status": "error", "message": f"Unknown action: {self.action}"}

    def review_pr(self) -> Dict[str, Any]:
        """Review a pull request and provide feedback."""
        self.emit_update("👀 **Code Reviewer Agent** starting review...")
        self.emit_update("")

        # Parse PR URL to extract PR ID
        pr_id = self._extract_pr_id(self.pr_url)
        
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
            return self._get_demo_review(pr_id)

        # Fetch PR details from ADO
        self.emit_update(f"📥 Fetching PR #{pr_id} from Azure DevOps...")
        pr_details = self.ado_client.get_pull_request(pr_id)

        if not pr_details:
            return {
                "status": "error",
                "message": f"PR #{pr_id} not found in Azure DevOps"
            }

        self.emit_update("")
        self.emit_update(f"### PR #{pr_id}: {pr_details.get('title', 'Unknown')}")
        self.emit_update("")
        
        # Get PR changes
        changes = self.ado_client.get_pr_changes(pr_id)
        
        # Perform code review
        review_comments = self._analyze_changes(changes)
        
        # Create TODO list for review items
        todo_list = self._create_review_todos(pr_id, review_comments)
        
        # Output review results
        self._output_review_results(review_comments)

        return {
            "status": "success",
            "todoList": todo_list,
            "comments": review_comments,
            "prDetails": pr_details
        }

    def _extract_pr_id(self, pr_url: str) -> str:
        """Extract PR ID from Azure DevOps PR URL."""
        # Handle various ADO URL formats
        # Example: https://dev.azure.com/org/project/_git/repo/pullrequest/123
        if "/pullrequest/" in pr_url:
            parts = pr_url.split("/pullrequest/")
            if len(parts) > 1:
                return parts[1].split("/")[0].split("?")[0]
        
        # If URL is just the PR ID
        return pr_url.strip()

    def _analyze_changes(self, changes: List[Dict[str, Any]]) -> List[Dict[str, Any]]:
        """Analyze code changes and generate review comments."""
        comments = []
        
        for change in changes:
            file_path = change.get("path", "")
            content = change.get("content", "")
            
            # Analyze the file based on type
            file_comments = self._analyze_file(file_path, content)
            comments.extend(file_comments)
        
        return comments

    def _analyze_file(self, file_path: str, content: str) -> List[Dict[str, Any]]:
        """Analyze a single file and return review comments."""
        comments = []
        
        # Check for common issues based on file type
        if file_path.endswith(('.ts', '.tsx', '.js', '.jsx')):
            comments.extend(self._analyze_javascript(file_path, content))
        elif file_path.endswith('.py'):
            comments.extend(self._analyze_python(file_path, content))
        elif file_path.endswith(('.cs', '.java')):
            comments.extend(self._analyze_csharp_java(file_path, content))
        
        return comments

    def _analyze_javascript(self, file_path: str, content: str) -> List[Dict[str, Any]]:
        """Analyze JavaScript/TypeScript file."""
        comments = []
        lines = content.split('\n')
        
        for i, line in enumerate(lines, 1):
            # Check for console.log statements
            if 'console.log' in line and not line.strip().startswith('//'):
                comments.append({
                    "file": file_path,
                    "line": i,
                    "comment": "Consider removing console.log statement before production",
                    "severity": "warning"
                })
            
            # Check for any type
            if ': any' in line or 'as any' in line:
                comments.append({
                    "file": file_path,
                    "line": i,
                    "comment": "Avoid using 'any' type - consider using a more specific type",
                    "severity": "warning"
                })
            
            # Check for TODO comments
            if 'TODO' in line or 'FIXME' in line:
                comments.append({
                    "file": file_path,
                    "line": i,
                    "comment": "TODO/FIXME found - ensure this is tracked and addressed",
                    "severity": "info"
                })
        
        return comments

    def _analyze_python(self, file_path: str, content: str) -> List[Dict[str, Any]]:
        """Analyze Python file."""
        comments = []
        lines = content.split('\n')
        
        for i, line in enumerate(lines, 1):
            # Check for print statements
            if 'print(' in line and not line.strip().startswith('#'):
                comments.append({
                    "file": file_path,
                    "line": i,
                    "comment": "Consider using logging instead of print statements",
                    "severity": "info"
                })
            
            # Check for bare except
            if 'except:' in line and 'except Exception' not in line:
                comments.append({
                    "file": file_path,
                    "line": i,
                    "comment": "Avoid bare except - catch specific exceptions",
                    "severity": "warning"
                })
        
        return comments

    def _analyze_csharp_java(self, file_path: str, content: str) -> List[Dict[str, Any]]:
        """Analyze C#/Java file."""
        comments = []
        lines = content.split('\n')
        
        for i, line in enumerate(lines, 1):
            # Check for System.out.println or Console.WriteLine
            if 'System.out.println' in line or 'Console.WriteLine' in line:
                comments.append({
                    "file": file_path,
                    "line": i,
                    "comment": "Consider using a proper logging framework",
                    "severity": "info"
                })
        
        return comments

    def _create_review_todos(self, pr_id: str, comments: List[Dict[str, Any]]) -> List[Dict[str, Any]]:
        """Create TODO items from review comments."""
        todos = [
            self.create_todo_item(
                id=f"pr-{pr_id}-1",
                title="Review PR changes",
                description=f"Complete review of PR #{pr_id}",
                status="completed",
                agent="CodeReviewer"
            )
        ]
        
        # Group comments by severity
        errors = [c for c in comments if c["severity"] == "error"]
        warnings = [c for c in comments if c["severity"] == "warning"]
        
        if errors:
            todos.append(self.create_todo_item(
                id=f"pr-{pr_id}-errors",
                title=f"Address {len(errors)} error(s)",
                description="Critical issues that must be fixed",
                status="pending",
                agent="CodeReviewer"
            ))
        
        if warnings:
            todos.append(self.create_todo_item(
                id=f"pr-{pr_id}-warnings",
                title=f"Review {len(warnings)} warning(s)",
                description="Potential issues to consider",
                status="pending",
                agent="CodeReviewer"
            ))
        
        return todos

    def _output_review_results(self, comments: List[Dict[str, Any]]) -> None:
        """Output the review results."""
        if not comments:
            self.emit_update("✅ **No issues found!** The code looks good.")
            return
        
        # Group by severity
        errors = [c for c in comments if c["severity"] == "error"]
        warnings = [c for c in comments if c["severity"] == "warning"]
        infos = [c for c in comments if c["severity"] == "info"]
        
        self.emit_update("## Review Summary")
        self.emit_update("")
        self.emit_update(f"- 🔴 **Errors**: {len(errors)}")
        self.emit_update(f"- 🟡 **Warnings**: {len(warnings)}")
        self.emit_update(f"- 🔵 **Info**: {len(infos)}")
        self.emit_update("")
        
        if errors:
            self.emit_update("### 🔴 Errors")
            for c in errors:
                self.emit_update(f"- `{c['file']}:{c['line']}` - {c['comment']}")
            self.emit_update("")
        
        if warnings:
            self.emit_update("### 🟡 Warnings")
            for c in warnings:
                self.emit_update(f"- `{c['file']}:{c['line']}` - {c['comment']}")
            self.emit_update("")
        
        if infos:
            self.emit_update("### 🔵 Suggestions")
            for c in infos:
                self.emit_update(f"- `{c['file']}:{c['line']}` - {c['comment']}")

    def _get_demo_review(self, pr_id: str) -> Dict[str, Any]:
        """Return demo data when ADO is not configured."""
        self.emit_update("📋 **Demo Mode** - Showing sample code review")
        self.emit_update("")
        self.emit_update(f"### PR #{pr_id}: Add user authentication feature")
        self.emit_update("")
        self.emit_update("**Author**: Demo User")
        self.emit_update("**Branch**: feature/auth → main")
        self.emit_update("**Files Changed**: 5")
        self.emit_update("")
        
        comments = [
            {
                "file": "src/auth/login.ts",
                "line": 42,
                "comment": "Consider adding rate limiting to prevent brute force attacks",
                "severity": "warning"
            },
            {
                "file": "src/auth/login.ts",
                "line": 67,
                "comment": "Password should be hashed before comparison",
                "severity": "error"
            },
            {
                "file": "src/utils/helpers.ts",
                "line": 15,
                "comment": "This function could benefit from better error handling",
                "severity": "info"
            },
            {
                "file": "src/auth/token.ts",
                "line": 23,
                "comment": "Consider using environment variables for token expiry time",
                "severity": "info"
            }
        ]
        
        self._output_review_results(comments)
        
        return {
            "status": "success",
            "todoList": self._create_review_todos(pr_id, comments),
            "comments": comments
        }
