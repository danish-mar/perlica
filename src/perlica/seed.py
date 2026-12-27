from sqlalchemy import select
from sqlalchemy.orm import Session

from perlica.models import TaskRecord


def generate_next_code(db: Session) -> str:
    """Generate sequential task code like END-001."""
    codes = db.scalars(select(TaskRecord.code)).all()
    highest = 0
    for code in codes:
        if code.startswith("END-"):
            suffix = code.removeprefix("END-")
            if suffix.isdigit():
                highest = max(highest, int(suffix))
    return f"END-{highest + 1:03d}"


def seed_initial_records(_db: Session) -> None:
    """No hardcoded demo accounts or placeholder tasks.

    First-run setup is handled interactively at `/setup`.
    """
    return
