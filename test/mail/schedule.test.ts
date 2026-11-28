import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseRolesConfig } from "../../src/mail/roles";
import { dueSlot, fireSchedules, scheduleLines } from "../../src/mail/schedule";
import { mailUpkeep } from "../../src/mail/service";
import { Store } from "../../src/store/db";

const SL = () => 330; // UTC+05:30, minutes
const MIN = 60_000;
/** UTC ms of a local (UTC+05:30) wall-clock time in November 2026. */
const local = (hh: number, mm: number, day = 28) => Date.UTC(2026, 10, day, hh, mm) - 330 * MIN;
const AT = ["09:03", "14:03", "19:03"];

/** A US-Eastern-like zone: UTC-4 until 2026-11-01 06:00Z, then UTC-5. */
const FALL_BACK = Date.UTC(2026, 10, 1, 6, 0);
const eastern = (ms: number) => (ms < FALL_BACK ? -240 : -300);

describe("dueSlot", () => {
  test("the latest slot at or before now, in local time", () => {
    expect(dueSlot(AT, local(14, 3), SL)).toBe(local(14, 3));
    expect(dueSlot(AT, local(15, 30), SL)).toBe(local(14, 3));
    expect(dueSlot(AT, local(23, 59), SL)).toBe(local(19, 3));
  });

  test("before the first slot of the day it is the last slot of yesterday", () => {
    expect(dueSlot(AT, local(9, 2), SL)).toBe(local(19, 3, 27));
    expect(dueSlot(AT, local(0, 10), SL)).toBe(local(19, 3, 27));
  });

  test("slots at 00:00 and 23:59, unsorted, and after local but before UTC midnight", () => {
    expect(dueSlot(["23:59", "00:00"], local(0, 0), SL)).toBe(local(0, 0));
    expect(dueSlot(["23:59", "00:00"], local(23, 58), SL)).toBe(local(0, 0));
    expect(dueSlot(["23:59", "00:00"], local(23, 59), SL)).toBe(local(23, 59));
    expect(dueSlot(["02:00"], local(3, 0), SL)).toBe(local(2, 0));
  });

  test("a negative offset zone", () => {
    const ny = () => -300;
    const at = (hh: number, mm: number) => Date.UTC(2026, 10, 28, hh, mm) + 300 * MIN;
    expect(dueSlot(["19:03"], at(20, 0), ny)).toBe(at(19, 3));
  });

  test("across a daylight saving change each slot keeps the offset of its own time", () => {
    // 19:03 on Oct 31 (UTC-4) is 23:03Z; seen from 01:00 on Nov 1 (UTC-5) it must not move.
    expect(dueSlot(["19:03"], Date.UTC(2026, 10, 1, 6, 30), eastern)).toBe(
      Date.UTC(2026, 9, 31, 23, 3),
    );
  });
});

describe("parseRolesConfig: schedules", () => {
  const ok = { id: "monitor", to: "lead", at: AT, body: "run the monitor checks" };

  test("reads schedules; none by default", () => {
    expect(parseRolesConfig(null).schedules).toEqual([]);
    expect(parseRolesConfig(JSON.stringify({ schedules: [ok] })).schedules).toEqual([ok]);
  });

  test("a bad schedule is dropped with a problem; the rest of the file still loads", () => {
    const bad: unknown[] = [
      { ...ok, id: "Bad Id" },
      { ...ok, to: "owner" },
      { ...ok, to: "hub" },
      { ...ok, at: [] },
      { ...ok, at: ["9:03"] },
      { ...ok, at: ["24:00"] },
      { ...ok, at: ["09:03", "09:03"] },
      { ...ok, body: "" },
      { ...ok, body: "x".repeat(2001) },
      { ...ok, body: "bell\u0007" },
      { ...ok, body: "c1\u0085" },
      { ...ok, body: `bidi${String.fromCodePoint(0x202e)}` },
      { ...ok, body: `token ghp_${"q".repeat(36)}` },
      "monitor",
    ];
    for (const b of bad) {
      const cfg = parseRolesConfig(
        JSON.stringify({ roles: [{ role: "lead" }], schedules: [b, { ...ok, id: "good" }] }),
      );
      expect(cfg.roles.map((r) => r.role)).toEqual(["lead"]);
      expect(cfg.schedules.map((s) => s.id)).toEqual(["good"]);
      expect(cfg.scheduleProblems).toHaveLength(1);
      expect(cfg.scheduleProblems.join("")).not.toContain("ghp_");
    }
  });

  test("a duplicate id keeps the first; a list that is not a list is one problem", () => {
    const dup = parseRolesConfig(JSON.stringify({ schedules: [ok, { ...ok, body: "second" }] }));
    expect(dup.schedules).toEqual([ok]);
    expect(dup.scheduleProblems).toHaveLength(1);
    const notList = parseRolesConfig(JSON.stringify({ schedules: "monitor" }));
    expect(notList.schedules).toEqual([]);
    expect(notList.scheduleProblems).toEqual(["schedules must be a list of up to 20"]);
  });
});

