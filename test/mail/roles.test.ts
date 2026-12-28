import { describe, expect, test } from "bun:test";
import {
  COPY_DROP_AFTER_MISSES,
  DEFAULT_ACK_TIMEOUT_MS,
  DEFAULT_EXPIRY_MS,
  folderClaimOf,
  isRoleName,
  knownRoles,
  loadRoles,
  matchesSessionPattern,
  parseRolesConfig,
  RolesConfigError,
  readRoles,
  roleOfSession,
  rolesLoader,
  rolesWarning,
  wrongNameIn,
} from "../../src/mail/roles";

describe("isRoleName", () => {
  test("accepts lower-case words with digits, dots, underscores and dashes", () => {
    for (const r of ["alpha", "web-api", "a1", "x.y_z", "a".repeat(64)]) {
      expect(isRoleName(r)).toBe(true);
    }
  });

  test("rejects upper case, spaces, leading punctuation, empty and over 64 characters", () => {
    for (const r of ["Alpha", "two words", "-x", ".x", "", "a".repeat(65), "a/b", 'a"b']) {
      expect(isRoleName(r)).toBe(false);
    }
  });
});

describe("matchesSessionPattern", () => {
  test("matches the whole name without case", () => {
    expect(matchesSessionPattern("alpha", "Alpha")).toBe(true);
    expect(matchesSessionPattern("alpha", "alpha-2")).toBe(false);
  });

  test("a star matches any run of characters, including none", () => {
    expect(matchesSessionPattern("alpha-*", "alpha-2")).toBe(true);
    expect(matchesSessionPattern("alpha*", "alpha")).toBe(true);
    expect(matchesSessionPattern("*-ops", "web-ops")).toBe(true);
    expect(matchesSessionPattern("alpha-*", "beta-2")).toBe(false);
  });

  test("regex characters in a pattern are literal", () => {
    expect(matchesSessionPattern("a.b", "a.b")).toBe(true);
    expect(matchesSessionPattern("a.b", "axb")).toBe(false);
    expect(matchesSessionPattern("a+", "aa")).toBe(false);
  });
});

/** The catalogue fields of an entry that sets none of them. */
const NO_CATALOGUE = {
  folder: null,
  brief: null,
  model: null,
  effort: null,
  gateway: false,
  mcpServers: [],
  plugins: [],
  telegramChats: [],
  questionPrefix: null,
  guard: null,
  claimFolder: false,
  checkList: false,
};

describe("parseRolesConfig", () => {
  test("a missing file gives no roles and the default timings", () => {
    const cfg = parseRolesConfig(null);
    expect(cfg.roles).toEqual([]);
    expect(cfg.expiryMs).toBe(DEFAULT_EXPIRY_MS);
    expect(cfg.ackTimeoutMs).toBe(DEFAULT_ACK_TIMEOUT_MS);
  });

  test("reads roles, profiles, session patterns and timings", () => {
    const cfg = parseRolesConfig(
      JSON.stringify({
        roles: [{ role: "lead", profile: "work", sessions: ["lead", "boss-*"] }, { role: "web" }],
        mail: { expiryHours: 2, ackTimeoutMinutes: 5 },
      }),
    );
    expect(cfg.roles).toEqual([
      { ...NO_CATALOGUE, role: "lead", profile: "work", sessions: ["lead", "boss-*"] },
      { ...NO_CATALOGUE, role: "web", profile: null, sessions: ["web"] },
    ]);
    expect(cfg.reservedPrefixes).toEqual([]);
    expect(cfg.expiryMs).toBe(2 * 3_600_000);
    expect(cfg.ackTimeoutMs).toBe(5 * 60_000);
  });

  test("a UTF-8 byte order mark is ignored", () => {
    expect(parseRolesConfig(`﻿{"roles":[{"role":"web"}]}`).roles).toHaveLength(1);
  });

  test("refuses invalid JSON, bad role names, reserved roles and duplicates", () => {
    const bad = [
      "{",
      "[]",
      JSON.stringify({ roles: [{ role: "Bad Name" }] }),
      JSON.stringify({ roles: [{ role: "owner" }] }),
      JSON.stringify({ roles: [{ role: "hub" }] }),
      JSON.stringify({ roles: [{ role: "web" }, { role: "web" }] }),
      JSON.stringify({ roles: [{ role: "web", sessions: [] }] }),
      JSON.stringify({ roles: [{ role: "web", sessions: [""] }] }),
      JSON.stringify({ roles: [{ role: "web", profile: 3 }] }),
      JSON.stringify({ roles: "web" }),
      JSON.stringify({ mail: { expiryHours: 0 } }),
      JSON.stringify({ mail: { ackTimeoutMinutes: -1 } }),
      JSON.stringify({ mail: { expiryHours: 10_000 } }),
    ];
    for (const text of bad) expect(() => parseRolesConfig(text)).toThrow(RolesConfigError);
  });
});

