"""Structure-library value objects."""

from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime
from pathlib import Path
from uuid import UUID


@dataclass(frozen=True, slots=True)
class StructureFile:
    id: UUID
    user_id: UUID
    original_filename: str
    stored_filename: str
    file_format: str
    file_size: int
    created_at: datetime
    updated_at: datetime


@dataclass(frozen=True, slots=True)
class StoredStructure:
    structure: StructureFile
    path: Path
