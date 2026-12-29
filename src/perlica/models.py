from datetime import UTC, datetime
from enum import StrEnum

from sqlalchemy import DateTime, ForeignKey, Integer, String, Text
from sqlalchemy.orm import Mapped, mapped_column

from perlica.database import Base


class UserRole(StrEnum):
    ADMIN = "ADMIN"
    USER = "USER"


class AgentTheme(StrEnum):
    PERLICA = "perlica"
    ENDMINISTRATOR = "endministrator"
    ENDMIN_F = "endmin_f"
    CHEN = "chen"
    WULFGARD = "wulfgard"
    YVONNE = "yvonne"
    LAEVATAIN = "laevatain"
    GILBERTA = "gilberta"
    EMBER = "ember"
    LIFENG = "lifeng"
    LAST_RITE = "last_rite"
    POGRANICHNIK = "pogranichnik"
    AKEKURI = "akekuri"
    ALESH = "alesh"
    ANTAL = "antal"
    ARCANE = "arcane"
    ARCLIGHT = "arclight"
    ARDELIA = "ardelia"
    ARGENT_FLOW = "argent_flow"
    AVYWENNA = "avywenna"
    CAMILLE = "camille"
    CATCHER = "catcher"
    DA_PAN = "da_pan"
    ESTELLA = "estella"
    FLUORITE = "fluorite"
    KAY = "kay"
    LIINO = "liino"
    MI_FU = "mi_fu"
    MIMINO = "mimino"
    PURRCHENA = "purrchena"
    ROSSI = "rossi"
    SI = "si"
    SNOWSHINE = "snowshine"
    TANGTANG = "tangtang"
    TYPHOEUS = "typhoeus"
    XAIHI = "xaihi"
    ZHUANG_FANGYI = "zhuang_fangyi"


class TaskColumn(StrEnum):
    BACKLOG = "BACKLOG"
    IN_PROGRESS = "IN_PROGRESS"
    REVIEW = "REVIEW"
    DONE = "DONE"


class TaskPriority(StrEnum):
    LOW = "LOW"
    NORMAL = "NORMAL"
    HIGH = "HIGH"


class AssigneeType(StrEnum):
    HUMAN = "HUMAN"
    AGENT = "AGENT"


def _utc_now() -> datetime:
    return datetime.now(UTC)


class User(Base):
    """Registered workspace user with role and chosen Endfield agent theme."""

    __tablename__ = "users"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, index=True)
    username: Mapped[str] = mapped_column(String(40), unique=True, nullable=False, index=True)
    display_name: Mapped[str] = mapped_column(String(64), nullable=False)
    password_hash: Mapped[str] = mapped_column(String(255), nullable=False)
    role: Mapped[str] = mapped_column(String(16), nullable=False, default=UserRole.USER.value)
    agent_theme: Mapped[str] = mapped_column(
        String(32),
        nullable=False,
        default=AgentTheme.PERLICA.value,
    )
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_utc_now, nullable=False)


class UserSession(Base):
    """Server-side session token stored in SQLite or PostgreSQL."""

    __tablename__ = "user_sessions"

    token: Mapped[str] = mapped_column(String(128), primary_key=True)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_utc_now, nullable=False)


class Project(Base):
    """Workspace project scoping tasks, draw board, and files."""

    __tablename__ = "projects"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, index=True)
    name: Mapped[str] = mapped_column(String(120), nullable=False)
    code: Mapped[str] = mapped_column(String(16), nullable=False, default="PROJ")
    description: Mapped[str] = mapped_column(Text, nullable=False, default="")
    owner_id: Mapped[int | None] = mapped_column(
        ForeignKey("users.id", ondelete="SET NULL"),
        nullable=True,
        index=True,
    )
    owner_name: Mapped[str] = mapped_column(String(64), nullable=False, default="Admin")
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_utc_now, nullable=False)


class Agent(Base):
    """External AI agent (e.g. Antigravity) registered under a controlling user."""

    __tablename__ = "agents"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, index=True)
    name: Mapped[str] = mapped_column(String(64), nullable=False)
    provider: Mapped[str] = mapped_column(String(32), nullable=False, default="antigravity")
    token_hash: Mapped[str] = mapped_column(String(128), unique=True, nullable=False, index=True)
    token_prefix: Mapped[str] = mapped_column(String(20), nullable=False)
    status: Mapped[str] = mapped_column(String(16), nullable=False, default="OFFLINE")
    owner_id: Mapped[int] = mapped_column(
        ForeignKey("users.id", ondelete="CASCADE"),
        nullable=False,
        index=True,
    )
    owner_name: Mapped[str] = mapped_column(String(64), nullable=False)
    last_seen_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_utc_now, nullable=False)


