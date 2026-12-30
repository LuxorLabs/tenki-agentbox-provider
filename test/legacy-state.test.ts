/**
 * State saved by plugin 0.3.x sits under the old `tenki` name: the baked base in
 * `tenki-prepared.json`, and checkpoints in the `tenki` checkpoint directory.
 */

import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const create = vi.fn<(req: unknown) => Promise<object>>(() => Promise.resolve({}));
const deleteSnapshot = vi.fn<(id: string) => Promise<void>>(() => Promise.resolve());

let home: string;
let prevHome: string | undefined;

beforeEach(() => {
  vi.resetModules();
  vi.clearAllMocks();
  home = mkdtempSync(join(tmpdir(), 'luxor-legacy-'));
  prevHome = process.env.HOME;
  process.env.HOME = home;
  mkdirSync(join(home, '.agentbox'));
  vi.doMock('../src/sdk.js', () => ({
    getLuxorClient: () => ({ deleteSnapshot }),
    resolveAuthToken: () => 'lx_test',
    hasUsableCredentials: () => true,
  }));
  vi.doMock('@madarco/agentbox-provider-sdk', async (orig) => ({
    ...(await orig<typeof import('@madarco/agentbox-provider-sdk')>()),
    createCloudProvider: (backend: { name: string }) => ({ name: backend.name, create }),
  }));
});

afterEach(() => {
  vi.doUnmock('../src/sdk.js');
  vi.doUnmock('@madarco/agentbox-provider-sdk');
  if (prevHome === undefined) delete process.env.HOME;
  else process.env.HOME = prevHome;
  rmSync(home, { recursive: true, force: true });
});

describe('prepared base', () => {
  const file = (name: string): string => join(home, '.agentbox', `${name}-prepared.json`);
  const state = (id: string, schema = 2): string =>
    JSON.stringify({ schema, base: { snapshotId: id, createdAt: '2026-01-01T00:00:00Z' } });

  it.each([
    { name: 'the legacy record alone', luxor: undefined, tenki: state('old'), want: 'old' },
    { name: 'the luxor record first', luxor: state('new'), tenki: state('old'), want: 'new' },
    {
      name: 'no legacy record behind a luxor one with an unknown schema',
      luxor: state('x', 3),
      tenki: state('old'),
      want: undefined,
    },
    {
      name: 'no legacy record behind an unreadable luxor one',
      luxor: '{',
      tenki: state('old'),
      want: undefined,
    },
    { name: 'no record', luxor: undefined, tenki: undefined, want: undefined },
    {
      name: 'no record with an old schema',
      luxor: undefined,
      tenki: state('x', 1),
      want: undefined,
    },
  ])('reads $name', async ({ luxor, tenki, want }) => {
    if (luxor) writeFileSync(file('luxor'), luxor);
    if (tenki) writeFileSync(file('tenki'), tenki);
    const { readPreparedState } = await import('../src/prepared-state.js');
    expect(readPreparedState().base?.snapshotId).toBe(want);
  });

  it('writes the luxor record and leaves the legacy one alone', async () => {
    writeFileSync(file('tenki'), state('old'));
    const { updatePreparedState } = await import('../src/prepared-state.js');
    updatePreparedState((s) => {
      s.base = { snapshotId: 'new', createdAt: '2026-01-02T00:00:00Z' };
    });
    expect(JSON.parse(readFileSync(file('luxor'), 'utf8')).base.snapshotId).toBe('new');
    expect(readFileSync(file('tenki'), 'utf8')).toBe(state('old'));
  });
});

describe('checkpoints', () => {
  async function setup(savedUnder: string) {
    const sdk = await import('@madarco/agentbox-provider-sdk');
    const { providerModules } = await import('../src/index.js');
    const root = join(home, 'proj');
    mkdirSync(root);
    await sdk.writeCloudCheckpointManifest(root, savedUnder, 'warm', {
      snapshotName: 'snap-1',
      sourceBoxId: 'b1',
      sourceBoxName: 'box',
      baseProvider: savedUnder,
    });
    const find = async (name: string) =>
      (await sdk.resolveCloudCheckpoint(root, name, 'warm'))?.manifest.snapshotName;
    const provider = (name: string) =>
      providerModules.find((m) => m.provider.name === name)!.provider;
    return { root, find, provider };
  }

  it.each([
    ['tenki', 'luxor'],
    ['luxor', 'tenki'],
  ])('one saved under %s restores under %s', async (from, to) => {
    const { root, find, provider } = await setup(from);
    await provider(to).create({ projectRoot: root, checkpointRef: 'warm' } as never);
    expect(await find(to)).toBe('snap-1');
    expect(create).toHaveBeenCalledOnce();
  });

  it('an unknown ref is left for AgentBox to report', async () => {
    const { root, provider } = await setup('tenki');
    await provider('luxor').create({ projectRoot: root, checkpointRef: 'nope' } as never);
    expect(create).toHaveBeenCalledOnce();
  });

  it('removing a shared one deletes the snapshot once and drops both records', async () => {
    const { root, find, provider } = await setup('tenki');
    await provider('luxor').create({ projectRoot: root, checkpointRef: 'warm' } as never);
    await provider('luxor').checkpoint!.remove(root, 'warm');
    expect(deleteSnapshot).toHaveBeenCalledExactlyOnceWith('snap-1');
    expect([await find('luxor'), await find('tenki')]).toEqual([undefined, undefined]);
  });
});
