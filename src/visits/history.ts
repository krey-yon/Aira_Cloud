import { createHmac } from "node:crypto";
import type { Database } from "bun:sqlite";
import { config } from "../config";
import { createSingleton, openSqlite } from "../persist/sqlite";

export type VisitSummary = {
  visitNumber: number;
  /** Previous visit timestamps, newest first. */
  previousVisits: number[];
};

export type VisitTracker = {
  /** Stable keyed hash; raw IPs are never stored. */
  hash(ip: string): string;
  record(input: { site: string; visitor: string; at: number }): VisitSummary;
};

const MAX_PREVIOUS = 5;

type CountRow = { n: number };
type VisitRow = { visited_at: number };

export function createVisitTracker(dbPath: string, secret: string): VisitTracker {
  const db: Database = openSqlite(dbPath);
  db.exec(`
    CREATE TABLE IF NOT EXISTS visit_history (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      site TEXT NOT NULL,
      visitor TEXT NOT NULL,
      visited_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_visit_history_visitor
      ON visit_history(site, visitor, visited_at DESC);
  `);
  const previousStmt = db.query<VisitRow, [string, string, number]>(
    `SELECT visited_at FROM visit_history
     WHERE site = ? AND visitor = ?
     ORDER BY visited_at DESC, id DESC
     LIMIT ?`,
  );
  const countStmt = db.query<CountRow, [string, string]>(
    "SELECT COUNT(*) AS n FROM visit_history WHERE site = ? AND visitor = ?",
  );
  const insertStmt = db.query<null, [string, string, number]>(
    "INSERT INTO visit_history (site, visitor, visited_at) VALUES (?, ?, ?)",
  );
  const record = db.transaction((input: { site: string; visitor: string; at: number }) => {
    const previousVisits = previousStmt
      .all(input.site, input.visitor, MAX_PREVIOUS)
      .map(row => row.visited_at);
    const count = countStmt.get(input.site, input.visitor)?.n ?? 0;
    insertStmt.run(input.site, input.visitor, input.at);
    return { visitNumber: count + 1, previousVisits };
  });

  return {
    hash(ip: string) {
      return createHmac("sha256", secret).update(ip).digest("hex");
    },
    record(input) {
      return record(input);
    },
  };
}

const singleton = createSingleton(() =>
  createVisitTracker(config.visitDbPath, config.visitHashSecret),
);

export function getVisitTracker(): VisitTracker {
  return singleton.get();
}
