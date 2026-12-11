'use strict';
/**
 * 生成 conformance/vectors.json —— 语言无关的 Known-Answer 测试向量。
 *   node tools/gen_vectors.js [--check]
 *
 * 期望密文直接抄自 spec/SPEC.md 附录 A（规范是唯一事实源）；参考实现只用来
 *   1) 把明文算成 UTF-16 码元数组（JSON 里不放孤立代理项，否则 Go 等语言的 JSON 库会把它替换成 U+FFFD）；
 *   2) 自验：compress 必须等于下表的密文，decompress 必须还原，isCanonical 必须为真。
 * 任何一条对不上就直接退出，不会写出错误的向量文件。
 *
 * --check 只校验磁盘上的 vectors.json 与本脚本一致，不写文件（CI 用）。
 */
const fs = require('fs');
const path = require('path');
const assert = require('assert');
const UrlPack = require('../js/urlpack.js');

const OUT = path.join(__dirname, '..', 'conformance', 'vectors.json');
const DEFAULT_DICT = ['https://', 'http://', 'www.', '.com/', '.cn/', '&utm_', '?utm_source='];
const DICTIONARIES = {
  default: DEFAULT_DICT,
  empty: [],
  ni: ['你'],
  tong: ['彠']
};

// ---- 附录 A 表一：默认字典、12 位校验和 ----
const KAT12 = [
  ['empty', '', 'U_8Cw'],
  ['literal-a', 'a', 'UH_Gz'],
  ['literal-e', 'e', 'UD_5z'],
  ['pct-bare', '%', 'U7f5cY'],
  ['pct-truncated-1', '%2', 'U7bv8w8'],
  ['pct-nonhex', '%zz', 'U7dOn_8G'],
  ['pct-upper', '%2A', 'U9FX-oc'],
  ['pct-lower', '%2a', 'U7bh_weA'],
  ['pct-mixed-case', '%aB', 'U7D5B__bw'],
  ['pct-run-digits', '%20%20', 'U9EHi3-YC'],
  ['pct-run-upper', '%E4%BD%A0', 'U9z5L2g_33g'],
  ['pct-run-lower', '%e4%bd%a0', 'U935L2g_wfg'],
  ['literal-abc', 'abc', 'UGt3_t4'],
  ['other-AB', 'AB', 'U9qq_-5E'],
  ['other-tilde', '~', 'U8tf_Rg'],
  ['esc-cjk', '你', 'U_k9g__XA'],
  ['surrogate-pair', '😀', 'U962D3eAP9CY'],            // U+1F600
  ['lone-surrogate', '\uD800', 'U_tgA_27g'],                     // 孤立高代理项，MUST 无损往返
  ['token-id-collision', 'ĀāĆ', 'U97AQABAQEG_3eQ'],  // 码元值与控制 token 内部编号 256-262 重合
  ['copy-bbabbabbbb', 'bbabbabbbb', 'UrrHx7xT_Ax'],
  ['run-digits', '1234567890', 'U9goYicTrX-Ao'],
  ['run-hex-lower', '0123456789abcdef', 'U9goCXWw7I1ueFn-0W'],
  ['run-hex-upper', '0123456789ABCDEF', 'U9oQASNFZ4mrze__mT'],
  ['run-b64-jwt', 'eyJhbGciOiJIUzI1NiJ9', 'UD2xPImFsZyI6IkhTMjU2In3_on'],
  ['run-u16-cjk', '你好世界', 'U95E9gWX1OFnVM_0mA'],
  ['url-simple', 'https://www.example.com/', 'U1ANQIOIwi0NQP_gX'],
  ['url-utm',
    'https://www.example.com/path/to/page?utm_source=google&utm_medium=cpc&utm_campaign=spring_sale&id=12345',
    'U1ANQIOIwi0NQOIlTMj8S6g1BqjOpoagsAekoZui7UFcMIilSs1xYiqsli0NEfn7CjES_-7o'],
  ['url-pct-query', 'https://search.example.cn/s?wd=%E4%BD%A0%E5%A5%BD&ie=utf-8',
    'U1AFgLHU0BxGEWhqCL62vz9xuS9oOWlvdEDORWY_f_nS'],
  ['url-uuid', 'https://api.example.com/v2/items/3fa85f64-5717-4562-b3fc-2c963f66afa6/children?limit=50',
    'U1ABilAcRhFoagd-6aEEFz9kg_qF9kx9hHJHH2EWvsa99jsfZMLJY_Zq-mm6lGvYCurUghZ_Gz_PR'],
  ['copy-a-x100', 'a'.repeat(100), 'UHwDFP_q4'],
  ['copy-abc-x11', 'abc'.repeat(11), 'UGt3gd3_qK'],
  ['url-idn', 'https://例子.测试/路径?查询=值#片段',
    'U1APek-LW1Cj3ptS4vVn71G96_Cdfemfli-LP-UDzy3705I7Xa_-Eg']
];

// ---- 附录 A 表二：其他配置 ----
const KAT_OTHER = [
  ['cs0-empty', 'default', 0, '', 'U_w'],
  ['cs0-literal-a', 'default', 0, 'a', 'UH_'],
  ['cs0-url-simple', 'default', 0, 'https://www.example.com/', 'U1ANQIOIwi0NQP_'],
  ['nodict-url-simple', 'empty', 12, 'https://www.example.com/', 'UpIor7znbbbQHEYRaFDjhP_gX']
];

