# Dependencies

This repository pins the versions it was verified with, without committing the
large installed trees.

## DSH

- `vendor/deepseek-ai-dsh-0.2.2-rc.5.tgz` — the exact npm package the
  deployment runs (`@deepseek-ai/dsh@0.2.2-rc.5`).
- `deps/dsh-package.json` — that package's manifest, so its dependency ranges
  are visible without unpacking the tarball.

`install.sh` installs the tarball globally; npm resolves DSH's own dependencies
from this manifest at install time. Installing the same tarball on the same Node
line reproduces the same harness.

## Plugins

Each plugin directory carries its own `package-lock.json`:

- `plugins/dsh-hll-superagent/package-lock.json`
- `plugins/dsh-plugin-product-subagents/package-lock.json`

Runtime dependencies are installed by `dsh plugin add` (pnpm) into the profile.
For development or tests, run `npm ci --ignore-scripts` inside the plugin
directory; the lockfile makes the tree deterministic.

The `dsh-hll-superagent` directory already contains its built `lib/` output, so
no build step is required to install it.
