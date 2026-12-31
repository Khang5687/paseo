import {
  array,
  assert as assertProperty,
  boolean,
  constant,
  constantFrom,
  integer,
  nat,
  oneof,
  option,
  property,
  record,
  string,
  tuple,
  uniqueArray,
  type Arbitrary,
} from "fast-check";
import { describe, expect, it } from "vitest";
import { formatAnswerLine } from "@getpaseo/protocol/question-answer-line";
import { questionVersion } from "@getpaseo/protocol/question-version";
import { wrapPartlySpokenAnswers, wrapSpokenInput } from "@getpaseo/protocol/voice/spoken-input";
import {
  answerTextQuestions,
  applyReplyQuestions,
  markQueuedQuestions,
  mergeAskedQuestions,
  parseTextQuestions,
  setQuestionAnswer,
} from "./text-questions.js";

const AT = "2026-11-27T01:00:00.000Z";
const LATER = "2026-11-27T02:00:00.000Z";

const GRILLING_REPLY = [
  "Two things before I build.",
  "",
  "❓ **Q100** - **Strip icons**: round or square?",
  "Square fits the letter better.",
  "",
  "➡️ square icons with the project letter",
  "",
  "---",
  "",
  "❓ **Q104** - **Sidebar order**: what do I build first?",
  "",
  "➡️ build the project strip first, then last chat,",
  "urgent sort, Opt+Tab, quiet fold",
  "",
  "Goal: ship the sidebar.",
  "Left to do: your answers.",
].join("\n");

describe("parseTextQuestions", () => {
  it("reads label, title, body and the full pick from the grilling format", () => {
    expect(parseTextQuestions(GRILLING_REPLY, AT)).toEqual([
      {
        id: "Q100",
        label: "Q100",
        title: "Strip icons",
        body: "round or square?\nSquare fits the letter better.",
        pick: "square icons with the project letter",
        askedAt: AT,
      },
      {
        id: "Q104",
        label: "Q104",
        title: "Sidebar order",
        body: "what do I build first?",
        pick: "build the project strip first, then last chat,\nurgent sort, Opt+Tab, quiet fold",
        askedAt: AT,
      },
    ]);
  });

  it("rule: a pick keeps its own words, and no label the apps would write a second time", () => {
    const label = constantFrom(
      "",
      "My pick: ",
      "**My pick:** ",
      "**My pick**: ",
      "Pick - ",
      "my pick：",
    );
    // Words that only look like a label, or like his answer, are the pick's own.
    const pick = constantFrom(
      "I put it on the Omen",
      "Yes: A, one quiet button",
      "Yes, start now",
      "**SQLite**, in one file",
      "Pick-up on Friday",
      'say "my pick: A"',
    );
    assertProperty(
      property(label, pick, (written, words) => {
        const [question] = parseTextQuestions(
          `❓ **Q1** - **Where**: so?\n\n➡️ ${written}${words}`,
          AT,
        );
        expect(question.pick).toBe(words);
      }),
    );
    // One bold around the label and the pick's first words.
    const [question] = parseTextQuestions(
      "❓ **Q1** - **Where**: so?\n\n➡️ **My pick: A**, now",
      AT,
    );
    expect(question.pick).toBe("**A**, now");
  });

  it("accepts looser variants: label inside the bold, no bold, no label, no pick", () => {
    const reply = [
      "❓ **Q7 - Deploy now**: the build is green.",
      "➡️ My pick: yes, deploy",
      "❓ Q8 - Snooze length: until 9:00?",
      "❓ **Which host**: Omen or Mac?",
      "Some detail.",
      "",
      "Goal: something unrelated.",
    ].join("\n");
    const questions = parseTextQuestions(reply, AT);
    expect(
      questions.map(({ id, label, title, body, pick }) => ({ id, label, title, body, pick })),
    ).toEqual([
      {
        id: "Q7",
        label: "Q7",
        title: "Deploy now",
        body: "the build is green.",
        pick: "yes, deploy",
      },
      { id: "Q8", label: "Q8", title: "Snooze length", body: "until 9:00?", pick: null },
      {
        id: "t:which host",
        label: null,
        title: "Which host",
        body: "Omen or Mac?\nSome detail.",
        pick: null,
      },
    ]);
  });

  it("ignores a ❓ that does not start the line", () => {
    expect(parseTextQuestions("I wonder ❓ **Q1** - **x**: y\n  ❓ **Q2** - **z**: w", AT)).toEqual(
      [],
    );
  });
});

