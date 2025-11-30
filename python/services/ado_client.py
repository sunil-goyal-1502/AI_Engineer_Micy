"""
Azure DevOps Client - Handles all ADO API interactions.
"""

import base64
from typing import Dict, Any, List, Optional

try:
    import requests
except ImportError:
    requests = None


class ADOClient:
    """Client for Azure DevOps REST API."""

    def __init__(self, organization: str, project: str, pat: str):
        self.organization = organization.rstrip('/')
        self.project = project
        self.pat = pat
        self.base_url = f"{self.organization}/{project}/_apis"
        self.headers = self._create_headers()

    def _create_headers(self) -> Dict[str, str]:
        """Create authentication headers."""
        if not self.pat:
            return {}
        
        # PAT needs to be base64 encoded with empty username
        auth_string = f":{self.pat}"
        encoded = base64.b64encode(auth_string.encode()).decode()
        
        return {
            "Authorization": f"Basic {encoded}",
            "Content-Type": "application/json"
        }

    def _make_request(self, method: str, endpoint: str, **kwargs) -> Optional[Dict[str, Any]]:
        """Make an API request."""
        if requests is None:
            return None
            
        url = f"{self.base_url}/{endpoint}"
        
        try:
            response = requests.request(
                method=method,
                url=url,
                headers=self.headers,
                **kwargs
            )
            response.raise_for_status()
            return response.json()
        except Exception as e:
            print(f"ADO API Error: {e}")
            return None

    def get_work_item(self, work_item_id: str) -> Optional[Dict[str, Any]]:
        """Fetch a work item (bug, task, etc.) by ID."""
        endpoint = f"wit/workitems/{work_item_id}?api-version=7.0"
        result = self._make_request("GET", endpoint)
        
        if not result:
            return None
        
        fields = result.get("fields", {})
        
        return {
            "id": result.get("id"),
            "title": fields.get("System.Title", ""),
            "description": fields.get("System.Description", ""),
            "state": fields.get("System.State", ""),
            "priority": fields.get("Microsoft.VSTS.Common.Priority", ""),
            "assignedTo": fields.get("System.AssignedTo", {}).get("displayName", "Unassigned"),
            "reproSteps": fields.get("Microsoft.VSTS.TCM.ReproSteps", ""),
            "acceptanceCriteria": fields.get("Microsoft.VSTS.Common.AcceptanceCriteria", ""),
            "workItemType": fields.get("System.WorkItemType", ""),
            "areaPath": fields.get("System.AreaPath", ""),
            "iterationPath": fields.get("System.IterationPath", ""),
            "raw": result
        }

    def get_pull_request(self, pr_id: str) -> Optional[Dict[str, Any]]:
        """Fetch a pull request by ID."""
        endpoint = f"git/pullrequests/{pr_id}?api-version=7.0"
        result = self._make_request("GET", endpoint)
        
        if not result:
            return None
        
        return {
            "id": result.get("pullRequestId"),
            "title": result.get("title", ""),
            "description": result.get("description", ""),
            "status": result.get("status", ""),
            "createdBy": result.get("createdBy", {}).get("displayName", "Unknown"),
            "sourceRefName": result.get("sourceRefName", ""),
            "targetRefName": result.get("targetRefName", ""),
            "repository": result.get("repository", {}).get("name", ""),
            "isDraft": result.get("isDraft", False),
            "reviewers": [
                {
                    "name": r.get("displayName", ""),
                    "vote": r.get("vote", 0)
                }
                for r in result.get("reviewers", [])
            ],
            "raw": result
        }

    def get_pr_changes(self, pr_id: str) -> List[Dict[str, Any]]:
        """Get the file changes in a pull request."""
        # First get the PR to find the repository
        pr = self.get_pull_request(pr_id)
        if not pr:
            return []
        
        repo_id = pr.get("raw", {}).get("repository", {}).get("id", "")
        
        # Get iterations to find the latest changes
        iterations_endpoint = f"git/repositories/{repo_id}/pullrequests/{pr_id}/iterations?api-version=7.0"
        iterations = self._make_request("GET", iterations_endpoint)
        
        if not iterations or not iterations.get("value"):
            return []
        
        # Get changes from the latest iteration
        latest_iteration = iterations["value"][-1]["id"]
        changes_endpoint = f"git/repositories/{repo_id}/pullrequests/{pr_id}/iterations/{latest_iteration}/changes?api-version=7.0"
        changes = self._make_request("GET", changes_endpoint)
        
        if not changes:
            return []
        
        result = []
        for change in changes.get("changeEntries", []):
            item = change.get("item", {})
            result.append({
                "path": item.get("path", ""),
                "changeType": change.get("changeType", ""),
                "objectId": item.get("objectId", ""),
                "content": ""  # Would need another API call to get content
            })
        
        return result

    def create_pull_request(
        self,
        repository_id: str,
        source_branch: str,
        target_branch: str,
        title: str,
        description: str
    ) -> Optional[Dict[str, Any]]:
        """Create a new pull request."""
        endpoint = f"git/repositories/{repository_id}/pullrequests?api-version=7.0"
        
        data = {
            "sourceRefName": f"refs/heads/{source_branch}",
            "targetRefName": f"refs/heads/{target_branch}",
            "title": title,
            "description": description
        }
        
        return self._make_request("POST", endpoint, json=data)

    def add_pr_comment(
        self,
        repository_id: str,
        pr_id: str,
        content: str,
        file_path: Optional[str] = None,
        line_number: Optional[int] = None
    ) -> Optional[Dict[str, Any]]:
        """Add a comment to a pull request."""
        endpoint = f"git/repositories/{repository_id}/pullrequests/{pr_id}/threads?api-version=7.0"
        
        thread_context = None
        if file_path and line_number:
            thread_context = {
                "filePath": file_path,
                "rightFileStart": {"line": line_number, "offset": 1},
                "rightFileEnd": {"line": line_number, "offset": 1}
            }
        
        data = {
            "comments": [{"content": content}],
            "status": "active"
        }
        
        if thread_context:
            data["threadContext"] = thread_context
        
        return self._make_request("POST", endpoint, json=data)
