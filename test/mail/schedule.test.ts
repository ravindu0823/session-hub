import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseRolesConfig, RolesConfigError } from "../../src/mail/roles";
import { dueSlot, fireSchedules } from "../../src/mail/schedule";
import { mailUpkeep } from "../../src/mail/service";
import { Store } from "../../src/store/db";

const SL = 330; // UTC+05:30, minutes
const MIN = 60_000;
/** UTC ms of a local (UTC+05:30) wall-clock time on 2026-11-28. */
const local = (hh: number, mm: number, day = 28) => Date.UTC(2026, 10, day, hh, mm) - SL * MIN;
const AT = ["09:03", "14:03", "19:03"];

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

  test("a slot after local midnight but before UTC midnight is still today's", () => {
    expect(dueSlot(["02:00"], local(3, 0), SL)).toBe(local(2, 0));
  });
});

describe("parseRolesConfig: schedules", () => {
  const ok = { id: "monitor", to: "lead", at: AT, body: "run the monitor checks" };

  test("reads schedules; none by default", () => {
    expect(parseRolesConfig(null).schedules).toEqual([]);
    expect(parseRolesConfig(JSON.stringify({ schedules: [ok] })).schedules).toEqual([ok]);
  });

  test("refuses bad schedules", () => {
    const bad: unknown[] = [
      "monitor",
      [{ ...ok, id: "Bad Id" }],
      [ok, ok],
      [{ ...ok, to: "owner" }],
      [{ ...ok, to: "hub" }],
      [{ ...ok, at: [] }],
      [{ ...ok, at: ["9:03"] }],
      [{ ...ok, at: ["24:00"] }],
      [{ ...ok, at: ["09:03", "09:03"] }],
      [{ ...ok, body: "" }],
      [{ ...ok, body: "x".repeat(2001) }],
      [{ ...ok, body: "bell\u0007" }],
      [{ ...ok, body: `token ghp_${"q".repeat(36)}` }],
    ];
    for (const schedules of bad) {
      expect(() => parseRolesConfig(JSON.stringify({ schedules }))).toThrow(RolesConfigError);
    }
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
    expect(fireSchedules(store, cfg, local(14, 30), SL)).toBe(0); // already fired
  });

  test("never piles up: no new mail while the last one is still queued", () => {
    fireSchedules(store, cfg, local(14, 4), SL);
    expect(fireSchedules(store, cfg, local(19, 5), SL)).toBe(0);
    store.mail().claim("lead", "s-1", local(19, 6));
    expect(fireSchedules(store, cfg, local(19, 7), SL)).toBe(1);
    expect(inbox()).toHaveLength(2);
  });

  test("a slot missed while the PC slept fires once at wake, marked late", () => {
    expect(fireSchedules(store, cfg, local(11, 20), SL)).toBe(1);
    expect(inbox()[0]?.body).toBe("run the monitor checks\n\nscheduled 09:03, late: sent 11:20");
  });

  test("mail on the thread from anyone but the hub does not count as fired", () => {
    store.mail().insert({
      thread: "sched:monitor",
      fromRole: "lead",
      fromSession: null,
      toRole: "lead",
      kind: "fyi",
      body: "x",
      evidence: null,
      createdAt: local(14, 4),
      expiresAt: local(14, 4) + 1e9,
    });
    expect(fireSchedules(store, cfg, local(14, 5), SL)).toBe(1);
  });

  test("mailUpkeep runs the schedules and counts what it sent", () => {
    expect(mailUpkeep(store, cfg, local(14, 4), SL).scheduled).toBe(1);
    expect(mailUpkeep(store, cfg, local(14, 5), SL).scheduled).toBe(0);
  });
});
