"""Authenticated structure library API."""

from __future__ import annotations

from pathlib import Path
from urllib.parse import quote
from uuid import UUID

from anyio import to_thread
from fastapi import APIRouter, Depends, File, UploadFile
from fastapi.responses import FileResponse, PlainTextResponse

from backend.application.structures.service import StructureLibraryService
from backend.core.error_contract import ErrorCode
from backend.core.errors import AppError
from backend.domain.accounts.entities import Account
from backend.domain.structures.entities import StructureFile
from backend.domain.structures.errors import (
    EmptyStructureFileError,
    InvalidStructureFilenameError,
    StructureFileTooLargeError,
    StructureNotFoundError,
    UnsupportedStructureFormatError,
)
from backend.interfaces.api.dependencies import get_structure_service, require_account
from backend.interfaces.api.schemas.structures import (
    RenameStructureRequest,
    StructureFileResponse,
    StructureListResponse,
    StructureUploadResponse,
)

router = APIRouter(prefix="/structures", tags=["structures"])


def _filename_header(filename: str) -> str:
    return quote(filename, safe="")


def _read_text_file(path: Path) -> str:
    return path.read_text(encoding="utf-8", errors="replace")


def _response(item: StructureFile) -> StructureFileResponse:
    return StructureFileResponse(
        id=item.id,
        filename=item.stored_filename,
        original_filename=item.original_filename,
        file_format=item.file_format,
        file_size=item.file_size,
        created_at=item.created_at,
        updated_at=item.updated_at,
    )


def _map_structure_error(error: Exception) -> AppError:
    if isinstance(error, StructureNotFoundError):
        return AppError(
            code=ErrorCode.NOT_FOUND,
            message="Structure was not found",
            status_code=404,
        )
    if isinstance(error, UnsupportedStructureFormatError):
        return AppError(
            code=ErrorCode.UNSUPPORTED_MEDIA_TYPE,
            message=str(error),
            status_code=415,
        )
    if isinstance(error, StructureFileTooLargeError):
        return AppError(
            code=ErrorCode.PAYLOAD_TOO_LARGE,
            message=str(error),
            status_code=413,
        )
    if isinstance(error, (InvalidStructureFilenameError, EmptyStructureFileError)):
        return AppError(
            code=ErrorCode.INVALID_REQUEST,
            message=str(error),
            status_code=400,
        )
    raise error


@router.get("", response_model=StructureListResponse)
async def list_structures(
    account: Account = Depends(require_account),
    structures: StructureLibraryService = Depends(get_structure_service),
) -> StructureListResponse:
    items = await structures.list_structures(account.id)
    return StructureListResponse(structures=[_response(item) for item in items])


@router.post("", response_model=StructureUploadResponse, status_code=201)
async def upload_structure(
    file: UploadFile = File(...),
    account: Account = Depends(require_account),
    structures: StructureLibraryService = Depends(get_structure_service),
) -> StructureUploadResponse:
    try:
        created = await structures.upload(account.id, file)
    except (
        UnsupportedStructureFormatError,
        StructureFileTooLargeError,
        InvalidStructureFilenameError,
        EmptyStructureFileError,
    ) as error:
        raise _map_structure_error(error) from error
    return StructureUploadResponse(structures=[_response(created)])


@router.patch("/{structure_id}", response_model=StructureFileResponse)
async def rename_structure(
    structure_id: UUID,
    payload: RenameStructureRequest,
    account: Account = Depends(require_account),
    structures: StructureLibraryService = Depends(get_structure_service),
) -> StructureFileResponse:
    try:
        item = await structures.rename(account.id, structure_id, payload.filename)
    except (
        StructureNotFoundError,
        UnsupportedStructureFormatError,
        InvalidStructureFilenameError,
    ) as error:
        raise _map_structure_error(error) from error
    return _response(item)


@router.get("/{structure_id}/content")
async def download_structure(
    structure_id: UUID,
    account: Account = Depends(require_account),
    structures: StructureLibraryService = Depends(get_structure_service),
) -> FileResponse:
    try:
        stored = await structures.get_owned(account.id, structure_id)
    except StructureNotFoundError as error:
        raise _map_structure_error(error) from error
    return FileResponse(
        path=stored.path,
        filename=stored.structure.stored_filename,
        media_type="application/octet-stream",
        headers={"X-ProVR-Filename": _filename_header(stored.structure.stored_filename)},
    )


@router.get("/{structure_id}/source")
async def read_structure_source(
    structure_id: UUID,
    account: Account = Depends(require_account),
    structures: StructureLibraryService = Depends(get_structure_service),
) -> PlainTextResponse:
    try:
        stored = await structures.get_owned(account.id, structure_id)
    except StructureNotFoundError as error:
        raise _map_structure_error(error) from error
    text = await to_thread.run_sync(_read_text_file, stored.path)
    return PlainTextResponse(
        text,
        media_type="text/plain; charset=utf-8",
        headers={
            "Cache-Control": "no-store",
            "X-ProVR-Filename": _filename_header(stored.structure.stored_filename),
            "X-ProVR-Content-Role": "structure-source",
        },
    )


@router.delete("/{structure_id}", status_code=204)
async def delete_structure(
    structure_id: UUID,
    account: Account = Depends(require_account),
    structures: StructureLibraryService = Depends(get_structure_service),
) -> None:
    try:
        await structures.delete(account.id, structure_id)
    except StructureNotFoundError as error:
        raise _map_structure_error(error) from error
