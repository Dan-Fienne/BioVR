"""Account registration, login, and session application service."""

from __future__ import annotations

from datetime import UTC, datetime, timedelta

from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from backend.domain.accounts.entities import Account, AuthenticatedSession
from backend.domain.accounts.errors import (
    EmptyCredentialError,
    InvalidCredentialsError,
    PasswordConfirmationError,
    UsernameAlreadyExistsError,
)
from backend.infrastructure.database.models import SessionModel, UserModel
from backend.infrastructure.database.repositories import AccountRepository, SessionRepository
from backend.infrastructure.security.passwords import PasswordHasher
from backend.infrastructure.security.session_tokens import (
    create_session_token,
    digest_session_token,
)


def normalize_username(username: str) -> tuple[str, str]:
    display = username.strip()
    if not display:
        raise EmptyCredentialError("Username must not be empty")
    return display, display.casefold()


class AuthenticationService:
    def __init__(
        self,
        *,
        session: AsyncSession,
        password_hasher: PasswordHasher,
        session_lifetime: timedelta,
    ) -> None:
        self._session = session
        self._accounts = AccountRepository(session)
        self._sessions = SessionRepository(session)
        self._passwords = password_hasher
        self._session_lifetime = session_lifetime

    async def register(
        self, *, username: str, password: str, password_confirmation: str
    ) -> AuthenticatedSession:
        display, normalized = normalize_username(username)
        if password == "":
            raise EmptyCredentialError("Password must not be empty")
        if password != password_confirmation:
            raise PasswordConfirmationError("Passwords do not match")
        if await self._accounts.find_by_normalized_username(normalized) is not None:
            raise UsernameAlreadyExistsError("Username is already in use")

        now = datetime.now(UTC)
        user = UserModel(
            username=display,
            normalized_username=normalized,
            password_hash=self._passwords.hash(password),
            created_at=now,
            updated_at=now,
        )
        try:
            await self._accounts.add(user)
            authenticated = await self._create_session(user, now)
            await self._session.commit()
        except IntegrityError as exc:
            await self._session.rollback()
            raise UsernameAlreadyExistsError("Username is already in use") from exc
        return authenticated

    async def login(self, *, username: str, password: str) -> AuthenticatedSession:
        _, normalized = normalize_username(username)
        if password == "":
            raise InvalidCredentialsError("Username or password is incorrect")
        user = await self._accounts.find_by_normalized_username(normalized)
        if user is None or not self._passwords.verify(password, user.password_hash):
            raise InvalidCredentialsError("Username or password is incorrect")
        now = datetime.now(UTC)
        authenticated = await self._create_session(user, now)
        await self._session.commit()
        return authenticated

    async def resolve_account(self, token: str) -> Account | None:
        if not token:
            return None
        user = await self._sessions.find_active_user(
            digest_session_token(token), datetime.now(UTC)
        )
        return self._to_account(user) if user is not None else None

    async def logout(self, token: str) -> None:
        if token:
            await self._sessions.delete_by_digest(digest_session_token(token))
            await self._session.commit()

    async def _create_session(self, user: UserModel, now: datetime) -> AuthenticatedSession:
        token = create_session_token()
        expires_at = now + self._session_lifetime
        await self._sessions.add(
            SessionModel(
                user_id=user.id,
                token_digest=digest_session_token(token),
                created_at=now,
                expires_at=expires_at,
            )
        )
        return AuthenticatedSession(
            account=self._to_account(user), token=token, expires_at=expires_at
        )

    @staticmethod
    def _to_account(user: UserModel) -> Account:
        return Account(id=user.id, username=user.username, created_at=user.created_at)
