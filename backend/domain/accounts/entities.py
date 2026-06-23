"""Account value objects exposed by the application layer."""

from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime
from uuid import UUID


@dataclass(frozen=True, slots=True)
class Account:
    id: UUID
    username: str
    created_at: datetime


@dataclass(frozen=True, slots=True)
class AuthenticatedSession:
    account: Account
    token: str
    expires_at: datetime
