import { win32 } from "node:path";

/**
 * A role's tool policy (`guard` in roles.json): what `hub guard` blocks for that role's sessions.
 * Names are exact, or end in `*` to match a prefix; no regular expressions.
 */
export interface RoleGuard {
  /** Tool names to block (e.g. `mcp__browser*`). */
  denyTools: string[];
  /** Agent types to block on the Agent (or Task) tool (e.g. `Explore`, `ops-*`). */
  denyAgents: string[];
  /** Folders the file-writing tools may write under; empty means no limit. */
  writeOnlyUnder: string[];
  /** The text shown to the session when a call is blocked. */
  reason: string;
}

/** The parts of a PreToolUse call the guard looks at; nothing else is read. */
export interface GuardCall {
  tool: string;
  subagentType: string | null;
  path: string | null;
}

const AGENT_TOOLS: ReadonlySet<string> = new Set(["Agent", "Task"]);
const WRITE_TOOLS: ReadonlySet<string> = new Set(["Edit", "Write", "MultiEdit", "NotebookEdit"]);

export function matchesName(pattern: string, name: string): boolean {
  return pattern.endsWith("*") ? name.startsWith(pattern.slice(0, -1)) : name === pattern;
}

/** The folder as compared: resolved, backslashes, lower case, no trailing separator. */
function folderKey(p: string): string {
  return win32
    .resolve(p)
    .replace(/[\\/]+$/, "")
    .toLowerCase();
}

/** True for an absolute path with a drive or a UNC share; "\x" (current drive) does not count. */
function rooted(p: string): boolean {
  return win32.isAbsolute(p) && !/^[\\/](?![\\/])/.test(p);
}

/** `\\?\C:\x` and `\\.\C:\x` as `C:\x`, `\\?\UNC\srv\share` as `\\srv\share`. */
function withoutDevicePrefix(p: string): string {
  const s = p.replaceAll("/", "\\");
  if (/^\\\\\?\\UNC\\/i.test(s)) return `\\\\${s.slice(8)}`;
  if (/^\\\\[?.]\\[A-Za-z]:/.test(s)) return s.slice(4);
  return s;
}

/**
 * True when `a` and `b` are the same absolute folder: case, slashes, a trailing separator, `.` and
 * `..` segments and a `\\?\` or `\\.\` prefix aside. Short (8.3) names, junctions, `subst` drives
 * and mapped drives are compared as text, so they do not match their target.
 */
export function sameFolder(a: string, b: string): boolean {
  const x = withoutDevicePrefix(a);
  const y = withoutDevicePrefix(b);
  return rooted(x) && rooted(y) && folderKey(x) === folderKey(y);
}

/** True when `path` is an absolute path inside (or equal to) one of `folders`. */
export function insideAny(path: string, folders: readonly string[]): boolean {
  if (!rooted(path)) return false; // "\x" has no drive
  const p = folderKey(path);
  return folders.some((f) => {
    const k = folderKey(f);
    return p === k || p.startsWith(`${k}\\`);
  });
}

const MAX_SHOWN_CHARS = 100;

/** C0, DEL, C1, line and paragraph separators, bidi marks, embeddings, overrides and isolates. */
function unsafeToShow(c: number): boolean {
  return (
    c < 0x20 ||
    (c >= 0x7f && c <= 0x9f) ||
    c === 0x200e ||
    c === 0x200f ||
    c === 0x2028 ||
    c === 0x2029 ||
    (c >= 0x202a && c <= 0x202e) ||
    (c >= 0x2066 && c <= 0x2069)
  );
}

/**
 * A name from the hook input as it may be shown back: unsafe characters as `?`, cut after 100
 * characters (code points, so a pair is never split) with `…` added. Only for display: decisions
 * always use the raw name.
 */
function shown(name: string): string {
  const chars = Array.from(name, (ch) => (unsafeToShow(ch.codePointAt(0) ?? 0) ? "?" : ch));
  return chars.length > MAX_SHOWN_CHARS
    ? `${chars.slice(0, MAX_SHOWN_CHARS).join("")}…`
    : chars.join("");
}

/** Why the call is blocked under `guard`, or null when it is allowed. */
export function blockReason(guard: RoleGuard, call: GuardCall): string | null {
  const why = (what: string) => `${guard.reason} (${what})`;
  if (guard.denyTools.some((p) => matchesName(p, call.tool))) {
    return why(`tool ${shown(call.tool)}`);
  }
  if (AGENT_TOOLS.has(call.tool)) {
    const t = call.subagentType ?? "general-purpose"; // the Agent tool's default type
    if (guard.denyAgents.some((p) => matchesName(p, t))) return why(`agent type ${shown(t)}`);
  }
  if (WRITE_TOOLS.has(call.tool) && guard.writeOnlyUnder.length > 0) {
    if (call.path === null || !insideAny(call.path, guard.writeOnlyUnder)) {
      return why(`${call.tool} outside ${guard.writeOnlyUnder.join(", ")}`); // a fixed tool name
    }
  }
  return null;
}
