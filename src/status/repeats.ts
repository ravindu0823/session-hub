/**
 * Which questions a session still lists as open although the owner has answered them. Information
 * only: it finds the owner's words, the reader decides whether a part is left. Only IDs with a
 * family prefix ("AB-Q1") are checked; short ones ("P0", "Q1") name too many other things.
 */
import { answeredIds } from "./answered";

/** One stored message of the owner: when, in which session, and the text. `ts` is ISO UTC. */
export interface OwnerLine {
  ts: string;
  tab: string;
  text: string;
  /** The session's first owner message, which can be a start brief. */
  first: boolean;
}

/** An open list item the owner has an answer for. */
export interface Repeat {
  id: string;
  ts: string;
  tab: string;
  /** The owner's line, cut at MAX_WORDS characters. */
  words: string;
  /** "number": the list named only a number that an earlier reply tied to the ID. */
  via: "id" | "number";
  number: string | null;
  /** The words after the ID start like a question, so the item is probably still open. */
  asked: boolean;
}

const MAX_WORDS = 120;
/** A number belongs to the ID at most this many characters before it. */
const MAX_LINK_GAP = 60;

const FAMILY_ID = /(?<![A-Za-z0-9-])(?:[A-Z][A-Z0-9]{0,7}-)+[A-Z]{0,7}\d{1,6}(?![A-Za-z0-9])/g;
const LONG_NUMBER = /(?<![A-Za-z0-9.-])\d{5,9}(?![A-Za-z0-9-]|\.\d)/g;

