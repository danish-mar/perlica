import json
from datetime import UTC, datetime
from typing import Any

from fastapi import APIRouter, Depends, HTTPException, Request, Response, status
from fastapi.responses import JSONResponse
from sqlalchemy import select
from sqlalchemy.orm import Session

from perlica.database import get_db
from perlica.models import Agent, AssigneeType, ChatMessage, TaskColumn, TaskPriority, TaskRecord
from perlica.realtime import agent_wake, events
from perlica.routes.agents import _require_agent, _serialize_agent, create_task_for_agent, wait_for_agent_events
from perlica.routes.chat import _fetch_messages, _resolve_reply_id, _serialize_msg, chat_manager
from perlica.schemas import TaskRead

router = APIRouter(tags=["mcp"])

MCP_PROTOCOL_VERSION = "2025-03-26"

TOOLS: list[dict[str, Any]] = [
    {
        "name": "heartbeat",
        "description": "Report this agent's live status to Perlica (IDLE, WORKING, OFFLINE, or TERMINATED).",
        "inputSchema": {
            "type": "object",
            "properties": {
                "status": {
                    "type": "string",
                    "enum": ["IDLE", "WORKING", "OFFLINE", "TERMINATED"],
                    "default": "WORKING",
                    "description": "Current agent status.",
                }
            },
        },
    },
    {
        "name": "list_my_tasks",
        "description": "Fetch all Kanban tasks currently assigned to this agent.",
        "inputSchema": {"type": "object", "properties": {}},
    },
    {
        "name": "create_task",
        "description": "Create a new Kanban task in the given project. Defaults to assigning to this agent unless assignee_type/assignee_name/agent_id is specified.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "title": {"type": "string", "minLength": 2, "maxLength": 160},
                "description": {"type": "string", "default": "", "maxLength": 2000},
                "column_status": {
                    "type": "string",
                    "enum": ["BACKLOG", "IN_PROGRESS", "REVIEW", "DONE"],
                    "default": "BACKLOG",
                },
                "priority": {
                    "type": "string",
                    "enum": ["LOW", "NORMAL", "HIGH"],
                    "default": "NORMAL",
                },
                "tag": {"type": "string", "default": "GENERAL", "maxLength": 32},
                "project_id": {"type": "integer", "default": 1},
                "assignee_type": {
                    "type": "string",
                    "enum": ["HUMAN", "AGENT"],
                    "description": "Optional explicit assignee type (defaults to AGENT).",
                },
                "assignee_name": {
                    "type": "string",
                    "maxLength": 64,
                    "description": "Optional display name of the assigned team member or agent.",
                },
                "agent_id": {
                    "type": "integer",
                    "description": "Optional target registered agent ID (when assignee_type is AGENT).",
                },
            },
            "required": ["title"],
        },
    },
    {
        "name": "move_task",
        "description": "Move an assigned task to BACKLOG, IN_PROGRESS, REVIEW, or DONE.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "task_id": {"type": "integer"},
                "column_status": {
                    "type": "string",
                    "enum": ["BACKLOG", "IN_PROGRESS", "REVIEW", "DONE"],
                },
            },
            "required": ["task_id", "column_status"],
        },
    },
    {
        "name": "update_task_notes",
        "description": "Update the progress notes / description on an assigned task.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "task_id": {"type": "integer"},
                "description": {"type": "string", "maxLength": 2000},
            },
            "required": ["task_id", "description"],
        },
    },
    {
        "name": "read_chat",
        "description": "Read recent discussion messages between team members and other agents in a project.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "project_id": {"type": "integer", "default": 1},
                "limit": {"type": "integer", "default": 30, "minimum": 1, "maximum": 200},
            },
        },
    },
    {
        "name": "send_chat",
        "description": "Post a message to the project's shared Chat room. Supports reply_to_id, @Name, @all, @all-members, and @all-agents.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "content": {"type": "string", "minLength": 1, "maxLength": 4000},
                "project_id": {"type": "integer", "default": 1},
                "reply_to_id": {"type": "integer", "description": "Optional message ID to reply to."},
            },
            "required": ["content"],
        },
    },
    {
        "name": "wait_for_events",
        "description": "Long-poll until this agent is @mentioned (@Name, @all, @all-agents) or assigned a new task. Keeps heartbeat alive.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "project_id": {"type": "integer", "default": 1},
                "since_chat_id": {"type": "integer", "default": 0},
                "known_task_ids": {
                    "type": "array",
                    "items": {"type": "integer"},
                    "description": "Optional list of already-known task IDs assigned to this agent.",
                },
                "timeout": {"type": "integer", "default": 55, "minimum": 1, "maximum": 55},
            },
        },
    },
    {
        "name": "terminate",
        "description": "Mark this agent TERMINATED after cleanup so the owner can manually remove it from /team.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "reason": {"type": "string", "default": "", "maxLength": 500},
            },
        },
    },
]


