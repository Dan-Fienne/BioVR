"""Structure-library API schemas."""

from datetime import datetime
from uuid import UUID

from pydantic import BaseModel


class StructureFileResponse(BaseModel):
    id: UUID
    filename: str
    original_filename: str
    file_format: str
    file_size: int
    created_at: datetime
    updated_at: datetime


class StructureListResponse(BaseModel):
    structures: list[StructureFileResponse]


class StructureUploadResponse(BaseModel):
    structures: list[StructureFileResponse]


class RenameStructureRequest(BaseModel):
    filename: str
