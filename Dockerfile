FROM ghcr.io/astral-sh/uv:python3.14-bookworm-slim AS builder

ENV UV_COMPILE_BYTECODE=1 \
    UV_LINK_MODE=copy

WORKDIR /app

# Install dependencies first for better layer caching
COPY pyproject.toml uv.lock ./
RUN uv sync --frozen --no-dev --no-install-project --extra postgres

# Copy project source and install package
COPY README.md ./
COPY src/ ./src/
RUN uv sync --frozen --no-dev --extra postgres


FROM python:3.14-slim-bookworm

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PATH="/app/.venv/bin:$PATH" \
    APP_ENV=production \
    HOST=0.0.0.0 \
    PORT=8000 \
    SSL_PORT=8447 \
    DATABASE_URL=sqlite:////app/data/perlica.db

WORKDIR /app

RUN apt-get update && apt-get install -y --no-install-recommends openssl \
    && rm -rf /var/lib/apt/lists/* \
    && groupadd --system perlica && useradd --system --gid perlica --home /app perlica \
    && mkdir -p /app/data/uploads /app/data/certs \
    && chown -R perlica:perlica /app

COPY --from=builder --chown=perlica:perlica /app/.venv /app/.venv
COPY --from=builder --chown=perlica:perlica /app/src /app/src

USER perlica

EXPOSE 8000 8447

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD python -c "import urllib.request; urllib.request.urlopen('http://127.0.0.1:8000/api/health', timeout=3)" || exit 1

CMD ["perlica"]