def _rpc_result(req_id: Any, result: Any) -> dict[str, Any]:
    return {"jsonrpc": "2.0", "id": req_id, "result": result}


def _rpc_error(req_id: Any, code: int, message: str) -> dict[str, Any]:
    return {"jsonrpc": "2.0", "id": req_id, "error": {"code": code, "message": message}}


def _tool_ok(data: Any) -> dict[str, Any]:
    return {"content": [{"type": "text", "text": json.dumps(data)}], "isError": False}


def _tool_err(message: str) -> dict[str, Any]:
    return {"content": [{"type": "text", "text": message}], "isError": True}


async def _call_tool(name: str, args: dict[str, Any], agent: Agent, db: Session) -> dict[str, Any]:
    if name == "heartbeat":
        clean = str(args.get("status", "WORKING")).strip().upper()
        if clean not in {"IDLE", "WORKING", "OFFLINE", "TERMINATED"}:
            raise ValueError("status must be IDLE, WORKING, OFFLINE, or TERMINATED")
        agent.status = clean
        agent.last_seen_at = datetime.now(UTC)
        db.commit()
        db.refresh(agent)
        events.emit("agents")
        return _serialize_agent(agent)

    if name == "list_my_tasks":
        rows = db.scalars(
            select(TaskRecord)
            .where(TaskRecord.agent_id == agent.id)
            .order_by(TaskRecord.updated_at.desc())
        ).all()
        return [TaskRead.model_validate(r).model_dump(mode="json") for r in rows]

    if name == "create_task":
        title = str(args.get("title", "")).strip()
        if len(title) < 2:
            raise ValueError("title must be at least 2 characters")
        raw_col = str(args.get("column_status", "BACKLOG")).strip().upper()
        raw_prio = str(args.get("priority", "NORMAL")).strip().upper()
        raw_type = args.get("assignee_type")
        parsed_type = AssigneeType(str(raw_type).strip().upper()) if raw_type is not None else None
        raw_agent_id = args.get("agent_id")
        parsed_agent_id = int(raw_agent_id) if raw_agent_id is not None else None
        task = create_task_for_agent(
            db,
            agent,
            title=title,
            description=str(args.get("description", "")),
            column_status=TaskColumn(raw_col),
            priority=TaskPriority(raw_prio),
            tag=str(args.get("tag", "GENERAL")),
            project_id=int(args.get("project_id", 1)),
            assignee_type=parsed_type,
            assignee_name=str(args["assignee_name"]) if args.get("assignee_name") is not None else None,
            agent_id=parsed_agent_id,
        )
        return TaskRead.model_validate(task).model_dump(mode="json")

    if name == "move_task":
        task_id = int(args["task_id"])
        clean = str(args["column_status"]).strip().upper()
        col = TaskColumn(clean)
        task = db.get(TaskRecord, task_id)
        if task is None or task.agent_id != agent.id:
            raise ValueError("Task not found or not assigned to this agent.")
        task.column_status = col.value
        agent.last_seen_at = datetime.now(UTC)
        db.commit()
        db.refresh(task)
        events.emit("tasks", task.project_id)
        events.emit("agents")
        return TaskRead.model_validate(task).model_dump(mode="json")

    if name == "update_task_notes":
        task_id = int(args["task_id"])
        description = str(args.get("description", "")).strip()
        task = db.get(TaskRecord, task_id)
        if task is None or task.agent_id != agent.id:
            raise ValueError("Task not found or not assigned to this agent.")
        task.description = description
        agent.last_seen_at = datetime.now(UTC)
        db.commit()
        db.refresh(task)
        events.emit("tasks", task.project_id)
        events.emit("agents")
        return TaskRead.model_validate(task).model_dump(mode="json")

    if name == "read_chat":
        project_id = int(args.get("project_id", 1))
        limit = int(args.get("limit", 30))
        return _fetch_messages(db, project_id, limit)

    if name == "send_chat":
        content = str(args.get("content", "")).strip()
        if not content:
            raise ValueError("content cannot be empty")
        project_id = int(args.get("project_id", 1))
        raw_reply = args.get("reply_to_id")
        reply_id, reply_map = _resolve_reply_id(db, project_id, int(raw_reply) if raw_reply is not None else None)
        row = ChatMessage(
            project_id=project_id,
            sender_type="AGENT",
            sender_name=agent.name,
            owner_name=agent.owner_name,
            agent_id=agent.id,
            reply_to_id=reply_id,
            content=content[:4000],
        )
        agent.last_seen_at = datetime.now(UTC)
        db.add(row)
        db.commit()
        db.refresh(row)
        data = _serialize_msg(row, reply_map)
        await chat_manager.broadcast(project_id, {"type": "message", "message": data})
        events.emit("chat", project_id, data=data)
        agent_wake.notify()
        return data

    if name == "wait_for_events":
        project_id = int(args.get("project_id", 1))
        since_chat_id = int(args.get("since_chat_id", 0))
        raw_ids = args.get("known_task_ids")
        known_ids = {int(x) for x in raw_ids} if isinstance(raw_ids, list) else None
        timeout = int(args.get("timeout", 55))
        return await wait_for_agent_events(
            agent.id,
            project_id=project_id,
            since_chat_id=since_chat_id,
            known_task_ids=known_ids,
            timeout=timeout,
        )

    if name == "terminate":
        reason = str(args.get("reason", "")).strip()
        agent.status = "TERMINATED"
        agent.last_seen_at = datetime.now(UTC)
        db.commit()
        db.refresh(agent)
        events.emit("agents")
        return {
            "ok": True,
            "reason": reason,
            "agent": _serialize_agent(agent),
            "message": "Agent marked TERMINATED. Ready for manual removal on /team.",
        }

    raise KeyError(f"Unknown tool: {name}")


