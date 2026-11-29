import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type MailCliDeps, runMailCli } from "../../src/mail/cli";
import { parseRolesConfig } from "../../src/mail/roles";
import { lastSessions, type SessionTrace } from "../../src/mail/sessions";
import { type SessionRow, Store } from "../../src/store/db";

const cfg = parseRolesConfig(
  JSON.stringify({
    roles: [
      { role: "web", profile: "claude", sessions: ["web", "web-*"], folder: "C:\\work\\web" },
      { role: "api", profile: "claude-personal" },
      { role: "docs" },
    ],
  }),
);

function trace(id: string, over: Partial<SessionTrace> = {}): SessionTrace {
  return {
    sessionId: id,
    name: id,
    profile: "claude",
    cwd: "C:\\work\\web",
    kind: "interactive",
    startedAt: 500,
    updatedAt: 1_000,
    endedAt: 2_000,
    ...over,
  };
}

const none = (role: string, folder: string | null = null) => ({
  role,
  live: false,
  sessionId: null,
  name: null,
  profile: null,
  cwd: null,
  endedAt: null,
  folder,
});

describe("lastSessions", () => {
  test("one line per role in roles.json, sorted, with nulls when the index has none", () => {
    expect(lastSessions(cfg, [])).toEqual([
      none("api"),
      none("docs"),
      none("web", "C:\\work\\web"),
    ]);
  });

  test("the most recently ended interactive session of each role", () => {
    const rows = [
      trace("s1", { name: "web", endedAt: 5_000 }),
      trace("s2", { name: "web-2", endedAt: 9_000, cwd: "C:\\work\\web2" }),
      trace("s3", { name: "web", endedAt: 12_000, kind: "background" }), // never resumed
      trace("s4", { name: "web", endedAt: 7_000, profile: "claude-personal" }), // other profile
      trace("s5", { name: "notarole", endedAt: 20_000 }),
    ];
    expect(lastSessions(cfg, rows).find((l) => l.role === "web")).toEqual({
      role: "web",
      live: false,
      sessionId: "s2",
      name: "web-2",
      profile: "claude",
      cwd: "C:\\work\\web2",
      endedAt: 9_000,
      folder: "C:\\work\\web",
    });
  });

  test("a role with any live session (any kind) is live and reports that session", () => {
    const rows = [
      trace("s1", { name: "web", endedAt: 50_000 }),
      trace("s2", { name: "web-bg", endedAt: null, kind: "background", updatedAt: 3_000 }),
      trace("s3", { name: "web-2", endedAt: null, updatedAt: 4_000 }),
    ];
    expect(lastSessions(cfg, rows).find((l) => l.role === "web")).toMatchObject({
      live: true,
      sessionId: "s3",
      endedAt: null,
    });
  });

  test("a live session that matches two roles keeps both live; ended ones are not resumed", () => {
    const two = parseRolesConfig(
      JSON.stringify({
        roles: [
          { role: "web", sessions: ["w*"] },
          { role: "wiki", sessions: ["wi*"] },
        ],
      }),
    );
    const live = lastSessions(two, [trace("s1", { name: "wiki-2", endedAt: null })]);
    expect(live.map((l) => [l.role, l.live])).toEqual([
      ["web", true],
      ["wiki", true],
    ]);
    const ended = lastSessions(two, [trace("s1", { name: "wiki-2" })]);
    expect(ended.map((l) => l.sessionId)).toEqual([null, null]);
  });

  test("ties on the end time go to the later start, then the last update, then the session id", () => {
    const rows = [
      trace("b", { name: "web", endedAt: 5_000, startedAt: 10, updatedAt: 1 }),
      trace("c", { name: "web", endedAt: 5_000, startedAt: 10, updatedAt: 2 }),
      trace("a", { name: "web", endedAt: 5_000, startedAt: 10, updatedAt: 2 }),
      trace("z", { name: "web", endedAt: 5_000, startedAt: 9, updatedAt: 99 }),
    ];
    expect(lastSessions(cfg, rows).find((l) => l.role === "web")?.sessionId).toBe("c");
  });
});

