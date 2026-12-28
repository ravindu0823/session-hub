import { Database } from "bun:sqlite";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { RETENTION_MS } from "../../src/config";
import { sqliteWarnedState, type WarnedState } from "../../src/listcheck/state";
import type { Repeat } from "../../src/status/repeats";

let dir: string;
let path: string;
const open: WarnedState[] = [];
function state(): WarnedState {
  const s = sqliteWarnedState(path);
  open.push(s);
  return s;
}
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "hub-warned-"));
  path = join(dir, "l", "warned.db");
});
afterEach(() => {
  for (const s of open.splice(0)) s.close();
  rmSync(dir, { recursive: true, force: true });
});

const MIN = 60_000;
const r: Repeat = {
  id: "AB-Q1",
  ts: "2026-01-01T10:00:00.000Z",
  tab: "dev",
  words: "AB-Q1 yes",
  via: "id",
  number: null,
  asked: false,
};

describe("takeDue", () => {
  test("once per answer, again after 60 minutes, at once for a newer answer", () => {
    const s = state();
    expect(s.takeDue("s1", "Stop", [r], 0, 10)).toEqual([r]);
    expect(s.takeDue("s1", "Stop", [r], 59 * MIN, 10)).toEqual([]);
    expect(s.takeDue("s2", "Stop", [r], 59 * MIN, 10)).toEqual([r]);
    expect(s.takeDue("s1", "Stop", [r], 60 * MIN, 10)).toEqual([r]);
    const newer = { ...r, ts: "2026-01-01T10:30:00.000Z" };
    expect(s.takeDue("s1", "Stop", [newer], 61 * MIN, 10)).toEqual([newer]);
  });

  test("each event keeps its own time", () => {
    const s = state();
    expect(s.takeDue("s1", "UserPromptSubmit", [r], 0, 10)).toEqual([r]);
    expect(s.takeDue("s1", "Stop", [r], MIN, 10)).toEqual([r]);
    expect(s.takeDue("s1", "Stop", [r], 2 * MIN, 10)).toEqual([]);
  });

  test("items past the limit stay due", () => {
    const s = state();
    const other = { ...r, id: "AB-Q2" };
    expect(s.takeDue("s1", "Stop", [r, other], 0, 1)).toEqual([r, other]);
    expect(s.takeDue("s1", "Stop", [r, other], MIN, 1)).toEqual([other]);
  });

  test("a later process still knows what was warned", () => {
    state().takeDue("s1", "Stop", [r], 0, 10);
    expect(state().takeDue("s1", "Stop", [r], MIN, 10)).toEqual([]);
  });

  test("a clock set back does not silence a warning", () => {
    const s = state();
    s.takeDue("s1", "Stop", [r], 600 * MIN, 10);
    expect(s.takeDue("s1", "Stop", [r], 0, 10)).toEqual([r]);
  });

  test("rows older than the retention window are dropped", () => {
    const s = state();
    s.takeDue("s1", "Stop", [r], 0, 10);
    s.takeDue("s2", "Stop", [r], RETENTION_MS + 1, 10);
    const db = new Database(path, { readonly: true });
    const n = db.query("SELECT count(*) AS n FROM warned").get() as { n: number };
    db.close();
    expect(n.n).toBe(1);
  });

  test("the owner's words are never stored", () => {
    const s = state();
    s.takeDue("s1", "Stop", [{ ...r, words: "AB-Q1 private words" }], 0, 10);
    s.close();
    open.splice(0);
    expect(readFileSync(path).includes("private words")).toBe(false);
  });

  test("a session id with other characters is refused", () => {
    expect(() => state().takeDue("s1;x", "Stop", [r], 0, 10)).toThrow("bad session id");
  });

  test("a file from a newer build is refused", () => {
    state();
    const db = new Database(path);
    db.run("PRAGMA user_version = 99");
    db.close();
    expect(() => sqliteWarnedState(path)).toThrow("newer than this build");
  });

  test("two hooks at the same moment: only one of them warns", () => {
    const first = state();
    const second = state();
    expect(first.takeDue("s1", "Stop", [r], 1_000, 10)).toHaveLength(1);
    expect(second.takeDue("s1", "Stop", [r], 1_000, 10)).toEqual([]);
  });
});
