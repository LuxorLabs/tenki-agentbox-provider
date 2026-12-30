# @luxorai/agentbox-provider

Run [AgentBox](https://agent-box.sh) coding agents in [Luxor Sandbox](https://luxor.ai) VMs, part of
Luxor Agent Cloud by Luxor AI. A community provider plugin, published as its own package and
registered with `agentbox plugin add`.

The old `@tenkicloud/agentbox-provider` name still publishes the same code.

## What Luxor Sandbox is

[Luxor Sandbox](https://luxor.ai) provisions VMs on demand, driven by the official
[`@luxorai/sandbox`](https://www.npmjs.com/package/@luxorai/sandbox) TypeScript SDK: a ConnectRPC
control plane plus a per-session data plane for command execution and file transfer. Each AgentBox
box becomes one Luxor Sandbox session: a full VM with its own kernel, not a shared container.

## What you get

| Feature                   | What it means                                                                                              |
| ------------------------- | ---------------------------------------------------------------------------------------------------------- |
| **A VM per box**          | Every box is its own VM: real kernel isolation, not a shared container                                     |
| **Your project, ready**   | The workspace arrives as a git clone on a per-box branch, carrying your uncommitted and untracked changes  |
| **Agents preinstalled**   | `claude`, `codex` and `opencode` are in the image; `agentbox luxor claude` drops you straight into one     |
| **Your setup travels**    | Settings, MCP servers and plugins come from your host; credentials are seeded per box, never baked in      |
| **Interactive terminal**  | Attach over SSH into a tmux session; detach and come back, and resizing your window works                  |
| **Public preview URLs**   | Every exposed port gets an HTTPS URL with no tunnel or token to manage; signed URLs for private ports      |
| **Files in and out**      | `agentbox cp` moves files between your machine and the box, in either direction                            |
| **Docker inside the box** | `docker build` and `docker run` work in the box, so containerised test suites and compose stacks run there |
| **Free pause and resume** | Pausing costs nothing and keeps running processes; resuming picks up where you left off                    |
| **Checkpoints**           | Snapshot a warm box and start new ones from it, dependencies and all                                       |
| **Long sessions**         | A box you are actively using has its deadline extended for you                                             |
| **Seconds to a new box**  | A one-time `agentbox prepare` bakes the base image, so every box after that boots ready                    |

## Requirements

- Node.js 22 or newer
- The `agentbox` CLI (0.31.4 or newer)
- An OpenSSH client (`ssh` and `ssh-keygen`) on the host, used for interactive attach
- A Luxor Agent Cloud account with a workspace and an auth token

## Installation

```bash
npm i -g @luxorai/agentbox-provider
agentbox plugin add @luxorai/agentbox-provider
agentbox plugin list            # -> luxor, tenki … (SDK v4)
```

AgentBox does not know about the `luxor` provider until `plugin add` records it. A
plugin runs in-process with full host and credential access, so `plugin add` is the trust boundary;
see [Security](#security-considerations).

## Authentication

On a terminal, the first `agentbox create --provider luxor` prompts for a token and saves it. To set
it up ahead of time, expose it as `LUXOR_AUTH_TOKEN`:

```bash
export LUXOR_AUTH_TOKEN=lx_...       # or add LUXOR_AUTH_TOKEN=... to ~/.agentbox/secrets.env
agentbox doctor                      # shows the `luxor:` group
```

Tokens start with `lx_`; `tk_` tokens are still accepted. `LUXOR_API_TOKEN` is accepted as an
alias, and each `LUXOR_*` variable is read before its `TENKI_*` equivalent (for example
`TENKI_AUTH_TOKEN`), which is still accepted.
Credentials are read from the environment first, then from `~/.agentbox/secrets.env` (mode `0600`); project `.env` files are never harvested. The token is
never logged and never included in the published package.

## Basic usage

One-time: bake the AgentBox base image in your Luxor Agent Cloud workspace, then create a box.
`prepare` boots a throwaway builder from your workspace's default base image, installs tmux, the
AgentBox runtime and the coding agents, snapshots it, and pins the snapshot id. Every box then boots
from that snapshot.

```bash
agentbox prepare --provider luxor    # bakes the base image; pins the snapshot id locally
agentbox create --provider luxor
agentbox luxor claude                # provider-prefix sugar also works
```

Pin it project-wide with `box.provider: luxor` in `agentbox.yaml`, or per box with
`--provider luxor`. The old `tenki` name still works, so boxes and checkpoints created with it stay
manageable.

## Resource configuration

Because AgentBox does not add config keys for plugin providers, the provider reads its settings from
the generic keys plus its own environment variables. Each `AGENTBOX_LUXOR_*` variable is read
first; the `AGENTBOX_TENKI_*` names are still accepted.

| Setting            | Where                         | Notes                                                                      |
| ------------------ | ----------------------------- | -------------------------------------------------------------------------- |
| VM size            | `--size` / `box.size`         | `cpu-memory[-disk]` in GB, e.g. `4-8-20`                                   |
| Default checkpoint | `box.defaultCheckpoint`       | Generic key; no per-provider variant                                       |
| Base image         | `AGENTBOX_LUXOR_BASE_IMAGE`   | Luxor Sandbox base image `prepare` layers onto (default: your workspace's) |
| Workspace          | `AGENTBOX_LUXOR_WORKSPACE_ID` | Defaults to the token's own scope                                          |
| Session lifetime   | `AGENTBOX_LUXOR_TIMEOUT_MS`   | Seeds the host keepalive loop                                              |

The baked base snapshot id lives in `~/.agentbox/luxor-prepared.json`, managed by this plugin.

## Agent configuration and credentials

`prepare` bakes your host's **static** agent config into the base snapshot (settings, MCP servers,
plugin registries, `/workspace` pre-trust, and the shared `~/.agents` skills tree) for every agent
on the host, so boxes start with your own setup rather than a blank one. It is best-effort: an agent
whose config can't be read is skipped with a warning rather than failing the bake.

Credentials are handled separately, and deliberately not baked. AgentBox seeds them per box at
create time into `~/.agentbox-creds/<agent>/`, which the base image pivots into place with symlinks
(`~/.claude/.credentials.json`, `~/.codex/auth.json`, `~/.local/share/opencode/auth.json`). That
keeps auth tokens out of an image that may be long-lived or shared, and lets a refreshed token
propagate without re-baking.

That seeding only has something to push when AgentBox has host-side credential backups
(`~/.agentbox/<agent>-credentials.json`), which are captured from boxes you have already used. With
no backup yet, the symlinks are dangling by design: you log into the agent once inside the box, the
login lands in `~/.agentbox-creds/`, and AgentBox captures it from there for later boxes.

The base image also creates a `vscode` account as an alias of the box user (same uid, same home).
The credential seed shipped in the current provider SDK extracts with an in-shell `sudo -u vscode`,
so without that account the seed fails with `sudo: unknown user vscode` and boxes start logged out.
The alias keeps seeded files owned by the user the agents actually run as.

## Preview URLs

Every exposed port gets a public HTTPS URL through the Luxor Sandbox WebProxy, with no tunnel and no
token needed. `agentbox open` and the `expose:` entries in `agentbox.yaml` work as they do on any cloud
provider. Signed URLs are available for ports you don't want publicly reachable.

## Checkpoint support

Luxor Sandbox snapshots are **id-addressed**: the platform returns an opaque id rather than a name you
choose. The plugin stores that id in AgentBox's cloud-checkpoint manifest, so
`agentbox checkpoint create` / `list` / restore behave the same as on Vercel and E2B. Snapshots are
taken live; the source box keeps running.

## Troubleshooting

- **`unknown provider "luxor"`**: the plugin isn't registered. Run
  `agentbox plugin add @luxorai/agentbox-provider` and confirm with `agentbox plugin list`.
- **`plugin targets provider SDK vN`**: your `agentbox` CLI is too old. Update to 0.31.4 or newer.
- **`shared runtime asset "…" not found`**: same cause. AgentBox 0.30.0 loads the plugin, but `prepare`
  fails.
- **Credentials not found**: check `agentbox doctor`. The token must be in the environment or in
  `~/.agentbox/secrets.env`, not a project `.env`.
- **No base image**: run `agentbox prepare --provider luxor`. Boxes boot from a snapshot baked in
  your own Luxor Agent Cloud workspace, so this is required once per workspace. If that snapshot is later deleted
  (or the token is pointed at another workspace), the next `prepare` notices and re-bakes.
- **Box expired mid-session**: raise `AGENTBOX_LUXOR_TIMEOUT_MS`; the host keepalive extends a
  working session, but it starts from the lifetime the box was created with.
- **Attach fails to open a shell**: attach needs `ssh` and `ssh-keygen` on the host. Per-box key
  material lives in `~/.agentbox/boxes/<session-id>/ssh/`; the certificate is re-minted on every
  attach, so deleting that directory is safe and simply regenerates it.
- **`step 'apt-packages' failed` with `user 'tenki' does not exist`**: plugin 0.3.1 and older could
  not bake on base image v2, which new workspaces use and whose user is `sandbox`. Update the plugin
  and run `agentbox prepare --provider luxor` again.
- **Do I need to re-bake?** Not for that fix. A base snapshot or checkpoint keeps the user it was
  baked with, so existing ones keep working. To move an existing base to your workspace's current
  base image, run `agentbox prepare --provider luxor --force`.
- **Attach as a different user**: `AGENTBOX_LUXOR_SSH_USER` overrides the SSH login name. The default
  works on every Luxor base image.

## Security considerations

- An AgentBox provider plugin runs **in-process with the CLI**, with full host and credential
  access. AgentBox does not sandbox plugin code: provisioning infrastructure and handling secrets
  is the job. `agentbox plugin add` is the consent boundary; only add plugins you trust.
- The Luxor Agent Cloud token is read from the environment or `~/.agentbox/secrets.env` (`0600`), never logged,
  and never bundled into the published artifact.
- Each box is an isolated VM, so an agent cannot reach your host filesystem. Host-side
  operations that need your credentials (`git push` in particular) are brokered by the AgentBox host
  relay rather than by handing keys to the box.
- **The VM is the boundary, not the in-box user.** Inside a box the agent has passwordless
  `sudo` and Docker access, which is root-equivalent by design; in-box Docker requires it.
- Interactive attach trusts the Luxor Sandbox gateway's TLS rather than an SSH host key (the "host" is a
  session id, not a stable endpoint). If you override `LUXOR_BASE_URL` or `LUXOR_GATEWAY_ADDRESS`
  (or their `TENKI_*` equivalents),
  point them only at endpoints you trust.
- Preview URLs are public: anyone holding one can reach the port, with no token. Use the signed
  (expiring) variant for anything that should not stay durably reachable.

The full trust model, and how to report a vulnerability privately, are in
[SECURITY.md](./SECURITY.md).

## Uninstallation

```bash
agentbox plugin remove luxor                       # unregister (leaves the npm package installed)
npm uninstall -g @luxorai/agentbox-provider
```

Destroy any remaining boxes with `agentbox destroy <name>` first; removing the plugin leaves
AgentBox unable to manage them. Base images and snapshots in your Luxor Agent Cloud workspace are
not deleted; remove those through Luxor Agent Cloud.

## Development

```bash
npm install
npm run build
npm test
npm run validate:package     # packs, installs in isolation, asserts the plugin contract

agentbox plugin add .        # register this working copy
agentbox doctor
```

See [CONTRIBUTING.md](./CONTRIBUTING.md) for the full gate set, the test conventions, and what to
know before running `prepare` against a real (billable) workspace. Release notes are in
[CHANGELOG.md](./CHANGELOG.md).

## Releasing

Releases run from the **Publish** workflow, and the version in `package.json` is the single source
of truth for both npm and the git tag:

1. Bump `version` in `package.json` on `main`, and add the matching section to
   [CHANGELOG.md](./CHANGELOG.md). Both CI and the publish workflow fail if the declared version has
   no changelog entry (`npm run check:changelog`).
2. Run the workflow with `dry_run` left on. It runs every CI gate plus `npm publish --dry-run`,
   and changes nothing.
3. Run it again with `dry_run` off. It publishes to npm, tags the commit `v<version>`, and cuts a
   GitHub release with generated notes.

Publishing is idempotent (an already-published version is skipped), so a re-run after a partial
failure is safe. Authentication is npm trusted publishing (OIDC), so there is no token to rotate.

## License

MIT, see [LICENSE](./LICENSE). Maintained by Luxor AI. AgentBox itself is a separate project by
Marco D'Alia; this plugin builds on its public
[`@madarco/agentbox-provider-sdk`](https://www.npmjs.com/package/@madarco/agentbox-provider-sdk).
