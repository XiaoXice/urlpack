/**
 * urlpack.js — 面向 URL 文本的纯 JS 压缩 / 解压（无依赖，纯 ES5：不用 TypedArray / Map / Math.imul 等）
 *
 *   输入 : 任意字符串（为合法 URL 字符做了优化，其他 Unicode 也能无损往返）
 *   输出 : 仅含  A-Z a-z 0-9 - _  的字符串（base64url 字母表，每字符 6 bit）
 *   字典 : 可选，最多 256 条非空字符串；只允许“末尾追加”，追加后旧的压缩结果不变
 *          （除非旧输入里本来就包含新追加的字典文本——此时允许结果变化）
 *
 * 用法:
 *   const codec = UrlPack.create(['https://', 'www.', '.com/'], { checksumBits: 12, maxLength: 1 << 16 });
 *   const packed = codec.compress('https://www.example.com/a/b?x=1');
 *   const text   = codec.decompress(packed);
 *   codec.isPacked(packed)      // 能否按本配置解码
 *   codec.isCanonical(packed)   // 是否恰好是本配置下规范编码器的输出（会完整解压再压缩）
 *   // 无状态调用: UrlPack.compress(str, dict, opts) / UrlPack.decompress(str, dict, opts)
 *
 *   选项: checksumBits = 0/6/12/18/24（默认 12）；maxLength = 明文长度上限（默认 2^24）。
 *   面向不可信输入（公开接口、URL 参数）建议 { checksumBits: 12, maxLength: 8192 }：
 *   解码的时间和内存与“展开后的长度”成正比，而不是与密文长度成正比。
 *
 * 格式由《UrlPack v1 编码格式规范》固定；本文件是其参考实现。
 *   帧: [MAGIC 'U'] + token 位流 + EOS + [校验和 CHECKSUM_BITS 位] + 0 补齐到 6 bit 边界
 *   token（主码表，静态 canonical Huffman，4~8 bit）:
 *     - 字面量字符        : 直接是主码表里的字符
 *     - OTHER + 6bit      : 大写字母 / 不常见标点（OTHER_CHARS 表）
 *     - ESC   + 16bit     : 任意 UTF-16 码元（兜底）
 *     - PCTU  + 8bit      : 单个 "%XX"（大写十六进制或纯数字）
 *     - DICT  + 8bit      : 字典条目索引
 *     - COPY  + EG1(len-3) + EG2(dist-1) : LZ77 回溯复制（Exp-Golomb）
 *     - RUN   + 3bit 类型 + EG1(len-2) + 定宽载荷 : 数字 / 十六进制 / base64url / %XX / UTF-16 连续序列
 *     - EOS               : 结束
 *
 *   版本化（规范 §12）：
 *     - 位流格式（CODE_SPEC / OTHER_CHARS / RUN 类型 / EG 阶数 / 帧结构 / 校验算法）改动 → 旧密文不可解，
 *       MUST 换 MAGIC 字符并递增 FORMAT_VERSION；
 *     - 规范编码器（MIN_MATCH…ENUM_LEN、成本模型、候选顺序、平局规则、hash3）改动 → 旧密文仍可解，
 *       MAGIC 不变，但 MUST 递增 ENCODER_REVISION；同一部署内不得混用，密文作键的用法会失效。
 *     两者都不参与编码，只用于部署检查、日志和版本管理。
 */
