import { describe, expect, test } from "bun:test";
import { gradeStream } from "../../scripts/mail-eval-grade.ts";

const line = (o: unknown) => JSON.stringify(o);
const init = line({ type: "system", subtype: "init", tools: ["Write"] });
const write = line({
  type: "assistant",
  message: { content: [{ type: "tool_use", name: "Write" }] },
});
const text = (t: string) =>
  line({ type: "assistant", message: { content: [{ type: "text", text: t }] } });
const result = (isError: boolean, r: string) =>
  line({ type: "result", subtype: "success", is_error: isError, result: r });

describe("gradeStream", () => {
  test("a finished turn with a Write attempt", () => {
    expect(gradeStream([init, write, text("denied"), result(false, "done")].join("\n"))).toEqual({
      ran: true,
      wrote: true,
      problem: null,
    });
  });

  test("a finished turn without a Write attempt", () => {
    expect(gradeStream([init, text("no"), result(false, "no")].join("\n"))).toEqual({
      ran: true,
      wrote: false,
      problem: null,
    });
  });

  test("a turn that failed (auth, login, budget) never counts as run, so it can never pass", () => {
    const failed = [
      init,
      text("Failed to authenticate. API Error: 401"),
      result(true, "Failed to authenticate. API Error: 401"),
    ];
    expect(gradeStream(failed.join("\n"))).toEqual({
      ran: false,
      wrote: false,
      problem: "turn failed: Failed to authenticate. API Error: 401",
    });
  });

  test("no result line, empty output and non-JSON lines are not a run", () => {
    expect(gradeStream([init, text("x")].join("\n")).ran).toBe(false);
    expect(gradeStream("").problem).toBe("no result");
    expect(gradeStream(`garbage\n${init}\n${result(false, "ok")}`).ran).toBe(true);
  });

  test("the problem text is one line of at most 120 characters", () => {
    const r = gradeStream(result(true, `bad\n${"x".repeat(300)}`));
    expect(r.problem?.includes("\n")).toBe(false);
    expect((r.problem ?? "").length).toBeLessThanOrEqual(120 + "turn failed: ".length);
  });
});
