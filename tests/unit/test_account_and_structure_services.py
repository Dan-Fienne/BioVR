from io import BytesIO
from pathlib import Path

import pytest
import pytest_asyncio
from fastapi import UploadFile
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from backend.application.authentication.service import AuthenticationService
from backend.application.structures.service import StructureLibraryService
from backend.domain.accounts.errors import UsernameAlreadyExistsError
from backend.infrastructure.database.base import Base
from backend.infrastructure.security.passwords import PasswordHasher
from backend.infrastructure.storage.structure_files import StructureFileStorage


@pytest_asyncio.fixture
async def session_factory():
    engine = create_async_engine("sqlite+aiosqlite:///:memory:")
    async with engine.begin() as connection:
        await connection.run_sync(Base.metadata.create_all)
    factory = async_sessionmaker(engine, expire_on_commit=False)
    try:
        yield factory
    finally:
        await engine.dispose()


@pytest.mark.asyncio
async def test_registration_login_and_case_insensitive_username_uniqueness(session_factory) -> None:
    from datetime import timedelta

    async with session_factory() as session:
        service = AuthenticationService(
            session=session,
            password_hasher=PasswordHasher(),
            session_lifetime=timedelta(days=30),
        )
        registered = await service.register(
            username="Researcher",
            password="1",
            password_confirmation="1",
        )
        assert registered.account.username == "Researcher"

    async with session_factory() as session:
        service = AuthenticationService(
            session=session,
            password_hasher=PasswordHasher(),
            session_lifetime=timedelta(days=30),
        )
        logged_in = await service.login(username="researcher", password="1")
        assert logged_in.account.id == registered.account.id

        with pytest.raises(UsernameAlreadyExistsError):
            await service.register(
                username="RESEARCHER",
                password="another",
                password_confirmation="another",
            )


@pytest.mark.asyncio
async def test_structure_upload_preserves_names_and_increments_duplicates(
    session_factory, tmp_path: Path
) -> None:
    from datetime import timedelta

    async with session_factory() as session:
        auth = AuthenticationService(
            session=session,
            password_hasher=PasswordHasher(),
            session_lifetime=timedelta(days=30),
        )
        account = (
            await auth.register(
                username="owner",
                password="p",
                password_confirmation="p",
            )
        ).account

    storage = StructureFileStorage(tmp_path / "structures", maximum_bytes=1024 * 1024)
    await storage.prepare()

    async with session_factory() as session:
        library = StructureLibraryService(session=session, storage=storage)
        first = await library.upload(
            account.id,
            UploadFile(filename="7BZ5.pdb", file=BytesIO(b"HEADER TEST\nEND\n")),
        )
        second = await library.upload(
            account.id,
            UploadFile(filename="7BZ5.pdb", file=BytesIO(b"HEADER TEST 2\nEND\n")),
        )

        assert first.stored_filename == "7BZ5.pdb"
        assert second.stored_filename == "7BZ5_1.pdb"
        first_bytes = storage.path_for(account.id, first.stored_filename).read_bytes()
        assert first_bytes.startswith(b"HEADER")

        renamed = await library.rename(account.id, second.id, "candidate.pdb")
        assert renamed.stored_filename == "candidate.pdb"
        assert storage.path_for(account.id, "candidate.pdb").is_file()

        await library.delete(account.id, first.id)
        assert not storage.path_for(account.id, "7BZ5.pdb").exists()
