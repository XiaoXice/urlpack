# Contributing

## The one rule

**The wire format is frozen.** Wire Format v1 / encoder canonical-1 is published; deployments use
ciphertext as database and cache keys. Any change that makes an implementation produce different
output for an input it already handled, or accept something it used to reject, is not a bug fix —
it is a new format. It needs a new magic character (bitstream change) or a new encoder revision
(parse change), and both mean a major version and a migration note, not a patch release.

Everything else — performance, error messages, documentation, new language implementations, test
coverage — is fair game.

## Repository layout

```
spec/          the normative specification (SPEC.md is English, SPEC.zh-CN.md is the Chinese original)
conformance/   language-neutral test data derived from the spec — see conformance/README.md
js/            JavaScript implementation, published to npm
python/        Python implementation, published to PyPI
tools/         corpus generator and the cross-language differential comparison
```

The specification is the source of truth. The implementations follow it; when they disagree with
it, they are wrong.

## Running everything

```sh
make test          # both implementations + conformance on the frozen corpus
make diff          # regenerate 24k differential cases and compare (slower, what CI also does)
```

Or per language:

```sh
cd js && npm ci && npm test        # node:test under c8; statement/branch/function/line must all be 100%
cd python && pip install -e '.[dev]' && pytest -q
ruff check python tools
```

`npm test` fails below 100% coverage on `urlpack.js`. That is a deliberate floor, not an
aspiration — but coverage is not the actual safety net. Group F of `js/urlpack.test.js` is: an
optimality oracle written independently from the spec text, a round trip of all 65536 code units,
and exhaustive single-character corruption. Those are what catch real bugs.

## Changing the specification

1. Edit `spec/SPEC.md` **and** `spec/SPEC.zh-CN.md`. They must stay in sync; the Chinese file is
   the original, the English one is normative for third-party implementers.
2. If Appendix A changed, add the vector to `tools/gen_vectors.js` and run `node tools/gen_vectors.js`.
   The script refuses to write the file unless the reference implementation reproduces every
   expected ciphertext, so a typo in the table fails loudly.
3. Run `make test`.

## Adding a language implementation

Start at [`conformance/README.md`](conformance/README.md) — it describes the fixture format and the
four conformance levels, and you need neither Node nor Python to use them. Open an issue with the
"New language implementation" template when you have Wire + Semantic passing.

New implementations do not have to live in this repository, but if one does, it gets its own
top-level directory, its own CI job, and its own release tag prefix.

## Releasing

Each package versions independently; the wire format version is separate from both.

```sh
# npm
# bump "version" in js/package.json, add a CHANGELOG entry, commit
git tag js-v1.0.1 && git push origin js-v1.0.1

# PyPI
# bump __version__ in python/src/urlpack/__init__.py, add a CHANGELOG entry, commit
git tag py-v1.0.1 && git push origin py-v1.0.1
```

The tag triggers `.github/workflows/release-npm.yml` or `release-pypi.yml`. Both re-run the full CI
suite first, refuse to publish if the tag disagrees with the version in the package, and publish
through OIDC trusted publishing — there are no long-lived registry tokens in this repository's
secrets.

One-time setup, done in the registries' own UIs:

- **npm** — in the package settings, add a trusted publisher: this repository, workflow
  `release-npm.yml`, environment `npm`. Provenance is then attached automatically
  (`publishConfig.provenance`).
- **PyPI** — in the project's publishing settings, add a trusted publisher: this repository,
  workflow `release-pypi.yml`, environment `pypi`.

Adding required reviewers to the `npm` and `pypi` environments in the repository settings turns
every publish into something a human has to approve.

## Commit messages

Describe the behaviour change and why it is safe, not the files touched. If output could possibly
have changed, say what you ran to prove it did not.
