# UrlPack v1 Format Specification

Version: Wire Format v1 · encoder canonical-1 · 2026-12-10

This document corresponds to `js/urlpack.js` 1.0.0. The test vectors in Appendix A are also
available in machine-readable form as `conformance/vectors.json`, checked case by case by both
`js/conformance.test.js` and `python/tests/test_conformance.py`.

*The Chinese original is [SPEC.zh-CN.md](SPEC.zh-CN.md). Where the two disagree, this English text
is the one third-party implementers should follow; please report the discrepancy.*

## 1. Introduction

UrlPack v1 is a format that losslessly encodes an arbitrary string — optimised for URL text — into
a string containing only `A-Z a-z 0-9 - _`. This document fixes its bit-level format, the parsing
algorithm of the canonical encoder, the dictionary rules and the validation behaviour of the
decoder. Two independent implementations conforming to this document MUST produce
character-for-character identical output for the same input and the same dictionary.

Design goals, in priority order:

1. **Stable output.** Once published the format does not change; dictionaries only grow, and
   appending an entry does not change the output of inputs that do not contain it.
2. **Effective on short strings.** A 20–200 character URL still compresses. The fixed frame
   overhead is one magic character plus 20 bits (EOS + 12-bit checksum), which together with
   padding costs at most 5 output characters.
3. **Decidable.** For a random string over the output alphabet, the decoder's false-accept
   probability is about (1/64) × 2^−12 ≈ 1 in 260,000 (estimated assuming the checked fields are
   near-uniform). For an already-corrupted valid ciphertext only the 2^−12 checksum layer remains,
   and corruption that yields an equivalent encoding of the same plaintext cannot be detected at
   all (§8).
4. **Pure JS, dependency-free, deterministic.** Only ES5 syntax and built-ins (no TypedArray, no
   Map, no `Math.imul`), so any ES5-compliant runtime can host it, subject to that runtime's
   resource limits. No randomness, no platform-dependent behaviour.

The key words MUST, MUST NOT, SHOULD and MAY are to be interpreted as described in RFC 2119.

Out of scope: the transport layer (this format defines no chunking, streaming, or concatenation of
records), encryption and integrity protection (the checksum detects errors; it does not resist
tampering), and dictionary distribution and version management (§7 only constrains the dictionary
itself).

## 2. Terminology and data model

Plaintext is a sequence of UTF-16 code units; ciphertext is a string over the output alphabet. A
single bitstream sits between them.

| Term | Definition |
| --- | --- |
| plaintext (text) | Any JavaScript string, processed as UTF-16 code units. Lone surrogates are valid input and MUST round-trip unchanged. |
| code unit (unit) | One 16-bit UTF-16 code unit, 0–65535. All lengths and distances are counted in code units. |
| ciphertext (packed) | A string containing only characters of the output alphabet. |
| output alphabet | `ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_`, indices 0–63 (the base64url alphabet, no padding). |
| bitstream | A sequence of bits, MSB first: the bit written first occupies the most significant position. |
| symbol | An entry in the main code table: one ASCII character or one control token (DICT, COPY, OTHER, ESC, EOS, PCTU, RUN). |
| dictionary | An ordered list of 0–256 non-empty strings. Encoder and decoder MUST use identical content in identical order. |
| canonical encoder | The deterministic parsing algorithm defined in §10. |

All multi-bit integer fields are unsigned and MSB first, immediately following the previous field,
with no byte alignment.

## 3. Frame format and bitstream-to-character mapping

One ciphertext = one magic character + the bitstream mapped to characters six bits at a time.

```
+-------+-----------------------------+-----+----------+---------+
| MAGIC | token  token  ...  token    | EOS | CHECKSUM | PAD     |
| 'U'   | (main-table symbol + args)  | 8b  | 12b      | 0-5 × 0 |
+-------+-----------------------------+-----+----------+---------+
  1 char  <------ bitstream, every 6 bits -> 1 output character ------>
```

1. **MAGIC**: the first character of a ciphertext MUST be `U` (alphabet index 20). It is also the
   format version number; any incompatible change MUST use a different character. MAGIC is not part
   of the bitstream.
2. **Bitstream**: zero or more tokens (§5), each starting with a main-table symbol followed by the
   argument bits that symbol prescribes.
3. **EOS**: the EOS symbol of the main code table (8 bits; §4 is the sole normative source for its
   code value). It MUST appear exactly once, and no token follows it.
4. **CHECKSUM**: CHECKSUM_BITS bits immediately after EOS (§8). The default is 12; both sides MUST
   agree on the width. Permitted values are 0, 6, 12, 18 and 24.
5. **PAD**: the total bitstream length is padded to a multiple of 6. The padding bits MUST all be
   zero; there are at most 5 of them.

Bitstream to characters: take 6 bits at a time from the start of the bitstream as an integer v
(0–63) and emit the character at index v of the output alphabet. Decoding reverses this; a
character outside the alphabet MUST make decoding fail.

The shortest ciphertext is 5 characters (empty plaintext: MAGIC + 8-bit EOS + 12-bit checksum =
20 bits, i.e. 4 characters of bitstream), or 3 characters when the checksum width is 0. The fixed
frame overhead (with no tokens at all) is 1 character + 20 bits + 0–5 padding bits, i.e. 4.33–5
output characters.

## 4. Main code table

The main code table is a complete prefix code over 53 symbols (canonical Huffman, code lengths 4–8
bits, Kraft sum exactly 1); every token starts with one. The codes are derived from the length
specification by the canonical rule: symbols are ordered by (ascending code length, order of
appearance within the specification), the first code is 0, each successive code is one greater, and
the code is shifted left when the length increases.

Code length specification (normative; one symbol per character of each string, followed by the
control tokens):

