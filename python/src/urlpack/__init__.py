"""
urlpack.py — UrlPack v1 的独立 Python 实现（规范编码器 canonical-1 + 解码器）。

按《UrlPack v1 编码格式规范》编写，不参考 urlpack.js 的代码结构；用于跨语言差分测试：
  - compress(text, dict) 必须与 JS 参考实现逐字节相同；
  - decompress(packed, dict) 的接受 / 拒绝判定和输出必须与 JS 一致。

数据模型是 UTF-16 码元：Python str 先转成码元列表再处理，输出再转回 str（保留孤立代理项）。

往返语义：保证 to_units(decompress(compress(s))) == to_units(s)，而不是对所有 Python str 保证
decompress(compress(s)) == s —— Python 把 '\\ud83d\\ude00'（两个代理项）和 '😀'（一个码点）视为不同字符串，
但两者的 UTF-16 码元序列相同，因此密文相同，解码得到 '😀'。孤立代理项本身可以正确往返。

参数校验比 JS 更严格：checksum_bits 必须是 int（不接受 bool / float），dict_ 必须是 None、list 或 tuple。
"""
import struct

__version__ = '1.0.0'

ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_'
ALPHA_REV = {ord(ch): i for i, ch in enumerate(ALPHABET)}
MAGIC = 'U'
FORMAT_VERSION = 1              # 位流格式版本（与 MAGIC 一一对应）
ENCODER_REVISION = 'canonical-1'  # 规范编码器修订号（带外管理，不进入密文）
MAX_DICT = 256

T_DICT, T_COPY, T_OTHER, T_ESC, T_EOS, T_PCTU, T_RUN = 256, 257, 258, 259, 260, 261, 262
CODE_SPEC = [
    (4, 'eatoi', []),
    (5, 'nsrlcdmpu/', []),
    (6, '.hgbfwyvk-_=&', [T_DICT]),
    (7, '01234xjqz?%:', [T_COPY, T_OTHER, T_PCTU, T_RUN]),
    (8, '56789+', [T_ESC, T_EOS]),
]
OTHER_CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ~#[]@!$\'()*,; "<>\\^`{|}'
R_DIGITS, R_HEXL, R_HEXU, R_B64, R_PCTU, R_PCTL, R_U16 = range(7)

MIN_MATCH, MIN_RUN = 3, 2
MAX_MATCH, MAX_CHAIN, GOOD_MATCH, ENUM_LEN = 4096, 64, 48, 64
LEN_K, DIST_K = 1, 2
MAX_LENGTH_DEFAULT = 1 << 24

# ---- 码表（§4 canonical Huffman） ----
SYM_LEN, SYM_CODE = {}, {}
DEC = [None] * 256          # 后 8 位 -> (sym, len)
_code, _prev = 0, 0
for _len, _chars, _toks in CODE_SPEC:
    _code <<= (_len - _prev)
    _prev = _len
    for _sym in [ord(c) for c in _chars] + _toks:
        SYM_LEN[_sym], SYM_CODE[_sym] = _len, _code
        for f in range(1 << (8 - _len)):
            DEC[(_code << (8 - _len)) + f] = (_sym, _len)
        _code += 1
assert _code == 256 and all(DEC), 'code table incomplete'
OTHER_REV = {ord(ch): i for i, ch in enumerate(OTHER_CHARS)}

OTHER_COST = SYM_LEN[T_OTHER] + 6
ESC_COST = SYM_LEN[T_ESC] + 16
DICT_COST = SYM_LEN[T_DICT] + 8
PCTU_COST = SYM_LEN[T_PCTU] + 8
RUN_BASE = SYM_LEN[T_RUN] + 3
COPY_BASE = SYM_LEN[T_COPY]


class UrlPackError(ValueError):
    pass


