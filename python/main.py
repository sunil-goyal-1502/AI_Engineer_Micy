#!/usr/bin/env python3
"""
Main entry point for AI Engineer Micy Python backend.
Handles agent orchestration and Azure DevOps integration.
"""

import argparse
import json
import sys
import os
from typing import Dict, Any

# Add the python directory to path for imports
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

from agents.orchestrator import OrchestratorAgent
from agents.bug_fixer import BugFixerAgent
from agents.code_reviewer import CodeReviewerAgent
from agents.task_planner import TaskPlannerAgent


def get_agent_status() -> Dict[str, Any]:
    """Return the current status of all agents."""
    return {
        "agents": [
            {"name": "Orchestrator", "status": "idle"},
            {"name": "Bug Fixer", "status": "idle"},
            {"name": "Code Reviewer", "status": "idle"},
            {"name": "Task Planner", "status": "idle"}
        ]
    }


def run_agent(agent_name: str, params: Dict[str, Any]) -> Dict[str, Any]:
    """Run the specified agent with the given parameters."""
    agents = {
        "orchestrator": OrchestratorAgent,
        "bug_fixer": BugFixerAgent,
        "code_reviewer": CodeReviewerAgent,
        "task_planner": TaskPlannerAgent
    }

    agent_class = agents.get(agent_name)
    if not agent_class:
        return {"status": "error", "message": f"Unknown agent: {agent_name}"}

    agent = agent_class(params)
    return agent.run()


def main():
    parser = argparse.ArgumentParser(description="AI Engineer Micy Python Backend")
    parser.add_argument("--agent", type=str, help="Agent to run")
    parser.add_argument("--action", type=str, help="Action to perform")
    parser.add_argument("--params", type=str, default="{}", help="JSON parameters")

    args = parser.parse_args()
    params = json.loads(args.params)

    if args.action == "get_agent_status":
        result = get_agent_status()
        print(json.dumps(result))
    elif args.agent:
        result = run_agent(args.agent, params)
        print(f"RESULT:{json.dumps(result)}")
    else:
        print(json.dumps({"status": "error", "message": "No agent or action specified"}))


if __name__ == "__main__":
    main()
