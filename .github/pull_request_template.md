<!--
The wire format is frozen (Wire Format v1 / canonical-1). A change that makes any implementation
produce different output for an input it already handled is a breaking change to every deployment
that uses ciphertext as a key — it needs a new magic character or a new encoder revision, not a
patch release. If that is what you are proposing, say so explicitly here.
-->

## What this changes

## Checklist

- [ ] `cd js && npm test` passes (statement / branch / function / line coverage all stay at 100%)
- [ ] `cd python && pytest -q` passes, `ruff check python tools` is clean
- [ ] `python3 tools/diff.py conformance/corpus.v1.jsonl` reports 0 mismatches
- [ ] Output is unchanged for every existing input, **or** the change is described above as a format change
- [ ] If the specification changed: `conformance/vectors.json` regenerated (`node tools/gen_vectors.js`) and both `spec/SPEC.md` and `spec/SPEC.zh-CN.md` updated
