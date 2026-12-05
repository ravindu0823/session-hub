import { dlopen } from "bun:ffi";
import { createTimeFromProcessList, filetimeToEpochMs } from "../process-list";

const PROCESS_QUERY_LIMITED_INFORMATION = 0x1000;
/** Longest path QueryFullProcessImageNameW can return, in UTF-16 units. */
const MAX_PATH_UNITS = 32_768;
/** NtQuerySystemInformation class: every process with its start time, no process handle needed. */
const SYSTEM_PROCESS_INFORMATION = 5;
/** STATUS_INFO_LENGTH_MISMATCH as a signed NTSTATUS: the buffer was too small. */
const STATUS_INFO_LENGTH_MISMATCH = -1_073_741_820;
const LIST_START_BYTES = 512 * 1024;
const LIST_MAX_BYTES = 64 * 1024 * 1024;
const LIST_TRIES = 6;

function openKernel32() {
  return dlopen("kernel32.dll", {
    OpenProcess: { args: ["u32", "i32", "u32"], returns: "ptr" },
    QueryFullProcessImageNameW: { args: ["ptr", "u32", "ptr", "ptr"], returns: "i32" },
    GetProcessTimes: { args: ["ptr", "ptr", "ptr", "ptr", "ptr"], returns: "i32" },
    CloseHandle: { args: ["ptr"], returns: "i32" },
  });
}

type Kernel32 = ReturnType<typeof openKernel32>["symbols"];
type Handle = NonNullable<ReturnType<Kernel32["OpenProcess"]>>;
/** Loaded once and kept: the bridge asks on every poll, and dlopen compiles its call stubs each time. */
let kernel32: Kernel32 | null = null;
/** Reused between calls (64 KiB); every call sets `size` before using it. */
const buf = new Uint16Array(MAX_PATH_UNITS);
const size = new Uint32Array(1);
/** Four FILETIMEs (creation, exit, kernel, user), each two u32 (low, high). */
const times = new Uint32Array(8);

/** Runs `fn` with a query handle to the process; null when the pid is invalid or cannot be opened. */
function withProcess<T>(pid: number, fn: (k: Kernel32, h: Handle) => T): T | null {
  if (!Number.isInteger(pid) || pid <= 0 || pid > 0xffff_ffff) return null;
  kernel32 ??= openKernel32().symbols;
  const k = kernel32;
  const h = k.OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
  if (h === null) return null;
  try {
    return fn(k, h);
  } finally {
    k.CloseHandle(h);
  }
}

/**
 * Full Win32 path of the process's executable, or null when the pid is invalid, gone, or cannot be
 * opened (for example a protected process). The handle is closed on every path.
 */
export function processImagePath(pid: number): string | null {
  return withProcess(pid, (k, h) => {
    size[0] = MAX_PATH_UNITS;
    if (k.QueryFullProcessImageNameW(h, 0, buf, size) === 0) return null;
    const units = size[0] ?? 0;
    return Buffer.from(buf.buffer, 0, units * 2).toString("utf16le");
  });
}

/**
 * When the process started (GetProcessTimes creation time), in epoch ms; null when the pid is
 * invalid or gone. Together with the pid it names one process: a pid reused later has a later start
 * time. A process this user cannot open (a SYSTEM service that took the pid of a daemon killed by a
 * restart) is looked up in the process list instead, so a reused pid never reads as "unknown". The
 * handle is closed on every path.
 */
export function processStartTime(pid: number): number | null {
  const opened = withProcess(pid, (k, h) => {
    times.fill(0);
    const ft = (i: number) => times.subarray(i * 2, i * 2 + 2);
    if (k.GetProcessTimes(h, ft(0), ft(1), ft(2), ft(3)) === 0) return null;
    return filetimeToEpochMs((BigInt(times[1] ?? 0) << 32n) | BigInt(times[0] ?? 0));
  });
  return opened ?? listedStartTime(pid);
}

let ntdll: { NtQuerySystemInformation: (...a: unknown[]) => number } | null = null;

/**
 * The pid's start time (epoch ms) from NtQuerySystemInformation(SystemProcessInformation), which
 * lists every process without opening any of them; null when the pid is invalid or not listed, or
 * the list cannot be read. 64-bit layout only (Bun on Windows is x64 or arm64).
 */
export function listedStartTime(pid: number): number | null {
  if (!Number.isInteger(pid) || pid <= 0 || pid > 0xffff_ffff) return null;
  if (process.arch !== "x64" && process.arch !== "arm64") return null;
  ntdll ??= dlopen("ntdll.dll", {
    NtQuerySystemInformation: { args: ["u32", "ptr", "u32", "ptr"], returns: "i32" },
  }).symbols as unknown as { NtQuerySystemInformation: (...a: unknown[]) => number };
  const needed = new Uint32Array(1);
  let bytes = LIST_START_BYTES;
  for (let i = 0; i < LIST_TRIES && bytes <= LIST_MAX_BYTES; i++) {
    const list = new Uint8Array(bytes);
    const status = ntdll.NtQuerySystemInformation(SYSTEM_PROCESS_INFORMATION, list, bytes, needed);
    if (status === 0) return createTimeFromProcessList(list, pid);
    if (status !== STATUS_INFO_LENGTH_MISMATCH) return null;
    // Processes can start between calls: leave room above what was asked for.
    bytes = Math.max(bytes * 2, (needed[0] ?? 0) + 64 * 1024);
  }
  return null;
}
