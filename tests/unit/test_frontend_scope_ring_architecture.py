from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]


def read(path: str) -> str:
    return (ROOT / path).read_text(encoding="utf-8")


def test_vr_scope_ring_uses_shared_selection_projection_runtime() -> None:
    runtime = read("frontend/static/features/molecular-interaction/MolecularInteractionRuntime.js")
    canvas_feature = read("frontend/static/features/molecular-canvas/MolecularCanvasFeature.js")

    assert "SelectionProjection" in runtime
    assert "ScopeRingPresenter" in runtime
    assert "MolecularFocusOverlay" in runtime
    assert "SpatialTooltipPresenter" in runtime
    assert "SelectionManager remains the" in runtime
    assert "new MolecularInteractionRuntime" in canvas_feature
    assert "this.#desktopControlsEnabled" in canvas_feature
    assert "new ScopeRingPresenter" not in canvas_feature
    assert "new MolecularFocusOverlay" not in canvas_feature


def test_xr_targeting_reuses_pick_registry_and_scope_ring_presenter() -> None:
    raycaster = read("frontend/static/interaction/xr/XrMolecularTargetRaycaster.js")
    scope_controller = read("frontend/static/interaction/xr/XrScopeInteractionController.js")
    scope_ring = read("frontend/static/interaction/spatial-ui/ScopeRingPresenter.js")

    assert "PickRegistry" in raycaster
    assert "this.#pickRegistry.resolve" in raycaster
    assert "resolveRayFromPose" in scope_ring
    assert "handleActivateHit" in scope_controller
    assert "handleScopeActivate" in scope_controller
    assert "SelectionManager" in scope_controller
    assert "never mutates molecular coordinates" in scope_controller


def test_immersive_feature_delegates_scope_state_and_molecular_manipulation() -> None:
    immersive = read("frontend/static/features/immersive-vr/ImmersiveVrFeature.js")
    controller = read("frontend/static/interaction/xr/XrMolecularManipulationController.js")

    assert "XrScopeInteractionController" in immersive
    assert "XrMolecularTargetRaycaster" in immersive
    assert "XrMolecularManipulationController" in immersive
    assert "setSpatialInteractionUiEnabled(true)" in immersive
    assert "beginMolecularManipulation" not in immersive
    assert "updateMolecularManipulationFromPose" not in immersive
    assert "SelectionManager remains the" in controller
    assert "beginMolecularManipulation" in controller
    assert "updateMolecularManipulationFromPose" in controller


def test_scope_ring_architecture_is_documented() -> None:
    doc = read("docs/VR_SCOPE_RING_ARCHITECTURE.md")
    assert "SelectionManager" in doc
    assert "ScopeHierarchyResolver" in doc
    assert "XrMolecularTargetRaycaster" in doc
    assert "XrScopeInteractionController" in doc
    assert "不实现 Action Ring" in doc
