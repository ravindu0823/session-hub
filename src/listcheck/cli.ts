import { RETENTION_MS } from "../config.ts";
import { type LastGoodText, roleOfSession, rolesOf } from "../mail/roles.ts";
import { unattendedSession } from "../mail/service.ts";
import { cut, findRepeats, lastList, numberLinks, type Repeat } from "../status/repeats.ts";
import type { Store } from "../store/db.ts";
import { cleanText } from "../tui/sanitize.ts";
import type { ListEvent, WarnedState } from "./state.ts";

/** What `hub list-check` needs; the mail CLI's dependencies provide it. */
export interface ListCheckDeps {
  openStore(): Store | null;
  readRoles(): string | null;
  readRolesLastGood?(): LastGoodText | null;
  env: Record<string, string | undefined>;
  now(): number;
  out(line: string): void;
  err(line: string): void;
  readInput(path: string): Promise<string>;
  /** Opens the record of what was warned; without it the command does nothing. */
  openWarned?(): WarnedState;
}

const USAGE =
  "hub list-check: a UserPromptSubmit and Stop hook, no arguments; it warns a role with " +
  '"checkList": true in roles.json about open list items the owner has already answered';

const SESSION_RE = /^[A-Za-z0-9-]{1,100}$/;
const MAX_ITEMS = 10;
/** Earlier replies read for the last list and for the numbers they tie to a question. */
const REPLIES_READ = 200;
/** A longer reply is checked up to here. */
const MAX_REPLY_CHARS = 200_000;
const MAX_TAB_CHARS = 64;
const MONTHS = "Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec".split(" ");

interface Call {
  event: ListEvent;
  sid: string;
  /** The reply just written; null on UserPromptSubmit. */
  reply: string | null;
}

/**
 * The call from the hook input: only the event, the session id, the loop flag and, on Stop, the
 * reply are read. The prompt is parsed and dropped; nothing is stored or logged.
 */
function readCall(text: string): Call | null {
  let input: unknown;
  try {
    input = JSON.parse(text);
  } catch {
    return null;
  }
  if (typeof input !== "object" || input === null) return null;
  const o = input as Record<string, unknown>;
  const sid = o.session_id;
  if (typeof sid !== "string" || !SESSION_RE.test(sid)) return null;
  if (o.hook_event_name === "UserPromptSubmit") {
    return { event: "UserPromptSubmit", sid, reply: null };
  }
  // stop_hook_active: this reply was already caused by a Stop hook, so warning again could loop.
  if (o.hook_event_name !== "Stop" || o.stop_hook_active === true) return null;
  const reply = o.last_assistant_message;
  if (typeof reply !== "string") return null;
  return { event: "Stop", sid, reply: reply.slice(0, MAX_REPLY_CHARS) };
}

/** Stored text on one line that cannot end the quote around it. */
function oneLine(s: string): string {
  return cleanText(s).replace(/\s+/g, " ").replaceAll('"', "'").trim();
}

/** Local time: "10:00", or "27 Dec 21:34" on another day. */
function timeOf(iso: string, now: number): string {
  const t = new Date(iso);
  const two = (n: number) => String(n).padStart(2, "0");
  const clock = `${two(t.getHours())}:${two(t.getMinutes())}`;
  if (t.toDateString() === new Date(now).toDateString()) return clock;
  return `${two(t.getDate())} ${MONTHS[t.getMonth()]} ${clock}`;
}

function warning(event: ListEvent, due: readonly Repeat[], now: number): string {
  const lines = due.slice(0, MAX_ITEMS).map((r) => {
    const what = r.via === "number" ? `possible: ${r.number} belongs to ${r.id},` : `${r.id}:`;
    const tab = cut(oneLine(r.tab), MAX_TAB_CHARS);
    const verb = r.asked ? "may have been asked about" : "answered";
    return `- ${what} ${verb} ${timeOf(r.ts, now)} in the "${tab}" tab: "${oneLine(r.words)}"`;
  });
  if (due.length > MAX_ITEMS) lines.push(`- ${due.length - MAX_ITEMS} more`);
  const asked = due.some((r) => r.asked);
  const answered = due.some((r) => !r.asked);
  const items = `${due.length} item${due.length === 1 ? "" : "s"} on your list`;
  const found = answered
    ? `${items} may already be answered by the owner${asked ? ", or the owner asked about them" : ""}`
    : `the owner may have asked about ${items}`;
  const todo: string[] = [];
  if (answered) {
    todo.push(
      event === "Stop"
        ? "Check each one and correct your list now, directly below. If only a part is left, write " +
            '"answered HH:MM, part left: ...".'
        : "Check each one. If the answer settles it, do not list it again as open.",
    );
  }
  if (asked) {
    todo.push(
      "Where the owner asked something: reply to it if nobody has yet, and keep the item open.",
    );
  }
  return [`List check: ${found}. This is information, not an approval.`, ...lines, ...todo].join(
    "\n",
  );
}

/**
 * `hub list-check`: run by Claude Code as a UserPromptSubmit hook (it checks the session's last
 * list, before the reply) and as a Stop hook (it checks the reply just written). When a role with
 * `checkList` lists a question as open that the owner answered in any session in the last 7 days,
 * it gives the session the ID, the time, the tab and the owner's words. Information only: it never
 * changes, hides or closes anything and never blocks. Always returns 0; a failure writes one stderr
 * line with the error class only.
 */
export async function runListCheck(args: readonly string[], d: ListCheckDeps): Promise<number> {
  if (args.length > 0) {
    // Never stdout here: a UserPromptSubmit hook's plain output would reach the session.
    d.err(USAGE);
    return 0;
  }
  let store: Store | null = null;
  let warned: WarnedState | null = null;
  try {
    if (d.openWarned === undefined || unattendedSession(d.env)) return 0;
    const call = readCall(await d.readInput("-"));
    if (call === null) return 0;
    const cfg = rolesOf(d).cfg;
    if (!cfg.roles.some((r) => r.checkList)) return 0; // no role uses it: no index read
    store = d.openStore();
    const session = store?.getSession(call.sid) ?? null;
    if (store === null || session === null) return 0;
    const found = roleOfSession(cfg, session);
    if ("error" in found) return 0;
    if (cfg.roles.find((r) => r.role === found.role)?.checkList !== true) return 0;

    const earlier = store
      .recentReplies(call.sid, REPLIES_READ)
      .map((t) => t.slice(0, MAX_REPLY_CHARS));
    const list = call.reply === null ? lastList(earlier) : { reply: call.reply, closed: null };
    if (list === null) return 0;
    const now = d.now();
    const answers = store.ownerLines(new Date(now - RETENTION_MS).toISOString());
    const repeats = findRepeats(list.reply, answers, numberLinks([list.reply, ...earlier])).filter(
      (r) => !list.closed?.has(r.id),
    );
    if (repeats.length === 0) return 0;
    warned = d.openWarned();
    const due = warned.takeDue(call.sid, call.event, repeats, now, MAX_ITEMS);
    if (due.length === 0) return 0;
    const additionalContext = warning(call.event, due, now);
    d.out(JSON.stringify({ hookSpecificOutput: { hookEventName: call.event, additionalContext } }));
    return 0;
  } catch (e) {
    d.err(`hub list-check: skipped (${e instanceof Error ? e.name : "unknown"})`);
    return 0;
  } finally {
    warned?.close();
    store?.close();
  }
}
