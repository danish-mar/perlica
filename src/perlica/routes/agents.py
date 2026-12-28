import asyncio
import hashlib
import re
import secrets
from datetime import UTC, datetime
from typing import Any

from fastapi import APIRouter, Depends, Header, HTTPException, Query, status
from pydantic import BaseModel, Field
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from perlica.database import SessionLocal, get_db
from perlica.deps import require_user
from perlica.models import Agent, AssigneeType, ChatMessage, TaskColumn, TaskPriority, TaskRecord, User, UserRole
from perlica.realtime import agent_wake, events
from perlica.schemas import TaskRead
from perlica.seed import generate_next_code

router = APIRouter(tags=["agents"])


class AgentCreate(BaseModel):
    name: str = Field(min_length=2, max_length=64)
    provider: str = Field(default="antigravity", min_length=2, max_length=32)


class AgentHeartbeat(BaseModel):
    status: str = Field(default="WORKING", pattern=r"^(IDLE|WORKING|OFFLINE|TERMINATED)$")


class AgentTerminate(BaseModel):
    reason: str = Field(default="", max_length=500)


class AgentTaskCreate(BaseModel):
    title: str = Field(min_length=2, max_length=160)
    description: str = Field(default="", max_length=2000)
    column_status: TaskColumn = TaskColumn.BACKLOG
    priority: TaskPriority = TaskPriority.NORMAL
    tag: str = Field(default="GENERAL", min_length=1, max_length=32)
    project_id: int = 1
    assignee_type: AssigneeType | None = None
    assignee_name: str | None = Field(default=None, max_length=64)
    agent_id: int | None = None


def create_task_for_agent(
    db: Session,
    agent: Agent,
    *,
    title: str,
    description: str = "",
    column_status: TaskColumn = TaskColumn.BACKLOG,
    priority: TaskPriority = TaskPriority.NORMAL,
    tag: str = "GENERAL",
    project_id: int = 1,
    assignee_type: AssigneeType | None = None,
    assignee_name: str | None = None,
    agent_id: int | None = None,
) -> TaskRecord:
    """Create a Kanban task from an agent context with optional explicit assignee."""
    resolved_type = assignee_type or AssigneeType.AGENT
    clean_name = (assignee_name or "").strip()

    resolved_agent_id: int | None = None
    resolved_agent_owner_name: str | None = None
    resolved_assignee_name = ""

    if resolved_type == AssigneeType.HUMAN:
        resolved_assignee_name = clean_name or agent.owner_name
    elif agent_id is not None:
        target_agent = db.get(Agent, agent_id)
        if target_agent is None:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail=f"Agent {agent_id} not found.",
            )
        resolved_agent_id = target_agent.id
        resolved_agent_owner_name = target_agent.owner_name
        resolved_assignee_name = target_agent.name
    elif clean_name and clean_name.lower() != agent.name.lower():
        target_agent = db.scalar(select(Agent).where(func.lower(Agent.name) == clean_name.lower()))
        if target_agent is not None:
            resolved_agent_id = target_agent.id
            resolved_agent_owner_name = target_agent.owner_name
            resolved_assignee_name = target_agent.name
        else:
            resolved_assignee_name = clean_name
    else:
        resolved_agent_id = agent.id
        resolved_agent_owner_name = agent.owner_name
        resolved_assignee_name = agent.name

    task = TaskRecord(
        code=generate_next_code(db),
        title=title.strip(),
        description=description.strip(),
        column_status=column_status.value,
        priority=priority.value,
        tag=tag.strip().upper() or "GENERAL",
        assignee_type=resolved_type.value,
        assignee_name=resolved_assignee_name,
        agent_id=resolved_agent_id,
        agent_owner_name=resolved_agent_owner_name,
        owner_id=agent.owner_id,
        project_id=project_id,
    )
    agent.last_seen_at = datetime.now(UTC)
    db.add(task)
    db.commit()
    db.refresh(task)
    events.emit("tasks", task.project_id)
    events.emit("agents")
    events.emit(
        "task_assigned",
        task.project_id,
        data={
            "id": task.id,
            "code": task.code,
            "title": task.title,
            "assignee_type": task.assignee_type,
            "assignee_name": task.assignee_name,
            "agent_id": task.agent_id,
            "agent_owner_name": task.agent_owner_name,
            "assigned_by": agent.name,
        },
    )
    agent_wake.notify()
    return task


def message_mentions_agent(content: str, agent_name: str) -> bool:
    """True when chat content pings @all, @all-agents, or @<agent_name> (not @all-members)."""
    text = content or ""
    if re.search(r"(?<![\w-])@all-agents(?![\w-])", text, re.IGNORECASE):
        return True
    if re.search(r"(?<![\w-])@all(?![\w-])", text, re.IGNORECASE):
        return True
    if agent_name.strip():
        pattern = r"(?<![\w-])@" + re.escape(agent_name.strip()) + r"(?![\w-])"
        if re.search(pattern, text, re.IGNORECASE):
            return True
    return False


