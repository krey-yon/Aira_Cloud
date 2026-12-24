import { config } from "../config";
import { RedisAnimeStore } from "./anime.redis-store";
import {
  AnimeValidationError,
  SqliteAnimeStore,
  type AnimeStoreApi,
  type AnimeTracker,
  type AnimeTrackerInput,
  type AnimeTrackerPatch,
  type AnimeTrackerStatus,
} from "./anime.store";

/**
 * Redis primary with sticky SQLite fallback. The first Redis failure pins the
 * fallback for process lifetime: no per-request flapping, no dual-store
 * split-brain on writes. Trackers written during an outage stay in SQLite.
 */
export class ResilientAnimeStore implements AnimeStoreApi {
  private fallback: AnimeStoreApi | null = null;
  private pinned = false;

  constructor(
    private readonly primary: AnimeStoreApi = new RedisAnimeStore(),
    fallback?: AnimeStoreApi,
  ) {
    if (fallback) {
      this.fallback = fallback;
    }
  }

  private store(): AnimeStoreApi {
    if (this.pinned) return this.fallback!;
    return this.primary;
  }

  private pin(err: unknown): AnimeStoreApi {
    if (!this.pinned) {
      console.error(
        "[anime] redis unavailable, pinned to sqlite fallback",
        err instanceof Error ? err.message : err,
      );
      if (!this.fallback) {
        this.fallback = new SqliteAnimeStore(config.animeDbPath);
      }
      this.pinned = true;
    }
    return this.fallback!;
  }

  private async run<T>(fn: (store: AnimeStoreApi) => Promise<T>): Promise<T> {
    try {
      return await fn(this.store());
    } catch (err) {
      if (err instanceof AnimeValidationError) throw err;
      return fn(this.pin(err));
    }
  }

  create(input: AnimeTrackerInput): Promise<AnimeTracker> {
    return this.run((s) => s.create(input));
  }

  get(id: string): Promise<AnimeTracker | undefined> {
    return this.run((s) => s.get(id));
  }

  list(opts?: {
    status?: AnimeTrackerStatus;
    clientId?: string;
    limit?: number;
  }): Promise<AnimeTracker[]> {
    return this.run((s) => s.list(opts));
  }

  due(now?: number): Promise<AnimeTracker[]> {
    return this.run((s) => s.due(now));
  }

  update(id: string, patch: AnimeTrackerPatch): Promise<AnimeTracker | undefined> {
    return this.run((s) => s.update(id, patch));
  }

  delete(id: string): Promise<boolean> {
    return this.run((s) => s.delete(id));
  }
}
