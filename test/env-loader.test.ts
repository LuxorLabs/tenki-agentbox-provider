import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { parseEnvFile } from '../src/env-loader.js';

describe('parseEnvFile', () => {
  it('handles bare KEY=value', () => {
    expect(parseEnvFile('LUXOR_AUTH_TOKEN=lx_abc')).toEqual({ LUXOR_AUTH_TOKEN: 'lx_abc' });
  });

  it('handles double-quoted, single-quoted, and `export`-prefixed forms', () => {
    const body = ['LUXOR_AUTH_TOKEN="quoted"', "LUXOR_BASE_URL='single'", 'export FOO=bar'].join(
      '\n',
    );
    expect(parseEnvFile(body)).toEqual({
      LUXOR_AUTH_TOKEN: 'quoted',
      LUXOR_BASE_URL: 'single',
      FOO: 'bar',
    });
  });

  it('skips blank lines and comments', () => {
    const body = ['', '# header', 'LUXOR_AUTH_TOKEN=lx_abc', '#trailing', ''].join('\n');
    expect(parseEnvFile(body)).toEqual({ LUXOR_AUTH_TOKEN: 'lx_abc' });
  });

  it('ignores malformed lines (no = sign)', () => {
    expect(parseEnvFile('no_equals_here\nLUXOR_AUTH_TOKEN=lx_abc')).toEqual({
      LUXOR_AUTH_TOKEN: 'lx_abc',
    });
  });

  it('preserves = signs inside values', () => {
    expect(parseEnvFile('LUXOR_AUTH_TOKEN=ab=cd=ef')).toEqual({ LUXOR_AUTH_TOKEN: 'ab=cd=ef' });
  });
});

describe('LUXOR_* env precedence', () => {
  const KEYS = [
    'LUXOR_AUTH_TOKEN',
    'LUXOR_API_TOKEN',
    'TENKI_AUTH_TOKEN',
    'TENKI_API_TOKEN',
    'LUXOR_BASE_URL',
    'TENKI_BASE_URL',
    'AGENTBOX_LUXOR_TIMEOUT_MS',
    'AGENTBOX_TENKI_TIMEOUT_MS',
  ];
  const saved = Object.fromEntries(KEYS.map((k) => [k, process.env[k]]));

  beforeEach(() => {
    vi.resetModules();
    for (const k of KEYS) delete process.env[k];
    process.env.HOME = '/nonexistent-luxor-test-home';
  });

  afterEach(() => {
    for (const k of KEYS) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
    vi.resetModules();
  });

  it('prefers any LUXOR_* token over every TENKI_* token', async () => {
    process.env.TENKI_AUTH_TOKEN = 'tk_legacy';
    process.env.LUXOR_API_TOKEN = 'lx_new';
    const { ensureLuxorEnvLoaded, readLuxorAuthToken } = await import('../src/env-loader.js');
    ensureLuxorEnvLoaded();
    expect(readLuxorAuthToken()).toBe('lx_new');
    process.env.LUXOR_AUTH_TOKEN = 'lx_primary';
    expect(readLuxorAuthToken()).toBe('lx_primary');
  });

  it('accepts the legacy TENKI_API_TOKEN, after TENKI_AUTH_TOKEN', async () => {
    const { readLuxorAuthToken } = await import('../src/env-loader.js');
    process.env.TENKI_API_TOKEN = 'tk_alias';
    expect(readLuxorAuthToken()).toBe('tk_alias');
    process.env.TENKI_AUTH_TOKEN = 'tk_primary';
    expect(readLuxorAuthToken()).toBe('tk_primary');
  });

  it('falls back to TENKI_* when no LUXOR_* value is set', async () => {
    process.env.TENKI_BASE_URL = 'https://api.tenki.test';
    const { readLuxorEnv, readLuxorAuthToken } = await import('../src/env-loader.js');
    expect(readLuxorEnv('BASE_URL')).toBe('https://api.tenki.test');
    expect(readLuxorAuthToken()).toBeUndefined();
    process.env.LUXOR_BASE_URL = 'https://api.luxor.test';
    expect(readLuxorEnv('BASE_URL')).toBe('https://api.luxor.test');
  });

  it('reads AGENTBOX_LUXOR_* before AGENTBOX_TENKI_*', async () => {
    process.env.AGENTBOX_TENKI_TIMEOUT_MS = '1000';
    const { readAgentboxEnv } = await import('../src/env-loader.js');
    expect(readAgentboxEnv('TIMEOUT_MS')).toBe('1000');
    process.env.AGENTBOX_LUXOR_TIMEOUT_MS = '2000';
    expect(readAgentboxEnv('TIMEOUT_MS')).toBe('2000');
  });

  it.each(['LUXOR_AUTH_TOKEN', 'LUXOR_API_TOKEN', 'TENKI_AUTH_TOKEN', 'TENKI_API_TOKEN'])(
    'reads a saved %s, and replaces it with LUXOR_AUTH_TOKEN when new credentials are saved',
    async (key) => {
      const home = mkdtempSync(join(tmpdir(), 'luxor-env-'));
      try {
        process.env.HOME = home;
        mkdirSync(join(home, '.agentbox'));
        writeFileSync(join(home, '.agentbox', 'secrets.env'), `${key}=old\n`);
        const { ensureLuxorEnvLoaded, readLuxorAuthToken } = await import('../src/env-loader.js');
        const { setLuxorCredentials } = await import('../src/credentials.js');
        ensureLuxorEnvLoaded();
        expect(readLuxorAuthToken()).toBe('old');
        expect(setLuxorCredentials({ token: 'lx_new' }).ok).toBe(true);
        expect(readLuxorAuthToken()).toBe('lx_new');
        expect(readFileSync(join(home, '.agentbox', 'secrets.env'), 'utf8')).toBe(
          'LUXOR_AUTH_TOKEN=lx_new\n',
        );
      } finally {
        rmSync(home, { recursive: true, force: true });
      }
    },
  );
});
