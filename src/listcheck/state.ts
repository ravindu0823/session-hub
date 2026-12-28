import { Database } from "bun:sqlite";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { RETENTION_MS } from "../config.ts";
import type { Repeat } from "../status/repeats.ts";

/** The hook events `hub list-check` serves. */
export type ListEvent = "UserPromptSubmit" | "Stop";

/** What `hub list-check` keeps between runs: which answers it has warned a session about, and when. */
export interface WarnedState {
  /**
   * The items to warn this session about now; the first `limit` are recorded as warned, the rest
   * stay due. The same answer is due again after REPEAT_AFTER_MS, a newer answer at once. Each
   * event keeps its own time: a warning before a reply never silences the check of that reply.
   */
  takeDue(
    sessionId: string,
    event: ListEvent,
    items: readonly Repeat[],
    now: number,
    limit: number,
  ): Repeat[];
  close(): void;
}

const REPEAT_AFTER_MS = 60 * 60_000;

/** `PRAGMA user_version` of warned.db; raise it with any change to the table below. */
const SCHEMA_VERSION = 1;
/** IDs and times only, never message text. */
const SCHEMA = `
CREATE TABLE IF NOT EXISTS warned (
  session_id TEXT NOT NULL,
  event TEXT NOT NULL,
  id TEXT NOT NULL,
  answer_ts TEXT NOT NULL,
  warned_at INTEGER NOT NULL,
  PRIMARY KEY (session_id, event, id, answer_ts)
);`;

/** Session ids as Claude Code writes them; anything else is refused. */
const SESSION_RE = /^[A-Za-z0-9-]{1,100}$/;

/** The state in one SQLite file (its own, never hub.db), created on first use. */
export function sqliteWarnedState(path: string): WarnedState {
  mkdirSync(dirname(path), { recursive: true });
  const db = new Database(path, { create: true, readwrite: true, strict: true });
  try {
    db.run("PRAGMA busy_timeout = 2000");
    db.run("PRAGMA journal_mode = WAL");
    const v = (db.query("PRAGMA user_version").get() as { user_version: number }).user_version;
    if (v > SCHEMA_VERSION) throw new Error(`warned.db version ${v} is newer than this build`);
    db.run(SCHEMA);
    if (v < SCHEMA_VERSION) db.run(`PRAGMA user_version = ${SCHEMA_VERSION}`);
  } catch (e) {
    db.close();
    throw e;
  }
  return {
    takeDue: db.transaction(
      (
        s: string,
        event: ListEvent,
        items: readonly Repeat[],
        now: number,
        limit: number,
      ): Repeat[] => {
        if (!SESSION_RE.test(s)) throw new Error("bad session id");
        db.query("DELETE FROM warned WHERE warned_at < ?").run(now - RETENTION_MS);
        const last = db.query(
          "SELECT warned_at AS at FROM warned WHERE session_id = ? AND event = ? AND id = ? AND answer_ts = ?",
        );
        const due = items.filter((r) => {
          const row = last.get(s, event, r.id, r.ts) as { at: number } | null;
          // A time in the future means the clock was set back: warn again.
          return row === null || row.at > now || now - row.at >= REPEAT_AFTER_MS;
        });
        const save = db.query(
          `INSERT INTO warned (session_id, event, id, answer_ts, warned_at) VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(session_id, event, id, answer_ts) DO UPDATE SET warned_at = excluded.warned_at`,
        );
        for (const r of due.slice(0, limit)) save.run(s, event, r.id, r.ts, now);
        return due;
      },
    ).immediate,
    close: () => db.close(),
  };
}
