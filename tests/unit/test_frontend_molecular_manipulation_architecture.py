from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]


def read(path: str) -> str:
    return (ROOT / path).read_text(encoding="utf-8")


def test_xr_molecular_manipulation_reuses_project_manipulation_pipeline() -> None:
    controller = read("frontend/static/interaction/xr/XrMolecularManipulationController.js")

    assert "MolecularManipulationTargetFactory" in controller
    assert "SelectionScopeKind" in controller
    assert "beginMolecularManipulation" in controller
    assert "updateMolecularManipulationFromPose" in controller
    assert "releaseMolecularManipulation" in controller
    assert "cancelMolecularManipulation" in controller
    assert "owns no molecular coordinates and no selection state" in controller
    assert "ProjectSession" not in controller
    assert "new SpatialManipulationManager" not in controller


def test_immersive_vr_feature_uses_thin_xr_manipulation_adapter() -> None:
    immersive = read("frontend/static/features/immersive-vr/ImmersiveVrFeature.js")

    assert "XrMolecularManipulationController" in immersive
    assert "#molecularManipulationController" in immersive
    assert "molecularManipulation" in immersive
    assert "beginMolecularManipulation" not in immersive
    assert "releaseMolecularManipulation" not in immersive
    assert "cancelMolecularManipulation" not in immersive


def test_protein_scope_preserves_view_while_chain_residue_use_scientific_pipeline() -> None:
    controller = read("frontend/static/interaction/xr/XrMolecularManipulationController.js")

    assert "Protein scope keeps whole-structure observation semantics" in controller
    assert "SelectionScopeKind.CHAIN" in controller
    assert "SelectionScopeKind.RESIDUE" in controller
    assert "MolecularCoordinateTargetKind.CHAIN" in controller
    assert "MolecularCoordinateTargetKind.RESIDUE" in controller
    assert "MOVE_SECONDARY_STRUCTURE_ELEMENT" in controller
    # Loop residues are selected by the existing policy default rather than this XR adapter.
    assert "RESHAPE_LOCAL_CONFORMATION" not in controller


def test_vr_molecular_manipulation_architecture_is_documented() -> None:
    doc = read("docs/VR_MOLECULAR_MANIPULATION_ARCHITECTURE.md")

    assert "XrMolecularManipulationController" in doc
    assert "SpatialManipulationManager" in doc
    assert "ProjectSession" in doc
    assert "Protein scope" in doc
    assert "Chain" in doc
    assert "Residue" in doc
