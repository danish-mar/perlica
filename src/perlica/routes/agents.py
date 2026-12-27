import hashlib
import secrets
from datetime import UTC, datetime

from fastapi import APIRouter, Depends, Header, HTTPException, status
from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.orm import Session

from perlica.database import get_db
from perlica.deps import require_user
from perlica.models import Agent, TaskColumn, TaskPriority, TaskRecord, User, UserRole
from perlica.realtime import events
from perlica.schemas import TaskRead
from perlica.seed import generate_next_code

router = APIRouter(tags=["agents"])


class AgentCreate(BaseModel):
    name: str = Field(min_length=2, max_length=64)
    provider: str = Field(default="antigravity", min_length=2, max_length=32)


class AgentHeartbeat(BaseModel):
    status: str = Field(default="WORKING", pattern=r"^(IDLE|WORKING|OFFLINE)$")


class AgentTaskCreate(BaseModel):
    title: str = Field(min_length=2, max_length=160)
    description: str = Field(default="", max_length=2000)
    column_status: TaskColumn = TaskColumn.BACKLOG
    priority: TaskPriority = TaskPriority.NORMAL
    tag: str = Field(default="GENERAL", min_length=1, max_length=32)
    project_id: int = 1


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
    task = TaskRecord(
        code=generate_next_code(db),
        title=payload.title.strip(),
        description=payload.description.strip(),
        column_status=payload.column_status.value,
        priority=payload.priority.value,
        tag=payload.tag.strip().upper() or "GENERAL",
        assignee_type="AGENT",
        assignee_name=agent.name,
        agent_id=agent.id,
        agent_owner_name=agent.owner_name,
        owner_id=agent.owner_id,
        project_id=payload.project_id,
    )
    agent.last_seen_at = datetime.now(UTC)
    db.add(task)
    db.commit()
    db.refresh(task)
    events.emit("tasks", task.project_id)
    events.emit("agents")
    return task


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
