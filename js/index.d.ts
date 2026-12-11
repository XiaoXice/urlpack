// Type definitions for urlpack 1.0
// Project: https://github.com/XiaoXice/urlpack

declare namespace UrlPack {
  /** Number of checksum bits in the frame. Encoder and decoder MUST agree. */
  type ChecksumBits = 0 | 6 | 12 | 18 | 24;

  /** A dictionary: at most 256 non-empty strings, append-only once published. */
  type Dictionary = readonly string[] | null;

  interface Options {
    /** Checksum width in bits. Default `12`. */
    checksumBits?: ChecksumBits;
    /**
     * Upper bound on the plaintext length in UTF-16 code units, enforced on both
     * compression and decompression (decompression-bomb guard). Default `16777216`.
     * For untrusted input, `8192` is a reasonable choice.
     */
    maxLength?: number;
  }

  /**
   * A codec bound to one dictionary and one set of options.
   * `compress` and `decompress` throw an `Error` whose message starts with `UrlPack:` on invalid input.
   */
  interface Codec {
    /** Compress a string into the output alphabet `A-Z a-z 0-9 - _`. */
    compress(text: string): string;
    /** Decompress; throws if `packed` is not valid under this configuration. */
    decompress(packed: string): string;
    /** Whether `packed` decodes under this configuration. Never throws. */
    isPacked(packed: string): boolean;
    /** Whether `packed` is exactly what this configuration's canonical encoder emits. Never throws. */
    isCanonical(packed: string): boolean;
    /** A copy of the dictionary this codec was created with. */
    readonly dictionary: string[];
    /** The effective options. */
    readonly options: { checksumBits: ChecksumBits; maxLength: number };
  }

  /** Create a codec bound to a dictionary and options. */
  function create(dictionary?: Dictionary, options?: Options): Codec;

  /** Stateless compress. Equivalent to `create(dictionary, options).compress(text)`. */
  function compress(text: string, dictionary?: Dictionary, options?: Options): string;
  /** Stateless decompress. Equivalent to `create(dictionary, options).decompress(packed)`. */
  function decompress(packed: string, dictionary?: Dictionary, options?: Options): string;
  /** Stateless `isPacked`. Never throws. */
  function isPacked(packed: string, dictionary?: Dictionary, options?: Options): boolean;

  /** The output alphabet, index 0-63 (base64url, no padding). */
  const ALPHABET: string;
  /** First character of every ciphertext; also the wire-format version marker. */
  const MAGIC: string;
  /** Wire format version. Bumped only together with `MAGIC`. */
  const FORMAT_VERSION: number;
  /** Canonical encoder revision, e.g. `"canonical-1"`. Not carried in the ciphertext. */
  const ENCODER_REVISION: string;
  /** Maximum number of dictionary entries. */
  const MAX_DICT: number;
}

export = UrlPack;
