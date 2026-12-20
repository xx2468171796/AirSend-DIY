# AGENTS.md — AirSend-DIY

See [.ankotti/MEMORY.md](.ankotti/MEMORY.md), [docs/architecture.md](docs/architecture.md), and [DIY.md](DIY.md).

## Workflow Rules
- Follow the `upstream-fork` standard: keep `main` untouched for `Pabldi08/AirSend`, put all custom modules under `diy/rust/` and `diy/ui/`, and connect upstream files via registered single-line `// DIY hook` calls only.
- Before finishing any change, run `node diy/check.mjs --doc`, `npm --prefix ui test`, `npm --prefix ui run build`, and `cargo test`.
- Keep all source files under `diy/` ≤ 500 lines and functions ≤ 80 lines.
