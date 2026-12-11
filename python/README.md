# urlpack

[![CI](https://github.com/XiaoXice/urlpack/actions/workflows/ci.yml/badge.svg)](https://github.com/XiaoXice/urlpack/actions/workflows/ci.yml)
[![PyPI](https://img.shields.io/pypi/v/urlpack.svg)](https://pypi.org/project/urlpack/)

A string compressor built for URL text: it takes any string and produces one made only of
`A-Z a-z 0-9 - _`. Zero dependencies, pure Python.

- Typical URLs (20–200 characters) compress to 65–85% of their original length, lower with a
  domain dictionary. High-entropy fragments — JWTs, UUIDs, percent-encoding — get a dedicated RUN
  encoding instead of bloating.
- **Deterministic output.** The same input, dictionary and configuration produce a byte-identical
  result on every platform and in every language that implements the format. This package is
  verified character-for-character against the JavaScript reference implementation on every commit.
- **Append-only dictionary.** Up to 256 entries; appending to the end never changes the output of
  inputs that do not contain the new entries.
- **Decidable.** Magic byte + 12-bit checksum + strict trailing checks: a random string is mistaken
  for valid ciphertext with probability about 1 in 260,000.

The format is frozen as **Wire Format v1 / encoder canonical-1**. See
[SPEC.md](https://github.com/XiaoXice/urlpack/blob/main/spec/SPEC.md).

A JavaScript implementation is published as [`urlpack` on npm](https://www.npmjs.com/package/urlpack).

## Install

```sh
pip install urlpack
```

## Usage

```python
import urlpack

DICT = ['https://', 'http://', 'www.', '.com/', '?utm_source=']

packed = urlpack.compress(
    'https://www.example.com/path?utm_source=google&id=12345',
    DICT, checksum_bits=12, max_length=8192,
)
# 'U1ANQIOIwi0NQ…'   only A-Z a-z 0-9 - _

urlpack.decompress(packed, DICT, checksum_bits=12, max_length=8192)
urlpack.is_packed(packed, DICT)      # True: decodes under this configuration
urlpack.is_canonical(packed, DICT)   # True: exactly what the canonical encoder emits
```

All four functions take the same signature:
`(text_or_packed, dict_=None, checksum_bits=12, max_length=16777216)`.

### Options

| Parameter | Default | Meaning |
| --- | --- | --- |
| `checksum_bits` | `12` | Checksum width: `0 / 6 / 12 / 18 / 24`. Encoder and decoder must agree. |
| `max_length` | `16777216` | Upper bound on the plaintext length in UTF-16 code units, checked on both compression and decompression (decompression-bomb guard). Use `8192` for untrusted input. |

### Data model: UTF-16 code units

The format is defined over UTF-16 code units, so this package converts `str` to code units before
encoding. The guarantee is

```python
urlpack.to_units(urlpack.decompress(urlpack.compress(s))) == urlpack.to_units(s)
```

and not `decompress(compress(s)) == s` for every `str`: Python treats `'\ud83d\ude00'` (two
surrogates) and `'😀'` (one code point) as different strings, but their UTF-16 code unit sequences
are identical, so they compress to the same ciphertext and decode to the latter. Lone surrogates
round-trip exactly.

### Dictionary rules

1. Entries are non-empty `str`, at most 256 of them; both sides must use the exact same list.
2. Once published, entries may only be appended — never removed, edited or reordered.
3. Worth adding: fragments that appear in almost every input — `https://www.`, `.com/`,
   `?utm_source=`, your own route prefixes. Pure digits, hex and base64url fragments do not belong
   in the dictionary; RUN already encodes them close to their information-theoretic floor.
4. The frame carries no dictionary identifier. Version your dictionary out of band.

### Errors

Every error is a `urlpack.UrlPackError`, which subclasses `ValueError`. Parameter validation is
stricter than in the JavaScript implementation: `checksum_bits` must be an `int` (`bool` and `float`
are rejected) and the dictionary must be a `list` or `tuple`.

## License

MIT.
