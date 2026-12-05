import { describe, expect, test } from "bun:test";
import {
  createTimeFromProcessList,
  filetimeToEpochMs,
  SPI_CREATE_TIME,
  SPI_PID,
  startTimeWithFallback,
} from "../../src/platform/process-list.ts";

/** 100 ns ticks for an epoch-ms time. */
const ticks = (ms: number) => BigInt(ms) * 10_000n + 116_444_736_000_000_000n;
const T0 = 1_763_000_000_000;

/** A SystemProcessInformation buffer: one entry per [pid, createTicks], `size` bytes each. */
function list(entries: [number, bigint][], size = 256): Uint8Array {
  const buf = new Uint8Array(entries.length * size);
  const v = new DataView(buf.buffer);
  entries.forEach(([pid, create], i) => {
    const at = i * size;
    v.setUint32(at, i === entries.length - 1 ? 0 : size, true);
    v.setBigInt64(at + SPI_CREATE_TIME, create, true);
    v.setBigUint64(at + SPI_PID, BigInt(pid), true);
  });
  return buf;
}

describe("startTimeWithFallback", () => {
  test("the handle's time when the process opens; the list is not read", () => {
    const listed: number[] = [];
    const t = startTimeWithFallback(
      7,
      () => T0,
      (p) => {
        listed.push(p);
        return T0 + 1;
      },
    );
    expect(t).toBe(T0);
    expect(listed).toEqual([]);
  });

  test("the list's time when the process cannot be opened (a reused pid owned by SYSTEM)", () => {
    expect(
      startTimeWithFallback(
        3764,
        () => null,
        (p) => (p === 3764 ? T0 + 60_000 : null),
      ),
    ).toBe(T0 + 60_000);
  });

  test("null only when both are null", () => {
    expect(
      startTimeWithFallback(
        7,
        () => null,
        () => null,
      ),
    ).toBeNull();
  });
});

describe("filetimeToEpochMs", () => {
  test("converts 100 ns ticks since 1601 to epoch ms; null at or before 1970", () => {
    expect(filetimeToEpochMs(ticks(T0))).toBe(T0);
    expect(filetimeToEpochMs(ticks(T0) + 9_999n)).toBe(T0);
    expect(filetimeToEpochMs(116_444_736_000_000_000n)).toBeNull();
    expect(filetimeToEpochMs(0n)).toBeNull();
  });
});

describe("createTimeFromProcessList", () => {
  test("finds the pid's creation time in any entry, first, middle or last", () => {
    const buf = list([
      [0, 0n],
      [4, ticks(T0 - 1_000)],
      [3764, ticks(T0 + 60_000)],
      [9000, ticks(T0 + 120_000)],
    ]);
    expect(createTimeFromProcessList(buf, 4)).toBe(T0 - 1_000);
    expect(createTimeFromProcessList(buf, 3764)).toBe(T0 + 60_000);
    expect(createTimeFromProcessList(buf, 9000)).toBe(T0 + 120_000);
  });

  test("null for a pid not in the list, a zero creation time (Idle), or an empty buffer", () => {
    const buf = list([
      [0, 0n],
      [4, ticks(T0)],
    ]);
    expect(createTimeFromProcessList(buf, 5)).toBeNull();
    expect(createTimeFromProcessList(buf, 0)).toBeNull();
    expect(createTimeFromProcessList(new Uint8Array(0), 4)).toBeNull();
  });

  test("stops at a truncated entry or a next offset that leaves the buffer instead of reading past it", () => {
    const short = list([[4, ticks(T0)]]).subarray(0, SPI_PID + 4);
    expect(createTimeFromProcessList(short, 4)).toBeNull();
    const bad = list([
      [4, ticks(T0)],
      [7, ticks(T0)],
    ]);
    new DataView(bad.buffer).setUint32(0, 1_000_000, true);
    expect(createTimeFromProcessList(bad, 7)).toBeNull();
    expect(createTimeFromProcessList(bad, 4)).toBe(T0);
  });

  test("nothing after the entry whose next offset is 0 is read", () => {
    const buf = list([
      [4, ticks(T0)],
      [7, ticks(T0)],
    ]);
    new DataView(buf.buffer).setUint32(0, 0, true);
    expect(createTimeFromProcessList(buf, 7)).toBeNull();
  });

  test("a negative creation time is null", () => {
    expect(createTimeFromProcessList(list([[4, -1n]]), 4)).toBeNull();
  });

  test("an entry whose next offset is smaller than an entry cannot loop forever", () => {
    const buf = list([
      [4, ticks(T0)],
      [7, ticks(T0)],
    ]);
    new DataView(buf.buffer).setUint32(0, 8, true);
    expect(createTimeFromProcessList(buf, 7)).toBeNull();
  });
});
