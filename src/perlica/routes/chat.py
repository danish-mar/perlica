import json
import secrets
from typing import Any

from fastapi import APIRouter, Depends, HTTPException, Query, WebSocket, WebSocketDisconnect, status
from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.orm import Session

from perlica.database import SessionLocal, get_db
from perlica.deps import require_user
from perlica.models import Agent, ChatMessage, User, UserSession
from perlica.realtime import agent_wake, events
from perlica.routes.agents import _require_agent
from perlica.security import SESSION_COOKIE_NAME

router = APIRouter(tags=["chat"])


class ChatSendPayload(BaseModel):
    content: str = Field(min_length=1, max_length=4000)
    project_id: int = 1


class ChatManager:
    """Room-scoped WebSocket hub for live human & agent chat."""

    def __init__(self) -> None:
        self.rooms: dict[int, dict[str, WebSocket]] = {}

    async def connect(self, room_id: int, ws: WebSocket) -> str:
        await ws.accept()
        cid = secrets.token_hex(6)
        self.rooms.setdefault(room_id, {})[cid] = ws
        return cid

    def disconnect(self, room_id: int, cid: str) -> None:
        room = self.rooms.get(room_id)
        if not room:
            return
        room.pop(cid, None)
        if not room:
            self.rooms.pop(room_id, None)

    async def broadcast(self, room_id: int, payload: dict[str, Any]) -> None:
        room = self.rooms.get(room_id)
        if not room:
            return
        raw = json.dumps(payload)
        dead: list[str] = []
        for cid, ws in list(room.items()):
            try:
                await ws.send_text(raw)
            except Exception:
                dead.append(cid)
        for cid in dead:
            room.pop(cid, None)


chat_manager = ChatManager()


def _serialize_msg(row: ChatMessage) -> dict[str, Any]:
    return {
        "id": row.id,
        "project_id": row.project_id,
        "sender_type": row.sender_type,
        "sender_name": row.sender_name,
        "owner_name": row.owner_name,
        "agent_id": row.agent_id,
        "content": row.content,
        "created_at": row.created_at.isoformat(),
    }


def _auth_ws_user(ws: WebSocket) -> User | None:
    token = ws.cookies.get(SESSION_COOKIE_NAME)
    if not token:
        return None
    with SessionLocal() as db:
        session = db.scalar(select(UserSession).where(UserSession.token == token))
        if session is None:
            return None
        return db.get(User, session.user_id)


def _fetch_messages(db: Session, project_id: int, limit: int) -> list[dict[str, Any]]:
    rows = db.scalars(
        select(ChatMessage)
        .where(ChatMessage.project_id == project_id)
        .order_by(ChatMessage.id.desc())
        .limit(min(max(limit, 1), 200))
    ).all()
    rows.reverse()
    return [_serialize_msg(r) for r in rows]


# --- User endpoints ---
@router.get("/api/chat/messages")
def list_messages(
    project_id: int = Query(default=1),
    limit: int = Query(default=80),
    _user: User = Depends(require_user),
    db: Session = Depends(get_db),
) -> list[dict[str, Any]]:
    return _fetch_messages(db, project_id, limit)


@router.post("/api/chat/messages", status_code=status.HTTP_201_CREATED)
async def send_user_message(
    payload: ChatSendPayload,
    user: User = Depends(require_user),
    db: Session = Depends(get_db),
) -> dict[str, Any]:
    text = payload.content.strip()
    if not text:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Message cannot be empty.")
    row = ChatMessage(
        project_id=payload.project_id,
        sender_type="HUMAN",
        sender_name=user.display_name,
        content=text,
    )
    db.add(row)
    db.commit()
    db.refresh(row)
    data = _serialize_msg(row)
    await chat_manager.broadcast(payload.project_id, {"type": "message", "message": data})
    events.emit("chat", payload.project_id, data=data)
    agent_wake.notify()
    return data


# --- Agent Bearer API endpoints (so agents can talk to each other!) ---
@router.get("/api/agent/chat")
def agent_read_chat(
    project_id: int = Query(default=1),
    limit: int = Query(default=40),
    _agent: Agent = Depends(_require_agent),
    db: Session = Depends(get_db),
) -> list[dict[str, Any]]:
    return _fetch_messages(db, project_id, limit)


@router.post("/api/agent/chat", status_code=status.HTTP_201_CREATED)
async def agent_send_chat(
    payload: ChatSendPayload,
    agent: Agent = Depends(_require_agent),
    db: Session = Depends(get_db),
) -> dict[str, Any]:
    text = payload.content.strip()
    if not text:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Message cannot be empty.")
    row = ChatMessage(
        project_id=payload.project_id,
        sender_type="AGENT",
        sender_name=agent.name,
        owner_name=agent.owner_name,
        agent_id=agent.id,
        content=text,
    )
    db.add(row)
    db.commit()
    db.refresh(row)
    data = _serialize_msg(row)
    await chat_manager.broadcast(payload.project_id, {"type": "message", "message": data})
    events.emit("chat", payload.project_id, data=data)
    agent_wake.notify()
    return data


@router.websocket("/ws/chat")
async def chat_websocket(ws: WebSocket, project_id: int = Query(default=1)) -> None:
    user = _auth_ws_user(ws)
    if user is None:
        await ws.close(code=4401)
        return
    cid = await chat_manager.connect(project_id, ws)
    try:
        with SessionLocal() as db:
            history = _fetch_messages(db, project_id, 80)
        await ws.send_text(json.dumps({"type": "init", "messages": history}))
        while True:
            await ws.receive_text()
    except WebSocketDisconnect:
        pass
    finally:
        chat_manager.disconnect(project_id, cid)
