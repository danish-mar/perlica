from fastapi import APIRouter, Depends, HTTPException, status
from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.orm import Session

from perlica.database import get_db
from perlica.deps import require_user
from perlica.models import Project, User, UserRole
from perlica.realtime import events

router = APIRouter(prefix="/api/projects", tags=["projects"])


class ProjectCreate(BaseModel):
    name: str = Field(min_length=2, max_length=120)
    code: str = Field(default="PROJ", min_length=1, max_length=16)
    description: str = Field(default="", max_length=600)


def _serialize_project(row: Project) -> dict:
    return {
        "id": row.id,
        "name": row.name,
        "code": row.code,
        "description": row.description,
        "owner_id": row.owner_id,
        "owner_name": row.owner_name,
        "created_at": row.created_at.isoformat(),
    }


@router.get("")
def list_projects(
    _user: User = Depends(require_user),
    db: Session = Depends(get_db),
) -> list[dict]:
    rows = db.scalars(select(Project).order_by(Project.id.asc())).all()
    return [_serialize_project(r) for r in rows]


@router.post("", status_code=status.HTTP_201_CREATED)
def create_project(
    payload: ProjectCreate,
    user: User = Depends(require_user),
    db: Session = Depends(get_db),
) -> dict:
    project = Project(
        name=payload.name.strip(),
        code=payload.code.strip().upper()[:16] or "PROJ",
        description=payload.description.strip(),
        owner_id=user.id,
        owner_name=user.display_name,
    )
    db.add(project)
    db.commit()
    db.refresh(project)
    events.emit("projects")
    return _serialize_project(project)


@router.delete("/{project_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_project(
    project_id: int,
    user: User = Depends(require_user),
    db: Session = Depends(get_db),
) -> None:
    total = len(db.scalars(select(Project.id)).all())
    if total <= 1:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="You must keep at least one project.",
        )
    project = db.get(Project, project_id)
    if project is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Project not found.")
    if user.role != UserRole.ADMIN.value and project.owner_id != user.id:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Only admins or the project owner can delete this project.",
        )
    db.delete(project)
    db.commit()
    events.emit("projects")
