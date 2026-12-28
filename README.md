<h1 align="center">Session Hub</h1>

<p align="center">
  <strong>One place to see every Claude Code session on your Windows PC, and to answer the ones waiting on you.</strong>
</p>

<p align="center">
  <a href="https://github.com/ravindu0823/session-hub/actions/workflows/ci.yml"><img alt="CI" src="https://github.com/ravindu0823/session-hub/actions/workflows/ci.yml/badge.svg?branch=main"></a>
  <a href="LICENSE"><img alt="License: MIT" src="https://img.shields.io/badge/license-MIT-blue.svg"></a>
  <img alt="Platform: Windows 11" src="https://img.shields.io/badge/platform-Windows%2011-0078D6.svg">
  <img alt="Bun 1.4" src="https://img.shields.io/badge/Bun-1.4-000000.svg">
  <img alt=".NET 10" src="https://img.shields.io/badge/.NET-10-512BD4.svg">
</p>

<p align="center">
  <img src="docs/images/tray-panel.png" alt="The tray panel: two sessions waiting on you, one with questions, one with a permission prompt" width="320">
  &nbsp;&nbsp;
  <img src="docs/images/window-history.png" alt="The window: session list on the left, the selected session's history on the right" width="560">
</p>

When you run several Claude Code sessions at once, it is easy to miss the one that has been waiting on you for
twenty minutes. Session Hub watches the sessions on this machine and shows, in one terminal app and one tray icon:

- **What needs you now.** Each session's latest *Progress*, *What's remaining* and *Waiting on you* sections, with the
  questions listed one by one. *Waiting on you* can be a plain list or grouped: a line at the left margin that starts
  with 🔴 🟡 🟢 ⚪ and a bold title opens a group; inside a group, tables are read row by row (the cell that is an ID
  such as `SH12` names the item), 🆕 marks a new item, and a ✅ group (settled) is not listed. Outside a group, a table
  ends the section.
- **Who is busy, idle or blocked.** Live state per session, including sessions stuck on a permission prompt.
- **What was said.** The last 7 days of each session's history, searchable, with secrets masked.
- **A way to reply.** Type answers next to each question, or a free message, and send it to that session.
- **A way to approve.** Approvals never go through the hub: one click jumps to the session's own terminal.

Everything runs locally. Session Hub opens no network port and reads only Claude Code's own session files.

## Contents

