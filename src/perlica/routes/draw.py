import json
import secrets
from typing import Any

from fastapi import APIRouter, Depends, Query, WebSocket, WebSocketDisconnect
from sqlalchemy import delete, select
from sqlalchemy.orm import Session

from perlica.database import SessionLocal, get_db
from perlica.deps import require_user
from perlica.models import BoardElement, User, UserSession
from perlica.security import SESSION_COOKIE_NAME

router = APIRouter(tags=["draw"])

ALLOWED_KINDS = {"pen", "rect", "diamond", "ellipse", "line", "arrow", "text"}


class DrawConnectionManager:
    """Room-scoped WebSocket broadcast hub (one room per project_id)."""

    def __init__(self) -> None:
        self.rooms: dict[int, dict[str, tuple[WebSocket, dict[str, Any]]]] = {}

    def peer_list(self, room_id: int) -> list[dict[str, Any]]:
        return [meta for _ws, meta in self.rooms.get(room_id, {}).values()]

    async def connect(self, room_id: int, ws: WebSocket, meta: dict[str, Any]) -> str:
        await ws.accept()
        client_id = secrets.token_hex(6)
        self.rooms.setdefault(room_id, {})[client_id] = (ws, {**meta, "client_id": client_id})
        return client_id

    def disconnect(self, room_id: int, client_id: str) -> None:
        room = self.rooms.get(room_id)
        if not room:
            return
        room.pop(client_id, None)
        if not room:
            self.rooms.pop(room_id, None)

    async def broadcast(self, room_id: int, payload: dict[str, Any], exclude: str | None = None) -> None:
        room = self.rooms.get(room_id)
        if not room:
            return
        dead: list[str] = []
        message = json.dumps(payload)
        for cid, (ws, _meta) in list(room.items()):
            if cid == exclude:
                continue
            try:
                await ws.send_text(message)
            except Exception:
                dead.append(cid)
        for cid in dead:
            room.pop(cid, None)


manager = DrawConnectionManager()


def _serialize_element(row: BoardElement) -> dict[str, Any]:
    data = json.loads(row.data_json)
    data["id"] = row.id
    data["kind"] = row.kind
    data["author"] = row.author_name
    return data


def _load_elements(project_id: int) -> list[dict[str, Any]]:
    with SessionLocal() as db:
        rows = db.scalars(
            select(BoardElement)
            .where(BoardElement.project_id == project_id)
            .order_by(BoardElement.created_at.asc())
        ).all()
        return [_serialize_element(r) for r in rows]


def _save_element(project_id: int, element: dict[str, Any], user: User) -> dict[str, Any] | None:
    el_id = str(element.get("id", "")).strip()[:64]
    kind = str(element.get("kind", "")).strip().lower()
    if not el_id or kind not in ALLOWED_KINDS:
        return None
    raw_json = json.dumps(element)
    if len(raw_json) > 200_000:
        return None
    with SessionLocal() as db:
        existing = db.get(BoardElement, el_id)
        if existing is None:
            row = BoardElement(
                id=el_id,
                kind=kind,
                data_json=raw_json,
                author_id=user.id,
                author_name=user.display_name,
                project_id=project_id,
            )
            db.add(row)
        else:
            existing.kind = kind
            existing.data_json = raw_json
        db.commit()
    return {**element, "id": el_id, "kind": kind, "author": user.display_name}


def _delete_element(el_id: str) -> None:
    with SessionLocal() as db:
        row = db.get(BoardElement, el_id)
        if row is not None:
            db.delete(row)
            db.commit()


def _clear_elements(project_id: int) -> None:
    with SessionLocal() as db:
        db.execute(delete(BoardElement).where(BoardElement.project_id == project_id))
        db.commit()


def _auth_ws_user(ws: WebSocket) -> User | None:
    token = ws.cookies.get(SESSION_COOKIE_NAME)
    if not token:
        return None
    with SessionLocal() as db:
        session = db.scalar(select(UserSession).where(UserSession.token == token))
        if session is None:
            return None
        return db.get(User, session.user_id)


@router.get("/api/draw/elements")
def list_draw_elements(
    project_id: int = Query(...),
    _user: User = Depends(require_user),
    db: Session = Depends(get_db),
) -> list[dict[str, Any]]:
    rows = db.scalars(
        select(BoardElement)
        .where(BoardElement.project_id == project_id)
        .order_by(BoardElement.created_at.asc())
    ).all()
    return [_serialize_element(r) for r in rows]


@router.websocket("/ws/draw")
async def draw_websocket(ws: WebSocket, project_id: int = Query(default=1)) -> None:
    user = _auth_ws_user(ws)
    if user is None:
        await ws.close(code=4401)
        return

    meta = {
        "user_id": user.id,
        "name": user.display_name,
        "agent_theme": user.agent_theme,
    }
    client_id = await manager.connect(project_id, ws, meta)

    try:
        await ws.send_text(
            json.dumps(
                {
                    "type": "init",
                    "client_id": client_id,
                    "elements": _load_elements(project_id),
                    "peers": manager.peer_list(project_id),
                }
            )
        )
        await manager.broadcast(
            project_id,
            {"type": "presence", "peers": manager.peer_list(project_id)},
            exclude=client_id,
        )

        while True:
            raw = await ws.receive_text()
            try:
                msg = json.loads(raw)
            except json.JSONDecodeError:
                continue

            event_type = msg.get("type")
            if event_type == "live_element" and isinstance(msg.get("element"), dict):
                await manager.broadcast(
                    project_id,
                    {"type": "live_element", "client_id": client_id, "element": msg["element"]},
                    exclude=client_id,
                )
            elif event_type == "add_element" and isinstance(msg.get("element"), dict):
                saved = _save_element(project_id, msg["element"], user)
                if saved is not None:
                    await manager.broadcast(
                        project_id,
                        {"type": "add_element", "client_id": client_id, "element": saved},
                        exclude=client_id,
                    )
            elif event_type == "delete_element":
                el_id = str(msg.get("id", "")).strip()
                if el_id:
                    _delete_element(el_id)
                    await manager.broadcast(
                        project_id,
                        {"type": "delete_element", "id": el_id},
                        exclude=client_id,
                    )
            elif event_type == "clear_board":
                _clear_elements(project_id)
                await manager.broadcast(project_id, {"type": "clear_board"}, exclude=client_id)
            elif event_type == "cursor":
                x = msg.get("x")
                y = msg.get("y")
                color = str(msg.get("color", "#fffa00"))[:16]
                if isinstance(x, (int, float)) and isinstance(y, (int, float)):
                    await manager.broadcast(
                        project_id,
                        {
                            "type": "cursor",
                            "client_id": client_id,
                            "name": user.display_name,
                            "color": color,
                            "x": x,
                            "y": y,
                        },
                        exclude=client_id,
                    )
    except WebSocketDisconnect:
        pass
    finally:
        manager.disconnect(project_id, client_id)
        await manager.broadcast(project_id, {"type": "presence", "peers": manager.peer_list(project_id)})
