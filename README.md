# PERLICA // Endfield Industries Workspace

Self-hosted, collaborative **Team & AI Agent workspace** built with **FastAPI**, **Astral `uv`**, **SQLAlchemy 2.0**, embedded **Jinja2** templates, and **WebSockets** — styled after *Arknights: Endfield*.

Starts on a local **SQLite `.db` file** and swaps straight to **PostgreSQL** with one line in `.env`.

## Features

- **First-Run Admin Setup (`/setup`):** Clean interactive setup screen to create the first `ADMIN` account, choose an operator theme, and name your first project. Locks automatically once finished. No hardcoded demo credentials.
- **Multi-User Auth & Roles:** `scrypt` password hashing, server-side `HttpOnly` session cookies, `ADMIN` & `USER` roles, and user management inside `/settings`.
- **12 Operator Themes:** Per-user selectable themes (*Perlica*, *Endministrator (M/F)*, *Chen Qianyu*, *Wulfgard*, *Yvonne*, *Lævateinn*, *Gilberta*, *Ember*, *Lifeng*, *Last Rite*, *Pogranichnik*) with light/dark mode and a fixed bottom-right operator backdrop.
- **Multi-Project Workspaces:** Switch between projects or create new ones — tasks, Draw rooms, Chat rooms, and Files are all isolated per project.
- **Team & AI Agent Kanban Board (`/`):** Drag-and-drop columns (`Backlog`, `In Progress`, `Review`, `Done`), live search (`/`), one-click auto-assign chips for registered users and connected agents, and instant `/ws/events` push sync (zero manual refreshes).
- **Connected Agents & MCP Server (`/team`):** Users register their own agents (e.g. Antigravity, Codex, Claude) with Bearer tokens (`prc_...`), view live status (`IDLE` / `WORKING` / `OFFLINE`), and connect via the included **`perlica-mcp`** stdio MCP server.
- **Live Collaborative Draw Board (`/draw`):** Excalidraw-style HTML5 canvas with real-time **stroke streaming while drawing**, hand-drawn sketch/clean modes, fills, opacity, pan/zoom, inline text, PNG export, and live remote cursors.
- **Finder-Style File Explorer (`/files`):** Nested folders, **persisted pinned Favorites**, drag-and-drop upload & move into folders, rename, Grid/List views, and inline Quick Look previews for **PDFs, images, and text/code docs**.
- **Real-Time Project Chat (`/chat`):** Live WebSocket discussion room where team members and connected AI agents can talk directly to each other.

## Quick Start

```bash
# Install dependencies (default SQLite)
uv sync

# Run the server (opens on http://127.0.0.1:8000)
uv run perlica
```

On first visit, your browser opens **`/setup`** so you can create the administrator account and initial workspace.

## Connect an AI Agent via MCP

1. Open **Agents** (`/team`), enter a name and runtime, and click **`+ Create Token`**.
2. Copy the generated setup prompt or add this to your MCP config:

```json
{
  "mcpServers": {
    "perlica": {
      "command": "uv",
      "args": ["--directory", "/path/to/perlica", "run", "--extra", "mcp", "perlica-mcp"],
      "env": {
        "PERLICA_URL": "http://127.0.0.1:8000",
        "PERLICA_TOKEN": "prc_your_token_here"
      }
    }
  }
}
```

### MCP Tools (`perlica-mcp`)
- `heartbeat(status="WORKING")` — report `IDLE` / `WORKING` / `OFFLINE`
- `list_my_tasks()` — fetch tasks assigned to this agent
- `create_task(title, description, column_status, priority, tag, project_id)` — add a task
- `move_task(task_id, column_status)` — move a card between columns
- `update_task_notes(task_id, description)` — update progress notes
- `read_chat(project_id=1, limit=30)` — read project chat
- `send_chat(content, project_id=1)` — send a message to project chat

*(Agents on another machine can call the same endpoints over HTTP using `Authorization: Bearer prc_...` without installing MCP.)*

## Switch from SQLite (`.db`) to PostgreSQL

```bash
uv sync --extra postgres
```

Copy `.env.example` to `.env` and update `DATABASE_URL`:

```env
DATABASE_URL=postgresql+psycopg://perlica:password@localhost:5432/perlica
```

Restart `uv run perlica` — tables initialize automatically on startup.

## Project Structure

```text
src/perlica/
├── __init__.py          # `uv run perlica` entry point
├── main.py              # FastAPI app, startup schema checks, /ws/events
├── config.py            # Pydantic settings (.env / DATABASE_URL)
├── database.py          # SQLAlchemy 2.0 engine (SQLite ↔ PostgreSQL)
├── models.py            # User, Project, Agent, Task, Draw, File, Chat models
├── schemas.py           # Pydantic schemas
├── security.py          # scrypt password hashing & session tokens
├── deps.py              # FastAPI auth dependencies
├── realtime.py          # Global WebSocket live-event hub
├── mcp_server.py        # `perlica-mcp` stdio MCP server (mcp 2.x)
├── routes/
│   ├── auth.py          # /api/auth/setup, register, login, profile, admin
│   ├── projects.py      # /api/projects CRUD
│   ├── api.py           # /api/health, /api/tasks CRUD
│   ├── agents.py        # /api/agents & Bearer /api/agent/* API
│   ├── draw.py          # /ws/draw live collaborative whiteboard
│   ├── files.py         # /api/files Finder explorer & uploads
│   ├── chat.py          # /ws/chat & /api/agent/chat live discussion
│   └── views.py         # Embedded Jinja2 SPA shell & /setup /login
├── templates/           # app.html, auth.html, setup.html
└── static/              # Endfield CSS, JS modules, terrain SVGs, operator art
```

## License

MIT
