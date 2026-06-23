"""Authentication API schemas."""

from datetime import datetime
from uuid import UUID

from pydantic import BaseModel, ConfigDict


class RegisterRequest(BaseModel):
    model_config = ConfigDict(str_strip_whitespace=False)

    username: str
    password: str
    password_confirmation: str


class LoginRequest(BaseModel):
    model_config = ConfigDict(str_strip_whitespace=False)

    username: str
    password: str


class AccountResponse(BaseModel):
    id: UUID
    username: str
    created_at: datetime


class SessionResponse(BaseModel):
    authenticated: bool
    account: AccountResponse | None
