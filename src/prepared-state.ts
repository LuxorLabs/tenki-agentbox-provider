/**
 * Persisted record of what `agentbox prepare --provider luxor` has resolved.
 * Lives at `~/.agentbox/luxor-prepared.json` so the auto-prepare gate
 * (`ensureLuxorBaseImage()`) and `backend.provision` can resolve the base
 * image every box boots from.
 *
 * Luxor boots a session from a snapshot id.
 * The "base" recorded here is the ID of the snapshot carrying
 * the AgentBox runtime (agentbox-ctl, the agents, tmux), captured by
 * `prepare` from a throwaway builder sandbox. Per-box `create` then boots from
 * it in seconds.
 *
 * Schema versioned so future shape changes can migrate. Only `schema: 2` is
 * accepted; an older file is refused by `readPreparedState` and simply re-baked.
 */

import { existsSync } from 'node:fs';

import {
  preparedStatePathFor,
  readPreparedStateRaw,
  UserFacingError,
  writePreparedStateRaw,
} from '@madarco/agentbox-provider-sdk';

// Bumped to 2 when the base moved from a registry image ref to a snapshot id;
// readPreparedState refuses an older schema, so a stale file is simply re-baked.
const SCHEMA = 2 as const;

export interface PreparedLuxorBase {
  /** Luxor snapshot id the AgentBox runtime is baked into. `create({ snapshotId })` boots from this. */
  snapshotId: string;
  /** Human-readable snapshot label (informational; ids are what we boot from). */
  snapshotName?: string;
  /** CLI version that produced this base (informational). */
  cliVersion?: string;
  /** Git short SHA of the CLI build (informational). */
  cliCommit?: string;
  /** ISO timestamp of prepare completion. */
  createdAt: string;
}

export interface PreparedLuxorState {
  schema: typeof SCHEMA;
  /** The shared base image ref. Absent until first `agentbox prepare`. */
  base?: PreparedLuxorBase;
}

export function preparedStatePath(): string {
  return preparedStatePathFor('luxor');
}

export function readPreparedState(): PreparedLuxorState {
  // Plugin 0.3.x recorded the base under `tenki`; read it only until a `luxor` record exists.
  const name = existsSync(preparedStatePath()) ? 'luxor' : 'tenki';
  const raw = readPreparedStateRaw(name) as Partial<PreparedLuxorState> | null;
  // Unknown/missing schema: refuse to read it, so the next prepare re-bakes.
  if (raw?.schema !== SCHEMA) return { schema: SCHEMA };
  return { schema: SCHEMA, base: raw.base };
}

export function writePreparedState(state: PreparedLuxorState): void {
  writePreparedStateRaw('luxor', state);
}

/** Update one field of the state without forcing callers to read/merge/write. */
export function updatePreparedState(mutate: (s: PreparedLuxorState) => void): void {
  const s = readPreparedState();
  mutate(s);
  writePreparedState(s);
}

/**
 * CURRENT build-context fingerprint for the luxor base. The base is an opaque
 * Luxor snapshot id, so there is no reproducible host-side fingerprint to diff
 * against. Returning `undefined` makes the cross-provider freshness nudge
 * degrade to "can't tell, don't nag" — the same contract the other providers use
 * when assets can't be resolved.
 */
export async function currentLuxorBaseFingerprintLive(): Promise<string | undefined> {
  return undefined;
}

/**
 * First-use gate. If no base image is recorded, throw an actionable error
 * pointing at `agentbox prepare --provider luxor`. Called by
 * `backend.provision` (so `create` / `claude` trip it but `prepare` itself
 * does not — same shape as the hetzner / vercel / e2b gates).
 */
export function ensureLuxorBaseImage(): void {
  const state = readPreparedState();
  if (state.base !== undefined) return;
  throw new UserFacingError(
    'no Luxor base image found.\n' +
      'Run `agentbox prepare --provider luxor` first — it bakes a snapshot carrying the ' +
      'agentbox runtime (agentbox-ctl, claude/codex/opencode, tmux) in your Luxor ' +
      'workspace so per-box `create` boots ready in seconds.',
  );
}
