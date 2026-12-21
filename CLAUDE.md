# CLAUDE.md — AirSend-DIY

@.ankotti/MEMORY.md

## Start Here
- Handoff status, open items and pitfalls: [docs/HANDOFF.md](docs/HANDOFF.md) (work on branch `diy`)

## Architecture & DIY Rules
- Full architecture design: [docs/architecture.md](docs/architecture.md)
- Upstream fork rules & hook manifest: [DIY.md](DIY.md) and [diy/registry.json](diy/registry.json)
- Code map: [docs/codemap/overview.md](docs/codemap/overview.md)

## Hard Constraints
1. `main` tracks pristine upstream `Pabldi08/AirSend`; never commit directly to `main`. All custom work goes on `diy`.
2. Upstream files receive **one-line `// DIY hook` calls** (or registered build/protocol entries in `diy/registry.json`). Custom Rust and UI logic lives under `diy/rust/` and `diy/admin-ui/`.
3. Every UI page in `diy/admin-ui/src/` uses `@ankotti/admin-ui@9.14.1` templates (`T01–T17`) and must pass `npm --prefix diy/admin-ui run audit` with 0 errors and 0 warnings.
4. Keep every source file under `diy/` ≤ 500 lines and every function ≤ 80 lines.

## Commands
- Self-check & regenerate `DIY.md`: `node diy/check.mjs --doc`
- Frontend audit & build: `npm --prefix diy/admin-ui run audit && npm --prefix diy/admin-ui run build`
- Rust tests & release build: `cargo test -p airsend-diy -p cap-core -p airsend-engine && cargo build --release -p conexion-airplay`
