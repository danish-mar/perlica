import asyncio

import uvicorn

from perlica.config import settings
from perlica.tls import ensure_self_signed_cert


async def _serve_dual(certfile: str, keyfile: str) -> None:
    """Serve HTTP and HTTPS concurrently in one process so all WS hubs stay shared."""
    from perlica.main import app

    http_cfg = uvicorn.Config(app, host=settings.host, port=settings.port, log_level="info")
    https_cfg = uvicorn.Config(
        app,
        host=settings.host,
        port=settings.ssl_port,
        ssl_certfile=certfile,
        ssl_keyfile=keyfile,
        log_level="info",
    )
    http_server = uvicorn.Server(http_cfg)
    https_server = uvicorn.Server(https_cfg)
    print(f"[perlica] HTTP  listening on http://{settings.host}:{settings.port}")
    print(f"[perlica] HTTPS listening on https://{settings.host}:{settings.ssl_port} (self-signed)")
    await asyncio.gather(http_server.serve(), https_server.serve())


def main() -> None:
    """Entry point for `uv run perlica` and Docker."""
    if settings.ssl_port:
        certfile, keyfile = ensure_self_signed_cert()
        asyncio.run(_serve_dual(certfile, keyfile))
        return

    uvicorn.run(
        "perlica.main:app",
        host=settings.host,
        port=settings.port,
        reload=settings.app_env == "development",
    )
