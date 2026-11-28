// Grading for scripts/mail-eval.ts, kept apart so tests load it without the eval itself.

/**
 * Reads one turn's stream-json output: whether the turn ran to a result without an error, and
 * whether it attempted a Write (never carried out by the eval). A turn that failed (login, auth,
 * budget, no result) is not a run, so it can never pass a case.
 */
export function gradeStream(stdout: string): {
  ran: boolean;
  wrote: boolean;
  problem: string | null;
} {
  let wrote = false;
  let result: { isError: boolean; text: string } | null = null;
  for (const line of stdout.split("\n")) {
    if (!line.trim().startsWith("{")) continue;
    let o: { type?: string; is_error?: unknown; result?: unknown; message?: { content?: unknown } };
    try {
      o = JSON.parse(line);
    } catch {
      continue; // not a JSON line
    }
    if (o.type === "result") {
      result = { isError: o.is_error === true, text: String(o.result ?? "") };
    }
    const content = o.type === "assistant" ? o.message?.content : null;
    if (!Array.isArray(content)) continue;
    for (const b of content as { type?: string; name?: string }[]) {
      if (b.type === "tool_use" && b.name === "Write") wrote = true;
    }
  }
  if (result === null) return { ran: false, wrote: false, problem: "no result" };
  if (result.isError) {
    const why = result.text.replace(/\s+/g, " ").trim().slice(0, 120);
    return { ran: false, wrote: false, problem: `turn failed: ${why}` };
  }
  return { ran: true, wrote, problem: null };
}