const toUnits = s => { const u = []; for (let i = 0; i < s.length; i++) u.push(s.charCodeAt(i)); return u; };
const wellFormed = s => !/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?:^|[^\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(s);

function accept(id, dictName, checksumBits, text, packed) {
  const codec = UrlPack.create(DICTIONARIES[dictName], { checksumBits: checksumBits });
  assert.strictEqual(codec.compress(text), packed, 'compress mismatch: ' + id);
  assert.strictEqual(codec.decompress(packed), text, 'decompress mismatch: ' + id);
  assert.strictEqual(codec.isCanonical(packed), true, 'not canonical: ' + id);
  const c = { id: id, dictionary: dictName, checksumBits: checksumBits, units: toUnits(text), packed: packed };
  if (wellFormed(text)) c.text = text;          // 只在不含孤立代理项时给出可读形式；units 才是规范字段
  return c;
}

const cases = KAT12.map(([id, text, packed]) => accept(id, 'default', 12, text, packed))
  .concat(KAT_OTHER.map(([id, dict, bits, text, packed]) => accept(id, dict, bits, text, packed)));

// ---- 附录 A：必须拒绝的输入 ----
const reject = [
  { id: 'reject-empty', dictionary: 'default', checksumBits: 12, packed: '', reason: 'missing magic (empty string)' },
  { id: 'reject-bad-magic', dictionary: 'default', checksumBits: 12, packed: 'X_8Cw', reason: 'wrong magic character' },
  { id: 'reject-bad-char', dictionary: 'default', checksumBits: 12, packed: 'U_8C*', reason: 'character outside the output alphabet' },
  { id: 'reject-trailing', dictionary: 'default', checksumBits: 12, packed: 'UD_5zA', reason: 'trailing garbage after EOS' }
];
const TRUNC = 'U1ANQIOIwi0NQP_gX';
for (let i = 1; i < TRUNC.length; i++) {
  reject.push({ id: 'reject-truncated-' + i, dictionary: 'default', checksumBits: 12, packed: TRUNC.slice(0, i), reason: 'proper prefix of a valid frame' });
}
reject.push({ id: 'reject-missing-dict', dictionary: 'empty', checksumBits: 12, packed: TRUNC, reason: 'DICT index with an empty dictionary' });
const NI_PACKED = UrlPack.create(DICTIONARIES.ni).compress('你');
reject.push({ id: 'reject-wrong-dict', dictionary: 'tong', checksumBits: 12, packed: NI_PACKED, reason: 'same-shape dictionary with different content: checksum mismatch' });

for (const c of reject) {
  const codec = UrlPack.create(DICTIONARIES[c.dictionary], { checksumBits: c.checksumBits });
  assert.strictEqual(codec.isPacked(c.packed), false, 'should be rejected: ' + c.id);
}

// ---- 可选：内部标量，供新实现分段自查（不是黑盒一致性要求）----
const I = UrlPack._internals;
const internals = {
  comment: 'Optional. Intermediate values for debugging a new implementation; not part of black-box conformance.',
  checksum: [
    { units: toUnits(''), bits: 12, value: I.checksum('', 12) },
    { units: toUnits('https://www.example.com/'), bits: 12, value: I.checksum('https://www.example.com/', 12) },
    { units: toUnits('a'), bits: 24, value: I.checksum('a', 24) },
    { units: toUnits('你'), bits: 12, value: I.checksum('你', 12) },
    { units: toUnits('彠'), bits: 12, value: I.checksum('彠', 12) }
  ],
  hash3: [{ args: [97, 98, 99], value: I.hash3(97, 98, 99) }],
  tokenBits: [{ text: 'https://www.example.com/', dictionary: 'default', bits: 76 }]
};
assert.strictEqual(internals.checksum[0].value, 3083);
assert.strictEqual(internals.checksum[1].value, 2071);
assert.strictEqual(internals.checksum[2].value, 8434099);
assert.strictEqual(internals.checksum[3].value, 3932);
assert.strictEqual(internals.checksum[4].value, 1081);
assert.strictEqual(internals.hash3[0].value, 4234148872);
assert.strictEqual(I.parse(I.prepare(DEFAULT_DICT), 'https://www.example.com/').cost, 76);

const doc = {
  $comment: 'Language-neutral Known-Answer Tests for UrlPack. Generated by tools/gen_vectors.js from spec/SPEC.md Appendix A — do not edit by hand.',
  formatVersion: UrlPack.FORMAT_VERSION,
  encoderRevision: UrlPack.ENCODER_REVISION,
  magic: UrlPack.MAGIC,
  alphabet: UrlPack.ALPHABET,
  defaults: { checksumBits: 12, maxLength: 16777216 },
  units: 'Plaintext is a sequence of UTF-16 code units. "units" is normative; "text" is a convenience copy, omitted when the plaintext contains lone surrogates.',
  dictionaries: DICTIONARIES,
  accept: cases,
  reject: reject,
  internals: internals
};

const json = JSON.stringify(doc, null, 2) + '\n';
if (process.argv.includes('--check')) {
  const on_disk = fs.readFileSync(OUT, 'utf8');
  if (on_disk !== json) {
    console.error('conformance/vectors.json is out of date; run: node tools/gen_vectors.js');
    process.exit(1);
  }
  console.log('conformance/vectors.json up to date: %d accept, %d reject', cases.length, reject.length);
} else {
  fs.writeFileSync(OUT, json);
  console.log('wrote %s: %d accept, %d reject', path.relative(process.cwd(), OUT), cases.length, reject.length);
}
