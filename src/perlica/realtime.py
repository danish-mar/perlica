import asyncio
import json
import secrets
from typing import Any

from fastapi import WebSocket

_main_loop: asyncio.AbstractEventLoop | None = None


def set_event_loop(loop: asyncio.AbstractEventLoop) -> None:
    global _main_loop
    _main_loop = loop


class LiveEventHub:
    """Broadcasts lightweight invalidation events to all open browser tabs."""

    def __init__(self) -> None:
        self.clients: dict[str, WebSocket] = {}

    async def connect(self, ws: WebSocket) -> str:
        await ws.accept()
        cid = secrets.token_hex(6)
        self.clients[cid] = ws
        return cid

    def disconnect(self, cid: str) -> None:
        self.clients.pop(cid, None)

    async def _send_all(self, payload: dict[str, Any]) -> None:
        if not self.clients:
            return
        raw = json.dumps(payload)
        dead: list[str] = []
        for cid, ws in list(self.clients.items()):
            try:
                await ws.send_text(raw)
            except Exception:
                dead.append(cid)
        for cid in dead:
            self.clients.pop(cid, None)

    def emit(self, topic: str, project_id: int | None = None) -> None:
        """Safe to call from either sync threadpool endpoints or async handlers."""
        if not self.clients:
            return
        payload: dict[str, Any] = {"type": "event", "topic": topic}
        if project_id is not None:
            payload["project_id"] = project_id
        try:
            running = asyncio.get_running_loop()
            running.create_task(self._send_all(payload))
        except RuntimeError:
            if _main_loop is not None and _main_loop.is_running():
                asyncio.run_coroutine_threadsafe(self._send_all(payload), _main_loop)


events = LiveEventHub()
