# UrlPack

[![CI](https://github.com/XiaoXice/urlpack/actions/workflows/ci.yml/badge.svg)](https://github.com/XiaoXice/urlpack/actions/workflows/ci.yml)
[![npm](https://img.shields.io/npm/v/urlpack.svg?label=npm)](https://www.npmjs.com/package/urlpack)
[![PyPI](https://img.shields.io/pypi/v/urlpack.svg?label=PyPI)](https://pypi.org/project/urlpack/)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

*[中文说明](README.zh-CN.md)*

A string compressor built for URL text: it takes any string and produces one made only of
`A-Z a-z 0-9 - _`.

```js
const codec = UrlPack.create(['https://', 'www.', '.com/', '?utm_source=']);
codec.compress('https://www.example.com/path?utm_source=google&id=12345');
// 'U1ANQIOIwi0NQ…'
```

- Typical URLs (20–200 characters) compress to **65–85%** of their original length, lower with a
  domain dictionary. High-entropy fragments — JWTs, UUIDs, percent-encoding — get a dedicated RUN
  encoding instead of bloating.
- **Deterministic across languages.** The same input, dictionary and configuration produce a
  character-for-character identical result in every implementation, on every platform. This is
  enforced on every commit, not assumed.
- **Append-only dictionary.** Up to 256 entries; appending to the end never changes the output of
  inputs that do not contain the new entries, and old ciphertexts always decode under a newer
  dictionary.
- **Decidable.** Magic byte + 12-bit checksum + strict trailing checks: a random string is mistaken
  for valid ciphertext with probability about 1 in 260,000.
- Any UTF-16 code unit round-trips losslessly, lone surrogates included.

The format is frozen as **Wire Format v1 / encoder canonical-1**. See [`spec/SPEC.md`](spec/SPEC.md).

## Install

```sh
npm install urlpack      # JavaScript — pure ES5, zero dependencies, types included
pip install urlpack      # Python — zero dependencies
```

JavaScript usage is in [`js/README.md`](js/README.md), Python in [`python/README.md`](python/README.md).

## What it is for

Anywhere a string has to survive inside a URL and you would rather it were shorter: share links
carrying state, tracking parameters, cache keys, QR codes, deep links. It is not a general-purpose
compressor — it beats gzip on 20–200 character URLs precisely because it gives up streaming,
framing and adaptivity in exchange for a static code table tuned to URL text.

It is **not** encryption and **not** integrity protection. See [SECURITY.md](SECURITY.md), which
also covers the `maxLength` guard you want when decoding untrusted input.

## Repository layout

```
spec/          the normative specification — SPEC.md (English) and SPEC.zh-CN.md (Chinese original)
conformance/   language-neutral test data derived from the spec: vectors.json, corpus.v1.jsonl
js/            JavaScript implementation          -> npm
python/        Python implementation              -> PyPI
tools/         corpus generator + cross-language differential comparison
```

The specification is the source of truth; the implementations follow it. Everything shared between
languages lives in `spec/` and `conformance/`, so adding a third implementation does not mean
depending on the first two.

## Cross-language conformance

The two implementations were written separately from the same specification, and agreement is
checked mechanically at four levels:

| Level | Requirement | Who must satisfy it |
| --- | --- | --- |
| Wire | accept/reject decisions match | every implementation |
| Semantic | decoded UTF-16 code units match | every implementation |
| Canonical | encoder output matches character for character | implementations claiming canonical-1 |
| Error-class | rejection reasons match | the reference implementations only |

Every push runs 36 Known-Answer vectors, 22 must-reject inputs, a frozen 3656-case differential
corpus and a freshly generated 24264-case one. Current status: **0 mismatches at every level**.

Writing an implementation for another language? [`conformance/README.md`](conformance/README.md)
describes the fixtures, and you need neither Node nor Python to use them.

## Development

```sh
make test     # both implementations + conformance on the frozen corpus
make diff     # regenerate 24k differential cases and compare
make help     # everything else
```

The JavaScript suite is 122 cases under a hard 100% coverage floor, including an optimality oracle
written independently from the spec text, a round trip of all 65536 code units, and exhaustive
single-character corruption. The Python suite is 135 cases. See [CONTRIBUTING.md](CONTRIBUTING.md).

## License

MIT, see [LICENSE](LICENSE).
