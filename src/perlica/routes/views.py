from fastapi import APIRouter, Depends, Request
from fastapi.responses import HTMLResponse, RedirectResponse
from fastapi.templating import Jinja2Templates
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from perlica.config import BASE_DIR, settings
from perlica.database import get_db
from perlica.deps import get_current_user_optional
from perlica.models import Agent, AgentTheme, AssigneeType, Project, TaskColumn, TaskPriority, TaskRecord, User, UserRole
from perlica.routes.api import _db_file_size_label
from perlica.schemas import TaskRead, UserRead

templates = Jinja2Templates(directory=str(BASE_DIR / "templates"))
router = APIRouter(tags=["views"])

AGENT_THEMES = [
    {
        "key": AgentTheme.PERLICA.value,
        "name": "Perlica",
        "accent": "#fffa00",
        "tag": "Signal Yellow",
        "image": "/static/img/perlica.png",
    },
    {
        "key": AgentTheme.ENDMINISTRATOR.value,
        "name": "Endministrator (M)",
        "accent": "#38d9f5",
        "tag": "Tactical Cyan",
        "image": "/static/img/endministrator.webp",
    },
    {
        "key": AgentTheme.ENDMIN_F.value,
        "name": "Endministrator (F)",
        "accent": "#67e8f9",
        "tag": "Ice Cyan",
        "image": "/static/img/endmin_f.png",
    },
    {
        "key": AgentTheme.CHEN.value,
        "name": "Chen Qianyu",
        "accent": "#ff5a3c",
        "tag": "Ember Red",
        "image": "/static/img/chen.png",
    },
    {
        "key": AgentTheme.WULFGARD.value,
        "name": "Wulfgard",
        "accent": "#ffaa00",
        "tag": "Industrial Amber",
        "image": "/static/img/wulfgard.png",
    },
    {
        "key": AgentTheme.YVONNE.value,
        "name": "Yvonne",
        "accent": "#ff5fa2",
        "tag": "Neon Rose",
        "image": "/static/img/yvonne.png",
    },
    {
        "key": AgentTheme.LAEVATAIN.value,
        "name": "Lævateinn",
        "accent": "#ff3b2e",
        "tag": "Crimson Flame",
        "image": "/static/img/laevatain.webp",
    },
    {
        "key": AgentTheme.GILBERTA.value,
        "name": "Gilberta",
        "accent": "#2ee59d",
        "tag": "Emerald Mint",
        "image": "/static/img/gilberta.webp",
    },
    {
        "key": AgentTheme.EMBER.value,
        "name": "Ember",
        "accent": "#5aa9e6",
        "tag": "Steel Blue",
        "image": "/static/img/ember.png",
    },
    {
        "key": AgentTheme.LIFENG.value,
        "name": "Lifeng",
        "accent": "#2bd4b6",
        "tag": "Jade Teal",
        "image": "/static/img/lifeng.png",
    },
    {
        "key": AgentTheme.LAST_RITE.value,
        "name": "Last Rite",
        "accent": "#a78bfa",
        "tag": "Violet Dusk",
        "image": "/static/img/last_rite.png",
    },
    {
        "key": AgentTheme.POGRANICHNIK.value,
        "name": "Pogranichnik",
        "accent": "#cbd5e1",
        "tag": "Frost Silver",
        "image": "/static/img/pogranichnik.png",
    },
]

THEME_IMAGE_MAP = {item["key"]: item["image"] for item in AGENT_THEMES}


def _needs_setup(db: Session) -> bool:
    return (db.scalar(select(func.count(User.id))) or 0) == 0


