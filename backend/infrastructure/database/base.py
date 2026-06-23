"""Shared SQLAlchemy declarative metadata for ProVR persistence."""

from sqlalchemy.orm import DeclarativeBase


class Base(DeclarativeBase):
    """Base class for all persistent ProVR entities."""
