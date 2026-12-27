from datetime import datetime

from pydantic import BaseModel, ConfigDict, Field

from perlica.models import AgentTheme, AssigneeType, TaskColumn, TaskPriority, UserRole


class UserRead(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: int
    username: str
    display_name: str
    role: str
    agent_theme: str
    created_at: datetime


class RegisterRequest(BaseModel):
    username: str = Field(min_length=3, max_length=40, pattern=r"^[a-zA-Z0-9_.-]+$")
    display_name: str = Field(min_length=1, max_length=64)
    password: str = Field(min_length=6, max_length=128)
    agent_theme: AgentTheme = AgentTheme.PERLICA


class LoginRequest(BaseModel):
    username: str = Field(min_length=1, max_length=40)
    password: str = Field(min_length=1, max_length=128)


class ProfileUpdateRequest(BaseModel):
    display_name: str | None = Field(default=None, min_length=1, max_length=64)
    agent_theme: AgentTheme | None = None
    new_password: str | None = Field(default=None, min_length=6, max_length=128)


class AdminRoleUpdate(BaseModel):
    role: UserRole


class TaskCreate(BaseModel):
    code: str | None = Field(default=None, max_length=32)
    title: str = Field(min_length=2, max_length=160)
    description: str = Field(default="", max_length=2000)
    column_status: TaskColumn = TaskColumn.BACKLOG
    priority: TaskPriority = TaskPriority.NORMAL
    tag: str = Field(default="GENERAL", min_length=1, max_length=32)
    assignee_type: AssigneeType = AssigneeType.AGENT
    assignee_name: str = Field(default="AI Agent", min_length=1, max_length=64)
    agent_id: int | None = None
    project_id: int | None = None


class TaskUpdate(BaseModel):
    title: str | None = Field(default=None, min_length=2, max_length=160)
    description: str | None = Field(default=None, max_length=2000)
    column_status: TaskColumn | None = None
    priority: TaskPriority | None = None
    tag: str | None = Field(default=None, min_length=1, max_length=32)
    assignee_type: AssigneeType | None = None
    assignee_name: str | None = Field(default=None, min_length=1, max_length=64)
    agent_id: int | None = None


class TaskRead(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: int
    code: str
    title: str
    description: str
    column_status: str
    priority: str
    tag: str
    assignee_type: str
    assignee_name: str
    agent_id: int | None
    agent_owner_name: str | None
    owner_id: int | None
    project_id: int | None
    created_at: datetime
    updated_at: datetime
