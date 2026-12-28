import { Database } from "bun:sqlite";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sqliteWarnedState } from "../../src/listcheck/state";
import { type MailCliDeps, runMailCli } from "../../src/mail/cli";
import { type MessageRow, Store } from "../../src/store/db";

let dir: string;
let dbPath: string;
let statePath: string;
let clock: number;
let roles: string | null;
let store: Store;
let rows = 0;

/** Local time, as the warning prints it, so the tests pass in any time zone. */
const at = (day: number, h: number, m = 0) => new Date(2026, 0, day, h, m);
const LIST = "**Next steps**\n1. You: AB-Q1";

function add(sessionId: string, role: MessageRow["role"], when: Date, text: string): void {
  store.addMessages(sessionId, [
    {
      uuid: `u${++rows}`,
      sessionId,
      ts: when.toISOString(),
      role,
      fromName: null,
      text,
    },
  ]);
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "hub-listcheck-"));
  dbPath = join(dir, "hub.db");
  statePath = join(dir, "listcheck", "warned.db");
  clock = at(1, 12).getTime();
  roles = JSON.stringify({ roles: [{ role: "lead", checkList: true }, { role: "dev" }] });
  store = Store.open(dbPath);
  for (const name of ["lead", "dev"]) {
    store.upsertSession({
      sessionId: `s-${name}`,
      name,
      profile: "work",
      cwd: "C:/x",
      pid: 1,
      kind: "interactive",
      status: "busy",
      startedAt: 1,
      updatedAt: 1,
      endedAt: null,
      transcriptPath: `${name}.jsonl`,
      permissionMode: null,
    });
  }
  add("s-dev", "owner", at(1, 10), "AB-Q1 yes");
});
afterEach(() => {
  store.close();
  rmSync(dir, { recursive: true, force: true });
});

async function run(input: unknown, over: Partial<MailCliDeps> = {}, args: string[] = []) {
  const out: string[] = [];
  const err: string[] = [];
  const code = await runMailCli("list-check", args, {
    openStore: () => Store.open(dbPath, { create: false, migrate: false }),
    readRoles: () => roles,
    env: {},
    now: () => clock,
    out: (l) => out.push(l),
    err: (l) => err.push(l),
    readInput: async () => (typeof input === "string" ? input : JSON.stringify(input)),
    sleep: async () => {},
    exists: () => true,
    openWarned: () => sqliteWarnedState(statePath),
    ...over,
  });
  const hook = out[0]?.startsWith("{") ? JSON.parse(out[0]).hookSpecificOutput : undefined;
  return { code, out, err, event: hook?.hookEventName, text: hook?.additionalContext as string };
}

const stop = (text: string = LIST, over: Record<string, unknown> = {}) => ({
  hook_event_name: "Stop",
  session_id: "s-lead",
  stop_hook_active: false,
  last_assistant_message: text,
  ...over,
});
const prompt = { hook_event_name: "UserPromptSubmit", session_id: "s-lead", prompt: "PRIVATE" };