describe("mergeAskedQuestions", () => {
  it("replaces a question asked again and keeps the others in asked order", () => {
    const first = parseTextQuestions("❓ **Q1** - **A**: a\n❓ **Q2** - **B**: b", AT);
    const again = parseTextQuestions("❓ **Q1** - **A again**: a2", LATER);
    expect(mergeAskedQuestions(first, again).map((q) => [q.id, q.title])).toEqual([
      ["Q2", "B"],
      ["Q1", "A again"],
    ]);
  });
});

describe("answerTextQuestions", () => {
  const older = parseTextQuestions("❓ **Q1** - **Old**: o\n❓ **Free**: no label", AT);
  const newer = parseTextQuestions("❓ **Q2** - **New**: n\n❓ **Q3** - **Newer**: m", LATER);
  const open = mergeAskedQuestions(older, newer);
  const remaining = (message: string) => answerTextQuestions(open, message).map((q) => q.id);

  it("answers the labels a message names", () => {
    expect(remaining("Q2 (New) yes: the pick\nQ1 b")).toEqual(["Q3"]);
    expect(remaining("q3 a")).toEqual(["Q1", "Q2"]);
    expect(remaining("Q1 a Q2 b")).toEqual(["Q3"]);
    expect(remaining("Q2 Q3 gwr")).toEqual(["Q1"]);
    expect(remaining("Q2, Q3 and Q1: yes")).toEqual([]);
    expect(remaining("Q2 option b\nQ3 the second one")).toEqual(["Q1"]);
    expect(remaining("yes to Q2")).toEqual(["Q1", "Q3"]);
  });

  it("keeps a named question open when the words after its label push back or say nothing", () => {
    expect(remaining("Q2")).toEqual(["Q1", "Q2", "Q3"]);
    expect(remaining("Q2 why not both?")).toEqual(["Q1", "Q2", "Q3"]);
    expect(remaining("Q2 yes Q3 idk, research it")).toEqual(["Q1", "Q3"]);
  });

  it("answers a named question with typed words of the owner's own", () => {
    expect(remaining("Q2 I think the layout could be simpler")).toEqual(["Q1", "Q3"]);
    expect(remaining("Q2 a better approach is one list")).toEqual(["Q1", "Q3"]);
    expect(remaining("Q3 round chips first")).toEqual(["Q1", "Q2"]);
  });

  it("answers only the latest reply's questions on a blanket gwr or yes", () => {
    expect(remaining("gwr")).toEqual(["Q1"]);
    expect(remaining("Yes, go ahead")).toEqual(["Q1"]);
    expect(remaining("gwr for all")).toEqual([]);
  });

  it.each([
    "go",
    "Go ahead",
    "go on",
    "ok go",
    "ok, thanks",
    "OK 👍",
    "ok gwr",
    "yes do it",
    "Yes, please do it now.",
    "yes to all",
    "sure, go with your picks",
    "go with that",
    "yes\n\nthank you!",
    "gwr, and start with the rail",
  ])("takes %j as the answer to the questions just asked", (message) => {
    expect(remaining(message)).toEqual(["Q1"]);
  });

  it.each([
    "Go on with the rail.",
    "go ahead with the release",
    "go to the log and look",
    "ok, now fix the rail",
    "Okay so the build broke",
    "yes fix the rail too",
    "yes, and make it bigger",
    "sure thing is odd",
    "agreed with Tom on the price",
    "yes\n\nfix the rail",
    "ok?",
    "gwrite",
    "yesterday",
  ])("leaves the questions open on %j", (message) => {
    expect(remaining(message)).toEqual(["Q1", "Q2", "Q3"]);
  });

  it("keeps labelled questions open on a message about something else", () => {
    expect(remaining("Also, can you look at the build log?")).toEqual(["Q1", "Q2", "Q3"]);
    expect(remaining(`yes ${"and a long aside ".repeat(10)}`)).toEqual(["Q1", "Q2", "Q3"]);
  });

  it("answers a question without a label on any message", () => {
    expect(remaining("Also, can you look at the build log?")).not.toContain("t:free");
  });
});

