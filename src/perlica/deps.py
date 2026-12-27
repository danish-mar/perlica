from fastapi import Depends, HTTPException, Request, status
from sqlalchemy import select
from sqlalchemy.orm import Session

from perlica.database import get_db
from perlica.models import User, UserRole, UserSession
from perlica.security import SESSION_COOKIE_NAME


def get_current_user_optional(request: Request, db: Session = Depends(get_db)) -> User | None:
    """Return the logged-in User from the session cookie, or None."""
    token = request.cookies.get(SESSION_COOKIE_NAME)
    if not token:
        return None
    session = db.scalar(select(UserSession).where(UserSession.token == token))
    if session is None:
        return None
    return db.get(User, session.user_id)


def require_user(user: User | None = Depends(get_current_user_optional)) -> User:
    """Require an authenticated user for API routes."""
    if user is None:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Please sign in first.")
    return user


def require_admin(user: User = Depends(require_user)) -> User:
    """Require an ADMIN user for management routes."""
    if user.role != UserRole.ADMIN.value:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Admin access required.")
    return user
