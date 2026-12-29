import asyncio
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager

from fastapi import FastAPI, WebSocket, WebSocketDisconnect
from fastapi.staticfiles import StaticFiles
from sqlalchemy import inspect, select, text

from perlica.config import BASE_DIR, settings
from perlica.database import Base, SessionLocal, engine
from perlica.models import UserSession
from perlica.realtime import events, set_event_loop
from perlica.routes import agents, api, auth, chat, draw, files, mcp_http, projects, views, voice
from perlica.security import SESSION_COOKIE_NAME
from perlica.seed import seed_initial_records


def _ensure_compat_columns() -> None:
    """Safely add newly introduced nullable/default columns on existing databases."""
    inspector = inspect(engine)
    tables = set(inspector.get_table_names())
    for tbl in ("kanban_tasks", "draw_elements", "file_folders", "shared_files"):
        if tbl in tables:
            cols = {c["name"] for c in inspector.get_columns(tbl)}
            if "project_id" not in cols:
                with engine.begin() as conn:
                    conn.execute(text(f"ALTER TABLE {tbl} ADD COLUMN project_id INTEGER"))
    if "kanban_tasks" in tables:
        cols = {c["name"] for c in inspector.get_columns("kanban_tasks")}
        if "agent_id" not in cols:
            with engine.begin() as conn:
                conn.execute(text("ALTER TABLE kanban_tasks ADD COLUMN agent_id INTEGER"))
        if "agent_owner_name" not in cols:
            with engine.begin() as conn:
                conn.execute(text("ALTER TABLE kanban_tasks ADD COLUMN agent_owner_name VARCHAR(64)"))
    if "shared_files" in tables:
        cols = {c["name"] for c in inspector.get_columns("shared_files")}
        if "folder_id" not in cols:
            with engine.begin() as conn:
                conn.execute(text("ALTER TABLE shared_files ADD COLUMN folder_id INTEGER"))
    if "file_folders" in tables:
        cols = {c["name"] for c in inspector.get_columns("file_folders")}
        if "is_pinned" not in cols:
            with engine.begin() as conn:
                conn.execute(text("ALTER TABLE file_folders ADD COLUMN is_pinned INTEGER NOT NULL DEFAULT 0"))
    if "chat_messages" in tables:
        cols = {c["name"] for c in inspector.get_columns("chat_messages")}
        if "reply_to_id" not in cols:
            with engine.begin() as conn:
                conn.execute(text("ALTER TABLE chat_messages ADD COLUMN reply_to_id INTEGER"))


@asynccontextmanager
async def lifespan(_app: FastAPI) -> AsyncIterator[None]:
    """Create database tables, apply light column compat checks, and seed starter data."""
    set_event_loop(asyncio.get_running_loop())
    Base.metadata.create_all(bind=engine)
    _ensure_compat_columns()
    with SessionLocal() as db:
        seed_initial_records(db)
    yield


def create_app() -> FastAPI:
    app = FastAPI(
        title=f"{settings.app_name} API",
        description=settings.app_subtitle,
        version="0.2.0",
        lifespan=lifespan,
    )
    app.mount("/static", StaticFiles(directory=str(BASE_DIR / "static")), name="static")
    app.include_router(views.router)
    app.include_router(auth.router)
    app.include_router(api.router)
    app.include_router(projects.router)
    app.include_router(agents.router)
    app.include_router(mcp_http.router)
    app.include_router(chat.router)
    app.include_router(voice.router)
    app.include_router(draw.router)
    app.include_router(files.router)

    @app.websocket("/ws/events")
    async def events_websocket(ws: WebSocket) -> None:
        token = ws.cookies.get(SESSION_COOKIE_NAME)
        if not token:
            await ws.close(code=4401)
            return
        with SessionLocal() as db:
            if db.scalar(select(UserSession).where(UserSession.token == token)) is None:
                await ws.close(code=4401)
                return
        cid = await events.connect(ws)
        try:
            while True:
                await ws.receive_text()
        except WebSocketDisconnect:
            pass
        finally:
            events.disconnect(cid)

    return app


app = create_app()
