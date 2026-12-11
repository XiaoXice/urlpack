"""跨语言一致性测试（Python 侧）：消费 conformance/vectors.json。

与 js/conformance.test.js 跑的是同一批向量。这个文件不依赖 Node，也不依赖 JS 实现 ——
Python 实现可以完全独立地自证符合 spec/SPEC.md。
"""
import json
import pathlib
import re

import pytest

import urlpack

VECTORS_PATH = pathlib.Path(__file__).resolve().parents[2] / 'conformance' / 'vectors.json'
V = json.loads(VECTORS_PATH.read_text(encoding='utf-8'))
DICTS = V['dictionaries']
ALPHA_RE = re.compile(r'^[A-Za-z0-9_-]+$')


def _ids(cases):
    return [c['id'] for c in cases]


def test_format_constants():
    assert urlpack.MAGIC == V['magic']
    assert urlpack.ALPHABET == V['alphabet']
    assert urlpack.FORMAT_VERSION == V['formatVersion']
    assert urlpack.ENCODER_REVISION == V['encoderRevision']


def test_fixture_not_empty():
    assert V['accept'] and V['reject']


@pytest.mark.parametrize('case', V['accept'], ids=_ids(V['accept']))
def test_accept(case):
    text = urlpack.from_units(case['units'])
    if 'text' in case:
        assert text == case['text']
    d, bits = DICTS[case['dictionary']], case['checksumBits']

    assert urlpack.compress(text, d, checksum_bits=bits) == case['packed']
    assert urlpack.to_units(urlpack.decompress(case['packed'], d, checksum_bits=bits)) == case['units']
    assert urlpack.is_canonical(case['packed'], d, checksum_bits=bits)
    assert ALPHA_RE.match(case['packed'])


@pytest.mark.parametrize('case', V['reject'], ids=_ids(V['reject']))
def test_reject(case):
    d, bits = DICTS[case['dictionary']], case['checksumBits']
    assert not urlpack.is_packed(case['packed'], d, checksum_bits=bits)
    with pytest.raises(urlpack.UrlPackError):
        urlpack.decompress(case['packed'], d, checksum_bits=bits)


@pytest.mark.parametrize('case', V['internals']['checksum'])
def test_internal_checksum(case):
    assert urlpack.checksum(case['units'], case['bits']) == case['value']


def test_internal_hash3():
    for h in V['internals']['hash3']:
        assert urlpack.hash3(*h['args']) == h['value']


def test_internal_token_bits():
    for t in V['internals']['tokenBits']:
        d = urlpack.prepare(DICTS[t['dictionary']])
        cost, _ = urlpack.parse(d, urlpack.to_units(t['text']))
        assert cost == t['bits']
