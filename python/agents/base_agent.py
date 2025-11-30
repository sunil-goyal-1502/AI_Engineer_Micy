"""
Base Agent class for all AI Engineer Micy agents.
"""

from abc import ABC, abstractmethod
from typing import Dict, Any, List, Optional
import sys


class BaseAgent(ABC):
    """Base class for all agents in the system."""

    def __init__(self, params: Dict[str, Any]):
        self.params = params
        self.ado_organization = params.get("adoOrganization", "")
        self.ado_project = params.get("adoProject", "")
        self.ado_pat = params.get("adoPat", "")

    def emit_update(self, message: str) -> None:
        """Emit a streaming update to the VS Code extension."""
        print(f"UPDATE:{message}", flush=True)

    @abstractmethod
    def run(self) -> Dict[str, Any]:
        """Execute the agent's main task."""
        pass

    def create_todo_item(
        self,
        id: str,
        title: str,
        description: str,
        status: str = "pending",
        agent: str = ""
    ) -> Dict[str, Any]:
        """Create a standardized TODO item."""
        return {
            "id": id,
            "title": title,
            "description": description,
            "status": status,
            "agent": agent or self.__class__.__name__
        }
