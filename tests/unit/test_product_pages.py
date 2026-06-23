from pathlib import Path
from types import SimpleNamespace

from fastapi import FastAPI
from fastapi.testclient import TestClient

from backend.interfaces.api.routers.pages import create_pages_router


def test_former_desktop_workspace_is_not_a_product_surface() -> None:
    root = Path(__file__).resolve().parents[2]
    settings = SimpleNamespace(
        templates_dir=root / "frontend" / "templates",
        app_name="ProVR",
        app_version="test",
        api_prefix="/api/v1",
        static_url="/static",
    )
    app = FastAPI()
    app.include_router(create_pages_router(settings))

    with TestClient(app) as client:
        retired = client.get("/workspace", follow_redirects=False)
        assert retired.status_code == 303
        assert retired.headers["location"] == "/home"

        home = client.get("/home")
        assert home.status_code == 200
        assert home.headers["cache-control"] == "no-store"
        assert "data-enter-vr" not in home.text
        assert 'href="/workspace"' not in home.text
        assert "data-start-design" in home.text
        assert "data-start-design-label" in home.text
        assert "data-open-snapshot" in home.text
        assert "data-snapshot-input" in home.text
        assert "/styles/home.css?v=test" in home.text
        assert "/home/bootstrap.js?v=test" in home.text
        # Structure Open in VR actions are created from authenticated server data at runtime.
        assert "data-open-in-vr" not in home.text
        assert "data-home-vr-runtime" in home.text
