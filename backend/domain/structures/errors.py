"""Structure-library domain failures."""


class StructureLibraryError(Exception):
    """Base structure-library failure."""


class StructureNotFoundError(StructureLibraryError):
    """Raised when a structure is absent or not owned by the current user."""


class UnsupportedStructureFormatError(StructureLibraryError):
    """Raised when a file extension is not a supported structure format."""


class InvalidStructureFilenameError(StructureLibraryError):
    """Raised when a filename cannot be safely represented."""


class EmptyStructureFileError(StructureLibraryError):
    """Raised when an uploaded file has no content."""


class StructureFileTooLargeError(StructureLibraryError):
    """Raised when a structure exceeds the configured upload limit."""
