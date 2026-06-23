"""Authenticated server structure-library application service."""

from __future__ import annotations

from datetime import UTC, datetime
from pathlib import Path
from uuid import UUID

from fastapi import UploadFile
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from backend.domain.structures.entities import StoredStructure, StructureFile
from backend.domain.structures.errors import StructureNotFoundError
from backend.infrastructure.database.models import StructureFileModel
from backend.infrastructure.database.repositories import StructureRepository
from backend.infrastructure.storage.structure_files import (
    StructureFileStorage,
    choose_available_filename,
    normalize_structure_filename,
)


class StructureLibraryService:
    def __init__(
        self,
        *,
        session: AsyncSession,
        storage: StructureFileStorage,
    ) -> None:
        self._session = session
        self._repository = StructureRepository(session)
        self._storage = storage

    async def list_structures(self, user_id: UUID) -> list[StructureFile]:
        models = await self._repository.list_for_user(user_id)
        return [self._to_entity(item) for item in models]

    async def upload(self, user_id: UUID, upload: UploadFile) -> StructureFile:
        original_filename = normalize_structure_filename(upload.filename or "")
        temporary, size = await self._storage.write_temporary(user_id, upload)
        try:
            for _ in range(1000):
                occupied = await self._repository.list_filenames(user_id)
                occupied.update(
                    path.name
                    for path in self._storage.user_directory(user_id).glob("*")
                    if not path.name.startswith(".")
                )
                stored_filename = choose_available_filename(original_filename, occupied)
                now = datetime.now(UTC)
                model = StructureFileModel(
                    user_id=user_id,
                    original_filename=original_filename,
                    stored_filename=stored_filename,
                    file_format=Path(stored_filename).suffix.lower().lstrip("."),
                    file_size=size,
                    created_at=now,
                    updated_at=now,
                )
                destination = self._storage.path_for(user_id, stored_filename)
                destination_created = False
                try:
                    await self._repository.add(model)
                    await self._storage.commit_temporary(temporary, destination)
                    destination_created = True
                    await self._session.commit()
                    return self._to_entity(model)
                except FileExistsError:
                    await self._session.rollback()
                    continue
                except IntegrityError:
                    await self._session.rollback()
                    if destination_created:
                        await self._storage.delete(destination)
                    continue
                except Exception:
                    await self._session.rollback()
                    if destination_created:
                        await self._storage.delete(destination)
                    raise
            raise RuntimeError("Unable to allocate a unique structure filename")
        finally:
            await self._storage.delete(temporary)

    async def get_owned(self, user_id: UUID, structure_id: UUID) -> StoredStructure:
        model = await self._repository.find_owned(user_id, structure_id)
        if model is None:
            raise StructureNotFoundError("Structure was not found")
        path = self._storage.path_for(user_id, model.stored_filename)
        if not path.is_file():
            raise StructureNotFoundError("Structure file is unavailable")
        return StoredStructure(structure=self._to_entity(model), path=path)

    async def rename(self, user_id: UUID, structure_id: UUID, requested_name: str) -> StructureFile:
        model = await self._repository.find_owned(user_id, structure_id)
        if model is None:
            raise StructureNotFoundError("Structure was not found")
        normalized = normalize_structure_filename(requested_name)
        original_suffix = Path(model.stored_filename).suffix.lower()
        requested_path = Path(normalized)
        if requested_path.suffix.lower() != original_suffix:
            normalized = f"{requested_path.stem}{original_suffix}"

        occupied = await self._repository.list_filenames(user_id)
        occupied.discard(model.stored_filename)
        occupied.update(
            path.name
            for path in self._storage.user_directory(user_id).glob("*")
            if not path.name.startswith(".") and path.name != model.stored_filename
        )
        stored_filename = choose_available_filename(normalized, occupied)
        if stored_filename == model.stored_filename:
            return self._to_entity(model)

        source = self._storage.path_for(user_id, model.stored_filename)
        destination = self._storage.path_for(user_id, stored_filename)
        await self._storage.move_exclusive(source, destination)
        previous_name = model.stored_filename
        try:
            model.stored_filename = stored_filename
            model.updated_at = datetime.now(UTC)
            await self._session.commit()
        except Exception:
            await self._session.rollback()
            await self._storage.move_exclusive(
                destination, self._storage.path_for(user_id, previous_name)
            )
            raise
        return self._to_entity(model)

    async def delete(self, user_id: UUID, structure_id: UUID) -> None:
        model = await self._repository.find_owned(user_id, structure_id)
        if model is None:
            raise StructureNotFoundError("Structure was not found")
        path = self._storage.path_for(user_id, model.stored_filename)
        staged = await self._storage.stage_for_delete(path)
        try:
            await self._repository.delete(model)
            await self._session.commit()
        except Exception:
            await self._session.rollback()
            await self._storage.move_exclusive(staged, path)
            raise
        await self._storage.delete(staged)

    @staticmethod
    def _to_entity(model: StructureFileModel) -> StructureFile:
        return StructureFile(
            id=model.id,
            user_id=model.user_id,
            original_filename=model.original_filename,
            stored_filename=model.stored_filename,
            file_format=model.file_format,
            file_size=model.file_size,
            created_at=model.created_at,
            updated_at=model.updated_at,
        )
