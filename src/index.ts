/**
 * The Luxor sandbox provider. A thin `CloudBackend` over the
 * `@luxorai/sandbox` SDK, composed via the provider SDK's
 * `createCloudProvider` for everything provider-agnostic (workspace seeding,
 * ctl launch, state, relay polling).
 *
 * Three capabilities are overridden on top of the cloud scaffold:
 *   - `prepare`     — bake the AgentBox base snapshot in the Luxor workspace
 *                     (`agentbox prepare --provider luxor`).
 *   - `buildAttach` — the host's own `ssh` client, pointed at the session
 *                     through a `ProxyCommand` that bridges stdio to
 *                     `session.ssh()`. Requires OpenSSH on the host.
 *   - `checkpoint`  — store the Luxor snapshot id in the manifest so restore
 *     boots from it (`createSnapshotAndWait` returns an id-addressed snapshot).
 *
 * `launchDockerd: true` — in-box Docker works on Luxor: verified on a live
 * VM with cgroup2 and native overlay2 (not the vfs fallback), brought up by
 * the shared `agentbox-dockerd-start` launcher. Containers need no nested
 * virtualization, so the absence of /dev/kvm doesn't matter. The daemon is
 * started by the same idempotent bootstrap kick used on create and resume.
 */

import {
  createCloudProvider,
  currentCloudBaseFingerprint,
  listCloudCheckpoints,
  readCliStamp,
  removeCloudCheckpointDir,
  resolveCloudCheckpoint,
  SDK_API_VERSION,
  writeCloudCheckpointManifest,
  type BoxRecord,
  type CloudBackend,
  type CreateBoxRequest,
  type CreatedBox,
  type Provider,
  type ProviderCheckpoint,
  type ProviderModule,
} from '@madarco/agentbox-provider-sdk';
import { DEFAULT_MAX_DURATION_MS, luxorBackend } from './backend.js';
import { getLuxorClient } from './sdk.js';
import { readAgentboxEnv } from './env-loader.js';
import { withLuxorRetry } from './retry.js';
import { prepareLuxorProvider } from './prepare.js';
import { buildLuxorAttach } from './build-attach.js';
import { currentLuxorBaseFingerprintLive } from './prepared-state.js';
import { ensureLuxorCredentials, setLuxorCredentials } from './credentials.js';
import { doctorChecks, readCredStatusSummary } from './provider-module.js';

/** The AgentBox provider name. `agentbox create --provider luxor` matches on this exactly. */
export const PROVIDER_NAME = 'luxor';
/**
 * Name used up to 0.3.x. AgentBox saved it in every box and checkpoint record, so
 * it must stay registered or those boxes can no longer be attached or destroyed.
 */
export const LEGACY_PROVIDER_NAME = 'tenki';

type ProviderName = typeof PROVIDER_NAME | typeof LEGACY_PROVIDER_NAME;

/** Session lifetime override, in ms. Falsy/invalid values fall through to the default. */
function envTimeoutMs(): number | undefined {
  const raw = readAgentboxEnv('TIMEOUT_MS');
  if (!raw) return undefined;
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 ? n : undefined;
}

/**
 * Resolve the session lifetime and thread it through `providerOptions` before
 * delegating to the scaffold.
 *
 * AgentBox derives `providerOptions.timeoutMs` from a per-provider config key
 * (`box.<provider>TimeoutMs`) that only exists for the built-in providers, so a
 * plugin's create request always arrives without one. Injecting it here — rather
 * than defaulting inside the backend — matters because the scaffold records the
 * value it was GIVEN as `cloud.sessionTimeoutMs`, and the host keepalive loop
 * reads that record to decide when to call `renewTimeout`. Defaulting only in
 * the backend would boot a 45-minute VM while the record claimed no known
 * lifetime, leaving the keepalive to guess.
 */
async function createLuxorBox(
  name: ProviderName,
  cloudProvider: Provider,
  req: CreateBoxRequest,
): Promise<CreatedBox> {
  const requested = req.providerOptions?.['timeoutMs'];
  const timeoutMs =
    typeof requested === 'number' && requested > 0
      ? requested
      : (envTimeoutMs() ?? DEFAULT_MAX_DURATION_MS);
  if (req.checkpointRef && req.projectRoot) {
    await shareCheckpoint(req.projectRoot, name, req.checkpointRef);
  }
  return cloudProvider.create({
    ...req,
    providerOptions: { ...req.providerOptions, timeoutMs },
  });
}

