# Changelog

All notable changes to this package are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to
[Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## 0.4.0 - 2026-12-29

Everything is now named Luxor. Existing boxes, checkpoints, base snapshots and saved tokens keep
working, and no re-bake is needed.

### Changed

- New boxes and checkpoints are saved under the `luxor` provider. `--provider tenki` still works, so
  boxes created before this release can still be attached, paused and destroyed.
- `prepare` records the base in `~/.agentbox/luxor-prepared.json`. An existing `tenki-prepared.json`
  is still read.
- New credentials are saved as `LUXOR_AUTH_TOKEN`. `TENKI_*` variables are still read as a fallback.
- The credential prompt opens the Luxor dashboard.
- Requires `@luxorai/sandbox` 1.15.0 or newer, in place of `@tenkicloud/sandbox`.
- Requires Node 22 or newer, as AgentBox and the sandbox SDK already do.
- The repository is now `LuxorLabs/luxor-agentbox-provider`. Both npm package names are still
  published.

### Removed

- Exported helpers with `Tenki` in their name, such as `prepareTenki` and `tenkiProvider`. Use the
  `Luxor` equivalent. `luxorProviderModule` is now `providerModule`.

## 0.3.2 - 2026-12-29

### Fixed

- `agentbox prepare` works on base image v2, which new workspaces use. It reads the user, group and
  home directory from the builder instead of assuming `tenki` and `/home/tenki`. No re-bake is needed:
  existing base snapshots and checkpoints keep the user they were baked with.

### Changed

- The exported `buildInstallPlan` and `boxExtractDir` helpers now take the box user and its home.

## 0.3.1 - 2026-11-17

### Changed

- Environment variables now use the `LUXOR_` prefix (for example `LUXOR_AUTH_TOKEN` and
  `AGENTBOX_LUXOR_TIMEOUT_MS`). `LUXORAI_*` and `AGENTBOX_LUXORAI_*` variables are no longer read;
  `TENKI_*` and `AGENTBOX_TENKI_*` still work as a fallback.
- Requires `@tenkicloud/sandbox` 1.5.3 or newer, the first SDK release that reads `LUXOR_*` and no
  longer reads `LUXORAI_*`.

## 0.3.0 - 2026-11-12

Targets AgentBox provider SDK v4, so the provider loads on AgentBox 0.30.0 and newer. **Requires
AgentBox 0.30.0 or newer**; older CLIs refuse it.

### Changed

- Package page now shows Luxor names, install commands and docs links.
- `prepare` now bakes the static config of every agent on the host, plus the shared `~/.agents`
  skills tree, instead of only claude, codex and opencode. An agent whose config can't be read is
  skipped with a warning; the others are still baked.
- Granted host tools reach the box through AgentBox's generic tool shim; the dedicated `ntn` and
  `linear` shims are gone.

### Known issues

- Agents in a new box start logged out, and claude shows its first-run prompts. Log in inside the
  box, or log in once and start new boxes from a checkpoint.

## 0.2.0 - 2026-11-10

### Added

- `LUXORAI_AUTH_TOKEN`, `LUXORAI_API_TOKEN`, `LUXORAI_BASE_URL` and `LUXORAI_GATEWAY_ADDRESS` are read
  (from the environment or `~/.agentbox/secrets.env`) before their `TENKI_*` equivalents, and
  `AGENTBOX_LUXORAI_*` before `AGENTBOX_TENKI_*`. The `TENKI_*` names keep working.
- A `luxor` provider alias (`agentbox create --provider luxor`) backed by the same provider, backend
  and prepared base as `tenki`. Re-run `agentbox plugin add` to register it.
- Release workflow can also publish the same tarball as `@luxorai/agentbox-provider` once the
  `LUXORAI_PUBLISH` repository variable is enabled.

### Changed

- Upgraded `@tenkicloud/sandbox` to `^1.4.0`.

### Fixed

- Commands run in a VM now honour their timeout: a timed-out command is aborted and reports exit
  code 124 with a timeout note on stderr, instead of being left running.

## 0.1.1 — 2026-07-31

Development-toolchain maintenance. **The published artifact is unchanged** — same `dist/`, same
runtime dependencies, same behaviour — so there is nothing here that requires a consumer to upgrade.

### Security

- Upgraded the dev toolchain to clear 10 advisories reported by `npm audit`: `eslint` 9 → 10 (a
  `brace-expansion` denial-of-service reached through `minimatch`) and `vitest` 2 → 4 (an arbitrary
  file read and execute in the Vitest UI server, plus `vite` and `esbuild` dev-server issues), with
  `typescript-eslint` and `eslint-config-prettier` moved to the versions those majors require.
- Pinned `overrides.esbuild` to a patched line. `tsup` resolves an esbuild carrying a low-severity
  advisory, and the override lifts it so `npm audit` reports clean.

All ten were development dependencies. None was ever installed by a consumer of this package, and
`npm audit --omit=dev` reported no vulnerabilities before or after.

## 0.1.0 — 2026-07-31

First public release: run AgentBox coding agents in Tenki VMs, as a community provider plugin
registered with `agentbox plugin add`.

### Added

- **Full box lifecycle** over the `@tenkicloud/sandbox` SDK — create, exec, file transfer in both
  directions, pause/resume, destroy. One Tenki session per box, each its own VM.
- **`agentbox prepare --provider tenki`** — bakes a base snapshot from a throwaway builder sandbox
  (tmux, Docker, the AgentBox runtime, and `claude` / `codex` / `opencode`), then pins the snapshot id
  to `~/.agentbox/tenki-prepared.json` so later `create` calls boot in seconds. Re-bakes by itself if
  the pinned snapshot is gone from the workspace.
- **Host agent config travels.** `prepare` bakes your static agent configuration — settings, MCP
  servers, plugin registries, `/workspace` pre-trust — into the image. Credentials are deliberately
  not baked; AgentBox seeds them per box at create time through a symlink pivot in the image.
- **In-box Docker.** `docker build` and `docker run` work as the box user, on overlay2 over cgroup v2,
  and the daemon plus image cache survive pause/resume.
- **Interactive attach** through the host's OpenSSH client into a tmux session, authenticated with an
  ephemeral ed25519 key and a short-lived certificate. Window resizes propagate.
- **Public HTTPS preview URLs** per exposed port, with an expiring (signed) variant for ports that
  should not stay durably reachable.
- **Checkpoints** mapped to id-addressed Tenki snapshots — create, list, restore, remove — matching
  the Vercel and E2B shape.
- **Session lifetime management.** The host keepalive extends an active box's deadline;
  `AGENTBOX_TENKI_TIMEOUT_MS` sets the starting lifetime.
- **`agentbox doctor` integration**, reporting credential status (token masked) and whether a base
  snapshot is pinned.
- Bounded, ambiguity-aware retries around every control-plane call, with non-idempotent operations
  (provision, snapshot create) deliberately excluded from retry so a timeout can't double-provision a
  billable resource.

### Notes

- Requires the `agentbox` CLI 0.27.1 or newer (provider SDK v2) and an OpenSSH client on the host.
- `agentbox prune --provider tenki` does not work — the CLI's prune allowlist covers built-in
  providers only. Clean up orphans from the Tenki dashboard.
