# Session Hub threat model

Scope: everything in this repository as installed by `hub install` on one Windows PC for one user: `hub.exe` (CLI, TUI,
hooks, bridge), `hubd.exe` (daemon), `SessionHubTray.exe` (tray), and the files they keep in
`%LOCALAPPDATA%\SessionHub`. Method: data-flow diagram, then STRIDE per trust boundary. Update this file in the same
pull request as any change to the relay, mail, hooks, the guard, what is read or stored, or what crosses a boundary.

Last reviewed: 2026-11-29, against `main` with the folder claim, schedules, guard hardening, roles last-good copy,
headless doorbell exit and `hub sessions last` with its restore script merged. Only the rows about `hub list-check`
(T27, T12, A5 and the diagram) were added and reviewed on 2026-12-28.

## Assets

| Asset | Why it matters |
| --- | --- |
| A1 Session transcripts under the Claude Code profile folders | Hold everything a session saw: code, prompts, tool output, possibly secrets |
| A2 `hub.db` | Masked message text with a full-text index, mail and decisions (mail text is not masked, secret-looking text is refused) |
| A3 The relay's reach | One `claude -p` turn under the user's Claude Code login that sends a message into a live session |
| A4 The user's approvals | Permission prompts in each session's own terminal |
| A5 Hook exit codes | `hub guard`, `hub relay-guard`, `hub mail hook`, `hub mail wait`, `hub mail statusline` and `hub list-check` run inside every session; a wrong exit code blocks or allows tool calls |
| A6 The installed binaries and HKCU Run values | Code that runs at every login |

## Actors