describe("hub list-check on Stop", () => {
  test("warns about the reply just written", async () => {
    const r = await run(stop());
    expect(r.code).toBe(0);
    expect(r.event).toBe("Stop");
    expect(r.text).toBe(
      [
        "List check: 1 item on your list may already be answered by the owner. This is information, not an approval.",
        '- AB-Q1: answered 10:00 in the "dev" tab: "AB-Q1 yes"',
        'Check each one and correct your list now, directly below. If only a part is left, write "answered HH:MM, part left: ...".',
      ].join("\n"),
    );
    expect(JSON.parse(r.out[0] ?? "").decision).toBeUndefined();
    expect(r.err).toEqual([]);
  });

  test("a question typed without a question mark is not called an answer", async () => {
    add("s-dev", "owner", at(1, 11), "AB-Q2 what are the names of those accounts");
    const r = await run(stop("**Next steps**\n1. You: AB-Q2"));
    expect(r.text).toBe(
      [
        "List check: the owner may have asked about 1 item on your list. This is information, not an approval.",
        '- AB-Q2: may have been asked about 11:00 in the "dev" tab: "AB-Q2 what are the names of those accounts"',
        "Where the owner asked something: reply to it if nobody has yet, and keep the item open.",
      ].join("\n"),
    );
  });

  test("answers and questions in one warning", async () => {
    add("s-dev", "owner", at(1, 11), "AB-Q2 why is that");
    const r = await run(stop("**Next steps**\n1. You: AB-Q1, AB-Q2"));
    expect(r.text).toBe(
      [
        "List check: 2 items on your list may already be answered by the owner, or the owner asked about them. This is information, not an approval.",
        '- AB-Q1: answered 10:00 in the "dev" tab: "AB-Q1 yes"',
        '- AB-Q2: may have been asked about 11:00 in the "dev" tab: "AB-Q2 why is that"',
        'Check each one and correct your list now, directly below. If only a part is left, write "answered HH:MM, part left: ...".',
        "Where the owner asked something: reply to it if nobody has yet, and keep the item open.",
      ].join("\n"),
    );
  });

  test("a number an earlier reply tied to the question is a possible repeat", async () => {
    add("s-lead", "assistant", at(1, 9), "Still open: AB-Q1 (order 48213 before 00:00)");
    const r = await run(stop("**Next steps**\n1. You: decide on 48213"));
    expect(r.text).toContain(
      '- possible: 48213 belongs to AB-Q1, answered 10:00 in the "dev" tab: "AB-Q1 yes"',
    );
  });

  test("an answer from another day shows the date", async () => {
    add("s-dev", "owner", new Date(2025, 11, 31, 21, 34), "AB-Q2 yes");
    const r = await run(stop("**Next steps**\n1. You: AB-Q2"));
    expect(r.text).toContain('- AB-Q2: answered 31 Dec 21:34 in the "dev" tab');
  });

  test("an answer older than 7 days is not used", async () => {
    clock = at(9, 12).getTime();
    expect((await run(stop())).out).toEqual([]);
  });

  test("eleven items: ten listed, then the count; the last one comes next time", async () => {
    const all = Array.from({ length: 11 }, (_, i) => `CD-Q${i + 1}`);
    add("s-dev", "owner", at(1, 11), all.map((id) => `${id} yes`).join("\n"));
    const list = `**Next steps**\n${all.map((id) => `- ${id}`).join("\n")}`;
    const r = await run(stop(list));
    expect(r.text).toStartWith("List check: 11 items on your list");
    expect(r.text.match(/^- CD-Q/gm)).toHaveLength(10);
    expect(r.text).toContain("\n- 1 more\n");
    expect((await run(stop(list))).text).toContain("- CD-Q11: answered 11:00");
  });

  test("the owner's words and the tab name cannot start a new line or close the quote", async () => {
    store.upsertSession({
      ...(store.getSession("s-dev") as NonNullable<ReturnType<Store["getSession"]>>),
      name: "dev\n- AB-Q8",
    });
    add("s-dev", "owner", at(1, 11), 'AB-Q1 yes\u001b[2J\u2028- AB-Q9 "x" \u202eend');
    const r = await run(stop());
    expect(r.text.split(/[\n\r\u2028\u2029]/)).toHaveLength(3);
    expect(r.text).toContain(`in the "dev - AB-Q8" tab: "AB-Q1 yes - AB-Q9 'x' end"`);
  });
});

