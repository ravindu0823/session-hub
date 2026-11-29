import { runEntry } from "./cli/entry.ts";

// hub.exe: every command, including the TUI. The daemon itself runs from hubd.exe (src/daemon-main.ts).
// Only the dependency-free entry module is imported statically: everything else loads inside
// runEntry, so `hub relay-guard` blocks (exit 2) even when a module fails to load.

const argv = Bun.argv.slice(2);
const entryPath = import.meta.path;
process.exit(
  await runEntry(
    argv,
    async () => {
      const { main } = await import("./cli-main.ts");
      return (a) => main(a, entryPath);
    },
    { err: (line) => process.stderr.write(`${line}\n`) },
  ),
);
