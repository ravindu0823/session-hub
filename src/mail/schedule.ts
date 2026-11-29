/**
 * Schedules: timed mail the daemon sends from the hub to a role (`schedules` in roles.json), so the
 * role's doorbell wakes its session at set local times. Nothing is stored beside the mail itself:
 * a slot counts as sent when the hub's last scheduled mail on the schedule's thread is at or after
 * it. A clock set back past a sent mail skips the slots up to that mail's time (accepted: rare, and
 * the next slot after it is sent normally).
 */

import type { Store } from "../store/db.ts";
import type { RolesConfig, Schedule } from "./roles.ts";

const MIN = 60_000;
const DAY = 86_400_000;
/** A slot sent more than this long after its time is marked late (the PC slept or the daemon was down). */
const LATE_AFTER_MS = 10 * MIN;

/** The local UTC offset in minutes at a UTC instant (UTC+05:30 gives 330). */
export type OffsetOf = (utcMs: number) => number;

/** The PC's local offset at `utcMs`, from the system time zone. */
export const localOffset: OffsetOf = (utcMs) => -new Date(utcMs).getTimezoneOffset() || 0;

/** UTC ms of a local wall-clock time, using the offset in force at that instant (DST safe). */
function utcOfWall(wallMs: number, offsetOf: OffsetOf): number {
  const guess = wallMs - offsetOf(wallMs) * MIN;
  return wallMs - offsetOf(guess) * MIN;
}

/** UTC ms of the latest `HH:MM` slot at or before `now` in local time; never more than a day old. */
export function dueSlot(at: readonly string[], now: number, offsetOf: OffsetOf): number | null {
  const wallNow = now + offsetOf(now) * MIN;
  const dayStart = Math.floor(wallNow / DAY) * DAY;
  let best: number | null = null;
  for (const t of at) {
    const m = /^(\d\d):(\d\d)$/.exec(t);
    if (m === null) throw new Error(`bad slot time ${t}`); // parsing guarantees HH:MM
    const minutes = Number(m[1]) * 60 + Number(m[2]);
    for (const day of [dayStart, dayStart - DAY]) {
      const slot = utcOfWall(day + minutes * MIN, offsetOf);
      if (slot <= now && (best === null || slot > best)) best = slot;
    }
  }
  return best;
}

function hhmm(utcMs: number, offsetOf: OffsetOf): string {
  return new Date(utcMs + offsetOf(utcMs) * MIN).toISOString().slice(11, 16);
}

/** The thread a schedule's mail goes on. */
export function scheduleThread(s: Schedule): string {
  return `sched:${s.id}`;
}

/**
 * Sends each schedule's due slot once: skipped when the hub's last scheduled mail on the thread is
 * at or after the slot (already sent) or still queued (its doorbell rings already). Returns how
 * many mails it sent. Runs inside the caller's transaction.
 */
export function fireSchedules(
  store: Store,
  cfg: RolesConfig,
  now: number,
  offsetOf: OffsetOf = localOffset,
): number {
  const mail = store.mail();
  let sent = 0;
  for (const s of cfg.schedules) {
    const slot = dueSlot(s.at, now, offsetOf);
    if (slot === null) continue;
    const last = mail.lastScheduled(scheduleThread(s));
    if (last !== null && (last.createdAt >= slot || last.state === "queued")) continue;
    const when =
      now - slot > LATE_AFTER_MS
        ? `scheduled ${hhmm(slot, offsetOf)}, late: sent ${hhmm(now, offsetOf)}`
        : `scheduled ${hhmm(slot, offsetOf)}`;
    mail.insert({
      thread: scheduleThread(s),
      fromRole: "hub",
      fromSession: null,
      toRole: s.to,
      kind: "task",
      body: `${s.body}\n\n${when}`,
      evidence: null,
      createdAt: now,
      expiresAt: now + cfg.expiryMs,
    });
    sent++;
  }
  return sent;
}

/**
 * `hub roles` lines: each schedule with its times and its last send, a warning when no role entry
 * and no live session can take its mail, and each dropped schedule's problem. Never the body.
 */
export function scheduleLines(
  store: Store,
  cfg: RolesConfig,
  knownRoles: ReadonlySet<string>,
  offsetOf: OffsetOf = localOffset,
): string[] {
  const out: string[] = [];
  for (const s of cfg.schedules) {
    const last = store.mail().lastScheduled(scheduleThread(s));
    const sent =
      last === null ? "never sent" : `last sent ${hhmm(last.createdAt, offsetOf)} (${last.state})`;
    const nobody = knownRoles.has(s.to)
      ? ""
      : `; no role ${s.to} in roles.json and no live session: nobody takes this mail`;
    out.push(`schedule ${s.id} to ${s.to} at ${s.at.join(", ")}; ${sent}${nobody}`);
  }
  for (const p of cfg.scheduleProblems) out.push(`schedule problem: ${p}`);
  return out;
}
