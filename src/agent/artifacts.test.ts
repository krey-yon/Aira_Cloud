import { describe, expect, test } from "bun:test";
import { ArtifactBag } from "./artifacts";

describe("ArtifactBag", () => {
  test("ingests notion search and write results", () => {
    const bag = new ArtifactBag();
    bag.ingestToolResult("notion_search", {
      ok: true,
      results: [{ id: "page_1", url: "https://notion.so/page_1", title: "watch later" }],
    });
    expect(bag.get("notion.lastSearchId")).toBe("page_1");
    bag.ingestToolResult("notion_write_page", {
      ok: true,
      id: "page_1",
      url: "https://notion.so/page_1",
    });
    expect(bag.get("notion.pageId")).toBe("page_1");
    expect(bag.toPromptBlock()).toContain("page_1");
    bag.clear();
    expect(bag.entries()).toHaveLength(0);
  });

  test("ingests web, scheduler, and anime tracker artifacts while ignoring failures", () => {
    const bag = new ArtifactBag();
    bag.ingestToolResult("webfetch", {
      ok: false,
      url: "https://ignored.example.com",
    });
    expect(bag.entries()).toHaveLength(0);

    bag.ingestToolResult("webfetch", {
      ok: true,
      url: "https://example.com/article",
      title: "Example Article",
    });
    bag.ingestToolResult("websearch", {
      ok: true,
      results: [
        { url: "https://a.example.com" },
        { url: "https://b.example.com" },
        { url: "https://c.example.com" },
        { url: "https://d.example.com" },
      ],
    });
    bag.ingestToolResult("schedule_task", {
      ok: true,
      task: { id: "task_123", runAt: "2026-12-02T10:00:00Z" },
    });
    bag.ingestToolResult("create_anime_tracker", {
      ok: true,
      tracker: { id: "anime_abc", title: "Solo Leveling" },
    });

    expect(bag.get("web.lastFetchedUrl")).toBe("https://example.com/article");
    expect(bag.get("web.lastSearchUrls")).toEqual([
      "https://a.example.com",
      "https://b.example.com",
      "https://c.example.com",
    ]);
    expect(bag.get("schedule.lastTaskId")).toBe("task_123");
    expect(bag.get("anime.lastTrackerId")).toBe("anime_abc");

    const block = bag.toPromptBlock();
    expect(block).toContain("Working memory");
    expect(block).toContain("task_123");
    expect(block).toContain("anime_abc");
  });

  test("truncates oversized artifact values in prompt block", () => {
    const bag = new ArtifactBag();
    bag.set("web.lastFetchedTitle", "x".repeat(400));
    const block = bag.toPromptBlock();
    expect(block.length).toBeLessThan(360);
    expect(block).toContain("...");
  });
});
