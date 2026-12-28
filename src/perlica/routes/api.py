from pathlib import Path

from fastapi import APIRouter, Depends, HTTPException, Query, status
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from perlica.config import settings
from perlica.database import get_db
from perlica.deps import require_user
from perlica.models import Agent, AssigneeType, TaskColumn, TaskRecord, User, UserRole
from perlica.realtime import agent_wake, events
from perlica.schemas import TaskCreate, TaskRead, TaskUpdate
from perlica.seed import generate_next_code

router = APIRouter(prefix="/api", tags=["api"])


def _db_file_size_label() -> str:
    if settings.db_backend != "sqlite":
        return "Remote"
    raw_path = settings.database_url.removeprefix("sqlite:///")
    path = Path(raw_path)
    if not path.exists():
        return "0 KB"
    size_bytes = path.stat().st_size
    if size_bytes < 1024:
        return f"{size_bytes} B"
    return f"{size_bytes / 1024:.1f} KB"


@router.get("/health")
def health_check(db: Session = Depends(get_db)) -> dict:
    total = db.scalar(select(func.count(TaskRecord.id))) or 0
    return {
        "status": "ok",
        "service": settings.app_name,
        "environment": settings.app_env,
        "database_backend": settings.db_backend,
        "database_target": settings.db_display_target,
        "database_size": _db_file_size_label(),
        "tasks_total": total,
    }


@router.get("/tasks", response_model=list[TaskRead])
def list_tasks(
    project_id: int | None = Query(default=None),
    column: TaskColumn | None = Query(default=None),
    assignee_type: AssigneeType | None = Query(default=None),
    _user: User = Depends(require_user),
    db: Session = Depends(get_db),
) -> list[TaskRecord]:
    stmt = select(TaskRecord).order_by(TaskRecord.updated_at.desc(), TaskRecord.id.desc())
    if project_id is not None:
        stmt = stmt.where(TaskRecord.project_id == project_id)
    if column is not None:
        stmt = stmt.where(TaskRecord.column_status == column.value)
    if assignee_type is not None:
        stmt = stmt.where(TaskRecord.assignee_type == assignee_type.value)
    return list(db.scalars(stmt).all())


@router.get("/tasks/{task_id}", response_model=TaskRead)
def get_task(
    task_id: int,
    _user: User = Depends(require_user),
    db: Session = Depends(get_db),
) -> TaskRecord:
    task = db.get(TaskRecord, task_id)
    if task is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Task not found.")
    return task


@router.post("/tasks", response_model=TaskRead, status_code=status.HTTP_201_CREATED)
def create_task(
    payload: TaskCreate,
    user: User = Depends(require_user),
    db: Session = Depends(get_db),
) -> TaskRecord:
    code = (payload.code or "").strip().upper() or generate_next_code(db)
    existing = db.scalar(select(TaskRecord).where(TaskRecord.code == code))
    if existing is not None:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=f"Code '{code}' already exists.",
        )
    agent_owner_name = None
    assignee_name = payload.assignee_name.strip()
    if payload.agent_id is not None:
        ag = db.get(Agent, payload.agent_id)
        if ag is not None:
            agent_owner_name = ag.owner_name
            assignee_name = ag.name

    task = TaskRecord(
        code=code,
        title=payload.title.strip(),
        description=payload.description.strip(),
        column_status=payload.column_status.value,
        priority=payload.priority.value,
        tag=payload.tag.strip().upper() or "GENERAL",
        assignee_type=payload.assignee_type.value,
        assignee_name=assignee_name or (
            "AI Agent" if payload.assignee_type == AssigneeType.AGENT else user.display_name
        ),
        agent_id=payload.agent_id,
        agent_owner_name=agent_owner_name,
        owner_id=user.id,
        project_id=payload.project_id,
    )
    db.add(task)
    db.commit()
    db.refresh(task)
    events.emit("tasks", task.project_id)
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
            "assigned_by": user.display_name,
        },
    )
    agent_wake.notify()
    return task


@router.patch("/tasks/{task_id}", response_model=TaskRead)
def update_task(
    task_id: int,
    payload: TaskUpdate,
    user: User = Depends(require_user),
    db: Session = Depends(get_db),
) -> TaskRecord:
    task = db.get(TaskRecord, task_id)
    if task is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Task not found.")
    prev_assignee = (task.assignee_type, task.assignee_name, task.agent_id)
    updates = payload.model_dump(exclude_unset=True)
    for field, value in updates.items():
        if field in {"column_status", "priority", "assignee_type"} and value is not None:
            value = value.value
        elif field == "tag" and isinstance(value, str):
            value = value.strip().upper() or "GENERAL"
        elif isinstance(value, str):
            value = value.strip()
        setattr(task, field, value)
    if "agent_id" in updates:
        if updates["agent_id"] is not None:
            ag = db.get(Agent, updates["agent_id"])
            if ag is not None:
                task.agent_owner_name = ag.owner_name
                task.assignee_name = ag.name
        else:
            task.agent_owner_name = None
    db.commit()
    db.refresh(task)
    events.emit("tasks", task.project_id)
    new_assignee = (task.assignee_type, task.assignee_name, task.agent_id)
    if new_assignee != prev_assignee:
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
                "assigned_by": user.display_name,
            },
        )
        agent_wake.notify()
    return task


@router.delete("/tasks/{task_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_task(
    task_id: int,
    user: User = Depends(require_user),
    db: Session = Depends(get_db),
) -> None:
    task = db.get(TaskRecord, task_id)
    if task is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Task not found.")
    if user.role != UserRole.ADMIN.value and task.owner_id != user.id:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Only admins or the task creator can delete this task.",
        )
    pid = task.project_id
    db.delete(task)
    db.commit()
    events.emit("tasks", pid)
