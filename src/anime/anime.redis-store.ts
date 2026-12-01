import { RedisClient } from "bun";

import { config } from "../config";
import { RETRY_AFTER_MS } from "./anime.schedule";
import {
  applyTrackerPatch,
  buildNewTracker,
  type AnimeStoreApi,
  type AnimeTracker,
  type AnimeTrackerInput,
  type AnimeTrackerPatch,
  type AnimeTrackerStatus,
} from "./anime.store";

const KEY_PREFIX = "anime:";
const INDEX_KEY = "anime:index";
const INDEX_CAP = 500;

const PUSH_INDEX_LUA = `
local raw = redis.call('GET', KEYS[1])
local ids = {}
if raw then
  local ok, decoded = pcall(cjson.decode, raw)
  if not ok or type(decoded) ~= 'table' then
    return redis.error_reply('corrupt anime index')
  end
  ids = decoded
end
local newId = ARGV[1]
local cap = tonumber(ARGV[2]) or 500
local out = {newId}
for i = 1, #ids do
  if ids[i] ~= newId then
    out[#out + 1] = ids[i]
  end
  if #out >= cap then
    break
  end
end
redis.call('SET', KEYS[1], cjson.encode(out))
return #out
`.trim();

const REMOVE_INDEX_LUA = `
local raw = redis.call('GET', KEYS[1])
if not raw then
  return 0
end
local ok, decoded = pcall(cjson.decode, raw)
if not ok or type(decoded) ~= 'table' then
  return redis.error_reply('corrupt anime index')
end
local target = ARGV[1]
local out = {}
for i = 1, #decoded do
  if decoded[i] ~= target then
    out[#out + 1] = decoded[i]
  end
end
redis.call('SET', KEYS[1], cjson.encode(out))
return #out
`.trim();

export type RedisLike = {
  get(key: string): Promise<string | null>;
  set(key: string, value: string): Promise<unknown>;
  del(...keys: string[]): Promise<number>;
  mget(...keys: string[]): Promise<(string | null)[]>;
  send(command: string, args: string[]): Promise<unknown>;
};

function trackerKey(id: string) {
  return `${KEY_PREFIX}${id}`;
}

function parseTrackerJson(raw: string | null): AnimeTracker | undefined {
  if (!raw) return undefined;
  try {
    return JSON.parse(raw) as AnimeTracker;
  } catch {
    return undefined;
  }
}

/** Redis-backed primary store for weekly anime and manhwa release trackers. */
export class RedisAnimeStore implements AnimeStoreApi {
  private client: RedisLike | null = null;

  constructor(client?: RedisLike) {
    if (client) {
      this.client = client;
    }
  }

  private redis(): RedisLike {
    if (!this.client) {
      this.client = config.redisUrl
        ? new RedisClient(config.redisUrl)
        : new RedisClient();
    }
    return this.client;
  }

  private async readIndex(): Promise<string[]> {
    const raw = await this.redis().get(INDEX_KEY);
    if (!raw) return [];
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch (err) {
      throw new Error(
        `Corrupt anime index: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
    if (!Array.isArray(parsed)) {
      throw new Error("Corrupt anime index: not an array");
    }
    return parsed.filter((id): id is string => typeof id === "string");
  }

  private async pushIndex(id: string) {
    await this.redis().send("EVAL", [
      PUSH_INDEX_LUA,
      "1",
      INDEX_KEY,
      id,
      String(INDEX_CAP),
    ]);
  }

  private async removeIndex(id: string) {
    await this.redis().send("EVAL", [REMOVE_INDEX_LUA, "1", INDEX_KEY, id]);
  }

  private async saveTracker(tracker: AnimeTracker) {
    await this.redis().set(trackerKey(tracker.id), JSON.stringify(tracker));
  }

  private async loadAll(): Promise<AnimeTracker[]> {
    const ids = await this.readIndex();
    if (ids.length === 0) return [];
    const values = await this.redis().mget(...ids.map(trackerKey));
    const trackers: AnimeTracker[] = [];
    for (const raw of values) {
      const tracker = parseTrackerJson(raw);
      if (tracker) trackers.push(tracker);
    }
    return trackers;
  }

  async create(input: AnimeTrackerInput): Promise<AnimeTracker> {
    const record = buildNewTracker(input);
    await this.saveTracker(record);
    await this.pushIndex(record.id);
    return record;
  }

  async get(id: string): Promise<AnimeTracker | undefined> {
    const raw = await this.redis().get(trackerKey(id));
    return parseTrackerJson(raw);
  }

  async list(opts?: {
    status?: AnimeTrackerStatus;
    clientId?: string;
    limit?: number;
  }): Promise<AnimeTracker[]> {
    const limit = Math.min(Math.max(opts?.limit ?? 50, 1), 200);
    const all = await this.loadAll();
    const filtered = all.filter((tracker) => {
      if (opts?.status && tracker.status !== opts.status) return false;
      if (opts?.clientId && tracker.clientId !== opts.clientId) return false;
      return true;
    });
    filtered.sort((a, b) => a.nextReleaseAt - b.nextReleaseAt);
    return filtered.slice(0, limit);
  }

  async due(now = Date.now()): Promise<AnimeTracker[]> {
    const retryCutoff = now - RETRY_AFTER_MS;
    const all = await this.loadAll();
    const dueTrackers = all.filter(
      (tracker) =>
        tracker.status === "active" &&
        tracker.nextReleaseAt <= now &&
        (tracker.lastError == null ||
          tracker.lastAttemptAt == null ||
          tracker.lastAttemptAt <= retryCutoff),
    );
    dueTrackers.sort((a, b) => a.nextReleaseAt - b.nextReleaseAt);
    return dueTrackers.slice(0, 20);
  }

  async update(
    id: string,
    patch: AnimeTrackerPatch,
  ): Promise<AnimeTracker | undefined> {
    const current = await this.get(id);
    if (!current) return undefined;
    const next = applyTrackerPatch(current, patch);
    await this.saveTracker(next);
    return next;
  }

  async delete(id: string): Promise<boolean> {
    const deleted = await this.redis().del(trackerKey(id));
    await this.removeIndex(id);
    return deleted > 0;
  }
}
