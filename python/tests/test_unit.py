"""Python 实现的独立测试：不读 conformance fixture，也不依赖 Node。

覆盖 Python 侧特有的行为（参数校验比 JS 严、UTF-16 码元语义、异常类型），
以及几条不依赖具体密文的性质：往返、输出字母表、maxLength 保护、字典追加稳定性。
"""
import random

import pytest

import urlpack

DICT = ['https://', 'http://', 'www.', '.com/', '.cn/', '&utm_', '?utm_source=']
ALPHA = set(urlpack.ALPHABET)


def rt(text, dict_=None, **kw):
    """压缩再解压，返回密文；断言码元序列无损往返且输出只含字母表字符。"""
    packed = urlpack.compress(text, dict_, **kw)
    assert set(packed[1:]) <= ALPHA and packed[0] == urlpack.MAGIC
    assert urlpack.to_units(urlpack.decompress(packed, dict_, **kw)) == urlpack.to_units(text)
    return packed


# ---------------- 数据模型：UTF-16 码元 ----------------
def test_units_roundtrip_is_identity():
    for s in ['', 'a', '你好', '\ud800', '\udfff', '\U0001F600', '\x00\uffff']:
        assert urlpack.from_units(urlpack.to_units(s)) == s


def test_units_roundtrip_normalizes_surrogate_pairs():
    # from_units 把代理对解回单码点，所以它只在码元层面是恒等的，不是 str 层面的恒等
    pair = chr(0xD83D) + chr(0xDE00)
    assert urlpack.from_units(urlpack.to_units(pair)) == '\U0001F600'
    assert urlpack.to_units(urlpack.from_units(urlpack.to_units(pair))) == urlpack.to_units(pair)


def test_surrogate_pair_and_code_point_are_the_same_plaintext():
    # Python 把代理对和对应的单码点视为不同字符串，但两者 UTF-16 码元序列相同 => 密文必须相同，
    # 且解码得到的是单码点形式（往返语义以码元序列相等为准）。
    pair, code_point = chr(0xD83D) + chr(0xDE00), '\U0001F600'
    assert pair != code_point
    assert urlpack.to_units(pair) == urlpack.to_units(code_point)
    assert urlpack.compress(pair) == urlpack.compress(code_point)
    assert urlpack.decompress(urlpack.compress(pair)) == code_point


def test_lone_surrogate_roundtrips():
    for cu in (0xD800, 0xDBFF, 0xDC00, 0xDFFF):
        s = chr(cu)
        assert urlpack.decompress(urlpack.compress(s)) == s


def test_every_code_unit_roundtrips():
    for base in range(0, 0x10000, 256):
        s = urlpack.from_units(list(range(base, base + 256)))
        assert urlpack.to_units(urlpack.decompress(urlpack.compress(s))) == list(range(base, base + 256))


# ---------------- 往返与性质 ----------------
@pytest.mark.parametrize('text', [
    '', 'a', 'abc', '%', '%2', '%zz', '%E4%BD%A0', 'AB', '~',
    'https://www.example.com/', 'https://www.example.com/?utm_source=google&id=12345',
    'eyJhbGciOiJIUzI1NiJ9', '0123456789abcdef', 'a' * 500, 'abc' * 200, '你好世界',
])
def test_roundtrip_samples(text):
    rt(text, DICT)
    rt(text, [])


@pytest.mark.parametrize('bits', [0, 6, 12, 18, 24])
def test_roundtrip_all_checksum_widths(bits):
    rt('https://www.example.com/path?q=1', DICT, checksum_bits=bits)


def test_roundtrip_random_seeded():
    r = random.Random(2026)
    pool = "abcdefghijklmnopqrstuvwxyzABCDEF0123456789-._~:/?#[]@!$&'()*+,;=%你好😀"
    for _ in range(300):
        rt(''.join(r.choice(pool) for _ in range(r.randrange(0, 120))), DICT)


def test_random_strings_are_rejected():
    """判定性：随机字母表串几乎不可能被当成合法密文。"""
    r = random.Random(7)
    accepted = sum(
        urlpack.is_packed('U' + ''.join(r.choice(urlpack.ALPHABET) for _ in range(r.randrange(3, 24))), DICT)
        for _ in range(20000)
    )
    assert accepted <= 2, accepted      # 期望 ~0.08 条（1/26 万 × 2 万）


def test_is_canonical_distinguishes_equivalent_encodings():
    packed = urlpack.compress('https://www.example.com/', DICT)
    assert urlpack.is_packed(packed, DICT) and urlpack.is_canonical(packed, DICT)
    assert not urlpack.is_canonical('U' + 'A' * 8, DICT)


