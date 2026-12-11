# Security policy

## Reporting

Report vulnerabilities through GitHub's private advisory form:
<https://github.com/XiaoXice/urlpack/security/advisories/new>. Please do not open a public issue
first. Expect an initial response within a week.

## What this format does and does not protect

UrlPack is a compressor, not a cryptographic primitive.

- The checksum **detects accidental corruption**. It is not a MAC: anyone can compute a valid
  checksum, so it offers no protection against deliberate tampering. If the ciphertext travels
  through a place where an attacker can rewrite it and that matters, sign it.
- There is **no confidentiality**. The ciphertext is a reversible encoding of the plaintext with a
  publicly documented dictionary. Anyone can decode it.
- Compression is **content-dependent**, so output length leaks information about the input. Do not
  compress a secret together with attacker-controlled data in one frame (the CRIME/BREACH shape of
  attack).

## Decompression bombs

Decoding time and memory scale with the **expanded** length, not with the ciphertext length. A
short ciphertext can legitimately expand to megabytes. For untrusted input, always pass an explicit
limit:

```js
UrlPack.create(dict, { checksumBits: 12, maxLength: 8192 })
```

```python
urlpack.decompress(packed, dict, checksum_bits=12, max_length=8192)
```

The limit is enforced *before* expansion, on every token type, so an over-limit frame is rejected
without ever allocating the output. Omitting it leaves the default of 16777216 code units in place.

Both decoders are also guaranteed to terminate: corrupt input raises an error, never a partial
result and never an infinite loop. The test suites cover exhaustive single-character corruption and
random-bitstream fuzzing for exactly this.

## Supported versions

The wire format is frozen at v1 and both packages are at 1.x; security fixes go to the latest
release of each package. There is no backport branch.
