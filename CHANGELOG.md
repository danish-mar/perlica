# Changelog

All notable changes to **Perlica** are documented in this file.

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
