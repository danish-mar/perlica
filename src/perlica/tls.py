import ipaddress
import shutil
import socket
import subprocess
from pathlib import Path

from perlica.config import PROJECT_ROOT, settings


def _detect_local_ips() -> set[str]:
    ips: set[str] = {"127.0.0.1"}
    try:
        with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as s:
            s.connect(("8.8.8.8", 80))
            ip = s.getsockname()[0]
            if ip:
                ips.add(ip)
    except OSError:
        pass
    try:
        for info in socket.getaddrinfo(socket.gethostname(), None, socket.AF_INET):
            addr = info[4][0]
            if addr:
                ips.add(addr)
    except OSError:
        pass
    return ips


def _build_san_list() -> str:
    dns_names: list[str] = ["localhost"]
    ips: list[str] = sorted(_detect_local_ips())
    seen_dns = {"localhost"}
    seen_ips = set(ips)

    for raw in settings.ssl_extra_sans.split(","):
        item = raw.strip()
        if not item:
            continue
        try:
            ipaddress.ip_address(item)
            if item not in seen_ips:
                seen_ips.add(item)
                ips.append(item)
        except ValueError:
            if item not in seen_dns:
                seen_dns.add(item)
                dns_names.append(item)

    parts = [f"DNS:{d}" for d in dns_names] + [f"IP:{ip}" for ip in ips]
    return ",".join(parts)


def ensure_self_signed_cert() -> tuple[str, str]:
    """Return (cert_path, key_path), generating a persistent self-signed cert if needed."""
    if settings.ssl_certfile and settings.ssl_keyfile:
        return settings.ssl_certfile, settings.ssl_keyfile

    cert_dir = PROJECT_ROOT / "data" / "certs"
    cert_path = cert_dir / "perlica.crt"
    key_path = cert_dir / "perlica.key"

    if cert_path.exists() and key_path.exists():
        return str(cert_path), str(key_path)

    openssl = shutil.which("openssl")
    if not openssl:
        raise RuntimeError(
            "openssl is required to auto-generate a self-signed certificate for SSL_PORT. "
            "Install openssl or provide SSL_CERTFILE and SSL_KEYFILE."
        )

    cert_dir.mkdir(parents=True, exist_ok=True)
    san = _build_san_list()
    subprocess.run(
        [
            openssl,
            "req",
            "-x509",
            "-newkey",
            "rsa:2048",
            "-nodes",
            "-keyout",
            str(key_path),
            "-out",
            str(cert_path),
            "-days",
            "825",
            "-subj",
            "/CN=perlica.local",
            "-addext",
            f"subjectAltName={san}",
        ],
        check=True,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
    )
    key_path.chmod(0o600)
    return str(cert_path), str(key_path)