// Any whitespace run is matched by one quantifier only: two in a row would backtrack over it.
const OPEN_HEADING =
  /^\s{0,3}(?:(#{1,6})\s*(?:\*+\s*)?|\*\*\s*)(?:next steps?|what['\u2019]s remaining|waiting on you)\b:?\**:?/i;
const HASH_HEADING = /^\s{0,3}(#{1,6})\s/;
/** A line that is one bold span and nothing else. */
const BOLD_LINE = /^\*\*[^*]{1,200}\*\*:?\s*$/;
/** A group header of the status template: "🟢 **Here**", "**✅ Settled**", "### 🔴 Urgent". */
const GROUP = /^(?:#{1,6}\s{1,3})?(?:\*\*)?(\u{1F534}|\u{1F7E1}|\u{1F7E2}|\u26AA|\u2705)/u;
const SETTLED = "\u2705";
/** "- ✅ Settled": the lines indented under it are settled too. */
const SETTLED_BULLET = /^(\s{0,40})(?:\d{1,3}[.)]|[-*\u2022])\s{1,4}(?:\*\*)?\u2705/;
const BULLET = /^\s{0,40}(?:\d{1,3}[.)]|[-*\u2022])\s/;
/** After the list, a line at the margin is an item only when it starts like one. */
const MARGIN_ITEM = /^(?:\*\*|(?:[A-Z][A-Z0-9]{0,7}-)+[A-Z]{0,7}\d{1,6}:)/;
const FENCE = /^\s{0,12}```/;
const STILL_OPEN = /still open/i;
/** "Still open:" with its list on the lines below. */
const STILL_OPEN_ABOVE = /^still open\**:\**\s*$/i;
/** "AB-Q1 and AB-Q2 are still open": the IDs stand before it. */
const ARE_STILL_OPEN = /\b(?:is|are) $/i;
const NEGATED =
  /\b(?:not|never|nothing|until|unless|[a-z]{2,6}n['\u2019]t)\b[^.,;:]{0,30}?\b(?:answered|settled)\b/gi;
const CLOSED = /\u2705|~~|\banswered\b|\bsettled\b|\bpart left\b/i;

const PASTED = /<pasted_content\b[^>]{0,200}>[\s\S]*?(?:<\/pasted_content\b[^>]{0,200}>|$)/g;
/** The message another session wrote to start this one; only a session's first message is one. */
const START_BRIEF = /^\s*You are [`*"']{0,3}[\w.-]{1,64}[`*"']{0,3}[ ,(]/;
/** An ID in any letter case; it is written in upper case before it is read. */
const ANY_CASE_ID = /(?<![A-Za-z0-9-])[a-z][a-z0-9]{0,7}-[a-z0-9-]{0,40}\d(?![A-Za-z0-9])/gi;
/**
 * "AB-Q1, 2 and 3 yes": numbers that follow an ID and share its stem. Only when the line ends there
 * or goes on like an answer: "AB-Q1, 2 replicas" and "AB-Q1, 10:30" name something else.
 */
const SHORTHAND =
  /(?<![A-Za-z0-9-])((?:[A-Z][A-Z0-9]{0,7}-)+[A-Z]{0,7})(\d{1,6})((?:\s{0,3}(?:,\s{0,3}and\b|,|&|\/|\+|and\b)\s{0,3}\d{1,4}(?![A-Za-z0-9-]))+)(?=\s{0,3}(?:$|[:.;)](?!\d)|(?:,|&|\/|\+|and\b)(?!\s{0,3}(?:and\s{0,3})?\d)|(?:yes|no|ok|okay|go|done|approved?|are|all|both|skip|leave|later|stop)\b))/gi;

/** What may stand between an ID and the words about it. */
const AFTER_ID = /^(?:[\s*_`"'.:;,)&/+\u2013\u2014-]|and\b)+/i;
/** "will do later", "do that" and "did it" are answers, so a helper verb needs its subject. */
const ASKS =
  /^(?:(?:what|why|who|whose|which|when|where|how)(?:['\u2019]?s)?\b|(?:is|are|was|were|does|did|can|could|should|would)\s+(?:you|we|i|they|he|she|there|these|those|the)\b|(?:is|was|does|can|could|should|would)\s+(?:it|this|that)\b|do\s+(?:you|we|i|they)\b|(?:show|tell)\s+me\b|explain\b)/i;

/** Whether the words about `id` on this line start like a question; "AB-Q1, AB-Q2 why" asks about both. */
function asksAbout(line: string, id: string): boolean {
  const found = [...line.matchAll(FAMILY_ID)];
  // A range names IDs that are not written out: its words are the ones after the last ID.
  const at = found.findIndex((m) => m[0] === id);
  for (let i = at === -1 ? found.length - 1 : at; i >= 0 && i < found.length; i++) {
    const m = found[i] as RegExpMatchArray;
    const words = line
      .slice((m.index ?? 0) + m[0].length, found[i + 1]?.index)
      .replace(AFTER_ID, "");
    if (words !== "") return ASKS.test(words);
  }
  return false;
}

const idsIn = (line: string): string[] => line.match(FAMILY_ID) ?? [];
const isOpen = (line: string): boolean => !CLOSED.test(line.replace(NEGATED, ""));
const indentOf = (line: string): number => line.length - line.trimStart().length;

/** At most `max` characters, never half of a surrogate pair at the end. */
export const cut = (s: string, max: number): string =>
  s.slice(0, max).replace(/[\uD800-\uDBFF]$/, "");

/** The lines of a reply outside code blocks. */
function proseLines(reply: string): string[] {
  let fenced = false;
  return reply.split(/\r?\n/).filter((line) => {
    if (!FENCE.test(line)) return !fenced;
    fenced = !fenced;
    return false;
  });
}

/** The lines of a reply that present something as open. */
export function openLines(reply: string): string[] {
  const out: string[] = [];
  const push = (line: string): void => {
    if (line.trim() !== "" && isOpen(line)) out.push(line);
  };
  let inSection = false;
  /** The section heading's number of "#"; 0 for a bold one. */
  let level = 0;
  let settled = false;
  /** Lines indented deeper than this stand under a settled bullet. */
  let settledIndent = Number.POSITIVE_INFINITY;
  /** Where the list is: no bullet yet, inside it, or after a blank line that followed it. */
  let list: "before" | "in" | "after" = "before";
  const enter = (hashes: number): void => {
    inSection = true;
    level = hashes;
    settled = false;
    settledIndent = Number.POSITIVE_INFINITY;
    list = "before";
  };
  for (const line of proseLines(reply)) {
    const heading = OPEN_HEADING.exec(line);
    if (heading) {
      enter(heading[1]?.length ?? 0);
      push(line.slice(heading[0].length));
      continue;
    }
    if (inSection) {
      if (line.trim() === "") {
        if (list === "in") list = "after";
        continue;
      }
      const named = idsIn(line).length > 0;
      const hashes = HASH_HEADING.exec(line)?.[1]?.length ?? 0;
      if (!named && (hashes > 0 ? level === 0 || hashes <= level : BOLD_LINE.test(line))) {
        // A group header is bold too, and it goes on with the section.
        if (hashes > 0 || !GROUP.test(line)) inSection = false;
      }
      if (inSection) {
        const mark = GROUP.exec(line)?.[1];
        if (hashes > 0 || (mark !== undefined && (!named || mark !== SETTLED))) {
          settled = mark === SETTLED;
          list = "before";
        }
        if (indentOf(line) > settledIndent) continue;
        const bullet = SETTLED_BULLET.exec(line);
        settledIndent = bullet ? (bullet[1] ?? "").length : Number.POSITIVE_INFINITY;
        if (BULLET.test(line)) list = "in";
        const afterList = list === "after" && indentOf(line) === 0 && !MARGIN_ITEM.test(line);
        if (!settled && !afterList && (named || (mark === undefined && hashes === 0))) push(line);
        continue;
      }
    }
    const at = line.search(STILL_OPEN);
    if (at === -1) continue;
    const rest = line.slice(at);
    const before = line.slice(0, at);
    if (STILL_OPEN_ABOVE.test(rest)) enter(0);
    else if (ARE_STILL_OPEN.test(before)) push(line.slice(before.lastIndexOf(". ") + 1));
    else push(rest);
  }
  return out;
}

/** The IDs on the lines of a reply that call something answered or done. */
const closedIds = (reply: string): string[] =>
  proseLines(reply)
    .filter((line) => !isOpen(line))
    .flatMap(idsIn);

/**
 * The newest reply with a list, also when nothing on it is open any more, and the IDs the replies
 * after it call answered. `replies` is newest first; null when there is no list.
 */
export function lastList(
  replies: readonly string[],
): { reply: string; closed: ReadonlySet<string> } | null {
  const at = replies.findIndex(
    (r) =>
      proseLines(r).some((line) => OPEN_HEADING.test(line)) ||
      openLines(r).some((line) => idsIn(line).length > 0 || line.search(LONG_NUMBER) !== -1),
  );
  const reply = replies[at];
  if (reply === undefined) return null;
  return { reply, closed: new Set(replies.slice(0, at).flatMap(closedIds)) };
}

/**
 * Which ID a long number stands for ("AB-Q1 (order 48213)"), read from earlier replies, newest first.
 * The number belongs to the nearest ID before it on its line, unless that list item has ended.
 */
export function numberLinks(replies: readonly string[]): Map<string, string> {
  const out = new Map<string, string>();
  for (const reply of replies) {
    for (const line of reply.split(/\r?\n/)) {
      const found = [...line.matchAll(FAMILY_ID)];
      if (found.length === 0) continue;
      let next = 0;
      for (const n of line.matchAll(LONG_NUMBER)) {
        while (next < found.length && (found[next]?.index ?? 0) < n.index) next++;
        const id = found[next - 1];
        if (id === undefined || out.has(n[0])) continue;
        const end = id.index + id[0].length;
        if (n.index - end > MAX_LINK_GAP) continue;
        if (/;|\)\s?,/.test(line.slice(end, n.index))) continue;
        out.set(n[0], id[0]);
      }
    }
  }
  return out;
}

/** The owner's own lines of a message, with every ID written out in full. */
function answerLines({ text, first }: OwnerLine): { words: string; full: string }[] {
  if (first && START_BRIEF.test(text)) return [];
  return text
    .replace(PASTED, "\n")
    .split(/\r?\n/)
    .map((line) => ({
      words: cut(line.trim(), MAX_WORDS),
      full: line
        .replace(ANY_CASE_ID, (id) => id.toUpperCase())
        .replace(
          SHORTHAND,
          (_all, stem: string, one: string, more: string) =>
            stem + one + more.replace(/\d+/g, (n) => stem + n),
        ),
    }));
}

/**
 * The open items of `reply` that `answers` already answer, with the newest answer of each. A line
 * that asks something counts only when there is no answer.
 */
export function findRepeats(
  reply: string,
  answers: readonly OwnerLine[],
  links: ReadonlyMap<string, string>,
): Repeat[] {
  const open = openLines(reply);
  /** ID to the number the list used for it, or null when the list names the ID itself. */
  const listed = new Map<string, string | null>();
  for (const line of open) for (const id of idsIn(line)) listed.set(id, null);
  for (const line of open) {
    for (const [n] of line.matchAll(LONG_NUMBER)) {
      const id = links.get(n);
      if (id !== undefined && !listed.has(id)) listed.set(id, n);
    }
  }
  if (listed.size === 0) return [];
  const all = [...listed.keys()];
  type Said = { words: string; asked: boolean };
  const newest = new Map<string, Said & { ts: string; tab: string }>();
  for (const answer of answers) {
    const { ts, tab } = answer;
    /** The last line about an ID wins: "AB-Q1 yes", then "AB-Q1 no, stop". */
    const said = new Map<string, Said>();
    for (const { words, full } of answerLines(answer)) {
      for (const id of answeredIds(all, [full])) {
        const asked = asksAbout(full, id);
        if (!asked || said.get(id)?.asked !== false) said.set(id, { words, asked });
      }
    }
    for (const [id, now] of said) {
      const known = newest.get(id);
      if (known === undefined || (known.asked === now.asked ? ts > known.ts : known.asked)) {
        newest.set(id, { ts, tab, ...now });
      }
    }
  }
  return all.flatMap((id) => {
    const hit = newest.get(id);
    const number = listed.get(id) ?? null;
    return hit ? [{ id, ...hit, via: number === null ? "id" : "number", number } as const] : [];
  });
}
