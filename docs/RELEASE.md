# Release process

`packages/tswift` is published to the npm registry as `tswift`; the other
packages here are private. The package is
for macOS and has no dependencies.

## Release cadence

- **Alpha (`0.x.y-alpha.N`)** — now. Anything can change between two. `bun add tswift@alpha`.
- **Beta (`0.x.y-beta.N`)** — when import paths and the names of what is
  generated stay as they are.
- **Stable (`0.x.y`)** — after one SDK cycle of beta without breaking changes.

We DO NOT backport fixes to older minor versions during the alpha/beta
phase. A regression in 0.1.0-alpha.3 is fixed in 0.1.0-alpha.4, not a
0.1.0-alpha.3.1 patch.

## Version bumps

Semver for the alpha series:
- `-alpha.N+1` — any change.
- `0.MINOR.0-alpha.0` — reserved for large reorganizations (new module
  layout, changed `exports` map).

There is no automated bumper. Edit `packages/tswift/package.json` by hand:

```bash
# Example: ship the next alpha
cd packages/tswift
jq '.version = "0.1.0-alpha.1"' package.json > package.json.tmp
mv package.json.tmp package.json
git add package.json
git commit -m "chore: bump to 0.1.0-alpha.1"
git tag v0.1.0-alpha.1
git push origin main
git push origin v0.1.0-alpha.1
```

The tag push triggers `.github/workflows/publish.yml`, which runs the full
test + pack + publish pipeline. The `publish.yml` job infers the dist-tag
from the version string: any version containing `-alpha.` publishes under
`alpha`, `-beta.` under `beta`, `-rc.` under `rc`, and anything else under
`latest`.

## npm authentication

The workflow supports two authentication modes:

1. **npm trusted publishing (preferred, OIDC).** Enable at
   <https://www.npmjs.com/package/tswift/access> → "Trusted Publishers"
   → add GitHub repo `codebutler/tswift`, workflow `publish.yml`,
   environment blank. No secrets needed; the workflow declares
   `id-token: write` and `npm publish --provenance` handles the rest.
2. **`NPM_TOKEN` secret.** If trusted publishing isn't set up, add an npm
   automation token (npm website → Access Tokens → Generate → Automation)
   as the `NPM_TOKEN` repository secret. The workflow falls back to it via
   `NODE_AUTH_TOKEN`.

Provenance is enabled unconditionally. npm's supply-chain verification
will reject the tarball if the workflow identity doesn't match the package
owner's trusted-publisher config — this is a feature, not a bug.

## Dry-run

Before the first real publish, trigger `publish.yml` manually via GitHub's
"Run workflow" button with `dry-run: true` (the default). The job runs
every step up to but not including `npm publish`, uploads the tarball as a
build artifact, and prints its contents. Download the tarball from the
Actions tab and inspect it:

```bash
tar -tzf tswift-0.1.0-alpha.0.tgz | sort
tar -xzf tswift-0.1.0-alpha.0.tgz -C /tmp
lipo -info /tmp/package/src/trampoline/libtrampoline.dylib
# -> x86_64 arm64
```

The `prepack` lifecycle hook also runs `scripts/build-dist.ts` on local
`bun pm pack`, so you can reproduce the tarball on your own machine:

```bash
cd packages/tswift
bun pm pack
# -> tswift-0.1.0-alpha.0.tgz
```

## Trying the package

```bash
mkdir /tmp/consumer && cd /tmp/consumer
bun init -y
bun add /path/to/tswift/packages/tswift/tswift-0.1.0-alpha.0.tgz
bun pm trust tswift       # generates the API
```

Then run the program in "Install from the packed artifact" in
`.github/workflows/ci.yml`, which does the same.

The package has the native libraries, for both architectures, and not what is
generated: that depends on the SDK, and is made when it is installed. So whoever
installs it needs Xcode or the Command Line Tools.