describe("pushback on a named question", () => {
  const open = parseTextQuestions(
    [
      "❓ **Q380** - **Search engine**: SQLite FTS or Tantivy?",
      "➡️ SQLite FTS",
      "❓ **Q386** - **Usage page**: keep it on its own page?",
      "❓ **Q387** - **Language**: tiếng Việt?",
    ].join("\n"),
    AT,
  );
  const remaining = (message: string) => answerTextQuestions(open, message).map((q) => q.id);

  it("answers a label echoed with its title", () => {
    expect(remaining("Q380 yes")).toEqual(["Q386", "Q387"]);
    expect(remaining("Q380 (Search engine) yes: keep it in the daemon")).toEqual(["Q386", "Q387"]);
    expect(remaining("**Q380** Search engine: tantivy")).toEqual(["Q386", "Q387"]);
    expect(remaining("Q387 không")).toEqual(["Q380", "Q386"]);
  });

  it("answers a label echoed with a title that has brackets of its own", () => {
    const box = parseTextQuestions(
      [
        "❓ **Q531** - **Ship #365 (tap recording) in my next build?**: ok?",
        "❓ **Q5** - **Title (x)**: which?",
        "❓ **Q6** - **Pick**: a or b?",
      ].join("\n"),
      AT,
    );
    const left = (message: string) => answerTextQuestions(box, message).map((q) => q.id);
    expect(left("Q531 (Ship #365 (tap recording) in my next build?) yes: Yes: A, ship it")).toEqual(
      ["Q5", "Q6"],
    );
    expect(left("Q531 [Ship [tap] in my next build?] yes")).toEqual(["Q5", "Q6"]);
    expect(left("Q5 (Title (x)) why?")).toEqual(["Q531", "Q5", "Q6"]);
    expect(left("Q6 (b)")).toEqual(["Q531", "Q5"]);
    expect(left("Q6 (Pick) a")).toEqual(["Q531", "Q5"]);
  });

  it("keeps the question open on the owner's pushback", () => {
    const all = ["Q380", "Q386", "Q387"];
    expect(
      remaining(
        "Q380 (Search engine) I think there could be more optimized solutions for a local index. Research",
      ),
    ).toEqual(all);
    expect(
      remaining("Q386 I think Usage and this should be merged? idk challenge my idea"),
    ).toEqual(all);
    expect(remaining("Q380 yes, but wait for the benchmark")).toEqual(all);
  });
});

