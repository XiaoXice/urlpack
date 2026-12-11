#!/usr/bin/env python3
"""
跨语言差分测试：用 python/ 的独立实现对照 tools/gen_corpus.js 生成的语料。
  python3 tools/diff.py conformance/corpus.v1.jsonl [--no-error-classes]

四个级别，前三个是格式兼容性要求，任何独立实现都必须满足；第四个只是参考实现之间的回归要求：
  1. Wire Conformance      解码的接受 / 拒绝结果一致（编码器对非法输入的拒绝同样一致）
  2. Semantic Conformance  解码成功时 UTF-16 码元序列一致
  3. Canonical Conformance 规范编码器输出逐字符一致
  4. Error-class Regression 拒绝时错误类别一致（错误检查顺序可能因实现而异，--no-error-classes 可关闭）
退出码 0 = 所有启用的级别全部一致。
"""
import json
import os
import re
import sys

# 直接从源码树导入，无需先 pip install
sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'python', 'src'))
import urlpack


def opts_of(o):
    return {'checksum_bits': o.get('checksumBits', 12), 'max_length': o.get('maxLength', 1 << 24)}


def norm_err(m):
    m = re.sub(r' at \d+$', '', m or '')
    m = re.sub(r'#\d+', '#n', m)
    return m.replace(' (dictionary too short?)', '')


def main(argv):
    path = next((a for a in argv if not a.startswith('--')), 'conformance/corpus.v1.jsonl')
    check_classes = '--no-error-classes' not in argv
    counts = {'wire': 0, 'semantic': 0, 'canonical': 0, 'error-class': 0}
    fails = {'wire': [], 'semantic': [], 'canonical': [], 'error-class': []}

    dicts = []
    with open(path, encoding='utf-8') as f:
        for line_no, line in enumerate(f, 1):
            case = json.loads(line)
            if case['kind'] == 'meta':          # 首行：字典表，用例按下标引用
                dicts = case['dicts']
                continue
            case['dict'] = dicts[case['dictId']]
            o = opts_of(case['opts'])
            if case['kind'] == 'compress':
                try:
                    got, err = urlpack.compress(case['text'], case['dict'], **o), None
                except urlpack.UrlPackError as e:
                    got, err = None, str(e)
                counts['wire'] += 1
                if (err is None) != (case['error'] is None):
                    fails['wire'].append((line_no, 'compress accept/reject', case['text'], case['error'], err or 'ACCEPTED'))
                elif err is None:
                    counts['canonical'] += 1
                    if got != case['packed']:
                        fails['canonical'].append((line_no, 'compress output', case['text'], case['packed'], got))
                else:
                    counts['error-class'] += 1
                    if norm_err(err) != norm_err(case['error']):
                        fails['error-class'].append((line_no, 'compress error', case['text'], case['error'], err))
            else:
                try:
                    got, err = urlpack.decompress(case['packed'], case['dict'], **o), None
                except urlpack.UrlPackError as e:
                    got, err = None, str(e)
                counts['wire'] += 1
                if (err is None) != (case['error'] is None):
                    fails['wire'].append((line_no, 'decode accept/reject', case['packed'], case['error'], err or 'DECODED ' + repr(got)))
                elif err is None:
                    counts['semantic'] += 1
                    if urlpack.to_units(got) != urlpack.to_units(case['text']):
                        fails['semantic'].append((line_no, 'decode output', case['packed'], case['text'], got))
                else:
                    counts['error-class'] += 1
                    if norm_err(err) != norm_err(case['error']):
                        fails['error-class'].append((line_no, 'decode error', case['packed'], case['error'], err))

    bad = 0
    for level in ('wire', 'semantic', 'canonical', 'error-class'):
        enabled = check_classes or level != 'error-class'
        n = len(fails[level])
        print('%-12s cases %6d  mismatches %d%s' % (level, counts[level], n, '' if enabled else '  (not enforced)'))
        if enabled:
            bad += n
        for fl in fails[level][:10]:
            print('  MISMATCH line %d [%s]: input=%r expected=%r got=%r' % fl)
    return 1 if bad else 0


if __name__ == '__main__':
    sys.exit(main(sys.argv[1:]))
