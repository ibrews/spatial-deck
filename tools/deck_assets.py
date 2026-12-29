"""Resolve local asset URLs relative to the deck that supplied them."""
from pathlib import Path
from urllib.parse import unquote, urlsplit


def local_asset(root: Path, url: str) -> Path | None:
    try:
        parts = urlsplit(url)
        name = unquote(parts.path)
        if (parts.scheme or parts.netloc or not name or Path(name).is_absolute()
                or "\\" in name or "\0" in name):
            return None
        root = root.resolve()
        path = (root / name).resolve()
        return path if path.is_relative_to(root) else None
    except (ValueError, OSError, RuntimeError):
        return None
