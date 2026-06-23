import asyncio
from pathlib import Path
from types import SimpleNamespace

from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine
from sqlalchemy.pool import StaticPool

from backend.core.errors import register_exception_handlers
from backend.core.observability import RuntimeMetrics
from backend.infrastructure.database.base import Base
from backend.infrastructure.database.runtime import DatabaseRuntime
from backend.infrastructure.storage.structure_files import StructureFileStorage
from backend.interfaces.api.router import api_router


def build_test_app(tmp_path: Path):
    engine = create_async_engine(
        "sqlite+aiosqlite://",
        poolclass=StaticPool,
        connect_args={"check_same_thread": False},
    )

    async def prepare() -> None:
        async with engine.begin() as connection:
            await connection.run_sync(Base.metadata.create_all)

    asyncio.run(prepare())
    app = FastAPI()
    app.state.settings = SimpleNamespace(
        session_cookie_name="provr_session",
        session_cookie_secure=False,
        session_lifetime_seconds=30 * 24 * 60 * 60,
    )
    app.state.database = DatabaseRuntime(
        engine=engine,
        session_factory=async_sessionmaker(engine, expire_on_commit=False),
    )
    storage = StructureFileStorage(tmp_path / "structures", maximum_bytes=1024 * 1024)
    asyncio.run(storage.prepare())
    app.state.structure_storage = storage
    register_exception_handlers(app, RuntimeMetrics())
    app.include_router(api_router, prefix="/api/v1")
    return app, engine


def test_account_and_structure_http_flow(tmp_path: Path) -> None:
    app, engine = build_test_app(tmp_path)
    try:
        with TestClient(app) as client:
            registered = client.post(
                "/api/v1/auth/register",
                json={"username": "scientist", "password": "1", "password_confirmation": "1"},
            )
            assert registered.status_code == 201
            assert registered.json()["authenticated"] is True
            assert client.get("/api/v1/auth/session").json()["account"]["username"] == "scientist"

            first = client.post(
                "/api/v1/structures",
                files={"file": ("7BZ5.pdb", b"HEADER FIRST\nEND\n", "chemical/x-pdb")},
            )
            second = client.post(
                "/api/v1/structures",
                files={"file": ("7BZ5.pdb", b"HEADER SECOND\nEND\n", "chemical/x-pdb")},
            )
            assert first.status_code == 201
            assert second.status_code == 201
            assert first.json()["structures"][0]["filename"] == "7BZ5.pdb"
            assert second.json()["structures"][0]["filename"] == "7BZ5_1.pdb"

            structures = client.get("/api/v1/structures").json()["structures"]
            assert [item["filename"] for item in structures] == ["7BZ5_1.pdb", "7BZ5.pdb"]
            structure_id = structures[0]["id"]

            renamed = client.patch(
                f"/api/v1/structures/{structure_id}", json={"filename": "candidate.pdb"}
            )
            assert renamed.status_code == 200
            assert renamed.json()["filename"] == "candidate.pdb"

            source = client.get(f"/api/v1/structures/{structure_id}/source")
            assert source.status_code == 200
            assert source.text.startswith("HEADER SECOND")
            assert source.headers["x-provr-content-role"] == "structure-source"
            assert "attachment" not in source.headers.get("content-disposition", "").lower()

            downloaded = client.get(f"/api/v1/structures/{structure_id}/content")
            assert downloaded.status_code == 200
            assert downloaded.content.startswith(b"HEADER SECOND")
            assert "attachment" in downloaded.headers.get("content-disposition", "").lower()

            deleted = client.delete(f"/api/v1/structures/{structure_id}")
            assert deleted.status_code == 204
            assert len(client.get("/api/v1/structures").json()["structures"]) == 1

            assert client.post("/api/v1/auth/logout").status_code == 204
            assert client.get("/api/v1/structures").status_code == 401
    finally:
        asyncio.run(engine.dispose())


def test_structure_library_is_isolated_between_accounts(tmp_path: Path) -> None:
    app, engine = build_test_app(tmp_path)
    try:
        with TestClient(app) as client:
            assert client.post(
                "/api/v1/auth/register",
                json={"username": "owner", "password": "x", "password_confirmation": "x"},
            ).status_code == 201
            uploaded = client.post(
                "/api/v1/structures",
                files={"file": ("private.cif", b"data_private\n#\n", "chemical/x-cif")},
            )
            assert uploaded.status_code == 201
            structure_id = uploaded.json()["structures"][0]["id"]
            assert client.post("/api/v1/auth/logout").status_code == 204

            assert client.post(
                "/api/v1/auth/register",
                json={"username": "other", "password": "y", "password_confirmation": "y"},
            ).status_code == 201
            assert client.get("/api/v1/structures").json()["structures"] == []
            assert client.get(f"/api/v1/structures/{structure_id}/source").status_code == 404
            assert client.get(f"/api/v1/structures/{structure_id}/content").status_code == 404
            assert client.patch(
                f"/api/v1/structures/{structure_id}", json={"filename": "stolen.cif"}
            ).status_code == 404
            assert client.delete(f"/api/v1/structures/{structure_id}").status_code == 404
    finally:
        asyncio.run(engine.dispose())
