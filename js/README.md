# urlpack

[![CI](https://github.com/XiaoXice/urlpack/actions/workflows/ci.yml/badge.svg)](https://github.com/XiaoXice/urlpack/actions/workflows/ci.yml)
[![npm](https://img.shields.io/npm/v/urlpack.svg)](https://www.npmjs.com/package/urlpack)

A string compressor built for URL text: it takes any string and produces one made only of
`A-Z a-z 0-9 - _`. Pure ES5, zero runtime dependencies, usable in any ES5-compliant runtime.

- Typical URLs (20–200 characters) compress to 65–85% of their original length, lower with a
  domain dictionary. High-entropy fragments — JWTs, UUIDs, percent-encoding — get a dedicated RUN
  encoding instead of bloating.
- **Deterministic output.** The same input, dictionary and configuration produce a byte-identical
  result on every platform and in every language that implements the format.
- **Append-only dictionary.** Up to 256 entries; appending to the end never changes the output of
  inputs that do not contain the new entries, and old ciphertexts always decode under a newer dictionary.
- **Decidable.** Magic byte + 12-bit checksum + strict trailing checks: a random string is mistaken
  for valid ciphertext with probability about 1 in 260,000.
- Any UTF-16 code unit round-trips losslessly, lone surrogates included.

The format is frozen as **Wire Format v1 / encoder canonical-1**. See
[SPEC.md](https://github.com/XiaoXice/urlpack/blob/main/spec/SPEC.md).

A separate Python implementation, written independently from the same specification, is published
as [`urlpack` on PyPI](https://pypi.org/project/urlpack/).

## Install

```sh
npm install urlpack
```

Or drop `urlpack.js` in with a `<script>` tag (global `UrlPack`); AMD is supported too.

## Usage

```js
const UrlPack = require('urlpack');

const codec = UrlPack.create(
  ['https://', 'http://', 'www.', '.com/', '?utm_source='],   // dictionary, may be empty
  { checksumBits: 12, maxLength: 8192 }                       // optional
);

const packed = codec.compress('https://www.example.com/path?utm_source=google&id=12345');
// 'U1ANQIOIwi0NQ…'   only A-Z a-z 0-9 - _

codec.decompress(packed);     // the original string
codec.isPacked(packed);       // true: decodes under this configuration
codec.isCanonical(packed);    // true: exactly what this configuration's canonical encoder emits
```

Stateless calls: `UrlPack.compress(text, dict, opts)`, `UrlPack.decompress(packed, dict, opts)`,
`UrlPack.isPacked(packed, dict, opts)`.

TypeScript definitions ship with the package.

### Options

| Option | Default | Meaning |
| --- | --- | --- |
| `checksumBits` | `12` | Checksum width: `0 / 6 / 12 / 18 / 24`. Encoder and decoder must agree. |
| `maxLength` | `16777216` | Upper bound on the plaintext length in UTF-16 code units, checked on both compression and decompression (decompression-bomb guard). Use `8192` for untrusted input. |

### Dictionary rules

1. Entries are non-empty strings, at most 256 of them; both sides must use the exact same list.
2. Once published, entries may only be appended — never removed, edited or reordered.
3. Worth adding: fragments that appear in almost every input — `https://www.`, `.com/`,
   `?utm_source=`, your own route prefixes. Plain-lowercase entries pay off from 4 characters;
   entries with uppercase or punctuation from 2; a single non-ASCII character already pays off.
   Pure digits, hex and base64url fragments do not belong in the dictionary — RUN already encodes
   them close to their information-theoretic floor.
4. The frame carries no dictionary identifier. Version your dictionary out of band (its entry
   count works) and verify the old one is a prefix of the new one before shipping.

### Version information

`UrlPack.MAGIC === 'U'`, `UrlPack.FORMAT_VERSION === 1`, `UrlPack.ENCODER_REVISION === 'canonical-1'`.
The first character of a ciphertext is the magic byte; a bitstream change must change the magic byte,
and an encoder change must change the revision. Deployments that use ciphertext as a database or
cache key must pin the format version, the encoder revision and the dictionary together.

### Errors

Every error is an `Error` whose message starts with `UrlPack:` — bad magic byte, illegal character,
truncated data, corruption, missing dictionary entry, checksum mismatch, trailing garbage, or
`maxLength` exceeded. The decoder never returns a partial result for corrupt input and never loops forever.

## License

MIT.