def _serialize_chat_row(row: ChatMessage) -> dict[str, Any]:
    return {
        "id": row.id,
        "project_id": row.project_id,
        "sender_type": row.sender_type,
        "sender_name": row.sender_name,
        "owner_name": row.owner_name,
        "agent_id": row.agent_id,
        "content": row.content,
        "created_at": row.created_at.isoformat(),
    }


def _check_agent_events(
    agent_id: int,
    agent_name: str,
    project_id: int,
    since_chat_id: int,
    known_task_ids: set[int] | None,
) -> dict[str, Any]:
    with SessionLocal() as db:
        rows = db.scalars(
            select(ChatMessage)
            .where(ChatMessage.project_id == project_id, ChatMessage.id > since_chat_id)
            .order_by(ChatMessage.id.asc())
            .limit(100)
        ).all()
        last_chat_id = rows[-1].id if rows else since_chat_id
        mentions = [
            _serialize_chat_row(r)
            for r in rows
            if not (r.sender_type == "AGENT" and r.agent_id == agent_id)
            and message_mentions_agent(r.content, agent_name)
        ]

        tasks = db.scalars(
            select(TaskRecord)
            .where(TaskRecord.agent_id == agent_id)
            .order_by(TaskRecord.updated_at.desc())
        ).all()
        task_ids = [t.id for t in tasks]
        new_tasks = (
            [TaskRead.model_validate(t).model_dump(mode="json") for t in tasks if t.id not in known_task_ids]
            if known_task_ids is not None
            else []
        )

    woke = bool(mentions or new_tasks)
    if mentions and new_tasks:
        reason = "both"
    elif mentions:
        reason = "mention"
    elif new_tasks:
        reason = "task"
    else:
        reason = "timeout"
    return {
        "woke": woke,
        "reason": reason,
        "last_chat_id": last_chat_id,
        "task_ids": task_ids,
        "mentions": mentions,
        "new_tasks": new_tasks,
    }


async def wait_for_agent_events(
    agent_id: int,
    *,
    project_id: int = 1,
    since_chat_id: int = 0,
    known_task_ids: set[int] | None = None,
    timeout: int = 55,
) -> dict[str, Any]:
    """Long-poll until this agent is @mentioned (@Name, @all, @all-agents) or assigned a new task."""
    clamped = max(1, min(int(timeout), 55))
    with SessionLocal() as db:
        ag = db.get(Agent, agent_id)
        if ag is None:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Agent not found.")
        agent_name = ag.name
        ag.last_seen_at = datetime.now(UTC)
        if ag.status == "OFFLINE":
            ag.status = "IDLE"
        db.commit()
        events.emit("agents")

    deadline = asyncio.get_running_loop().time() + clamped
    while True:
        result = _check_agent_events(agent_id, agent_name, project_id, since_chat_id, known_task_ids)
        if result["woke"]:
            return result
        remaining = deadline - asyncio.get_running_loop().time()
        if remaining <= 0:
            return result
        ev = agent_wake.register()
        try:
            # Re-check once after registering to avoid missing a concurrent event
            result = _check_agent_events(agent_id, agent_name, project_id, since_chat_id, known_task_ids)
            if result["woke"]:
                return result
            await asyncio.wait_for(ev.wait(), timeout=remaining)
        except TimeoutError:
            return _check_agent_events(agent_id, agent_name, project_id, since_chat_id, known_task_ids)
        finally:
            agent_wake.unregister(ev)


class AgentTaskUpdate(BaseModel):
    column_status: TaskColumn | None = None
    description: str | None = Field(default=None, max_length=2000)


def _hash_token(raw_token: str) -> str:
    return hashlib.sha256(raw_token.encode("utf-8")).hexdigest()


def _serialize_agent(row: Agent) -> dict:
    return {
        "id": row.id,
        "name": row.name,
        "provider": row.provider,
        "token_prefix": row.token_prefix,
        "status": row.status,
        "owner_id": row.owner_id,
        "owner_name": row.owner_name,
        "last_seen_at": row.last_seen_at.isoformat() if row.last_seen_at else None,
        "created_at": row.created_at.isoformat(),
    }


def _require_agent(
    authorization: str | None = Header(default=None),
    db: Session = Depends(get_db),
) -> Agent:
    if not authorization or not authorization.lower().startswith("bearer "):
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Missing Bearer agent token.")
    raw_token = authorization.split(" ", 1)[1].strip()
    token_hash = _hash_token(raw_token)
    agent = db.scalar(select(Agent).where(Agent.token_hash == token_hash))
    if agent is None:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Invalid agent token.")
    return agent


# --- User-facing agent registration ---
@router.get("/api/agents")
def list_agents(
    _user: User = Depends(require_user),
    db: Session = Depends(get_db),
) -> list[dict]:
    rows = db.scalars(select(Agent).order_by(Agent.owner_name.asc(), Agent.name.asc())).all()
    return [_serialize_agent(r) for r in rows]