| Length | Symbols (in this order) |
| --- | --- |
| 4 | `e` `a` `t` `o` `i` |
| 5 | `n` `s` `r` `l` `c` `d` `m` `p` `u` `/` |
| 6 | `.` `h` `g` `b` `f` `w` `y` `v` `k` `-` `_` `=` `&` DICT |
| 7 | `0` `1` `2` `3` `4` `x` `j` `q` `z` `?` `%` `:` COPY OTHER PCTU RUN |
| 8 | `5` `6` `7` `8` `9` `+` ESC EOS |

The resulting complete code table (implementations MUST match it; test group A checks it entry by
entry):

| Symbol | Code | Symbol | Code | Symbol | Code |
| --- | --- | --- | --- | --- | --- |
| `e` | 0000 | `.` | 101000 | `0` | 1101100 |
| `a` | 0001 | `h` | 101001 | `1` | 1101101 |
| `t` | 0010 | `g` | 101010 | `2` | 1101110 |
| `o` | 0011 | `b` | 101011 | `3` | 1101111 |
| `i` | 0100 | `f` | 101100 | `4` | 1110000 |
| `n` | 01010 | `w` | 101101 | `x` | 1110001 |
| `s` | 01011 | `y` | 101110 | `j` | 1110010 |
| `r` | 01100 | `v` | 101111 | `q` | 1110011 |
| `l` | 01101 | `k` | 110000 | `z` | 1110100 |
| `c` | 01110 | `-` | 110001 | `?` | 1110101 |
| `d` | 01111 | `_` | 110010 | `%` | 1110110 |
| `m` | 10000 | `=` | 110011 | `:` | 1110111 |
| `p` | 10001 | `&` | 110100 | COPY | 1111000 |
| `u` | 10010 | DICT | 110101 | OTHER | 1111001 |
| `/` | 10011 | PCTU | 1111010 | RUN | 1111011 |
| `5` | 11111000 | `6` | 11111001 | `7` | 11111010 |
| `8` | 11111011 | `9` | 11111100 | `+` | 11111101 |
| ESC | 11111110 | EOS | 11111111 |  |  |

The recommended way for a decoder to read a symbol: peek at the next 8 bits, use them as an index
into a 256-entry table yielding the symbol and its code length, then consume that many bits. Since
the code is complete, all 256 indices are defined and there is no such thing as an invalid symbol.

The table was assigned by hand from the distribution of URL characters, not trained on a corpus.
The high-frequency cases for digits, uppercase letters and base64url fragments are handled by the
RUN token (§5), so single-character code lengths matter little for them.

OTHER subtable (6-bit index, 49 entries; indices 49–63 are undefined):

| Index | Characters |
| --- | --- |
| 0–25 | `A` through `Z` |
| 26–38 | `~` `#` `[` `]` `@` `!` `$` `'` `(` `)` `*` `,` `;` |
| 39–48 | space `"` `<` `>` `\` `^` `` ` `` `{` `\|` `}` |

## 5. Symbol semantics

Every token consists of a main-table symbol and its arguments; the decoder reads the arguments in
the order below and produces the corresponding output.

| Symbol | Arguments (immediately following) | Output produced |
| --- | --- | --- |
| an ASCII character in the main table | none | that character (1 code unit) |
| OTHER | 6-bit index i | entry i of the OTHER subtable (1 code unit); i ≥ 49 MUST be treated as corruption |
| ESC | 16-bit unsigned integer u | code unit u (any UTF-16 code unit, lone surrogates included) |
| PCTU | 8-bit unsigned integer v | 3 code units: `%` followed by v as two uppercase hex digits (`0-9A-F`) |
| DICT | 8-bit index j | all code units of dictionary entry j; j beyond the dictionary length MUST be treated as corruption |
| COPY | EG1(len − 3), then EG2(dist − 1) | starting at code unit (current length − dist) of the output produced so far, copy len code units one at a time; dist < len is allowed (overlapping copy, appended unit by unit) |
| RUN | 3-bit type t, EG1(len − 2), then a fixed-width payload per type | see the table below; t = 7 MUST be treated as corruption |
| EOS | the checksum (§8) | nothing; the frame ends |

RUN types and payloads (len is a character count, or a count of `%XX` groups for the PCT types,
each group being 3 code units):

| t | Name | Payload per unit | Output produced |
| --- | --- | --- | --- |
| 0 | DIGITS | 7 bits per two digits (value 0–99, most significant decimal digit first), plus 4 bits for a trailing odd digit (0–9) | len characters of `0-9`; a 7-bit value > 99 or a 4-bit value > 9 MUST be treated as corruption |
| 1 | HEXL | 4 bits | len characters of `0-9a-f` |
| 2 | HEXU | 4 bits | len characters of `0-9A-F` |
| 3 | B64 | 6 bits (an index into the output alphabet) | len characters of `A-Za-z0-9-_` |
| 4 | PCTU | 8 bits per group | len groups of `%XX`, X being `0-9A-F` |
| 5 | PCTL | 8 bits per group | len groups of `%xx`, x being `0-9a-f` |
| 6 | U16 | 16 bits | len arbitrary code units |
| 7 | reserved | — | MUST be treated as corruption |

Constraints:

- COPY requires len ≥ 3, dist ≥ 1 and dist ≤ the length produced so far; a larger dist MUST be
  treated as corruption. RUN requires len ≥ 2.
- The hex digits of a single PCTU token and of a PCTU run contain only `0-9A-F`; a PCTL run only
  `0-9a-f`. An all-digit `%XX` such as `%20` is a valid payload for both, and which one is used is
  decided by the dynamic program of §10 (for example `%20%ab` is encoded as a single PCTL run). The
  single-group dedicated token exists only in the PCTU form. A mixed-case sequence like `%aB`
  cannot be expressed by any PCT symbol, but may still be encoded via DICT or COPY, and otherwise
  falls back to literals.
- The payload of a U16 run may contain any code unit, ASCII included, and decoders MUST accept
  that; the canonical encoder only generates U16 candidates for code units whose literal cost is 24
  (§10).
