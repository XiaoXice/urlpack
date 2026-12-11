'use strict';
/**
 * UrlPack v1 测试套件
 *   运行:  npm test            （node --test + c8，要求 100% 行 / 分支 / 函数 / 语句覆盖）
 *   或:    node --test urlpack.test.js
 *
 * 分组：
 *   A. 规范锁定（码表、常量、Known-Answer 向量——任何格式改动都会使这些用例失败）
 *   B. 单元级分支覆盖（位流、整数编码、码表构建、参数校验）
 *   C. 编码器路径覆盖（每种 token、每条 DP 分支）
 *   D. 解码器错误路径（每一种损坏方式）
 *   E. 性质测试（确定性种子模糊：往返、字母表、字典稳定、判定性、膨胀上界）
 *   F. 算法性质（精确最优性 Oracle、全码元遍历、穷举单字符损坏、错配字典、性能回归）
 *   G. 模块加载胶水（AMD / 全局 / 无 globalThis）
 */
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');

const UrlPack = require('./urlpack.js');
const I = UrlPack._internals;
const T = I.T, R = I.R, P = I.PARAMS;
const { BitWriter, BitReader } = I;

/* ---------- 工具 ---------- */
// 确定性 PRNG（mulberry32），保证模糊测试可复现
function rng(seed) {
  let a = seed >>> 0;
  return function () {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const URL_CHARS = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-._~:/?#[]@!$&'()*+,;=%";
const ALPHA_RE = /^[A-Za-z0-9_-]*$/;
function randStr(r, chars, len) { let s = ''; for (let i = 0; i < len; i++) s += chars[Math.floor(r() * chars.length)]; return s; }
function randUnicode(r, len) { let s = ''; for (let i = 0; i < len; i++) s += String.fromCharCode(Math.floor(r() * 0x10000)); return s; }
function rawCodec() { return UrlPack.create([], { checksumBits: 0 }); }   // 便于手工构造位流
function strOf(w) { return w.finish(); }
const DICT = ['https://', 'http://', 'www.', '.com/', '.cn/', '&utm_', '?utm_source='];
const rt = (codec, s) => { const p = codec.compress(s); assert.match(p, ALPHA_RE); assert.equal(codec.decompress(p), s, 'roundtrip ' + JSON.stringify(s)); return p; };

/* ====================================================================== */
describe('A. 规范锁定', () => {
  it('输出字母表与魔数', () => {
    assert.equal(UrlPack.ALPHABET, 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_');
    assert.equal(UrlPack.MAGIC, 'U');
    assert.equal(UrlPack.FORMAT_VERSION, 1);
    assert.equal(UrlPack.ENCODER_REVISION, 'canonical-1');
    assert.equal(UrlPack.MAX_DICT, 256);
  });

  it('规范编码器参数与 RUN 类型编号', () => {
    assert.deepEqual(P, {
      MIN_MATCH: 3, MAX_MATCH: 4096, MAX_CHAIN: 64, GOOD_MATCH: 48, ENUM_LEN: 64, MIN_RUN: 2,
      LEN_K: 1, DIST_K: 2, CHECKSUM_BITS: 12, MAX_LENGTH: 1 << 24
    });
    assert.deepEqual(R, { DIGITS: 0, HEXL: 1, HEXU: 2, B64: 3, PCTU: 4, PCTL: 5, U16: 6 });
    assert.equal(I.OTHER_CHARS, 'ABCDEFGHIJKLMNOPQRSTUVWXYZ~#[]@!$\'()*,; "<>\\^`{|}');
    assert.equal(I.OTHER_CHARS.length, 49);
  });

  it('主码表（53 个符号的 canonical Huffman 码）', () => {
    // 规范 §4 的完整码表
    const EXPECTED = [["e","0000"],["a","0001"],["t","0010"],["o","0011"],["i","0100"],["n","01010"],["s","01011"],["r","01100"],["l","01101"],["c","01110"],["d","01111"],["m","10000"],["p","10001"],["u","10010"],["/","10011"],[".","101000"],["h","101001"],["g","101010"],["b","101011"],["f","101100"],["w","101101"],["y","101110"],["v","101111"],["k","110000"],["-","110001"],["_","110010"],["=","110011"],["&","110100"],["DICT","110101"],["0","1101100"],["1","1101101"],["2","1101110"],["3","1101111"],["4","1110000"],["x","1110001"],["j","1110010"],["q","1110011"],["z","1110100"],["?","1110101"],["%","1110110"],[":","1110111"],["COPY","1111000"],["OTHER","1111001"],["PCTU","1111010"],["RUN","1111011"],["5","11111000"],["6","11111001"],["7","11111010"],["8","11111011"],["9","11111100"],["+","11111101"],["ESC","11111110"],["EOS","11111111"]];
    const tb = I.TABLES;
    let count = 0;
    for (let s = 0; s < 263; s++) if (tb.symLen[s]) count++;
    assert.equal(count, 53);
    assert.equal(EXPECTED.length, 53);
    for (const [name, code] of EXPECTED) {
      const sym = name.length === 1 ? name.charCodeAt(0) : T[name];
      assert.equal(tb.symLen[sym], code.length, 'len of ' + name);
      assert.equal(tb.symCode[sym].toString(2).padStart(code.length, '0'), code, 'code of ' + name);
    }
    for (let idx = 0; idx < 256; idx++) {            // 解码表与编码表互逆
      const sym = tb.decSym[idx], len = tb.decLen[idx];
      assert.equal(tb.symLen[sym], len);
      assert.equal(idx >> (8 - len), tb.symCode[sym]);
    }
  });

  it('Known-Answer 向量（默认 12 位校验和，字典 DICT）', () => {
    const c = UrlPack.create(DICT);
    const KAT = [
      ['', 'U_8Cw'], ['a', 'UH_Gz'], ['e', 'UD_5z'], ['%', 'U7f5cY'], ['%2', 'U7bv8w8'], ['%zz', 'U7dOn_8G'],
      ['%2A', 'U9FX-oc'], ['%2a', 'U7bh_weA'], ['%aB', 'U7D5B__bw'], ['%20%20', 'U9EHi3-YC'],
      ['%E4%BD%A0', 'U9z5L2g_33g'], ['%e4%bd%a0', 'U935L2g_wfg'],
      ['abc', 'UGt3_t4'], ['AB', 'U9qq_-5E'], ['~', 'U8tf_Rg'], ['你', 'U_k9g__XA'],
      ['😀', 'U962D3eAP9CY'], ['\uD800', 'U_tgA_27g'], ['\u0100\u0101\u0106', 'U97AQABAQEG_3eQ'], ['bbabbabbbb', 'UrrHx7xT_Ax'],
      ['1234567890', 'U9goYicTrX-Ao'], ['0123456789abcdef', 'U9goCXWw7I1ueFn-0W'], ['0123456789ABCDEF', 'U9oQASNFZ4mrze__mT'],
      ['eyJhbGciOiJIUzI1NiJ9', 'UD2xPImFsZyI6IkhTMjU2In3_on'], ['你好世界', 'U95E9gWX1OFnVM_0mA'],
      ['https://www.example.com/', 'U1ANQIOIwi0NQP_gX'],
      ['https://www.example.com/path/to/page?utm_source=google&utm_medium=cpc&utm_campaign=spring_sale&id=12345',
        'U1ANQIOIwi0NQOIlTMj8S6g1BqjOpoagsAekoZui7UFcMIilSs1xYiqsli0NEfn7CjES_-7o'],
      ['https://search.example.cn/s?wd=%E4%BD%A0%E5%A5%BD&ie=utf-8', 'U1AFgLHU0BxGEWhqCL62vz9xuS9oOWlvdEDORWY_f_nS'],
      ['https://api.example.com/v2/items/3fa85f64-5717-4562-b3fc-2c963f66afa6/children?limit=50',
        'U1ABilAcRhFoagd-6aEEFz9kg_qF9kx9hHJHH2EWvsa99jsfZMLJY_Zq-mm6lGvYCurUghZ_Gz_PR'],
      ['a'.repeat(100), 'UHwDFP_q4'], ['abc'.repeat(11), 'UGt3gd3_qK'],
      ['https://例子.测试/路径?查询=值#片段', 'U1APek-LW1Cj3ptS4vVn71G96_Cdfemfli-LP-UDzy3705I7Xa_-Eg']
    ];
    for (const [input, packed] of KAT) {
      assert.equal(c.compress(input), packed, 'compress ' + JSON.stringify(input));
      assert.equal(c.decompress(packed), input, 'decompress ' + packed);
      assert.equal(c.isCanonical(packed), true);
    }
  });

  it('Known-Answer 向量（校验和 0 位 / 无字典）', () => {
    const c0 = UrlPack.create(DICT, { checksumBits: 0 });
    assert.equal(c0.compress(''), 'U_w');
    assert.equal(c0.compress('a'), 'UH_');
    assert.equal(c0.compress('https://www.example.com/'), 'U1ANQIOIwi0NQP_');
    assert.equal(UrlPack.compress('https://www.example.com/'), 'UpIor7znbbbQHEYRaFDjhP_gX');
  });

  it('校验和与哈希函数', () => {
    assert.equal(I.checksum('https://www.example.com/', 12), 2071);
    assert.equal(I.checksum('', 12), 3083);
    assert.equal(I.checksum('a', 24), 8434099);
    assert.equal(I.checksum('你', 12), 3932);
    assert.equal(I.checksum('彠', 12), 1081);            // 仅高 4 位不同的码元必须得到不同校验和
    assert.equal(I.checksum([0x4F60], 12), 3932);                 // 数组输入（解码端）与字符串输入一致
    assert.equal(I.hash3(97, 98, 99), 4234148872);
  });
});

/* ====================================================================== */
describe('B. 单元级分支', () => {
  it('buildTables: 正常 / 重复符号 / 不完整 / OTHER 过长 / OTHER 重叠', () => {
    const ok = I.buildTables([[1, 'ab']], 'c');
    assert.equal(ok.symCode[97], 0); assert.equal(ok.symCode[98], 1); assert.equal(ok.otherRev[99], 0);
    assert.throws(() => I.buildTables([[1, 'a'], [1, 'a']], ''), /duplicate symbol/);
    assert.throws(() => I.buildTables([[2, 'ab']], ''), /not a complete prefix code/);
    assert.throws(() => I.buildTables([[1, 'ab']], 'c'.repeat(65)), /OTHER table too long/);
    assert.throws(() => I.buildTables([[1, 'ab']], 'a'), /OTHER table overlaps/);
  });

  it('literalCost / 字符类谓词', () => {
    assert.equal(I.literalCost('e'.charCodeAt(0)), 4);
    assert.equal(I.literalCost('A'.charCodeAt(0)), 13);
    assert.equal(I.literalCost(1), 24);
    assert.equal(I.literalCost('你'.charCodeAt(0)), 24);
    const cc = ch => ch.charCodeAt(0);
    assert.ok(I.isDigit(cc('5')) && !I.isDigit(cc('a')));
    assert.ok(I.isHexL(cc('f')) && !I.isHexL(cc('F')) && I.isHexL(cc('0')));
    assert.ok(I.isHexU(cc('F')) && !I.isHexU(cc('f')) && !I.isHexU(cc('G')));
    assert.ok(I.isB64(cc('_')) && I.isB64(cc('-')) && !I.isB64(cc('.')) && !I.isB64(0x4F60));
    assert.ok(I.isU16(0x4F60) && I.isU16(1) && !I.isU16(cc('A')) && !I.isU16(cc('e')));
  });

  it('ES5 基础工具：imul 与 Math.imul 一致、bitLength、matchAt', () => {
    const r = rng(11);
    for (let t = 0; t < 20000; t++) {
      const a = (r() * 4294967296) >>> 0, b = (r() * 4294967296) >>> 0;
      assert.equal(I.imul(a, b), Math.imul(a, b));
    }
    for (const [a, b] of [[0, 0], [-1, -1], [0x7fffffff, 2], [0x80000000, 0x80000000], [16777619, 0x811C9DC5], [0xC2B2AE35, 0xffffffff]]) {
      assert.equal(I.imul(a, b), Math.imul(a, b));
    }
    assert.equal(I.bitLength(0), 0); assert.equal(I.bitLength(1), 1); assert.equal(I.bitLength(255), 8);
    assert.equal(I.bitLength(256), 9); assert.equal(I.bitLength(0xffffffff), 32); assert.equal(I.bitLength(-1), 32);
    for (let m = 1; m < 70000; m += 7) assert.equal(I.bitLength(m), 32 - Math.clz32(m));
    assert.equal(I.matchAt('xhttps://y', 'https://', 1), true);
    assert.equal(I.matchAt('xhttps://y', 'https://', 0), false);
    assert.equal(I.matchAt('ab', 'abc', 0), false);              // 越界读到 NaN，不抛错
  });

  it('hexVal: 四条分支', () => {
    assert.equal(I.hexVal(0x30), 0); assert.equal(I.hexVal(0x39), 9);
    assert.equal(I.hexVal(0x41), 10); assert.equal(I.hexVal(0x46), 15);
    assert.equal(I.hexVal(0x61), 10); assert.equal(I.hexVal(0x66), 15);
    assert.equal(I.hexVal(0x47), -1); assert.equal(I.hexVal(0x67), -1); assert.equal(I.hexVal(0x2F), -1);
  });

  it('runCost / copyCost 与规范 §10 的成本模型一致', () => {
    assert.equal(I.runCost(R.DIGITS, 2), 10 + 2 + 7);
    assert.equal(I.runCost(R.DIGITS, 3), 10 + 2 + 7 + 4);
    assert.equal(I.runCost(R.HEXL, 8), 10 + I.egBits(1, 6) + 32);
    assert.equal(I.runCost(R.HEXU, 8), I.runCost(R.HEXL, 8));
    assert.equal(I.runCost(R.B64, 20), 10 + I.egBits(1, 18) + 120);
    assert.equal(I.runCost(R.PCTU, 3), 10 + I.egBits(1, 1) + 24);
    assert.equal(I.runCost(R.PCTL, 3), I.runCost(R.PCTU, 3));
    assert.equal(I.runCost(R.U16, 2), 10 + 2 + 32);
    assert.equal(I.copyCost(3, 1), 7 + 2 + 3);
    assert.equal(I.copyCost(10, 100), 7 + 6 + 11);
  });

  it('egBits 与 BitWriter.eg / BitReader.eg 一致', () => {
    for (const k of [0, 1, 2, 3]) {
      for (const n of [0, 1, 2, 3, 7, 8, 100, 65535, 1000000]) {
        const w = new BitWriter(); w.eg(k, n); w.write(0, 5);
        const s = strOf(w);
        const r = new BitReader(s, 1);
        assert.equal(r.eg(k), n);
        const bits = (s.length - 1) * 6;              // 实际写入位数向上取整到 6
        assert.ok(I.egBits(k, n) + 5 <= bits && bits < I.egBits(k, n) + 5 + 6);
      }
    }
  });

  it('BitWriter / BitReader: 0 位、24 / 25 / 31 / 32 / 48 位、补齐、读到末尾', () => {
    const w = new BitWriter();
    w.write(0, 0);                                     // 0 位：无操作
    w.write(0xABCDEF, 24);
    w.write(0x1ABCDEF, 25);                            // > 24 位：拆段
    w.write(0x7FFFFFFF, 31);
    w.write(0xFFFFFFFF, 32);
    w.write(5, 3);
    w.write(2 ** 48 - 1, 48);
    const s = strOf(w);
    assert.match(s, ALPHA_RE);
    assert.equal(s[0], 'U');
    const r = new BitReader(s, 1);
    assert.equal(r.read(0), 0);
    assert.equal(r.read(24), 0xABCDEF);
    assert.equal(r.read(25), 0x1ABCDEF);
    assert.equal(r.read(31), 0x7FFFFFFF);
    assert.equal(r.read(32), 0xFFFFFFFF);
    assert.equal(r.read(3), 5);
    assert.equal(r.read(48), 2 ** 48 - 1);
    assert.throws(() => r.read(6), /unexpected end of data/);
    // finish 时无剩余位（24 位整）不补字符；有剩余补一个
    const w1 = new BitWriter(); w1.write(0, 24); assert.equal(strOf(w1).length, 5);
    const w2 = new BitWriter(); w2.write(0, 25); assert.equal(strOf(w2).length, 6);
    const w3 = new BitWriter(); assert.equal(strOf(w3), 'U');
  });

  it('BitReader: 非法字符（ASCII / 非 ASCII）', () => {
    assert.throws(() => new BitReader('U*', 1).read(6), /invalid character at 1/);
    assert.throws(() => new BitReader('U你', 1).read(6), /invalid character at 1/);
  });

  it('prepare: 字典与选项校验', () => {
    assert.doesNotThrow(() => UrlPack.create());
    assert.doesNotThrow(() => UrlPack.create(null));
    assert.doesNotThrow(() => UrlPack.create([], {}));
    assert.doesNotThrow(() => UrlPack.create([], { checksumBits: 24, maxLength: 10 }));
    assert.doesNotThrow(() => UrlPack.create([], { maxLength: 0 }));
    assert.doesNotThrow(() => UrlPack.create([], { maxLength: 2147483647 }));
    assert.doesNotThrow(() => UrlPack.create(Array.from({ length: 256 }, (_, i) => 'e' + i)));
    assert.throws(() => UrlPack.create('abc'), /must be an array/);
    assert.throws(() => UrlPack.create(Array.from({ length: 257 }, (_, i) => 'e' + i)), /at most 256/);
    assert.throws(() => UrlPack.create([''], {}), /entry #0 must be a non-empty string/);
    assert.throws(() => UrlPack.create(['ok', 5]), /entry #1 must be a non-empty string/);
    assert.throws(() => UrlPack.create([], { checksumBits: 7 }), /checksumBits must be/);
    for (const bad of [-1, NaN, Infinity, '10', true, 1.5, 2147483648, {}]) {
      assert.throws(() => UrlPack.create([], { maxLength: bad }), /maxLength must be an integer/, 'maxLength ' + String(bad));
    }
    const c = UrlPack.create(['x', 'y'], { checksumBits: 6, maxLength: 99 });
    assert.deepEqual(c.dictionary, ['x', 'y']);
    assert.deepEqual(c.options, { checksumBits: 6, maxLength: 99 });
    // 同首字符的两条字典项共享一个列表
    const d = UrlPack.create(['ab', 'ac']);
    assert.equal(d.decompress(d.compress('acab')), 'acab');
  });
});

/* ====================================================================== */
describe('C. 编码器路径', () => {
  const c = UrlPack.create(DICT);

  it('字面量三类：主表 / OTHER / ESC', () => {
    rt(c, 'etaoin/.-_=&0123456789xjqz?%:+');
    rt(c, I.OTHER_CHARS);
    rt(c, '\u0000\u0001\u007f\u0080ÿ中￿');
    rt(c, 'e\u0001A你');                               // 单个孤立字符各走各的路径
  });

  it('%XX：单个 / 大写运行 / 小写运行 / 纯数字 / 混合大小写 / 非十六进制 / 末尾截断', () => {
    rt(c, '%2A'); rt(c, '%2A%E4%BD'); rt(c, '%2a%e4%bd'); rt(c, '%20%7e'); rt(c, '%aB%Ab');
    rt(c, '%zz%g0%0g'); rt(c, '%'); rt(c, '%2'); rt(c, 'ab%'); rt(c, '%%%'); rt(c, '%E4%bd%A0%bd%A0%bd');
    assert.equal(c.decompress(c.compress('%20')), '%20');
    assert.equal(c.decompress(c.compress('%2a%2A')), '%2a%2A');
  });

  it('字典：命中 / 首字符命中但不匹配 / 剩余长度不足', () => {
    const d = UrlPack.create(['abc', 'abd', 'xyz']);
    rt(d, 'abcabdxyz');
    rt(d, 'ax');          // 'a' 有列表，但 'abc'/'abd' 都不匹配
    rt(d, 'ab');          // 剩余长度 < 条目长度
    rt(d, 'zabc');        // 'z' 无列表
    assert.equal(d.compress('abc').length, 7);        // 'U' + ceil((DICT 14 + EOS 8 + 校验 12) / 6) = 1 + 6
  });

  it('RUN：数字（奇/偶长度）/ 小写 hex / 大写 hex / base64url / UTF-16 / 超过 ENUM_LEN 的长序列', () => {
    rt(c, '12345'); rt(c, '123456'); rt(c, '1'.repeat(65)); rt(c, '0'.repeat(200));
    rt(c, 'deadbeef00'); rt(c, 'DEADBEEF00'); rt(c, 'dEaDbEeF');
    rt(c, 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0'); rt(c, 'A-_z'.repeat(40));
    rt(c, '你好世界'); rt(c, '\u0001\u0002\u0003'); rt(c, '中'.repeat(70)); rt(c, '😀'.repeat(10));
    rt(c, '%E4%BD%A0'.repeat(30)); rt(c, '%e4%bd%a0'.repeat(30));
    rt(c, 'id=12345&h=abcdef0123&t=' + 'Zz9_'.repeat(5));
  });

  it('COPY：短串无匹配 / 距离 1 的长匹配（GOOD_MATCH 提前停止）/ 重叠复制 / 超过 ENUM_LEN', () => {
    rt(c, 'ab'); rt(c, 'abc');
    rt(c, 'a'.repeat(100));
    rt(c, 'ab'.repeat(60));
    rt(c, 'xyzxyz');       // 长度 3、距离 3
    rt(c, 'hello/world/'.repeat(20));
  });

  it('COPY：审查反例 bbabbabbbb 现在取到更优解析（COPY(4,3)+COPY(3,1)）', () => {
    assert.equal(c.compress('bbabbabbbb').length, 11);
  });

  it('COPY：哈希冲突导致匹配长度 < MIN_MATCH 的候选被丢弃', () => {
    // 找两组不同的三码元，hash3 相同
    const seen = new Map(); let pair = null;
    outer: for (let a = 33; a < 127; a++) for (let b = 33; b < 127; b++) for (let d = 33; d < 127; d++) {
      const h = I.hash3(a, b, d), k = String.fromCharCode(a, b, d);
      if (seen.has(h) && seen.get(h) !== k) { pair = [seen.get(h), k]; break outer; }
      seen.set(h, k);
    }
    assert.ok(pair, 'expected a hash collision among printable ASCII trigrams');
    rt(c, pair[0] + pair[1]);           // 位置 3 的三码元与位置 0 同 hash，但内容不同
    rt(c, pair[1] + pair[0] + pair[1]); // 冲突后仍能找到真正的匹配
  });

  it('COPY：哈希链探测次数达到 MAX_CHAIN 上限；较远距离更长匹配覆盖较近的短匹配', () => {
    let s = '';
    for (let i = 0; i < 80; i++) s += 'abc' + String.fromCharCode(0x4e00 + i);   // 同一三码元后接 80 个不同字符
    rt(c, s);
    rt(c, 'abcdefgh' + 'abcxy' + 'abcdefgh');   // 距离 5 匹配 3，距离 13 匹配 8
  });

  it('COPY：匹配长度达到 MAX_MATCH 上限；LCP 续算在 MAX_MATCH 边界处正确', () => {
    rt(c, 'b'.repeat(P.MAX_MATCH + 50));
    rt(c, 'xy'.repeat(P.MAX_MATCH));
  });

  it('校验和 0 / 6 / 12 / 18 / 24 位都能往返，输出长度单调', () => {
    let prev = -1;
    for (const bits of [0, 6, 12, 18, 24]) {
      const cc = UrlPack.create(DICT, { checksumBits: bits });
      const p = rt(cc, 'https://www.example.com/x?y=1');
      assert.ok(p.length >= prev); prev = p.length;
    }
  });

  it('maxLength 同时约束编码输入：自己压缩的数据自己一定能解', () => {
    const cc = UrlPack.create(DICT, { maxLength: 3 });
    assert.equal(cc.decompress(cc.compress('xyz')), 'xyz');
    assert.throws(() => cc.compress('wxyz'), /input exceeds maxLength/);
    assert.equal(UrlPack.create(DICT, { maxLength: 0 }).decompress(UrlPack.create(DICT, { maxLength: 0 }).compress('')), '');
  });

  it('输入会被 String() 转换；确定性', () => {
    assert.equal(c.decompress(c.compress(12345)), '12345');
    assert.equal(c.compress('https://a.b/c'), c.compress('https://a.b/c'));
  });
});

/* ====================================================================== */
describe('D. 解码器错误路径', () => {
  const c = UrlPack.create(DICT);
  const raw = rawCodec();

  it('魔数缺失或错误', () => {
    assert.throws(() => c.decompress(''), /not UrlPack data/);
    assert.throws(() => c.decompress('X_8Cw'), /not UrlPack data/);
    assert.throws(() => c.decompress('https://a.b/'), /not UrlPack data/);
  });

  it('截断', () => {
    const p = c.compress('https://www.example.com/path?x=1&id=123456');
    for (let k = 1; k < p.length; k++) assert.throws(() => c.decompress(p.slice(0, k)));
  });

  it('非法字符', () => {
    assert.throws(() => c.decompress('U_8C*'), /invalid character/);
    assert.throws(() => c.decompress('U_8C你'), /invalid character/);
  });

  it('OTHER 索引越界', () => {
    const w = new BitWriter(); w.sym(T.OTHER); w.write(63, 6); w.sym(T.EOS);
    assert.throws(() => raw.decompress(strOf(w)), /corrupt data \(OTHER\)/);
  });

  it('字典索引缺失', () => {
    const p = c.compress('https://x');
    assert.throws(() => UrlPack.decompress(p), /dictionary entry #0 missing/);
    assert.throws(() => UrlPack.create(['https://']).decompress(c.compress('www.')), /entry #2 missing/);
  });

  it('COPY 距离越界', () => {
    const w = new BitWriter(); w.sym(T.COPY); w.eg(P.LEN_K, 0); w.eg(P.DIST_K, 0); w.sym(T.EOS);
    assert.throws(() => raw.decompress(strOf(w)), /corrupt data \(COPY\)/);
  });

  it('Exp-Golomb 前导零过多', () => {
    const w = new BitWriter(); w.sym(T.COPY); w.write(0, 24); w.write(0, 10);
    assert.throws(() => raw.decompress(strOf(w)), /corrupt data \(integer\)/);
  });

  it('RUN：保留类型 / 数字对 > 99 / 单数字 > 9', () => {
    let w = new BitWriter(); w.sym(T.RUN); w.write(7, 3); w.eg(P.LEN_K, 0); w.sym(T.EOS);
    assert.throws(() => raw.decompress(strOf(w)), /corrupt data \(RUN type\)/);
    w = new BitWriter(); w.sym(T.RUN); w.write(R.DIGITS, 3); w.eg(P.LEN_K, 0); w.write(100, 7); w.sym(T.EOS);
    assert.throws(() => raw.decompress(strOf(w)), /corrupt data \(RUN digits\)/);
    w = new BitWriter(); w.sym(T.RUN); w.write(R.DIGITS, 3); w.eg(P.LEN_K, 1); w.write(42, 7); w.write(10, 4); w.sym(T.EOS);
    assert.throws(() => raw.decompress(strOf(w)), /corrupt data \(RUN digits\)/);
    // 对照：合法的 3 位数字运行
    w = new BitWriter(); w.sym(T.RUN); w.write(R.DIGITS, 3); w.eg(P.LEN_K, 1); w.write(42, 7); w.write(9, 4); w.sym(T.EOS);
    assert.equal(raw.decompress(strOf(w)), '429');
  });

  it('maxLength：COPY / DICT / RUN 展开前拒绝；字面量累计拒绝；恰好等于上限通过', () => {
    const lim = n => UrlPack.create(DICT, { maxLength: n });
    assert.throws(() => lim(10).decompress(c.compress('a'.repeat(100))), /exceeds maxLength/);           // COPY
    assert.throws(() => lim(4).decompress(c.compress('https://')), /exceeds maxLength/);                 // DICT（8 码元）
    assert.throws(() => lim(5).decompress(c.compress('1234567890')), /exceeds maxLength/);               // RUN
    assert.throws(() => lim(2).decompress(c.compress('xyz')), /exceeds maxLength/);                      // 字面量
    assert.throws(() => lim(0).decompress(c.compress('A')), /exceeds maxLength/);                        // OTHER
    assert.throws(() => lim(2).decompress(c.compress('%2A')), /exceeds maxLength/);                      // PCTU
    assert.throws(() => lim(0).decompress(c.compress('你')), /exceeds maxLength/);                       // ESC
    assert.equal(lim(3).decompress(c.compress('xyz')), 'xyz');
    assert.equal(lim(100).decompress(c.compress('a'.repeat(100))), 'a'.repeat(100));
    assert.equal(lim(0).decompress(c.compress('')), '');
    assert.equal(lim(300).decompress(c.compress('ab'.repeat(150))), 'ab'.repeat(150));                   // 缓冲区扩容
  });

  it('校验和不匹配', () => {
    const w = new BitWriter(); w.sym('a'.charCodeAt(0)); w.sym(T.EOS);
    w.write((I.checksum('a', 12) + 1) & 4095, 12);
    assert.throws(() => c.decompress(strOf(w)), /checksum mismatch/);
  });

  it('尾部垃圾：多余字符 / 补齐位非零', () => {
    assert.throws(() => c.decompress(c.compress('e') + 'A'), /trailing garbage/);
    const w = new BitWriter(); w.sym(T.EOS); w.write(I.checksum('', 12), 12); w.write(15, 4);
    assert.throws(() => c.decompress(strOf(w)), /trailing garbage/);
  });

  it('isPacked / isCanonical 与顶层 API', () => {
    const p = c.compress('https://a.b/c');
    assert.equal(c.isPacked(p), true);
    assert.equal(c.isPacked(p + 'A'), false);
    assert.equal(c.isCanonical(p), true);
    assert.equal(c.isCanonical(p + 'A'), false);
    // 合法但非规范：用 ESC 编码 'a'
    const w = new BitWriter(); w.sym(T.ESC); w.write(97, 16); w.sym(T.EOS); w.write(I.checksum('a', 12), 12);
    assert.equal(c.isPacked(strOf(w)), true);
    assert.equal(c.isCanonical(strOf(w)), false);
    assert.equal(UrlPack.isPacked(p, DICT), true);
    assert.equal(UrlPack.isPacked(p, []), false);
    assert.equal(UrlPack.decompress(UrlPack.compress('x?y=1', DICT), DICT), 'x?y=1');
    assert.equal(UrlPack.decompress(UrlPack.compress('x', null, { checksumBits: 0 }), null, { checksumBits: 0 }), 'x');
  });
});

/* ====================================================================== */
describe('E. 性质测试（确定性种子）', () => {
  const c = UrlPack.create(DICT);

  it('随机 URL 字符串 / 随机 Unicode / 混合 往返', () => {
    const r = rng(1);
    for (let t = 0; t < 1500; t++) {
      rt(c, randStr(r, URL_CHARS, Math.floor(r() * 300)));
      rt(c, randUnicode(r, Math.floor(r() * 80)));
      rt(c, randStr(r, URL_CHARS, Math.floor(r() * 40)) + randUnicode(r, Math.floor(r() * 10)) + randStr(r, URL_CHARS, Math.floor(r() * 40)));
    }
  });

  const WORDS = ['https://', 'http://', 'www.', 'example', 'shop', 'api', '.com', '.cn', '.org', '/', '?', '&', '=', 'id',
    'page', 'q', 'utm_source', 'google', 'token', '%E4%BD%A0', '%e5%a5%bd', 'v1', 'users', '123456', 'ABCDEF', 'xYz', '%2', '%',
    'deadbeef', '3fa85f64-5717', 'eyJhbGciOi', '你好', '20241210'];
  function structured(r) { let s = ''; const k = Math.floor(r() * 40); for (let i = 0; i < k; i++) s += WORDS[Math.floor(r() * WORDS.length)]; return s; }

  it('结构化 URL 往返，且不比“纯字面量”差（DP 最优性下界）', () => {
    const r = rng(2);
    for (let t = 0; t < 1500; t++) {
      const s = structured(r);
      const p = rt(c, s);
      let litBits = 0; for (let i = 0; i < s.length; i++) litBits += I.literalCost(s.charCodeAt(i));
      assert.ok(p.length <= 1 + Math.ceil((litBits + 8 + 12) / 6), 'worse than literal-only: ' + s);
    }
  });

  it('字典稳定性：追加未命中的条目不改变输出；旧输出可用新字典解压', () => {
    const r = rng(3);
    const added = ['/products/', '&page=', 'ZZZ_NEVER', '例子'];
    const big = UrlPack.create(DICT.concat(added));
    let unchanged = 0, hit = 0;
    for (let t = 0; t < 1500; t++) {
      const s = structured(r) + (t % 7 === 0 ? added[t % added.length] : '');
      const pa = c.compress(s), pb = big.compress(s);
      assert.equal(big.decompress(pa), s);
      if (added.some(e => s.includes(e))) { hit++; assert.ok(pb.length <= pa.length); }
      else { unchanged++; assert.equal(pa, pb); }
    }
    assert.ok(unchanged > 1000 && hit > 100);
  });

  it('字典重复条目：先出现的索引胜出，输出不变', () => {
    const d1 = UrlPack.create(['abc']), d2 = UrlPack.create(['abc', 'abc']);
    assert.equal(d1.compress('xabcx'), d2.compress('xabcx'));
  });

  it('判定性：20 万随机串与 20 万带魔数随机串全部拒绝；随机单字符损坏漏检率 ≈ 2^-12', () => {
    const r = rng(4);
    let fp = 0, fpm = 0, missed = 0;
    const N = 100000;
    for (let t = 0; t < N; t++) {
      if (c.isPacked(randStr(r, UrlPack.ALPHABET, 1 + Math.floor(r() * 40)))) fp++;
      if (c.isPacked('U' + randStr(r, UrlPack.ALPHABET, 1 + Math.floor(r() * 40)))) fpm++;
    }
    for (let t = 0; t < 20000; t++) {
      const p = c.compress(randStr(r, URL_CHARS, 1 + Math.floor(r() * 60))).split('');
      const i = 1 + Math.floor(r() * (p.length - 1));
      let ch; do { ch = UrlPack.ALPHABET[Math.floor(r() * 64)]; } while (ch === p[i]);
      p[i] = ch;
      if (c.isPacked(p.join(''))) missed++;
    }
    assert.equal(fp, 0);
    assert.equal(fpm, 0);
    assert.ok(missed <= 20, 'missed ' + missed);   // 期望约 20000/4096 ≈ 5
  });

  it('膨胀上界：任意码元 ≤ 4 字符 + 固定开销', () => {
    const r = rng(5);
    for (let t = 0; t < 300; t++) {
      const s = randUnicode(r, Math.floor(r() * 200));
      assert.ok(rt(c, s).length <= 4 * s.length + 5);
    }
  });
});

/* ====================================================================== */
describe('F. 算法性质', () => {
  const c = UrlPack.create(DICT);

  // 精确最优性 Oracle：独立于实现，只依据规范文本重写成本模型和候选谓词（不调用 I.runCost / I.literalCost 等），
  // 枚举规范编码器候选集内的全部候选（所有距离 × 所有长度、所有运行长度），不做哈希链 / GOOD_MATCH / ENUM_LEN 等剪枝。
  // 候选集与 §10 一致：U16 运行只覆盖“字面量成本为 24 的码元”，这是规范编码器的既定限制（见 §10 对最优性范围的说明）。
  const SPEC_LEN = {};                                        // §4 码长规格，独立抄录
  for (const [len, chars] of [[4, 'eatoi'], [5, 'nsrlcdmpu/'], [6, '.hgbfwyvk-_=&'], [7, '01234xjqz?%:'], [8, '56789+']]) {
    for (const ch of chars) SPEC_LEN[ch] = len;
  }
  const SPEC_OTHER = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ~#[]@!$\'()*,; "<>\\^`{|}';
  const oLit = ch => SPEC_LEN[ch] || (SPEC_OTHER.indexOf(ch) >= 0 ? 7 + 6 : 8 + 16);
  const oEg = (k, n) => { let b = 0, m = n + (1 << k); while (m) { m = Math.floor(m / 2); b++; } return 2 * b - k - 1; };
  const oCopy = (len, dist) => 7 + oEg(1, len - 3) + oEg(2, dist - 1);
  const oPayload = { D: len => 7 * Math.floor(len / 2) + 4 * (len % 2), H: len => 4 * len, B: len => 6 * len, P: len => 8 * len, U: len => 16 * len };
  const oRun = (t, len) => 7 + 3 + oEg(1, len - 2) + oPayload[t](len);
  const oIs = {
    D: ch => ch >= '0' && ch <= '9',
    HL: ch => (ch >= '0' && ch <= '9') || (ch >= 'a' && ch <= 'f'),
    HU: ch => (ch >= '0' && ch <= '9') || (ch >= 'A' && ch <= 'F'),
    B: ch => /^[A-Za-z0-9_-]$/.test(ch),
    U: ch => oLit(ch) === 24
  };
  function oracleCost(dict, s) {
    const n = s.length, best = new Array(n + 1).fill(Infinity); best[0] = 0;
    const grp = (j, up) => j + 2 < n && s[j] === '%' && (up ? oIs.HU(s[j + 1]) && oIs.HU(s[j + 2]) : oIs.HL(s[j + 1]) && oIs.HL(s[j + 2]));
    for (let i = 0; i < n; i++) {
      const relax = (to, cost) => { if (cost < best[to]) best[to] = cost; };
      relax(i + 1, best[i] + oLit(s[i]));
      if (grp(i, true)) relax(i + 3, best[i] + 7 + 8);
      for (const e of dict) if (s.startsWith(e, i)) relax(i + e.length, best[i] + 6 + 8);
      for (const [t, pred] of [['D', oIs.D], ['H', oIs.HL], ['H', oIs.HU], ['B', oIs.B], ['U', oIs.U]]) {
        let L = 0; while (i + L < n && pred(s[i + L])) L++;
        for (let len = 2; len <= L; len++) relax(i + len, best[i] + oRun(t, len));
      }
      for (const up of [true, false]) {
        let G = 0; while (grp(i + 3 * G, up)) G++;
        for (let g = 2; g <= G; g++) relax(i + 3 * g, best[i] + oRun('P', g));
      }
      for (let p = 0; p < i; p++) {
        let l = 0; while (i + l < n && s[p + l] === s[i + l]) l++;
        for (let len = 3; len <= l; len++) relax(i + len, best[i] + oCopy(len, i - p));
      }
    }
    return best[n];
  }

  it('精确最优性 Oracle（独立成本模型）：短串上生产编码器与全候选 DP 成本相等', () => {
    const r = rng(7);
    const ALPH = 'aab%1A2eF你好-_xyz0f';
    const dict = ['ab', 'xyz', 'A2e', '你好'];
    const d = I.prepare(dict);
    for (let t = 0; t < 1500; t++) {
      const s = randStr(r, ALPH, Math.floor(r() * 36));
      assert.equal(I.parse(d, s).cost, oracleCost(dict, s), 'not optimal: ' + JSON.stringify(s));
    }
    for (const s of ['bbabbabbbb', 'abcabcabcabc', '%E4%BD%A0%e5', 'aaaaaaaaaaaaaaaaaaaaaaa', '12345678901234567890', '%20%ab', '你好A世界']) {
      assert.equal(I.parse(d, s).cost, oracleCost(dict, s), s);
    }
  });

  it('规范编码器候选集的已知限制：含 ASCII 的 U16 运行合法可解，但不在候选集内（审查反例）', () => {
    const c0 = UrlPack.create([]);
    const better = 'U95U9gWX0AQU4WdUz_d3';          // 手工构造：单个 U16 RUN 覆盖 你好A世界（94 bit）
    assert.equal(c0.decompress(better), '你好A世界');
    assert.equal(c0.isPacked(better), true);
    assert.equal(c0.isCanonical(better), false);
    assert.equal(c0.compress('你好A世界').length, 22);  // 规范编码器：U16(2)+OTHER+U16(2) = 101 bit → 22 字符
    assert.equal(better.length, 20);
  });

  it('等价编码：单字符损坏可能得到解出相同明文的另一种合法编码，明文校验和无法区分（审查反例）', () => {
    const c0 = UrlPack.create([]);
    assert.equal(c0.compress('%12%34'), 'U9yEjT_fJ');            // PCTU 运行（类型 100）
    assert.equal(c0.decompress('U92EjT_fJ'), '%12%34');          // 只改 RUN 类型一位 → PCTL 运行（类型 101），明文相同
    assert.equal(c0.isPacked('U92EjT_fJ'), true);
    assert.equal(c0.isCanonical('U92EjT_fJ'), false);            // isCanonical 能区分
    // 重复字典条目：改索引仍引用同一字符串
    const d = UrlPack.create(['abc', 'abc']);
    const p = d.compress('abc');
    const w = new BitWriter(); w.sym(T.DICT); w.write(1, 8); w.sym(T.EOS); w.write(I.checksum('abc', 12), 12);
    assert.notEqual(strOf(w), p);
    assert.equal(d.decompress(strOf(w)), 'abc');
    assert.equal(d.isCanonical(strOf(w)), false);
  });

  it('零收益字典项：成本与纯字面量相同时因平局规则被选用，输出变化但长度不变', () => {
    assert.equal(UrlPack.compress('eeg', []), 'UAKv_UU');        // e(4)+e(4)+g(6) = 14 bit
    assert.equal(UrlPack.compress('eeg', ['eeg']), 'U1AP_UU');   // DICT = 14 bit，平局时 DICT 候选先到达终点
    assert.equal(UrlPack.compress('eeg', ['eeg']).length, UrlPack.compress('eeg', []).length);
    assert.equal(UrlPack.compress('eat', ['eat']), UrlPack.compress('eat', []));   // 12 bit < 14 bit：不选用
    assert.equal(UrlPack.decompress('U1AP_UU', ['eeg']), 'eeg');
  });

  it('_internals 暴露的表是副本：改它不影响编解码', () => {
    const before = c.compress('https://www.example.com/');
    const saved = { symCode: I.TABLES.symCode.slice(), decSym: I.TABLES.decSym.slice(), spec: I.CODE_SPEC[0][1] };
    I.TABLES.symCode.fill(0); I.TABLES.decSym.fill(0); I.CODE_SPEC[0][1] = 'zzzzz';
    assert.equal(c.compress('https://www.example.com/'), before);
    assert.equal(c.decompress(before), 'https://www.example.com/');
    saved.symCode.forEach((v, i) => { I.TABLES.symCode[i] = v; });
    saved.decSym.forEach((v, i) => { I.TABLES.decSym[i] = v; });
    I.CODE_SPEC[0][1] = saved.spec;
  });

  it('完整 UTF-16 遍历：全部 65536 个码元无损往返（单串与逐字符）', () => {
    let all = ''; for (let u = 0; u < 65536; u++) all += String.fromCharCode(u);
    rt(c, all);
    const r = rng(8);
    for (let t = 0; t < 2000; t++) rt(c, String.fromCharCode(Math.floor(r() * 65536)));
    for (let u = 0; u < 256; u++) rt(c, String.fromCharCode(u));        // 全部 Latin-1 单字符
  });

  it('穷举单字符损坏：Unicode / DICT / COPY / RUN / PCT 样本的漏检率 ≤ 1%', () => {
    const samples = ['你', '你好世界', 'https://www.example.com/', 'a'.repeat(100), '1234567890', 'deadbeef', 'eyJhbGciOi',
      '%E4%BD%A0%E5%A5%BD', 'https://search.example.cn/s?wd=%E4%BD%A0&ie=utf-8', 'abcabcabcabc', '😀😀😀'];
    let missed = 0, total = 0;
    for (const s of samples) {
      const p = c.compress(s);
      for (let i = 1; i < p.length; i++) for (const ch of UrlPack.ALPHABET) {
        if (ch === p[i]) continue;
        total++;
        if (c.isPacked(p.slice(0, i) + ch + p.slice(i + 1))) missed++;
      }
    }
    assert.ok(total > 5000);
    assert.ok(missed / total <= 0.01, `missed ${missed}/${total}`);   // 期望约 1/4096
  });

  it('错配字典：同长度不同内容 / 相似内容 / 重排 都被校验和拦截', () => {
    const a = UrlPack.create(['你']), b = UrlPack.create(['彠']);
    assert.throws(() => b.decompress(a.compress('你')), /checksum mismatch/);
    const d1 = UrlPack.create(['https://', 'www.']), d2 = UrlPack.create(['www.', 'https://']);
    assert.throws(() => d2.decompress(d1.compress('https://www.')), /checksum mismatch/);
    const d3 = UrlPack.create(['https://a.', 'www.']);
    assert.throws(() => d3.decompress(d1.compress('https://www.')), /checksum mismatch/);
  });

  it('随机位流 Fuzzing：带魔数的随机合法字母表串，要么抛出已知错误，要么是可再压缩的明文', () => {
    const r = rng(9);
    const raw = rawCodec();                        // 关闭校验和，让更多随机串走到 token 解析深处
    const known = /^UrlPack: (unexpected end of data|corrupt data|dictionary entry|output exceeds maxLength|trailing garbage|checksum mismatch)/;
    let decoded = 0;
    for (let t = 0; t < 20000; t++) {
      const s = 'U' + randStr(r, UrlPack.ALPHABET, 1 + Math.floor(r() * 30));
      try { const text = raw.decompress(s); decoded++; assert.equal(raw.decompress(raw.compress(text)), text); }
      catch (e) { assert.match(e.message, known); }
    }
    assert.ok(decoded > 0);
  });

  it('性能回归：重复 / 周期 / 数字 / 随机 20 万字符的编码耗时同一量级', () => {
    // 未插桩时每个用例约 100–350 ms；c8 的精确块覆盖插桩会把密集的 relax 调用放慢数倍，故放宽绝对上限，
    // 未插桩时还要求病态输入（重复 / 周期）不超过随机输入的 5 倍——修复前这个比值是 33 倍。
    const r = rng(10);
    const underCoverage = !!process.env.NODE_V8_COVERAGE;   // 插桩下只检查绝对上限：密集 relax 调用被放慢的倍数不稳定
    const limit = underCoverage ? 8000 : 1500, ratio = underCoverage ? Infinity : 5;
    const time = s => { const t0 = Date.now(); const p = c.compress(s); const dt = Date.now() - t0; assert.equal(c.decompress(p), s); return dt; };
    const tRandom = Math.max(50, time(randStr(r, URL_CHARS, 200000)));
    for (const s of ['a'.repeat(200000), 'abc'.repeat(70000), '1234567890'.repeat(20000), ('x'.repeat(5000) + 'y').repeat(40)]) {
      const dt = time(s);
      assert.ok(dt < limit && dt <= ratio * tRandom, `compress took ${dt} ms (random: ${tRandom} ms) for ${s.slice(0, 12)}…`);
    }
  });
});

/* ====================================================================== */
describe('G. 模块加载胶水与 ES5 兼容（在 vm 中验证）', () => {
  const src = fs.readFileSync(path.join(__dirname, 'urlpack.js'), 'utf8');
  it('源码（去掉注释和字符串后）不含 ES2015+ 的 API 与语法', () => {
    const code = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '')
      .replace(/'(?:[^'\\\n]|\\.)*'|"(?:[^"\\\n]|\\.)*"/g, '""');   // 去掉字符串字面量（OTHER_CHARS 里有反引号）
    for (const bad of [/\b(?:Uint|Int|Float)\d+Array\b/, /\bnew Map\b/, /\bnew Set\b/, /\bMath\.(?:imul|clz32|trunc|sign|log2)\b/,
      /\.startsWith\(/, /\.endsWith\(/, /\.includes\(/, /\bObject\.assign\b/, /=>/, /\blet\b/, /\bconst\b/, /`/, /\bclass\b/]) {
      assert.doesNotMatch(code, bad, 'found ' + bad);
    }
  });
  it('在只有 ES5 全局对象的 vm 上下文中完整往返（含 Unicode、RUN、COPY、字典）', () => {
    const ctx = vm.createContext(Object.assign({}, globals));
    vm.runInContext(src, ctx, { filename: 'urlpack.es5.js' });
    const c = ctx.UrlPack.create(DICT);
    for (const s of ['https://www.example.com/path?id=1234567890&h=deadbeef&t=eyJhbGciOi', 'abcabcabcabc', '%E4%BD%A0%E5%A5%BD', '你好世界', 'a'.repeat(500)]) {
      assert.equal(c.decompress(c.compress(s)), s);
      assert.equal(c.compress(s), UrlPack.create(DICT).compress(s));   // 与主实例输出一致
    }
  });
  const globals = { Math, Error, String, Array, Infinity };      // 只给 ES5 全局对象：库不得依赖更多
  it('AMD define', () => {
    let got = null;
    const define = (deps, f) => { got = f(); };
    define.amd = true;
    vm.runInNewContext(src, Object.assign({ define }, globals), { filename: 'urlpack.amd.js' });
    assert.equal(typeof got.compress, 'function');
    assert.equal(got.decompress(got.compress('abc')), 'abc');
  });
  it('全局变量（globalThis 存在）', () => {
    const ctx = vm.createContext(Object.assign({}, globals));
    vm.runInContext(src, ctx, { filename: 'urlpack.global.js' });
    assert.equal(typeof ctx.UrlPack.compress, 'function');
    assert.equal(ctx.UrlPack.decompress(ctx.UrlPack.compress('x/y')), 'x/y');
  });
  it('全局变量（无 globalThis，回退到 this）', () => {
    const fn = new Function('globalThis', 'module', 'define', src);   // 遮蔽 globalThis
    const root = {};
    fn.call(root, undefined, undefined, undefined);
    assert.equal(typeof root.UrlPack.compress, 'function');
  });
});
