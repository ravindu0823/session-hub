import { describe, expect, test } from "bun:test";
import { findRepeats, numberLinks, openLines, type Repeat } from "../../src/status/repeats";

const LIST = "**Waiting on you**\n- 🟡 dev tab: AB-Q1, AB-Q2\n- ✅ AB-Q3 done";
const a = (text: string, ts = "2026-01-01T10:00:00.000Z", tab = "dev") => ({ ts, tab, text });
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
    for (const s of ["not answered yet", "not yet answered", "unanswered", "never settled"])
      expect(ids(findRepeats(`**Waiting on you**\n- AB-Q1: ${s}`, [a("AB-Q1 yes")], none))).toEqual(
        ["AB-Q1"],
      );
  });

  test("lower case and shorthand", () => {
    expect(ids(findRepeats(LIST, [a("ab-q1, 2 yes")], none))).toEqual(["AB-Q1", "AB-Q2"]);
    expect(ids(findRepeats(LIST, [a("ab-q1 and 2 yes")], none))).toEqual(["AB-Q1", "AB-Q2"]);
    expect(ids(findRepeats(LIST, [a("AB-Q1 yes and ab-q2 no")], none))).toEqual(["AB-Q1", "AB-Q2"]);
  });

  test("an answer that names the ID later in the line does not count", () =>
    expect(findRepeats(LIST, [a("please look at AB-Q1 again")], none)).toEqual([]));

  test("not an answer: question, pasted text, start brief", () => {
    for (const t of [
      "AB-Q1 what is this?",
      '<pasted_content id="1">\nAB-Q1 yes\n</pasted_content id="1">',
      '<pasted_content id="1">\nAB-Q1 yes',
      "You are dev, in C:\\x.\nAB-Q1 yes",
    ])
      expect(findRepeats(LIST, [a(t)], none)).toEqual([]);
  });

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