- The same plaintext may have several valid token sequences (`a` can be emitted as a literal or via
  ESC, for instance). Decoders MUST accept any valid sequence; uniqueness of output is guaranteed
  by the canonical encoder (§10), not by the bitstream.

## 6. Exp-Golomb integer coding

COPY lengths and distances use order-k Exp-Golomb codes EGk(n) for a non-negative integer n, with
k = 1 for lengths and k = 2 for distances.

To encode EGk(n): let m = n + 2^k and b = the number of binary digits of m (position of the highest
set bit + 1); write (b − k − 1) zero bits, then the b bits of m (whose leading bit is necessarily
1). The total length is 2b − k − 1 bits.

To decode: read and count leading zeros z until a 1 bit is read; let b = z + k + 1; read b − 1 more
bits and prepend the 1 already read to form m; then n = m − 2^k. z > 30 MUST be treated as
corruption.

| n | EG1(n) | EG2(n) |
| --- | --- | --- |
| 0 | `10` | `100` |
| 1 | `11` | `101` |
| 2 | `0100` | `110` |
| 3 | `0101` | `111` |
| 4 | `0110` | `01000` |
| 7 | `001001` | `01011` |
| 8 | `001010` | `01100` |
| 100 | `000001100110` | `00001101000` |

A COPY therefore costs 7 + EG1(len − 3) + EG2(dist − 1) bits in total: len = 3, dist = 1 is 12 bits;
len = 10, dist = 100 is 7 + 6 + 11 = 24 bits. RUN lengths likewise use EG1(len − 2).

Ranges: a decoder accepts at most 30 leading zeros. The m of an EG1 code is at most 32 bits
(m ≤ 2^32 − 1) and that of an EG2 code at most 33 bits (m ≤ 2^33 − 1), so the bitstream can express
COPY len ≤ 2^32, COPY dist ≤ 2^33 − 4 and RUN len ≤ 2^32 − 1. **An independent implementation MUST
use an integer type that can hold 33 bits when reading EG2.** Anything beyond these ranges (more
than 30 leading zeros) MUST be treated as corruption.

Three ranges must be kept apart: what the bitstream can express (above); what the canonical encoder
generates (with i as the token's starting position: COPY 3 ≤ len ≤ min(4096, n − i) and
1 ≤ dist ≤ i; ordinary RUN 2 ≤ len ≤ n − i; PCT RUN 2 ≤ len ≤ ⌊(n − i) / 3⌋ — a single RUN may
cover the whole input); and what the decoder accepts (expanded total length ≤ maxLength, §9).

## 7. Dictionary

The dictionary is an ordered list of at most 256 non-empty strings shared by encoder and decoder.
Ciphertext refers to an entry with DICT plus an 8-bit index; the dictionary itself never enters the
ciphertext.

Rules:

1. An entry MUST be a string of length ≥ 1; its content is unrestricted and may be non-ASCII. There
   MUST be at most 256 entries. Implementations MUST reject violations at construction time. There
   is no format-level limit on entry length, so DICT is also an output amplifier: the decoder MUST
   check maxLength before expanding one (§9).
2. The index is a fixed 8 bits regardless of dictionary size. A published dictionary MUST therefore
   only be appended to; existing entries MUST NOT be removed, edited or reordered.
3. **Stability guarantee**: if the plaintext contains no newly appended entry as a substring, the
   canonical encoder produces character-for-character identical output under the old and the new
   dictionary. Ciphertext produced with an old dictionary can always be decoded with a newer one.
   This follows from the candidate generation order and tie-breaking rule of §10.
4. Duplicate entries are legal but pointless: the canonical encoder always picks the lower index.
5. The dictionary has no in-frame identifier. Adding a dictionary fingerprint to every short URL
   would consume the very savings the format exists for, and a whole-dictionary hash would change
   on every append, breaking rule 3. Decoding with the wrong dictionary is caught by the checksum
   or by an out-of-range index, but only probabilistically (miss rate about 2^−CHECKSUM_BITS).
   Deployments SHOULD manage dictionaries out of band: give each one a namespace and a version (its
   entry count), and verify that the old version is a prefix of the new one before shipping (a
   prefix fingerprint: the hash of the first n entries does not change).

Rule of thumb for savings: one reference costs a fixed 14 bits. An entry made of 4-bit characters
(`eatoi`) needs ≥ 4 characters to pay off; one made of 5–7-bit characters ≥ 3; one containing
uppercase or OTHER-subtable characters ≥ 2; one containing a non-ASCII code unit pays off at a
single character. An entry costing more than the equivalent literal encoding is simply never
selected and wastes an index. An entry costing exactly the same (`eeg`, say: e + e + g = 4 + 4 + 6
= 14 bits = DICT) may be selected by the tie-breaking rule when no cheaper COPY, RUN or DICT
candidate exists; the output then changes without changing length, which does not violate rule 3
because the plaintext does contain that entry. Pure digit, pure hex and base64url fragments do not
belong in a dictionary: RUN already encodes them close to their information-theoretic floor.

## 8. Checksum and end-of-frame validation

The checksum is the low CHECKSUM_BITS bits of a 32-bit FNV-1a hash of the plaintext (all decoded
code units) after an avalanche mix. It immediately follows EOS.

Computation (all arithmetic mod 2^32):

1. h = 0x811C9DC5; for each code unit u of the plaintext, in order, h = (h XOR u) × 16777619.
2. Avalanche mix (murmur3 fmix32): h = h XOR SHR(h, 16); h = h × 0x85EBCA6B; h = h XOR SHR(h, 13);
   h = h × 0xC2B2AE35; h = h XOR SHR(h, 16).
3. The result is the low CHECKSUM_BITS bits of h, written MSB first.

Every intermediate value is an unsigned 32-bit integer, multiplication is taken mod 2^32, and
SHR(h, k) = ⌊h / 2^k⌋ is a logical right shift with no sign extension (`>>>` in JavaScript; using
the arithmetic `>>` gives wrong results — the empty plaintext would hash to 2427 instead of 3083).

