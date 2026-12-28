from fastapi import APIRouter, Depends, HTTPException, Request, Response, status
from pydantic import BaseModel, Field
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from perlica.database import get_db
from perlica.deps import require_admin, require_user
from perlica.models import AgentTheme, Project, User, UserRole, UserSession
from perlica.realtime import events
from perlica.schemas import (
    AdminRoleUpdate,
    LoginRequest,
    ProfileUpdateRequest,
    RegisterRequest,
    UserRead,
)
from perlica.security import (
    SESSION_COOKIE_NAME,
    generate_session_token,
    hash_password,
    verify_password,
)

router = APIRouter(prefix="/api", tags=["auth"])


def _set_session_cookie(response: Response, db: Session, user_id: int) -> None:
    token = generate_session_token()
    db.add(UserSession(token=token, user_id=user_id))
    db.commit()
    response.set_cookie(
        key=SESSION_COOKIE_NAME,
        value=token,
        httponly=True,
        samesite="lax",
        max_age=60 * 60 * 24 * 14,
    )


class InitialSetupRequest(BaseModel):
    username: str = Field(min_length=3, max_length=40, pattern=r"^[a-zA-Z0-9_.-]+$")
    display_name: str = Field(min_length=1, max_length=64)
    password: str = Field(min_length=6, max_length=128)
    agent_theme: AgentTheme = AgentTheme.PERLICA
    project_name: str = Field(default="Main Workspace", min_length=2, max_length=120)
    project_code: str = Field(default="CORE", min_length=1, max_length=16)


@router.post("/auth/setup", response_model=UserRead, status_code=status.HTTP_201_CREATED)
def initial_setup(payload: InitialSetupRequest, response: Response, db: Session = Depends(get_db)) -> User:
    """Create the initial ADMIN account and first project. Locked once any user exists."""
    user_count = db.scalar(select(func.count(User.id))) or 0
    if user_count > 0:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Initial setup has already been completed.",
        )

    admin = User(
        username=payload.username.strip().lower(),
        display_name=payload.display_name.strip(),
        password_hash=hash_password(payload.password),
        role=UserRole.ADMIN.value,
        agent_theme=payload.agent_theme.value,
    )
    db.add(admin)
    db.flush()

    project = Project(
        name=payload.project_name.strip(),
        code=payload.project_code.strip().upper()[:16] or "CORE",
        description="Initial workspace created during setup.",
        owner_id=admin.id,
        owner_name=admin.display_name,
    )
    db.add(project)
    db.commit()
    db.refresh(admin)
    _set_session_cookie(response, db, admin.id)
    return admin


@router.post("/auth/register", response_model=UserRead, status_code=status.HTTP_201_CREATED)
def register(payload: RegisterRequest, response: Response, db: Session = Depends(get_db)) -> User:
    username = payload.username.strip().lower()
    existing = db.scalar(select(User).where(User.username == username))
    if existing is not None:
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail="Username is already taken.")

    user = User(
        username=username,
        display_name=payload.display_name.strip(),
        password_hash=hash_password(payload.password),
        role=UserRole.USER.value,
        agent_theme=payload.agent_theme.value,
    )
    db.add(user)
    db.commit()
    db.refresh(user)
    events.emit("users")
    _set_session_cookie(response, db, user.id)
    return user


@router.post("/auth/login", response_model=UserRead)
def login(payload: LoginRequest, response: Response, db: Session = Depends(get_db)) -> User:
    username = payload.username.strip().lower()
    user = db.scalar(select(User).where(User.username == username))
    if user is None or not verify_password(payload.password, user.password_hash):
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Wrong username or password.")

    _set_session_cookie(response, db, user.id)
    return user


@router.post("/auth/logout", status_code=status.HTTP_204_NO_CONTENT)
def logout(request: Request, response: Response, db: Session = Depends(get_db)) -> None:
    token = request.cookies.get(SESSION_COOKIE_NAME)
    if token:
        session = db.get(UserSession, token)
        if session is not None:
            db.delete(session)
            db.commit()
    response.delete_cookie(SESSION_COOKIE_NAME)


@router.get("/auth/me", response_model=UserRead)
def me(user: User = Depends(require_user)) -> User:
    return user


@router.patch("/auth/profile", response_model=UserRead)
def update_profile(
    payload: ProfileUpdateRequest,
    user: User = Depends(require_user),
    db: Session = Depends(get_db),
) -> User:
    if payload.display_name is not None:
        user.display_name = payload.display_name.strip()
    if payload.agent_theme is not None:
        user.agent_theme = payload.agent_theme.value
    if payload.new_password is not None:
        user.password_hash = hash_password(payload.new_password)
    db.commit()
    db.refresh(user)
    events.emit("users")
    return user


# Public team directory (logged-in users only, safe non-sensitive fields)
@router.get("/users/directory")
def user_directory(
    _user: User = Depends(require_user),
    db: Session = Depends(get_db),
) -> list[dict]:
    users = db.scalars(select(User).order_by(User.display_name.asc())).all()
    return [
        {
            "id": u.id,
            "username": u.username,
            "display_name": u.display_name,
            "role": u.role,
            "agent_theme": u.agent_theme,
        }
        for u in users
    ]


# Admin-only user management
@router.get("/admin/users", response_model=list[UserRead])
def list_users(
    _admin: User = Depends(require_admin),
    db: Session = Depends(get_db),
) -> list[User]:
    return list(db.scalars(select(User).order_by(User.id.asc())).all())


@router.patch("/admin/users/{user_id}/role", response_model=UserRead)
def update_user_role(
    user_id: int,
    payload: AdminRoleUpdate,
    admin: User = Depends(require_admin),
    db: Session = Depends(get_db),
) -> User:
    target = db.get(User, user_id)
    if target is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="User not found.")
    if target.id == admin.id and payload.role != UserRole.ADMIN:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="You cannot remove your own admin role.")
    target.role = payload.role.value
    db.commit()
    db.refresh(target)
    events.emit("users")
    return target


@router.delete("/admin/users/{user_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_user(
    user_id: int,
    admin: User = Depends(require_admin),
    db: Session = Depends(get_db),
) -> None:
    target = db.get(User, user_id)
    if target is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="User not found.")
    if target.id == admin.id:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="You cannot delete your own account.")
    db.delete(target)
    db.commit()
    events.emit("users")
