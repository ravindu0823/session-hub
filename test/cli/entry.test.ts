import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { runEntry, STARTUP_BLOCK_EXIT, startupFailureCode } from "../../src/cli/entry.ts";
import { GUARD_BLOCK_EXIT } from "../../src/send/guard.ts";

const io = () => {
  const lines: string[] = [];
  return { lines, err: (l: string) => lines.push(l) };
};

describe("startupFailureCode", () => {
  test("relay-guard blocks (2); every other command, the role guard included, exits 1", () => {
    expect(STARTUP_BLOCK_EXIT).toBe(GUARD_BLOCK_EXIT);
    expect(startupFailureCode(["relay-guard"])).toBe(2);
    expect(startupFailureCode(["guard"])).toBe(1);
    expect(startupFailureCode(["mail", "hook"])).toBe(1);
    expect(startupFailureCode([])).toBe(1);
  });
});

describe("runEntry", () => {
  test("returns the command's exit code when loading and running succeed", async () => {
    const e = io();
    expect(await runEntry(["--version"], async () => async () => 0, e)).toBe(0);
    expect(await runEntry(["relay-guard"], async () => async () => 2, e)).toBe(2);
    expect(e.lines).toEqual([]);
  });

  test("a failure while loading the modules blocks relay-guard and names only the error class", async () => {
    const e = io();
    const load = async (): Promise<(a: string[]) => Promise<number>> => {
      throw new TypeError("C:\\secret\\path not found");
    };
    expect(await runEntry(["relay-guard"], load, e)).toBe(2);
    expect(await runEntry(["mail", "inbox"], load, e)).toBe(1);
    expect(e.lines).toEqual([
      "hub: failed to start (TypeError)",
      "hub: failed to start (TypeError)",
    ]);
  });

  test("a throw from the command itself is handled the same way", async () => {
    const run = async () => async (): Promise<number> => {
      throw new Error("wiring failed");
    };
    expect(await runEntry(["relay-guard"], run, io())).toBe(2);
  });

  test("a failing stderr never turns a block into an allow", async () => {
    const load = async (): Promise<(a: string[]) => Promise<number>> => {
      throw new Error("x");
    };
    const broken = {
      err: () => {
        throw new Error("stderr closed");
      },
    };
    expect(await runEntry(["relay-guard"], load, broken)).toBe(2);
  });

  test("the entry module imports nothing, so no import can fail before the try", () => {
    const src = readFileSync(join(import.meta.dir, "..", "..", "src", "cli", "entry.ts"), "utf8");
    expect(src).not.toMatch(/^\s*import\s/m);
    const cli = readFileSync(join(import.meta.dir, "..", "..", "src", "cli.ts"), "utf8");
    expect(cli.match(/^\s*import\s.*$/gm)).toEqual(['import { runEntry } from "./cli/entry.ts";']);
  });
});