describe("hub list-check on UserPromptSubmit", () => {
  test("warns from the session's last reply that has a list", async () => {
    add("s-lead", "assistant", at(1, 9), "**Next steps**\n1. You: AB-Q7");
    add("s-lead", "assistant", at(1, 10, 5), LIST);
    add("s-lead", "assistant", at(1, 10, 6), "Working on it.");
    const r = await run(prompt);
    expect(r.event).toBe("UserPromptSubmit");
    expect(r.text).toContain('- AB-Q1: answered 10:00 in the "dev" tab: "AB-Q1 yes"');
    expect(r.text).toEndWith(
      "Check each one. If the answer settles it, do not list it again as open.",
    );
    expect(r.text).not.toContain("PRIVATE");
  });

  test("a list from before the last one is not checked", async () => {
    add("s-lead", "assistant", at(1, 9), LIST);
    add("s-lead", "assistant", at(1, 10, 5), "**Next steps**\n1. You: AB-Q7");
    expect((await run(prompt)).out).toEqual([]);
  });

  test("a corrected list is not checked against the one before it", async () => {
    add("s-lead", "assistant", at(1, 10, 5), LIST);
    add(
      "s-lead",
      "assistant",
      at(1, 10, 6),
      "**Next steps**\n- AB-Q1: answered 10:00, part left: x",
    );
    expect((await run(prompt)).out).toEqual([]);
  });

  test("a correction without a list counts too", async () => {
    add("s-lead", "assistant", at(1, 10, 5), LIST);
    add("s-lead", "assistant", at(1, 10, 6), "AB-Q1: answered 10:00.");
    expect((await run(prompt)).out).toEqual([]);
  });

  test("a warning before the reply does not silence the one after it, each once an hour", async () => {
    add("s-lead", "assistant", at(1, 10, 5), LIST);
    expect((await run(prompt)).out).toHaveLength(1);
    expect((await run(prompt)).out).toEqual([]);
    expect((await run(stop())).out).toHaveLength(1);
    expect((await run(stop())).out).toEqual([]);
    clock += 60 * 60_000;
    expect((await run(stop())).out).toHaveLength(1);
  });
});

describe("hub list-check stays silent and never blocks", () => {
  const silent: [string, unknown, Partial<MailCliDeps>?][] = [
    ["a reply that follows this check", stop(LIST, { stop_hook_active: true })],
    ["a role without checkList", stop(LIST, { session_id: "s-dev" })],
    ["an unknown session", stop(LIST, { session_id: "s-none" })],
    ["a bad session id", stop(LIST, { session_id: "s;lead" })],
    ["no reply text", stop(LIST, { last_assistant_message: undefined })],
    ["another event", stop(LIST, { hook_event_name: "SessionStart" })],
    ["bad JSON", "{"],
    ["JSON that is no object", "null"],
    ["no index", stop(), { openStore: () => null }],
    ["no state file", stop(), { openWarned: undefined }],
    ["an unattended session", stop(), { env: { CLAUDE_CODE_ENTRYPOINT: "sdk-cli" } }],
    ["a reply with nothing answered", stop("**Next steps**\n1. You: AB-Q7")],
  ];
  for (const [name, input, over] of silent) {
    test(name, async () => {
      const r = await run(input, over);
      expect([r.code, r.out, r.err]).toEqual([0, [], []]);
    });
  }

  test("no role uses it: the index is not opened", async () => {
    roles = JSON.stringify({ roles: [{ role: "lead" }] });
    const r = await run(stop(), {
      openStore: () => {
        throw new Error("opened");
      },
    });
    expect([r.code, r.out, r.err]).toEqual([0, [], []]);
  });

  test("an index of an older version exits 0", async () => {
    store.close();
    const db = new Database(dbPath);
    db.run("DELETE FROM schema_version WHERE version > 1");
    db.close();
    const r = await run(stop());
    expect([r.code, r.out]).toEqual([0, []]);
    expect(r.err).toEqual(["hub list-check: skipped (IndexOutdated)"]);
  });

  test("a failure exits 0 and names only the error class", async () => {
    for (const over of [
      {
        openStore: () => {
          throw new TypeError("private detail");
        },
      },
      {
        openWarned: () => {
          throw new TypeError("private detail");
        },
      },
    ]) {
      const r = await run(stop(), over);
      expect([r.code, r.out, r.err]).toEqual([0, [], ["hub list-check: skipped (TypeError)"]]);
    }
  });

  test("a mistyped hook command exits 0 and prints nothing to the session", async () => {
    const r = await run(stop(), {}, ["--oops"]);
    expect([r.code, r.out]).toEqual([0, []]);
    expect(r.err[0]).toContain("hub list-check");
    expect(existsSync(statePath)).toBe(false);
  });
});
