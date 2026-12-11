# UrlPack

面向 URL 文本的字符串压缩器：输入任意字符串，输出只含 `A-Z a-z 0-9 - _` 的字符串。纯 ES5、零运行时依赖，可在任何符合 ES5 的 JS 运行时使用；附带按规范独立编写的 Python 实现。

- 典型 URL（20–200 字符）压缩到原长的 65–85%，带业务字典时更低；JWT、UUID、百分号编码等高熵片段用专用 RUN 编码，不会明显膨胀
- 输出确定：同一输入、同一字典、同一配置，任何平台、任何语言的实现都得到逐字符相同的结果
- 字典可追加：最多 256 条，只在末尾追加不会改变不含新条目的旧输出；旧密文永远能用新字典解
- 可判定：魔数 + 12 位校验和 + 严格尾部检查，随机字符串被误认为合法密文的概率约 1/26 万
- 任意 UTF-16 码元（含孤立代理项）无损往返

格式已冻结为 **Wire Format v1 / 编码器 canonical-1**，详见 [SPEC.md](./SPEC.md)。

## 安装

```sh
npm install urlpack
```

或直接把 `urlpack.js` 以 `<script>` 引入（全局 `UrlPack`），也支持 AMD。

## 用法

```js
const UrlPack = require('urlpack');

const codec = UrlPack.create(
  ['https://', 'http://', 'www.', '.com/', '?utm_source='],   // 字典，可为空
  { checksumBits: 12, maxLength: 8192 }                       // 可选
);

const packed = codec.compress('https://www.example.com/path?utm_source=google&id=12345');
// 'U1ANQIOIwi0NQ…'   只含 A-Z a-z 0-9 - _

codec.decompress(packed);     // 原字符串
codec.isPacked(packed);       // true：能按本配置解码
codec.isCanonical(packed);    // true：恰好是本配置下规范编码器的输出
```

无状态调用：`UrlPack.compress(text, dict, opts)`、`UrlPack.decompress(packed, dict, opts)`、`UrlPack.isPacked(packed, dict, opts)`。

### 选项

| 选项 | 默认 | 说明 |
| --- | --- | --- |
| `checksumBits` | `12` | 校验和位数，`0 / 6 / 12 / 18 / 24`。编解码两端必须一致 |
| `maxLength` | `16777216` | 明文长度上限（UTF-16 码元），编码和解码两端都检查，防解压炸弹。面向不可信输入建议 `8192` |

### 字典规则

1. 条目是非空字符串，最多 256 条；编解码两端必须完全相同。
2. 发布后只能在末尾追加，不能删除、修改或重排。
3. 值得放进字典的是几乎每条输入都会出现一次的片段：`https://www.`、`.com/`、`?utm_source=`、业务路由前缀等。普通小写字母组成的条目 ≥ 4 字符才有收益；含大写或标点的 ≥ 2 字符；含非 ASCII 的 1 个字符即有收益。纯数字、十六进制、base64url 片段不必入字典，RUN 已经把它们压到接近信息量下限。
4. 字典没有帧内标识，请在部署配置里给字典一个版本号（条目数），发布新版前确认旧版是它的前缀。

### 版本信息

`UrlPack.MAGIC === 'U'`、`UrlPack.FORMAT_VERSION === 1`、`UrlPack.ENCODER_REVISION === 'canonical-1'`。密文第一个字符是魔数；位流格式改动必须换魔数，编码器改动必须换修订号。把密文用作数据库键或缓存键的部署，必须同时固定格式版本、编码器修订和字典配置。

### 错误

所有错误都是 `Error`，消息以 `UrlPack:` 开头：魔数错误、非法字符、数据截断、各类损坏、字典条目缺失、校验和不匹配、尾部垃圾、超过 `maxLength`。解码器不会对损坏输入返回部分结果，也不会死循环。

## Python

`urlpack.py` 是按 SPEC.md 独立编写的实现（解码器 + canonical-1 编码器），用于跨语言差分验证，也可直接使用：

```python
import urlpack
packed = urlpack.compress('https://www.example.com/', ['https://', 'www.'], checksum_bits=12, max_length=8192)
urlpack.decompress(packed, ['https://', 'www.'], checksum_bits=12, max_length=8192)
```

数据模型是 UTF-16 码元：保证 `to_units(decompress(compress(s))) == to_units(s)`；代理对 `'😀'` 与码点 `'😀'` 密文相同，解码得到后者。

## 开发

```sh
npm install
npm test        # node:test + c8，要求语句 / 分支 / 函数 / 行 100% 覆盖
npm run diff    # JS 生成差分语料，Python 实现按四个一致性级别比对
```

测试分七组：规范锁定（码表、Known-Answer 向量）、单元分支、编码器路径、解码器错误路径、确定性种子性质测试、算法性质（独立成本模型的最优性 Oracle、全部 65536 码元、穷举单字符损坏）、加载胶水与 ES5 兼容。

## 许可

MIT，见 [LICENSE](./LICENSE)。
