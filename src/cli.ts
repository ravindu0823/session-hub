import { main } from "./cli-main.ts";

// hub.exe: every command, including the TUI. The daemon itself runs from hubd.exe (src/daemon-main.ts).

process.exit(await main(Bun.argv.slice(2), import.meta.path));
