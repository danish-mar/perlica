import json
import secrets
from typing import Any

from fastapi import APIRouter, Query, WebSocket, WebSocketDisconnect
from sqlalchemy import select

from perlica.database import SessionLocal
from perlica.models import User, UserSession
from perlica.security import SESSION_COOKIE_NAME

router = APIRouter(tags=["voice"])


class VoiceRoomManager:
    """Room-scoped low-latency binary WebSocket voice relay (1-byte slot header)."""

    def __init__(self) -> None:
        # project_id -> client_id -> (ws, meta)
        self.rooms: dict[int, dict[str, tuple[WebSocket, dict[str, Any]]]] = {}

    def _next_slot(self, room_id: int) -> int:
        room = self.rooms.get(room_id, {})
        used = {int(meta["slot"]) for _ws, meta in room.values()}
        for slot in range(1, 256):
            if slot not in used:
                return slot
        return 0

    def peer_list(self, room_id: int) -> list[dict[str, Any]]:
        room = self.rooms.get(room_id, {})
        return [dict(meta) for _ws, meta in room.values()]

    async def connect(self, room_id: int, ws: WebSocket, user: User) -> tuple[str, dict[str, Any]] | None:
        slot = self._next_slot(room_id)
        if slot == 0:
            return None
        await ws.accept()
        client_id = secrets.token_hex(6)
        count = len(self.rooms.get(room_id, {}))
        # Spread initial positions gently around the stage center (normalized -1..1)
        offsets = [(0.0, 0.0), (-0.42, -0.18), (0.42, -0.18), (-0.36, 0.34), (0.36, 0.34)]
        ox, oy = offsets[count % len(offsets)]
        meta: dict[str, Any] = {
            "client_id": client_id,
            "slot": slot,
            "user_id": user.id,
            "name": user.display_name,
            "agent_theme": user.agent_theme,
            "muted": False,
            "deafened": False,
            "speaking": False,
            "x": ox,
            "y": oy,
        }
        self.rooms.setdefault(room_id, {})[client_id] = (ws, meta)
        return client_id, meta

    def disconnect(self, room_id: int, client_id: str) -> None:
        room = self.rooms.get(room_id)
        if not room:
            return
        room.pop(client_id, None)
        if not room:
            self.rooms.pop(room_id, None)

    def update_meta(self, room_id: int, client_id: str, patch: dict[str, Any]) -> dict[str, Any] | None:
        room = self.rooms.get(room_id)
        if not room or client_id not in room:
            return None
        _ws, meta = room[client_id]
        for key in ("muted", "deafened", "speaking"):
            if key in patch and isinstance(patch[key], bool):
                meta[key] = patch[key]
        if meta["deafened"]:
            meta["muted"] = True
            meta["speaking"] = False
        for coord in ("x", "y"):
            if coord in patch and isinstance(patch[coord], (int, float)):
                meta[coord] = max(-1.0, min(1.0, float(patch[coord])))
        return dict(meta)

    async def broadcast_json(
        self,
        room_id: int,
        payload: dict[str, Any],
        exclude: str | None = None,
    ) -> None:
        room = self.rooms.get(room_id)
        if not room:
            return
        raw = json.dumps(payload)
        dead: list[str] = []
        for cid, (ws, _meta) in list(room.items()):
            if cid == exclude:
                continue
            try:
                await ws.send_text(raw)
            except Exception:
                dead.append(cid)
        for cid in dead:
            room.pop(cid, None)

    async def relay_audio(self, room_id: int, sender_id: str, sender_slot: int, pcm: bytes) -> None:
        room = self.rooms.get(room_id)
        if not room or len(pcm) == 0 or len(pcm) > 16384:
            return
        sender = room.get(sender_id)
        if sender is None or sender[1].get("muted") or sender[1].get("deafened"):
            return
        packet = bytes([sender_slot]) + pcm
        dead: list[str] = []
        for cid, (ws, meta) in list(room.items()):
            if cid == sender_id or meta.get("deafened"):
                continue
            try:
                await ws.send_bytes(packet)
            except Exception:
                dead.append(cid)
        for cid in dead:
            room.pop(cid, None)


voice_manager = VoiceRoomManager()


def _auth_ws_user(ws: WebSocket) -> User | None:
    token = ws.cookies.get(SESSION_COOKIE_NAME)
    if not token:
        return None
    with SessionLocal() as db:
        session = db.scalar(select(UserSession).where(UserSession.token == token))
        if session is None:
            return None
        return db.get(User, session.user_id)


@router.websocket("/ws/voice")
async def voice_websocket(ws: WebSocket, project_id: int = Query(default=1)) -> None:
    user = _auth_ws_user(ws)
    if user is None:
        await ws.close(code=4401)
        return

    joined = await voice_manager.connect(project_id, ws, user)
    if joined is None:
        await ws.close(code=4408)
        return
    client_id, meta = joined
    slot = int(meta["slot"])

    try:
        await ws.send_text(
            json.dumps(
                {
                    "type": "init",
                    "client_id": client_id,
                    "slot": slot,
                    "peers": voice_manager.peer_list(project_id),
                }
            )
        )
        await voice_manager.broadcast_json(
            project_id,
            {"type": "peers", "peers": voice_manager.peer_list(project_id)},
            exclude=client_id,
        )

        while True:
            message = await ws.receive()
            if message["type"] == "websocket.disconnect":
                break
            if message.get("bytes") is not None:
                await voice_manager.relay_audio(project_id, client_id, slot, message["bytes"])
            elif message.get("text") is not None:
                try:
                    data = json.loads(message["text"])
                except json.JSONDecodeError:
                    continue
                if data.get("type") == "state":
                    updated = voice_manager.update_meta(project_id, client_id, data)
                    if updated is not None:
                        await voice_manager.broadcast_json(
                            project_id,
                            {"type": "peer_update", "peer": updated},
                        )
                elif data.get("type") == "ping":
                    await ws.send_text(json.dumps({"type": "pong", "t": data.get("t", 0)}))
    except WebSocketDisconnect:
        pass
    finally:
        voice_manager.disconnect(project_id, client_id)
        await voice_manager.broadcast_json(
            project_id,
            {"type": "peers", "peers": voice_manager.peer_list(project_id)},
        )
