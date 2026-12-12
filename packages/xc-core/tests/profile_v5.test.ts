import { describe, expect, it } from 'vitest';
import {
  DEFAULT_QUADRUPED_ID,
  KEY_STORE_V4,
  KEY_STORE_V4_BACKUP,
  KEY_STORE_V5,
  MemoryProfileStorage,
  ProfileRepository,
  armPreset,
  customPreset,
  quadrupedPreset,
  type ProfileStore,
} from '../src/index.js';

describe('ProfileRepository v5 & v4->v5 migration', () => {
  it('creates default quadruped + arm presets when storage is empty', () => {
    const storage = new MemoryProfileStorage();
    const repo = new ProfileRepository(storage);
    const store = repo.load();

    expect(store.schemaVersion).toBe(5);
    expect(store.activeProfileId).toBe(DEFAULT_QUADRUPED_ID);
    expect(store.profiles.map((p) => p.id)).toEqual(['preset-quadruped', 'preset-arm']);
    expect(storage.get(KEY_STORE_V5)).toBeTruthy();
  });

  it('migrates v4 store to v5 with backup and removes legacy v4 key', () => {
    const q = quadrupedPreset();
    // Simulate a v4 profile lacking v5-specific fields (foxglove, telemetry, video, lcm, controlLink)
    const v4Profile: Record<string, unknown> = {
      id: q.id,
      name: 'Legacy Quad',
      type: q.type,
      ros: q.ros,
      extensions: q.extensions,
      mappings: q.mappings,
      workbench: {
        ...q.workbench,
        robotId: 'legacy-robot-4',
      },
    };
    const v4Raw = JSON.stringify({
      schemaVersion: 4,
      activeProfileId: q.id,
      profiles: [v4Profile],
    });

    const storage = new MemoryProfileStorage({ [KEY_STORE_V4]: v4Raw });
    const repo = new ProfileRepository(storage);
    const migrated = repo.load();

    expect(migrated.schemaVersion).toBe(5);
    expect(migrated.profiles[0]!.name).toBe('Legacy Quad');
    expect(migrated.profiles[0]!.workbench.robotId).toBe('legacy-robot-4');
    expect(migrated.profiles[0]!.foxglove.url).toMatch(/^wss?:\/\//);
    expect(storage.get(KEY_STORE_V4_BACKUP)).toBe(v4Raw);
    expect(storage.get(KEY_STORE_V4)).toBeNull();
    expect(storage.get(KEY_STORE_V5)).toBeTruthy();
  });

  it('rejects future schemaVersion > 5 without overwriting stored data', () => {
    const futureRaw = JSON.stringify({
      schemaVersion: 99,
      activeProfileId: 'x',
      profiles: [],
    });
    const storage = new MemoryProfileStorage({ [KEY_STORE_V5]: futureRaw });
    const repo = new ProfileRepository(storage);

    expect(() => repo.load()).toThrow(/Unsupported future profile schema/);
    expect(storage.get(KEY_STORE_V5)).toBe(futureRaw);
  });

  it('recursively rejects forbidden secret keys (bearerToken, bearer_token, authorization, token)', () => {
    const q = quadrupedPreset();
    const repo = new ProfileRepository(new MemoryProfileStorage());

    for (const badKey of ['bearerToken', 'bearer_token', 'Authorization', 'token']) {
      const badProfile = {
        ...q,
        video: {
          ...q.video,
          [badKey]: 'do-not-persist',
        },
      };
      const json = JSON.stringify({
        schemaVersion: 5,
        activeProfileId: q.id,
        profiles: [badProfile],
      });
      expect(() => repo.importJson(json)).toThrow(/Tokens cannot be stored/);
    }
  });

  it('supports create, upsert, setActive, delete, and rejects duplicate telemetry topics', () => {
    const repo = new ProfileRepository(new MemoryProfileStorage());
    const custom = repo.create('My Custom', 'CUSTOM');
    expect(custom.type).toBe('CUSTOM');
    expect(custom.name).toBe('My Custom');

    repo.upsert(custom, true);
    expect(repo.activeProfile().id).toBe(custom.id);

    const a = armPreset();
    repo.setActive(a.id);
    expect(repo.activeProfile().id).toBe(a.id);

    expect(repo.delete(custom.id)).toBe(true);
    // Cannot delete the last remaining profile
    expect(repo.delete('preset-quadruped')).toBe(true);
    expect(repo.delete('preset-arm')).toBe(false);

    const dupStore: ProfileStore = {
      schemaVersion: 5,
      activeProfileId: 'preset-custom',
      profiles: [
        {
          ...customPreset(),
          workbench: {
            ...customPreset().workbench,
            batteryTopic: '/odom', // collides with odometryTopic!
          },
        },
      ],
    };
    expect(() => repo.save(dupStore)).toThrow(/遥测主题不能重复/);
  });
});