class TaskRecord(Base):
    """Kanban task managed by team members and AI agents."""

    __tablename__ = "kanban_tasks"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, index=True)
    code: Mapped[str] = mapped_column(String(32), unique=True, nullable=False, index=True)
    title: Mapped[str] = mapped_column(String(160), nullable=False)
    description: Mapped[str] = mapped_column(Text, nullable=False, default="")
    column_status: Mapped[str] = mapped_column(
        String(24),
        nullable=False,
        default=TaskColumn.BACKLOG.value,
        index=True,
    )
    priority: Mapped[str] = mapped_column(
        String(16),
        nullable=False,
        default=TaskPriority.NORMAL.value,
    )
    tag: Mapped[str] = mapped_column(String(32), nullable=False, default="GENERAL")
    assignee_type: Mapped[str] = mapped_column(
        String(12),
        nullable=False,
        default=AssigneeType.AGENT.value,
        index=True,
    )
    assignee_name: Mapped[str] = mapped_column(String(64), nullable=False, default="AI Agent")
    agent_id: Mapped[int | None] = mapped_column(
        ForeignKey("agents.id", ondelete="SET NULL"),
        nullable=True,
        index=True,
    )
    agent_owner_name: Mapped[str | None] = mapped_column(String(64), nullable=True)
    owner_id: Mapped[int | None] = mapped_column(
        ForeignKey("users.id", ondelete="SET NULL"),
        nullable=True,
        index=True,
    )
    project_id: Mapped[int | None] = mapped_column(
        ForeignKey("projects.id", ondelete="CASCADE"),
        nullable=True,
        index=True,
    )
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_utc_now, nullable=False)
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        default=_utc_now,
        onupdate=_utc_now,
        nullable=False,
    )


class BoardElement(Base):
    """Collaborative whiteboard element persisted in SQLite or PostgreSQL."""

    __tablename__ = "draw_elements"

    id: Mapped[str] = mapped_column(String(64), primary_key=True)
    kind: Mapped[str] = mapped_column(String(24), nullable=False)
    data_json: Mapped[str] = mapped_column(Text, nullable=False)
    author_id: Mapped[int | None] = mapped_column(
        ForeignKey("users.id", ondelete="SET NULL"),
        nullable=True,
    )
    author_name: Mapped[str] = mapped_column(String(64), nullable=False, default="Team")
    project_id: Mapped[int | None] = mapped_column(
        ForeignKey("projects.id", ondelete="CASCADE"),
        nullable=True,
        index=True,
    )
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_utc_now, nullable=False)


class FileFolder(Base):
    """Virtual folder for the macOS Finder-style team file explorer."""

    __tablename__ = "file_folders"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, index=True)
    name: Mapped[str] = mapped_column(String(120), nullable=False)
    parent_id: Mapped[int | None] = mapped_column(
        ForeignKey("file_folders.id", ondelete="CASCADE"),
        nullable=True,
        index=True,
    )
    owner_id: Mapped[int | None] = mapped_column(
        ForeignKey("users.id", ondelete="SET NULL"),
        nullable=True,
    )
    owner_name: Mapped[str] = mapped_column(String(64), nullable=False, default="Team")
    is_pinned: Mapped[bool] = mapped_column(Integer, nullable=False, default=0)
    project_id: Mapped[int | None] = mapped_column(
        ForeignKey("projects.id", ondelete="CASCADE"),
        nullable=True,
        index=True,
    )
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_utc_now, nullable=False)


class SharedFile(Base):
    """Metadata for files uploaded by the team into data/uploads/."""

    __tablename__ = "shared_files"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, index=True)
    stored_name: Mapped[str] = mapped_column(String(128), unique=True, nullable=False, index=True)
    original_name: Mapped[str] = mapped_column(String(255), nullable=False)
    content_type: Mapped[str] = mapped_column(String(128), nullable=False, default="application/octet-stream")
    size_bytes: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    folder_id: Mapped[int | None] = mapped_column(
        ForeignKey("file_folders.id", ondelete="SET NULL"),
        nullable=True,
        index=True,
    )
    uploader_id: Mapped[int | None] = mapped_column(
        ForeignKey("users.id", ondelete="SET NULL"),
        nullable=True,
        index=True,
    )
    uploader_name: Mapped[str] = mapped_column(String(64), nullable=False, default="Team")
    project_id: Mapped[int | None] = mapped_column(
        ForeignKey("projects.id", ondelete="CASCADE"),
        nullable=True,
        index=True,
    )
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_utc_now, nullable=False)


class ChatMessage(Base):
    """Shared real-time chat message between team members and AI agents."""

    __tablename__ = "chat_messages"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, index=True)
    project_id: Mapped[int | None] = mapped_column(
        ForeignKey("projects.id", ondelete="CASCADE"),
        nullable=True,
        index=True,
    )
    sender_type: Mapped[str] = mapped_column(String(12), nullable=False, default="HUMAN")
    sender_name: Mapped[str] = mapped_column(String(64), nullable=False)
    owner_name: Mapped[str | None] = mapped_column(String(64), nullable=True)
    agent_id: Mapped[int | None] = mapped_column(
        ForeignKey("agents.id", ondelete="SET NULL"),
        nullable=True,
    )
    reply_to_id: Mapped[int | None] = mapped_column(
        ForeignKey("chat_messages.id", ondelete="SET NULL"),
        nullable=True,
        index=True,
    )
    content: Mapped[str] = mapped_column(Text, nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_utc_now, nullable=False)
