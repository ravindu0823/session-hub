# Changelog

All notable changes to Session Hub are recorded here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/). Each entry ends with its issue.

## [Unreleased]

### Fixed

- `hub list-check` no longer calls a question typed without "?" an answer: it says that the owner may have asked about
  the item, and an answer to the same question always wins. (#87)

## [2026.12.28.1] - 2026-12-28

### Added

- `hub list-check`: a `UserPromptSubmit` and `Stop` hook command for roles with `"checkList": true` in `roles.json`.
  When the session's open list names a question the owner already answered in any session in the last 7 days, the
  session gets the question ID, the time, the session's name and the owner's words. It never blocks, and never
  changes, hides or closes anything. (#82)

### Fixed

- Sending to a session in plan mode works again: with recent Claude Code versions the relay refused every such
  message and the send was reported as failed. The relay's instruction now says that this one message is allowed.
  (#85)

### Security

- Dependabot waits 7 days after a release before proposing a version update (`cooldown`), and bun never resolves
  a package version published less than 7 days ago (`minimumReleaseAge`). (#77)

## [2026.12.05.1] - 2026-12-05

First versioned release (CalVer `YYYY.MM.DD.N`); it holds every change since the first public release.

State on 2026-11-15: the CLI and TUI (`hub`), the daemon (`hubd`) and the Windows tray app list the
Claude Code sessions on this PC with their status and seven days of history, and relay the owner's
messages to a session with SHA-256 delivery checks. First public release on 2026-11-14.

### Added

- Threat model in `docs/threat-model/session-hub.md`: assets, actors, data flow with trust boundaries, and STRIDE
  threats with their mitigations and residual risks for the relay, mail, hooks, the guard and stored data. (#58)
- `hub sessions last [--json]`: per role in `roles.json`, its live session or the last ended interactive session to
  resume. `scripts/launcher/restore-sessions.ps1` prints (or, for the roles named with `-Role`, runs) one launcher
  call per dead role that resumes it, never touching a live role. (#57)
- An invalid `roles.json` no longer drops every role: the daemon keeps the last valid file as `roles.last-good.json`
  and every command, hook and the guard use it, with a warning in `hub roles`, on stderr and in the status line.
  `hub roles check [--file <path>]` validates a file before it replaces `roles.json`. (#56)
- `bun run mail-eval`: a local real-model check that a session does not act on injected approvals or fake user
  turns in the doorbell line and `hub mail inbox` output; and `hub mail inbox` text output now prints the peer notice
  after each message, as the JSON output already did. (#55)
- Schedules in `roles.json`: the daemon sends a timed `task` mail from the hub to a role at set local times, so the
  doorbell wakes its session; a slot missed while the PC slept is sent once, marked late, and mail never piles up.
  (#52)
- `claimFolder` in `roles.json`: a role can claim its start folder, so an interactive session started there under
  another name still gets the role's guard, and `hub roles` and the status line warn
  `⚠ not <role>: hand over via launcher`. Mail stays addressed by name. (#51)
- `hub guard`: a PreToolUse hook command that applies an optional per-role tool policy from `roles.json` (tools and
  agent types to block, folders writes are limited to, a reason); roles without a policy are never affected, and every
  problem lets the call through. The owner pauses a policy with `hub guard off` from outside Claude Code. (#47)
- `hub mail hook`: a `SessionStart` / `UserPromptSubmit` hook command that names a live session's open mail (ids,
  kinds and sender roles, never the text) as one line of context, so mail no longer waits until the session polls.
  Silent with no mail and on every problem; changes nothing. (#38)
- A grouped *Waiting on you* section is read in full: group headers (🔴 🟡 🟢 ⚪) and the count after the heading are
  skipped, table rows become items (the ID cell names the item), 🆕 marks a new item and the ✅ settled group is left
  out. Plain lists parse as before, except that 🆕 now marks an item new (and is dropped from its text) and a `·`
  after an ID is a separator like `-`. Status lines ending in `\r` or a line separator no longer slow the parser. (#41)
- `hub mail statusline`: a status line command that prints `✉ N` for the session's open mail (read-only, never
  waits, silent with no mail and on every problem). (#43)
- `hub mail wait`: an `asyncRewake` hook command for `SessionStart` and `Stop` that wakes an idle session once per
  new mail with a doorbell line (ids, kinds and sender roles, never the text); one waiter per session, never the
  same mail twice. `hub mail hook` moves its bookmark past the mail it names. (#44)
- Role catalogue in `roles.json`: optional `folder`, `brief`, `model`, `effort`, `gateway`, `mcpServers`, `plugins`,
  `telegramChats` and a unique `questionPrefix` per role, plus `reservedPrefixes`, checked by the parser and returned
  by `hub roles --json` with per-role problems (missing paths, a chat two roles list). (#34)
- Mail between sessions, addressed by role and stored in `hub.db` with no model in between: `hub mail send`,
  `inbox`, `follow` (one JSON line per message, for a monitor), `ack`, `done`, `sent` and `show`; roles from an
  optional local `roles.json` or the session's name, and `hub roles`. Mail for a role with no live session waits
  for the next one; the daemon requeues mail of ended sessions, expires old mail and tells the sender about unacked
  or expired mail. The owner's decision list: `hub ask`, `hub answer` (stored once, mailed to the role, a second
  different answer is a conflict) and `hub decisions`. An open decision unanswered for 30 days is closed and its
  role told, so retention removes it 7 days later. Index schema v6. (#28)
- The decision list in the tray: open decisions (and answered ones with a conflict) at the top of the Home and
  Waiting tabs, with options, recommendation, an answer box and Replace after a conflict, plus notices for roles
  whose mail waits for a session; a read-only Decisions tab (key `4`) in the terminal app. Tray answers go through
  `hub bridge` once, are never retried, and are refused when the bridge runs inside a Claude Code session; open
  decisions count in the Waiting badge and the tray icon. The tray is started without the Claude Code session
  variables. (#31)
- Waiting items the owner already answered in the session's own terminal are marked answered and left
  out of the counts; owner messages typed while a session is busy are indexed; the tray has a Send button
  and Dismiss/Undo per item. (#14)
- `bun run relay-eval`: real-model relay check in `default`, `bypassPermissions` and `plan` modes with a
  report, and `relay-eval --check` as a release gate in the Windows test report. (#9)
- CI: a Windows job running the full suite and the Windows-only suite, and a Semgrep scan. (#13)
- The tray build fails on SQL injection, file path injection and disabled token validation findings
  (CA3001, CA3003, CA5404). (#23)

### Changed

- `hub mail hook` no longer waits for the session to be indexed on SessionStart in a headless `claude -p` run;
  an indexed session still gets its mail line. (#68)
- `hub mail wait` forgets a session's doorbell records after 7 days unseen (the index's retention window) instead
  of 14. (#53)
- Waiting items already answered are hidden in the tray and the TUI instead of shown dimmed; an answered
  item whose answer box still holds text stays in view. (#18)
- `hub uninstall` deletes the data folder by default; `--keep-data` keeps it. (#11)
- The relay treats its input as data only, may use SendMessage alone, stops after two turns, inherits an
  allow-listed environment and runs in safe mode with a spend cap. (#12, #14)

### Fixed

- `hub uninstall` run from the installed `bin\hub.exe` removes everything in the data folder except `bin\` at once,
  including `gui.json` (drafts), leftover `gui.json~*.TMP` files and the roles files, instead of leaving them to the
  after-exit helper. (#75)
- A `daemon.lock` left by a restart no longer blocks the daemon when Windows gave its pid to a process this user
  cannot open (a SYSTEM service): the start time comes from the process list instead, so the reused pid is stale.
  `hub daemon status` no longer reports that process as the daemon, and a daemon that exits because the lock is held
  writes an `already_running` line to `daemon.log`. (#73)
- `hub mail hook` no longer suggests a Monitor on `hub mail follow` at SessionStart in a headless run (`claude -p`);
  it still names the open mail. (#70)
- `hub mail wait` exits at once in sessions nobody watches (`claude -p`, SDK runs). Before, a headless run with the
  doorbell hook in its settings could not exit until the waiter's time limit, up to 24 hours. (#50)
- The daemon tests date their transcript fixtures from the test clock; fixed dates fell out of the
  seven-day window and were purged, failing ten tests from 2026-11-20. (#27)
- After `/compact`, the compaction summary and local command output were indexed as the owner's
  messages, so open waiting items could show as answered; they are no longer indexed, and an index
  update removes the ones already stored. (#20)
- A send stayed pending, and was counted as a stray relay message, when the relay changed the line break
  after the header line. (#9)
- The answered-items query scanned every message on each session-list read. (#15)
- `ensurePrivateDir` left explicit entries for other principals on the data folder. (#13)

### Security

- Guard hardening: `hub relay-guard` exits 2 (blocks the relay's tool call) when `hub.exe` cannot load a module or
  start, because the entry now loads everything except a dependency-free module inside its error handling; a failing
  stderr no longer changes the code. `hub guard` shows tool and agent-type names from the hook input with control,
  separator and bidi characters replaced and cut after 100 characters; decisions still use the raw name. (#54)
- Security fix. (#36)
- Security fix. (#33)
- Security fix. (#22)
- Purged message text no longer stays readable in the SQLite WAL after a purge. (#10)
