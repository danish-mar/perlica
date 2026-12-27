import uvicorn

from perlica.config import settings


def main() -> None:
    """Entry point for `uv run perlica`."""
    uvicorn.run(
        "perlica.main:app",
        host=settings.host,
        port=settings.port,
        reload=settings.app_env == "development",
    )