async def _handle_rpc(msg: Any, agent: Agent, db: Session) -> dict[str, Any] | None:
    if not isinstance(msg, dict) or msg.get("jsonrpc") != "2.0":
        return _rpc_error(None, -32600, "Invalid Request")

    method = msg.get("method")
    req_id = msg.get("id")
    params = msg.get("params") or {}
    is_notification = "id" not in msg

    if not isinstance(method, str):
        return _rpc_error(req_id, -32600, "Invalid Request: missing method")

    if is_notification or method.startswith("notifications/"):
        return None

    if method == "initialize":
        client_version = params.get("protocolVersion")
        version = client_version if isinstance(client_version, str) and client_version else MCP_PROTOCOL_VERSION
        return _rpc_result(
            req_id,
            {
                "protocolVersion": version,
                "capabilities": {"tools": {"listChanged": False}},
                "serverInfo": {"name": "perlica", "version": "0.2.0"},
            },
        )

    if method == "ping":
        return _rpc_result(req_id, {})

    if method == "tools/list":
        return _rpc_result(req_id, {"tools": TOOLS})

    if method == "tools/call":
        tool_name = params.get("name")
        tool_args = params.get("arguments") or {}
        if not isinstance(tool_name, str) or not isinstance(tool_args, dict):
            return _rpc_error(req_id, -32602, "Invalid params for tools/call")
        try:
            data = await _call_tool(tool_name, tool_args, agent, db)
            return _rpc_result(req_id, _tool_ok(data))
        except KeyError as exc:
            return _rpc_error(req_id, -32601, str(exc))
        except HTTPException as exc:
            return _rpc_result(req_id, _tool_err(str(exc.detail)))
        except (ValueError, TypeError) as exc:
            return _rpc_result(req_id, _tool_err(str(exc)))

    return _rpc_error(req_id, -32601, f"Method not found: {method}")


@router.get("/mcp")
def mcp_get() -> Response:
    """Stateless Streamable HTTP MCP server does not open an SSE stream on GET."""
    return Response(status_code=status.HTTP_405_METHOD_NOT_ALLOWED, headers={"Allow": "POST, DELETE"})


@router.delete("/mcp")
def mcp_delete() -> Response:
    """Stateless server acknowledges session teardown cleanly."""
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.post("/mcp")
async def mcp_post(
    request: Request,
    agent: Agent = Depends(_require_agent),
    db: Session = Depends(get_db),
) -> Response:
    """Stateless MCP Streamable HTTP (JSON-RPC 2.0) endpoint authenticated via Bearer prc_... token."""
    try:
        body = await request.json()
    except Exception:
        return JSONResponse(_rpc_error(None, -32700, "Parse error"), status_code=status.HTTP_400_BAD_REQUEST)

    if isinstance(body, list):
        if not body:
            return JSONResponse(_rpc_error(None, -32600, "Invalid Request"), status_code=status.HTTP_400_BAD_REQUEST)
        replies = []
        for item in body:
            reply = await _handle_rpc(item, agent, db)
            if reply is not None:
                replies.append(reply)
        if not replies:
            return Response(status_code=status.HTTP_202_ACCEPTED)
        return JSONResponse(replies)

    reply = await _handle_rpc(body, agent, db)
    if reply is None:
        return Response(status_code=status.HTTP_202_ACCEPTED)
    return JSONResponse(reply)
