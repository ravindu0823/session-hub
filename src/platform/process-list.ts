// Pure parsing of NtQuerySystemInformation(SystemProcessInformation) output (64-bit layout), so it
// can be tested on any OS. The Win32 call itself lives in windows/process.ts.

/** 100 ns FILETIME ticks between 1601-01-01 and 1970-01-01. */
const FILETIME_UNIX_EPOCH = 116_444_736_000_000_000n;

/** SYSTEM_PROCESS_INFORMATION, 64-bit: NextEntryOffset (u32) at 0, CreateTime (i64) at 0x20. */
export const SPI_CREATE_TIME = 0x20;
/** UniqueProcessId (HANDLE, 8 bytes) at 0x50. */
export const SPI_PID = 0x50;
/** The bytes of an entry this parser reads; a next offset smaller than this is corrupt. */
const ENTRY_MIN = SPI_PID + 8;

/** Epoch ms for a FILETIME tick count; null at or before 1970 (unset or invalid). */
export function filetimeToEpochMs(ticks: bigint): number | null {
  if (ticks <= FILETIME_UNIX_EPOCH) return null;
  return Number((ticks - FILETIME_UNIX_EPOCH) / 10_000n);
}

/**
 * A start time from the process handle, or, when the process cannot be opened (or its times cannot
 * be read), from the process list. Null only when both are null.
 */
export function startTimeWithFallback(
  pid: number,
  opened: (pid: number) => number | null,
  listed: (pid: number) => number | null,
): number | null {
  return opened(pid) ?? listed(pid);
}

/**
 * The creation time (epoch ms) of `pid` in a SystemProcessInformation buffer; null when the pid is
 * not listed or has no creation time (the Idle process). Never reads past the buffer: a truncated
 * entry or an out-of-range or too-small next offset ends the walk.
 */
export function createTimeFromProcessList(buf: Uint8Array, pid: number): number | null {
  const v = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  const want = BigInt(pid);
  let at = 0;
  while (at + ENTRY_MIN <= buf.byteLength) {
    if (v.getBigUint64(at + SPI_PID, true) === want) {
      return filetimeToEpochMs(v.getBigInt64(at + SPI_CREATE_TIME, true));
    }
    const next = v.getUint32(at, true);
    if (next === 0 || next < ENTRY_MIN) return null;
    at += next;
  }
  return null;
}