describe("parseRolesConfig: the role catalogue", () => {
  const full = {
    role: "web",
    profile: "work",
    folder: "C:\\work\\web",
    brief: "C:\\work\\briefs\\web.md",
    model: "opus[1m]",
    effort: "xhigh",
    gateway: true,
    mcpServers: ["chat", "docs"],
    plugins: ["kit@team"],
    telegramChats: ["desk"],
    questionPrefix: "WEB",
  };

  test("reads every catalogue field and the reserved prefixes", () => {
    const cfg = parseRolesConfig(
      JSON.stringify({ roles: [full], reservedPrefixes: ["OLD", "X1"] }),
    );
    expect(cfg.roles).toEqual([
      { ...full, sessions: ["web"], guard: null, claimFolder: false, checkList: false },
    ]);
    expect(cfg.reservedPrefixes).toEqual(["OLD", "X1"]);
  });

  test("reads a guard policy; reason has a default", () => {
    const guard = {
      denyTools: ["mcp__ops*", "WebFetch"],
      denyAgents: ["Explore", "ops-*"],
      writeOnlyUnder: ["C:\\work\\notes"],
      reason: "coordinator only: delegate",
    };
    const cfg = parseRolesConfig(JSON.stringify({ roles: [{ role: "lead", guard }] }));
    expect(cfg.roles[0]?.guard).toEqual(guard);
    const bare = parseRolesConfig(JSON.stringify({ roles: [{ role: "lead", guard: {} }] }));
    expect(bare.roles[0]?.guard).toEqual({
      denyTools: [],
      denyAgents: [],
      writeOnlyUnder: [],
      reason: "this session's role does not use this tool: delegate it",
    });
  });

  test("refuses bad guard policies", () => {
    const bad: unknown[] = [
      "x",
      { denyTools: "Agent" },
      { denyTools: ["a b"] },
      { denyTools: ["mcp__(.*)"] },
      { denyAgents: ["*x"] },
      { denyTools: Array.from({ length: 51 }, (_, i) => `t${i}`) },
      { writeOnlyUnder: "C:\\x" },
      { writeOnlyUnder: ["relative"] },
      { writeOnlyUnder: Array.from({ length: 11 }, (_, i) => `C:\\f${i}`) },
      { reason: "" },
      { reason: "two\nlines" },
      { reason: "x".repeat(301) },
      { reason: 5 },
    ];
    for (const guard of bad) {
      expect(() => parseRolesConfig(JSON.stringify({ roles: [{ role: "lead", guard }] }))).toThrow(
        RolesConfigError,
      );
    }
  });

  test("accepts model aliases and full model ids, with or without [1m]", () => {
    for (const model of ["opus", "sonnet", "haiku", "fable", "sonnet[1m]", "claude-opus-5-5"]) {
      expect(
        parseRolesConfig(JSON.stringify({ roles: [{ role: "web", model }] })).roles[0]?.model,
      ).toBe(model);
    }
  });

  test("refuses bad catalogue values", () => {
    const bad: Record<string, unknown>[] = [
      { folder: "relative\\path" },
      { folder: "C:\\a;b" },
      { folder: 'C:\\a"b' },
      { folder: "C:\\a\nb" },
      { brief: "brief.md" },
      { model: "gpt-9" },
      { model: "opus; rm" },
      { effort: "extreme" },
      { gateway: "yes" },
      { mcpServers: "chat" },
      { mcpServers: ["bad name"] },
      { plugins: [""] },
      { telegramChats: [3] },
      { questionPrefix: "sh" },
      { questionPrefix: "TOOLONGPREFIX1" },
      { questionPrefix: "S-H" },
    ];
    for (const extra of bad) {
      expect(() =>
        parseRolesConfig(JSON.stringify({ roles: [{ role: "web", ...extra }] })),
      ).toThrow(RolesConfigError);
    }
  });

  test("a question prefix is unique across roles and the reserved prefixes", () => {
    expect(() =>
      parseRolesConfig(
        JSON.stringify({
          roles: [
            { role: "web", questionPrefix: "WEB" },
            { role: "api", questionPrefix: "WEB" },
          ],
        }),
      ),
    ).toThrow(RolesConfigError);
    expect(() =>
      parseRolesConfig(
        JSON.stringify({
          roles: [{ role: "web", questionPrefix: "OLD" }],
          reservedPrefixes: ["OLD"],
        }),
      ),
    ).toThrow(RolesConfigError);
    expect(() => parseRolesConfig(JSON.stringify({ reservedPrefixes: ["OLD", "OLD"] }))).toThrow(
      RolesConfigError,
    );
    expect(() => parseRolesConfig(JSON.stringify({ reservedPrefixes: ["old"] }))).toThrow(
      RolesConfigError,
    );
  });
});

