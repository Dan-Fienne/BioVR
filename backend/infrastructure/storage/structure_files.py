"""Server-side structure file storage preserving user-visible filenames."""

from __future__ import annotations

import asyncio
import os
import shutil
import unicodedata
from pathlib import Path, PurePosixPath
from uuid import UUID, uuid4

from fastapi import FastAPI, UploadFile

from backend.core.health import HealthStatus
from backend.core.settings import Settings
from backend.domain.structures.errors import (
    EmptyStructureFileError,
    InvalidStructureFilenameError,
    StructureFileTooLargeError,
    UnsupportedStructureFormatError,
)

SUPPORTED_STRUCTURE_EXTENSIONS = frozenset({".pdb", ".ent", ".cif", ".mmcif"})


def normalize_structure_filename(filename: str) -> str:
    normalized = unicodedata.normalize("NFC", filename.replace("\\", "/"))
    basename = PurePosixPath(normalized).name.strip()
    basename = "".join(character for character in basename if ord(character) >= 32)
    if not basename or basename in {".", ".."} or len(basename) > 255:
        raise InvalidStructureFilenameError("Structure filename is invalid")
    suffix = Path(basename).suffix.lower()
    if suffix not in SUPPORTED_STRUCTURE_EXTENSIONS:
        raise UnsupportedStructureFormatError(f"Unsupported structure format: {suffix or 'none'}")
    return basename


def choose_available_filename(requested: str, occupied: set[str]) -> str:
    if requested not in occupied:
        return requested
    path = Path(requested)
    stem = path.stem
    suffix = path.suffix
    index = 1
    while True:
        candidate = f"{stem}_{index}{suffix}"
        if candidate not in occupied:
            return candidate
        index += 1


class StructureFileStorage:
    def __init__(self, root: Path, maximum_bytes: int) -> None:
        self.root = root
        self.maximum_bytes = maximum_bytes

    async def prepare(self) -> None:
        await asyncio.to_thread(self.root.mkdir, parents=True, exist_ok=True)

    def user_directory(self, user_id: UUID) -> Path:
        return self.root / str(user_id)

    def path_for(self, user_id: UUID, stored_filename: str) -> Path:
        return self.user_directory(user_id) / stored_filename

    async def write_temporary(self, user_id: UUID, upload: UploadFile) -> tuple[Path, int]:
        user_directory = self.user_directory(user_id)
        await asyncio.to_thread(user_directory.mkdir, parents=True, exist_ok=True)
        temporary = user_directory / f".upload-{uuid4().hex}.tmp"

        def write_upload() -> int:
            size = 0
            with temporary.open("xb") as target:
                while True:
                    chunk = upload.file.read(1024 * 1024)
                    if not chunk:
                        break
                    size += len(chunk)
                    if size > self.maximum_bytes:
                        raise StructureFileTooLargeError(
                            f"Structure file exceeds {self.maximum_bytes} bytes"
                        )
                    target.write(chunk)
            if size == 0:
                raise EmptyStructureFileError("Structure file is empty")
            return size

        try:
            size = await asyncio.to_thread(write_upload)
            return temporary, size
        except Exception:
            temporary.unlink(missing_ok=True)
            raise
        finally:
            await upload.close()

    async def commit_temporary(self, temporary: Path, destination: Path) -> None:
        def copy_exclusive() -> None:
            destination.parent.mkdir(parents=True, exist_ok=True)
            with temporary.open("rb") as source, destination.open("xb") as target:
                shutil.copyfileobj(source, target, length=1024 * 1024)

        await asyncio.to_thread(copy_exclusive)

    async def move_exclusive(self, source: Path, destination: Path) -> None:
        def move() -> None:
            destination.parent.mkdir(parents=True, exist_ok=True)
            if destination.exists():
                raise FileExistsError(destination)
            os.replace(source, destination)

        await asyncio.to_thread(move)

    async def delete(self, path: Path) -> None:
        await asyncio.to_thread(path.unlink, missing_ok=True)

    async def stage_for_delete(self, path: Path) -> Path:
        staged = path.with_name(f".delete-{uuid4().hex}.tmp")
        await asyncio.to_thread(os.replace, path, staged)
        return staged


class StructureStorageComponent:
    name = "structure_storage"
    dependencies = ("application",)
    critical = True

    def __init__(self, settings: Settings) -> None:
        self._storage = StructureFileStorage(
            settings.structure_storage_dir, settings.structure_file_max_bytes
        )

    async def start(self, app: FastAPI) -> None:
        await self._storage.prepare()
        app.state.structure_storage = self._storage

    async def stop(self, app: FastAPI) -> None:
        if hasattr(app.state, "structure_storage"):
            del app.state.structure_storage

    async def check_health(
        self, app: FastAPI
    ) -> tuple[HealthStatus, str, dict[str, object]]:
        if not self._storage.root.is_dir():
            return HealthStatus.NOT_READY, "Structure storage directory is unavailable", {}
        return (
            HealthStatus.READY,
            "Structure storage is available",
            {"path": str(self._storage.root)},
        )