# ---- 码元转换 ----
def to_units(s):
    b = s.encode('utf-16-le', 'surrogatepass')
    return list(struct.unpack('<%dH' % (len(b) // 2), b))


def from_units(units):
    return struct.pack('<%dH' % len(units), *units).decode('utf-16-le', 'surrogatepass')


# ---- 工具 ----
def bit_length(m):
    return m.bit_length()


def eg_bits(k, n):
    return 2 * bit_length(n + (1 << k)) - k - 1


def literal_cost(c):
    if c < 128:                      # SYM_LEN 的键还包含 256..262 的控制 token，码元 U+0100..U+0106 不能误中
        if c in SYM_LEN:
            return SYM_LEN[c]
        if c in OTHER_REV:
            return OTHER_COST
    return ESC_COST


def hex_val(c):
    if 48 <= c <= 57:
        return c - 48
    if 65 <= c <= 70:
        return c - 55
    if 97 <= c <= 102:
        return c - 87
    return -1


def is_digit(c): return 48 <= c <= 57
def is_hexl(c): return is_digit(c) or 97 <= c <= 102
def is_hexu(c): return is_digit(c) or 65 <= c <= 70
def is_b64(c): return c in ALPHA_REV
def is_u16(c): return literal_cost(c) == ESC_COST


def run_payload_bits(t, n):
    if t == R_DIGITS:
        return 7 * (n // 2) + 4 * (n % 2)
    if t in (R_HEXL, R_HEXU):
        return 4 * n
    if t == R_B64:
        return 6 * n
    if t in (R_PCTU, R_PCTL):
        return 8 * n
    return 16 * n


def run_cost(t, n): return RUN_BASE + eg_bits(LEN_K, n - MIN_RUN) + run_payload_bits(t, n)
def copy_cost(n, d): return COPY_BASE + eg_bits(LEN_K, n - MIN_MATCH) + eg_bits(DIST_K, d - 1)


def hash3(a, b, c):
    return ((a * 0x9E3779B1) ^ (b * 0x85EBCA77) ^ (c * 0xC2B2AE3D)) & 0xFFFFFFFF


def checksum(units, bits):
    """§8：FNV-1a 32 → fmix32 → 低 bits 位；全程无符号 32 位，逻辑右移。"""
    h = 0x811C9DC5
    for u in units:
        h = ((h ^ u) * 16777619) & 0xFFFFFFFF
    h ^= h >> 16
    h = (h * 0x85EBCA6B) & 0xFFFFFFFF
    h ^= h >> 13
    h = (h * 0xC2B2AE35) & 0xFFFFFFFF
    h ^= h >> 16
    return h & ((1 << bits) - 1)


# ---- 位流 ----
class BitWriter:
    def __init__(self):
        self.out = [MAGIC]
        self.acc = 0
        self.n = 0

    def write(self, v, bits):
        if bits == 0:
            return
        self.acc = (self.acc << bits) | v
        self.n += bits
        while self.n >= 6:
            self.n -= 6
            self.out.append(ALPHABET[(self.acc >> self.n) & 63])
        self.acc &= (1 << self.n) - 1

    def sym(self, s): self.write(SYM_CODE[s], SYM_LEN[s])

    def eg(self, k, n):
        m = n + (1 << k)
        b = bit_length(m)
        self.write(0, b - k - 1)
        self.write(m, b)

    def finish(self):
        if self.n > 0:
            self.out.append(ALPHABET[(self.acc << (6 - self.n)) & 63])
        return ''.join(self.out)


class BitReader:
    def __init__(self, s, pos):
        self.s, self.pos, self.acc, self.n = s, pos, 0, 0

    def fill(self, bits):
        while self.n < bits:
            if self.pos >= len(self.s):
                raise UrlPackError('unexpected end of data')
            v = ALPHA_REV.get(ord(self.s[self.pos]), -1)
            if v < 0:
                raise UrlPackError('invalid character at %d' % self.pos)
            self.pos += 1
            self.acc = (self.acc << 6) | v
            self.n += 6

    def read(self, bits):
        if bits == 0:
            return 0
        self.fill(bits)
        self.n -= bits
        v = (self.acc >> self.n) & ((1 << bits) - 1)
        self.acc &= (1 << self.n) - 1
        return v

    def sym(self):
        self.fill(8)
        sym, ln = DEC[(self.acc >> (self.n - 8)) & 255]
        self.n -= ln
        self.acc &= (1 << self.n) - 1
        return sym

    def eg(self, k):
        z = 0
        while self.read(1) == 0:
            z += 1
            if z > 30:
                raise UrlPackError('corrupt data (integer)')
        b = z + k + 1
        m = (1 << (b - 1)) + self.read(b - 1)
        return m - (1 << k)


# ---- 字典与选项 ----
def _is_int(v):
    return isinstance(v, int) and not isinstance(v, bool)


def prepare(dict_, checksum_bits=12, max_length=MAX_LENGTH_DEFAULT):
    if dict_ is None:
        dict_ = []
    elif not isinstance(dict_, (list, tuple)):
        raise UrlPackError('dictionary must be a list or tuple of strings')
    dict_ = list(dict_)
    if len(dict_) > 256:
        raise UrlPackError('dictionary may hold at most 256 entries')
    if not _is_int(checksum_bits) or checksum_bits not in (0, 6, 12, 18, 24):
        raise UrlPackError('checksumBits must be 0/6/12/18/24')
    if not _is_int(max_length) or not (0 <= max_length < 2 ** 31):
        raise UrlPackError('maxLength must be an integer in [0, 2^31)')
    entries = []
    by_first = {}
    for i, e in enumerate(dict_):
        if not isinstance(e, str) or len(e) == 0:
            raise UrlPackError('dictionary entry #%d must be a non-empty string' % i)
        u = to_units(e)
        entries.append(u)
        by_first.setdefault(u[0], []).append(i)
    return {'entries': entries, 'by_first': by_first, 'checksum_bits': checksum_bits, 'max_length': max_length}


# ---- 规范编码器（§10） ----
K_LIT, K_PCT, K_DICT, K_COPY, K_RUN = range(5)


def parse(d, s):
    n = len(s)
    INF = float('inf')
    best = [INF] * (n + 1)
    best[0] = 0
    prev_pos = [0] * (n + 1)
    kind = [0] * (n + 1)
    arg_a = [0] * (n + 1)
    arg_b = [0] * (n + 1)
    head = {}
    chain = [-1] * n
    end = {'D': 0, 'HL': 0, 'HU': 0, 'B': 0, 'U': 0, 'PU': 0, 'PL': 0}

    def pct_group(j, upper):
        if j + 2 >= n or s[j] != 37:
            return False
        c1, c2 = s[j + 1], s[j + 2]
        return (is_hexu(c1) and is_hexu(c2)) if upper else (is_hexl(c1) and is_hexl(c2))

    def scan(j, pred):
        while j < n and pred(s[j]):
            j += 1
        return j

    def scan_pct(j, upper):
        while pct_group(j, upper):
            j += 3
        return j

    for i in range(n):
        base = best[i]
        c = s[i]

        def relax(to, cost, k, a, b):
            if cost < best[to]:
                best[to], prev_pos[to], kind[to], arg_a[to], arg_b[to] = cost, i, k, a, b

        def relax_run(t, L, covered, unit=1):
            if L <= covered:
                return
            top = L if L < ENUM_LEN else ENUM_LEN
            for ln in range(covered + 1, top + 1):
                relax(i + unit * ln, base + run_cost(t, ln), K_RUN, ln, t)
            if L > ENUM_LEN:
                relax(i + unit * L, base + run_cost(t, L), K_RUN, L, t)

        # 1) 字面量
        relax(i + 1, base + literal_cost(c), K_LIT, c, 0)
        # 2) 单个 PCTU
        if pct_group(i, True):
            relax(i + 3, base + PCTU_COST, K_PCT, (hex_val(s[i + 1]) << 4) | hex_val(s[i + 2]), 0)
        # 3) 字典（索引升序）
        for j in d['by_first'].get(c, []):
            e = d['entries'][j]
            if len(e) <= n - i and s[i:i + len(e)] == e:
                relax(i + len(e), base + DICT_COST, K_DICT, j, 0)
        # 4) RUN
        if i >= end['D']: end['D'] = scan(i, is_digit)
        if i >= end['HL']: end['HL'] = scan(i, is_hexl)
        if i >= end['HU']: end['HU'] = scan(i, is_hexu)
        if i >= end['B']: end['B'] = scan(i, is_b64)
        if i >= end['U']: end['U'] = scan(i, is_u16)
        lD, lHL, lHU = end['D'] - i, end['HL'] - i, end['HU'] - i
        relax_run(R_DIGITS, lD, MIN_RUN - 1)
        relax_run(R_HEXL, lHL, max(MIN_RUN - 1, lD))
        relax_run(R_HEXU, lHU, max(MIN_RUN - 1, lD, lHL))
        relax_run(R_B64, end['B'] - i, max(MIN_RUN - 1, lD, lHL, lHU))
        relax_run(R_U16, end['U'] - i, MIN_RUN - 1)
        if c == 37:
            if i >= end['PU']: end['PU'] = scan_pct(i, True)
            if i >= end['PL']: end['PL'] = scan_pct(i, False)
            relax_run(R_PCTU, (end['PU'] - i) // 3, MIN_RUN - 1, unit=3)
            relax_run(R_PCTL, (end['PL'] - i) // 3, MIN_RUN - 1, unit=3)
        # 5) COPY
        if i + 2 < n:
            key = hash3(c, s[i + 1], s[i + 2])
            p = head.get(key, -1)
            chain[i] = p
            head[key] = i
            probes, max_l, covered = 0, min(MAX_MATCH, n - i), MIN_MATCH - 1
            while p >= 0 and probes < MAX_CHAIN:
                l = 0
                while l < max_l and s[p + l] == s[i + l]:
                    l += 1
                if l > covered:
                    dist = i - p
                    top = l if l < ENUM_LEN else ENUM_LEN
                    for ln in range(covered + 1, top + 1):
                        relax(i + ln, base + copy_cost(ln, dist), K_COPY, ln, dist)
                    if l > ENUM_LEN:
                        relax(i + l, base + copy_cost(l, dist), K_COPY, l, dist)
                    covered = l
                    if l >= GOOD_MATCH:
                        break
                p = chain[p]
                probes += 1

    seq = []
    pos = n
    while pos > 0:
        seq.append((kind[pos], arg_a[pos], arg_b[pos]))
        pos = prev_pos[pos]
    seq.reverse()
    return best[n], seq


def compress(text, dict_=None, checksum_bits=12, max_length=MAX_LENGTH_DEFAULT):
    d = prepare(dict_, checksum_bits, max_length)
    s = to_units(text)
    if len(s) > d['max_length']:
        raise UrlPackError('input exceeds maxLength')
    _, seq = parse(d, s)
    w = BitWriter()
    at = 0
    for k, a, b in seq:
        if k == K_LIT:
            if a < 128 and a in SYM_LEN:
                w.sym(a)
            elif a < 128 and a in OTHER_REV:
                w.sym(T_OTHER); w.write(OTHER_REV[a], 6)
            else:
                w.sym(T_ESC); w.write(a, 16)
            at += 1
        elif k == K_PCT:
            w.sym(T_PCTU); w.write(a, 8); at += 3
        elif k == K_DICT:
            w.sym(T_DICT); w.write(a, 8); at += len(d['entries'][a])
        elif k == K_COPY:
            w.sym(T_COPY); w.eg(LEN_K, a - MIN_MATCH); w.eg(DIST_K, b - 1); at += a
        else:
            t, ln = b, a
            w.sym(T_RUN); w.write(t, 3); w.eg(LEN_K, ln - MIN_RUN)
            if t == R_DIGITS:
                for j in range(0, ln - 1, 2):
                    w.write((s[at + j] - 48) * 10 + (s[at + j + 1] - 48), 7)
                if ln % 2:
                    w.write(s[at + ln - 1] - 48, 4)
                at += ln
            elif t in (R_HEXL, R_HEXU):
                for j in range(ln):
                    w.write(hex_val(s[at + j]), 4)
                at += ln
            elif t == R_B64:
                for j in range(ln):
                    w.write(ALPHA_REV[s[at + j]], 6)
                at += ln
            elif t in (R_PCTU, R_PCTL):
                for j in range(ln):
                    w.write((hex_val(s[at + 3 * j + 1]) << 4) | hex_val(s[at + 3 * j + 2]), 8)
                at += 3 * ln
            else:
                for j in range(ln):
                    w.write(s[at + j], 16)
                at += ln
    w.sym(T_EOS)
    if d['checksum_bits']:
        w.write(checksum(s, d['checksum_bits']), d['checksum_bits'])
    return w.finish()


# ---- 解码器（§5、§9） ----
HEX_U, HEX_L = '0123456789ABCDEF', '0123456789abcdef'


def decompress(packed, dict_=None, checksum_bits=12, max_length=MAX_LENGTH_DEFAULT):
    d = prepare(dict_, checksum_bits, max_length)
    if not packed or packed[0] != MAGIC:
        raise UrlPackError('not UrlPack data or unsupported version')
    r = BitReader(packed, 1)
    out = []

    def ensure(k):
        if len(out) + k > d['max_length']:
            raise UrlPackError('output exceeds maxLength')

    while True:
        sym = r.sym()
        if sym < 256:
            ensure(1); out.append(sym)
        elif sym == T_OTHER:
            idx = r.read(6)
            if idx >= len(OTHER_CHARS):
                raise UrlPackError('corrupt data (OTHER)')
            ensure(1); out.append(ord(OTHER_CHARS[idx]))
        elif sym == T_ESC:
            ensure(1); out.append(r.read(16))
        elif sym == T_PCTU:
            v = r.read(8); ensure(3)
            out += [37, ord(HEX_U[v >> 4]), ord(HEX_U[v & 15])]
        elif sym == T_DICT:
            di = r.read(8)
            if di >= len(d['entries']):
                raise UrlPackError('dictionary entry #%d missing' % di)
            e = d['entries'][di]
            ensure(len(e)); out += e
        elif sym == T_COPY:
            ln = r.eg(LEN_K) + MIN_MATCH
            dist = r.eg(DIST_K) + 1
            start = len(out) - dist
            if start < 0:
                raise UrlPackError('corrupt data (COPY)')
            ensure(ln)
            for j in range(ln):
                out.append(out[start + j])
        elif sym == T_RUN:
            t = r.read(3)
            ln = r.eg(LEN_K) + MIN_RUN
            if t > R_U16:
                raise UrlPackError('corrupt data (RUN type)')
            if t == R_DIGITS:
                ensure(ln)
                for j in range(0, ln - 1, 2):
                    v = r.read(7)
                    if v > 99:
                        raise UrlPackError('corrupt data (RUN digits)')
                    out += [48 + v // 10, 48 + v % 10]
                if ln % 2:
                    v = r.read(4)
                    if v > 9:
                        raise UrlPackError('corrupt data (RUN digits)')
                    out.append(48 + v)
            elif t in (R_HEXL, R_HEXU):
                hx = HEX_U if t == R_HEXU else HEX_L
                ensure(ln)
                for j in range(ln):
                    out.append(ord(hx[r.read(4)]))
            elif t == R_B64:
                ensure(ln)
                for j in range(ln):
                    out.append(ord(ALPHABET[r.read(6)]))
            elif t in (R_PCTU, R_PCTL):
                hp = HEX_U if t == R_PCTU else HEX_L
                ensure(3 * ln)
                for j in range(ln):
                    v = r.read(8)
                    out += [37, ord(hp[v >> 4]), ord(hp[v & 15])]
            else:
                ensure(ln)
                for j in range(ln):
                    out.append(r.read(16))
        else:  # T_EOS
            if d['checksum_bits'] and r.read(d['checksum_bits']) != checksum(out, d['checksum_bits']):
                raise UrlPackError('checksum mismatch')
            if r.acc != 0 or r.pos != len(packed):
                raise UrlPackError('trailing garbage')
            return from_units(out)


def is_packed(packed, dict_=None, checksum_bits=12, max_length=MAX_LENGTH_DEFAULT):
    """packed 能否按这套配置（字典、校验位数、长度上限）解码。"""
    try:
        decompress(packed, dict_, checksum_bits, max_length)
        return True
    except UrlPackError:
        return False


def is_canonical(packed, dict_=None, checksum_bits=12, max_length=MAX_LENGTH_DEFAULT):
    """packed 是否恰好是这套配置下规范编码器的输出（比 is_packed 更强：会完整解压再压回去）。"""
    try:
        text = decompress(packed, dict_, checksum_bits, max_length)
        return compress(text, dict_, checksum_bits, max_length) == packed
    except UrlPackError:
        return False


__all__ = [
    'compress', 'decompress', 'is_packed', 'is_canonical',
    'to_units', 'from_units', 'UrlPackError',
    'ALPHABET', 'MAGIC', 'FORMAT_VERSION', 'ENCODER_REVISION', 'MAX_DICT', 'MAX_LENGTH_DEFAULT',
    '__version__',
]
