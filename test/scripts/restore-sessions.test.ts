import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";
import { sysbin } from "../../src/platform/windows/sysbin";

// Runs the real script in Windows PowerShell 5.1 with a fake hub and a fake launcher.
const win = process.platform === "win32";
const SCRIPT = resolve(import.meta.dir, "../../scripts/launcher/restore-sessions.ps1");
const T = 30_000;
// Built from code points so the source holds no quote-like or bidi characters.
const RSQ = String.fromCodePoint(0x2019);
const RLO = String.fromCodePoint(0x202e);

let dir: string;
let work: string;
let calls: string;

/**
 * A fake `hub` as a native process (cmd.exe), so its stdout bytes are decoded the way hub.exe's
 * are: prints the given `sessions last --json` lines as UTF-8; `daemon status` exits `daemon`.
 */
function fakeHub(entries: object[], opts: { daemon?: number; raw?: string } = {}): string {
  const data = join(dir, "entries.json");
  writeFileSync(data, `${opts.raw ?? entries.map((e) => JSON.stringify(e)).join("\n")}\n`);
  const hub = join(dir, "hub.cmd");
  writeFileSync(
    hub,
    [
      "@echo off",
      `if "%1 %2"=="daemon status" exit /b ${opts.daemon ?? 0}`,
      'if not "%1 %2 %3"=="sessions last --json" exit /b 9',
      `type "${data}"`,
      "exit /b 0",
    ].join("\r\n"),
  );
  return hub;
}

/** A fake launcher that appends its arguments as one JSON line, then exits `code`. */
function fakeLauncher(code = 0): string {
  const l = join(dir, "start-role-session.ps1");
  writeFileSync(
    l,
    [
      "param([string]$Role, [string]$Dir, [string]$PromptFile, [string]$ResumeId, [string]$Profile)",
      "$o = [ordered]@{ role = $Role; dir = $Dir; prompt = $PromptFile; resume = $ResumeId; profile = $Profile }",
      `Add-Content -LiteralPath '${calls}' -Encoding UTF8 -Value ($o | ConvertTo-Json -Compress)`,
      `exit ${code}`,
    ].join("\r\n"),
  );
  return l;
}

async function restore(
  args: string[],
  hub: string,
  opts: { launcherCode?: number; promptDir?: string | null } = {},
): Promise<{ code: number; out: string[]; err: string; raw: string }> {
  const promptDir = opts.promptDir === undefined ? join(dir, "prompts") : opts.promptDir;
  const p = Bun.spawn(
    [
      sysbin.powershell(),
      "-NoProfile",
      "-NonInteractive",
      "-ExecutionPolicy",
      "Bypass",
      "-File",
      SCRIPT,
      "-Hub",
      hub,
      "-Launcher",
      fakeLauncher(opts.launcherCode ?? 0),
      ...(promptDir === null ? [] : ["-PromptDir", promptDir]),
      ...args,
    ],
    { stdout: "pipe", stderr: "pipe", windowsHide: true, cwd: dir },
  );
  const [raw, err, code] = await Promise.all([
    new Response(p.stdout).text(),
    new Response(p.stderr).text(),
    p.exited,
  ]);
  return { code, out: raw.split(/\r?\n/).filter((l) => l !== ""), err, raw };
}

const called = (): Record<string, string>[] =>
  existsSync(calls)
    ? readFileSync(calls, "utf8")
        .split(/\r?\n/)
        .filter((l) => l.trim() !== "")
        .map((l) => JSON.parse(l.replace(/^﻿/, "")) as Record<string, string>)
    : [];

/** Parses a printed line with the PowerShell parser (nothing runs) and lists its sub-expressions. */
async function subExpressions(line: string): Promise<string> {
  const file = join(dir, "line.txt");
  writeFileSync(file, line);
  const p = Bun.spawn(
    [
      sysbin.powershell(),
      "-NoProfile",
      "-NonInteractive",
      "-Command",
      `$t = [IO.File]::ReadAllText('${file}'); $e = $null; ` +
        "$a = [Management.Automation.Language.Parser]::ParseInput($t, [ref]$null, [ref]$e); " +
        "@($a.FindAll({ param($n) $n -is [Management.Automation.Language.ParenExpressionAst] -or " +
        "$n -is [Management.Automation.Language.SubExpressionAst] }, $true)).Count",
    ],
    { stdout: "pipe", stderr: "pipe", windowsHide: true },
  );
  return (await new Response(p.stdout).text()).trim();
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "sh-restore-"));
  work = join(dir, "work");
  mkdirSync(join(work, "web"), { recursive: true });
  mkdirSync(join(work, "api"), { recursive: true });
  calls = join(dir, "calls.jsonl");
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