describe("fireSchedules", () => {
  let dir: string;
  let store: Store;
  const cfg = parseRolesConfig(
    JSON.stringify({
      schedules: [{ id: "monitor", to: "lead", at: AT, body: "run the monitor checks" }],
    }),
  );
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "hub-sched-"));
    store = Store.open(join(dir, "hub.db"));
  });
  afterEach(() => {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const inbox = () => store.mail().inbox("lead", { all: true });
  const raw = (over: { fromRole: string; kind: "fyi" | "task"; createdAt: number }) =>
    store.mail().insert({
      thread: "sched:monitor",
      fromSession: null,
      toRole: "lead",
      body: "x",
      evidence: null,
      expiresAt: over.createdAt + 1e9,
      ...over,
    });

  test("sends one task mail from the hub per due slot, on the schedule's thread", () => {
    expect(fireSchedules(store, cfg, local(14, 4), SL)).toBe(1);
    const [m] = inbox();
    expect(m).toMatchObject({
      thread: "sched:monitor",
      fromRole: "hub",
      fromSession: null,
      kind: "task",
      state: "queued",
      body: "run the monitor checks\n\nscheduled 14:03",
    });
    expect(m?.expiresAt).toBe(local(14, 4) + cfg.expiryMs);
    expect(fireSchedules(store, cfg, local(14, 30), SL)).toBe(0); // already sent
  });

  test("no new mail while the last one is still queued", () => {
    fireSchedules(store, cfg, local(14, 4), SL);
    expect(fireSchedules(store, cfg, local(19, 5), SL)).toBe(0);
    store.mail().claim("lead", "s-1", local(19, 6));
    expect(fireSchedules(store, cfg, local(19, 7), SL)).toBe(1);
    expect(inbox()).toHaveLength(2);
  });

  test("a delivered, acked or expired last mail does not block the next slot", () => {
    fireSchedules(store, cfg, local(9, 4), SL);
    store.mail().expireQueued(local(9, 4) + cfg.expiryMs + 1);
    expect(fireSchedules(store, cfg, local(14, 4), SL)).toBe(1);
  });

  test("exactly 10 minutes late is on time; one millisecond more is marked late", () => {
    fireSchedules(store, cfg, local(14, 13), SL);
    expect(inbox()[0]?.body).toBe("run the monitor checks\n\nscheduled 14:03");
    store.mail().claim("lead", "s-1", local(19, 0));
    fireSchedules(store, cfg, local(19, 13) + 1, SL);
    expect(inbox()[1]?.body).toBe("run the monitor checks\n\nscheduled 19:03, late: sent 19:13");
  });

  test("a slot missed while the PC slept is sent once at wake, marked late", () => {
    expect(fireSchedules(store, cfg, local(11, 20), SL)).toBe(1);
    expect(inbox()[0]?.body).toBe("run the monitor checks\n\nscheduled 09:03, late: sent 11:20");
    expect(fireSchedules(store, cfg, local(11, 21), SL)).toBe(0);
  });

  test("across the fall-back change a slot already sent is not sent again", () => {
    const ny = parseRolesConfig(
      JSON.stringify({ schedules: [{ id: "monitor", to: "lead", at: ["19:03"], body: "go" }] }),
    );
    expect(fireSchedules(store, ny, Date.UTC(2026, 9, 31, 23, 4), eastern)).toBe(1);
    store.mail().claim("lead", "s-1", Date.UTC(2026, 9, 31, 23, 5));
    expect(fireSchedules(store, ny, Date.UTC(2026, 10, 1, 6, 30), eastern)).toBe(0);
  });

  test("only the hub's own task mail counts: replies and hub notices on the thread do not", () => {
    raw({ fromRole: "lead", kind: "task", createdAt: local(14, 4) });
    raw({ fromRole: "hub", kind: "fyi", createdAt: local(14, 4) });
    expect(fireSchedules(store, cfg, local(14, 5), SL)).toBe(1);
  });

  test("two schedules due in one tick each send once", () => {
    const two = parseRolesConfig(
      JSON.stringify({
        schedules: [
          { id: "a", to: "lead", at: ["14:00"], body: "a" },
          { id: "b", to: "lead", at: ["14:00"], body: "b" },
        ],
      }),
    );
    expect(fireSchedules(store, two, local(14, 1), SL)).toBe(2);
    expect(fireSchedules(store, two, local(14, 2), SL)).toBe(0);
  });

  test("mailUpkeep runs the schedules and counts what it sent", () => {
    expect(mailUpkeep(store, cfg, local(14, 4), SL).scheduled).toBe(1);
    expect(mailUpkeep(store, cfg, local(14, 5), SL).scheduled).toBe(0);
  });

  test("scheduleLines: each schedule with its times, last send and a warning for an unknown role", () => {
    fireSchedules(store, cfg, local(14, 4), SL);
    const known = new Set(["lead"]);
    expect(scheduleLines(store, cfg, known, SL)).toEqual([
      "schedule monitor to lead at 09:03, 14:03, 19:03; last sent 14:04 (queued)",
    ]);
    expect(scheduleLines(store, cfg, new Set(), SL)).toEqual([
      "schedule monitor to lead at 09:03, 14:03, 19:03; last sent 14:04 (queued); " +
        "no role lead in roles.json and no live session: nobody takes this mail",
    ]);
    const bad = parseRolesConfig(JSON.stringify({ schedules: [{ id: "x" }] }));
    expect(scheduleLines(store, bad, known, SL)).toEqual([
      'schedule problem: schedule "x": to must be a role name, not owner or hub',
    ]);
  });
});