describe("roleOfSession", () => {
  const cfg = parseRolesConfig(
    JSON.stringify({
      roles: [
        { role: "lead", profile: "work", sessions: ["lead", "boss-*"] },
        { role: "games", profile: "home" },
      ],
    }),
  );

  test("a configured pattern in the right profile gives that role", () => {
    expect(roleOfSession(cfg, { name: "boss-7", profile: "work" })).toEqual({ role: "lead" });
  });

  test("a configured pattern in another profile does not match", () => {
    expect(roleOfSession(cfg, { name: "boss-7", profile: "home" })).toEqual({ role: "boss-7" });
  });

  test("with no configured match the session's own name is its role, lower-cased", () => {
    expect(roleOfSession(cfg, { name: "Web-API", profile: "work" })).toEqual({ role: "web-api" });
  });

  test("a name that is not a role name gives an error", () => {
    const r = roleOfSession(cfg, { name: "two words", profile: "work" });
    expect("error" in r).toBe(true);
  });

  test("a name that is another profile's configured role gives an error, not that role", () => {
    const r = roleOfSession(cfg, { name: "games", profile: "work" });
    expect("error" in r).toBe(true);
  });

  test("a reserved name gives an error", () => {
    expect("error" in roleOfSession(cfg, { name: "owner", profile: "work" })).toBe(true);
    expect("error" in roleOfSession(cfg, { name: "hub", profile: "work" })).toBe(true);
  });

  test("two configured roles matching one session is an error", () => {
    const two = parseRolesConfig(
      JSON.stringify({
        roles: [
          { role: "a", sessions: ["x*"] },
          { role: "b", sessions: ["*y"] },
        ],
      }),
    );
    expect("error" in roleOfSession(two, { name: "xy", profile: "work" })).toBe(true);
  });
});

describe("knownRoles", () => {
  test("configured roles, roles of indexed sessions and the owner", () => {
    const cfg = parseRolesConfig(JSON.stringify({ roles: [{ role: "lead" }] }));
    const roles = knownRoles(cfg, [
      { name: "web", profile: "work" },
      { name: "two words", profile: "work" },
    ]);
    expect([...roles].sort()).toEqual(["lead", "owner", "web"]);
  });
});

