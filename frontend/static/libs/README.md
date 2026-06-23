# Locally vendored browser libraries

ProVR uses browser-native JavaScript ES modules and does not require Node.js, npm, Vite, Webpack, or a CDN at runtime.

## Three.js

- Approved release: `r184` (`0.184.0`)
- License: MIT
- Location: `three/r184/`
- Integrity record: `three/r184/MANIFEST.json`
- Runtime resolution: the production HTML shell exposes only `three` and `three/addons/` through a CSP-hashed import map.

The vendored source is upstream code and must not be edited. Upgrade, replacement, or addition of another rendering dependency requires a separately approved architecture task, updated hashes and licenses, real-browser representation regression tests, and rollback instructions.

Validate the current files with:

```text
python scripts/check_three_vendor.py
```
