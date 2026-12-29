from pathlib import Path
from pydantic_settings import BaseSettings, SettingsConfigDict

BASE_DIR = Path(__file__).resolve().parent
PROJECT_ROOT = BASE_DIR.parent.parent


class Settings(BaseSettings):
    """Application settings loaded from environment variables or .env file."""

    app_name: str = "PERLICA"
    app_subtitle: str = "Endfield Industries // Field Operations Terminal"
    app_env: str = "development"
    host: str = "127.0.0.1"
    port: int = 8000
    ssl_port: int | None = None
    ssl_certfile: str | None = None
    ssl_keyfile: str | None = None
    ssl_extra_sans: str = ""  # comma-separated extra IPs or DNS names

    # Swap this single URL to switch between local SQLite (.db) and PostgreSQL:
    #   SQLite:     sqlite:///./data/perlica.db
    #   PostgreSQL: postgresql+psycopg://user:password@localhost:5432/perlica
    database_url: str = f"sqlite:///{PROJECT_ROOT / 'data' / 'perlica.db'}"

    model_config = SettingsConfigDict(
        env_file=PROJECT_ROOT / ".env",
        env_file_encoding="utf-8",
        extra="ignore",
    )

    @property
    def db_backend(self) -> str:
        url = self.database_url.lower()
        if url.startswith("sqlite"):
            return "sqlite"
        if url.startswith("postgres"):
            return "postgresql"
        return url.split(":", 1)[0]

    @property
    def db_display_target(self) -> str:
        if self.db_backend == "sqlite":
            path = self.database_url.split("///", 1)[-1]
            return Path(path).name or "memory"
        if "@" in self.database_url:
            return self.database_url.split("@", 1)[-1]
        return self.db_backend


settings = Settings()
