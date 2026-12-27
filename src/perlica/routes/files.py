import uuid
from pathlib import Path

from fastapi import APIRouter, Depends, File, Form, HTTPException, Query, UploadFile, status
from fastapi.responses import FileResponse, PlainTextResponse
from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.orm import Session

from perlica.config import PROJECT_ROOT
from perlica.database import get_db
from perlica.deps import require_user
from perlica.models import FileFolder, SharedFile, User, UserRole
from perlica.realtime import events

router = APIRouter(prefix="/api/files", tags=["files"])

UPLOAD_DIR = PROJECT_ROOT / "data" / "uploads"
MAX_FILE_BYTES = 25 * 1024 * 1024  # 25 MB
TEXT_EXTENSIONS = {
    ".txt", ".md", ".py", ".js", ".ts", ".json", ".yaml", ".yml", ".toml",
    ".css", ".html", ".htm", ".csv", ".sql", ".sh", ".env", ".log", ".ini", ".xml",
}


class FolderCreate(BaseModel):
    name: str = Field(min_length=1, max_length=120)
    parent_id: int | None = None
    project_id: int | None = None


class FolderUpdate(BaseModel):
    name: str | None = Field(default=None, min_length=1, max_length=120)
    is_pinned: bool | None = None


class FileMove(BaseModel):
    folder_id: int | None = None


class FileRename(BaseModel):
    name: str = Field(min_length=1, max_length=255)


def _ensure_upload_dir() -> None:
    UPLOAD_DIR.mkdir(parents=True, exist_ok=True)


def _is_text_file(name: str, content_type: str) -> bool:
    if content_type.startswith("text/") or content_type in {"application/json", "application/javascript"}:
        return True
    return Path(name).suffix.lower() in TEXT_EXTENSIONS


def _serialize_folder(row: FileFolder) -> dict:
    return {
        "id": row.id,
        "name": row.name,
        "parent_id": row.parent_id,
        "owner_id": row.owner_id,
        "owner_name": row.owner_name,
        "is_pinned": bool(row.is_pinned),
        "created_at": row.created_at.isoformat(),
    }


def _serialize_file(row: SharedFile) -> dict:
    return {
        "id": row.id,
        "original_name": row.original_name,
        "content_type": row.content_type,
        "size_bytes": row.size_bytes,
        "folder_id": row.folder_id,
        "uploader_id": row.uploader_id,
        "uploader_name": row.uploader_name,
        "created_at": row.created_at.isoformat(),
        "is_image": row.content_type.startswith("image/"),
        "is_pdf": row.content_type == "application/pdf" or row.original_name.lower().endswith(".pdf"),
        "is_text": _is_text_file(row.original_name, row.content_type),
    }


def _build_breadcrumbs(db: Session, folder_id: int | None) -> list[dict]:
    crumbs: list[dict] = []
    cur = folder_id
    seen: set[int] = set()
    while cur is not None and cur not in seen:
        seen.add(cur)
        folder = db.get(FileFolder, cur)
        if folder is None:
            break
        crumbs.append({"id": folder.id, "name": folder.name})
        cur = folder.parent_id
    crumbs.reverse()
    return crumbs


@router.get("")
def list_files(
    _user: User = Depends(require_user),
    db: Session = Depends(get_db),
) -> list[dict]:
    rows = db.scalars(select(SharedFile).order_by(SharedFile.created_at.desc(), SharedFile.id.desc())).all()
    return [_serialize_file(r) for r in rows]