/**
 * Capture a reusable, id-addressed Luxor snapshot from a running session.
 * `createSnapshotAndWait` blocks until the snapshot reaches READY and returns
 * its opaque id, usable later with `createAndWait({ snapshotId })`.
 */
async function createLuxorSnapshot(sessionId: string, name: string): Promise<string> {
  return withLuxorRetry(
    { method: 'createSnapshot', retryOnAmbiguous: false, attemptTimeoutMs: 900_000, backoffMs: [] },
    async () => {
      const snap = await getLuxorClient().createSnapshotAndWait(sessionId, { name });
      return snap.id;
    },
  );
}

/** Delete a snapshot by id. Idempotent — a missing snapshot is success. */
async function deleteLuxorSnapshot(snapshotId: string): Promise<void> {
  await withLuxorRetry({ method: 'deleteSnapshot', retryOnAmbiguous: true }, async () => {
    try {
      await getLuxorClient().deleteSnapshot(snapshotId);
    } catch (err) {
      const name = err instanceof Error ? err.name : '';
      const msg = err instanceof Error ? err.message : String(err);
      if (name === 'SnapshotNotFoundError' || /not.?found|404/i.test(msg)) return; // idempotent
      throw err;
    }
  });
}

/**
 * Build a safe, unique Luxor snapshot label. Snapshots are id-addressed so the
 * name is only a human label, but we stamp a per-create timestamp so the UI
 * shows distinct entries rather than reusing one name.
 */
function snapshotLabel(boxName: string, checkpointName: string): string {
  const sanitize = (s: string): string =>
    s
      .toLowerCase()
      .replace(/[^a-z0-9.-]+/g, '-')
      .replace(/^-+|-+$/g, '');
  const ts = new Date().toISOString().replace(/[:.]/g, '-').replace('T', '_').replace('Z', '');
  return `agentbox-${sanitize(boxName)}-${sanitize(checkpointName)}-${sanitize(ts)}`;
}

const PROVIDER_NAMES: readonly ProviderName[] = [PROVIDER_NAME, LEGACY_PROVIDER_NAME];

/**
 * AgentBox looks a checkpoint up under the provider name it was taken with, and
 * boots from the plain base when it is missing. Copy the record across so a
 * checkpoint taken under either name restores under both.
 */
async function shareCheckpoint(
  projectRoot: string,
  name: ProviderName,
  ref: string,
): Promise<void> {
  if (await resolveCloudCheckpoint(projectRoot, name, ref)) return;
  const other = name === PROVIDER_NAME ? LEGACY_PROVIDER_NAME : PROVIDER_NAME;
  const found = await resolveCloudCheckpoint(projectRoot, other, ref);
  if (found) await writeCloudCheckpointManifest(projectRoot, name, ref, found.manifest);
}

/**
 * Luxor-specific checkpoint capability. We capture the SDK-returned opaque
 * snapshot id and store THAT in the manifest's `snapshotName` field — the cloud
 * create flow passes `manifest.snapshotName` straight to `provision({ snapshot })`,
 * and the Luxor backend boots from it as `createAndWait({ snapshotId })`.
 *
 * `list` and `remove` look only under their own name: AgentBox finds the records
 * under every provider itself and calls `remove` on the one that holds it.
 * `remove` then also drops the copy `shareCheckpoint` made, if there is one.
 */
