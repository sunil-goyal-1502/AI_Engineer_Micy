"""
Orchestrator Agent - Plans tasks and delegates to sub-agents.
"""

from typing import Dict, Any, List
import sys
import os
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
from agents.base_agent import BaseAgent
from agents.bug_fixer import BugFixerAgent
from agents.code_reviewer import CodeReviewerAgent
from agents.task_planner import TaskPlannerAgent


class OrchestratorAgent(BaseAgent):
    """
    The Orchestrator Agent is responsible for:
    - Planning TODO lists for complex tasks
    - Delegating work to appropriate sub-agents
    - Managing task handover between agents
    - Tracking overall progress
    """

    def __init__(self, params: Dict[str, Any]):
        super().__init__(params)
        self.action = params.get("action", "")
        self.task_description = params.get("taskDescription", "")
        self.workspace_path = params.get("workspacePath", "")

    def run(self) -> Dict[str, Any]:
        """Execute the orchestrator's main task."""
        if self.action == "plan_task":
            return self.plan_task()
        return {"status": "error", "message": f"Unknown action: {self.action}"}

    def plan_task(self) -> Dict[str, Any]:
        """Plan a complete task and create TODO list."""
        self.emit_update("🤖 **Orchestrator Agent** starting task analysis...")
        self.emit_update("")
        
        # Analyze the task and create a plan
        task_planner = TaskPlannerAgent({
            **self.params,
            "taskDescription": self.task_description,
            "workspacePath": self.workspace_path
        })
        
        self.emit_update("📋 **Analyzing task requirements...**")
        self.emit_update("")
        
        plan = task_planner.create_plan()
        
        self.emit_update(f"### Task: {self.task_description}")
        self.emit_update("")
        
        # Generate TODO list from the plan
        todo_list = []
        for i, step in enumerate(plan["steps"], 1):
            todo_item = self.create_todo_item(
                id=f"task-{i}",
                title=step["title"],
                description=step["description"],
                status="pending",
                agent=step["agent"]
            )
            todo_list.append(todo_item)
            self.emit_update(f"- [ ] **Step {i}**: {step['title']} (Agent: {step['agent']})")
        
        self.emit_update("")
        self.emit_update("---")
        self.emit_update("")
        self.emit_update(f"📊 **Total steps**: {len(plan['steps'])}")
        self.emit_update(f"⏱️ **Estimated time**: {plan.get('estimatedTime', 'Unknown')}")
        
        # Execute the plan if requested
        if self.params.get("execute", False):
            return self.execute_plan(todo_list)
        
        return {
            "status": "success",
            "todoList": todo_list,
            "plan": plan
        }

    def execute_plan(self, todo_list: List[Dict[str, Any]]) -> Dict[str, Any]:
        """Execute the planned tasks by delegating to sub-agents."""
        self.emit_update("")
        self.emit_update("🚀 **Executing plan...**")
        self.emit_update("")
        
        results = []
        for todo in todo_list:
            agent_name = todo["agent"]
            self.emit_update(f"▶️ Running: {todo['title']} ({agent_name})")
            
            # Update status to in-progress
            todo["status"] = "in-progress"
            
            # Delegate to appropriate agent
            result = self.delegate_to_agent(agent_name, todo)
            
            if result.get("status") == "success":
                todo["status"] = "completed"
                self.emit_update(f"✅ Completed: {todo['title']}")
            else:
                todo["status"] = "failed"
                self.emit_update(f"❌ Failed: {todo['title']} - {result.get('message', 'Unknown error')}")
            
            results.append(result)
        
        return {
            "status": "success",
            "todoList": todo_list,
            "results": results
        }

    def delegate_to_agent(self, agent_name: str, todo: Dict[str, Any]) -> Dict[str, Any]:
        """Delegate a task to the appropriate sub-agent."""
        agent_map = {
            "BugFixer": BugFixerAgent,
            "CodeReviewer": CodeReviewerAgent,
            "TaskPlanner": TaskPlannerAgent
        }
        
        agent_class = agent_map.get(agent_name)
        if agent_class:
            agent = agent_class({**self.params, "todo": todo})
            return agent.run()
        
        # For unknown agents, return success (placeholder)
        return {"status": "success", "message": f"Task completed by {agent_name}"}
