import pytest

from backend.domain.structures.errors import UnsupportedStructureFormatError
from backend.infrastructure.storage.structure_files import (
    choose_available_filename,
    normalize_structure_filename,
)


def test_normalize_structure_filename_preserves_user_visible_name() -> None:
    assert normalize_structure_filename("My Antibody.final.CIF") == "My Antibody.final.CIF"


def test_normalize_structure_filename_removes_directory_components() -> None:
    assert normalize_structure_filename("../../private/7BZ5.pdb") == "7BZ5.pdb"


def test_normalize_structure_filename_rejects_unsupported_extension() -> None:
    with pytest.raises(UnsupportedStructureFormatError):
        normalize_structure_filename("notes.txt")


def test_duplicate_names_receive_incrementing_suffix() -> None:
    occupied = {"7BZ5.pdb", "7BZ5_1.pdb", "7BZ5_2.pdb"}

    assert choose_available_filename("7BZ5.pdb", occupied) == "7BZ5_3.pdb"
