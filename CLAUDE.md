# CLAUDE.md — AirSend-DIY

@.ankotti/MEMORY.md

## Architecture & DIY Rules
- Full architecture design: [docs/architecture.md](docs/architecture.md)
- Upstream fork rules & hook manifest: [DIY.md](DIY.md) and [diy/registry.json](diy/registry.json)
- Code map: [docs/codemap/overview.md](docs/codemap/overview.md)

## Hard Constraints
1. `main` tracks pristine upstream `Pabldi08/AirSend`; never commit directly to `main`. All custom work goes on `diy`.
2. Upstream files receive **one-line `// DIY hook` calls only**. All custom Rust and UI logic lives under `diy/rust/` and `diy/ui/`.
3. Every touch of an upstream file must be registered in `diy/registry.json` and pass `node diy/check.mjs`.
4. Keep every file under `diy/` ≤ 500 lines and every function ≤ 80 lines.

## Commands
- Self-check & regenerate `DIY.md`: `node diy/check.mjs --doc`
- Frontend tests & build: `npm --prefix ui test && npm --prefix ui run build`
- Rust tests & release build (with `D:\BuildEnv\cargo\bin` in PATH): `cargo test --workspace && cargo build --release -p airsend`