const entry = (role: string, over: object = {}) => ({
  role,
  live: false,
  sessionId: `s-${role}`,
  name: role,
  profile: "claude",
  cwd: join(work, role),
  endedAt: 1,
  folder: null,
  ...over,
});

describe.skipIf(!win)("restore-sessions.ps1", () => {
  test(
    "without -Role it only prints the launcher calls for dead roles",
    async () => {
      const hub = fakeHub([
        entry("api", { profile: "claude-personal" }),
        entry("docs", { sessionId: null, cwd: null, profile: null, name: null }),
        entry("lead", { live: true }),
        entry("web"),
      ]);
      const r = await restore([], hub);
      expect(r.code).toBe(0);
      expect(r.out.find((l) => l.startsWith("& ") && l.includes("-Role api"))).toContain(
        "-ResumeId s-api -Profile personal",
      );
      expect(r.out).toContain("docs: no ended session in the index, start it yourself");
      expect(r.out).toContain("lead: live, not touched");
      expect(r.out.filter((l) => l.startsWith("& "))).toHaveLength(2);
      expect(r.out.at(-1)).toStartWith("Nothing was started.");
      expect(called()).toEqual([]);
      expect(existsSync(join(dir, "prompts"))).toBe(false);
    },
    T,
  );

  test(
    "-Role starts only the named dead roles, with a short prompt without double quotes",
    async () => {
      const hub = fakeHub([entry("api"), entry("lead", { live: true }), entry("web")]);
      const r = await restore(["-Role", "web,lead,ghost"], hub);
      expect(r.code).toBe(0);
      expect(r.out).toContain("ghost: not a role in roles.json, skipped");
      expect(r.out).toContain("lead: live, not touched");
      expect(called()).toEqual([
        {
          role: "web",
          dir: join(work, "web"),
          prompt: join(dir, "prompts", "web.txt"),
          resume: "s-web",
          profile: "claude",
        },
      ]);
      const prompt = readFileSync(join(dir, "prompts", "web.txt"), "utf8");
      expect(prompt).toStartWith("You are web, resumed by restore-sessions");
      expect(prompt).not.toContain('"');
      expect(prompt.charCodeAt(0)).not.toBe(0xfeff);
    },
    T,
  );

  test(
    "-Role with -DryRun prints and starts nothing; a bare role name is not taken as -Role",
    async () => {
      const r = await restore(["-Role", "web", "-DryRun"], fakeHub([entry("web")]));
      expect(r.code).toBe(0);
      expect(r.out.filter((l) => l.startsWith("& "))).toHaveLength(1);
      expect(called()).toEqual([]);
      const positional = await restore(["web"], fakeHub([entry("web")]));
      expect(positional.code).not.toBe(0);
      expect(called()).toEqual([]);
    },
    T,
  );

  test(
    "nothing starts while the daemon is stopped",
    async () => {
      const r = await restore(["-Role", "web"], fakeHub([entry("web")], { daemon: 3 }));
      expect(r.code).not.toBe(0);
      expect(r.err).toContain("the hub daemon is not running");
      expect(called()).toEqual([]);
    },
    T,
  );

  test(
    "a hub line that is not JSON stops the script before anything starts",
    async () => {
      const r = await restore(["-Role", "web"], fakeHub([], { raw: "oops, not json" }));
      expect(r.code).not.toBe(0);
      expect(called()).toEqual([]);
    },
    T,
  );

  test(
    "a folder with a Unicode quote is skipped, and a printed line never holds a sub-expression",
    async () => {
      const evil = join(work, `x${RSQ}(Write-Output PWNED)${RSQ}`);
      mkdirSync(evil, { recursive: true });
      const odd = join(work, "a & (b) [1] {2}");
      mkdirSync(odd, { recursive: true });
      const plain = join(work, "it's");
      mkdirSync(plain, { recursive: true });
      const r = await restore(
        [],
        fakeHub([
          entry("api", { cwd: evil }),
          entry("docs", { cwd: plain }), // ASCII quotes are refused too
          entry("web", { cwd: odd }),
        ]),
      );
      expect(r.out).toContain("api: unexpected folder, skipped");
      expect(r.out).toContain("docs: unexpected folder, skipped");
      expect(r.raw).not.toContain("PWNED");
      const line = r.out.find((l) => l.startsWith("& ")) ?? "";
      expect(line).toContain("-Role web");
      expect(await subExpressions(line)).toBe("0");
    },
    T,
  );

  test(
    "UNC, drive-relative, root-relative and '..' folders are refused before any file system call",
    async () => {
      const r = await restore(
        ["-Role", "api,docs,lead,web"],
        fakeHub([
          entry("api", { cwd: "\\\\203.0.113.9\\share\\x" }),
          entry("docs", { cwd: "C:foo" }),
          entry("lead", { cwd: "\\foo" }),
          entry("web", { cwd: `${join(work, "web")}\\..\\api` }),
        ]),
      );
      for (const role of ["api", "docs", "lead", "web"]) {
        expect(r.out).toContain(`${role}: unexpected folder, skipped`);
      }
      expect(called()).toEqual([]);
    },
    T,
  );

  test(
    "a folder outside the role's roles.json folder is refused",
    async () => {
      const r = await restore(
        ["-Role", "web,api"],
        fakeHub([entry("web", { folder: join(work, "api") }), entry("api", { folder: work })]),
      );
      expect(r.out).toContain(
        "web: the session's folder is outside the role's folder in roles.json, skipped",
      );
      expect(called().map((c) => c.role)).toEqual(["api"]);
    },
    T,
  );

  test(
    "index values with control characters never reach the terminal",
    async () => {
      const r = await restore(
        ["-Role", "api,docs,lead,web"],
        fakeHub([
          entry("api", { sessionId: "s-1; calc" }),
          entry("docs", { profile: "\u001b]0;owned\u0007" }),
          entry("lead", { cwd: `${join(work, "web")}${RLO}` }),
          entry("web", { cwd: join(work, "gone") }),
          entry("Bad Role\u009b"),
        ]),
      );
      expect(r.code).toBe(0);
      expect(r.out).toContain("api: unexpected session id, skipped");
      expect(r.out).toContain("docs: unknown profile, skipped");
      expect(r.out).toContain("lead: unexpected folder, skipped");
      expect(r.out).toContain("web: the session's folder no longer exists, skipped");
      // Line ends (CR LF) are the only control characters allowed; no C1 or bidi controls either.
      const unsafe = [...r.raw].filter((c) => {
        const n = c.codePointAt(0) ?? 0;
        return (
          (n < 0x20 && n !== 0x0a && n !== 0x0d) ||
          (n >= 0x7f && n <= 0x9f) ||
          (n >= 0x202a && n <= 0x202e) ||
          (n >= 0x2066 && n <= 0x2069)
        );
      });
      expect(unsafe).toEqual([]);
      expect(called()).toEqual([]);
    },
    T,
  );

  test(
    "a non-ASCII folder survives the hub's UTF-8 output",
    async () => {
      const z = join(work, "Zoë");
      mkdirSync(z, { recursive: true });
      const r = await restore(["-Role", "web"], fakeHub([entry("web", { cwd: z })]));
      expect(r.code).toBe(0);
      expect(called()[0]?.dir).toBe(z);
    },
    T,
  );

  test(
    "a failing launcher is reported and the script exits 1",
    async () => {
      const r = await restore(["-Role", "web"], fakeHub([entry("web")]), { launcherCode: 1 });
      expect(r.code).toBe(1);
      expect(r.out).toContain("web: the launcher failed (exit code 1)");
    },
    T,
  );

  test(
    "a relative -PromptDir is resolved before it reaches the launcher",
    async () => {
      const r = await restore(["-Role", "web"], fakeHub([entry("web")]), { promptDir: "rel" });
      expect(r.code).toBe(0);
      // Compare real paths: a temp folder can be named by its 8.3 short name (RUNNER~1 on CI).
      const got = called()[0]?.prompt ?? "";
      expect(isAbsolute(got)).toBe(true);
      expect(realpathSync.native(got)).toBe(realpathSync.native(join(dir, "rel", "web.txt")));
      expect(existsSync(join(dir, "rel", "web.txt"))).toBe(true);
    },
    T,
  );

  test(
    "a bad -Role value or a failing hub stops with an error",
    async () => {
      expect((await restore(["-Role", "Web;x"], fakeHub([entry("web")]))).code).not.toBe(0);
      const broken = join(dir, "broken.cmd");
      writeFileSync(broken, "@exit /b 3");
      const r = await restore([], broken);
      expect(r.code).not.toBe(0);
      expect(r.err).toContain("hub sessions last failed with exit code 3");
    },
    T,
  );
});
