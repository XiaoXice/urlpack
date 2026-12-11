'use strict';
/**
 * 跨语言一致性测试（JS 侧）：消费 conformance/vectors.json。
 *
 * 这份 fixture 是语言无关的，Python 侧 python/tests/test_conformance.py 跑的是同一批数据。
 * 新增一种语言的实现时，照着这个文件把 fixture 跑通即可，不需要 Node。
 */
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const UrlPack = require('./urlpack.js');
const V = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'conformance', 'vectors.json'), 'utf8'));

const fromUnits = units => {
  let s = '';
  for (let i = 0; i < units.length; i++) s += String.fromCharCode(units[i]);
  return s;
};
const codecFor = c => UrlPack.create(V.dictionaries[c.dictionary], { checksumBits: c.checksumBits });

describe('conformance: 格式常量', () => {
  it('魔数、字母表、版本号与 fixture 一致', () => {
    assert.equal(UrlPack.MAGIC, V.magic);
    assert.equal(UrlPack.ALPHABET, V.alphabet);
    assert.equal(UrlPack.FORMAT_VERSION, V.formatVersion);
    assert.equal(UrlPack.ENCODER_REVISION, V.encoderRevision);
  });
});

describe('conformance: accept 向量', () => {
  assert.ok(V.accept.length > 0, 'fixture 为空');
  for (const c of V.accept) {
    it(c.id, () => {
      const text = fromUnits(c.units);
      if (c.text !== undefined) assert.equal(text, c.text, 'units 与 text 字段不一致');
      const codec = codecFor(c);
      assert.equal(codec.compress(text), c.packed, 'compress');
      assert.equal(codec.decompress(c.packed), text, 'decompress');
      assert.equal(codec.isCanonical(c.packed), true, 'isCanonical');
      assert.match(c.packed, /^[A-Za-z0-9_-]+$/, '输出字母表');
    });
  }
});

describe('conformance: reject 向量', () => {
  for (const c of V.reject) {
    it(c.id + ' — ' + c.reason, () => {
      const codec = codecFor(c);
      assert.equal(codec.isPacked(c.packed), false);
      assert.throws(() => codec.decompress(c.packed), /UrlPack:/);
    });
  }
});

describe('conformance: internals（可选，便于新实现分段自查）', () => {
  const I = UrlPack._internals;
  it('checksum', () => {
    for (const c of V.internals.checksum) assert.equal(I.checksum(c.units, c.bits), c.value);
  });
  it('hash3', () => {
    for (const h of V.internals.hash3) assert.equal(I.hash3.apply(null, h.args), h.value);
  });
  it('token 位流总位数', () => {
    for (const t of V.internals.tokenBits) {
      assert.equal(I.parse(I.prepare(V.dictionaries[t.dictionary]), t.text).cost, t.bits);
    }
  });
});
