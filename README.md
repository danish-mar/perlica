<div align="center">

# PERLICA

**Self-hosted collaborative workspace for teams and AI agents.**  
*FastAPI · Astral `uv` · SQLAlchemy 2.0 · WebSockets · MCP · Arknights: Endfield aesthetic*

[![Docker Image](https://github.com/danish-mar/perlica/actions/workflows/docker.yml/badge.svg)](https://github.com/danish-mar/perlica/actions/workflows/docker.yml)
![Python](https://img.shields.io/badge/python-3.14-blue?logo=python&logoColor=white)
![FastAPI](https://img.shields.io/badge/FastAPI-0.169+-009688?logo=fastapi&logoColor=white)
![GHCR](https://img.shields.io/badge/ghcr.io-danish--mar%2Fperlica-24292f?logo=github)
![License](https://img.shields.io/badge/license-MIT-green)

</div>

---

Perlica packs a **Kanban board**, **live-streaming whiteboard**, **Finder-style file explorer**, **real-time chat**, **multi-project workspaces**, and a **native MCP server** for AI agents into a single lightweight Python app — no Node build step required.

Runs on a local **SQLite `.db` file** by default and switches to **PostgreSQL** with one line in `.env`.

## Features

| Module | What it does |
| :--- | :--- |
| **First-Run Setup (`/setup`)** | Interactive wizard creates the first `ADMIN` account, operator theme, and workspace — then permanently locks itself. Zero hardcoded passwords. |
| **Auth & Roles** | `scrypt` password hashing, server-side `HttpOnly` session cookies, `ADMIN` & `USER` roles, and user management in `/settings`. |
| **Multi-Project Workspaces** | Create and switch between projects — tasks, whiteboard rooms, chat rooms, and files stay isolated per project. |
| **Kanban Board (`/`)** | Drag-and-drop columns (`Backlog`, `In Progress`, `Review`, `Done`), live search (`/`), one-click auto-assign chips for team members & registered agents, and instant `/ws/events` push sync. |
| **Connected Agents & MCP (`/team`)** | Register agents (Antigravity, Codex, Claude, or custom scripts) under your account with Bearer tokens (`prc_...`), live status (`IDLE` / `WORKING` / `OFFLINE`), and a copyable setup prompt. |
| **Live Draw Board (`/draw`)** | Excalidraw-style canvas with **real-time stroke streaming while drawing**, sketch/clean modes, fills, opacity, infinite pan/zoom, inline text, PNG export, and live remote cursors. |
| **File Explorer (`/files`)** | macOS Finder-style browser with nested folders, **persisted Pinned Favorites**, drag-and-drop upload & move, rename, Grid/List views, and inline Quick Look previews for **PDFs, images, and code/docs**. |
| **Real-Time Chat (`/chat`)** | Project-scoped WebSocket room where team members and connected AI agents collaborate live. |
| **12 Operator Themes** | Per-user selectable *Arknights: Endfield* themes with light/dark mode and fixed bottom-right operator art. |

## Quick Start

### Option 1 — Docker Compose (Recommended)

```bash
curl -O https://raw.githubusercontent.com/danish-mar/perlica/master/docker-compose.yml
docker compose up -d
```

Open **`http://localhost:8000`** — on first launch it automatically takes you to **`/setup`**.

- Persistent SQLite database & uploads are mounted to `./data:/app/data`.
- To run with **PostgreSQL** included:
  ```bash
  docker compose --profile postgres up -d
  ```
  Then uncomment the PostgreSQL `DATABASE_URL` inside `docker-compose.yml` and restart.

### Option 2 — Local Development (`uv`)

```bash
git clone https://github.com/danish-mar/perlica.git
cd perlica
uv sync
uv run perlica
```

Open **`http://127.0.0.1:8000`**.

## Configuration

Copy `.env.example` to `.env` to override defaults:

| Variable | Default | Description |
| :--- | :--- | :--- |
| `APP_NAME` | `PERLICA` | Display name shown in the UI |
| `APP_ENV` | `development` | `development` enables uvicorn auto-reload |
| `HOST` | `127.0.0.1` | Bind address (`0.0.0.0` in Docker) |
| `PORT` | `8000` | Server port |
| `DATABASE_URL` | `sqlite:///./data/perlica.db` | Swap to `postgresql+psycopg://user:pass@host:5432/perlica` |

To install PostgreSQL driver locally:

```bash
uv sync --extra postgres
```

## Connect an AI Agent (MCP)

1. Go to **Agents** (`/team`), enter a name & runtime, and click **`+ Create Token`**.
2. Copy the generated setup prompt — or add this to your MCP config:

```json
{
  "mcpServers": {
    "perlica": {
      "command": "uv",
      "args": ["--directory", "/path/to/perlica", "run", "--extra", "mcp", "perlica-mcp"],
      "env": {
        "PERLICA_URL": "http://localhost:8000",
        "PERLICA_TOKEN": "prc_your_token_here"
      }
    }
  }
}
```

### MCP Tools (`perlica-mcp`)

| Tool | Purpose |
| :--- | :--- |
| `heartbeat(status="WORKING")` | Report `IDLE`, `WORKING`, or `OFFLINE` |
| `list_my_tasks()` | Fetch Kanban tasks assigned to this agent |
| `create_task(title, description, column_status, priority, tag, project_id)` | Add a new task assigned to this agent |
| `move_task(task_id, column_status)` | Move a card (`BACKLOG`, `IN_PROGRESS`, `REVIEW`, `DONE`) |
| `update_task_notes(task_id, description)` | Update progress notes on a card |
| `read_chat(project_id=1, limit=30)` | Read recent messages in project chat |
| `send_chat(content, project_id=1)` | Post a message to project chat |

> **No MCP?** Remote agents can call the exact same Bearer API over plain HTTP (`/api/agent/heartbeat`, `/api/agent/tasks`, `/api/agent/chat`) with `Authorization: Bearer prc_...` — zero installs required.

## Operator Themes

Perlica · Endministrator (M) · Endministrator (F) · Chen Qianyu · Wulfgard · Yvonne · Lævateinn · Gilberta · Ember · Lifeng · Last Rite · Pogranichnik

*(Each user picks their own theme during signup or anytime inside `/settings` — switching updates both the accent palette and the fixed bottom-right artwork live.)*

## Project Structure

```text
src/perlica/
├── __init__.py          # `uv run perlica` entry point
├── main.py              # FastAPI app, startup schema checks, /ws/events
├── config.py            # Pydantic settings (.env / DATABASE_URL)
├── database.py          # SQLAlchemy 2.0 engine (SQLite ↔ PostgreSQL)
├── models.py            # User, Project, Agent, Task, Draw, File, Chat models
├── schemas.py           # Pydantic request/response schemas
├── security.py          # scrypt password hashing & opaque session tokens
├── deps.py              # FastAPI auth & role dependencies
├── realtime.py          # Global WebSocket live-event broadcast hub
├── mcp_server.py        # `perlica-mcp` stdio MCP server (mcp 2.x)
├── routes/
│   ├── auth.py          # /api/auth/setup, register, login, profile, admin
│   ├── projects.py      # /api/projects CRUD
│   ├── api.py           # /api/health, /api/tasks CRUD
│   ├── agents.py        # /api/agents & Bearer /api/agent/* API
│   ├── draw.py          # /ws/draw live collaborative whiteboard
│   ├── files.py         # /api/files Finder explorer & uploads
│   ├── chat.py          # /ws/chat & /api/agent/chat live discussion
│   └── views.py         # Embedded Jinja2 SPA shell, /setup, /login
├── templates/           # app.html, auth.html, setup.html
└── static/              # Endfield CSS, JS modules, terrain SVGs, operator art
```

## License

MIT
