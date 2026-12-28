import { describe, expect, test } from "bun:test";
import {
  findRepeats,
  lastList,
  numberLinks,
  openLines,
  type Repeat,
} from "../../src/status/repeats";

const LIST = "**Waiting on you**\n- 🟡 dev tab: AB-Q1, AB-Q2\n- ✅ AB-Q3 done";
const a = (text: string, ts = "2026-01-01T10:00:00.000Z", tab = "dev") => ({
  ts,
  tab,
  text,
  first: false,
});
const ids = (r: Repeat[]) => r.map((x) => x.id);
const none = new Map<string, string>();

describe("openLines", () => {
  test("a ✅ group is not open, the next group is", () =>
    expect(
      openLines("**Waiting on you**\n✅ **Settled**\n- AB-Q1\n🟢 **Here**\n- AB-Q2"),
    ).toContain("- AB-Q2"));

  test("a ✅ group's items are left out", () =>
    expect(
      openLines("**Waiting on you**\n✅ **Settled**\n- AB-Q1\n🟢 **Here**\n- AB-Q2"),
    ).not.toContain("- AB-Q1"));

  test("the three sections, bold or as a markdown heading, with either apostrophe", () => {
    for (const h of [
      "**Next steps**",
      "**Next steps:**",
      "## Next steps",
      "**What's remaining**",
      "### What’s remaining",
      "**Waiting on you**",
    ])
      expect(openLines(`Intro\n${h}\n- AB-Q1`)).toContain("- AB-Q1");
  });

  test("text on the heading's own line is open", () =>
    expect(ids(findRepeats("**Next steps:** you answer AB-Q1", [a("AB-Q1 yes")], none))).toEqual([
      "AB-Q1",
    ]));

  test("another heading ends the section", () => {
    expect(openLines("**Next steps**\n- AB-Q1\n## Notes\n- AB-Q2")).toEqual(["- AB-Q1"]);
    expect(openLines("**Next steps**\n- AB-Q1\n**Notes**\n- AB-Q2")).toEqual(["- AB-Q1"]);
  });

  test("a bold item that names an ID does not end the section", () =>
    expect(openLines("**Waiting on you**\n**AB-Q1**\n- AB-Q2")).toEqual(["**AB-Q1**", "- AB-Q2"]));

  test("no list, no lines", () => expect(openLines("AB-Q1 is in.")).toEqual([]));

  test("a sub-heading of the section keeps it, the next one of its level ends it", () =>
    expect(
      openLines(
        "## Waiting on you\n### 🔴 Urgent\n- AB-Q1\n### ✅ Settled\n- AB-Q2\n## Notes\n- AB-Q3",
      ),
    ).toEqual(["- AB-Q1"]));

  test("a group header that names an ID ends the settled group", () =>
    expect(openLines("**Waiting on you**\n✅ **Settled**\n- AB-Q9\n🟢 **Here:** AB-Q1")).toEqual([
      "🟢 **Here:** AB-Q1",
    ]));

  test("the items under a ✅ bullet are settled, its siblings are not", () =>
    expect(openLines("**Waiting on you**\n- ✅ Settled\n  - AB-Q1\n- AB-Q2")).toEqual(["- AB-Q2"]));

  test("plain text after the list is not open, a later group or item is", () => {
    expect(openLines("**Next steps**\n1. Me: test\n\nAB-Q1 is merged.")).toEqual(["1. Me: test"]);
    expect(
      openLines("**Waiting on you**\n- AB-Q1\n\n🟢 **Here:** AB-Q2\n\n**AB-Q3** go?\n\nAB-Q4: go?"),
    ).toHaveLength(4);
  });

  test("a code block is not a list", () =>
    expect(openLines("```\n**Next steps**\n- AB-Q1\n```\nStill open: AB-Q2")).toEqual([
      "Still open: AB-Q2",
    ]));

  test("still open: the list below it, or the IDs before it", () => {
    expect(openLines("Still open:\n- AB-Q1")).toEqual(["- AB-Q1"]);
    expect(openLines("**Still open:**\n- AB-Q1")).toEqual(["- AB-Q1"]);
    expect(openLines("AB-Q9 is in. AB-Q1 and AB-Q2 are still open.")).toEqual([
      " AB-Q1 and AB-Q2 are still open.",
    ]);
    expect(openLines("AB-Q1 is merged, the PR is not. Still open: order 48213")).toEqual([
      "Still open: order 48213",
    ]);
  });
});