@router.get("/explorer")
def explorer_listing(
    project_id: int | None = Query(default=None),
    folder_id: int | None = Query(default=None),
    category: str | None = Query(default=None),
    _user: User = Depends(require_user),
    db: Session = Depends(get_db),
) -> dict:
    folder_base = select(FileFolder)
    if project_id is not None:
        folder_base = folder_base.where(FileFolder.project_id == project_id)
    all_folders = db.scalars(folder_base.order_by(FileFolder.name.asc())).all()
    pinned_folders = [f for f in all_folders if f.is_pinned]
    root_folders = [f for f in all_folders if f.parent_id is None]

    if category in {"images", "docs", "code"}:
        file_base = select(SharedFile)
        if project_id is not None:
            file_base = file_base.where(SharedFile.project_id == project_id)
        all_files = db.scalars(
            file_base.order_by(SharedFile.created_at.desc(), SharedFile.id.desc())
        ).all()
        serialized = [_serialize_file(f) for f in all_files]
        if category == "images":
            files = [f for f in serialized if f["is_image"]]
        elif category == "docs":
            files = [f for f in serialized if f["is_pdf"] or f["original_name"].lower().endswith((".doc", ".docx", ".md", ".txt", ".pdf"))]
        else:
            files = [f for f in serialized if f["is_text"]]
        return {
            "folder": None,
            "breadcrumbs": [],
            "folders": [],
            "files": files,
            "pinned_folders": [_serialize_folder(r) for r in pinned_folders],
            "root_folders": [_serialize_folder(r) for r in root_folders],
            "all_folders": [_serialize_folder(r) for r in all_folders],
            "category": category,
        }

    current_folder = db.get(FileFolder, folder_id) if folder_id is not None else None
    if folder_id is not None and current_folder is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Folder not found.")

    folder_stmt = select(FileFolder).order_by(FileFolder.name.asc())
    file_stmt = select(SharedFile).order_by(SharedFile.created_at.desc(), SharedFile.id.desc())
    if project_id is not None:
        folder_stmt = folder_stmt.where(FileFolder.project_id == project_id)
        file_stmt = file_stmt.where(SharedFile.project_id == project_id)
    if folder_id is None:
        folder_stmt = folder_stmt.where(FileFolder.parent_id.is_(None))
        file_stmt = file_stmt.where(SharedFile.folder_id.is_(None))
    else:
        folder_stmt = folder_stmt.where(FileFolder.parent_id == folder_id)
        file_stmt = file_stmt.where(SharedFile.folder_id == folder_id)

    folders = db.scalars(folder_stmt).all()
    files = db.scalars(file_stmt).all()

    return {
        "folder": _serialize_folder(current_folder) if current_folder else None,
        "breadcrumbs": _build_breadcrumbs(db, folder_id),
        "folders": [_serialize_folder(f) for f in folders],
        "files": [_serialize_file(f) for f in files],
        "pinned_folders": [_serialize_folder(r) for r in pinned_folders],
        "root_folders": [_serialize_folder(r) for r in root_folders],
        "all_folders": [_serialize_folder(r) for r in all_folders],
        "category": None,
    }


@router.post("/folders", status_code=status.HTTP_201_CREATED)
def create_folder(
    payload: FolderCreate,
    user: User = Depends(require_user),
    db: Session = Depends(get_db),
) -> dict:
    name = payload.name.strip().replace("/", "-")[:120]
    if not name:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Folder name is required.")
    if payload.parent_id is not None and db.get(FileFolder, payload.parent_id) is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Parent folder not found.")

    folder = FileFolder(
        name=name,
        parent_id=payload.parent_id,
        project_id=payload.project_id,
        owner_id=user.id,
        owner_name=user.display_name,
    )
    db.add(folder)
    db.commit()
    db.refresh(folder)
    events.emit("files", folder.project_id)
    return _serialize_folder(folder)


@router.patch("/folders/{folder_id}")
def update_folder(
    folder_id: int,
    payload: FolderUpdate,
    _user: User = Depends(require_user),
    db: Session = Depends(get_db),
) -> dict:
    folder = db.get(FileFolder, folder_id)
    if folder is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Folder not found.")
    if payload.name is not None:
        clean = payload.name.strip().replace("/", "-")[:120]
        if clean:
            folder.name = clean
    if payload.is_pinned is not None:
        folder.is_pinned = 1 if payload.is_pinned else 0
    db.commit()
    db.refresh(folder)
    events.emit("files", folder.project_id)
    return _serialize_folder(folder)


@router.delete("/folders/{folder_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_folder(
    folder_id: int,
    user: User = Depends(require_user),
    db: Session = Depends(get_db),
) -> None:
    folder = db.get(FileFolder, folder_id)
    if folder is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Folder not found.")
    if user.role != UserRole.ADMIN.value and folder.owner_id != user.id:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Only admins or the folder creator can delete this folder.",
        )
    pid = folder.project_id
    db.delete(folder)
    db.commit()
    events.emit("files", pid)


