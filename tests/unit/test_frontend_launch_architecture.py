from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]


def read(path: str) -> str:
    return (ROOT / path).read_text(encoding="utf-8")


def test_direct_vr_launch_uses_focused_collaborators() -> None:
    source = read("frontend/static/home/DirectVrLaunchCoordinator.js")
    assert "StartupDocumentFactory" in source
    assert "LaunchSourceCache" in source
    assert "HomeLaunchStateView" in source
    assert "ImmersiveApplicationHost" in source
    assert "this.#structuresApi" not in source
    assert "querySelectorAll(\"[data-start-design]" not in source


def test_launch_semantics_have_one_model() -> None:
    launch_model = read("frontend/static/app/launch/ProVRLaunchIntent.js")
    assert "ProVRLaunchIntentKind" in launch_model
    assert "StartupDocumentKind" in launch_model
    assert "ImmersiveEmptySceneMode" in launch_model
    assert "createImmersiveStartupPlan" in launch_model

    app = read("frontend/static/app/ProVRApplication.js")
    assert "createImmersiveStartupPlan" in app
    assert 'startupDocument?.kind === "blank-design"' not in app
    assert 'startupDocument?.kind === "deferred-text"' not in app


def test_runtime_features_consume_launch_model_not_local_string_policy() -> None:
    canvas = read("frontend/static/features/molecular-canvas/MolecularCanvasFeature.js")
    immersive = read("frontend/static/features/immersive-vr/ImmersiveVrFeature.js")
    assert "StartupDocumentKind" in canvas
    assert "isDeferredTextStartupDocument" in canvas
    assert "ImmersiveEmptySceneMode" in immersive
    assert '=== "structure-loading"' not in immersive
