export type ArtifactValue =
  | string
  | number
  | boolean
  | null
  | string[]
  | Record<string, unknown>;

const MAX_VALUE_CHARS = 200;

function formatArtifactValue(value: ArtifactValue): string {
  const raw = JSON.stringify(value);
  if (raw.length <= MAX_VALUE_CHARS) return raw;
  return `${raw.slice(0, MAX_VALUE_CHARS - 3)}...`;
}

function asString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value : undefined;
}

/**
 * Per-job working memory for tool outputs that subsequent steps should reuse
 * (Notion page ids/urls, fetched URLs, scheduled task ids, tracker ids).
 */
export class ArtifactBag {
  private readonly values = new Map<string, ArtifactValue>();

  set(key: string, value: ArtifactValue): void {
    this.values.set(key, value);
  }

  get<T extends ArtifactValue = ArtifactValue>(key: string): T | undefined {
    return this.values.get(key) as T | undefined;
  }

  entries(): Array<{ key: string; value: ArtifactValue }> {
    return [...this.values.entries()].map(([key, value]) => ({ key, value }));
  }

  clear(): void {
    this.values.clear();
  }

  private setIfString(key: string, value: unknown): void {
    const str = asString(value);
    if (str) this.set(key, str);
  }

  /** Best-effort extract of reusable ids/urls from a successful tool result. */
  ingestToolResult(toolName: string, result: unknown): void {
    if (!result || typeof result !== "object") return;
    const obj = result as Record<string, unknown>;
    if (obj.ok === false) return;

    if (toolName === "notion_search" && Array.isArray(obj.results)) {
      const first = obj.results[0] as Record<string, unknown> | undefined;
      this.setIfString("notion.lastSearchId", first?.id);
      this.setIfString("notion.lastSearchUrl", first?.url);
      this.setIfString("notion.lastSearchTitle", first?.title);
      this.set("notion.searchCount", obj.results.length);
      return;
    }

    if (
      toolName === "notion_read_page" ||
      toolName === "notion_write_page" ||
      toolName === "notion_update_page" ||
      toolName === "notion_create_page"
    ) {
      this.setIfString("notion.pageId", obj.id);
      this.setIfString("notion.pageUrl", obj.url);
      this.setIfString("notion.pageTitle", obj.title);
      return;
    }

    if (toolName === "webfetch") {
      this.setIfString("web.lastFetchedUrl", obj.url);
      this.setIfString("web.lastFetchedTitle", obj.title);
      return;
    }

    if (toolName === "websearch" && Array.isArray(obj.results)) {
      const urls = obj.results
        .map((r) => (r && typeof r === "object" ? asString((r as Record<string, unknown>).url) : undefined))
        .filter((u): u is string => Boolean(u))
        .slice(0, 3);
      if (urls.length > 0) this.set("web.lastSearchUrls", urls);
      return;
    }

    if (toolName === "schedule_task") {
      const task = obj.task as Record<string, unknown> | undefined;
      this.setIfString("schedule.lastTaskId", task?.id ?? obj.id);
      this.setIfString("schedule.lastRunAt", task?.runAt ?? obj.runAt);
      return;
    }

    if (toolName === "create_anime_tracker" || toolName === "update_anime_tracker") {
      const tracker = obj.tracker as Record<string, unknown> | undefined;
      this.setIfString("anime.lastTrackerId", tracker?.id);
      this.setIfString("anime.lastTitle", tracker?.title);
    }
  }

  toPromptBlock(): string {
    const entries = this.entries();
    if (entries.length === 0) return "";
    const lines = entries.map(
      ({ key, value }) => `- ${key}: ${formatArtifactValue(value)}`,
    );
    return [
      "# Working memory (artifacts from this run)",
      "Reuse these ids/urls. Prefer updating an existing Notion page id over creating a new page.",
      ...lines,
    ].join("\n");
  }
}