def _render_shell(request: Request, db: Session, user: User | None, initial_view: str):
    if _needs_setup(db):
        return RedirectResponse(url="/setup", status_code=303)
    if user is None:
        return RedirectResponse(url="/login", status_code=303)

    projects = db.scalars(select(Project).order_by(Project.id.asc())).all()
    serialized_projects = [
        {
            "id": p.id,
            "name": p.name,
            "code": p.code,
            "description": p.description,
            "owner_id": p.owner_id,
            "owner_name": p.owner_name,
        }
        for p in projects
    ]
    default_project_id = serialized_projects[0]["id"] if serialized_projects else None

    task_stmt = select(TaskRecord).order_by(TaskRecord.updated_at.desc(), TaskRecord.id.desc())
    if default_project_id is not None:
        task_stmt = task_stmt.where(TaskRecord.project_id == default_project_id)
    tasks = db.scalars(task_stmt).all()
    serialized_tasks = [TaskRead.model_validate(item).model_dump(mode="json") for item in tasks]

    all_users = db.scalars(select(User).order_by(User.display_name.asc())).all()
    team_directory = [
        {
            "id": u.id,
            "username": u.username,
            "display_name": u.display_name,
            "role": u.role,
            "agent_theme": u.agent_theme,
        }
        for u in all_users
    ]

    admin_users = []
    if user.role == UserRole.ADMIN.value:
        admin_users = [UserRead.model_validate(u).model_dump(mode="json") for u in all_users]

    registered_agents = [
        {
            "id": a.id,
            "name": a.name,
            "provider": a.provider,
            "token_prefix": a.token_prefix,
            "status": a.status,
            "owner_id": a.owner_id,
            "owner_name": a.owner_name,
            "last_seen_at": a.last_seen_at.isoformat() if a.last_seen_at else None,
        }
        for a in db.scalars(select(Agent).order_by(Agent.owner_name.asc(), Agent.name.asc())).all()
    ]

    bootstrap = {
        "initialView": initial_view,
        "appName": settings.app_name,
        "appEnv": settings.app_env,
        "dbBackend": settings.db_backend,
        "dbTarget": settings.db_display_target,
        "dbSize": _db_file_size_label(),
        "columns": [c.value for c in TaskColumn],
        "priorities": [p.value for p in TaskPriority],
        "assigneeTypes": [a.value for a in AssigneeType],
        "agentThemes": AGENT_THEMES,
        "currentUser": UserRead.model_validate(user).model_dump(mode="json"),
        "teamDirectory": team_directory,
        "agents": registered_agents,
        "projects": serialized_projects,
        "activeProjectId": default_project_id,
        "users": admin_users,
        "tasks": serialized_tasks,
    }
    return templates.TemplateResponse(
        request,
        "app.html",
        {
            "app_name": settings.app_name,
            "user": user,
            "theme_image": THEME_IMAGE_MAP.get(user.agent_theme, "/static/img/perlica.png"),
            "bootstrap": bootstrap,
            "db_backend": settings.db_backend,
            "db_target": settings.db_display_target,
        },
    )


@router.get("/setup", response_class=HTMLResponse)
def setup_page(request: Request, db: Session = Depends(get_db)):
    if not _needs_setup(db):
        return RedirectResponse(url="/login", status_code=303)
    return templates.TemplateResponse(
        request,
        "setup.html",
        {
            "app_name": settings.app_name,
            "agent_themes": AGENT_THEMES,
        },
    )


@router.get("/login", response_class=HTMLResponse)
@router.get("/register", response_class=HTMLResponse)
def auth_page(
    request: Request,
    user: User | None = Depends(get_current_user_optional),
    db: Session = Depends(get_db),
):
    if _needs_setup(db):
        return RedirectResponse(url="/setup", status_code=303)
    if user is not None:
        return RedirectResponse(url="/", status_code=303)
    mode = "register" if request.url.path.startswith("/register") else "login"
    return templates.TemplateResponse(
        request,
        "auth.html",
        {
            "app_name": settings.app_name,
            "mode": mode,
            "agent_themes": AGENT_THEMES,
        },
    )


@router.get("/", response_class=HTMLResponse)
@router.get("/board", response_class=HTMLResponse)
def board_view(
    request: Request,
    user: User | None = Depends(get_current_user_optional),
    db: Session = Depends(get_db),
):
    return _render_shell(request, db, user, initial_view="board")


@router.get("/team", response_class=HTMLResponse)
@router.get("/agents", response_class=HTMLResponse)
def team_view(
    request: Request,
    user: User | None = Depends(get_current_user_optional),
    db: Session = Depends(get_db),
):
    return _render_shell(request, db, user, initial_view="team")


@router.get("/draw", response_class=HTMLResponse)
def draw_view(
    request: Request,
    user: User | None = Depends(get_current_user_optional),
    db: Session = Depends(get_db),
):
    return _render_shell(request, db, user, initial_view="draw")


@router.get("/files", response_class=HTMLResponse)
def files_view(
    request: Request,
    user: User | None = Depends(get_current_user_optional),
    db: Session = Depends(get_db),
):
    return _render_shell(request, db, user, initial_view="files")


@router.get("/chat", response_class=HTMLResponse)
def chat_view(
    request: Request,
    user: User | None = Depends(get_current_user_optional),
    db: Session = Depends(get_db),
):
    return _render_shell(request, db, user, initial_view="chat")


@router.get("/voice", response_class=HTMLResponse)
def voice_view(
    request: Request,
    user: User | None = Depends(get_current_user_optional),
    db: Session = Depends(get_db),
):
    return _render_shell(request, db, user, initial_view="voice")


@router.get("/settings", response_class=HTMLResponse)
def settings_view(
    request: Request,
    user: User | None = Depends(get_current_user_optional),
    db: Session = Depends(get_db),
):
    return _render_shell(request, db, user, initial_view="settings")


@router.get("/database", response_class=HTMLResponse)
@router.get("/system", response_class=HTMLResponse)
def database_view(
    request: Request,
    user: User | None = Depends(get_current_user_optional),
    db: Session = Depends(get_db),
):
    return _render_shell(request, db, user, initial_view="database")
