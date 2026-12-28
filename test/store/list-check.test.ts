import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type MessageRow, Store } from "../../src/store/db";

let dir: string;
let store: Store;

function add(sessionId: string, rows: [MessageRow["role"], string, string, string?][]): void {
  store.addMessages(
    sessionId,
    rows.map(([role, ts, text, fromName], i) => ({
      uuid: `${sessionId}-${i}`,
      sessionId,
      ts,
      role,
      fromName: fromName ?? null,
      text,
    })),
  );
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "hub-list-"));
  store = Store.open(join(dir, "hub.db"));
  for (const [sessionId, name] of [
    ["s-lead", "lead"],
    ["s-dev", "dev"],
  ] as const) {
    store.upsertSession({
      sessionId,
      name,
      profile: "work",
      cwd: "C:/x",
      pid: 1,
      kind: "interactive",
      status: "idle",
      startedAt: 1,
      updatedAt: 1,
      endedAt: null,
      transcriptPath: `${sessionId}.jsonl`,
      permissionMode: null,
    });
  }
});
afterEach(() => {
  store.close();
  rmSync(dir, { recursive: true, force: true });
});

describe("ownerLines", () => {
  test("the owner's and the relay's messages only, newest first, with the tab", () => {
    add("s-dev", [
      ["owner", "2025-12-24T10:00:00.000Z", "old"],
      ["owner", "2026-01-01T10:00:00.000Z", "AB-Q1 yes"],
      ["peer", "2026-01-01T11:00:00.000Z", "Answers:\nAB-Q2: no", "session-hub-relay"],
      ["peer", "2026-01-01T12:00:00.000Z", "AB-Q3 yes", "other"],
      ["assistant", "2026-01-01T12:00:00.000Z", "AB-Q4 yes"],
    ]);
    add("s-lead", [["owner", "2026-01-01T10:30:00.000Z", "AB-Q5 yes"]]);
    expect(store.ownerLines("2025-12-25T00:00:00.000Z")).toEqual([
      { ts: "2026-01-01T11:00:00.000Z", tab: "dev", text: "Answers:\nAB-Q2: no", first: false },
      { ts: "2026-01-01T10:30:00.000Z", tab: "lead", text: "AB-Q5 yes", first: true },
      { ts: "2026-01-01T10:00:00.000Z", tab: "dev", text: "AB-Q1 yes", first: false },
    ]);
  });
});

describe("recentReplies", () => {
  test("this session's replies only, newest first, limited", () => {
    add("s-lead", [
      ["assistant", "2026-01-01T10:00:00.000Z", "first"],
      ["assistant", "2026-01-01T11:00:00.000Z", "second"],
      ["owner", "2026-01-01T11:30:00.000Z", "mine"],
      ["assistant", "2026-01-01T12:00:00.000Z", "third"],
    ]);
    add("s-dev", [["assistant", "2026-01-01T13:00:00.000Z", "elsewhere"]]);
    expect(store.recentReplies("s-lead", 2)).toEqual(["third", "second"]);
  });
});
