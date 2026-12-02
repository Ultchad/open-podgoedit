# Technical guide (for developers)

This page holds the build, shell, CLI and local-development details that were
moved out of the [user-facing README](../../README.md). It is aimed at
developers and CI. User-facing setup lives in
[docs/development/setup.md](setup.md).

## Repo at a glance

- A reusable **Rust core** (`crates/`) that builds with only the standard
  library, plus thin shells that add their own dependencies:
  - **web** — React + Vite page, the Rust core compiled to WASM
    (`apps/web`).
  - **desktop** — Tauri 2 shell with a libusb transport (`apps/desktop`).
  - **android** — Android 8.0+ WebView shell with a USB Host bridge
    (`apps/android`).
- One version, one changelog and one tag for every target; support is tiered.

## Building

```sh
cargo fmt --all -- --check
cargo clippy --workspace --all-targets -- -D warnings
cargo test --workspace
```

The core crates use **only the Rust standard library**, so they build offline.

## Trying the read-only CLI core

`podgo-probe` parses a raw `l6-helix` preset blob and verifies that a local
re-encode is byte-identical. With `--setlist`, it parses a captured streamed
setlist and prints entries in slot order. It never opens a USB device.

```sh
cargo run -p podgo-cli -- fixtures/spec02_obj22_blob.bin
cargo run -p podgo-cli -- --setlist fixtures/user_setlist.bin
```

Exit code `0` means the blob parsed and round-tripped exactly; `1` means the
blob is malformed or the round-trip differs (do not write it back); `2` is a
usage error.

## The web app (local development)

```sh
rustup target add wasm32-unknown-unknown
cargo install wasm-bindgen-cli --version 0.2.130
cd apps/web
npm install
# cargo build (WASM) + wasm-bindgen → src/wasm, then Vite dev server:
npm run dev
```

Open <http://127.0.0.1:5173>. The `npm run wasm` step regenerates the WASM
binding; `npm run fixtures` copies test fixtures. See
[apps/web/README.md](../../apps/web/README.md) for details and troubleshooting.

### Web test commands

```sh
cd apps/web
npm run test:wasm    # Rust WASM tests on the host
npm run test:smoke   # WASM instantiated in Node
npx playwright install chromium
npm run test:browser # headless browser suite
npm run build        # TypeScript check + production bundle
npm run preview      # serve dist/ locally
```

## Docker

The root `Dockerfile` runs Rust → WASM → Node → nginx:

```sh
docker compose up --build   # http://127.0.0.1:8080
```

## Usage of the WASM core

- **`moveChainEntry(bytes, from, to)`** — move one processing block inside an
  `l6-helix` container (**raw** indices; input is `0`). It splices the chain,
  the per-snapshot enables, the footswitch targets and the controller targets,
  preserves unknown bytes, and re-encodes with the captured offset table. It
  refuses the input/output stages.
- Write flows in `apps/web/wasm/src/write.rs` own the handshake, the frame and
  the status decoding; the JS layer only moves bytes and retries.

## Continuous integration

`.github/workflows/ci.yml` runs Rust formatting, Clippy and offline tests, the
WASM host tests, the TypeScript build and the Playwright browser suite on PRs
and pushes to `dev`/`main`.

`.github/workflows/pages.yml` publishes the static build to GitHub Pages on
every push to `main`.

## Architecture and design docs

| Area | Start here |
|---|---|
| Requirements | [docs/architecture/requirements.md](../architecture/requirements.md) |
| Decision records (ADRs) | [docs/architecture/decision-records/](../architecture/decision-records/) |
| Platform support matrix | [docs/architecture/platform-support-matrix.md](../architecture/platform-support-matrix.md) |
| Shell contract | [docs/architecture/shell-contract.md](../architecture/shell-contract.md) |
| Protocol | [docs/reverse-engineering/protocol-specification.md](../reverse-engineering/protocol-specification.md) |
| Roadmap / exit criteria | [docs/roadmap.md](../roadmap.md) |
| Manual (hardware) test list | `manual-testing-todo.md` (local, not in the repository) |