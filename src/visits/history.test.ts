import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createVisitTracker } from "./history";

test("counts revisits per site and returns previous timestamps newest first", async () => {
  const dir = await mkdtemp(join(tmpdir(), "aira-visits-"));
  try {
    const path = join(dir, "visits.sqlite");
    const tracker = createVisitTracker(path, "secret");
    const key = tracker.hash("81.2.69.142");
    expect(tracker.hash("81.2.69.142")).toBe(key);
    expect(tracker.hash("81.2.69.143")).not.toBe(key);
    expect(key).not.toContain("81.2.69.142");

    expect(tracker.record({ site: "example.com", visitor: key, at: 1000 }))
      .toEqual({ visitNumber: 1, previousVisits: [] });
    expect(tracker.record({ site: "example.com", visitor: key, at: 5000 }))
      .toEqual({ visitNumber: 2, previousVisits: [1000] });
    expect(tracker.record({ site: "example.com", visitor: key, at: 9000 }))
      .toEqual({ visitNumber: 3, previousVisits: [5000, 1000] });
    expect(tracker.record({ site: "other.example", visitor: key, at: 10000 }))
      .toEqual({ visitNumber: 1, previousVisits: [] });

    const reopened = createVisitTracker(path, "secret");
    expect(reopened.record({ site: "example.com", visitor: key, at: 12000 }))
      .toEqual({ visitNumber: 4, previousVisits: [9000, 5000, 1000] });
  } finally {
    await rm(dir, { recursive: true });
  }
});

test("retains only the five most recent previous visits", async () => {
  const tracker = createVisitTracker(":memory:", "secret");
  const key = tracker.hash("81.2.69.142");
  for (let i = 1; i <= 7; i++) {
    tracker.record({ site: "example.com", visitor: key, at: i * 1000 });
  }
  const summary = tracker.record({ site: "example.com", visitor: key, at: 8000 });
  expect(summary.visitNumber).toBe(8);
  expect(summary.previousVisits).toEqual([7000, 6000, 5000, 4000, 3000]);
});
