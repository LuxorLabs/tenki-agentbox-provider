/**
 * Interactive Luxor credential setup. Single mode — paste a workspace auth
 * token (`lx_…`) from the Luxor dashboard. Persists to
 * `~/.agentbox/secrets.env` (the canonical store, matching daytona / hetzner /
 * vercel / e2b).
 *
 * Non-interactive callers (no TTY): silent no-op, so scripted/CI runs surface
 * the SDK's own "not configured" error instead of hanging on a prompt.
 */

import { homedir } from 'node:os';
import { resolve } from 'node:path';
import { hostOpenCommand } from '@madarco/agentbox-provider-sdk';
import { cancel, confirm, intro, isCancel, log, note, outro, password } from '@clack/prompts';
import { ensureLuxorEnvLoaded, readLuxorAuthToken, reloadLuxorEnv } from './env-loader.js';
import { hasUsableCredentials } from './sdk.js';
import { writeManagedSecrets, type CredSetResult } from './secrets.js';

// Ctrl+C at a prompt resolves with the cancel symbol; turn that into a real
// quit so the command never silently continues as if the user answered "No".
function exitOnCancel<T>(v: T | symbol): T {
  if (isCancel(v)) {
    cancel('Cancelled.');
    process.exit(130);
  }
  return v as T;
}

const DASHBOARD_URL = 'https://app.luxor.ai';
const DOCS_URL = 'https://luxor.ai/docs';

/**
 * Keys we manage in `~/.agentbox/secrets.env`. On reconfigure we strip prior
 * values for these before appending so the file never accumulates duplicates.
 * The legacy TENKI_* tokens are cleared too, so no stale token is left behind.
 */
const MANAGED_KEYS = [
  'LUXOR_AUTH_TOKEN',
  'LUXOR_API_TOKEN',
  'TENKI_AUTH_TOKEN',
  'TENKI_API_TOKEN',
] as const;

export interface EnsureLuxorCredentialsOptions {
  /** Re-prompt even when valid credentials are already present. */
  force?: boolean;
}

export async function ensureLuxorCredentials(
  opts: EnsureLuxorCredentialsOptions = {},
): Promise<void> {
  ensureLuxorEnvLoaded();

  if (!opts.force && hasUsableCredentials()) return;
  if (!process.stdin.isTTY) return;

  intro('Luxor setup');
  note(
    `AgentBox needs a Luxor workspace auth token to provision sandboxes.\n` +
      `Create one in your Luxor dashboard (${DASHBOARD_URL}; see ${DOCS_URL}), then paste it below.\n` +
      `The token is stored in \`~/.agentbox/secrets.env\` (mode 0600) — no .env.local harvesting.`,
    'Credentials required',
  );

  const openIt = exitOnCancel(
    await confirm({
      message: `Open ${DASHBOARD_URL} to create a token?`,
      initialValue: true,
    }),
  );
  if (openIt) openDashboard();

  const token = exitOnCancel(
    await password({
      message: 'Paste your Luxor auth token (lx_…)',
      validate: (v) => (v && v.trim().length > 0 ? undefined : 'Cannot be empty'),
    }),
  );

  persistCredentials({ authToken: token.trim() });
  reloadLuxorEnv();
  log.success(`Luxor credentials saved to ${secretsPath()}`);
  outro('Setup complete.');
}

function persistCredentials(creds: { authToken: string }): void {
  // Atomic writer (temp-file + rename, mode 0600) so a token is never half
  // written or briefly world-readable. See ./secrets.ts.
  writeManagedSecrets(MANAGED_KEYS, { LUXOR_AUTH_TOKEN: creds.authToken });
}

/**
 * Non-interactive credential write — the headless path an API driver uses,
 * bypassing the TTY-gated `ensureLuxorCredentials` prompts. Extracts the `token`
 * field, persists it, and returns a normalized result without echoing the secret.
 */
export function setLuxorCredentials(fields: Record<string, string>): CredSetResult {
  const token = (fields.token ?? '').trim();
  if (!token) {
    return { ok: false, error: 'token is required', status: { configured: false } };
  }
  persistCredentials({ authToken: token });
  const cred = readLuxorCredStatus();
  return { ok: true, status: { configured: cred.auth !== 'none', label: cred.auth } };
}

function openDashboard(): void {
  import('node:child_process')
    .then(({ spawnSync }) => {
      const r = spawnSync(hostOpenCommand(), [DASHBOARD_URL], { stdio: 'ignore' });
      if (r.status !== 0) {
        log.warn(`Could not auto-open the browser — visit ${DASHBOARD_URL} manually.`);
      }
    })
    .catch(() => {
      log.warn(`Could not auto-open the browser — visit ${DASHBOARD_URL} manually.`);
    });
}

export function secretsPath(): string {
  return resolve(homedir(), '.agentbox', 'secrets.env');
}

export interface LuxorCredStatus {
  auth: 'token' | 'none';
  token?: string;
  source: 'env' | 'secrets.env' | 'none';
}

export function readLuxorCredStatus(): LuxorCredStatus {
  const shellHad = readLuxorAuthToken() !== undefined;
  ensureLuxorEnvLoaded();
  const token = readLuxorAuthToken();
  if (!token) return { auth: 'none', source: 'none' };
  return { auth: 'token', token, source: shellHad ? 'env' : 'secrets.env' };
}

export function maskKey(value: string): string {
  if (value.length <= 8) return '*'.repeat(value.length);
  return `${value.slice(0, 4)}…${'*'.repeat(8)}${value.slice(-4)}`;
}
