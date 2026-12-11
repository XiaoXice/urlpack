# Changelog

Both packages follow [semantic versioning](https://semver.org/) independently. The **wire format**
version is a separate thing: it is frozen at v1 (encoder revision `canonical-1`) and a change to it
would require a new magic character, not a version bump here.

Tags are prefixed per package: `js-v1.0.1` releases the npm package, `py-v1.0.1` the PyPI package.

## 1.0.0 — 2026-12-11

First public release of both packages. Wire Format v1, encoder revision `canonical-1`, frozen.

### Format and implementations

- JavaScript reference implementation: single-file UMD, pure ES5, zero dependencies, with
  TypeScript definitions. 60 tests under a hard 100% statement/branch/function/line coverage floor,
  including an optimality oracle written independently from the specification text, a round trip of
  all 65536 code units, and exhaustive single-character corruption.
- Python implementation, written independently from the same specification, zero dependencies.
  135 tests that depend on neither Node nor the shared fixture.
- `spec/SPEC.md` (English) and `spec/SPEC.zh-CN.md` (Chinese): the normative format specification,
  including Known-Answer vectors.

### Cross-language conformance

- `conformance/vectors.json`: language-neutral Known-Answer vectors (36 accept, 22 reject), with
  plaintext as UTF-16 code unit arrays so lone surrogates survive any language's JSON library.
  Generated from the specification by `tools/gen_vectors.js`, which refuses to write the file
  unless the reference implementation reproduces every expected ciphertext.
- `conformance/corpus.v1.jsonl`: 3656 frozen differential cases, a reproducible baseline that can
  be consumed without Node.
- `tools/diff.py` compares any implementation at four levels: Wire, Semantic, Canonical and
  Error-class. Current status: 0 mismatches at every level.

### Packaging and CI

- Published as `urlpack` on both npm and PyPI.
- CI on every push and pull request: both implementations across their supported versions, the
  JavaScript one also on Windows and macOS, plus cross-language conformance and packaging checks.
- Tag-triggered release workflows authenticated by OIDC trusted publishing. The npm side uses
  staged publishing: CI stages the version and a maintainer approves it with 2FA before it goes
  live.
