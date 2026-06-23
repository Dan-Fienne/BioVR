"""ASGI entry point for ProVR."""

from backend.server import create_app

app = create_app()
