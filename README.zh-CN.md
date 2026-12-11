# UrlPack

[![CI](https://github.com/XiaoXice/urlpack/actions/workflows/ci.yml/badge.svg)](https://github.com/XiaoXice/urlpack/actions/workflows/ci.yml)
[![npm](https://img.shields.io/npm/v/urlpack.svg?label=npm)](https://www.npmjs.com/package/urlpack)
[![PyPI](https://img.shields.io/pypi/v/urlpack.svg?label=PyPI)](https://pypi.org/project/urlpack/)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

*[English](README.md)*

面向 URL 文本的字符串压缩器：输入任意字符串，输出只含 `A-Z a-z 0-9 - _` 的字符串。

- 典型 URL（20–200 字符）压缩到原长的 65–85%，带业务字典时更低；JWT、UUID、百分号编码等高熵片段用专用 RUN 编码，不会明显膨胀
- 输出确定：同一输入、同一字典、同一配置，任何平台、任何语言的实现都得到逐字符相同的结果 —— 这一点每次提交都在 CI 里机器验证，不是口头承诺
- 字典可追加：最多 256 条，只在末尾追加不会改变不含新条目的旧输出；旧密文永远能用新字典解
- 可判定：魔数 + 12 位校验和 + 严格尾部检查，随机字符串被误认为合法密文的概率约 1/26 万
- 任意 UTF-16 码元（含孤立代理项）无损往返

格式已冻结为 **Wire Format v1 / 编码器 canonical-1**，详见 [spec/SPEC.zh-CN.md](spec/SPEC.zh-CN.md)。

## 安装

```sh
npm install urlpack      # JavaScript，纯 ES5、零依赖、自带 TypeScript 类型声明
pip install urlpack      # Python，零依赖
```

JS 也可以直接把 `js/urlpack.js` 以 `<script>` 引入（全局 `UrlPack`），同样支持 AMD。

## 用法

### JavaScript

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

### Python

```python
import urlpack

DICT = ['https://', 'http://', 'www.', '.com/', '?utm_source=']

packed = urlpack.compress('https://www.example.com/', DICT, checksum_bits=12, max_length=8192)
urlpack.decompress(packed, DICT, checksum_bits=12, max_length=8192)
urlpack.is_packed(packed, DICT)
urlpack.is_canonical(packed, DICT)
```

数据模型是 UTF-16 码元：保证 `to_units(decompress(compress(s))) == to_units(s)`；代理对
`'\ud83d\ude00'`（两个代理项）与码点 `'😀'` 密文相同，解码得到后者。参数校验比 JS 更严：`checksum_bits`
必须是 `int`（不接受 `bool` / `float`），字典必须是 `list` 或 `tuple`。所有异常都是
`urlpack.UrlPackError`（`ValueError` 的子类）。

### 选项

| 选项 | 默认 | 说明 |
| --- | --- | --- |
| `checksumBits` / `checksum_bits` | `12` | 校验和位数，`0 / 6 / 12 / 18 / 24`。编解码两端必须一致 |
| `maxLength` / `max_length` | `16777216` | 明文长度上限（UTF-16 码元），编码和解码两端都检查，防解压炸弹。面向不可信输入建议 `8192` |

### 字典规则

1. 条目是非空字符串，最多 256 条；编解码两端必须完全相同。
2. 发布后只能在末尾追加，不能删除、修改或重排。
3. 值得放进字典的是几乎每条输入都会出现一次的片段：`https://www.`、`.com/`、`?utm_source=`、业务路由前缀等。普通小写字母组成的条目 ≥ 4 字符才有收益；含大写或标点的 ≥ 2 字符；含非 ASCII 的 1 个字符即有收益。纯数字、十六进制、base64url 片段不必入字典，RUN 已经把它们压到接近信息量下限。
4. 字典没有帧内标识，请在部署配置里给字典一个版本号（条目数），发布新版前确认旧版是它的前缀。

### 版本信息

`MAGIC === 'U'`、`FORMAT_VERSION === 1`、`ENCODER_REVISION === 'canonical-1'`。密文第一个字符是魔数；位流格式改动必须换魔数，编码器改动必须换修订号。把密文用作数据库键或缓存键的部署，必须同时固定格式版本、编码器修订和字典配置。

### 错误

JS 侧所有错误都是 `Error`，消息以 `UrlPack:` 开头；Python 侧是 `UrlPackError`。覆盖：魔数错误、非法字符、数据截断、各类损坏、字典条目缺失、校验和不匹配、尾部垃圾、超过 `maxLength`。解码器不会对损坏输入返回部分结果，也不会死循环。

它不是加密，也不是完整性保护 —— 见 [SECURITY.md](SECURITY.md)，那里也写了解不可信输入时该怎么设 `maxLength`。

## 仓库结构

```
spec/          规范正文 —— SPEC.md（英文，面向第三方实现者）、SPEC.zh-CN.md（中文原文）
conformance/   从规范派生的语言无关测试数据：vectors.json、corpus.v1.jsonl
js/            JavaScript 实现      -> npm
python/        Python 实现          -> PyPI
tools/         差分语料生成器 + 跨语言比对
```

规范是唯一事实源，实现跟着它走。跨语言共享的东西都在 `spec/` 和 `conformance/` 里，所以加第三种语言的实现不需要依赖前两种。

## 跨语言一致性

两个实现是按同一份规范各自独立写的，一致性由机器在四个级别上验证：

| 级别 | 要求 | 谁必须满足 |
| --- | --- | --- |
| Wire | 接受 / 拒绝的判定一致 | 所有实现 |
| Semantic | 解码出的 UTF-16 码元序列一致 | 所有实现 |
| Canonical | 编码器输出逐字符一致 | 声称实现 canonical-1 的实现 |
| Error-class | 拒绝的错误类别一致 | 只是参考实现之间的回归要求 |

每次推送都会跑 36 条 Known-Answer 向量、22 条必须拒绝的输入、3656 条冻结差分语料和 24264 条新鲜生成的语料，当前状态：**四个级别全部 0 条不一致**。

想用别的语言写实现？[`conformance/README.md`](conformance/README.md) 说明了 fixture 的格式，用它既不需要 Node 也不需要 Python。

## 开发

```sh
make test     # 两个实现的测试 + 冻结语料上的一致性比对
make diff     # 现场生成 2.4 万条差分语料再比对
make help     # 其余命令
```

JS 测试 122 个用例，带 100% 覆盖率硬门槛，其中包括独立于实现按规范文本重写的最优性 Oracle、全部 65536 个码元的往返、穷举单字符损坏；Python 测试 135 个用例。详见 [CONTRIBUTING.md](CONTRIBUTING.md)。

## 许可

MIT，见 [LICENSE](LICENSE)。
