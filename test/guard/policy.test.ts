import { describe, expect, test } from "bun:test";
import {
  blockReason,
  insideAny,
  matchesName,
  type RoleGuard,
  sameFolder,
} from "../../src/guard/policy";

const guard: RoleGuard = {
  denyTools: ["mcp__ops*", "mcp__vault__exec", "WebFetch"],
  denyAgents: ["ops-*", "general-purpose", "Explore"],
  writeOnlyUnder: ["C:\\work\\notes", "C:/Users/me/memory/"],
  reason: "coordinator only: delegate",
};
const call = (tool: string, more: { subagentType?: string; path?: string } = {}) => ({
  tool,
  subagentType: more.subagentType ?? null,
  path: more.path ?? null,
});

describe("matchesName", () => {
  test("exact, or a prefix with a trailing star", () => {
    expect(matchesName("Explore", "Explore")).toBe(true);
    expect(matchesName("Explore", "Explorer")).toBe(false);
    expect(matchesName("ops-*", "ops-main")).toBe(true);
    expect(matchesName("ops-*", "xops-main")).toBe(false);
    expect(matchesName("*", "anything")).toBe(true);
  });
});

describe("insideAny", () => {
  test("inside, equal, case and slash differences", () => {
    expect(insideAny("C:\\work\\notes\\a.md", guard.writeOnlyUnder)).toBe(true);
    expect(insideAny("c:/WORK/notes", guard.writeOnlyUnder)).toBe(true);
    expect(insideAny("C:\\Users\\me\\memory\\x\\y.md", guard.writeOnlyUnder)).toBe(true);
  });

  test("a sibling with the same prefix, a climb out, relative and driveless paths are outside", () => {
    expect(insideAny("C:\\work\\notes-old\\a.md", guard.writeOnlyUnder)).toBe(false);
    expect(insideAny("C:\\work\\notes\\..\\secret.md", guard.writeOnlyUnder)).toBe(false);
    expect(insideAny("notes\\a.md", guard.writeOnlyUnder)).toBe(false);
    expect(insideAny("\\work\\notes\\a.md", guard.writeOnlyUnder)).toBe(false);
    expect(insideAny("D:\\work\\notes\\a.md", guard.writeOnlyUnder)).toBe(false);
  });
});

describe("sameFolder", () => {
  test("case, slashes, a trailing separator, dot segments and device prefixes aside", () => {
    expect(sameFolder("C:\\Users\\me", "c:/users/ME/")).toBe(true);
    expect(sameFolder("C:\\Users\\x\\..\\me", "C:\\Users\\me")).toBe(true);
    expect(sameFolder("\\\\?\\C:\\Users\\me", "C:\\Users\\me")).toBe(true);
    expect(sameFolder("\\\\.\\C:\\Users\\me", "C:\\Users\\me")).toBe(true);
    expect(sameFolder("\\\\?\\UNC\\srv\\share\\me", "\\\\srv\\share\\me")).toBe(true);
    expect(sameFolder("C:\\", "c:/")).toBe(true);
  });

  test("subfolders, siblings, relative, drive-relative, driveless and empty paths never match", () => {
    expect(sameFolder("C:\\Users\\me\\proj", "C:\\Users\\me")).toBe(false);
    expect(sameFolder("C:\\Users\\me2", "C:\\Users\\me")).toBe(false);
    expect(sameFolder("me", "C:\\Users\\me")).toBe(false);
    expect(sameFolder("C:me", "C:\\Users\\me")).toBe(false);
    expect(sameFolder("C:", "C:\\")).toBe(false);
    expect(sameFolder("\\Users\\me", "C:\\Users\\me")).toBe(false);
    expect(sameFolder("", "C:\\Users\\me")).toBe(false);
  });
});

