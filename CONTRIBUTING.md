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
suite first and refuse to proceed if the tag disagrees with the version inside the package.

**PyPI** publishes straight away, authenticated by OIDC trusted publishing.

**npm uses staged publishing.** CI runs `npm stage publish`, which puts the version into npm's
staging area without making it live; a maintainer then approves it **with 2FA**, either on
npmjs.com under the package's *Staged Packages* tab or from the CLI:

```sh
npm stage list urlpack          # find the stage id
npm stage view <stage-id>       # inspect what CI built
npm stage approve <stage-id>    # publish it (prompts for 2FA)
npm stage reject <stage-id>     # or throw it away
```

This is not optional decoration: trusted publishers created on npm after 2026-09-03 are granted
*stage-publish* permission by default, so a plain `npm publish` from CI is rejected. It also puts
the human approval gate at the registry rather than making it depend on CI being trustworthy.

The npm workflow chooses its authentication automatically: if an `NPM_TOKEN` secret exists it uses
that, otherwise it uses OIDC trusted publishing. Removing the secret is all it takes to switch over.

### One-time registry setup

**PyPI** — add a trusted publisher in the project's publishing settings: this repository, workflow
`release-pypi.yml`, environment `pypi`. PyPI supports *pending* publishers, so this can be done
before the project exists; the first release creates it. Naming the environment explicitly, rather
than leaving it as "any", is worth doing: it stops any other workflow in this repository from being
able to publish.

**npm** — npm has no pending publisher, so the package must exist before a trusted publisher can be
attached to it. Bootstrap it once, then switch to OIDC:

1. Create the package with a local staged publish (needs npm >= 11.15.0 and Node >= 22.14.0):

   ```sh
   npm install -g npm@latest
   npm login
   cd js && npm stage publish --access public --no-provenance
   ```

   Staging a name that does not exist yet publishes a public placeholder version `0.0.0-stage`;
   the real version stays private until it is approved. `--no-provenance` is required locally,
   because provenance can only be generated from a supported CI environment.

   Alternatively, create a short-lived granular access token on npm, store it as the `NPM_TOKEN`
   repository secret and push the tag — the workflow will use it, and the first version keeps its
   provenance. Revoke the token and delete the secret afterwards.

2. Approve the staged version with 2FA (commands above). The package now exists.

3. In the package's settings on npmjs.com add a trusted publisher: GitHub Actions, organization or
   user `XiaoXice`, repository `urlpack`, workflow `release-npm.yml`, environment `npm`. Leave it
   at stage-publish permission; do not additionally grant direct publish.

4. Delete the `NPM_TOKEN` secret if you created one, then set the package's *Publishing access* to
   "Require two-factor authentication and disallow tokens". From then on the only route to the
   registry is a tag plus a human approval.

Adding required reviewers to the `npm` and `pypi` GitHub environments puts a second approval in
front of CI itself, before anything reaches a registry at all.

## Commit messages

Describe the behaviour change and why it is safe, not the files touched. If output could possibly
have changed, say what you ran to prove it did not.
