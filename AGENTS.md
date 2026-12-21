# AGENTS.md — AirSend-DIY

Start with [docs/HANDOFF.md](docs/HANDOFF.md) (branch `diy`). See [.ankotti/MEMORY.md](.ankotti/MEMORY.md), [docs/architecture.md](docs/architecture.md), and [DIY.md](DIY.md).

## Workflow Rules
- Follow the `upstream-fork` standard: keep `main` untouched for `Pabldi08/AirSend`, put custom modules under `diy/rust/` and `diy/admin-ui/`, and register every upstream file touch in `diy/registry.json`.
- UI uses `@ankotti/admin-ui@9.14.1` exclusively (`diy/admin-ui/`). Before finishing any UI change, run `npm --prefix diy/admin-ui run audit`, `npm --prefix diy/admin-ui run build`, and visually inspect 1440px light/dark + 390px narrow screenshots.
- Before finishing any change, run `node diy/check.mjs --doc`, `npm --prefix diy/admin-ui run audit`, `npm --prefix diy/admin-ui run build`, and `cargo test`.
- Keep all source files under `diy/` ≤ 500 lines and functions ≤ 80 lines.