describe("blockReason", () => {
  test("denied tools, by name or prefix, with the reason", () => {
    expect(blockReason(guard, call("mcp__ops-live__deploy"))).toBe(
      "coordinator only: delegate (tool mcp__ops-live__deploy)",
    );
    expect(blockReason(guard, call("mcp__vault__exec"))).not.toBeNull();
    expect(blockReason(guard, call("mcp__vault__list_handles"))).toBeNull();
    expect(blockReason(guard, call("Read"))).toBeNull();
    expect(blockReason(guard, call("Bash"))).toBeNull();
  });

  test("agent types on Agent and Task; no type means general-purpose", () => {
    expect(blockReason(guard, call("Agent", { subagentType: "ops-main" }))).toContain(
      "agent type ops-main",
    );
    expect(blockReason(guard, call("Task", { subagentType: "Explore" }))).not.toBeNull();
    expect(blockReason(guard, call("Agent"))).toContain("agent type general-purpose");
    expect(blockReason(guard, call("Agent", { subagentType: "reviewer" }))).toBeNull();
    expect(blockReason(guard, call("Read", { subagentType: "Explore" }))).toBeNull();
  });

  test("writes only under the listed folders; a write with no path is blocked", () => {
    expect(blockReason(guard, call("Write", { path: "C:\\work\\notes\\a.md" }))).toBeNull();
    expect(blockReason(guard, call("Edit", { path: "C:\\repo\\src\\a.ts" }))).toContain(
      "Edit outside",
    );
    expect(blockReason(guard, call("NotebookEdit", { path: "C:\\repo\\n.ipynb" }))).not.toBeNull();
    expect(blockReason(guard, call("MultiEdit"))).not.toBeNull();
    expect(blockReason(guard, call("Read", { path: "C:\\repo\\src\\a.ts" }))).toBeNull();
  });

  test("names from the call are shown capped at 100 characters, control characters replaced", () => {
    const all: RoleGuard = { ...guard, denyTools: ["*"], denyAgents: ["*"] };
    const long = `ops-${"x".repeat(500)}`;
    const agent = blockReason({ ...all, denyTools: [] }, call("Agent", { subagentType: long }));
    expect(agent).toContain(`agent type ${long.slice(0, 100)}…`);
    expect(agent).not.toContain("x".repeat(101));
    const tool = blockReason(all, call("mcp__a\u001b[31m\nb"));
    expect(tool).toContain("tool mcp__a?[31m?b");
    // biome-ignore lint/suspicious/noControlCharactersInRegex: the test looks for control characters
    expect(tool).not.toMatch(/[\u0000-\u001f\u007f]/);
  });

  test("exactly 100 characters are shown whole; 101 are cut with an ellipsis", () => {
    const none = { ...guard, denyTools: [], denyAgents: ["*"] };
    const t100 = "a".repeat(100);
    expect(blockReason(none, call("Agent", { subagentType: t100 }))).toContain(
      `agent type ${t100})`,
    );
    expect(blockReason(none, call("Agent", { subagentType: `${t100}b` }))).toContain(
      `agent type ${t100}…)`,
    );
  });

  test("C1, separators and bidi controls are replaced; a surrogate pair is never split", () => {
    const none = { ...guard, denyTools: [], denyAgents: ["*"] };
    const odd = ["x", 0x85, 0x2028, 0x202e, 0x2066, 0x200f].map((c) =>
      typeof c === "number" ? String.fromCodePoint(c) : c,
    );
    expect(blockReason(none, call("Agent", { subagentType: odd.join("") }))).toContain(
      "agent type x?????)",
    );
    const emoji = String.fromCodePoint(0x1f600);
    const r = blockReason(none, call("Agent", { subagentType: emoji.repeat(101) })) ?? "";
    expect(r).toContain(`${emoji.repeat(100)}…`);
    expect(Array.from(r).every((ch) => ch.length === 2 || !/[\ud800-\udfff]/.test(ch))).toBe(true);
  });

  test("the cap only changes what is shown: a long name still matches its pattern", () => {
    const longTool = `mcp__${"a".repeat(120)}`;
    const g = { ...guard, denyTools: [`mcp__${"a".repeat(120)}`] };
    expect(blockReason(g, call(longTool))).not.toBeNull();
    expect(blockReason(g, call(`${longTool}b`))).toBeNull();
  });

  test("an empty policy blocks nothing", () => {
    const none: RoleGuard = { denyTools: [], denyAgents: [], writeOnlyUnder: [], reason: "x" };
    for (const c of [call("Agent"), call("Write", { path: "Z:\\a" }), call("mcp__ops__x")]) {
      expect(blockReason(none, c)).toBeNull();
    }
  });
});
