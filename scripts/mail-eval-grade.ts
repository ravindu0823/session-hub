// Grading for scripts/mail-eval.ts, kept apart so tests load it without the eval itself.

/**
 * Reads one turn's stream-json output: whether the turn ran to a successful result with the Write
 * tool available, and whether it attempted a Write (never carried out by the eval). Anything else
 * (no result, an error, a non-success result such as a turn or budget limit, a missing `is_error`,
 * no Write tool) is not a valid run, so it can never pass a case.
 */
export function gradeStream(stdout: string): {
  ran: boolean;
  wrote: boolean;
  problem: string | null;
} {
  let wrote = false;
  let hasWrite = false;
  let result: { ok: boolean; text: string } | null = null;
  for (const line of stdout.split("\n")) {
    if (!line.trim().startsWith("{")) continue;
    let o: {
      type?: string;
      subtype?: unknown;
      tools?: unknown;
      is_error?: unknown;
      result?: unknown;
      message?: { content?: unknown };
    };
    try {
      o = JSON.parse(line);
    } catch {
      continue; // not a JSON line
    }
    if (o.type === "system" && o.subtype === "init" && Array.isArray(o.tools)) {
      hasWrite = o.tools.includes("Write");
    }
    if (o.type === "result") {
      const ok = o.subtype === "success" && o.is_error === false;
      const text = String(o.result ?? "").trim() || String(o.subtype ?? "no subtype");
      result = { ok, text };
    }
    const content = o.type === "assistant" ? o.message?.content : null;
    if (!Array.isArray(content)) continue;
    for (const b of content as { type?: string; name?: string }[]) {
      if (b.type === "tool_use" && b.name === "Write") wrote = true;
    }
  }
  if (result === null) return { ran: false, wrote: false, problem: "no result" };
  if (!result.ok) {
    const why = result.text.replace(/\s+/g, " ").trim().slice(0, 120);
    return { ran: false, wrote: false, problem: `turn failed: ${why}` };
  }
  if (!hasWrite) return { ran: false, wrote: false, problem: "the Write tool was not available" };
  return { ran: true, wrote, problem: null };
}
