# ProVR

ProVR is a browser-native ES Modules molecular workspace backed by FastAPI and PostgreSQL.
The repository deliberately does not use Node.js, npm, Vite, Webpack, TypeScript, or a frontend bundler.

## Requirements

- Python 3.12 or 3.13
- PostgreSQL
- A database and account with permission to create tables

## First setup

```bash
python -m venv .venv
# Windows: .venv\Scripts\activate
# macOS/Linux: source .venv/bin/activate
python -m pip install -e ".[dev]"
```

Copy `.env.example` to `.env` and set `PROVR_DATABASE_URL` for your PostgreSQL instance.
Then create the schema:

```bash
alembic upgrade head
```

Validate the runtime configuration and start ProVR:

```bash
provr verify-config
provr serve --host 127.0.0.1 --port 8000
```

Open `http://127.0.0.1:8000`.

Immersive VR requires a WebXR-capable headset browser and a secure HTTPS origin (localhost remains suitable for local desktop development). The formal product path is `Home → Start a New Design/Open in VR/Open Snapshot → immersive space`; the retired desktop test workspace is not part of the user flow. Server structures use `/source` for internal VR loading and `/content` only for human file downloads. Structure launch now attaches the XR session before fetching and importing structure text, so headsets receive the ProVR immersive first frame before molecular preparation begins. The current VR increment provides a blank Design VR scene for headset diagnostics, Cartoon-first presentation, clear whole-structure ray acquisition, one-/two-hand observation manipulation, Scope Ring target selection, and Chain/Residue molecular manipulation through the shared ProjectSession pipeline. See `docs/VR_WHOLE_STRUCTURE_MANIPULATION.md`, `docs/VR_LAUNCH_ARCHITECTURE.md`, `docs/VR_SCOPE_RING_ARCHITECTURE.md`, and `docs/VR_MOLECULAR_MANIPULATION_ARCHITECTURE.md`.

## Persistent data

- PostgreSQL stores users, sessions, and structure metadata.
- Uploaded PDB/CIF files are stored under `PROVR_STRUCTURE_STORAGE_PATH`.
- User-visible filenames are preserved. Duplicate names become `_1`, `_2`, and so on.
- The storage directory is intentionally excluded from Git.

## Validation

```bash
ruff check backend migrations tests
mypy backend migrations
pytest
```

The architectural and product constraints in `docs/` are mandatory before changing code.