describe("lastList", () => {
  const open = "**Waiting on you**\n- AB-Q1";

  test("the newest reply with a list, also when nothing on it is open", () => {
    const done = "**Waiting on you**\n- AB-Q1: answered 10:00, part left: the date";
    expect(lastList(["Working.", done, open])?.reply).toBe(done);
    expect(lastList(["Working.", "The PR is still open.", open])?.reply).toBe(open);
    expect(lastList(["Still open: AB-Q2", open])?.reply).toBe("Still open: AB-Q2");
    expect(lastList(["Working."])).toBeNull();
  });

  test("the IDs a later reply marks as answered", () => {
    const l = lastList(["AB-Q1: answered 10:00.\nAB-Q2: not answered", open]);
    expect([...(l?.closed ?? [])]).toEqual(["AB-Q1"]);
  });
});

describe("findRepeats", () => {
  test("an answered ID on an open line", () =>
    expect(findRepeats(LIST, [a("AB-Q1 yes")], none)).toEqual([
      {
        id: "AB-Q1",
        ts: "2026-01-01T10:00:00.000Z",
        tab: "dev",
        words: "AB-Q1 yes",
        via: "id",
        number: null,
      },
    ]));

  test("a settled line is not open", () =>
    expect(findRepeats(LIST, [a("AB-Q3 yes")], none)).toEqual([]));

  test("next steps and still open", () => {
    expect(ids(findRepeats("**Next steps**\n1. You: answer AB-Q1", [a("AB-Q1 no")], none))).toEqual(
      ["AB-Q1"],
    );
    expect(
      ids(findRepeats("10:00: nothing new. Still open: AB-Q1.", [a("AB-Q1 later")], none)),
    ).toEqual(["AB-Q1"]);
  });

  test("only the part after Still open counts", () =>
    expect(
      ids(findRepeats("AB-Q1 is answered. Still open: AB-Q2.", [a("AB-Q1 yes\nAB-Q2 yes")], none)),
    ).toEqual(["AB-Q2"]));

  test("text outside a list is not checked", () =>
    expect(findRepeats("AB-Q1 is in.", [a("AB-Q1 yes")], none)).toEqual([]));

  test("a line that says it was answered", () =>
    expect(
      findRepeats(
        "**Waiting on you**\n- AB-Q1: answered 10:00, part left: the date",
        [a("AB-Q1 yes")],
        none,
      ),
    ).toEqual([]));

  test("a line that says it was NOT answered is still open", () => {
    for (const s of [
      "not answered yet",
      "not yet answered",
      "unanswered",
      "never settled",
      "hasn't been answered",
      "waits until this is answered",
    ])
      expect(ids(findRepeats(`**Waiting on you**\n- AB-Q1: ${s}`, [a("AB-Q1 yes")], none))).toEqual(
        ["AB-Q1"],
      );
  });

  test("lower case and shorthand", () => {
    expect(ids(findRepeats(LIST, [a("ab-q1, 2 yes")], none))).toEqual(["AB-Q1", "AB-Q2"]);
    expect(ids(findRepeats(LIST, [a("ab-q1 and 2 yes")], none))).toEqual(["AB-Q1", "AB-Q2"]);
    expect(ids(findRepeats(LIST, [a("AB-Q1 yes and ab-q2 no")], none))).toEqual(["AB-Q1", "AB-Q2"]);
  });

  test("shorthand is read only when the number cannot be something else", () => {
    const list = "**Next steps**\n- AB-Q1, AB-Q2, AB-Q3, AB-Q10";
    const got = (t: string) => ids(findRepeats(list, [a(t)], none));
    for (const t of [
      "AB-Q1, 2 replicas are enough",
      "AB-Q1, 10:30 is fine",
      "AB-Q1 and 2 more servers",
      "AB-Q1, 2.5 GB",
      "AB-Q1, 2, 3 replicas",
    ])
      expect(got(t)).toEqual(["AB-Q1"]);
    for (const t of ["AB-Q1, 2", "AB-Q1/2: yes", "AB-Q1 and 2 approved", "AB-Q1, 2 are fine"])
      expect(got(t)).toEqual(["AB-Q1", "AB-Q2"]);
    expect(got("AB-Q1, 2 and 3 yes")).toEqual(["AB-Q1", "AB-Q2", "AB-Q3"]);
    expect(got("AB-Q1, 2 and AB-Q10 yes")).toEqual(["AB-Q1", "AB-Q2", "AB-Q10"]);
  });

  test("an answer that names the ID later in the line does not count", () =>
    expect(findRepeats(LIST, [a("please look at AB-Q1 again")], none)).toEqual([]));

  test("not an answer: question, pasted text, start brief", () => {
    for (const t of [
      "AB-Q1 what is this?",
      '<pasted_content id="1">\nAB-Q1 yes\n</pasted_content id="1">',
      '<pasted_content id="1">\nAB-Q1 yes',
    ])
      expect(findRepeats(LIST, [a(t)], none)).toEqual([]);
    for (const name of ["dev", "`dev`", "**dev**"])
      expect(
        findRepeats(LIST, [{ ...a(`You are ${name}, in C:\\x.\nAB-Q1 yes`), first: true }], none),
      ).toEqual([]);
  });

  test("a later message that starts with You are is no start brief", () =>
    expect(ids(findRepeats(LIST, [a("You are right, sorry.\nAB-Q1 yes")], none))).toEqual([
      "AB-Q1",
    ]));

  test("the owner's own words after a pasted block count", () =>
    expect(
      ids(
        findRepeats(
          LIST,
          [a('<pasted_content id="1">\nx\n</pasted_content id="1">\nAB-Q1 yes')],
          none,
        ),
      ),
    ).toEqual(["AB-Q1"]));

  test("the newest answer wins, in any order", () => {
    const old = a("AB-Q1 yes");
    const late = a("AB-Q1 no", "2026-01-01T11:00:00.000Z");
    expect(findRepeats(LIST, [late, old], none)[0]?.words).toBe("AB-Q1 no");
    expect(findRepeats(LIST, [old, late], none)[0]?.words).toBe("AB-Q1 no");
  });

  test("the last line about an ID wins within one message", () =>
    expect(findRepeats(LIST, [a("AB-Q1 yes\nAB-Q1 no, stop")], none)[0]?.words).toBe(
      "AB-Q1 no, stop",
    ));

  test("the cut never splits a character", () => {
    const words = findRepeats(LIST, [a(`AB-Q1 ${"x".repeat(113)}\u{1F600} end`)], none)[0]?.words;
    expect(words).toBe(`AB-Q1 ${"x".repeat(113)}`);
  });

  test("words are cut at 120 characters", () =>
    expect(findRepeats(LIST, [a(`AB-Q1 ${"x".repeat(500)}`)], none)[0]?.words.length).toBe(120));

  test("an ID without a family prefix is not checked", () =>
    expect(findRepeats("**Next steps**\n- run P0 and Q1", [a("P0 yes\nQ1 yes")], none)).toEqual(
      [],
    ));

  test("100,000 characters end in under a second", () => {
    const t0 = performance.now();
    findRepeats(`**Next steps**\n${"AB-Q1 ".repeat(17_000)}`, [a(" ".repeat(100_000))], none);
    findRepeats(
      `**Next steps**\n${"*".repeat(100_000)}`,
      [a("<pasted_content".repeat(7_000))],
      none,
    );
    for (const s of ["#", "**", "# **", "- ", "still open"])
      findRepeats(`${s}${" ".repeat(100_000)}x`, [a("AB-Q1 yes")], none);
    findRepeats("a-".repeat(50_000), [a("a-".repeat(50_000))], none);
    numberLinks([`AB-Q1 ${"12345 ".repeat(17_000)}`, "not ".repeat(25_000)]);
    expect(performance.now() - t0).toBeLessThan(1000);
  });
});