@router.post("", status_code=status.HTTP_201_CREATED)
async def upload_file(
    file: UploadFile = File(...),
    folder_id: str | None = Form(default=None),
    project_id: str | None = Form(default=None),
    user: User = Depends(require_user),
    db: Session = Depends(get_db),
) -> dict:
    _ensure_upload_dir()
    resolved_folder_id: int | None = None
    resolved_project_id: int | None = int(project_id) if (project_id and project_id.isdigit()) else None
    if folder_id and folder_id.isdigit():
        resolved_folder_id = int(folder_id)
        if db.get(FileFolder, resolved_folder_id) is None:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Target folder not found.")

    raw_name = Path(file.filename or "untitled").name.strip() or "untitled"
    suffix = Path(raw_name).suffix[:16]
    stored_name = f"{uuid.uuid4().hex}{suffix}"
    target_path = UPLOAD_DIR / stored_name

    data = await file.read()
    if len(data) > MAX_FILE_BYTES:
        raise HTTPException(
            status_code=status.HTTP_413_REQUEST_ENTITY_TOO_LARGE,
            detail="File is larger than 25 MB.",
        )

    target_path.write_bytes(data)

    row = SharedFile(
        stored_name=stored_name,
        original_name=raw_name[:255],
        content_type=(file.content_type or "application/octet-stream")[:128],
        size_bytes=len(data),
        folder_id=resolved_folder_id,
        project_id=resolved_project_id,
        uploader_id=user.id,
        uploader_name=user.display_name,
    )
    db.add(row)
    db.commit()
    db.refresh(row)
    events.emit("files", row.project_id)
    return _serialize_file(row)


@router.patch("/{file_id}/move")
def move_file(
    file_id: int,
    payload: FileMove,
    _user: User = Depends(require_user),
    db: Session = Depends(get_db),
) -> dict:
    row = db.get(SharedFile, file_id)
    if row is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="File not found.")
    if payload.folder_id is not None and db.get(FileFolder, payload.folder_id) is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Target folder not found.")
    row.folder_id = payload.folder_id
    db.commit()
    db.refresh(row)
    events.emit("files", row.project_id)
    return _serialize_file(row)


@router.patch("/{file_id}/rename")
def rename_file(
    file_id: int,
    payload: FileRename,
    _user: User = Depends(require_user),
    db: Session = Depends(get_db),
) -> dict:
    row = db.get(SharedFile, file_id)
    if row is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="File not found.")
    clean = Path(payload.name.strip()).name[:255]
    if not clean:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="File name is required.")
    row.original_name = clean
    db.commit()
    db.refresh(row)
    events.emit("files", row.project_id)
    return _serialize_file(row)


@router.get("/{file_id}/text", response_class=PlainTextResponse)
def preview_text(
    file_id: int,
    _user: User = Depends(require_user),
    db: Session = Depends(get_db),
) -> PlainTextResponse:
    row = db.get(SharedFile, file_id)
    if row is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="File not found.")
    file_path = (UPLOAD_DIR / row.stored_name).resolve()
    if not file_path.exists() or UPLOAD_DIR.resolve() not in file_path.parents:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="File is missing on disk.")
    raw = file_path.read_bytes()[:120_000]
    return PlainTextResponse(raw.decode("utf-8", errors="replace"))


@router.get("/{file_id}/download")
def download_file(
    file_id: int,
    preview: bool = Query(default=False),
    _user: User = Depends(require_user),
    db: Session = Depends(get_db),
) -> FileResponse:
    row = db.get(SharedFile, file_id)
    if row is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="File not found.")
    file_path = (UPLOAD_DIR / row.stored_name).resolve()
    if not file_path.exists() or UPLOAD_DIR.resolve() not in file_path.parents:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="File is missing on disk.")

    allow_inline = preview and (
        row.content_type.startswith("image/")
        or row.content_type == "application/pdf"
        or row.original_name.lower().endswith(".pdf")
    )
    disposition = "inline" if allow_inline else "attachment"
    media_type = "application/pdf" if row.original_name.lower().endswith(".pdf") else row.content_type
    return FileResponse(
        path=file_path,
        media_type=media_type,
        filename=row.original_name,
        headers={"Content-Disposition": f'{disposition}; filename="{row.original_name}"'},
    )


@router.delete("/{file_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_file(
    file_id: int,
    user: User = Depends(require_user),
    db: Session = Depends(get_db),
) -> None:
    row = db.get(SharedFile, file_id)
    if row is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="File not found.")
    if user.role != UserRole.ADMIN.value and row.uploader_id != user.id:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Only admins or the uploader can delete this file.",
        )

    file_path = (UPLOAD_DIR / row.stored_name).resolve()
    if file_path.exists() and UPLOAD_DIR.resolve() in file_path.parents:
        file_path.unlink(missing_ok=True)
    pid = row.project_id
    db.delete(row)
    db.commit()
    events.emit("files", pid)