def test_dictionary_append_does_not_change_old_output():
    """字典只在末尾追加时，不含新条目的旧输入输出不变。"""
    text = 'https://www.example.com/path'
    before = urlpack.compress(text, DICT)
    assert urlpack.compress(text, DICT + ['/zzz-unused-prefix/']) == before


def test_wrong_dictionary_is_detected():
    packed = urlpack.compress('你', ['你'])
    assert not urlpack.is_packed(packed, ['彠'])


# ---------------- maxLength ----------------
def test_max_length_rejects_long_input():
    with pytest.raises(urlpack.UrlPackError, match='maxLength'):
        urlpack.compress('a' * 65, DICT, max_length=64)


def test_max_length_rejects_decompression_bomb():
    packed = urlpack.compress('a' * 4096, [])
    assert urlpack.is_packed(packed, [], max_length=8192)
    with pytest.raises(urlpack.UrlPackError, match='maxLength'):
        urlpack.decompress(packed, [], max_length=64)


def test_self_compressed_data_always_decodes_under_same_limit():
    packed = urlpack.compress('a' * 64, DICT, max_length=64)
    assert urlpack.decompress(packed, DICT, max_length=64) == 'a' * 64


# ---------------- 参数校验（比 JS 严格） ----------------
@pytest.mark.parametrize('bad', ['abc', 0, 3.0, {'a': 1}, {'a', 'b'}, iter(['a'])])
def test_dictionary_must_be_list_or_tuple(bad):
    with pytest.raises(urlpack.UrlPackError, match='dictionary'):
        urlpack.compress('a', bad)


def test_dictionary_accepts_tuple_and_none():
    assert urlpack.compress('a', tuple(DICT)) == urlpack.compress('a', DICT)
    assert urlpack.compress('a', None) == urlpack.compress('a', [])


def test_dictionary_entry_must_be_non_empty_string():
    with pytest.raises(urlpack.UrlPackError, match='#1'):
        urlpack.compress('a', ['ok', ''])
    with pytest.raises(urlpack.UrlPackError, match='#0'):
        urlpack.compress('a', [b'bytes'])


def test_dictionary_at_most_256_entries():
    urlpack.compress('a', ['e%d/' % i for i in range(256)])
    with pytest.raises(urlpack.UrlPackError, match='256'):
        urlpack.compress('a', ['e%d/' % i for i in range(257)])


@pytest.mark.parametrize('bad', [1, 5, 13, 30, -12, True, 12.0, '12', None])
def test_checksum_bits_validation(bad):
    with pytest.raises(urlpack.UrlPackError, match='checksumBits'):
        urlpack.compress('a', DICT, checksum_bits=bad)


@pytest.mark.parametrize('bad', [-1, 2 ** 31, True, 1.5, '64', None])
def test_max_length_validation(bad):
    with pytest.raises(urlpack.UrlPackError, match='maxLength'):
        urlpack.compress('a', DICT, max_length=bad)


def test_errors_are_value_errors():
    assert issubclass(urlpack.UrlPackError, ValueError)
    with pytest.raises(ValueError):
        urlpack.decompress('X_8Cw', DICT)


# ---------------- 解码器健壮性 ----------------
@pytest.mark.parametrize('bad', ['', 'X_8Cw', 'U_8C*', 'U_8C你', 'UD_5zA', 'U'])
def test_decoder_rejects_corrupt_input(bad):
    assert not urlpack.is_packed(bad, DICT)
    with pytest.raises(urlpack.UrlPackError):
        urlpack.decompress(bad, DICT)


def test_decoder_rejects_every_truncation():
    packed = urlpack.compress('https://www.example.com/path?utm_source=x', DICT)
    for i in range(len(packed)):
        assert not urlpack.is_packed(packed[:i], DICT)


def test_single_character_corruption_is_mostly_caught():
    """单字符损坏的漏检率应接近 2^-12；这里只要求显著低于 1%。"""
    packed = urlpack.compress('https://www.example.com/path?utm_source=google&id=12345', DICT)
    missed = total = 0
    for i in range(1, len(packed)):
        for ch in urlpack.ALPHABET:
            if ch == packed[i]:
                continue
            total += 1
            bad = packed[:i] + ch + packed[i + 1:]
            if urlpack.is_packed(bad, DICT) and urlpack.decompress(bad, DICT) != urlpack.decompress(packed, DICT):
                missed += 1
    assert missed / total < 0.01, (missed, total)


def test_module_exports_public_api():
    for name in urlpack.__all__:
        assert hasattr(urlpack, name), name