describe("answers a card sends", () => {
  const open = parseTextQuestions(
    [
      "❓ **Q12** - **Snooze**: how long?",
      "➡️ ask again in 5 minutes, or later?",
      "❓ **Q13** - **Port**: which?",
      "❓ **Q14** - **Same as Q13 (No ads)**: ok?",
    ].join("\n"),
    AT,
  );
  const remaining = (message: string) => answerTextQuestions(open, message).map((q) => q.id);

  it("closes a question answered with a pick whose own words read as pushback", () => {
    expect(remaining("Q12 (Snooze) yes: ask again in 5 minutes, or later?")).toEqual([
      "Q13",
      "Q14",
    ]);
    for (const opening of ["yes:", "go with"]) {
      for (const pick of ["ten minutes", "no, Q13 yes, or later?"]) {
        expect(remaining(`Q12 (Snooze) ${opening} the agent's pick "${pick}"`)).toEqual([
          "Q13",
          "Q14",
        ]);
      }
    }
    expect(remaining("Q14 (Same as Q13 (No ads)) yes: wait for the release")).toEqual([
      "Q12",
      "Q13",
    ]);
    const smiley = parseTextQuestions("❓ **Q12** - **Is it 5 :) or later?**: ok?", AT);
    expect(answerTextQuestions(smiley, "Q12 (Is it 5 :) or later?) yes: why not")).toEqual([]);
    // By hand, "no" with a question of its own is still pushback, and so is "go with" alone.
    expect(remaining("Q12 (Snooze) go with what?")).toEqual(["Q12", "Q13", "Q14"]);
    expect(remaining("Q12 (Snooze) no: why?")).toEqual(["Q12", "Q13", "Q14"]);
  });

  it("reads an answer pasted right behind other words", () => {
    const pasted = [
      'see what we can doQ12 (Snooze) yes: the agent\'s pick "ask again later, like Q14?"',
      "Q13 (Port) 6768",
    ].join("\n");
    expect(remaining(pasted)).toEqual(["Q14"]);
    expect(remaining("Q13 (Port) 6768Q12 (Snooze) ten minutes")).toEqual(["Q14"]);
    // Pushback stays pushback, and a label in a word without its own title names nothing.
    expect(remaining("one moreQ12 (Snooze) why?")).toEqual(["Q12", "Q13", "Q14"]);
    expect(remaining("faqQ12 yes")).toEqual(["Q12", "Q13", "Q14"]);
    expect(remaining("doQ12 (Port) yes")).toEqual(["Q12", "Q13", "Q14"]);
    expect(remaining("doQ12 (Snooze)")).toEqual(["Q12", "Q13", "Q14"]);
  });

  it("does not read an attached file's name as pushback", () => {
    expect(remaining("Q13 (Port) 6768 [files: why.png, later.txt]")).toEqual(["Q12", "Q14"]);
  });

  it("never closes a question another answer only mentions", () => {
    expect(remaining("Q14 (Same as Q13 (No ads)) 6768 please")).toEqual(["Q12", "Q13"]);
    expect(remaining("Q12 (Snooze) yes: the same rule as Q13 yes")).toEqual(["Q13", "Q14"]);
    expect(remaining("Q12 (Snooze) same as Q13")).toEqual(["Q13", "Q14"]);
    // A pick that quotes another card with its title, as an agent writes it.
    expect(remaining("Q12 (Snooze) yes: same as Q13 (Port), dark")).toEqual(["Q13", "Q14"]);
    const quoted = answerTextQuestions(open, "Q12 (Snooze) yes: A, and leave Q13 (Port) for later");
    expect(quoted).toEqual(open.slice(1));
    const withFree = [...open, ...parseTextQuestions("❓ **Free, see Q13**: ok?", AT)];
    expect(answerTextQuestions(withFree, "(Free, see Q13) yes: go")).toEqual(open);
  });

  it("still reads several answers written on one line", () => {
    expect(remaining("Q12 (Snooze) 10 minutes Q13 (Port) 6768")).toEqual(["Q14"]);
    expect(remaining("Q12 (a) Q13 b")).toEqual(["Q14"]);
    // Brackets that are not the title are his own shorthand, not a card's line.
    expect(remaining("Q12 (reminders) yes, Q13 no")).toEqual(["Q14"]);
    expect(remaining("Q12 (reminders) yes Q13 (the port) no")).toEqual(["Q14"]);
    expect(remaining("Q12 (like Q13) yes")).toEqual(["Q13", "Q14"]);
    // A card's line that only mentions Q13 looks the same, so Q13 needs its title here.
    expect(remaining("Q12 (Snooze) 10 minutes Q13 no")).toEqual(["Q13", "Q14"]);
  });

  it("closes with an emoji alone", () => {
    expect(remaining("Q13 (Port) 👍")).toEqual(["Q12", "Q14"]);
  });

  // Titles, picks and answers as the owner and his agents write them, awkward ones on purpose.
  const label = integer({ min: 1, max: 30 }).map((number) => `Q${number}`);
  const words = oneof(
    constantFrom("dark blue", "yes", "a", "Đổi màu", "square 🙂", "x".repeat(300), "[ok]"),
    constantFrom('say "Q3 no" here', 'the "', "no"),
    label.map((other) => `the same rule as ${other} no`),
    label.map((other) => `${other} yes`),
    string({ unit: constantFrom(..."xz1đ ()[]*_-.,:🙂"), minLength: 1, maxLength: 30 }),
  );
  const pushback = constantFrom("why", "ask again later", "wait for the release", "or both?");
  const title = oneof(
    words,
    pushback,
    label.map((other) => `Same as ${other}?`),
    constantFrom("Ship #365 (tap recording) now?", "Is it 5 :) or later?", "Quote [x"),
  )
    // As the reply parser hands them over: no edge spaces or bold marks, never empty.
    .map((text) => text.replaceAll("*", "").replace(/^[_\s]+|[_\s]+$/g, "") || "Theme");
  const file = constantFrom("why.png", "later, wait?.txt", "Q3 no.md", "a.png").map((fileName) => ({
    id: "f",
    fileName,
    mimeType: "",
    size: 1,
    path: "/f",
  }));
  const files = array(file, { maxLength: 2 });
  // What a card can hold: nothing, its pick, alone or with words he adds, or typed words, which may
  // push back.
  const action = oneof(
    constant({ kind: "skip" as const }),
    record({
      kind: constant("pick" as const),
      files,
      added: oneof(constant(""), words, pushback, constant("bigger on\nthe phone")),
    }),
    tuple(array(words, { minLength: 1, maxLength: 3 }), constantFrom(" ", "\n", "\n\n"))
      .map(([lines, gap]) => lines.join(gap))
      // Marks alone say nothing, so they answer nothing.
      .map((text) => (/[\p{L}\p{N}🙂]/u.test(text) ? text : `${text} x`))
      .chain((text) =>
        files.map((attached) => ({ kind: "typed" as const, text, files: attached })),
      ),
    tuple(words, pushback).map((parts) => ({
      kind: "pushback" as const,
      text: parts.join(" "),
      files: [],
    })),
  );
  const card = record({
    label: option(label, { freq: 6 }),
    title,
    pick: option(
      oneof(
        words,
        pushback,
        constantFrom("one\ntwo\n\nQ4 no", "Yes: A, or later?", 'the agent\'s pick "Q4 no"?'),
      ),
    ),
    // Picks point at each other: "same as Q3 (Theme), dark". Which card, and the words around it.
    quote: option(tuple(nat({ max: 5 }), constantFrom("", "same as ", "A, and leave "), words)),
    action,
  });
  const cards = uniqueArray(card, {
    minLength: 1,
    maxLength: 6,
    selector: (entry) => entry.label ?? `no label: ${entry.title}`,
  }).map((entries) =>
    entries.map((entry) => {
      const [index, before, after] = entry.quote ?? [entries.length, "", ""];
      const quoted = entries[index];
      if (!quoted || quoted === entry) return entry;
      return { ...entry, pick: `${before}${quoted.label ?? ""} (${quoted.title}) ${after}` };
    }),
  );
  const idOf = (entry: CardValue) => entry.label ?? `no label: ${entry.title}`;

  /**
   * Today's app writes "go with", or "yes:" for a host that does not take it, as apps before
   * 2026-12-28 did. Before 2026-12-25 the apps sent a pick as if he had said it; phones that old
   * still do.
   */
  type AppAge = "today" | "yes" | "old";
  const appAge = constantFrom<AppAge[]>("today", "yes", "old");
  function lineOf(
    app: AppAge,
    question: Parameters<typeof formatAnswerLine>[0],
    answer: Parameters<typeof formatAnswerLine>[1],
  ): string {
    const line = formatAnswerLine(question, answer, app === "today");
    if (app !== "old") return line;
    return line.replace(/ yes: the agent's pick "(.*)"(?=$| \[files: )/u, " yes: $1");
  }

  function answerOf({ pick, action: did }: CardValue) {
    if (did.kind === "skip") return null;
    if (did.kind !== "pick") return { pick: false, text: did.text, files: did.files };
    // The button is there only with a pick on the card.
    return { pick: true, text: pick === null ? "" : did.added, files: did.files };
  }

  function send(entries: readonly CardValue[], app: AppAge = "today", under = "") {
    const asked = entries.map((entry) => ({
      id: idOf(entry),
      label: entry.label,
      title: entry.title,
      body: "",
      pick: entry.pick,
      askedAt: AT,
    }));
    const lines: string[] = [];
    let held = asked as ReturnType<typeof parseTextQuestions>;
    entries.forEach((entry, index) => {
      const given = answerOf(entry);
      if (!given) return;
      const answer = { ...given, updatedAt: 1_000 + index };
      held = setQuestionAnswer(held, asked[index].id, answer) ?? held;
      lines.push(lineOf(app, asked[index], answer));
    });
    if (lines.length === 0) return { before: held, after: held };
    const message = lines.join("\n") + under;
    return { before: held, after: answerTextQuestions(held, message, new Date(500)) };
  }
  /** As the app tags a message in which some or all answers were spoken. */
  function sendSpoken(entries: readonly CardValue[], spoken: readonly boolean[]) {
    const asked = entries.map((entry) => ({
      id: idOf(entry),
      label: entry.label,
      title: entry.title,
      body: "",
      pick: entry.pick,
      askedAt: AT,
    }));
    const answered = entries.flatMap((entry, index) => {
      const answer = answerOf(entry);
      return answer
        ? [
            {
              name: entry.label ?? `answer ${index + 1}`,
              spoken: spoken[index % spoken.length],
              line: formatAnswerLine(asked[index], answer, true),
            },
          ]
        : [];
    });
    const text = answered.map(({ line }) => line).join("\n");
    const names = answered.flatMap((answer) => (answer.spoken ? answer.name : []));
    const tagged =
      names.length === answered.length
        ? wrapSpokenInput(text, "dictation")
        : wrapPartlySpokenAnswers(text, names);
    const read = (message: string) =>
      answerTextQuestions(asked, message, new Date(500)).map(({ id, reply }) => ({ id, reply }));
    return { plain: read(text), tagged: read(tagged), any: names.length > 0 };
  }
  type CardValue = typeof card extends Arbitrary<infer Value> ? Value : never;

  it("rule: Send closes every question he answered, whatever the words, and no other one", () => {
    const closesWhatHeAnswered = (entries: readonly CardValue[], app: AppAge) => {
      const sentAny = entries.some((entry) => entry.action.kind !== "skip");
      const stayOpen = entries.filter(({ label: named, action: did }) => {
        // Nothing can name a question without a label later, so any message closes it.
        if (named === null && sentAny) return false;
        return did.kind === "skip" || did.kind === "pushback";
      });
      expect(send(entries, app).after.map((question) => question.id)).toEqual(stayOpen.map(idOf));
    };
    assertProperty(property(cards, appAge, closesWhatHeAnswered));
  });

  it("rule: what he writes under his answers, in the message box, belongs to none of them", () => {
    const under = constantFrom("also, why is it slow?", "wait for the release", "make it blue");
    const gap = constantFrom("\n", "\n\n");
    const hasLabel = (entry: CardValue) => entry.label !== null;
    const labelledCards = cards.map((entries) => entries.filter(hasLabel));
    assertProperty(
      property(labelledCards, under, gap, (labelled, more, space) => {
        expect(send(labelled, "today", space + more).after).toEqual(send(labelled).after);
      }),
    );
  });

  it("rule: the tag of spoken answers changes nothing about which questions they close", () => {
    assertProperty(
      property(cards, array(boolean(), { minLength: 1, maxLength: 4 }), (entries, spoken) => {
        const { plain, tagged, any } = sendSpoken(entries, spoken);
        if (any) expect(tagged).toEqual(plain);
      }),
    );
  });

  it("rule: words that leave a question open show as sent there, and are not ready to send again", () => {
    // The words he sees, whatever the marks and line breaks around them.
    const plain = (text: string) => text.match(/[\p{L}\p{N}?🙂]+/gu)?.join(" ");
    const showsWhatHeSent = (entries: readonly CardValue[]) => {
      const { before, after } = send(entries);
      for (const question of after) {
        const did = entries.find((entry) => idOf(entry) === question.id)?.action;
        const earlier = before.find((entry) => entry.id === question.id);
        if (did?.kind !== "pushback") {
          expect(question).toEqual(earlier);
          continue;
        }
        expect(plain(question.reply?.text ?? "")).toBe(plain(did.text));
        expect(question.answer).toMatchObject({ pick: false, text: "" });
        // Every device keeps the newer copy, so the sent words go there too.
        expect(question.answer?.updatedAt).toBeGreaterThan(earlier?.answer?.updatedAt ?? 0);
      }
    };
    assertProperty(property(cards, showsWhatHeSent));
  });
});

const goal = "Goal: ship the login.\nLeft to do: your answer.";

describe("the options of a question without a pick", () => {
  it("keeps a list of options that follows the question, and nothing after it", () => {
    const reply = [
      "❓ **Q880** - **Which login**: how do people sign in?",
      "",
      "a) a **link** by mail",
      "",
      "b) a code",
      "   of six digits",
      "",
      "c) both",
      "",
      goal,
    ].join("\n");
    expect(parseTextQuestions(reply, AT)[0]?.body).toBe(
      "how do people sign in?\n\na) a **link** by mail\n\nb) a code\n   of six digits\n\nc) both",
    );
  });
});

it("rule: a question keeps every option it offers and nothing of the reply after them", () => {
  const text = oneof(
    constantFrom("a link", "Đăng nhập bằng mã", "both?", "🙂", "**bold** one", "- x"),
    // One line with something on it, as an option in a reply is.
    string({ minLength: 1 }).map((value) => `o${value.replace(/[\r\n]/g, " ").trim()}`),
  );
  const marker = constantFrom<(index: number) => string>(
    (index) => `${index + 1}.`,
    (index) => `${index + 1})`,
    (index) => `${"abcdef"[index]})`,
    (index) => `(${"abcdef"[index]})`,
    (index) => `**${"ABCDEF"[index]}.**`,
    () => "-",
    () => "*",
  );
  assertProperty(
    property(
      array(array(text, { minLength: 1, maxLength: 3 }), { minLength: 2, maxLength: 6 }),
      marker,
      constantFrom("\n", "\n\n"),
      constantFrom("", "how do people sign in?"),
      (options, mark, gap, ask) => {
        const list = options.map((lines, index) => `${mark(index)} ${lines.join("\n   ")}`);
        const head = `❓ **Q1** - **Login**: ${ask}`.trim();
        const reply = [head, "", list.join(gap), "", goal].join("\n");
        const body = parseTextQuestions(reply, AT)[0]?.body ?? "";
        for (const line of options.flat()) expect(body).toContain(line.trimEnd());
        expect(body).not.toContain("Goal:");
      },
    ),
  );
});

describe("a half-written answer on an open question", () => {
  const ask = (pick: string) =>
    parseTextQuestions(`❓ **Q100** - **Theme**: which?\n➡️ ${pick}`, AT);

  it("is cleared once a message carried it, and the question shows what was sent", () => {
    const typed = { pick: false, text: "why not\nboth?", updatedAt: 5_000 };
    const open = setQuestionAnswer(ask("dark"), "Q100", typed) ?? [];
    const now = new Date(4_000);
    expect(answerTextQuestions(open, "Q100 (Theme) why not both?", now)).toEqual([
      {
        ...open[0],
        reply: { text: "why not both?", sentAt: now.toISOString() },
        answer: { pick: false, text: "", updatedAt: 5_001 },
      },
    ]);
  });

  it("takes words typed while the message was on its way", () => {
    const typed = { pick: false, text: "why not both?", updatedAt: 5_000 };
    const open = setQuestionAnswer(ask("dark"), "Q100", typed) ?? [];
    const sent = answerTextQuestions(open, "Q100 (Theme) why not both?", new Date(9_000));
    const later = { pick: false, text: "then dark", updatedAt: 6_000 };
    expect(setQuestionAnswer(sent, "Q100", later)?.[0]?.answer).toEqual(later);
  });

  it("stays when the message about it was written elsewhere", () => {
    const typed = { pick: false, text: "dark blue", updatedAt: 5_000 };
    const open = setQuestionAnswer(ask("dark"), "Q100", typed) ?? [];
    expect(answerTextQuestions(open, "Q100 what do you mean?")[0]?.answer).toEqual(typed);
  });

  it("survives the same question asked again word for word, not a new pick", () => {
    const picked = { pick: true, text: "", updatedAt: 5_000 };
    const open = setQuestionAnswer(ask("dark"), "Q100", picked) ?? [];
    expect(mergeAskedQuestions(open, ask("dark"))[0]?.answer).toEqual(picked);
    expect(mergeAskedQuestions(open, ask("light"))[0]?.answer).toBeUndefined();
  });

  it("refuses an answer given to an older wording", () => {
    const [before] = ask("dark");
    const late = {
      pick: true,
      text: "",
      updatedAt: 9_000,
      questionVersion: before ? questionVersion(before) : "",
    };
    expect(setQuestionAnswer(ask("light"), "Q100", late)).toBeNull();
    expect(setQuestionAnswer(ask("dark"), "Q100", late)?.[0]?.answer).toEqual(late);
  });
});

describe("applyReplyQuestions", () => {
  const open = parseTextQuestions(
    ["❓ **Q1** - **A**: a?", "❓ **Q2** - **B**: b?", "❓ **Which host**: Omen?"].join("\n"),
    AT,
  );

  it("withdraws the named open questions and adds the reply's new ones", () => {
    const reply = ["✖️ Q1 → Q3: folded", "✖️ Q9: never asked", "❓ **Q3** - **C**: c?"].join("\n");
    expect(applyReplyQuestions(open, reply, LATER).map((question) => question.id)).toEqual([
      "Q2",
      "t:which host",
      "Q3",
    ]);
  });

  it("keeps a question the same reply asks again", () => {
    const reply = ["✖️ Q2: dropped", "❓ **Q2** - **B**: b, reworded?"].join("\n");
    const next = applyReplyQuestions(open, reply, LATER);
    expect(next.map((question) => question.id)).toEqual(["Q1", "t:which host", "Q2"]);
    expect(next.at(-1)?.askedAt).toBe(LATER);
  });

  it("changes nothing for a reply without ✖️ or ❓ lines", () => {
    expect(applyReplyQuestions(open, "Done.", LATER)).toEqual(open);
  });
});

describe("✅ answered lines", () => {
  const open = parseTextQuestions(
    ["❓ **Q1** - **A**: a?", "❓ **Q2** - **B**: b?", "❓ **Q3** - **C**: c?"].join("\n"),
    AT,
  );

  it("closes every labelled question it names and ignores an unknown label", () => {
    const reply = ['✅ Q1 Q3: answered, you said "the first and third"', "✅ Q9: never asked"].join(
      "\n",
    );
    expect(applyReplyQuestions(open, reply, LATER).map((question) => question.id)).toEqual(["Q2"]);
  });

  it("keeps a question the same reply asks again", () => {
    const reply = ["✅ Q2: answered", "❓ **Q2** - **B**: b, reworded?"].join("\n");
    const next = applyReplyQuestions(open, reply, LATER);
    expect(next.map((question) => question.id)).toEqual(["Q1", "Q3", "Q2"]);
    expect(next.at(-1)?.askedAt).toBe(LATER);
  });

  it("closes a held question too", () => {
    const held = applyReplyQuestions(open, "⏸️ Q1 Q2: after the demo", AT);
    expect(held.every((question) => question.id === "Q3" || question.hold)).toBe(true);
    expect(applyReplyQuestions(held, "✅ Q1: answered", LATER).map((q) => q.id)).toEqual([
      "Q2",
      "Q3",
    ]);
  });

  it("leaves a ✅ in prose or a bullet alone", () => {
    expect(applyReplyQuestions(open, "- ✅ Q1 done\nTests ✅ Q2 pass", LATER)).toEqual(open);
  });
});

describe("questions on hold", () => {
  const open = parseTextQuestions(
    ["❓ **Q742** - **How you land**: dim?", "❓ **Q743** - **The way back**: back?"].join("\n"),
    AT,
  );
  const HOLD_REPLY = [
    "OK, making a demo page first.",
    "⏸️ Q742 Q743 Q999: after the demo page",
  ].join("\n");

  it("holds every named open question with the reason and ignores an unknown label", () => {
    const next = applyReplyQuestions(open, HOLD_REPLY, LATER);
    expect(next.map((question) => [question.id, question.hold])).toEqual([
      ["Q742", { reason: "after the demo page", heldAt: LATER }],
      ["Q743", { reason: "after the demo page", heldAt: LATER }],
    ]);
    expect(next.map((question) => question.title)).toEqual(["How you land", "The way back"]);
  });

  it("clears the hold when a later reply asks the label again", () => {
    const held = applyReplyQuestions(open, HOLD_REPLY, LATER);
    const next = applyReplyQuestions(
      held,
      "Demo ready.\n\n❓ **Q742** - **How you land**: dim?",
      AT,
    );
    expect(next.map((question) => [question.id, question.hold ?? null])).toEqual([
      ["Q743", { reason: "after the demo page", heldAt: LATER }],
      ["Q742", null],
    ]);
  });

  it("keeps a question open and unheld when the same reply holds and asks it", () => {
    const reply = ["⏸️ Q742: later", "❓ **Q742** - **How you land**: now?"].join("\n");
    expect(applyReplyQuestions(open, reply, LATER).every((question) => !question.hold)).toBe(true);
  });

  it("closes a held question when the user answers it by label, not with a blanket yes", () => {
    const held = applyReplyQuestions(open, HOLD_REPLY, LATER);
    expect(answerTextQuestions(held, "Q742 yes, the dim").map((question) => question.id)).toEqual([
      "Q743",
    ]);
    expect(answerTextQuestions(held, "yes").map((question) => question.id)).toEqual([
      "Q742",
      "Q743",
    ]);
    expect(answerTextQuestions(held, "gwr for all").map((question) => question.id)).toEqual([
      "Q742",
      "Q743",
    ]);
  });

  it("lets a blanket yes answer the unheld questions beside held ones", () => {
    const held = applyReplyQuestions(open, HOLD_REPLY, LATER);
    const mixed = mergeAskedQuestions(held, parseTextQuestions("❓ **Q800** - **New**: n?", AT));
    expect(answerTextQuestions(mixed, "gwr").map((question) => question.id)).toEqual([
      "Q742",
      "Q743",
    ]);
  });
});

describe("questions a message in the queue answers", () => {
  const open = parseTextQuestions(GRILLING_REPLY, AT);
  const marks = (questions: readonly { id: string; queued?: boolean }[]) =>
    questions.flatMap((question) => (question.queued ? question.id : []));
  const line = formatAnswerLine(open[0]!, { pick: true, text: "" }, true);
  const waiting = markQueuedQuestions(open, [`Look at this too.\n${line}`], { keepsMarks: false })!;

  it("are marked by a line of their own, typed or spoken, and by nothing else", () => {
    expect(marks(waiting)).toEqual(["Q100"]);
    const spoken = markQueuedQuestions(open, [wrapSpokenInput(line, "dictation")], {
      keepsMarks: false,
    });
    expect(marks(spoken!)).toEqual(["Q100"]);
    expect(
      markQueuedQuestions(open, ["Q100 why?", "see Q100 (Strip icons)"], { keepsMarks: false }),
    ).toBeNull();
    expect(markQueuedQuestions(waiting, [line], { keepsMarks: false })).toBeNull();
  });

  it("lose the mark when he takes the message back, not while the agent is getting it", () => {
    expect(markQueuedQuestions(waiting, [], { keepsMarks: true })).toBeNull();
    expect(markQueuedQuestions(waiting, [], { keepsMarks: false })).toEqual(open);
  });

  it("lose it when the message arrives and leaves them open", () => {
    const [asked] = answerTextQuestions(waiting, "Q100 (Strip icons) why?");
    expect(asked).toMatchObject({ id: "Q100", reply: { text: "why?" } });
    expect(marks([asked!])).toEqual([]);
  });
});
