# Changelog

Both packages follow [semantic versioning](https://semver.org/) independently. The **wire format**
version is a separate thing: it is frozen at v1 (encoder revision `canonical-1`) and a change to it
would require a new magic character, not a version bump here.

Tags are prefixed per package: `js-v1.0.1` releases the npm package, `py-v1.0.1` the PyPI package.

## Unreleased

Repository and tooling only — no change to either implementation's output.

### Added

- `conformance/vectors.json`: language-neutral Known-Answer vectors (36 accept, 22 reject), with
  plaintext as UTF-16 code unit arrays so lone surrogates survive any language's JSON library.
  Generated from the specification by `tools/gen_vectors.js`, which refuses to write the file
  unless the reference implementation reproduces every expected ciphertext.
- `conformance/corpus.v1.jsonl`: 3656 frozen differential cases, so the cross-language comparison
  has a reproducible baseline that needs no Node to consume.
- `python/tests/`: 135 Python-side tests that depend on neither Node nor the shared fixture.
- Python API parity: `is_packed()`, `is_canonical()`, `FORMAT_VERSION`, `ENCODER_REVISION`,
  `MAX_DICT`, `__version__`, `__all__`.
- TypeScript definitions (`js/index.d.ts`), shipped with the npm package.
- `python/pyproject.toml`: the Python implementation is now installable from PyPI.
- CI on every push and pull request: both implementations across their supported versions, the
  JavaScript one also on Windows and macOS, plus cross-language conformance and packaging checks.
- Tag-triggered release workflows for npm and PyPI, authenticated by OIDC trusted publishing. The
  npm side uses staged publishing: CI stages the version and a maintainer approves it with 2FA
  before it goes live.

### Changed

- Repository restructured into `js/`, `python/`, `spec/`, `conformance/` and `tools/`.
- `tools/gen_corpus.js` emits dictionaries once in a leading meta record instead of inlining them
  on every line, and takes a rounds argument. The generated cases are unchanged for a given seed.
- Documentation is now English first; the Chinese originals live alongside as `*.zh-CN.md`.

## 1.0.0

Initial release. Wire Format v1, encoder revision `canonical-1`, frozen.

- JavaScript reference implementation: single-file UMD, pure ES5, zero dependencies.
- Python implementation written independently from the specification.
- `SPEC.md`: normative format specification with Known-Answer vectors.
