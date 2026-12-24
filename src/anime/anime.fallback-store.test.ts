import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { ResilientAnimeStore } from "./anime.fallback-store";
import { RedisAnimeStore, type RedisLike } from "./anime.redis-store";
import { RETRY_AFTER_MS } from "./anime.schedule";
import {
  AnimeValidationError,
  SqliteAnimeStore,
  type AnimeStoreApi,
  type AnimeTrackerInput,
} from "./anime.store";

const COVER = "https://cdn.example.com/cover.jpg";
const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

function trackerInput(overrides?: Partial<AnimeTrackerInput>): AnimeTrackerInput {
  return {
    title: "Solo Leveling",
    imageUrl: COVER,
    releaseAt: new Date(Date.now() - 1_000).toISOString(),
    kind: "manhwa",
    episode: 12,
    ...overrides,
  };
}

function failingStore(calls: { count: number }): AnimeStoreApi {
  const boom = async (): Promise<never> => {
    calls.count += 1;
    throw new Error("redis down");
  };
  return {
    create: () => boom(),
    get: () => boom(),
    list: () => boom(),
    due: () => boom(),
    update: () => boom(),
    delete: () => boom(),
  };
}

function fakeRedis(): { client: RedisLike; data: Map<string, string> } {
  const data = new Map<string, string>();
  const client: RedisLike = {
    async get(key) {
      return data.get(key) ?? null;
    },
    async set(key, value) {
      data.set(key, value);
      return "OK";
    },
    async del(...keys) {
      let count = 0;
      for (const k of keys) {
        if (data.delete(k)) count += 1;
      }
      return count;
    },
    async mget(...keys) {
      return keys.map((k) => data.get(k) ?? null);
    },
    async send(command, args) {
      if (command !== "EVAL") throw new Error(`Unsupported command ${command}`);
      const [script, _numKeys, indexKey, targetId, capRaw] = args;
      const raw = data.get(indexKey!);
      const ids = raw ? (JSON.parse(raw) as string[]) : [];
      if (script!.includes("tonumber(ARGV[2])")) {
        const cap = Number(capRaw) || 500;
        const out = [targetId!, ...ids.filter((id) => id !== targetId)].slice(0, cap);
        data.set(indexKey!, JSON.stringify(out));
        return out.length;
      }
      if (!raw) return 0;
      const out = ids.filter((id) => id !== targetId);
      data.set(indexKey!, JSON.stringify(out));
      return out.length;
    },
  };
  return { client, data };
}

test("falls back to sqlite when redis fails, then sticks to it", async () => {
  const dir = mkdtempSync(join(tmpdir(), "aira-anime-fallback-"));
  dirs.push(dir);
  const fallback = new SqliteAnimeStore(join(dir, "anime.sqlite"));
  const seeded = await fallback.create(trackerInput());

  const calls = { count: 0 };
  const store = new ResilientAnimeStore(failingStore(calls), fallback);

  const first = await store.list();
  expect(first.map((t) => t.id)).toEqual([seeded.id]);
  await store.list();
  expect(calls.count).toBe(1);
});

test("healthy primary passes through without touching fallback", async () => {
  const dir = mkdtempSync(join(tmpdir(), "aira-anime-fallback-"));
  dirs.push(dir);
  const primary = new SqliteAnimeStore(join(dir, "primary.sqlite"));
  const created = await primary.create(trackerInput());
  const fallback = new SqliteAnimeStore(join(dir, "fallback.sqlite"));

  const store = new ResilientAnimeStore(primary, fallback);
  expect((await store.list()).map((t) => t.id)).toEqual([created.id]);
  expect(await fallback.list()).toEqual([]);
});

test("validation errors bubble up without pinning fallback", async () => {
  const dir = mkdtempSync(join(tmpdir(), "aira-anime-fallback-"));
  dirs.push(dir);
  const { client } = fakeRedis();
  const primary = new RedisAnimeStore(client);
  const fallback = new SqliteAnimeStore(join(dir, "fallback.sqlite"));
  const store = new ResilientAnimeStore(primary, fallback);

  await expect(
    store.create(trackerInput({ imageUrl: "not-a-url" })),
  ).rejects.toBeInstanceOf(AnimeValidationError);

  const valid = await store.create(trackerInput());
  expect((await primary.list()).map((t) => t.id)).toEqual([valid.id]);
  expect(await fallback.list()).toEqual([]);
});

test("RedisAnimeStore supports create, get, list, due, update, and delete", async () => {
  const { client, data } = fakeRedis();
  const store = new RedisAnimeStore(client);

  const earlier = await store.create(
    trackerInput({
      title: "Solo Leveling",
      releaseAt: new Date(Date.now() - 10_000).toISOString(),
      clientId: "ext_1",
    }),
  );
  const later = await store.create(
    trackerInput({
      title: "Omniscient Reader",
      releaseAt: new Date(Date.now() + 3_600_000).toISOString(),
      clientId: "ext_2",
    }),
  );

  expect((await store.get(earlier.id))?.title).toBe("Solo Leveling");
  expect((await store.list()).map((t) => t.id)).toEqual([earlier.id, later.id]);
  expect((await store.list({ clientId: "ext_2" })).map((t) => t.id)).toEqual([
    later.id,
  ]);

  expect((await store.due()).map((t) => t.id)).toEqual([earlier.id]);

  const now = Date.now();
  await store.update(earlier.id, {
    lastError: "Resend 500",
    lastAttemptAt: now,
  });
  expect(await store.due(now)).toEqual([]);
  expect((await store.due(now + RETRY_AFTER_MS + 1)).map((t) => t.id)).toEqual([
    earlier.id,
  ]);

  const updated = await store.update(earlier.id, {
    status: "paused",
    episode: 13,
  });
  expect(updated?.status).toBe("paused");
  expect(updated?.episode).toBe(13);
  expect((await store.list({ status: "paused" })).map((t) => t.id)).toEqual([
    earlier.id,
  ]);

  expect(await store.delete(earlier.id)).toBe(true);
  expect(await store.delete(earlier.id)).toBe(false);
  expect(await store.get(earlier.id)).toBeUndefined();
  expect(JSON.parse(data.get("anime:index")!)).toEqual([later.id]);
});
