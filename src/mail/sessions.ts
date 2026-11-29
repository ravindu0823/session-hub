import { matchesSessionPattern, type RolesConfig, roleOfSession } from "./roles.ts";

/** What `hub sessions last` reads of an indexed session. */
export interface SessionTrace {
  sessionId: string;
  name: string;
  profile: string;
  cwd: string;
  kind: string;
  startedAt: number;
  updatedAt: number;
  endedAt: number | null;
}

/** Per role in roles.json: whether it is live, and the session to show (live) or resume (ended). */
export interface LastSession {
  role: string;
  live: boolean;
  sessionId: string | null;
  name: string | null;
  profile: string | null;
  cwd: string | null;
  endedAt: number | null;
  /** The role's catalogue folder from roles.json (owner-written), or null. */
  folder: string | null;
}

/**
 * Newest by `key`, then by start time (after a reboot the daemon marks every dead session ended at
 * the same moment, so the end time often ties), then the last update, then the session id.
 */
function newest(
  rows: readonly SessionTrace[],
  key: (s: SessionTrace) => number,
): SessionTrace | null {
  const rank = (s: SessionTrace) => [key(s), s.startedAt, s.updatedAt] as const;
  let best: SessionTrace | null = null;
  for (const s of rows) {
    if (best === null) {
      best = s;
      continue;
    }
    const a = rank(s);
    const b = rank(best);
    const i = a.findIndex((v, n) => v !== b[n]);
    if (i === -1 ? s.sessionId > best.sessionId : (a[i] ?? 0) > (b[i] ?? 0)) best = s;
  }
  return best;
}

/** Every role a session's name and profile match; more than one makes roleOfSession refuse it. */
function rolesMatching(cfg: RolesConfig, s: SessionTrace): string[] {
  const r = roleOfSession(cfg, s);
  if ("role" in r) return [r.role];
  return cfg.roles
    .filter(
      (e) =>
        (e.profile === null || e.profile === s.profile) &&
        e.sessions.some((p) => matchesSessionPattern(p, s.name)),
    )
    .map((e) => e.role);
}

/**
 * One entry per role in roles.json, sorted by role. A role with any live session (of any kind) is
 * live, and its most recently updated live session is shown: a restore must never start a second
 * one. A live session that matches two roles counts as live for both. Otherwise the most recently
 * ended interactive session of the role is the one to resume; background sessions and sessions
 * that match more than one role are never resumed. Only what the index still holds (7 days).
 */
export function lastSessions(cfg: RolesConfig, rows: readonly SessionTrace[]): LastSession[] {
  const byRole = new Map<string, SessionTrace[]>();
  const liveOf = new Map<string, SessionTrace[]>();
  const add = (m: Map<string, SessionTrace[]>, role: string, s: SessionTrace) => {
    const list = m.get(role) ?? [];
    list.push(s);
    m.set(role, list);
  };
  for (const s of rows) {
    const roles = rolesMatching(cfg, s);
    if (s.endedAt === null) for (const role of roles) add(liveOf, role, s);
    else if (roles.length === 1 && roles[0] !== undefined) add(byRole, roles[0], s);
  }
  return [...cfg.roles]
    .sort((a, b) => a.role.localeCompare(b.role))
    .map((e) => {
      const live = newest(liveOf.get(e.role) ?? [], (s) => s.updatedAt);
      const pick =
        live ??
        newest(
          (byRole.get(e.role) ?? []).filter((s) => s.kind === "interactive"),
          (s) => s.endedAt ?? 0,
        );
      return {
        role: e.role,
        live: live !== null,
        sessionId: pick?.sessionId ?? null,
        name: pick?.name ?? null,
        profile: pick?.profile ?? null,
        cwd: pick?.cwd ?? null,
        endedAt: pick?.endedAt ?? null,
        folder: e.folder,
      };
    });
}
