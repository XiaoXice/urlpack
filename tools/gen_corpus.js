'use strict';
/**
 * 生成跨语言差分语料（JSON Lines，写到 stdout）。第一行是 meta，之后每行一个用例：
 *   {"kind":"meta","seed":S,"rounds":N,"dicts":[D0,D1,...]}        字典只在这里出现一次，用例按下标引用
 *   {"kind":"compress","dictId":I,"opts":O,"text":T,"packed":P|null,"error":E|null}
 *                                                                  JS 规范编码器的输出（或拒绝），其他实现必须逐字符相同（或同样拒绝）
 *   {"kind":"decode","dictId":I,"opts":O,"packed":P,"text":T|null,"error":E|null}
 *                                                                  JS 解码器对（可能损坏的）密文的判定，其他实现必须一致
 * 用法: node tools/gen_corpus.js [seed] [rounds] > corpus.jsonl
 *
 * 固定种子 + 固定轮数 => 逐字节可复现；conformance/corpus.v1.jsonl 就是 seed=2026 rounds=600 的冻结产物。
 */
const UrlPack = require('../js/urlpack.js');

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
const seed = parseInt(process.argv[2] || '2026', 10);
const rounds = parseInt(process.argv[3] || '4000', 10);
const r = rng(seed);
const pick = arr => arr[Math.floor(r() * arr.length)];
const URL_CHARS = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-._~:/?#[]@!$&'()*+,;=%";
const WORDS = ['https://', 'http://', 'www.', 'example', 'shop', 'api', '.com', '.cn', '.org', '/', '?', '&', '=', 'id', 'page', 'q',
  'utm_source', 'google', 'token', '%E4%BD%A0', '%e5%a5%bd', '%20', '%aB', 'v1', 'users', '123456', 'ABCDEF', 'xYz', '%2', '%',
  'deadbeef', '3fa85f64-5717', 'eyJhbGciOi', '你好', '20241210', 'aaaa', 'abcabc', '😀', '\uD800', '\u0001', ' ', '{}'];
const DICTS = [
  [],
  ['https://', 'http://', 'www.', '.com/', '.cn/', '&utm_', '?utm_source='],
  ['abc', 'abc', 'ab', 'a', '你好', '%20', 'eeg', 'https://www.'],
  Array.from({ length: 256 }, (_, i) => 'e' + i + '/'),
];
const OPTS = [{}, { checksumBits: 0 }, { checksumBits: 6 }, { checksumBits: 12 }, { checksumBits: 18 }, { checksumBits: 24 },
  { maxLength: 0 }, { maxLength: 1 }, { maxLength: 64 }];
const normErr = e => e.message.replace(/^UrlPack: /, '').replace(/ at \d+$/, '').replace(/#\d+/, '#n');

function randStr(chars, len) { let s = ''; for (let i = 0; i < len; i++) s += chars[Math.floor(r() * chars.length)]; return s; }
function randUnicode(len) { let s = ''; for (let i = 0; i < len; i++) s += String.fromCharCode(Math.floor(r() * 0x10000)); return s; }
function structured() { let s = ''; const k = Math.floor(r() * 30); for (let i = 0; i < k; i++) s += pick(WORDS); return s; }
function genText() {
  switch (Math.floor(r() * 8)) {
    case 0: return randStr(URL_CHARS, Math.floor(r() * 200));
    case 1: return randUnicode(Math.floor(r() * 60));
    case 2: return structured();
    case 3: return structured() + randUnicode(Math.floor(r() * 5)) + structured();
    case 4: return pick(['a', 'ab', 'abc', 'x', '0', '%', '%%']).repeat(1 + Math.floor(r() * 300));
    case 5: return randStr('0123456789', Math.floor(r() * 120)) + randStr('0123456789abcdef', Math.floor(r() * 80)) + randStr(UrlPack.ALPHABET, Math.floor(r() * 80));
    case 6: return randStr('%0123456789abcdefABCDEF', Math.floor(r() * 90));
    default: return randStr('ab你好', Math.floor(r() * 100));
  }
}

const out = [];
const emit = o => out.push(JSON.stringify(o));
emit({ kind: 'meta', formatVersion: UrlPack.FORMAT_VERSION, encoderRevision: UrlPack.ENCODER_REVISION, seed, rounds, dicts: DICTS });

// 1) 压缩差分
for (let t = 0; t < rounds; t++) {
  const dictId = Math.floor(r() * DICTS.length), dict = DICTS[dictId], opts = pick(OPTS);
  const text = genText();
  const c = UrlPack.create(dict, opts);
  let packed = null, cerr = null;
  try { packed = c.compress(text); } catch (e) { cerr = normErr(e); }
  emit({ kind: 'compress', dictId, opts, text, packed, error: cerr });   // 编码器的拒绝（maxLength）也要两端一致
  if (packed === null) continue;
  // 2) 解码差分：正确密文、单字符损坏、截断、追加、随机带魔数串
  const variants = [packed];
  for (let v = 0; v < 3; v++) {
    const p = packed.split(''); const i = 1 + Math.floor(r() * (p.length - 1));
    let ch; do { ch = pick(UrlPack.ALPHABET); } while (ch === p[i]); p[i] = ch; variants.push(p.join(''));
  }
  variants.push(packed.slice(0, Math.floor(r() * packed.length)));
  variants.push(packed + pick(UrlPack.ALPHABET));
  variants.push('U' + randStr(UrlPack.ALPHABET, 1 + Math.floor(r() * 20)));
  for (const p of variants) {
    let text2 = null, error = null;
    try { text2 = c.decompress(p); } catch (e) { error = normErr(e); }
    emit({ kind: 'decode', dictId, opts, packed: p, text: text2, error });
  }
}
// 3) 用错字典解码（索引越界 / 校验和不匹配）
for (let t = 0; t < Math.max(1, Math.round(rounds * 0.075)); t++) {
  const text = structured();
  const ai = Math.floor(r() * DICTS.length), bi = Math.floor(r() * DICTS.length);
  const packed = UrlPack.create(DICTS[ai]).compress(text);
  let text2 = null, error = null;
  try { text2 = UrlPack.create(DICTS[bi]).decompress(packed); } catch (e) { error = normErr(e); }
  emit({ kind: 'decode', dictId: bi, opts: {}, packed, text: text2, error });
}
process.stdout.write(out.join('\n') + '\n');
