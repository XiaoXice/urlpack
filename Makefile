# 开发用的快捷入口。每个语言目录自己也能单独跑（见 CONTRIBUTING.md）。
.PHONY: help test test-js test-py lint conformance diff vectors corpus clean

help:
	@echo "make test         跑所有实现的测试 + 跨语言一致性"
	@echo "make test-js      只跑 JS（c8 要求四项覆盖率 100%）"
	@echo "make test-py      只跑 Python"
	@echo "make lint         ruff check"
	@echo "make conformance  冻结语料上的四级比对"
	@echo "make diff         新鲜生成 2.4 万条语料再比对（慢）"
	@echo "make vectors      重新生成 conformance/vectors.json"
	@echo "make corpus       重新冻结 conformance/corpus.v1.jsonl"

test: test-js test-py conformance

test-js:
	cd js && npm test

test-py:
	cd python && python3 -m pytest -q

lint:
	ruff check python tools

conformance:
	node tools/gen_vectors.js --check
	python3 tools/diff.py conformance/corpus.v1.jsonl

diff:
	node tools/gen_corpus.js 2026 > /tmp/urlpack-corpus.jsonl
	python3 tools/diff.py /tmp/urlpack-corpus.jsonl

vectors:
	node tools/gen_vectors.js

corpus:
	node tools/gen_corpus.js 2026 600 > conformance/corpus.v1.jsonl

clean:
	rm -rf js/node_modules js/coverage dist python/*.egg-info
	find . -name __pycache__ -type d -prune -exec rm -rf {} +