describe("rolesLoader", () => {
  test("reads the file on every call; an invalid or unreadable file gives the defaults and warns once", () => {
    let text: string | null = JSON.stringify({ roles: [{ role: "web" }] });
    let fail = false;
    const warnings: string[] = [];
    const load = rolesLoader(
      () => {
        if (fail) throw new Error("EACCES");
        return text;
      },
      (event) => warnings.push(event),
    );
    expect(load().roles).toHaveLength(1);
    text = "{";
    expect(load().roles).toEqual([]);
    expect(load().expiryMs).toBe(DEFAULT_EXPIRY_MS);
    fail = true;
    expect(load().roles).toEqual([]);
    expect(warnings).toEqual(["roles_invalid"]);
    fail = false;
    text = null;
    expect(load().roles).toEqual([]);
    text = "[]";
    load();
    expect(warnings).toEqual(["roles_invalid", "roles_invalid"]);
  });

  /** An in-memory last good copy that counts writes and removals. */
  function memCopy(initial: string | null = null) {
    const c = {
      text: initial,
      writes: 0,
      removes: 0,
      failWrites: false,
      copy: {
        read: () => (c.text === null ? null : { text: c.text, savedAt: 5 }),
        write: (t: string) => {
          if (c.failWrites) throw new Error("EACCES");
          c.text = t;
          c.writes++;
        },
        remove: () => {
          c.text = null;
          c.removes++;
        },
      },
    };
    return c;
  }

  test("keeps the last valid text as the last good copy, written only when it changes", () => {
    let text: string | null = JSON.stringify({ roles: [{ role: "web" }] });
    const m = memCopy();
    const load = rolesLoader(
      () => text,
      () => {},
      m.copy,
    );
    load();
    load();
    expect(m.text).toBe(text);
    expect(m.writes).toBe(1);
    text = "{ broken";
    expect(load().roles.map((r) => r.role)).toEqual(["web"]); // the last good copy, not the defaults
    expect(m.text).toBe(JSON.stringify({ roles: [{ role: "web" }] })); // never overwritten by bad text
    text = null; // no file: no roles, and the copy is kept for now (an editor may be saving)
    expect(load().roles).toEqual([]);
    expect(m.writes).toBe(1);
    expect(m.removes).toBe(0);
  });

  test("a restarted daemon does not rewrite a copy that already matches", () => {
    const text = JSON.stringify({ roles: [{ role: "web" }] });
    const m = memCopy(text);
    rolesLoader(
      () => text,
      () => {},
      m.copy,
    )();
    expect(m.writes).toBe(0);
  });

  test("the copy is deleted once roles.json stays missing, so a later typo cannot revive old roles", () => {
    let text: string | null = JSON.stringify({ roles: [{ role: "web" }] });
    const m = memCopy();
    const load = rolesLoader(
      () => text,
      () => {},
      m.copy,
    );
    load();
    text = null;
    for (let i = 1; i < COPY_DROP_AFTER_MISSES; i++) load();
    expect(m.removes).toBe(0);
    text = JSON.stringify({ roles: [{ role: "web" }] }); // back before the limit: misses reset
    load();
    text = null;
    for (let i = 1; i < COPY_DROP_AFTER_MISSES; i++) load();
    expect(m.removes).toBe(0);
    load();
    expect(m.removes).toBe(1);
    expect(m.text).toBeNull();
    text = "{ broken";
    expect(load().roles).toEqual([]); // no copy any more: no roles
    text = JSON.stringify({ roles: [{ role: "api" }] });
    load();
    expect(m.text).toBe(text); // a new valid file is kept again
  });

  test("a failed copy write keeps the live roles, warns once and is retried", () => {
    const warnings: string[] = [];
    let text = JSON.stringify({ roles: [{ role: "web" }] });
    const m = memCopy();
    m.failWrites = true;
    const load = rolesLoader(
      () => text,
      (w) => warnings.push(w),
      m.copy,
    );
    expect(load().roles.map((r) => r.role)).toEqual(["web"]);
    expect(load().roles.map((r) => r.role)).toEqual(["web"]);
    expect(warnings).toEqual(["roles_copy_failed"]);
    m.failWrites = false;
    load();
    expect(m.text).toBe(text);
    text = JSON.stringify({ roles: [{ role: "web" }, { role: "api" }] });
    m.failWrites = true;
    load();
    expect(warnings).toEqual(["roles_copy_failed", "roles_copy_failed"]);
  });
});

