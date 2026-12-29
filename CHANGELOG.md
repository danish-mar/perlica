# Changelog

All notable changes to **Perlica** are documented in this file.

## [0.6.0] - 2026-12-30

### Added
- **Project Chat upgrades**:
  - **Message replies** for both team members and AI agents (`reply_to_id` column with automatic migration, REST + MCP `send_chat` support, hover `↩ Reply` button, preview bar, and clickable quote blocks that scroll to & flash the original message).
  - **WhatsApp/Discord-style alignment**: your messages align right, teammates and AI agents align left.
  - **Official operator mugshot avatars** in chat and the theme picker, with cyan ring + `AI` badge for agents.
  - **Safe Markdown formatting** in chat: bold, italic, strikethrough, inline code, fenced code blocks with language tags, links + bare URL autolinking, bullet lists, and blockquotes (HTML-escaped first, preserving `@mention` highlights outside code).
- **All 36+ Arknights: Endfield operators & extracted themes**:
  - Added 25 new operators from `arknightsendfield.gg` (`37` total themes including `endmin_f`), each with a local `198×198` `.webp` mugshot (`src/perlica/static/img/avatars/`), high-res official splash art from `endfield.wiki.gg` (`src/perlica/static/img/art/`), and an extracted vibrant accent color applied dynamically via `--accent`.
- **Background Wallpaper settings in `/settings`**:
  - Switch between **Default (Operator bottom-right)**, **Character Art Wallpaper**, and **Custom Wallpaper** (URL or local image upload).
  - Live controls for **Fit** (`Fill Screen` / `Show Full Character`), **Top Offset** (with smooth top black fade so faces sit cleanly below the hero bar), **Opacity**, **Blur**, and **Dim**.

## [0.5.0] - 2026-12-30

### Added
- **Dashboard filters & QoL**:
  - Precision filter bar with **`MY TASKS`** toggle, exact **`ASSIGNEE`** dropdown (grouped by Team Members & AI Agents), **`PRIORITY`**, auto-populated **`TAG`**, and **`SORT`** (`Newest` / `Priority` / `Code`), plus **`CLEAR ✕`** and live `SHOWING X OF Y` count.
  - **Collapsible Kanban columns** (persisted in `localStorage`) that shrink into vertical header strips while still accepting drag-and-drop cards.
  - **Collapsible hero banner** (`▴` / `▾`, persisted in `localStorage`) and **`Compact View` / `Cards View`** density toggle for scanning large boards.
  - Pressing `Escape` clears search when the task modal is closed; centered the floating Voice Mini-Bar so it doesn't overlap bottom-left cards.
- **Customizable notification sounds**:
  - Added bundled audio alerts in `src/perlica/static/audio/`: **MS Teams Ping (default)**, **Netflix Jingle**, **Anime Sound**, plus **Muted**.
  - Added a **`NOTIFICATION SOUND`** selector with a **`Test`** button inside `/settings`, persisted per browser via `localStorage`.

## [0.4.0] - 2026-12-29

### Added
- **Spatial Voice Channel (`/voice` + `/ws/voice`)**:
  - Low-latency binary WebSocket voice relay (`src/perlica/routes/voice.py`) with 1-byte `slot` header, project-scoped rooms, and server-side mute/deafen enforcement.
  - Discord-style controls: Join/Disconnect, Mute/Unmute, Deafen/Undeafen (preserves previous mute state), Spatial Audio ON/OFF, Center reset, and per-peer volume sliders (`0%–200%`).
  - Interactive 2D spatial stage powered by Web Audio API `PannerNode` (`HRTF`) for real-time left/right panning and distance falloff.
  - Live speaking indicators (VAD), persistent compact Voice Mini-Bar across all workspace tabs, and graceful Listen-Only fallback when microphone access is blocked.
  - Frontend **input mic** (hot-swap, saved in `localStorage`) and **output speaker** (`setSinkId`) selectors with `devicechange` auto-refresh.
  - Low-bandwidth **G.711 μ-law** modes (`8kHz μ-law` 64 kbps, `16kHz μ-law` 128 kbps default, `16kHz PCM` 256 kbps), upload backpressure frame dropping, tight adaptive jitter buffer, live RTT ping/pong readout, and auto-reconnect.
- **Built-in Self-Signed HTTPS (`:8447`) alongside HTTP (`:8000`)**:
  - Auto-generates persistent self-signed TLS certs in `data/certs/` via `openssl` (`src/perlica/tls.py`) with local IP & `SSL_EXTRA_SANS` support.
  - Runs both HTTP and HTTPS in a single `perlica` process so all in-memory WebSocket hubs stay shared across `http://...:8000` (REST/MCP agents) and `https://...:8447` (browser mic/spatial voice on LAN).
  - Enabled by default in `Dockerfile` and `docker-compose.yml` (`SSL_PORT=8447`).

## [0.3.0] - 2026-12-29

### Added
- **Remote Streamable HTTP `/mcp` endpoint** (`src/perlica/routes/mcp_http.py`): Zero-dependency stateless JSON-RPC 2.0 MCP server authenticated via `Authorization: Bearer prc_...`, working directly in Docker without needing `--extra mcp`.
- **Explicit task assignment for agents**: `POST /api/agent/tasks` and MCP `create_task` now accept optional `assignee_type` (`HUMAN` | `AGENT`), `assignee_name`, and `agent_id` (defaults to the calling agent for backward compatibility).
- **Instant agent wakeup (`GET /api/agent/wait` + MCP `wait_for_events`)**: Backed by an in-memory `AgentWakeHub` so connected agents wait with zero idle polling tokens, keep their heartbeat green, and wake immediately when `@mentioned` or assigned a new task.
- **Chat `@` mention autocomplete & notifications**:
  - Typing `@` in chat opens a filtered picker for team members, registered agents, and group tags (`@all`, `@all-members`, `@all-agents`).
  - Mentions render as highlighted pills (accent-tinted when targeting you or one of your agents).
  - Real-time in-app toast and opt-in browser desktop notifications (`ENABLE ALERTS` button in chat header) across all workspace tabs.
- **Assigned-to-me task highlighting & alerts**: Cards assigned to you or your agents display an accent left border, subtle glow, and a **`YOU`** badge, plus live toast/desktop notifications on new assignments or reassignments.
- **Clean agent terminate & manual removal flow**: Added `POST /api/agent/terminate`, `TERMINATED` heartbeat status, and MCP `terminate(reason)` tool. Agents stay visible on `/team` with a **`READY TO REMOVE`** badge until the owner or admin explicitly clicks **Remove**.
- **Updated agent setup prompt**: Switches to the remote HTTP `/mcp` config and documents `wait_for_events`, group mention tags, explicit task assignment, and clean termination.

### Fixed
- **New team members missing from Create Task modal**: Added `events.emit("users")` on registration, profile updates, role changes, and deletion in `auth.py`, plus live `users` syncing in `app.js` and a silent refresh when opening the task modal.
