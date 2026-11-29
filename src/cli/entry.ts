// hub.exe's fail-closed entry logic. This module imports nothing, so loading it cannot fail; every
// other module (the TUI, Ink and its WebAssembly layout engine, the Windows platform) is loaded
// inside runEntry's try, so a failure there still gives the right exit code.

/**
 * The exit code that blocks a PreToolUse call. Claude Code runs the tool call on any other code, so
 * the relay's guard must never end with anything else when it fails. Same value as
 * GUARD_BLOCK_EXIT in src/send/guard.ts (a test keeps them equal).
 */
export const STARTUP_BLOCK_EXIT = 2;

/** The exit code when hub.exe fails before or outside its command: relay-guard blocks; others 1. */
export function startupFailureCode(argv: readonly string[]): number {
  return argv[0] === "relay-guard" ? STARTUP_BLOCK_EXIT : 1;
}

/**
 * Loads the command runner and runs `argv`. Any throw (a module that fails to load, wiring that
 * fails, an error the runner did not catch) ends with startupFailureCode, after one stderr line
 * naming only the error class; a failing stderr never changes the code.
 */
export async function runEntry(
  argv: string[],
  load: () => Promise<(argv: string[]) => Promise<number>>,
  io: { err(line: string): void },
): Promise<number> {
  try {
    const run = await load();
    return await run(argv);
  } catch (e) {
    try {
      io.err(`hub: failed to start (${e instanceof Error ? e.name : "unknown"})`);
    } catch {
      // stderr is gone: the exit code still decides
    }
    return startupFailureCode(argv);
  }
}