describe("loadRoles: the live file, else the last good copy", () => {
  const good = JSON.stringify({ roles: [{ role: "lead", guard: { denyTools: ["X"] } }] });
  const older = JSON.stringify({ roles: [{ role: "lead" }, { role: "old" }] });

  test("a valid live file (or none) is used as is", () => {
    expect(loadRoles(good, () => ({ text: older, savedAt: null }))).toMatchObject({
      source: "live",
      error: null,
    });
    expect(loadRoles(null, () => ({ text: older, savedAt: null }))).toMatchObject({
      source: "live",
      error: null,
    });
    expect(loadRoles(null, () => ({ text: older, savedAt: null })).cfg.roles).toEqual([]);
  });

  test("an invalid live file falls back to the last good copy and says why", () => {
    const r = loadRoles("{ broken", () => ({ text: good, savedAt: 7 }));
    expect(r.copySavedAt).toBe(7);
    expect(r.source).toBe("last-good");
    expect(r.cfg.roles.map((e) => e.role)).toEqual(["lead"]);
    expect(r.error).toBe("roles.json: not valid JSON");
  });

  test("with no usable copy (missing, invalid, unreadable) there are no roles and the error stays", () => {
    for (const copy of [
      () => null,
      () => ({ text: "[]", savedAt: null }),
      () => {
        throw new Error("EACCES");
      },
    ]) {
      const r = loadRoles("{ broken", copy);
      expect(r.source).toBe("none");
      expect(r.cfg.roles).toEqual([]);
      expect(r.error).toBe("roles.json: not valid JSON");
    }
  });

  test("readRoles: a live file that cannot be read counts as invalid", () => {
    const r = readRoles(
      () => {
        throw new Error("EBUSY");
      },
      () => ({ text: good, savedAt: null }),
    );
    expect(r).toMatchObject({ source: "last-good", error: "roles.json: unreadable" });
  });

  test("the warning gives the copy's age and caps a long error", () => {
    const at = Date.UTC(2026, 10, 28, 9, 15);
    expect(rolesWarning(loadRoles("{", () => ({ text: good, savedAt: at })))).toBe(
      "roles.json invalid (roles.json: not valid JSON): using the last good copy saved 2026-11-28 09:15 UTC",
    );
    expect(rolesWarning(loadRoles("{", () => ({ text: good, savedAt: null })))).toBe(
      "roles.json invalid (roles.json: not valid JSON): using the last good copy",
    );
    expect(rolesWarning(loadRoles(good, () => null))).toBeNull();
    const long = JSON.stringify({ roles: [{ role: `X${"y".repeat(5_000)}` }] });
    const w = rolesWarning(loadRoles(long, () => null)) ?? "";
    expect(w.length).toBeLessThan(300);
    expect(w).toContain('"Xyyy');
  });
});

