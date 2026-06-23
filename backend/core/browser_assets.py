"""Authoritative browser asset declarations shared by templates and CSP."""

from __future__ import annotations

import base64
import hashlib
import json

THREE_RELEASE = "r184"


def build_import_map(static_url: str) -> str:
    """Return the exact compact import-map payload rendered in the application shell."""

    root = static_url.rstrip("/")
    return json.dumps(
        {
            "imports": {
                "three": f"{root}/libs/three/{THREE_RELEASE}/three.module.js",
                "three/addons/": f"{root}/libs/three/{THREE_RELEASE}/addons/",
            }
        },
        separators=(",", ":"),
        sort_keys=True,
    )


def csp_sha256(source: str) -> str:
    """Return a CSP sha256 source expression for exact inline script content."""

    digest = hashlib.sha256(source.encode("utf-8")).digest()
    encoded = base64.b64encode(digest).decode("ascii")
    return f"'sha256-{encoded}'"