Step 2 is required. The low k bits of an XOR or a multiplication depend only on the low k bits of
the operands, so truncating the FNV hash to 12 bits directly would leave the top 4 bits of every
code unit entirely out of the check (`你` U+4F60 and `彠` U+5F60 would get the same checksum). The
avalanche mix brings high-bit information into the final low bits, removing that deterministic
blind spot — but it does not remove collisions that have already occurred inside FNV's 32-bit
state. The checksum is a non-cryptographic error check and does not guarantee detection of every
single-character or single-bit corruption.

Examples: the 12-bit checksum of the empty plaintext is 3083; of `https://www.example.com/`, 2071;
the 24-bit checksum of `a` is 8434099; the 12-bit checksum of `你` is 3932 and of `彠` is 1081.

CHECKSUM_BITS is one of {0, 6, 12, 18, 24}, default 12. It is a deployment parameter and is not
written into the ciphertext; if the two sides disagree, decoding MUST fail (surfacing as a checksum
mismatch or as trailing garbage).

The checksum covers the plaintext, not the bitstream, so what it protects is "is the decoded
plaintext correct", not "has the ciphertext been modified". A modified ciphertext has three
possible outcomes: decoding fails; it decodes to a different plaintext (semantic corruption, missed
with probability about 2^−CHECKSUM_BITS); or it decodes to the same plaintext (an equivalent
encoding, missed 100% of the time — the checksum does not distinguish these by design). An example
of the last case: the canonical ciphertext of `%12%34` is `U9yEjT_fJ`, a PCTU run; flipping one bit
of the run type gives `U92EjT_fJ`, a PCTL run, which decodes to the same plaintext. Different
indices of duplicate dictionary entries behave the same way. Use `isCanonical` (§9) to detect such
changes, and an outer MAC to resist tampering. A checksum over the bitstream would detect
equivalent encodings but not dictionary mismatches; this specification chose the latter.

End-of-frame validation: after reading the checksum, the decoder MUST require that (1) the bits not
yet consumed in the current character (at most 5) are all zero, and (2) the ciphertext ends exactly
there, with no leftover characters. Failing either MUST be treated as corruption.

Decision strength (default configuration):

| Input | Approximate probability of false acceptance |
| --- | --- |
| random string over the alphabet | passing the magic byte 1/64 × passing the structural checks × passing the checksum 2^−12, at most about 1/262144 overall |
| random string carrying the correct magic byte, or a corrupted genuine ciphertext | without the magic layer: structural pass rate × 2^−12 |
| maliciously constructed input | no probabilistic guarantee |
| corruption that yields an equivalent encoding (plaintext unchanged) | accepted 100% of the time: the checksum does not distinguish these by design; `isCanonical` does |

Measured (test groups E and F): 100,000 random alphabet strings and 100,000 random strings
deliberately carrying the correct magic byte were all rejected; for 11 samples, all 10,143
single-character substitutions were rejected; across 20,000 random single-character corruptions, at
most 20 went undetected.

## 9. Decoder requirements and error conditions

A decoder MUST reproduce a code-unit-identical plaintext from valid ciphertext, and MUST raise an
error — never return a partial result — on any condition in the table below. Every error is reached
in a finite number of steps; there are no infinite loops.

| Condition | Error message in the reference implementations |
| --- | --- |
| first character is not `U` (including the empty string) | not UrlPack data or unsupported version |
| a character outside the alphabet appears | invalid character at ‹position› |
| the ciphertext ends before EOS is read | unexpected end of data |
| OTHER index ≥ 49 | corrupt data (OTHER) |
| DICT index ≥ dictionary length | dictionary entry #j missing |
| COPY distance > length produced so far | corrupt data (COPY) |
| RUN type = 7 | corrupt data (RUN type) |
| RUN DIGITS 7-bit value > 99, or 4-bit value > 9 | corrupt data (RUN digits) |
| more than 30 leading zeros in an Exp-Golomb code | corrupt data (integer) |
| expanding any token would push the output past maxLength | output exceeds maxLength |
| checksum does not match | checksum mismatch |
| padding bits are non-zero, or characters remain after EOS + checksum | trailing garbage |

Reading rule: the decoder does not append any virtual zero bits past the end of the ciphertext.
Because EOS is 8 bits and the symbol peek is also 8 bits, every peek in a valid ciphertext lands
inside real data; any situation requiring a read past the end is corruption.

maxLength is an upper bound on the plaintext length (a deployment parameter, default 2^24 code
units, an integer in [0, 2^31)) and applies to both directions: the encoder rejects longer input,
and the decoder checks the resulting length before expanding each token (literal, DICT, COPY,
RUN, …). This guarantees that ciphertext produced under a given configuration can always be
decompressed under the same configuration. It does not affect the format. Deployments accepting
untrusted input SHOULD set it to the largest plaintext their application allows (typically 8–16 Ki
code units for URLs).

Decision interfaces: `isPacked(s)` is defined as "decoding s under this configuration raises no
error"; `isCanonical(s)` as "`isPacked(s)` and `compress(decompress(s)) === s`", i.e. s is exactly
what the canonical encoder emits under this configuration (dictionary, checksum width). The latter
fully decompresses and recompresses, so for untrusted input it SHOULD be used together with a small
maxLength. Ciphertext that is valid but not canonical (`a` emitted via ESC, say) has `isPacked`
true and `isCanonical` false; after a dictionary gains an entry that the plaintext matches, old
ciphertext remains `isPacked` but may no longer be `isCanonical`.

## 10. The canonical encoder

The canonical encoder runs a shortest-path dynamic program over the plaintext, minimising cost in
bits. It is exactly optimal within the candidate set defined in this section, and both candidate
generation order and tie-breaking are fixed, so its output is unique.