describe("numbers", () => {
  test("a number tied to an answered ID", () => {
    const links = numberLinks(["Still open: AB-Q1 (order 48213 before 00:00), AB-Q2"]);
    expect([...links]).toEqual([["48213", "AB-Q1"]]);
    expect(
      findRepeats("**Next steps**\n1. You: decide on 48213", [a("AB-Q1 leave")], links)[0],
    ).toMatchObject({ id: "AB-Q1", via: "number", number: "48213" });
  });

  test("a number after the ID's own label", () =>
    expect([
      ...numberLinks(["- **AB-Q1, dev tab:** send the message for order 48213. I recommend yes."]),
    ]).toEqual([["48213", "AB-Q1"]]));

  test("the newest reply wins", () =>
    expect(numberLinks(["AB-Q2 (48213)", "AB-Q1 (48213)"]).get("48213")).toBe("AB-Q2"));

  test("one entry per question, the ID before the number", () =>
    expect(
      findRepeats(
        "**Next steps**\n- 48213\n- AB-Q1",
        [a("AB-Q1 leave")],
        new Map([["48213", "AB-Q1"]]),
      ),
    ).toMatchObject([{ id: "AB-Q1", via: "id", number: null }]));

  test("numbers that are not linked", () =>
    expect([
      ...numberLinks([
        "Still open: AB-Q1 (1234), AB-Q2 (1234567890), 77777 before AB-Q3",
        `AB-Q1 ${"x".repeat(61)} 88888`,
        "AB-Q1 v1.23456, 12345-6, x99999",
      ]),
    ]).toEqual([]));
});