describe("hub sessions last", () => {
  let dir: string;
  let dbPath: string;
  let roles: string | null;
  const opened: Store[] = [];

  function row(id: string, over: Partial<SessionRow> = {}): SessionRow {
    return {
      sessionId: id,
      profile: "claude",
      name: id,
      cwd: "C:\\work\\web",
      pid: 1,
      kind: "interactive",
      status: "idle",
      startedAt: 1_000,
      updatedAt: 2_000,
      endedAt: null,
      transcriptPath: `C:/t/${id}.jsonl`,
      permissionMode: null,
      ...over,
    };
  }

  async function run(args: string[], over: Partial<MailCliDeps> = {}) {
    const out: string[] = [];
    const err: string[] = [];
    const code = await runMailCli("sessions", args, {
      openStore: () => Store.open(dbPath, { create: false }),
      readRoles: () => roles,
      env: {},
      now: () => 0,
      out: (l) => out.push(l),
      err: (l) => err.push(l),
      readInput: async () => {
        throw new Error("no input");
      },
      sleep: async () => {},
      exists: () => true,
      ...over,
    });
    return { code, out, err };
  }

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "hub-sessions-"));
    dbPath = join(dir, "hub.db");
    roles = JSON.stringify({
      roles: [{ role: "web", sessions: ["web", "web-*"] }, { role: "api" }],
    });
    const s = Store.open(dbPath);
    opened.push(s);
    s.upsertSession(row("s-web", { name: "web", endedAt: Date.UTC(2026, 10, 28, 9, 15) }));
    s.upsertSession(
      row("s-api", { name: "api", profile: "claude-personal", cwd: "C:\\work\\api" }),
    );
  });

  afterEach(() => {
    for (const s of opened.splice(0)) s.close();
    rmSync(dir, { recursive: true, force: true });
  });

  test("text: live roles, the session to resume, and roles with none", async () => {
    roles = JSON.stringify({
      roles: [{ role: "web", sessions: ["web", "web-*"] }, { role: "api" }, { role: "docs" }],
    });
    expect(await run(["last"])).toEqual({
      code: 0,
      out: [
        "api: live (api) [claude-personal]",
        "docs: no session in the index (it keeps 7 days)",
        "web: ended 2026-11-28 09:15 UTC, resume s-web in C:\\work\\web [claude]",
      ],
      err: [],
    });
  });

  test("--json: one line per role", async () => {
    const r = await run(["last", "--json"]);
    expect(r.code).toBe(0);
    expect(r.out.map((l) => JSON.parse(l))).toEqual([
      {
        role: "api",
        live: true,
        sessionId: "s-api",
        name: "api",
        profile: "claude-personal",
        cwd: "C:\\work\\api",
        endedAt: null,
        folder: null,
      },
      {
        role: "web",
        live: false,
        sessionId: "s-web",
        name: "web",
        profile: "claude",
        cwd: "C:\\work\\web",
        endedAt: Date.UTC(2026, 10, 28, 9, 15),
        folder: null,
      },
    ]);
  });

  test("after a restart every dead session ends at once: the later-started one is resumed", async () => {
    const s = opened[0] as Store;
    s.upsertSession(row("s-old", { name: "web-2", startedAt: 1_000 }));
    s.upsertSession(row("s-new", { name: "web-3", startedAt: 9_000 }));
    s.markEnded("s-old", 50_000);
    s.markEnded("s-new", 50_000);
    s.markEnded("s-web", 50_000);
    const r = await run(["last", "--json"]);
    expect(JSON.parse(r.out[1] ?? "{}")).toMatchObject({ role: "web", sessionId: "s-new" });
  });

  test("a stored name or folder cannot forge a line", async () => {
    const s = opened[0] as Store;
    s.upsertSession(
      row("s-web2", {
        name: "web-2",
        cwd: "C:\\x\nweb: live",
        endedAt: Date.UTC(2026, 10, 28, 10, 0),
      }),
    );
    const r = await run(["last"]);
    expect(r.out).toHaveLength(2);
    expect(r.out[1]).toContain("C:\\x web: live");
  });

  test("usage errors exit 2", async () => {
    expect((await run([])).code).toBe(2);
    expect((await run(["first"])).code).toBe(2);
    expect((await run(["last", "--all"])).code).toBe(2);
  });
});