The candidate set is not every token sequence the bitstream permits. (1) The hash chain length,
early stopping and the length enumeration limit only matter for long strings. (2) U16 run
candidates only cover code units whose literal cost is 24, whereas the bitstream allows a U16 run
to contain any code unit — so the canonical encoding of `你好A世界` is U16(2) + OTHER + U16(2) for
101 bits, while a single U16(5) would need only 94. That restriction is deliberate: UrlPack targets
URLs, not raw Unicode text. This specification therefore promises exactly one thing: the canonical
encoder achieves the minimum total bit count within the candidate set defined in this section, and
breaks ties deterministically to give a unique output. The full-candidate oracle in test group F
(equal in cost to an unpruned parser on short strings) is an algorithm-quality regression test, not
a protocol promise. An encoder that does not follow this section still produces decodable
ciphertext, but is not guaranteed to match the reference output, nor to provide the dictionary
stability of §7.

Parameters (normative):

| Parameter | Value | Meaning |
| --- | --- | --- |
| MIN_MATCH | 3 | shortest COPY length |
| MIN_RUN | 2 | shortest RUN length (group count for PCT types) |
| MAX_MATCH | 4096 | upper bound of the match length search (one COPY never exceeds it) |
| MAX_CHAIN | 64 | at most this many hash chain nodes probed per position |
| GOOD_MATCH | 48 | stop probing once a match of at least this length is found |
| ENUM_LEN | 64 | upper bound for enumerating COPY / RUN lengths one by one; beyond it only the longest length is additionally kept |
| LEN_K / DIST_K | 1 / 2 | Exp-Golomb orders |

Cost model (in bits): a literal costs its main-table code length; an OTHER-subtable character costs
13; any other code unit costs 24. PCTU = 15. DICT = 14. COPY(len, dist) = 7 + |EG1(len − 3)| +
|EG2(dist − 1)|. RUN(t, len) = 10 + |EG1(len − 2)| + payload, where the payload is
7⌊len/2⌋ + 4(len mod 2) for DIGITS, 4·len for HEXL/HEXU, 6·len for B64, 8·len for PCTU/PCTL and
16·len for U16.

Length enumeration rule Enum(lo, L): for a candidate reaching at most L, generate the length set
{len : lo < len ≤ min(L, ENUM_LEN)} ∪ {L if L > ENUM_LEN and L > lo}, in ascending order of len.

Algorithm: let the plaintext have length n, best[0] = 0 and best[1..n] = ∞. For i = 0 … n − 1,
generate candidates in this order:

1. **Literal**: relax(i + 1, best[i] + cost(unit[i])).
2. **Single PCTU**: if unit[i..i+2] is `%` followed by two `0-9A-F` characters,
   relax(i + 3, best[i] + 15).
3. **Dictionary**: for entries whose first code unit equals unit[i], in ascending index order, if
   the entry matches in full at i, relax(i + len, best[i] + 14).
4. **RUN**: let L_D, L_HL, L_HU, L_B and L_U be the maximum lengths of the run starting at i that
   consists entirely of `0-9`, of `0-9a-f`, of `0-9A-F`, of `A-Za-z0-9-_`, and of "code units whose
   literal cost is 24", respectively. For DIGITS, HEXL, HEXU, B64 and U16 in that order, generate
   relax(i + len, best[i] + RUN(t, len)) over Enum(lo, L), where lo is 1, max(1, L_D),
   max(1, L_D, L_HL), max(1, L_D, L_HL, L_HU) and 1 respectively (a length already covered by an
   earlier type with a lower per-unit cost can never win, so skipping it does not change the
   result). Additionally, if unit[i] = `%`, let G_U and G_L be the number of consecutive valid
   uppercase / lowercase `%XX` groups starting at i, and generate relax(i + 3g, best[i] +
   RUN(t, g)) over Enum(1, G) for PCTU then PCTL.
5. **COPY**: if i + 2 < n, compute key = hash3(unit[i], unit[i+1], unit[i+2]); take p = head[key]
   (−1 if absent), set chain[i] = p and head[key] = i; set covered = 2. Then walk p, chain[p], …
   for at most MAX_CHAIN steps: compute the longest common prefix length l of the suffixes starting
   at p and at i (capped at min(MAX_MATCH, n − i)); if l > covered, generate
   relax(i + len, best[i] + COPY(len, i − p)) over Enum(covered, l), set covered = l, and stop
   probing if l ≥ GOOD_MATCH. Distance cost is non-decreasing, so a longer distance can only win by
   being longer; the covered pruning does not change the result.

relax(to, cost) updates best[to] and its predecessor (position, token kind, arguments) only when
cost is **strictly** less than best[to]. On a tie the earlier candidate is kept, where the
candidate order is 1–5 above including their internal order, and the outer loop runs over ascending
i. Those two rules are exactly what guarantees dictionary stability: a newly appended entry can
only create new candidates at positions where it actually matches.