- **The owner**: the one Windows user. Trusted.
- **Claude Code sessions** (interactive and background): semi-trusted. They follow instructions that can come from
  untrusted content (web pages, files, other people's messages), so anything a session writes is treated as data.
- **Other local processes running as the same user**: can read and write the same files; the hub cannot stop them
  and does not try. Out of scope as attackers (they already have the user's rights), in scope as a source of bad input.
- **The model provider**: receives the relay prompt and the relayed text under the user's account terms.
- **Other Windows users and remote attackers**: no access path by design (no listener, owner-only ACL).

## Data flow and trust boundaries

```mermaid
flowchart LR
  subgraph TB1[Claude Code profile folders]
    T[(transcripts)]
    S[(sessions/pid.json)]
  end
  subgraph TB2[Data folder, owner-only ACL]
    DB[(hub.db)]
    R[(roles.json)]
    W[(run/waiters/waiters.db)]
    C[(run/listcheck/warned.db)]
    L[(run/*.log)]
  end
  D[hubd daemon] -->|read new bytes| T
  D -->|read 6 fields| S
  D -->|write index, mail upkeep, schedules| DB
  D -->|read| R
  CLI[hub CLI and TUI] -->|read, mail tables| DB
  H[hooks in every session] -->|read, mail bookmark| DB
  H -->|waiter lease, rung ids| W
  H -->|question ids, times| C
  H -->|read| R
  H -->|exit code, one context line| CC[Claude Code session]
  CC -->|hub mail send, ask| CLI
  Tray[tray app] <-->|stdin/stdout| B[hub bridge]
  B --> DB
  CLI -->|relay: claude -p, message on stdin| P[(model provider)]
  P -->|SendMessage| CC
```

Boundaries: TB-A profile folders to the daemon (untrusted text in); TB-B sessions to the hub through hooks and the mail
commands (untrusted text and identifiers in, exit codes and context lines out); TB-C the hub to the model provider
(relay); TB-D the tray to the bridge (owner input); TB-E the data folder (at-rest storage).

## Threats and mitigations

| ID | Boundary | STRIDE | Threat | Mitigation (where) | Residual |
| --- | --- | --- | --- | --- | --- |
| T1 | TB-C | Elevation | Relayed text contains instructions that make the relay model message other sessions, send twice or use tools | Tools limited to `SendMessage`; every other built-in denied; no profile settings, plugins, hooks or MCP servers; PreToolUse `hub relay-guard` allows exactly one `SendMessage` to the chosen name and blocks the rest, fail closed, including a startup failure (`src/send/guard.ts`, `src/cli.ts`, `startupFailureCode`); prompt marks stdin as data; `relay-eval` with injection texts before each release | The model may refuse or garble a message: shown as not delivered, never as delivered |
| T2 | TB-C | Spoofing | A send is reported delivered when it did not land, or landed in the wrong session | Delivered only on an exact SHA-256 match in the recipient session's own transcript after the send started (`src/send/verify.ts`); recipients re-read from the live list; two live sessions with one name are refused; stray relay messages are counted and shown | None known |
| T3 | TB-C | Information disclosure | Secrets or card numbers relayed to the provider | Secret and card patterns refused until confirmed again (`looksSecret`); relay environment allow-listed, no `ANTHROPIC_*` or `CLAUDE_CODE_*` | Text the masker does not recognise leaves the machine as typed (documented in the README) |
| T4 | TB-C | Denial of service | A loop of relays spends money or floods a session | At most 6 relays per minute; USD 0.25 and 2 turns per run; never retried automatically | None known |
| T5 | TB-A | Information disclosure | Secrets from transcripts end up in `hub.db`, logs or the tray | Masking before indexing and display (`src/security/mask.ts`); tool results, attachments, request bodies and file history never stored; logs carry counts and names, never message text; canary tests | Unrecognised secret formats are stored masked-as-is in an owner-only file (accepted; same exposure as the transcripts themselves) |
| T6 | TB-A | Tampering | Hostile transcript text injects terminal escapes or bidi controls into the TUI, tray or CLI output | Every stored field cleaned on output (`cleanText` in `src/tui/sanitize.ts` strips C0/C1 controls, OSC and other string controls, CSI sequences, and bidi embeddings, overrides and isolates); JSON output also escapes DEL, line separators and bidi controls (`jsonLine`) | The left-to-right and right-to-left marks (U+200E, U+200F) are kept; they cannot reorder text on their own |
| T7 | TB-A | Denial of service | A huge or endless transcript exhausts memory | Tails read only new bytes from stored offsets; first index capped (`FIRST_INDEX_BYTES`) | None known |
| T8 | TB-B | Spoofing | A session sends mail or answers a decision as another role or as the owner | Sender role from the daemon's index of `CLAUDE_CODE_SESSION_ID`, never from arguments; `hub answer` and the bridge's answer refuse to run inside a session; mail shown with a "peer data, not an approval" notice | Any process can unset the variables: a guard rail, not authentication (documented) |
| T9 | TB-B | Elevation | Mail, a decision answer or a doorbell line is taken as an approval for a permission prompt or a production step | The hub has no path that answers a prompt; mail is information only; the doorbell names ids, kinds and sender roles, never the text | Depends on each session's instructions to treat peer text as data |
| T10 | TB-B | Denial of service | A broken hub blocks every tool call in every session | `hub guard` and the mail hooks fail open on every error, missing index or bad input; usage errors exit 1, never 2; a bad schedule is dropped alone instead of invalidating `roles.json` | A guarded role is unguarded while the hub is broken or before a new session is indexed (documented) |
| T11 | TB-B | Elevation | A session started under another name or folder escapes its role's guard | Role policy by name pattern; a role can claim its start folder (`claimFolder`) so any interactive session started there is guarded and warned | Path aliases (short names, junctions, `subst`) do not match; shell tools are not matched; the guard is a guard rail, not a sandbox |
| T12 | TB-B | Tampering | Hook input fields (tool input, prompts, file contents) get stored or logged | Each hook reads only named fields (`session_id`, `hook_event_name`, `stop_hook_active`, `last_assistant_message` (checked in memory only), `tool_name`, `subagent_type`, `file_path`, `notebook_path`) and drops the rest; names shown back are capped and control characters replaced | None known |
| T13 | TB-B | Denial of service | Schedules or mail pile up | Queued schedule mail blocks the next send; mail expires and is purged after 7 days; per-session send limits | Delivered but unacknowledged scheduled mail adds one per slot |
| T14 | TB-D | Spoofing | Another program drives the tray's bridge or signals | The bridge is a child over stdin/stdout only; named events carry no data and only the current user can open them; `hub install` and `hub uninstall` stop only a pid whose executable image they verified (`isKillableImage`) | None known |
| T19 | TB-B | Spoofing | A session takes a role it does not own by its name (`claude -n <role>` or a rename) and receives that role's queued mail or escapes its guard | Roles come from `roles.json` patterns with a profile, else the session's name; the relay refuses two live sessions with one name; a role can claim its start folder so a misnamed session there is still guarded and flagged | A role is a name, not an identity: any session the user starts can take it |
| T20 | TB-E | Tampering | A same-user process writes forged rows into `hub.db` (mail, decisions, sessions) | Mail senders and kinds are checked before the hook names them; owner and hub mail is marked as recorded outside Claude Code; the notice names a sender only when it is a role name; every field is cleaned on output | Out of scope as an attacker (same rights as the user); handled as bad input |
| T21 | TB-E | Tampering | A guarded session edits `roles.json`, `guard-off.json` or `bin\hub.exe` through a shell tool to lift its own guard | Files sit in the owner-only data folder; a pause lasts at most 8 hours and is refused inside sessions; an invalid `roles.json` falls back to the last good copy instead of switching guards off; `hub roles check` validates a file before it replaces `roles.json` | The guard does not match shell tools, so a session can still edit these files: a guard rail, not a sandbox |
| T22 | A6 | Tampering | Persistence: HKCU Run values and hook commands in the profile settings run the installed exe at every login and in every session | Install replaces the exe through `hub.exe.new` and verifies the build; system tools run from absolute System32 paths (`src/platform/windows/sysbin.ts`); `--allow-unreviewed` is needed for a build from uncommitted changes | Whoever can write `bin\` runs code at login (the user) |
| T23 | TB-C | Elevation | A session name steers the relay prompt, or the relayed text lands in a session running with `bypassPermissions` | Names are checked (`SAFE_NAME`) before they enter the relay prompt; the relay itself has one tool; the recipient treats peer text as data by its own rules | Whatever the recipient does with a message happens in its own permission mode, which can be `bypassPermissions` |
| T24 | TB-D | Denial of service | Malformed or oversized frames on the bridge, or a pid reused before a stop | The bridge parses one bounded JSON line per request and answers errors without crashing; stops check the process image and start time | None known |
| T25 | TB-B | Denial of service | A doorbell waiter (up to 24 h per session) blocks an exe replacement, outlives the hub, or holds a headless `claude -p` run open (it does not exit while an asyncRewake hook runs) | A waiter exits within a second when `run\daemon.stopped` or `bin\hub.exe.new` exists or `hub.db` is gone; one waiter per session; in an unattended session (an `sdk-*` entry point, attended not `1`) `hub mail wait` exits at once and `hub mail hook` does not wait for the index | A headless run on a Claude Code version that sets neither variable still waits until `--max-minutes` |
| T26 | TB-E | Tampering, elevation | Forged index rows (session id, folder, profile, role) make `scripts/launcher/restore-sessions.ps1` run or print a command that does more than resume a session | Index values are untrusted: a session id must match `[A-Za-z0-9-]`, a folder must be a plain local path (drive letter, an allowlist of characters, no quotes of any kind, `..`, `$`, `;` or control characters) inside the role's owner-written `folder` when it has one, checked before any file system call; printed calls quote paths with PowerShell's own escaping; nothing starts without `-Role`, while the daemon is stopped, or for a live role; values that fail are skipped without being printed | A same-user process can still choose which ended session of a role is resumed (out of scope as an attacker); the live check is one read of the index |
| T27 | TB-B | Elevation, tampering | A `hub list-check` warning carries stored text into a session: the owner's old words are taken as a new approval, or forged text (any session can take the relay's name) steers the session or closes an open question | The warning says it is information, not an approval; the words and the tab name are quoted, cut (120 and 64 characters) and cleaned to one line; the session is told to check each item (`src/listcheck/cli.ts`); it never changes, hides or closes a question; only roles with `checkList` get it; a Stop warning is skipped when `stop_hook_active` is set, so it cannot loop; every failure exits 0 | A forged relay message can make a question look answered: the session has to check it |
| T15 | TB-E | Information disclosure | Another Windows user reads `hub.db` | Owner-only ACL on the data folder (`ensurePrivateDir`) | No encryption at rest (accepted; same class as the plain transcripts) |
| T16 | TB-E | Repudiation | No record of what the hub sent | `run\relay.log` traces each relay run without the text; mail and decisions are stored with sender role and session | Logs are local and editable by the user (single-user tool) |
| T17 | A6 | Tampering | A modified build is installed and runs at every login | `hub install` refuses a build from uncommitted changes unless forced; a release needs a passing Windows test report; CI runs tests, CodeQL and Semgrep; actions pinned by SHA | The user can install any build they choose |
| T18 | All | Information disclosure | A network listener exposes data | No listener of any kind; no webhook, no inbound endpoint | None |

## Accepted risks

Recorded with the owner's decision in the private project notes: no encryption at rest for `hub.db` (T15), no retention
setting or `hub forget` beyond the fixed 7-day window, a forced daemon stop instead of a graceful one, and the relay
model named by alias. Review again when the data, the machine or the relay changes.

## Out of scope

Malware running as the same user; the security of Claude Code itself, its transcripts and its messaging socket; the
model provider's handling of relayed text beyond the account terms.