/* c8 ignore start */ // 环境胶水：测试用 vm 在 AMD / 全局 / 无 globalThis 三种环境下单独验证
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else if (typeof define === 'function' && define.amd) define([], factory);
  else root.UrlPack = factory();
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
/* c8 ignore stop */
  'use strict';

  /* ------------------------------------------------------------------ */
  /* 常量（规范性，修改即改变格式）                                       */
  /* ------------------------------------------------------------------ */
  var MAGIC = 'U';          // 第 1 个输出字符：魔数，标识位流格式版本
  var FORMAT_VERSION = 1;   // 位流格式版本（与 MAGIC 一一对应）
  var ENCODER_REVISION = 'canonical-1';   // 规范编码器修订号（带外管理，不进入密文）
  var CHECKSUM_BITS = 12;   // 默认校验和位数（0 / 6 / 12 / 18 / 24）
  var MAX_LENGTH = 1 << 24; // 默认明文长度上限（UTF-16 码元数），编码、解码两端都检查

  var ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';

  var T_DICT = 256, T_COPY = 257, T_OTHER = 258, T_ESC = 259,
      T_EOS = 260, T_PCTU = 261, T_RUN = 262, T_COUNT = 263;

  // [码长, 字符串里的每个字符, ...token]。各组按码长升序；Kraft 和必须恰好为 1。
  var CODE_SPEC = [
    [4, 'eatoi'],
    [5, 'nsrlcdmpu/'],
    [6, '.hgbfwyvk-_=&', T_DICT],
    [7, '01234xjqz?%:', T_COPY, T_OTHER, T_PCTU, T_RUN],
    [8, '56789+', T_ESC, T_EOS]
  ];

  // OTHER 子表：6 bit 索引（最多 64 项）。前 26 个是大写字母。
  var OTHER_CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ~#[]@!$\'()*,; "<>\\^`{|}';

  // RUN 类型（3 bit）
  var R_DIGITS = 0, R_HEXL = 1, R_HEXU = 2, R_B64 = 3, R_PCTU = 4, R_PCTL = 5, R_U16 = 6; // 7 保留
  var MIN_RUN = 2;          // RUN 最短长度（单位：字符；PCT 类型为 %XX 组数）

  var MIN_MATCH = 3;        // COPY 最短长度
  var MAX_MATCH = 4096;     // 规范编码器：匹配长度搜索上限（格式本身无上限）
  var MAX_CHAIN = 64;       // 规范编码器：哈希链最多探测次数
  var GOOD_MATCH = 48;      // 规范编码器：找到这么长的匹配就停止探测
  var ENUM_LEN = 64;        // 规范编码器：COPY / RUN 候选枚举的长度上限（之外只保留最长）
  var LEN_K = 1;            // 长度 Exp-Golomb 阶数（COPY 与 RUN 共用）
  var DIST_K = 2;           // 距离 Exp-Golomb 阶数

  /* ------------------------------------------------------------------ */
  /* ES5 基础工具                                                        */
  /* ------------------------------------------------------------------ */
  function filled(n, v) { var a = []; for (var i = 0; i < n; i++) a.push(v); return a; }

  // 32 位有符号整数乘法（与 ES2015 Math.imul 结果一致；不依赖它）
  function imul(a, b) {
    var ah = (a >>> 16) & 0xffff, al = a & 0xffff, bh = (b >>> 16) & 0xffff, bl = b & 0xffff;
    return (al * bl + (((ah * bl + al * bh) << 16) >>> 0)) | 0;
  }

  // 无符号整数 m 的二进制位数（m = 0 时为 0）
  function bitLength(m) { var b = 0; m = m >>> 0; while (m !== 0) { m = m >>> 1; b++; } return b; }

  // s 从 i 开始是否以 e 开头
  function matchAt(s, e, i) {
    for (var k = 0; k < e.length; k++) if (s.charCodeAt(i + k) !== e.charCodeAt(k)) return false;
    return true;
  }

  /* ------------------------------------------------------------------ */
  /* 码表构建                                                            */
  /* ------------------------------------------------------------------ */
  function buildTables(spec, otherChars) {
    var symLen = filled(T_COUNT, 0);          // 0 表示不在主码表
    var symCode = filled(T_COUNT, 0);
    var decSym = filled(256, 0);              // 按“后 8 bit”查表
    var decLen = filled(256, 0);
    var otherRev = filled(128, -1);

    var code = 0, prevLen = 0;
    for (var g = 0; g < spec.length; g++) {
      var len = spec[g][0], chars = spec[g][1], syms = [];
      for (var c = 0; c < chars.length; c++) syms.push(chars.charCodeAt(c));
      for (var t = 2; t < spec[g].length; t++) syms.push(spec[g][t]);
      code <<= (len - prevLen);
      prevLen = len;
      for (var k = 0; k < syms.length; k++) {
        var sym = syms[k];
        if (symLen[sym]) throw new Error('UrlPack: duplicate symbol in code spec');
        symLen[sym] = len;
        symCode[sym] = code;
        var shift = 8 - len, base = code << shift;
        for (var f = 0; f < (1 << shift); f++) { decSym[base + f] = sym; decLen[base + f] = len; }
        code++;
      }
    }
    if (code !== (1 << prevLen)) throw new Error('UrlPack: code spec is not a complete prefix code');
    if (otherChars.length > 64) throw new Error('UrlPack: OTHER table too long');
    for (var o = 0; o < otherChars.length; o++) {
      var oc = otherChars.charCodeAt(o);
      if (symLen[oc]) throw new Error('UrlPack: OTHER table overlaps code spec');
      otherRev[oc] = o;
    }
    return { symLen: symLen, symCode: symCode, decSym: decSym, decLen: decLen, otherRev: otherRev };
  }

  var TABLES = buildTables(CODE_SPEC, OTHER_CHARS);
  var SYM_LEN = TABLES.symLen, SYM_CODE = TABLES.symCode,
      DEC_SYM = TABLES.decSym, DEC_LEN = TABLES.decLen, OTHER_REV = TABLES.otherRev;

  var ALPHA_REV = filled(128, -1);
  for (var aj = 0; aj < 64; aj++) ALPHA_REV[ALPHABET.charCodeAt(aj)] = aj;

  var OTHER_COST = SYM_LEN[T_OTHER] + 6;
  var ESC_COST = SYM_LEN[T_ESC] + 16;
  var DICT_COST = SYM_LEN[T_DICT] + 8;
  var COPY_BASE = SYM_LEN[T_COPY];
  var PCTU_COST = SYM_LEN[T_PCTU] + 8;
  var RUN_BASE = SYM_LEN[T_RUN] + 3;

  /* ------------------------------------------------------------------ */
  /* 工具                                                                */
  /* ------------------------------------------------------------------ */
  // Exp-Golomb(k) 编码 n(>=0) 所需比特数
  function egBits(k, n) { return 2 * bitLength(n + (1 << k)) - k - 1; }

  function literalCost(c) {
    if (c < 128) {
      var l = SYM_LEN[c];
      if (l) return l;
      if (OTHER_REV[c] >= 0) return OTHER_COST;
    }
    return ESC_COST;
  }

  function hexVal(c) {
    if (c >= 48 && c <= 57) return c - 48;        // 0-9
    if (c >= 65 && c <= 70) return c - 55;        // A-F
    if (c >= 97 && c <= 102) return c - 87;       // a-f
    return -1;
  }
  function isDigit(c) { return c >= 48 && c <= 57; }
  function isHexL(c) { return isDigit(c) || (c >= 97 && c <= 102); }
  function isHexU(c) { return isDigit(c) || (c >= 65 && c <= 70); }
  function isB64(c) { return c < 128 && ALPHA_REV[c] >= 0; }
  function isU16(c) { return literalCost(c) === ESC_COST; }

  // RUN 载荷位数（len：字符数；PCT 类型为组数）
  function runPayloadBits(type, len) {
    switch (type) {
      case R_DIGITS: return 7 * (len >> 1) + 4 * (len & 1);
      case R_HEXL: case R_HEXU: return 4 * len;
      case R_B64: return 6 * len;
      case R_PCTU: case R_PCTL: return 8 * len;
      default: return 16 * len;               // R_U16
    }
  }
  function runCost(type, len) { return RUN_BASE + egBits(LEN_K, len - MIN_RUN) + runPayloadBits(type, len); }
  function copyCost(len, dist) { return COPY_BASE + egBits(LEN_K, len - MIN_MATCH) + egBits(DIST_K, dist - 1); }

  // 规范编码器的三码元哈希（影响哈希链顺序，因此属于格式的一部分）
  function hash3(a, b, c) {
    return ((a * 0x9E3779B1) ^ (b * 0x85EBCA77) ^ (c * 0xC2B2AE3D)) >>> 0;
  }

  // 校验和：FNV-1a 32 位（按 UTF-16 码元）后接 murmur3 fmix32 雪崩混合，再取低 bits 位。
  // 混合步骤保证每个输入位都影响低位（单纯截断 FNV 低位时，码元的高位完全不参与）。
  function checksum(src, bits) {
    var isStr = typeof src === 'string', n = src.length;
    var h = 0x811C9DC5;
    for (var i = 0; i < n; i++) h = imul(h ^ (isStr ? src.charCodeAt(i) : src[i]), 16777619);
    h ^= h >>> 16; h = imul(h, 0x85EBCA6B);
    h ^= h >>> 13; h = imul(h, 0xC2B2AE35);
    h ^= h >>> 16;
    return (h >>> 0) & ((1 << bits) - 1);
  }

  /* ------------------------------------------------------------------ */
  /* 位流写                                                              */
  /* ------------------------------------------------------------------ */
  function BitWriter() { this.out = [MAGIC]; this.acc = 0; this.n = 0; }
  BitWriter.prototype.write = function (v, bits) {
    if (bits > 24) {                      // 拆成两段，避免 32 位溢出
      this.write(Math.floor(v / 16777216), bits - 24);
      v = v % 16777216; bits = 24;
    }
    if (bits === 0) return;
    this.acc = (this.acc << bits) | v;
    this.n += bits;
    while (this.n >= 6) {
      this.n -= 6;
      this.out.push(ALPHABET.charAt((this.acc >>> this.n) & 63));
    }
    this.acc &= (1 << this.n) - 1;
  };
  BitWriter.prototype.sym = function (s) { this.write(SYM_CODE[s], SYM_LEN[s]); };
  BitWriter.prototype.eg = function (k, n) {
    var m = n + (1 << k), b = bitLength(m);
    this.write(0, b - k - 1);
    this.write(m, b);
  };
  BitWriter.prototype.finish = function () {
    if (this.n > 0) this.out.push(ALPHABET.charAt((this.acc << (6 - this.n)) & 63));
    this.acc = 0; this.n = 0;
    return this.out.join('');
  };

  /* ------------------------------------------------------------------ */
  /* 位流读                                                              */
  /* ------------------------------------------------------------------ */
  function BitReader(s, pos) { this.s = s; this.pos = pos; this.acc = 0; this.n = 0; }
  BitReader.prototype.fill = function (bits) {
    while (this.n < bits) {
      if (this.pos >= this.s.length) throw new Error('UrlPack: unexpected end of data');
      var c = this.s.charCodeAt(this.pos++);
      var v = c < 128 ? ALPHA_REV[c] : -1;
      if (v < 0) throw new Error('UrlPack: invalid character at ' + (this.pos - 1));
      this.acc = (this.acc << 6) | v;
      this.n += 6;
    }
  };
  BitReader.prototype.read = function (bits) {
    if (bits > 24) return this.read(bits - 24) * 16777216 + this.read(24);
    if (bits === 0) return 0;
    this.fill(bits);
    this.n -= bits;
    var v = (this.acc >>> this.n) & ((1 << bits) - 1);
    this.acc &= (1 << this.n) - 1;
    return v;
  };
  BitReader.prototype.sym = function () {
    this.fill(8);
    var idx = (this.acc >>> (this.n - 8)) & 255;
    this.n -= DEC_LEN[idx];
    this.acc &= (1 << this.n) - 1;
    return DEC_SYM[idx];
  };
  BitReader.prototype.eg = function (k) {
    var z = 0;
    while (this.read(1) === 0) { if (++z > 30) throw new Error('UrlPack: corrupt data (integer)'); }
    var b = z + k + 1;                       // m 的总位数，最高位是刚读到的 1
    var m = Math.pow(2, b - 1) + this.read(b - 1);
    return m - (1 << k);
  };

  /* ------------------------------------------------------------------ */
  /* 字典与选项                                                          */
  /* ------------------------------------------------------------------ */
  function prepare(dict, opts) {
    if (dict == null) dict = [];
    if (!Array.isArray(dict)) throw new Error('UrlPack: dictionary must be an array of strings');
    if (dict.length > 256) throw new Error('UrlPack: dictionary may hold at most 256 entries');
    var checksumBits = (opts && opts.checksumBits != null) ? opts.checksumBits : CHECKSUM_BITS;
    if ([0, 6, 12, 18, 24].indexOf(checksumBits) < 0) throw new Error('UrlPack: checksumBits must be 0/6/12/18/24');
    var maxLength = (opts && opts.maxLength != null) ? opts.maxLength : MAX_LENGTH;
    if (typeof maxLength !== 'number' || maxLength < 0 || maxLength !== Math.floor(maxLength) || maxLength > 2147483647) {
      throw new Error('UrlPack: maxLength must be an integer in [0, 2^31)');
    }

    var entries = new Array(dict.length);
    var byFirst = {};                        // 首码元 -> 升序索引列表
    for (var i = 0; i < dict.length; i++) {
      var e = dict[i];
      if (typeof e !== 'string' || e.length === 0) {
        throw new Error('UrlPack: dictionary entry #' + i + ' must be a non-empty string');
      }
      entries[i] = e;
      var c = e.charCodeAt(0);
      (byFirst[c] || (byFirst[c] = [])).push(i);
    }
    return { entries: entries, byFirst: byFirst, checksumBits: checksumBits, maxLength: maxLength };
  }

  /* ------------------------------------------------------------------ */
  /* 规范编码器：按比特开销做最优解析（最短路径 DP）                     */
  /* ------------------------------------------------------------------ */
  var K_LIT = 0, K_PCT = 1, K_DICT = 2, K_COPY = 3, K_RUN = 4;

  // 返回 { cost, seq }：cost = token 位流总位数（不含帧），seq = [kind, a, b, ...]（按明文顺序）
  function parse(d, s) {
    var n = s.length;
    var best = filled(n + 1, Infinity); best[0] = 0;
    var prevPos = filled(n + 1, 0);
    var kind = filled(n + 1, 0);
    var argA = filled(n + 1, 0);
    var argB = filled(n + 1, 0);

    var head = {};                           // hash（完整 32 位键）-> 最近位置
    var chain = filled(n, -1);               // 位置 -> 上一个同 hash 位置
    var lcpDist = 0, lcpLen = 0;             // 上一位置最长匹配 (距离, 长度)，用于续算
    // 各类连续序列的当前终点（惰性扫描，总体 O(n)）
    var endD = 0, endHL = 0, endHU = 0, endB = 0, endU = 0, endPU = 0, endPL = 0;
    var i;

    function relax(to, cost, k, a, b) {
      if (cost < best[to]) {                 // 严格小于：平局保留先到的候选（确定性 + 字典稳定）
        best[to] = cost; prevPos[to] = i; kind[to] = k; argA[to] = a; argB[to] = b;
      }
    }
    // RUN 候选：枚举 (covered, min(L, ENUM_LEN)] 的每个长度，L 超过 ENUM_LEN 时再加上 L 本身。
    // covered = 已由单位成本更低（或相同且先到）的类型覆盖的长度，这些长度在该类型下必然落选，跳过不改变结果。
    function relaxRun(base, type, L, covered) {
      if (L <= covered) return;
      var top = L < ENUM_LEN ? L : ENUM_LEN;
      for (var len = covered + 1; len <= top; len++) relax(i + len, base + runCost(type, len), K_RUN, len, type);
      if (L > ENUM_LEN) relax(i + L, base + runCost(type, L), K_RUN, L, type);
    }
    function scanRun(from, pred) { var j = from; while (j < n && pred(s.charCodeAt(j))) j++; return j; }
    function pctGroup(j, upper) {            // j 处是否是合法 %XX 组（upper: 0-9A-F；否则 0-9a-f）
      if (j + 2 >= n || s.charCodeAt(j) !== 37) return false;
      var c1 = s.charCodeAt(j + 1), c2 = s.charCodeAt(j + 2);
      return upper ? (isHexU(c1) && isHexU(c2)) : (isHexL(c1) && isHexL(c2));
    }
    function scanPct(from, upper) { var j = from; while (pctGroup(j, upper)) j += 3; return j; }

    for (i = 0; i < n; i++) {
      var base = best[i];
      var c = s.charCodeAt(i);

      // 1) 字面量
      relax(i + 1, base + literalCost(c), K_LIT, c, 0);

      // 2) 单个 %XX（大写或纯数字）
      if (pctGroup(i, true)) {
        relax(i + 3, base + PCTU_COST, K_PCT, (hexVal(s.charCodeAt(i + 1)) << 4) | hexVal(s.charCodeAt(i + 2)), 0);
      }

      // 3) 字典（按索引升序，保证追加字典项不影响旧的平局结果）
      var list = d.byFirst[c];
      if (list) {
        for (var li = 0; li < list.length; li++) {
          var e = d.entries[list[li]];
          if (e.length <= n - i && matchAt(s, e, i)) {
            relax(i + e.length, base + DICT_COST, K_DICT, list[li], 0);
          }
        }
      }

      // 4) RUN：数字 / 十六进制 / base64url / %XX 组 / UTF-16
      //    单位成本 DIGITS(3.5) < HEXL = HEXU(4) < B64(6)，且 DIGITS ⊂ HEX ⊂ B64：
      //    低成本类型已覆盖的长度在高成本类型下不可能胜出，用 covered 跳过（不改变输出）。
      if (i >= endD) endD = scanRun(i, isDigit);
      if (i >= endHL) endHL = scanRun(i, isHexL);
      if (i >= endHU) endHU = scanRun(i, isHexU);
      if (i >= endB) endB = scanRun(i, isB64);
      if (i >= endU) endU = scanRun(i, isU16);
      var lenD = endD - i, lenHL = endHL - i, lenHU = endHU - i;
      relaxRun(base, R_DIGITS, lenD, MIN_RUN - 1);
      relaxRun(base, R_HEXL, lenHL, Math.max(MIN_RUN - 1, lenD));
      relaxRun(base, R_HEXU, lenHU, Math.max(MIN_RUN - 1, lenD, lenHL));
      relaxRun(base, R_B64, endB - i, Math.max(MIN_RUN - 1, lenD, lenHL, lenHU));
      relaxRun(base, R_U16, endU - i, MIN_RUN - 1);
      if (c === 37) {                        // PCT 组序列只能从 '%' 开始
        if (i >= endPU) endPU = scanPct(i, true);
        if (i >= endPL) endPL = scanPct(i, false);
        var gU = (endPU - i) / 3, gL = (endPL - i) / 3;   // 组数（以字符计的 relax 目标为 i + 3·len）
        if (gU >= MIN_RUN) relaxPct(base, R_PCTU, gU);
        if (gL >= MIN_RUN) relaxPct(base, R_PCTL, gL);
      }

      // 5) COPY：LZ77 回溯复制
      if (i + 2 < n) {
        var key = hash3(c, s.charCodeAt(i + 1), s.charCodeAt(i + 2));
        var p = head[key];
        if (p === undefined) p = -1;
        chain[i] = p;
        head[key] = i;
        var probes = 0, maxL = Math.min(MAX_MATCH, n - i), covered = MIN_MATCH - 1;
        var bestDist = 0, bestLen = 0;
        while (p >= 0 && probes < MAX_CHAIN) {
          var dist = i - p;
          // 续算：上一位置在同一距离上匹配了 lcpLen，则这里至少匹配 lcpLen-1（不改变结果，只省比较）
          var l = (dist === lcpDist && lcpLen > 1) ? lcpLen - 1 : 0;
          while (l < maxL && s.charCodeAt(p + l) === s.charCodeAt(i + l)) l++;
          if (l > bestLen) { bestLen = l; bestDist = dist; }
          if (l > covered) {                 // 更远距离只有在更长时才可能更优（距离成本单调）
            var top = l < ENUM_LEN ? l : ENUM_LEN;
            for (var len = covered + 1; len <= top; len++) relax(i + len, base + copyCost(len, dist), K_COPY, len, dist);
            if (l > ENUM_LEN) relax(i + l, base + copyCost(l, dist), K_COPY, l, dist);
            covered = l;
            if (l >= GOOD_MATCH) break;
          }
          p = chain[p];
          probes++;
        }
        lcpDist = bestDist; lcpLen = bestLen;
      } else {
        lcpDist = 0; lcpLen = 0;
      }
    }

    function relaxPct(base, type, G) {       // G：组数；每组 3 个字符
      var top = G < ENUM_LEN ? G : ENUM_LEN;
      for (var g = MIN_RUN; g <= top; g++) relax(i + 3 * g, base + runCost(type, g), K_RUN, g, type);
      if (G > ENUM_LEN) relax(i + 3 * G, base + runCost(type, G), K_RUN, G, type);
    }

    var seq = [];
    for (var pos = n; pos > 0; pos = prevPos[pos]) seq.push(kind[pos], argA[pos], argB[pos]);
    seq.reverse();                           // 现在是 [b, a, kind] 的三元组序列（倒序字段）
    return { cost: best[n], seq: seq };
  }

  function emitRun(w, s, at, type, len) {
    var j;
    switch (type) {
      case R_DIGITS:
        for (j = 0; j + 1 < len; j += 2) w.write((s.charCodeAt(at + j) - 48) * 10 + (s.charCodeAt(at + j + 1) - 48), 7);
        if (len & 1) w.write(s.charCodeAt(at + len - 1) - 48, 4);
        return at + len;
      case R_HEXL: case R_HEXU:
        for (j = 0; j < len; j++) w.write(hexVal(s.charCodeAt(at + j)), 4);
        return at + len;
      case R_B64:
        for (j = 0; j < len; j++) w.write(ALPHA_REV[s.charCodeAt(at + j)], 6);
        return at + len;
      case R_PCTU: case R_PCTL:
        for (j = 0; j < len; j++) w.write((hexVal(s.charCodeAt(at + 3 * j + 1)) << 4) | hexVal(s.charCodeAt(at + 3 * j + 2)), 8);
        return at + 3 * len;
      default:                               // R_U16
        for (j = 0; j < len; j++) w.write(s.charCodeAt(at + j), 16);
        return at + len;
    }
  }

  function compressWith(d, input) {
    var s = String(input), n = s.length;
    if (n > d.maxLength) throw new Error('UrlPack: input exceeds maxLength');
    var seq = parse(d, s).seq;
    var w = new BitWriter(), at = 0;
    for (var t = 0; t < seq.length; t += 3) {
      var k = seq[t + 2], a = seq[t + 1], b = seq[t];
      switch (k) {
        case K_LIT:
          if (a < 128 && SYM_LEN[a]) w.sym(a);
          else if (a < 128 && OTHER_REV[a] >= 0) { w.sym(T_OTHER); w.write(OTHER_REV[a], 6); }
          else { w.sym(T_ESC); w.write(a, 16); }
          at += 1;
          break;
        case K_PCT:
          w.sym(T_PCTU); w.write(a, 8); at += 3;
          break;
        case K_DICT:
          w.sym(T_DICT); w.write(a, 8); at += d.entries[a].length;
          break;
        case K_COPY:
          w.sym(T_COPY); w.eg(LEN_K, a - MIN_MATCH); w.eg(DIST_K, b - 1); at += a;
          break;
        default:                             // K_RUN: a = len, b = type
          w.sym(T_RUN); w.write(b, 3); w.eg(LEN_K, a - MIN_RUN);
          at = emitRun(w, s, at, b, a);
      }
    }
    w.sym(T_EOS);
    if (d.checksumBits) w.write(checksum(s, d.checksumBits), d.checksumBits);
    return w.finish();
  }

  /* ------------------------------------------------------------------ */
  /* 解压                                                                */
  /* ------------------------------------------------------------------ */
  var HEX_U = '0123456789ABCDEF', HEX_L = '0123456789abcdef';

  function decompressWith(d, packed) {
    packed = String(packed);
    if (packed.charAt(0) !== MAGIC) throw new Error('UrlPack: not UrlPack data or unsupported version');
    var r = new BitReader(packed, 1);
    var buf = [], len = 0;                   // 逐码元存放，便于 COPY 回溯
    function ensure(k) {                     // 任何 token 展开之前先检查上限
      if (len + k > d.maxLength) throw new Error('UrlPack: output exceeds maxLength');
    }
    var j, v;
    for (;;) {
      var sym = r.sym();
      if (sym < 256) { ensure(1); buf[len++] = sym; }
      else switch (sym) {
        case T_OTHER: {
          var idx = r.read(6);
          if (idx >= OTHER_CHARS.length) throw new Error('UrlPack: corrupt data (OTHER)');
          ensure(1); buf[len++] = OTHER_CHARS.charCodeAt(idx);
          break;
        }
        case T_ESC:
          ensure(1); buf[len++] = r.read(16);
          break;
        case T_PCTU:
          v = r.read(8); ensure(3);
          buf[len++] = 37; buf[len++] = HEX_U.charCodeAt(v >> 4); buf[len++] = HEX_U.charCodeAt(v & 15);
          break;
        case T_DICT: {
          var di = r.read(8), e = d.entries[di];
          if (e === undefined) throw new Error('UrlPack: dictionary entry #' + di + ' missing (dictionary too short?)');
          ensure(e.length);
          for (j = 0; j < e.length; j++) buf[len++] = e.charCodeAt(j);
          break;
        }
        case T_COPY: {
          var cl = r.eg(LEN_K) + MIN_MATCH, dist = r.eg(DIST_K) + 1;
          var start = len - dist;
          if (start < 0) throw new Error('UrlPack: corrupt data (COPY)');
          ensure(cl);
          for (j = 0; j < cl; j++) buf[len + j] = buf[start + j];   // 允许重叠
          len += cl;
          break;
        }
        case T_RUN: {
          var type = r.read(3), rl = r.eg(LEN_K) + MIN_RUN;
          if (type > R_U16) throw new Error('UrlPack: corrupt data (RUN type)');
          switch (type) {
            case R_DIGITS:
              ensure(rl);
              for (j = 0; j + 1 < rl; j += 2) {
                v = r.read(7);
                if (v > 99) throw new Error('UrlPack: corrupt data (RUN digits)');
                buf[len++] = 48 + ((v / 10) | 0); buf[len++] = 48 + (v % 10);
              }
              if (rl & 1) {
                v = r.read(4);
                if (v > 9) throw new Error('UrlPack: corrupt data (RUN digits)');
                buf[len++] = 48 + v;
              }
              break;
            case R_HEXL: case R_HEXU: {
              var hx = type === R_HEXU ? HEX_U : HEX_L;
              ensure(rl);
              for (j = 0; j < rl; j++) buf[len++] = hx.charCodeAt(r.read(4));
              break;
            }
            case R_B64:
              ensure(rl);
              for (j = 0; j < rl; j++) buf[len++] = ALPHABET.charCodeAt(r.read(6));
              break;
            case R_PCTU: case R_PCTL: {
              var hp = type === R_PCTU ? HEX_U : HEX_L;
              ensure(3 * rl);
              for (j = 0; j < rl; j++) {
                v = r.read(8);
                buf[len++] = 37; buf[len++] = hp.charCodeAt(v >> 4); buf[len++] = hp.charCodeAt(v & 15);
              }
              break;
            }
            default:                         // R_U16
              ensure(rl);
              for (j = 0; j < rl; j++) buf[len++] = r.read(16);
          }
          break;
        }
        default: {                           // T_EOS（码表完整，其余 8 bit 组合都对应上面的符号）
          var text = unitsToString(buf, len);
          if (d.checksumBits && r.read(d.checksumBits) !== checksum(buf, d.checksumBits)) {
            throw new Error('UrlPack: checksum mismatch');
          }
          // 严格尾部：补齐位必须全 0，且不能有多余字符
          if (r.acc !== 0 || r.pos !== r.s.length) throw new Error('UrlPack: trailing garbage');
          return text;
        }
      }
    }
  }

  function unitsToString(buf, len) {
    var parts = [];
    for (var a = 0; a < len; a += 8192) {
      parts.push(String.fromCharCode.apply(null, buf.slice(a, Math.min(len, a + 8192))));
    }
    return parts.join('');
  }

  /* ------------------------------------------------------------------ */
  /* 公开 API                                                            */
  /* ------------------------------------------------------------------ */
  function create(dict, opts) {
    var d = prepare(dict, opts);
    var api = {
      compress: function (text) { return compressWith(d, text); },
      decompress: function (packed) { return decompressWith(d, packed); },
      // 判定一个字符串是否能按本配置（字典、校验位数、长度上限）解码
      isPacked: function (packed) { try { decompressWith(d, packed); return true; } catch (e) { return false; } },
      // 判定一个字符串是否恰好是本配置下规范编码器的输出（比 isPacked 更强）
      isCanonical: function (packed) {
        try { return compressWith(d, decompressWith(d, packed)) === packed; } catch (e) { return false; }
      },
      dictionary: d.entries.slice(),
      options: { checksumBits: d.checksumBits, maxLength: d.maxLength }
    };
    return api;
  }

  return {
    create: create,
    compress: function (text, dict, opts) { return compressWith(prepare(dict, opts), text); },
    decompress: function (packed, dict, opts) { return decompressWith(prepare(dict, opts), packed); },
    isPacked: function (packed, dict, opts) { return create(dict, opts).isPacked(packed); },
    ALPHABET: ALPHABET,
    MAGIC: MAGIC,
    FORMAT_VERSION: FORMAT_VERSION,
    ENCODER_REVISION: ENCODER_REVISION,
    MAX_DICT: 256,
    // 仅供测试 / 规范对照使用，不属于稳定 API；表是副本，改它不影响编解码器
    _internals: {
      CODE_SPEC: CODE_SPEC.map(function (g) { return g.slice(); }), OTHER_CHARS: OTHER_CHARS,
      TABLES: { symLen: SYM_LEN.slice(), symCode: SYM_CODE.slice(), decSym: DEC_SYM.slice(), decLen: DEC_LEN.slice(), otherRev: OTHER_REV.slice() },
      T: { DICT: T_DICT, COPY: T_COPY, OTHER: T_OTHER, ESC: T_ESC, EOS: T_EOS, PCTU: T_PCTU, RUN: T_RUN },
      R: { DIGITS: R_DIGITS, HEXL: R_HEXL, HEXU: R_HEXU, B64: R_B64, PCTU: R_PCTU, PCTL: R_PCTL, U16: R_U16 },
      PARAMS: { MIN_MATCH: MIN_MATCH, MAX_MATCH: MAX_MATCH, MAX_CHAIN: MAX_CHAIN, GOOD_MATCH: GOOD_MATCH,
                ENUM_LEN: ENUM_LEN, MIN_RUN: MIN_RUN, LEN_K: LEN_K, DIST_K: DIST_K,
                CHECKSUM_BITS: CHECKSUM_BITS, MAX_LENGTH: MAX_LENGTH },
      COST: { OTHER: OTHER_COST, ESC: ESC_COST, DICT: DICT_COST, PCTU: PCTU_COST, RUN_BASE: RUN_BASE, COPY_BASE: COPY_BASE },
      buildTables: buildTables, BitWriter: BitWriter, BitReader: BitReader, prepare: prepare, parse: parse,
      checksum: checksum, hash3: hash3, egBits: egBits, literalCost: literalCost, hexVal: hexVal,
      imul: imul, bitLength: bitLength, matchAt: matchAt,
      runCost: runCost, copyCost: copyCost, isDigit: isDigit, isHexL: isHexL, isHexU: isHexU, isB64: isB64, isU16: isU16
    }
  };
});
