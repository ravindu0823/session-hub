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
}

const MAX_WORDS = 120;
/** A number belongs to the ID at most this many characters before it. */
const MAX_LINK_GAP = 60;

const FAMILY_ID = /(?<![A-Za-z0-9-])(?:[A-Z][A-Z0-9]{0,7}-)+[A-Z]{0,7}\d{1,6}(?![A-Za-z0-9])/g;
const LONG_NUMBER = /(?<![A-Za-z0-9.-])\d{5,9}(?![A-Za-z0-9-]|\.\d)/g;

const OPEN_HEADING =
  /^\s{0,3}(?:#{1,6}\s*\**|\*\*)\s*(?:next steps?|what['\u2019]s remaining|waiting on you)\b:?\**:?/i;
const HASH_HEADING = /^\s{0,3}#{1,6}\s/;
/** A line that is one bold span and nothing else. */
const BOLD_LINE = /^\*\*[^*]{1,200}\*\*:?\s*$/;
/** A group header of the status template: "🟢 **Here**", "**✅ Settled**". */
const GROUP = /^(?:\*\*)?(\u{1F534}|\u{1F7E1}|\u{1F7E2}|\u26AA|\u2705)/u;
const SETTLED = "\u2705";
const STILL_OPEN = /still open/i;
const NEGATED = /\b(?:not|never|nothing)\s+(?:yet\s+|been\s+){0,2}(?:answered|settled)\b/gi;
const CLOSED = /\u2705|~~|\banswered\b|\bsettled\b|\bpart left\b/i;

const PASTED = /<pasted_content\b[^>]{0,200}>[\s\S]*?(?:<\/pasted_content\b[^>]{0,200}>|$)/g;
/** The first message another session wrote when it started this one. */
const START_BRIEF = /^\s*You are [\w.-]{1,64}[ ,(]/;
/** An ID in any letter case; it is written in upper case before it is read. */
const ANY_CASE_ID = /(?<![A-Za-z0-9-])[a-z][a-z0-9]{0,7}-[a-z0-9-]{0,40}\d(?![A-Za-z0-9])/gi;
/** "AB-Q1, 2 and 3": numbers that follow an ID and share its stem. */
const SHORTHAND =
  /(?<![A-Za-z0-9-])((?:[A-Z][A-Z0-9]{0,7}-)+[A-Z]{0,7})(\d{1,6})((?:\s{0,3}(?:,\s{0,3}and\b|,|&|\/|\+|and\b)\s{0,3}\d{1,4}(?![A-Za-z0-9-]))+)/g;

const idsIn = (line: string): string[] => line.match(FAMILY_ID) ?? [];
const isOpen = (line: string): boolean => !CLOSED.test(line.replace(NEGATED, ""));

/** The lines of a reply that present something as open. */
export function openLines(reply: string): string[] {
  const out: string[] = [];
  const push = (line: string): void => {
    if (line.trim() !== "" && isOpen(line)) out.push(line);
  };
  let inSection = false;
  let settled = false;
  for (const line of reply.split(/\r?\n/)) {
    const heading = OPEN_HEADING.exec(line);
    if (heading) {
      inSection = true;
      settled = false;
      push(line.slice(heading[0].length));
      continue;
    }
    if (inSection) {
      const mark = GROUP.exec(line)?.[1];
      const named = idsIn(line).length > 0;
      if (mark !== undefined && !named) {
        settled = mark === SETTLED;
      } else if (!named && (HASH_HEADING.test(line) || BOLD_LINE.test(line))) {
        inSection = false;
      } else if (!settled) {
        push(line);
        continue;
      }
      if (inSection) continue;
    }
    const at = line.search(STILL_OPEN);
    if (at !== -1) push(line.slice(at));
  }
  return out;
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
function answerLines(text: string): { words: string; full: string }[] {
  if (START_BRIEF.test(text)) return [];
  return text
    .replace(PASTED, "\n")
    .split(/\r?\n/)
    .map((line) => ({
      words: line.trim().slice(0, MAX_WORDS),
      full: line
        .replace(ANY_CASE_ID, (id) => id.toUpperCase())
        .replace(
          SHORTHAND,
          (_all, stem: string, first: string, more: string) =>
            stem + first + more.replace(/\d+/g, (n) => stem + n),
        ),
    }));
}

/** The open items of `reply` that `answers` already answer, with the newest answer of each. */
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
  const newest = new Map<string, { ts: string; tab: string; words: string }>();
  for (const { ts, tab, text } of answers) {
    for (const { words, full } of answerLines(text)) {
      for (const id of answeredIds(all, [full])) {
        const known = newest.get(id);
        if (known === undefined || ts > known.ts) newest.set(id, { ts, tab, words });
      }
    }
  }
  return all.flatMap((id) => {
    const hit = newest.get(id);
    const number = listed.get(id) ?? null;
    return hit ? [{ id, ...hit, via: number === null ? "id" : "number", number } as const] : [];
  });
}