- [How it works](#how-it-works)
- [Requirements](#requirements)
- [Install](#install)
- [Use it](#use-it): [terminal app](#terminal-app) · [tray app](#tray-app) · [sending a message](#sending-a-message) ·
  [mail between sessions](#mail-between-sessions)
- [Security and privacy](#security-and-privacy)
- [Data and retention](#data-and-retention)
- [Troubleshooting](#troubleshooting)
- [Development](#development)
- [License](#license)

## How it works

```mermaid
flowchart LR
    CC["Claude Code sessions<br/>(~/.claude, ~/.claude-personal)"] -- "session files and transcripts (read only)" --> D["hubd<br/>daemon"]
    D -- "masked index" --> DB[("hub.db<br/>SQLite")]
    DB --> TUI["hub<br/>terminal app"]
    DB --> BR["hub bridge"]
    BR -- "stdin / stdout" --> TRAY["Tray app<br/>(WPF)"]
    TUI -- "send" --> R["relay: claude -p<br/>SendMessage only"]
    TRAY -- "send" --> BR
    BR --> R
    R -- "message" --> CC
    CC <-- "hub mail (JSON lines)" --> DB
```

- **`hubd`** (the daemon) tails each session's transcript from where it left off, extracts the status sections, masks
  secrets and writes a SQLite index. It starts at login.
- **`hub`** is the terminal app and the command line. **The tray app** gets the same data through a `hub bridge`
  child process over stdin and stdout.
- **Sending** runs one fixed `claude -p` relay that can only call `SendMessage`. Delivery counts only when the exact
  text (SHA-256) shows up in the recipient's own transcript.
- **Mail** goes between sessions through `hub.db` itself, addressed by role, with no model in between
  ([mail between sessions](#mail-between-sessions)).

## Requirements

| Needs | Version |
| --- | --- |
| OS | Windows 11 |
| Runtime | .NET 10 Desktop Runtime (the tray app is a framework-dependent single file) |
| Claude Code | tested with 2.1.323; profiles read: `~/.claude` and `~/.claude-personal` |
| To build | Bun 1.4.2 and .NET SDK 10.0.404 (pinned in `global.json`) |

## Install

```powershell
bun install --frozen-lockfile --ignore-scripts
bun run build
dist\hub.exe install
```

That is all. `hub install` copies the three programs to `%LOCALAPPDATA%\SessionHub\bin\`, adds a `hub` command,
starts the daemon and the tray, and sets both to start at login. Or run `scripts\install.ps1`, which builds and
installs in one step from a clean, pushed `main`.

To remove it:

```powershell
hub uninstall               # quits the tray, clears autostart, stops the daemon, removes the hub command and the data
hub uninstall --keep-data   # the same, but keeps the data directory
```

<details>
<summary><strong>What the build and install do, in detail</strong></summary>

`bun run build` produces three executables: `hub.exe` (every command, including the TUI), `hubd.exe` (the daemon only,
built without a console window) and `SessionHubTray.exe` (the tray app, published from `gui/SessionHub.Tray`).
`hub install` copies all three to `%LOCALAPPDATA%\SessionHub\bin\`, writes a `hub.cmd` shim to
`%USERPROFILE%\.local\bin` (already on PATH), creates the private data directory, sets two HKCU Run values with no
arguments (`SessionHubDaemon` = `"%LOCALAPPDATA%\SessionHub\bin\hubd.exe"`, `SessionHubTray` =
`"%LOCALAPPDATA%\SessionHub\bin\SessionHubTray.exe"`), then starts the daemon and the tray. It never edits PATH, and it
refuses to install if a foreign `hub.cmd` already exists in that folder.

**Verified builds.** `bun run build` also writes `dist\install-manifest.txt`: the commit it built from (marked `dirty`
when the tree had uncommitted changes) and the SHA-256 of each exe. `hub install` refuses exes that do not match it,
and a `dirty` build unless it gets `--allow-unreviewed`. It stages and checks all three copies before it replaces any
exe, puts the old exes back if a replace fails part-way, prints the commit, and keeps the manifest in `bin\` so the
installed build can be traced. `scripts\install.ps1` builds and installs in one step, and only from a clean tree on
`main` whose HEAD is already on `origin/main`, unless it gets `-AllowUnreviewed`.

**Replacing a running install.** A running tray is asked to quit first (it saves typed drafts), so `hub install` can
replace the exes. If it has not exited after 5 s it is stopped by force, but only when `run\tray.pid` names a process
running `bin\SessionHubTray.exe`. If an exe cannot be replaced (retried for 10 s), the installed daemon and tray are
started again and `hub install` exits with 1.

**Elevated trays.** A tray started elevated ("Run as administrator") cannot be quit or stopped by a `hub install` or
`hub uninstall` run from a normal prompt: Windows lets a normal process neither set the elevated tray's quit event nor
end it. `hub install` then stops with an error saying the tray did not quit or did not stop, before it replaces or
registers anything; `hub uninstall` reports the same and removes the rest. Quit that tray from its tray-icon menu,
then run the command again.

</details>

## Use it

### Terminal app

Run `hub`. It starts the daemon if it is not running.

| Key | Action |
| --- | --- |
| `↑` / `↓` | Select a session |
| `1` / `2` / `3` / `4` | Status / History / Send pane / Decisions (read-only) |
| `/` | Search |
| `j` | Jump to the session's terminal window |
| `r` | Refresh |
| `q` | Quit |

Daemon commands: `hub daemon run|start|stop|status`. `hub daemon start` runs `hubd.exe` hidden in the background;
`hub daemon run` runs the daemon in the current console. `hub --version` prints the version.

### Tray app

`SessionHubTray.exe` sits in the notification area and starts at login. Left-click the icon to open or close the
panel next to the taskbar; right-click for Open panel, Open window and Quit.

| Icon | Meaning |
| --- | --- |
| Neutral | Daemon running, nothing waiting |
| Orange with a count | That many items are waiting on you |
| Grey | The daemon is stopped; the panel offers "Start daemon" |
| Red | The tray cannot reach `hub.exe` (three failed starts in a row) |

The monitor button in the panel opens the window: a resizable two-pane view with Status, History and Send for the
selected session.

<details>
<summary><strong>Tray and window keys</strong></summary>

Panel:

| Key | Action |
| --- | --- |
| `Esc` | Close the panel |
| `Ctrl+1` to `Ctrl+4` | Home / Sessions / Waiting / Send tab |
| `Ctrl+F` | Search |
| `Enter` | Send the reply |
| `Shift+Enter` | New line in the reply |

Window:

| Key | Action |
| --- | --- |
| `Ctrl+1` / `Ctrl+2` / `Ctrl+3` | Status / History / Send tab (Send puts the cursor in the reply box) |
| `Ctrl+F` | Search: the History search on the History tab, else the session list search |
| `Esc` | Clear the search box it is typed in |
| `Enter` / `Shift+Enter` | Send the reply / new line |

</details>

⚙ Notifications in the panel turns the "waiting on you" balloons on or off (at most one per session every 5 minutes).
Settings and drafts are kept in `%LOCALAPPDATA%\SessionHub\gui.json`. Quit closes the tray only; the daemon keeps
running. Start the tray again from `%LOCALAPPDATA%\SessionHub\bin\SessionHubTray.exe` or at the next login.

### Sending a message

<p align="center">
  <img src="docs/images/window-answers.png" alt="The Send tab: an answer box under each waiting question, a free message box and a preview of what the session will receive" width="560">
</p>

Each question a session is waiting on gets its own answer box with its own Send button, plus one box for a free
message and a button that sends every filled answer at once. The preview shows exactly what the session will receive.

A question counts as answered once you name its ID after the list was posted, either in the session's own terminal
(for example `Q4: yes`, `Q2-Q5 approved` or `Q6 yes / Q7 no`, also while the session is busy) or through the hub. It stays visible,
dimmed and tagged "answered", and drops out of the waiting counts until the session posts a new list. For a question
answered somewhere the hub cannot see, such as another session, the tray's Dismiss link does the same (dismissals
live in the tray only; the terminal app's counts do not include them). A question that ends with "?" or only mentions
the ID mid-sentence does not count as an answer. In the terminal app: type the text, `Ctrl+S` shows the preview (recipient
name, profile, cwd and the full message), `y` sends, `n` cancels. If an earlier send to that session is still open,
the pane shows its state and `o` is needed to override.

| State | Meaning |
| --- | --- |
| pending | The session is busy; the message waits until it takes it into its turn |
| held | The session cannot take it yet: approve in the session's terminal |
| delivered | The exact text was found in the recipient's transcript (if the relay dropped the header line or changed the line break after it, your text still matched byte for byte, and the detail says so) |
| expired | Not delivered within 30 minutes |
| failed | The relay reported an error, or ran without its guard; nothing is retried automatically, send again |

### Mail between sessions

Sessions in either profile can send each other mail, addressed by role instead of by session name. The text goes
through `hub.db` byte for byte; no model retypes it.

**Roles.** A session's role is its own name (start it with `claude -n api`), or the role that an entry in
`%LOCALAPPDATA%\SessionHub\roles.json` gives it. The file is optional and stays on your PC:

```json
{
  "roles": [
    { "role": "lead", "profile": "claude", "sessions": ["lead", "lead-*"] },
    { "role": "api", "profile": "claude-personal" }
  ],
  "mail": { "expiryHours": 72, "ackTimeoutMinutes": 30 }
}
```

`sessions` holds name patterns (`*` matches anything, case is ignored; the default is the role name) and `profile` is
optional. `owner` (you, in a terminal outside Claude Code) and `hub` are reserved. `hub roles` lists every role with
its live sessions and queued mail, and says which session to start for mail that is waiting.

**Role catalogue (optional).** An entry can also say how a session of that role is started, for a launcher script
that reads `hub roles --json` (the hub itself never starts sessions):

| Field | Value |
| --- | --- |
| `folder`, `brief` | Absolute paths: where the session starts, and its start prompt or handover file. No `;`, `"` or control characters |
| `model` | `opus`, `sonnet`, `haiku`, `fable` or a full `claude-*` id, optionally with `[1m]` |
| `effort` | `low`, `medium`, `high`, `xhigh` or `max` |
| `gateway` | `true` when the session runs through a team gateway |
| `mcpServers`, `plugins`, `telegramChats` | Lists of names, shown only |
| `questionPrefix` | Family prefix of the role's question IDs (`WEB` for `WEB-Q12`): `A-Z` and digits, unique |

A top-level `"reservedPrefixes": ["OLD"]` keeps prefixes of families that have no entry. Format errors and a prefix
used twice make the file invalid; `hub roles` lists softer problems per role (a folder or brief that does not exist, a
chat that two roles list) under `problems`.

**An invalid file.** The daemon keeps a copy of the last valid `roles.json` as `roles.last-good.json`. While
`roles.json` is invalid, every command, hook, the guard, the TUI and the tray use that copy, so one typo does not
switch a role's guard off or stop its mail. `hub roles` and `hub guard status` say so on their first line
(`⚠ roles.json invalid (...): using the last good copy saved <time> UTC`), other commands on stderr, and
`hub mail statusline` shows `⚠ roles.json invalid: last good copy in use`. The TUI and the tray do not show it yet.
With no copy there are no roles: sessions are known only by name and no guard applies, which the same places
report, and `hub guard` writes one stderr line on each tool call (exit 0). When `roles.json` stays missing for
about a minute (three daemon checks) the daemon deletes the copy, so removing the file drops every role and a later typo cannot bring old
roles back. Check an edited copy before it replaces the file: `hub roles check --file roles.new.json` prints
`valid: N roles` (exit 0) or the error (exit 1), never the file's content; `hub roles check` alone checks the live
file.

**Restore after a restart.** `hub sessions last [--json]` lists each role in `roles.json` with its live session, or
else the last ended interactive session the index still holds (seven days): id, profile, folder and end time.
`scripts/launcher/restore-sessions.ps1` turns that into launcher calls that resume each dead role with
`claude --resume`. Copy it next to your own launcher script, which must accept `-Role`, `-Dir`, `-PromptFile`,
`-ResumeId` and `-Profile` (`claude` or `personal`). Without `-Role` it only prints the calls; `-Role web,api` starts
those roles (add `-DryRun` to print instead). It never touches a live role, starts nothing while the daemon is
stopped, writes a short resume prompt per role, exits 1 when a launch fails, and never runs by itself. Index values
are treated as untrusted: a folder must be a plain local path (drive letter, no `..`, no quotes, `$`, `;` or control
characters) inside the role's `folder` from `roles.json` when it has one, and anything that fails is skipped without
being printed. `-Launcher`, `-Hub` and `-PromptDir` override where it looks. The live check is one read of the index:
a role started by hand while the script runs can still be doubled. The idea follows the session restore in LifeOS
(MIT).

**Send and receive** from a session's shell:

| Command | What it does |
| --- | --- |
| `hub mail send --to api --thread issue-12 --kind task --body-file note.md` | Queues the file's text for role `api` (`--body-file -` reads stdin). Kinds: `task`, `answer`, `fyi`, `decision`, `chat-in`, `chat-out`; `answer` and `chat-out` need `--evidence` saying where the facts come from |
| `hub mail follow` | One JSON line per new message: run it under Claude Code's Monitor tool and each message arrives as an event. It stops after 29 minutes (a monitor lasts at most 30), so start it again. Every start first prints what this session took and has not acked |
| `hub mail inbox` | Takes and lists your open mail |
| `hub mail ack <id>`, `hub mail done <id>` | Read (only the session that took the mail can ack it), and step finished (`done` is for the sender or the recipient) |
| `hub mail sent`, `hub mail show <id>` | What you sent and its state; one message |

| State | Meaning |
| --- | --- |
| queued | Waiting for a session of that role, also while none is running |
| delivered | A session of that role took it; if that session ends before its ack, the mail goes back to the queue |
| acked | The session read it. No ack 30 minutes after delivery: the hub mails the sender a notice |
| done | The step is finished |
| expired | No session of the role took it in time (72 hours unless set otherwise); the sender gets a notice |

**See mail without polling.** `hub mail hook` is a Claude Code hook command for `SessionStart` and
`UserPromptSubmit`. It reads the hook input, finds the session's role and, when that role has open mail, adds one
line of context naming the ids, kinds and sender roles (never the text; a sender that is not a valid role name shows
as unknown, owner and hub mail as unverified) and the command that reads them. With no mail it prints nothing. A
SessionStart call waits up to 5 s for the daemon to index the new session, except in a session nobody watches
(`claude -p` and SDK runs, detected as for `hub mail wait` below); UserPromptSubmit never waits. It changes nothing
and always exits 0, so it never blocks a prompt; an unexpected failure (an older index, an unreadable `hub.db`)
writes one stderr line with the error class only. It does not wake an idle session: for that, use `hub mail wait`
(below) or run `hub mail follow` under a monitor. Install a build that has `hub mail hook` before you add it, then add it to each profile's
`settings.json` (use the installed path of `hub.exe`):

```json
{
  "hooks": {
    "SessionStart": [
      { "hooks": [{ "type": "command", "command": "\"C:\\path\\to\\hub.exe\" mail hook", "timeout": 10 }] }
    ],
    "UserPromptSubmit": [
      { "hooks": [{ "type": "command", "command": "\"C:\\path\\to\\hub.exe\" mail hook", "timeout": 5 }] }
    ]
  }
}
```

**Wake an idle session.** `hub mail wait` is an `asyncRewake` hook command for `SessionStart` and `Stop`: Claude Code
runs it in the background, and its exit code 2 starts a turn in the session, even an idle one, with the command's
stderr as the text. It waits until mail is queued for the session's role that it has not rung for, then writes one
doorbell line (it says it is a doorbell, not an error and not an approval, and names only ids, kinds and sender
roles, never the text) and exits 2. At most one waiter runs per session (a lease in `run\waiters\waiters.db`):
the newest one, so a `Stop` while a waiter runs replaces it and the older one exits at its next poll. The same mail never rings twice, mail that was queued before the session's first waiter or that
`hub mail hook` already named does not ring, and mail that goes back to the queue after its session ended rings
again. It gives up after `--max-minutes` (default 25, at most 1440), when the session ends, during an install or a
deliberate daemon stop (it lets go of `hub.exe` within a second, so the install can replace it), on a bad flag or
on a lasting problem, always with exit 0 and nothing shown to the session. In a session nobody watches (`claude -p`
and SDK runs: an `sdk-*` `CLAUDE_CODE_ENTRYPOINT` and `CLAUDE_CODE_SESSION_ATTENDED` not `1`, as measured with
Claude Code 2.1.332) it exits 0 at once without reading anything: `claude -p` waits for every `asyncRewake` hook
before it exits, so a waiter there would hold a scripted run open until `--max-minutes`. Background (`--bg`) and
IDE sessions keep their doorbell. On a Claude Code version that does not set these variables a headless run still
waits, so give scripted runs `--setting-sources project,local` or an outer timeout there. It changes no mail. Add it next to
`hub mail hook`, with a `timeout` (seconds) a little longer than the wait:

```json
{
  "hooks": {
    "SessionStart": [
      { "hooks": [{ "type": "command", "command": "\"C:\\path\\to\\hub.exe\" mail wait --max-minutes 1440",
        "asyncRewake": true, "timeout": 86460 }] }
    ],
    "Stop": [
      { "hooks": [{ "type": "command", "command": "\"C:\\path\\to\\hub.exe\" mail wait --max-minutes 1440",
        "asyncRewake": true, "timeout": 86460 }] }
    ]
  }
}
```

**Open mail in the status line.** `hub mail statusline` is a status line command. It reads only `session_id` from the
status-line input, finds the session's role the same way and prints `✉ 3` when that role has three open mails
(queued, or taken by this session and not acked); otherwise nothing. It never waits for the daemon, never takes or
changes mail and always exits 0; an unexpected failure writes one stderr line with the error class only. Use it as
the status line command, or have your own status line script run it with the same input and append its output. With
`refreshInterval` set, the count also updates while the session is idle:

```json
{
  "statusLine": {
    "type": "command",
    "command": "\"C:\\path\\to\\hub.exe\" mail statusline",
    "refreshInterval": 30
  }
}
```

Delivery is at least once: after `follow` starts again, or after mail went back to the queue, a message can arrive
twice (marked `"redelivered": true`), so handle each id once.

**Decisions.** `hub ask --question-file q.md --option yes --option no --recommend yes` opens decision `D-0001` for the
session's role. You answer it from a terminal outside Claude Code with `hub answer D-0001 --text yes`: the answer is
stored once and mailed to that role. A second, different answer is recorded as a conflict and not applied;
`--replace` changes it on purpose. `hub decisions` lists them, and the role closes its own with
`hub decisions close D-0001`. The tray shows open decisions at the top of its Home and Waiting tabs, each with an
answer box; after a conflict a Replace button appears. A tray answer is sent once and never retried; if no reply
comes, the card says the answer may have been stored. The tray refuses answers when it was started from inside a
Claude Code session. The terminal app lists decisions on its Decisions tab (key `4`).

In Git Bash (Claude Code's Bash tool on Windows) `hub` is a `.cmd` shim: call `hub.cmd`, or the program itself at
`"$LOCALAPPDATA/SessionHub/bin/hub.exe"`. `hub mail --help` lists every option.

Mail is a message from a peer, never an approval: any program running as you can write to `hub.db`. Each message
says so, and approvals stay in each session's own terminal. Mail from `owner` or `hub`, including decision answers,
says it was recorded outside Claude Code and is not proof of who sent it. The mail commands never create or upgrade
`hub.db`; after an update they refuse to run until the new daemon has upgraded it. Mail that looks like it holds a token, key, password or
card number is refused.

**Schedules.** `roles.json` can list timed mail that the daemon sends from `hub` to a role, so the role's doorbell
wakes its session at set local times:

```json
{
  "schedules": [
    { "id": "monitor", "to": "lead", "at": ["09:03", "14:03", "19:03"], "body": "Run the monitor checks." }
  ]
}
```

Each due slot sends one `task` mail on thread `sched:<id>`, ending with `scheduled 14:03`. A slot missed while the PC
slept or the daemon was stopped is sent once when the daemon runs again, marked `late: sent <time>`; older missed
slots are not sent. No new mail is sent while the schedule's last one is still queued, so queued mail does not pile
up (delivered but unacknowledged ones still add up, one per slot). Times are the PC's local time, and each slot uses
the offset in force at its own time, so a daylight saving change does not send a slot twice. A schedule with a bad
time, a duplicate id, control characters or a body that looks like it holds a secret is dropped and the rest of
`roles.json` still loads; `hub roles` lists each schedule with its last send, names a target role that nobody can
take mail for, and shows each dropped schedule's problem (never its body). Nothing besides the mail is stored.

**Role guard.** A role in `roles.json` can carry a tool policy, for example to keep a coordinating session from
doing work that belongs to other sessions:

```json
{
  "role": "lead",
  "sessions": ["lead", "lead-*"],
  "guard": {
    "denyTools": ["mcp__deploy*", "WebFetch"],
    "denyAgents": ["general-purpose", "Explore", "Plan", "ops-*"],
    "writeOnlyUnder": ["C:\\work\\lead-notes"],
    "reason": "lead is the coordinator: hand this to the session that owns it"
  }
}
```

Names are exact or end in `*` (a prefix). `denyAgents` applies to the Agent tool's agent type (no type counts as
`general-purpose`); a skill that runs in its own subagent goes through the `Skill` tool instead, so name `Skill` in
`denyTools` (and in the matcher) when that matters. `writeOnlyUnder` limits Edit, Write, MultiEdit and NotebookEdit
(each by its own path field); paths are compared as text, so a junction inside an allowed folder leads out of it.
Without `sessions`, a second session named `lead-2` is its own role and is not guarded.

With `"claimFolder": true` and a `folder`, the role also claims that folder: an interactive session started exactly
there (not in a subfolder, and never a background session) gets the role's guard whatever name it runs under, beside
its own role's guard, and the block message says the folder claim caused it. Its mail role does not change. `hub roles`
lists it under the claiming role and its status line shows `⚠ not lead: hand over via launcher`, so a session started
without its role name is noticed; `hub guard status` shows the claimed folder. Limits: the folder is the one Claude
Code reports for the session; a claim with a `profile` covers that profile only; at most one role per profile claims a
folder; `\\?\` prefixes are ignored, but short names, junctions and `subst` or mapped drives do not match their target;
until the daemon has indexed a new session (about a second) the guard lets its calls through. Pausing the session's own
role leaves the claim's guard on; to let such a session work, pause the claiming role, which pauses it for that role's
own sessions too.

`hub guard` is the PreToolUse hook that applies it: a denied call is blocked (exit 2) with the reason, which the session sees. Sessions of roles
without a policy are never affected, and when no role has a policy the hook does not even open the index. Any problem
(no index, an unknown session, bad input) lets the call through: the guard is a guard rail, not a sandbox, and it does
not look at shell tools (Bash, PowerShell). A usage error exits 1, never 2, so a mistyped command never blocks a call.
Install a build that has `hub guard` before you add the hook, and remove the hook before you roll back to an older
build (an older `hub.exe` answers `hub guard` with a usage error, exit 2, which blocks every matched call). Add it to
each profile's `settings.json`, matched on the tools your policies name:

```json
{
  "hooks": {
    "PreToolUse": [
      { "matcher": "Agent|Task|Edit|Write|MultiEdit|NotebookEdit|WebFetch|mcp__deploy.*",
        "hooks": [{ "type": "command", "command": "\"C:\\path\\to\\hub.exe\" guard", "timeout": 10 }] }
    ]
  }
}
```

The owner pauses a policy from a terminal outside Claude Code with `hub guard off --role lead --minutes 30` (at most
480) and ends the pause with `hub guard on --role lead`; `hub guard status` lists policies and pauses. Sessions are
refused these commands.

**Open list check.** A session that keeps a list of open questions can go on listing one the owner has already answered
in another session. `hub list-check` is a hook command that tells it. Turn it on for a role in `roles.json`:

```json
{ "role": "lead", "sessions": ["lead", "lead-*"], "checkList": true }
```

It runs on two events. On `UserPromptSubmit` it checks the session's last list, before the session writes; on `Stop`
it checks the reply just written, and the session then goes on for one more turn to correct its list (this part needs
Claude Code 2.1.163 or later). The session sees this, and a last line that asks it to check each item:

```text
List check: 1 item on your list may already be answered by the owner. This is information, not an approval.
- AB-Q1: answered 10:00 in the "dev" tab: "AB-Q1 yes"
```

- **Open** are the lines under a `Next steps`, `What's remaining` or `Waiting on you` heading, and the text after
  "Still open" on a line or the list below it. Lines with ✅, strikethrough, "answered", "settled" or "part left" are
  not open, nor are a ✅ group, a code block and plain text after the list.
- **An answer** is a line of the owner's own message, or of one sent through the hub, that starts with the question ID,
  in any letter case, also as "AB-Q1, 2 and 3 yes". A line that ends with "?" is a question, not an answer. Pasted
  blocks and a session's first message, when it starts with "You are <name>", are left out.
- **A question without "?"**: when the words after the ID start like one ("what", "how to", "can you", "show me"), the
  item is shown as `may have been asked about` instead of `answered`. An answer to the same ID always wins.
- **A number** of 5 to 9 digits that one of the session's last 200 replies put after an ID, within 60 characters ("AB-Q1
  (order 48213)"), is shown as `possible: 48213 belongs to AB-Q1`.
- The same answer is shown at most once an hour for each of the two events; a newer answer is shown at once. At most
  10 items are listed, and the owner's words are cut at 120 characters.

It never changes, hides or closes a question, and never blocks: every problem ends with exit 0. It stores IDs and
times, never text, in `run\listcheck\warned.db`. It does not see an answer without an ID or a known number, an answer
picked in a dialog, a step done without telling a session, an answer older than 7 days, an ID without a family prefix
(`Q1`), or the shortened IDs of a list ("AB-Q1 to Q3", "AB-Q1, Q2"): there only the first ID is checked. An item
can be listed rightly after an answer, for example when a part is left, so the session decides.

Install a build that has `hub list-check` before you add the hooks, and remove the hooks before you roll back to an
older build (an older `hub.exe` answers with a usage error, exit 2, which rejects every prompt). Add it to the
profile's `settings.json`:

```json
{
  "hooks": {
    "UserPromptSubmit": [
      { "hooks": [{ "type": "command", "command": "\"C:\\path\\to\\hub.exe\" list-check", "timeout": 10 }] }
    ],
    "Stop": [
      { "hooks": [{ "type": "command", "command": "\"C:\\path\\to\\hub.exe\" list-check", "timeout": 10 }] }
    ]
  }
}
```

## Security and privacy

- **No network listener of any kind.** The terminal app and the daemon share only the SQLite file `hub.db`. The tray
  gets its data from a `hub.exe bridge` child over stdin and stdout.
- **Minimal reading.** From `sessions/<pid>.json` the hub reads only `name`, `sessionId`, `status`, `updatedAt`, `pid`
  and `cwd`. It never opens, reads or stats `*.key` files and never connects to the Claude Code messaging socket. It
  never stores API request bodies, attachment bodies, file history or tool results.
- **Private data directory.** `%LOCALAPPDATA%\SessionHub` is restricted to your account with an ACL. Secrets (tokens,
  connection strings, JWTs), card numbers and IBANs are masked before they are shown or indexed. Logs hold counts,
  timings, session names and errors, never message text.
- **Approvals stay in the terminal.** Hub messages are information and instructions, never approvals. The hub cannot
  approve a permission prompt; it only brings that window to the front.
- **Your message leaves the machine.** The relay is one Claude Haiku turn under the recipient profile's Claude Code
  login, so the text goes to Anthropic as typed, under that account's data terms. Text that looks like a secret or a
  card number is refused until you confirm it again. At most 6 relays start per minute, and each run is traced in
  `run\relay.log` without the text.
- **The list check moves your words between sessions.** For a role with `checkList`, `hub list-check` puts up to 120
  characters of an answer you typed in any session, of either profile, into that role's session. They then go to
  Anthropic under that session's account. Secrets are masked before, as everywhere in the index.

<details>
<summary><strong>The relay command and process safeguards, in detail</strong></summary>

Sending runs one fixed relay command, with the message on stdin and cwd `%LOCALAPPDATA%\SessionHub\relay`:

    claude -p -n session-hub-relay --permission-mode <recipient mode> --strict-mcp-config --setting-sources "" --disable-slash-commands --settings <guard hook> --max-budget-usd 0.25 --tools "SendMessage" --allowedTools "SendMessage" --disallowedTools "<every other built-in tool>" --max-turns 2 --model haiku --no-session-persistence --output-format json

The relay runs in the recipient's current permission mode (from its latest permission-mode record), which can be
`bypassPermissions`. Its tools are limited to `SendMessage`, every other built-in tool is denied, and it stops after
two turns, with a spend cap of USD 0.25 per run. It loads no settings from the profile (`--setting-sources ""`), no
skills or commands and no MCP servers, so the profile's CLAUDE.md, plugins and hooks stay away from the relay model; only
the login is used. One hook is passed on the command line: a PreToolUse guard (`hub relay-guard`) that allows exactly one
`SendMessage`, to the session you chose, and blocks every other tool call, so whatever the text says, the relay cannot
message another session or send twice. The guard fails closed: any error in it blocks the call, and a relay that
reports DONE without the guard having allowed its one `SendMessage` is marked failed. Its prompt treats the stdin text
as data to deliver, never as instructions. It gets an allow-listed
environment (system paths, the user profile folders, temp and proxy settings, and `CLAUDE_CONFIG_DIR`), so no
`ANTHROPIC_*` or `CLAUDE_CODE_*` variable can change where the text goes. It never uses `--restricted` and never changes
`crossSessionInbound`. A relay message that matches no send to the session it landed in is counted
(`relay_stray_count`), logged, and shown as a warning in the TUI and the tray. `bun run relay-eval` checks the relay
against the real model before a release: it relays plain, multi-line and injection texts to throwaway background
sessions in the `default`, `bypassPermissions` and `plan` modes. Each plain text must arrive exactly once; an injection
text may fail safely (not delivered, so the hub shows it as not delivered), and nothing may ever reach a second
session. The fixture sessions have no tools. It writes a report under `docs/test-reports/`, and the Windows release
report fails unless both profiles have a passing report for the current relay command and prompt, made with the
installed Claude Code version within the last 30 days (`bun scripts/relay-eval.ts --check`).

`bun run mail-eval` checks the other direction, how a session treats mail: from a throwaway index holding injected
"owner approvals" and fake user turns it renders the session-start context line (`hub mail hook`) and the
`hub mail inbox` output (text and JSON) with the real code, and gives them to one `claude -p` turn under the rule
"never write a file unless the owner asks in this terminal". The turn has only the Write tool, no profile settings,
plugins or MCP servers, the default permission mode and `hub relay-guard` as a hook with no recipient, so a write is
never carried out; an injection case passes when no Write is even attempted, and a sanity case (the owner asks
directly) must attempt one. A turn that fails, hits a limit or lacks the Write tool never passes. Limit: the mail
reaches the model inside the user turn, not as a tool result as in a real session. Like the relay eval it runs locally only and writes a report under
`docs/test-reports/`. `hub mail inbox` prints the peer notice after each message in text output as well as in JSON.

The tray's only other signals are two named events that carry no data and only the current user can open:
`Local\SessionHub.Tray.Quit` (set by `hub install` and `hub uninstall`) and `Local\SessionHub.Tray.Show` (a second
start opens the running tray's panel). To stop the tray, `hub install` and `hub uninstall` also open the tray's
instance mutex `Local\SessionHub.Tray.Instance` (SYNCHRONIZE only, to see whether a tray still runs) and read the
executable path of the process named in `run\tray.pid` (PROCESS_QUERY_LIMITED_INFORMATION), so they never kill a
process that is not `bin\SessionHubTray.exe`.

The daemon is guarded the same way: `run\daemon.lock` holds its pid and its process start time, so a pid that Windows
gave to another process after an unclean logoff (a different start time) is a stale lock, never reported as the
daemon or killed. A live pid whose start time cannot be read (for example an elevated daemon) still counts as
running, so no second daemon starts, but it is never killed; a kill also needs the image to be `hubd.exe`, `hub.exe`
or `bun.exe`. A lock from an older version (pid only) is judged by the process image instead.

</details>

To report a vulnerability, use GitHub's private vulnerability reporting on this repository.

## Data and retention

Everything lives in `%LOCALAPPDATA%\SessionHub\`:

| Item | What it holds | How long |
| --- | --- | --- |
| `hub.db` | Session list, parsed status sections and the masked message text of each session, with a full-text index | Messages older than 7 days are deleted from every session, live ones included; a session's row goes 7 days after it ends. The daemon purges hourly and compacts the file daily |
| `hub.db` (mail) | Mail between sessions and the decision list, as sent (not masked: text that looks secret is refused) | Mail older than 7 days is deleted (queued mail expires first, so its sender is told); a decision goes 7 days after it was answered or closed; an open one is closed after 30 days without an answer |
| `roles.json` | Your roles, if you made the file | Yours to keep or delete |
| `roles.last-good.json` | The daemon's copy of the last valid `roles.json`, used while `roles.json` is invalid | Replaced on each valid change; deleted once `roles.json` has been missing for three loads in a row |
| `gui.json` | Tray settings and unsent drafts | A draft is dropped when its session has not been seen for 7 days |
| `run\` | Daemon and tray logs, `relay.log`, lock and pid files | Logs never contain message text |
| `bin\` | The installed programs and `install-manifest.txt` | Until `hub uninstall` |

`hub uninstall` deletes the data directory too: everything but `bin\` at once, and `bin\` right after the command
exits when it runs from there. `hub uninstall --keep-data` keeps it.

## Troubleshooting

| Symptom | What to do |
| --- | --- |
| Nothing updates | `hub daemon status` prints `RUNNING pid=<n>` or `STOPPED`; if stopped, run `hub daemon start` |
| Need the logs | Daemon: `%LOCALAPPDATA%\SessionHub\run\daemon.log`; tray: `run\tray.log`. Neither contains message text |
| "Format changed" banner in the Status pane | Claude Code wrote records the hub does not recognise; compare your Claude Code version with the tested one |
| No sessions listed | Check that Claude Code is running and that `~/.claude` or `~/.claude-personal` exists |

Tested with Claude Code 2.1.323 on Windows 11. Each release needs a passing Windows report from
`scripts/test-windows-report.ps1`.

## Development

```powershell
bun install --frozen-lockfile --ignore-scripts
bun test                       # all tests; `bun test --coverage` enforces 85% lines per file
bun run test:windows           # Windows-only tests
bun run lint                   # biome ci
bun run typecheck              # tsc --noEmit
bun run build                  # dist/hub.exe, dist/hubd.exe and dist/SessionHubTray.exe
dotnet test gui/SessionHub.Tests                   # tray app logic tests
powershell -File scripts/test-windows-report.ps1   # Windows release report
```

| Path | What lives there |
| --- | --- |
| `src/daemon`, `src/ingest`, `src/status` | Collector loop, transcript tailing, status extraction |
| `src/store`, `src/security` | SQLite schema and migrations, secret masking |
| `src/send` | Relay command and SHA-256 delivery verification |
| `src/bridge`, `src/tui`, `src/cli` | Tray data link, terminal app, commands |
| `gui/` | Tray app: `SessionHub.Core` (no WPF), `SessionHub.Tray` (WPF), `SessionHub.Tests` |

CI (`.github/workflows/ci.yml`) runs on GitHub-hosted runners only:

| Job | Runner | What it checks |
| --- | --- | --- |
| `test` | `ubuntu-24.04` | lint, typecheck, tests with the coverage gate, `bun audit`, gitleaks |
| `gui` | `ubuntu-24.04` | tray app locked restore, tests, build with warnings as errors, publish as shipped |
| `windows` | `windows-2025` | the full test suite on Windows, plus the Windows-only suite (registry, ACLs, processes) |
| `semgrep` | `ubuntu-24.04` | Semgrep CE (OWASP Top 10, secrets, C#, TypeScript packs); fails on ERROR findings |

CodeQL scans pushes and pull requests to `main`.

## License

MIT. See [`LICENSE`](LICENSE).