describe("claimFolder: a role that claims its start folder", () => {
  const cfg = parseRolesConfig(
    JSON.stringify({
      roles: [
        { role: "lead", profile: "work", folder: "C:\\Users\\me", claimFolder: true },
        { role: "web", profile: "work", folder: "C:\\work\\web" },
      ],
    }),
  );
  const at = (over: Partial<{ name: string; profile: string; cwd: string; kind: string }>) => ({
    name: "me-26",
    profile: "work",
    cwd: "C:\\Users\\me",
    kind: "interactive",
    ...over,
  });

  test("reads claimFolder; it defaults to false", () => {
    expect(cfg.roles.map((r) => r.claimFolder)).toEqual([true, false]);
  });

  test("an interactive session started exactly in the folder is claimed, whatever its name", () => {
    expect(folderClaimOf(cfg, at({}))?.role).toBe("lead");
    expect(folderClaimOf(cfg, at({ name: "web", cwd: "c:/users/ME/" }))?.role).toBe("lead");
  });

  test("background sessions, subfolders, other folders and other profiles are not claimed", () => {
    expect(folderClaimOf(cfg, at({ kind: "background" }))).toBeNull();
    expect(folderClaimOf(cfg, at({ cwd: "C:\\Users\\me\\proj" }))).toBeNull();
    expect(folderClaimOf(cfg, at({ cwd: "C:\\Users\\me2" }))).toBeNull();
    expect(folderClaimOf(cfg, at({ cwd: "C:\\work\\web" }))).toBeNull(); // web does not claim
    expect(folderClaimOf(cfg, at({ profile: "home" }))).toBeNull();
    expect(folderClaimOf(cfg, at({ cwd: "" }))).toBeNull();
  });

  test("the claim never changes the session's role, so mail stays name-based", () => {
    expect(roleOfSession(cfg, at({}))).toEqual({ role: "me-26" });
  });

  test("wrongNameIn names the claiming role when the session's own role is another one", () => {
    expect(wrongNameIn(cfg, at({}))).toBe("lead");
    expect(wrongNameIn(cfg, at({ name: "lead" }))).toBeNull();
    expect(wrongNameIn(cfg, at({ name: "two words" }))).toBe("lead");
    expect(wrongNameIn(cfg, at({ kind: "background" }))).toBeNull();
  });

  test("refuses claimFolder that is not a boolean, has no folder, or a folder two roles claim", () => {
    const bad = [
      [{ role: "a", folder: "C:\\x", claimFolder: "yes" }],
      [{ role: "a", claimFolder: true }],
      [
        { role: "a", folder: "C:\\x", claimFolder: true },
        { role: "b", folder: "c:/X/", claimFolder: true },
      ],
    ];
    for (const roles of bad) {
      expect(() => parseRolesConfig(JSON.stringify({ roles }))).toThrow(RolesConfigError);
    }
  });

  test("two roles may claim one folder in different profiles; overlapping profiles are refused", () => {
    const two = parseRolesConfig(
      JSON.stringify({
        roles: [
          { role: "a", profile: "work", folder: "C:\\x", claimFolder: true },
          { role: "b", profile: "home", folder: "c:/X/", claimFolder: true },
        ],
      }),
    );
    const s = { name: "x-1", cwd: "C:\\x", kind: "interactive" };
    expect(folderClaimOf(two, { ...s, profile: "work" })?.role).toBe("a");
    expect(folderClaimOf(two, { ...s, profile: "home" })?.role).toBe("b");
    const anyProfile = [
      { role: "a", folder: "C:\\x", claimFolder: true },
      { role: "b", profile: "home", folder: "C:\\x", claimFolder: true },
    ];
    expect(() => parseRolesConfig(JSON.stringify({ roles: anyProfile }))).toThrow(RolesConfigError);
  });
});

describe("checkList: the open-list check", () => {
  const parse = (v: unknown) =>
    parseRolesConfig(JSON.stringify({ roles: [{ role: "lead", checkList: v }] })).roles[0]
      ?.checkList;

  test("off unless the role turns it on", () => {
    expect(parse(true)).toBe(true);
    expect(parse(false)).toBe(false);
    expect(parse(undefined)).toBe(false);
  });

  test("anything but true or false is refused", () => {
    for (const v of ["yes", 1, null]) {
      expect(() => parse(v)).toThrow("checkList must be true or false");
    }
  });
});
