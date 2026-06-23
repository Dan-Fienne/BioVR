"""SQLAlchemy repositories implementing the authoritative persistence boundaries."""

from __future__ import annotations

from datetime import datetime
from uuid import UUID

from sqlalchemy import delete, select
from sqlalchemy.ext.asyncio import AsyncSession

from backend.infrastructure.database.models import SessionModel, StructureFileModel, UserModel


class AccountRepository:
    def __init__(self, session: AsyncSession) -> None:
        self.session = session

    async def find_by_normalized_username(self, username: str) -> UserModel | None:
        result = await self.session.execute(
            select(UserModel).where(UserModel.normalized_username == username)
        )
        return result.scalar_one_or_none()

    async def add(self, user: UserModel) -> None:
        self.session.add(user)
        await self.session.flush()


class SessionRepository:
    def __init__(self, session: AsyncSession) -> None:
        self.session = session

    async def add(self, auth_session: SessionModel) -> None:
        self.session.add(auth_session)
        await self.session.flush()

    async def find_active_user(self, token_digest: str, now: datetime) -> UserModel | None:
        result = await self.session.execute(
            select(UserModel)
            .join(SessionModel, SessionModel.user_id == UserModel.id)
            .where(SessionModel.token_digest == token_digest, SessionModel.expires_at > now)
        )
        return result.scalar_one_or_none()

    async def delete_by_digest(self, token_digest: str) -> None:
        await self.session.execute(
            delete(SessionModel).where(SessionModel.token_digest == token_digest)
        )


class StructureRepository:
    def __init__(self, session: AsyncSession) -> None:
        self.session = session

    async def list_for_user(self, user_id: UUID) -> list[StructureFileModel]:
        result = await self.session.execute(
            select(StructureFileModel)
            .where(StructureFileModel.user_id == user_id)
            .order_by(
                StructureFileModel.created_at.desc(),
                StructureFileModel.stored_filename.asc(),
            )
        )
        return list(result.scalars().all())

    async def list_filenames(self, user_id: UUID) -> set[str]:
        result = await self.session.execute(
            select(StructureFileModel.stored_filename).where(
                StructureFileModel.user_id == user_id
            )
        )
        return set(result.scalars().all())

    async def find_owned(self, user_id: UUID, structure_id: UUID) -> StructureFileModel | None:
        result = await self.session.execute(
            select(StructureFileModel).where(
                StructureFileModel.id == structure_id,
                StructureFileModel.user_id == user_id,
            )
        )
        return result.scalar_one_or_none()

    async def add(self, structure: StructureFileModel) -> None:
        self.session.add(structure)
        await self.session.flush()

    async def delete(self, structure: StructureFileModel) -> None:
        await self.session.delete(structure)
        await self.session.flush()
