"""Supported operational command line for the ProVR production runtime."""

from __future__ import annotations

import argparse
import json
import sys
from collections.abc import Sequence

import uvicorn

from backend.core.settings import RuntimeConfigurationError, Settings, load_settings


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="provr", description="Operate the ProVR production runtime"
    )
    subparsers = parser.add_subparsers(dest="command", required=True)

    verify = subparsers.add_parser(
        "verify-config", help="Validate and print a sanitized runtime summary"
    )
    verify.set_defaults(handler=_verify_config)

    serve = subparsers.add_parser("serve", help="Start the production ASGI process")
    serve.add_argument("--host", default="127.0.0.1")
    serve.add_argument("--port", type=int, default=8000)
    serve.add_argument("--workers", type=int, default=1)
    serve.set_defaults(handler=_serve)
    return parser


def _load_or_report() -> Settings | None:
    cache_clear = getattr(load_settings, "cache_clear", None)
    if callable(cache_clear):
        cache_clear()
    try:
        return load_settings()
    except RuntimeConfigurationError as exc:
        print(str(exc), file=sys.stderr)
        return None


def _verify_config(_: argparse.Namespace) -> int:
    settings = _load_or_report()
    if settings is None:
        return 2
    print(json.dumps(settings.public_summary(), ensure_ascii=False, sort_keys=True))
    return 0


def _serve(args: argparse.Namespace) -> int:
    settings = _load_or_report()
    if settings is None:
        return 2
    if not (1 <= args.port <= 65535):
        print("Port must be between 1 and 65535", file=sys.stderr)
        return 2
    if args.workers < 1:
        print("Workers must be at least 1", file=sys.stderr)
        return 2
    uvicorn.run(
        "backend.app:app",
        host=args.host,
        port=args.port,
        workers=args.workers,
        log_config=None,
        access_log=False,
        proxy_headers=False,
    )
    return 0


def main(argv: Sequence[str] | None = None) -> int:
    parser = build_parser()
    args = parser.parse_args(argv)
    return int(args.handler(args))


if __name__ == "__main__":
    raise SystemExit(main())
