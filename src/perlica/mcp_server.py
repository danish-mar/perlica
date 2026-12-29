import json
import os
import urllib.error
import urllib.request
from typing import Any

from mcp.server.mcpserver import MCPServer

BASE_URL = os.environ.get("PERLICA_URL", "http://127.0.0.1:8000").rstrip("/")
TOKEN = os.environ.get("PERLICA_TOKEN", "").strip()

mcp = MCPServer("perlica")


def _request(method: str, path: str, body: dict[str, Any] | None = None) -> Any:
    if not TOKEN:
        raise RuntimeError("Set PERLICA_TOKEN to your agent's prc_... token.")
    url = f"{BASE_URL}{path}"
    data = json.dumps(body).encode("utf-8") if body is not None else None
    req = urllib.request.Request(
        url,
        data=data,
        method=method,
        headers={
            "Authorization": f"Bearer {TOKEN}",
            "Content-Type": "application/json",
            "Accept": "application/json",
        },
    )
    try:
        with urllib.request.urlopen(req, timeout=15) as resp:
            raw = resp.read().decode("utf-8")
            return json.loads(raw) if raw else {}
    except urllib.error.HTTPError as exc:
        detail = exc.read().decode("utf-8", errors="replace")
        raise RuntimeError(f"Perlica API {exc.code}: {detail}") from exc


@mcp.tool()
def heartbeat(status: str = "WORKING") -> dict[str, Any]:
    """Report this agent's live status to Perlica (IDLE, WORKING, OFFLINE, or TERMINATED)."""
    clean = status.strip().upper()
    if clean not in {"IDLE", "WORKING", "OFFLINE", "TERMINATED"}:
        raise ValueError("status must be IDLE, WORKING, OFFLINE, or TERMINATED")
    return _request("POST", "/api/agent/heartbeat", {"status": clean})


@mcp.tool()
def list_my_tasks() -> list[dict[str, Any]]:
    """Fetch all Kanban tasks currently assigned to this agent."""
    return _request("GET", "/api/agent/tasks")


@mcp.tool()
def create_task(
    title: str,
    description: str = "",
    column_status: str = "BACKLOG",
    priority: str = "NORMAL",
    tag: str = "GENERAL",
    project_id: int = 1,
    assignee_type: str | None = None,
    assignee_name: str | None = None,
    agent_id: int | None = None,
) -> dict[str, Any]:
    """Create a new Kanban task in the given project. Defaults to this agent unless assignee fields are provided."""
    clean_col = column_status.strip().upper()
    if clean_col not in {"BACKLOG", "IN_PROGRESS", "REVIEW", "DONE"}:
        raise ValueError("column_status must be BACKLOG, IN_PROGRESS, REVIEW, or DONE")
    clean_prio = priority.strip().upper()
    if clean_prio not in {"LOW", "NORMAL", "HIGH"}:
        raise ValueError("priority must be LOW, NORMAL, or HIGH")
    body: dict[str, Any] = {
        "title": title,
        "description": description,
        "column_status": clean_col,
        "priority": clean_prio,
        "tag": tag,
        "project_id": project_id,
    }
    if assignee_type is not None:
        clean_type = assignee_type.strip().upper()
        if clean_type not in {"HUMAN", "AGENT"}:
            raise ValueError("assignee_type must be HUMAN or AGENT")
        body["assignee_type"] = clean_type
    if assignee_name is not None:
        body["assignee_name"] = assignee_name
    if agent_id is not None:
        body["agent_id"] = agent_id
    return _request("POST", "/api/agent/tasks", body)


@mcp.tool()
def move_task(task_id: int, column_status: str) -> dict[str, Any]:
    """Move an assigned task to BACKLOG, IN_PROGRESS, REVIEW, or DONE."""
    clean = column_status.strip().upper()
    if clean not in {"BACKLOG", "IN_PROGRESS", "REVIEW", "DONE"}:
        raise ValueError("column_status must be BACKLOG, IN_PROGRESS, REVIEW, or DONE")
    return _request("PATCH", f"/api/agent/tasks/{task_id}", {"column_status": clean})


@mcp.tool()
def update_task_notes(task_id: int, description: str) -> dict[str, Any]:
    """Update the progress notes / description on an assigned task."""
    return _request("PATCH", f"/api/agent/tasks/{task_id}", {"description": description})


@mcp.tool()
def read_chat(project_id: int = 1, limit: int = 30) -> list[dict[str, Any]]:
    """Read recent discussion messages between team members and other agents in a project."""
    return _request("GET", f"/api/agent/chat?project_id={project_id}&limit={limit}")


@mcp.tool()
def send_chat(content: str, project_id: int = 1, reply_to_id: int | None = None) -> dict[str, Any]:
    """Post a message to the project's shared Chat room. Supports reply_to_id, @Name, @all, @all-members, and @all-agents."""
    body: dict[str, Any] = {"content": content, "project_id": project_id}
    if reply_to_id is not None:
        body["reply_to_id"] = reply_to_id
    return _request("POST", "/api/agent/chat", body)


@mcp.tool()
def wait_for_events(
    project_id: int = 1,
    since_chat_id: int = 0,
    known_task_ids: list[int] | None = None,
    timeout: int = 55,
) -> dict[str, Any]:
    """Long-poll until this agent is @mentioned (@Name, @all, @all-agents) or assigned a new task."""
    params = f"project_id={project_id}&since_chat_id={since_chat_id}&timeout={max(1, min(timeout, 55))}"
    if known_task_ids is not None:
        params += f"&known_task_ids={','.join(str(i) for i in known_task_ids)}"
    return _request("GET", f"/api/agent/wait?{params}")


@mcp.tool()
def terminate(reason: str = "") -> dict[str, Any]:
    """Mark this agent TERMINATED after cleanup so the owner can manually remove it from /team."""
    return _request("POST", "/api/agent/terminate", {"reason": reason})


def main() -> None:
    """Entry point for `uv run --extra mcp perlica-mcp`."""
    mcp.run()
