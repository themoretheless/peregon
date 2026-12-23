# Peregon

Peregon is a visual data pipeline builder powered by Vue 3 and a
Rust/WebAssembly engine. It connects data sources, filters, field projections,
and output transformations into JSON, CSV, XML, SQL, or plain-text lists.

## Features

- Rust-powered JSON validation and formatting;
- automatic array discovery and field merging across objects;
- field selection and reordering;
- field-based filters with all/any matching logic;
- comma, semicolon, newline, and custom delimiters;
- empty-value skipping and deduplication;
- CSV-compatible value escaping;
- result copying and downloading;
- local auto-save for the current pipeline and quick presets for common workflows;
- processing in a dedicated Web Worker, so data never leaves the browser;
- a custom incremental syntax engine with no external editor dependency,
  supporting C#, Rust, JavaScript, TypeScript, Python, SQL, JSON, XML, YAML,
  Java, and INI;
- an extensible registry for custom languages, validators, and formatters;
- local line recomputation after edits, structural JSON/XML validation, and
  lossless JSON formatting.

## Local development

Requires Node.js 22.19+, Rust 1.96 with the `wasm32-unknown-unknown` target,
`wasm-pack`, and `wasm-bindgen-cli` 0.2.125. The build does not download the CLI,
and its version must match the `wasm-bindgen` pin in `wasm/Cargo.toml` exactly.

```bash
rustup target add wasm32-unknown-unknown
cargo install wasm-bindgen-cli --version 0.2.125 --locked
cargo fetch --manifest-path wasm/Cargo.toml --locked
npm install
npm run dev
```

`npm run dev` compiles the crate in `wasm/` to WebAssembly and then starts Vite.
Run the complete test suite with:

```bash
npm test
```

`npm run test:browser` opens the Pages build in an installed Chrome; set
`PEREGON_CHROME` to use another Chromium binary. `npm run bench:engine` measures
the engine.

## GitHub Pages

Deployment runs automatically from the `main` branch through GitHub Actions.
The complete test suite must pass first; it also runs on every pull request.
In the repository settings, select
**Settings → Pages → Source → GitHub Actions**.

To verify the static Pages build locally:

```bash
cargo fetch --manifest-path wasm/Cargo.toml --locked
npm run build:pages
```

## Architecture

- `src/` — Vue interface, background-process client, and Web Worker;
- [`themoretheless/tokenizer`](https://github.com/themoretheless/tokenizer) —
  a standalone `themoretheless-tokenizer` Rust crate pinned to an exact Git
  revision; Peregon converts its UTF-8 byte spans to UTF-16 offsets at the WASM
  boundary;
- `packages/syntax-engine/` — a standalone npm package with an extensible
  tokenization core, language profiles, diagnostics, and a JSON formatter; its
  public API is documented in
  [`packages/syntax-engine/README.md`](packages/syntax-engine/README.md);
- `wasm/` — Rust engine for data analysis and transformation;
- `worker/` — minimal Cloudflare Worker that serves the SPA;
- `src/flow/` — canvas model, block catalog, saved files, and per-branch source
  arrays, kept free of the DOM so tests can cover them;
- `tests/` — unit tests, production-build checks, and a browser smoke test.

The architecture boundary between the current Rust/WASM runtime and an
optional future DuckDB backend is documented in
[`docs/runtime-backends.md`](docs/runtime-backends.md).