@router.post("/api/agents", status_code=status.HTTP_201_CREATED)
def create_agent(
    payload: AgentCreate,
    user: User = Depends(require_user),
    db: Session = Depends(get_db),
) -> dict:
    raw_token = f"prc_{secrets.token_urlsafe(24)}"
    agent = Agent(
        name=payload.name.strip(),
        provider=payload.provider.strip().lower(),
        token_hash=_hash_token(raw_token),
        token_prefix=f"{raw_token[:10]}…",
        status="IDLE",
        owner_id=user.id,
        owner_name=user.display_name,
    )
    db.add(agent)
    db.commit()
    db.refresh(agent)
    events.emit("agents")
    result = _serialize_agent(agent)
    result["token"] = raw_token  # Shown once on creation
    return result


@router.delete("/api/agents/{agent_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_agent(
    agent_id: int,
    user: User = Depends(require_user),
    db: Session = Depends(get_db),
) -> None:
    agent = db.get(Agent, agent_id)
    if agent is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Agent not found.")
    if user.role != UserRole.ADMIN.value and agent.owner_id != user.id:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Only admins or the owner can revoke this agent.",
        )
    db.delete(agent)
    db.commit()
    events.emit("agents")


# --- External Agent Bearer API (for Antigravity / CLI runners) ---
@router.post("/api/agent/heartbeat")
def agent_heartbeat(
    payload: AgentHeartbeat,
    agent: Agent = Depends(_require_agent),
    db: Session = Depends(get_db),
) -> dict:
    agent.status = payload.status
    agent.last_seen_at = datetime.now(UTC)
    db.commit()
    db.refresh(agent)
    events.emit("agents")
    return _serialize_agent(agent)


@router.get("/api/agent/tasks", response_model=list[TaskRead])
def agent_list_tasks(
    agent: Agent = Depends(_require_agent),
    db: Session = Depends(get_db),
) -> list[TaskRecord]:
    stmt = (
        select(TaskRecord)
        .where(TaskRecord.agent_id == agent.id)
        .order_by(TaskRecord.updated_at.desc())
    )
    return list(db.scalars(stmt).all())


@router.post("/api/agent/tasks", response_model=TaskRead, status_code=status.HTTP_201_CREATED)
def agent_create_task(
    payload: AgentTaskCreate,
    agent: Agent = Depends(_require_agent),
    db: Session = Depends(get_db),
) -> TaskRecord:
    return create_task_for_agent(
        db,
        agent,
        title=payload.title,
        description=payload.description,
        column_status=payload.column_status,
        priority=payload.priority,
        tag=payload.tag,
        project_id=payload.project_id,
        assignee_type=payload.assignee_type,
        assignee_name=payload.assignee_name,
        agent_id=payload.agent_id,
    )


@router.patch("/api/agent/tasks/{task_id}", response_model=TaskRead)
def agent_update_task(
    task_id: int,
    payload: AgentTaskUpdate,
    agent: Agent = Depends(_require_agent),
    db: Session = Depends(get_db),
) -> TaskRecord:
    task = db.get(TaskRecord, task_id)
    if task is None or task.agent_id != agent.id:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Task not found or not assigned to this agent.",
        )
    if payload.column_status is not None:
        task.column_status = payload.column_status.value
    if payload.description is not None:
        task.description = payload.description.strip()
    agent.last_seen_at = datetime.now(UTC)
    db.commit()
    db.refresh(task)
    events.emit("tasks", task.project_id)
    events.emit("agents")
    return task


@router.get("/api/agent/wait")
async def agent_wait(
    project_id: int = Query(default=1),
    since_chat_id: int = Query(default=0),
    known_task_ids: str | None = Query(default=None),
    timeout: int = Query(default=55, ge=1, le=55),
    agent: Agent = Depends(_require_agent),
) -> dict[str, Any]:
    """Long-poll for new @mentions (@Name, @all, @all-agents) or newly assigned tasks."""
    parsed_tasks: set[int] | None = None
    if known_task_ids is not None:
        parsed_tasks = {int(x.strip()) for x in known_task_ids.split(",") if x.strip().isdigit()}
    return await wait_for_agent_events(
        agent.id,
        project_id=project_id,
        since_chat_id=since_chat_id,
        known_task_ids=parsed_tasks,
        timeout=timeout,
    )


@router.post("/api/agent/terminate")
def agent_terminate(
    payload: AgentTerminate = AgentTerminate(),
    agent: Agent = Depends(_require_agent),
    db: Session = Depends(get_db),
) -> dict[str, Any]:
    """Mark this agent TERMINATED after cleanup. Row stays until manually removed in UI."""
    agent.status = "TERMINATED"
    agent.last_seen_at = datetime.now(UTC)
    db.commit()
    db.refresh(agent)
    events.emit("agents")
    return {
        "ok": True,
        "reason": payload.reason.strip(),
        "agent": _serialize_agent(agent),
        "message": "Agent marked TERMINATED. Ready for manual removal on /team.",
    }