function luxorCheckpoint(name: ProviderName): ProviderCheckpoint {
  return {
    async create(box: BoxRecord, checkpointName: string) {
      if (!box.projectRoot) {
        throw new Error(
          'cloud checkpoint requires the box to have a project root (run `agentbox checkpoint` from inside the project)',
        );
      }
      if (!box.cloud?.sandboxId) {
        throw new Error(`luxor box ${box.name} has no sandboxId — record is malformed`);
      }
      const label = snapshotLabel(box.name, checkpointName);
      const snapshotId = await createLuxorSnapshot(box.cloud.sandboxId, label);
      const info = await writeCloudCheckpointManifest(box.projectRoot, name, checkpointName, {
        snapshotName: snapshotId,
        sourceBoxId: box.id,
        sourceBoxName: box.name,
        baseProvider: name,
        baseFingerprint: currentCloudBaseFingerprint(name),
        cliVersion: readCliStamp().cliVersion,
      });
      return { ref: info.name };
    },
    async list(projectRoot: string) {
      const entries = await listCloudCheckpoints(projectRoot, name);
      return entries.map((e) => ({ ref: e.name, createdAt: e.manifest.createdAt }));
    },
    async remove(projectRoot: string, ref: string) {
      const entry = await resolveCloudCheckpoint(projectRoot, name, ref);
      if (!entry) return;
      // Delete the remote snapshot FIRST and only drop the local manifest once it
      // is gone. A missing snapshot is already swallowed as success by
      // deleteLuxorSnapshot (idempotent), and withLuxorRetry has exhausted its
      // transient retries by the time this throws — so a throw is a real,
      // persistent failure. Preserve the manifest and surface it rather than
      // orphaning a billable, quota-limited snapshot the user can no longer
      // reference to retry the delete.
      await deleteLuxorSnapshot(entry.manifest.snapshotName);
      for (const n of PROVIDER_NAMES) {
        const record = await resolveCloudCheckpoint(projectRoot, n, ref);
        if (record?.manifest.snapshotName === entry.manifest.snapshotName) {
          await removeCloudCheckpointDir(projectRoot, n, ref);
        }
      }
    },
  };
}

function buildProviderModule(name: ProviderName): ProviderModule {
  const backend: CloudBackend = { ...luxorBackend, name };
  const cloudProvider = createCloudProvider(backend, {
    defaultResources: { cpu: 2, memory: 4, disk: 8 },
    launchDockerd: true,
  });
  return {
    provider: {
      ...cloudProvider,
      create: (req) => createLuxorBox(name, cloudProvider, req),
      prepare: prepareLuxorProvider,
      buildAttach: buildLuxorAttach,
      checkpoint: luxorCheckpoint(name),
      baseFingerprint: () => currentLuxorBaseFingerprintLive(),
    },
    backend,
    ensureCredentials: ensureLuxorCredentials,
    readCredStatus: readCredStatusSummary,
    setCredentials: (fields) => Promise.resolve(setLuxorCredentials(fields)),
    currentBaseFingerprintLive: () => currentLuxorBaseFingerprintLive(),
    doctorChecks,
  };
}

/** Uniform surface the CLI provider loader resolves this package through. */
export const providerModule: ProviderModule = buildProviderModule(PROVIDER_NAME);
export const luxorProvider: Provider = providerModule.provider;

/** Both names a plugin install registers; AgentBox matches `--provider` against `provider.name`. */
export const providerModules: ProviderModule[] = [
  providerModule,
  buildProviderModule(LEGACY_PROVIDER_NAME),
];

export { luxorBackend };
export { ensureLuxorEnvLoaded, reloadLuxorEnv } from './env-loader.js';
export {
  ensureLuxorCredentials,
  setLuxorCredentials,
  readLuxorCredStatus,
  secretsPath,
  maskKey,
  type EnsureLuxorCredentialsOptions,
  type LuxorCredStatus,
} from './credentials.js';
export {
  prepareLuxor,
  prepareLuxorProvider,
  buildInstallPlan,
  boxExtractDir,
  stagedAssetPath,
  PREPARE_ASSETS,
  type BoxUser,
  type PrepareAsset,
  type PrepareStep,
  type PrepareLuxorOptions,
  type PrepareLuxorResult,
} from './prepare.js';
export {
  currentLuxorBaseFingerprintLive,
  ensureLuxorBaseImage,
  preparedStatePath,
  readPreparedState,
  writePreparedState,
  updatePreparedState,
  type PreparedLuxorState,
  type PreparedLuxorBase,
} from './prepared-state.js';
export { buildLuxorAttach } from './build-attach.js';
// Surfaced so a consumer (and the package-validation script) can assert which
// provider-contract major this build targets without reaching into the SDK.
export { SDK_API_VERSION };
