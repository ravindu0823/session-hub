/**
 * Schedules: timed mail the daemon sends from the hub to a role (`schedules` in roles.json), so the
 * role's doorbell wakes its session at set local times. Nothing is stored beside the mail itself:
 * a slot counts as sent when the hub's last mail on the schedule's thread is at or after it.
 */

import type { Store } from "../store/db.ts";
import { HUB_ROLE, type RolesConfig, type Schedule } from "./roles.ts";

const MIN = 60_000;
const DAY = 86_400_000;
/** A slot sent this long after its time is marked late (the PC slept or the daemon was down). */
const LATE_AFTER_MS = 10 * MIN;

/** The local UTC offset in minutes at `now` (UTC+05:30 gives 330). */
export function localOffsetMinutes(now: number): number {
  return -new Date(now).getTimezoneOffset();
}

/** UTC ms of the latest `HH:MM` slot at or before `now` in local time; it is never 24 h old. */
export function dueSlot(at: readonly string[], now: number, offsetMinutes: number): number | null {
  const localNow = now + offsetMinutes * MIN;
  const dayStart = Math.floor(localNow / DAY) * DAY;
  let best: number | null = null;
  for (const t of at) {
    const [h, m] = t.split(":").map(Number);
    if (h === undefined || m === undefined) continue;
    const today = dayStart + (h * 60 + m) * MIN;
    const slot = today <= localNow ? today : today - DAY;
    if (best === null || slot > best) best = slot;
  }
  return best === null ? null : best - offsetMinutes * MIN;
}

function hhmm(utcMs: number, offsetMinutes: number): string {
  return new Date(utcMs + offsetMinutes * MIN).toISOString().slice(11, 16);
}

/** The thread a schedule's mail goes on. */
export function scheduleThread(s: Schedule): string {
  return `sched:${s.id}`;
}

/**
 * Sends each schedule's due slot once: skipped when the hub's last mail on the thread is at or after
 * the slot (already sent) or still queued (its doorbell rings already, so mail never piles up).
 * Returns how many mails it sent. Runs inside the caller's transaction.
 */
export function fireSchedules(
  store: Store,
  cfg: RolesConfig,
  now: number,
  offsetMinutes: number = localOffsetMinutes(now),
): number {
  const mail = store.mail();
  let sent = 0;
  for (const s of cfg.schedules) {
    const slot = dueSlot(s.at, now, offsetMinutes);
    if (slot === null) continue;
    const last = mail.lastOnThread(scheduleThread(s), HUB_ROLE);
    if (last !== null && (last.createdAt >= slot || last.state === "queued")) continue;
    const when =
      now - slot > LATE_AFTER_MS
        ? `scheduled ${hhmm(slot, offsetMinutes)}, late: sent ${hhmm(now, offsetMinutes)}`
        : `scheduled ${hhmm(slot, offsetMinutes)}`;
    mail.insert({
      thread: scheduleThread(s),
      fromRole: HUB_ROLE,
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