hash3(a, b, c) = ((a × 0x9E3779B1) XOR (b × 0x85EBCA77) XOR (c × 0xC2B2AE3D)) mod 2^32, where each
product is computed exactly over the reals and then truncated to 32 bits (the semantics of
JavaScript's `(a * K) ^ … >>> 0`). hash3(97, 98, 99) = 4234148872. Hash collisions are legal:
a colliding node is probed and consumes MAX_CHAIN budget, which makes the hash function and the
"chain by full 32-bit key" rule part of the format.

Once parsing is done, the token sequence is recovered by walking back from best[n] and emitted in
order, followed by EOS, the checksum and the padding. How a literal is emitted is determined by its
code unit: a main-table character is emitted directly, an OTHER-subtable character as OTHER + index,
anything else as ESC + 16 bits.

Optimisations an implementation may apply without changing the output (the reference
implementations use all of them): match length continuation (if the previous position matched L at
distance d, the current position matches at least L − 1 at d, so comparison resumes from there);
lazy scanning of run lengths (only the current end position is tracked per class); and the covered
pruning above. These save comparisons and relax calls only; the candidate set and tie-breaking
outcomes are unchanged.

Complexity: at most MAX_CHAIN probes per position, each comparing at most MAX_MATCH code units
(continuation amortises comparisons on repetitive text to O(1)), plus at most
(1 + 5 + MAX_CHAIN) × ENUM_LEN relax calls and the dictionary comparisons for entries whose first
character matches. That is linear time, O(n × (MAX_CHAIN × MAX_MATCH + D × L_dict + ENUM_LEN ×
MAX_CHAIN)), with a constant factor that can reach the thousands on pathological input. The
reference implementation takes about 20 µs for a 100-character URL; 200,000 characters of random,
all-identical, period-3 and all-digit text each take 100–200 ms (test group F requires pathological
input to stay within 5× of random input). Memory: six plain arrays of length n (best, prevPos,
kind, argA, argB, chain — typically 4–8 bytes per element in a JS engine, i.e. roughly 24–48n
bytes), plus a hash object with at most n entries and the recovered token sequence.

## 11. Security and robustness considerations

The format has three output amplifiers — COPY, DICT and RUN — all capped by the decoder's
maxLength check before expansion. The remaining risks are dictionary misuse and expansion.

- **Decompression bombs.** A 9-character ciphertext can expand to 100 code units; COPY and RUN
  lengths are nearly unbounded by the format, and dictionary entry length is unbounded too.
  Decoders MUST check maxLength before expanding any token. Deployments accepting untrusted input
  SHOULD set maxLength to the largest plaintext their application allows (for a public URL endpoint,
  `{ checksumBits: 12, maxLength: 8192 }` is a reasonable choice; the default 2^24 is a generic
  ceiling — encoding 16 Mi code units would need hundreds of MiB for the six DP arrays alone).
  Decoding takes O(P + N) time and O(N) memory, where P is the ciphertext length and N the expanded
  length (≤ maxLength); a little ciphertext expanding into a lot of output is precisely the point of
  COPY, DICT and RUN.
- **Expansion bound.** The canonical encoder is never worse than a pure-literal encoding, so the
  ciphertext length is at most 1 + ⌈(24 × n + 8 + CHECKSUM_BITS) / 6⌉ — at most 4 output characters
  per code unit plus fixed overhead. For main-table characters it is at most 1.34 characters per
  code unit; consecutive non-ASCII code units approach 2.67 characters per code unit through U16
  runs, and base64url text approaches 1 character per code unit through B64 runs (uniformly random
  base64url text carries 6 bits of information per character and cannot be compressed further).
- **The checksum is not a security mechanism.** FNV-1a + fmix32 is not a cryptographic hash and
  collisions can be constructed. Where tamper resistance is needed, a MAC or signature MUST be added
  at an outer layer.
- The dictionary does not leak into the ciphertext, but ciphertext length does reveal whether the
  plaintext hit dictionary entries. This format provides no confidentiality.
- **Determinism.** Encoding and decoding depend on no randomness, no clock, no platform byte order
  and no internal string representation; only on ES5 — integer bit operations, plain arrays and
  plain objects. 32-bit integer multiplication is provided by the implementation itself (equivalent
  to `Math.imul`, without calling it). The hash table chains by full 32-bit key (the reference
  implementation uses a plain object); switching to an open hash table with modulo bucketing would
  change the probe sequence and therefore the output.
- **Resources.** For n code units the encoder allocates six plain arrays of length n and a hash
  object with at most n entries; the decoder accumulates code units into a plain array bounded by
  maxLength. Inputs beyond a few million code units SHOULD be split at an outer layer.
- Lone surrogates, U+0000 and every other code unit round-trip losslessly (test group F walks all
  65536 of them); the format performs no normalisation whatsoever. Non-string input is converted by
  `String()`; callers SHOULD ensure the type themselves.

## 12. Versioning and compatibility

This specification distinguishes three layers. They are frozen together in v1, but they evolve by
different rules:

| Layer | Contents | Determines | When it changes |
| --- | --- | --- | --- |
| bitstream format | code table, OTHER subtable, token argument widths, RUN types, EG orders, frame structure, checksum algorithm | whether a ciphertext can be decoded at all | MUST change the MAGIC character and publish a new specification |
| canonical encoder | the parameters, cost model, candidate order, tie-breaking and hash function of §10 | whether the same input yields a character-identical ciphertext | old ciphertext still decodes and MAGIC need not change; but ciphertext-as-key, dictionary stability and `isCanonical` break across versions, so the encoder revision MUST be recorded, and revisions MUST NOT be mixed within one deployment |
| dictionary configuration | entry contents, order and append history; CHECKSUM_BITS; maxLength | whether two deployments interoperate | by the append rules of §7; versioned out of band |

The MAGIC of v1 is `U`, and it identifies the bitstream format only. The canonical encoder revision
is not carried in the ciphertext; deployments record it out of band together with the dictionary
configuration. The encoder revision defined in §10 of this document is `canonical-1`. The reference
implementations implement `canonical-1` and expose FORMAT_VERSION = 1 and
ENCODER_REVISION = 'canonical-1' as version attributes, for deployment checks and logging; they are
ordinary attributes, take no part in encoding, and overwriting them externally does not affect
codec behaviour. A decoder encountering an unknown MAGIC MUST reject the input rather than attempt
to decode it as v1.

Deployments that use ciphertext as a database key, a cache key or a durable identifier MUST pin the
bitstream format, the encoder revision and the dictionary configuration together — or use an
independent hash of the plaintext as the identity instead.

Reserved extension space: OTHER subtable indices 49–63, and RUN type 7. In v1 they MUST be treated
as corruption. Enabling them in a future version still requires a new MAGIC, because an old decoder
cannot tell an extension from corruption.

Designs evaluated but not adopted in v1 (left to later versions, pending validation on real
corpora): retraining the main code table on a URL corpus; tiered dictionary indices (11 bits for
the first 16 entries, up to 16 bits for the rest); dropping EOS in favour of a frame header
recording the padding length (saves one character but weakens magic-byte recognition); and
MIN_MATCH = 2.

## Appendix A. Test vectors (Known-Answer Tests)

An implementation MUST produce exactly the ciphertext below for every row, and decode each
ciphertext back to its plaintext; `isCanonical` is true for every one of them. The dictionary is
`['https://', 'http://', 'www.', '.com/', '.cn/', '&utm_', '?utm_source=']` and the checksum is 12
bits.

| Plaintext | Ciphertext |
| --- | --- |
| (empty) | `U_8Cw` |
| `a` | `UH_Gz` |
| `e` | `UD_5z` |
| `%` | `U7f5cY` |
| `%2` | `U7bv8w8` |
| `%zz` | `U7dOn_8G` |
| `%2A` | `U9FX-oc` |
| `%2a` | `U7bh_weA` |
| `%aB` | `U7D5B__bw` |
| `%20%20` | `U9EHi3-YC` |
| `%E4%BD%A0` | `U9z5L2g_33g` |
| `%e4%bd%a0` | `U935L2g_wfg` |
| `abc` | `UGt3_t4` |
| `AB` | `U9qq_-5E` |
| `~` | `U8tf_Rg` |
| `你` | `U_k9g__XA` |
| U+1F600 (surrogate pair D83D DE00) | `U962D3eAP9CY` |
| lone surrogate U+D800 | `U_tgA_27g` |
| `bbabbabbbb` | `UrrHx7xT_Ax` |
| `1234567890` | `U9goYicTrX-Ao` |
| `0123456789abcdef` | `U9goCXWw7I1ueFn-0W` |
| `0123456789ABCDEF` | `U9oQASNFZ4mrze__mT` |
| `eyJhbGciOiJIUzI1NiJ9` | `UD2xPImFsZyI6IkhTMjU2In3_on` |
| `你好世界` | `U95E9gWX1OFnVM_0mA` |
| `https://www.example.com/` | `U1ANQIOIwi0NQP_gX` |
| `https://www.example.com/path/to/page?utm_source=google&utm_medium=cpc&utm_campaign=spring_sale&id=12345` | `U1ANQIOIwi0NQOIlTMj8S6g1BqjOpoagsAekoZui7UFcMIilSs1xYiqsli0NEfn7CjES_-7o` |
| `https://search.example.cn/s?wd=%E4%BD%A0%E5%A5%BD&ie=utf-8` | `U1AFgLHU0BxGEWhqCL62vz9xuS9oOWlvdEDORWY_f_nS` |
| `https://api.example.com/v2/items/3fa85f64-5717-4562-b3fc-2c963f66afa6/children?limit=50` | `U1ABilAcRhFoagd-6aEEFz9kg_qF9kx9hHJHH2EWvsa99jsfZMLJY_Zq-mm6lGvYCurUghZ_Gz_PR` |
| `a` × 100 | `UHwDFP_q4` |
| `abc` × 11 | `UGt3gd3_qK` |
| `https://例子.测试/路径?查询=值#片段` | `U1APek-LW1Cj3ptS4vVn71G96_Cdfemfli-LP-UDzy3705I7Xa_-Eg` |
| U+0100 U+0101 U+0106 (code unit values collide with the internal token numbers 256–262; these MUST go through U16 / ESC, not the main table) | `U97AQABAQEG_3eQ` |

Other configurations:

| Configuration | Plaintext | Ciphertext |
| --- | --- | --- |
| same dictionary, 0-bit checksum | (empty) | `U_w` |
| same dictionary, 0-bit checksum | `a` | `UH_` |
| same dictionary, 0-bit checksum | `https://www.example.com/` | `U1ANQIOIwi0NQP_` |
| empty dictionary, 12-bit checksum | `https://www.example.com/` | `UpIor7znbbbQHEYRaFDjhP_gX` |

Inputs that MUST be rejected (same dictionary, 12-bit checksum): the empty string; `X_8Cw`;
`U_8C*`; `UD_5zA` (one character too many); every proper prefix of `U1ANQIOIwi0NQP_gX`;
`U1ANQIOIwi0NQP_gX` decoded with an empty dictionary; and the ciphertext of `你` under the
dictionary `['你']` decoded with the dictionary `['彠']`.

Auxiliary values: checksum12(empty) = 3083; checksum12(`https://www.example.com/`) = 2071;
checksum24(`a`) = 8434099; checksum12(`你`) = 3932; checksum12(`彠`) = 1081;
hash3(97, 98, 99) = 4234148872; the total token bitstream length of `https://www.example.com/` under
the dictionary above (excluding the frame) = 76 bits.

All of the above is also available as `conformance/vectors.json`, where plaintext is given as an
array of UTF-16 code units — a JSON string cannot carry a lone surrogate through every language's
JSON library. See `conformance/README.md`.

## Appendix B. Reference implementations and test coverage

The reference implementation is `js/urlpack.js` (a single-file UMD module, no dependencies) and its
test suite is `js/urlpack.test.js` (Node's built-in `node:test`). `npm test` runs it under c8 and
requires statement, branch, function and line coverage to all be 100%, failing below that. Code
coverage is no substitute for verifying algorithmic properties, which is why group F has an oracle
and exhaustive tests that are independent of the implementation.

| Group | Contents | Cases |
| --- | --- | --- |
| A — specification lock | alphabet, magic byte, encoder parameters, RUN type numbering, OTHER subtable, all 53 codes checked individually, decode table is the inverse of the encode table, every vector of Appendix A (including `isCanonical`), checksum and hash values | 6 |
| B — unit-level branches | the four rejection paths of code table construction, literal cost and character class predicates, hex classification, ES5 utilities (its own `imul` compared against `Math.imul` over 20,000 random pairs, `bitLength`, `matchAt`), the cost model, Exp-Golomb write/read inverses and the bit length formula, bitstream read/write at 0 / 24 / 25 / 31 / 32 / 48 bits plus padding, invalid characters, dictionary and option validation (including 8 invalid `maxLength` values) | 9 |
| C — encoder paths | the three literal classes, the seven PCT situations, the three dictionary situations, the seven RUN types and over-long sequences, COPY (short strings, overlap, GOOD_MATCH, ENUM_LEN, hash collisions, MAX_CHAIN exhaustion, long-distance override, MAX_MATCH and LCP boundaries), the review counterexample `bbabbabbbb`, all five checksum widths, `maxLength` constraining encoder input, determinism | 13 |
| D — decoder errors | every error condition in the §9 table, including hand-built bitstreams; `maxLength` rejection before expansion for COPY / DICT / RUN / literals / OTHER / PCTU / ESC; `isPacked` / `isCanonical` and the top-level API | 12 |
| E — property tests | fixed-seed fuzzing: round trip of random URLs / Unicode / mixed text, output never worse than pure literals, dictionary append stability, duplicate entries, decidability (0 false accepts out of 200,000; at most 20 missed single-character corruptions out of 20,000), expansion bound | 6 |
| F — algorithmic properties | an exact optimality oracle (independent of the implementation, with the cost model and candidate predicates rewritten from the specification text, over all candidates via DP, on 1500 random short strings + 7 constructed ones; costs must be equal), the review counterexample (a U16 run containing ASCII is decodable but not canonical), equivalent-encoding corruption (`U9yEjT_fJ` → `U92EjT_fJ` decodes to the same plaintext; `isCanonical` tells them apart), zero-gain dictionary entry ties, `_internals` copies not affecting the codec, a round trip of all 65536 code units, exhaustive single-character corruption (miss rate ≤ 1% over 11 samples), mismatched dictionaries (same length different content / similar / reordered), random bitstream fuzzing (only known errors permitted), performance regression (repetitive / periodic / numeric / long-run input within 5× of random input) | 10 |
| G — module loading and ES5 compatibility | AMD, the global variable, the no-`globalThis` fallback (run inside a `vm`, so those 5 lines are marked ignored for coverage); a source scan for ES2015+ APIs and syntax; a full round trip with identical output in a `vm` context holding only ES5 globals (Math, Error, String, Array) | 5 |

60 cases in total, about 4 seconds without instrumentation. Coverage report: statements 652/652,
branches 306/306, functions 49/49, lines 652/652.

In addition, the 62 cases of `js/conformance.test.js` consume `conformance/vectors.json` — the same
data the Python side runs. They are not counted in the table above because that is a cross-language
fixture rather than a JavaScript-specific test.

All of the above runs on every push: the JavaScript suite on Node 20/22/24 on Linux and on Node 22
on Windows and macOS, the Python suite on 3.9 through 3.15, and the cross-language comparison on
both the frozen corpus and a freshly generated 24264-case one. Character-identical output across
operating systems is something this format promises, so it is tested rather than assumed.

To make all this testable, the reference implementation exposes code table construction as a pure
function `buildTables(spec, otherChars)`, keeps parsing separate from emission (`parse` returns the
token sequence and the total bit count, which the oracle compares against), and exports the
bitstream reader/writer, the hash, the checksum, the cost functions and more through `_internals`.
`_internals` is not a stable API.

**Cross-language differential testing.** `python/src/urlpack/__init__.py` is an independent Python
implementation written from this specification alone (decoder + canonical-1 encoder, without the
LCP continuation and other optimisations; its parameter validation is stricter, and its round-trip
semantics are stated in terms of UTF-16 code unit sequences because Python treats a surrogate pair
and the corresponding code point as different strings). `node tools/gen_corpus.js > corpus.jsonl`
generates a corpus with the JavaScript reference implementation (random URLs / Unicode / digits /
hex / percent-encoding / repeated text, 4 dictionaries, all 5 checksum widths and maxLength 0 / 1 /
64, including encoder rejections, single-character corruption, truncation, appended characters,
random strings carrying the magic byte, and wrong dictionaries). `python3 tools/diff.py
corpus.jsonl` then compares at four levels (`make diff`). A 600-round corpus is frozen as
`conformance/corpus.v1.jsonl`, which any implementation can consume directly without Node:

| Level | Requirement | Nature |
| --- | --- | --- |
| Wire Conformance | encoder and decoder agree on accept/reject | format compatibility; every implementation MUST satisfy it |
| Semantic Conformance | decoded UTF-16 code unit sequences agree | likewise |
| Canonical Conformance | canonical encoder output agrees character for character | likewise, for implementations claiming canonical-1 |
| Error-class Regression | rejection reasons agree | a regression requirement between the reference implementations only; an independent implementation may check in a different order — pass `--no-error-classes` to disable |

Measured over two seeds: Wire 48,871, Semantic 8,232, Canonical 5,753 and Error-class 34,886 cases,
with 0 mismatches at every level. The process found one trap that is easy to fall into: the code
unit values U+0100–U+0106 coincide with the internal numbering of the control tokens, so an
implementation must distinguish literals from tokens by "is it < 128" first. Appendix A gained a
vector for exactly that.

**Publishing.** The npm package uses a `files` allowlist containing only `urlpack.js`,
`index.d.ts`, the README and the LICENSE (about 15 KB). The Python package is built as a wheel and
an sdist from `python/pyproject.toml`. The two version independently, released by `js-v*` and
`py-v*` tags respectively.

**Not done yet**: a compression ratio regression over real URL corpora that were not part of the
design, and running on a genuinely old ES5 engine (the existing ES5 tests still run on V8). Neither
affects the format freeze.

**How to run**: `make test` from the repository root runs everything. JavaScript alone:
`cd js && npm ci && npm test`, or `node --test urlpack.test.js conformance.test.js` without c8 to
run the cases without measuring coverage. Python alone: `cd python && pytest -q`.
