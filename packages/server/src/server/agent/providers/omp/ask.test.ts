import {
  array,
  assert as assertProperty,
  asyncProperty,
  boolean,
  constantFrom,
  oneof,
  option,
  record,
  string,
  subarray,
  uniqueArray,
} from "fast-check";
import { describe, expect, test } from "vitest";

import { OmpHarness } from "./test-utils/omp-harness.js";

function startAsk(omp: OmpHarness, multi: boolean): void {
  omp.emit({
    type: "tool_execution_start",
    toolCallId: "ask-1",
    toolName: "ask",
    args: {
      questions: [
        {
          id: "colors",
          question: "Which colors?",
          multi,
          options: [
            { label: "Red", description: "Warm" },
            { label: "Blue", description: "Cool" },
          ],
        },
      ],
    },
  });
}

function select(omp: OmpHarness, id: string, title: string, options: string[]): void {
  omp.emit({ type: "extension_ui_request", id, method: "select", title, options });
}

const OTHER = "Other (type your own)";
const DONE = "✔ Done selecting";
// Labels and typed answers hold commas, and some start with another label.
const answerText = oneof(
  constantFrom("Red", "Red, warm", "Blue", "Blue, but darker", "a,b", "Đỏ, xanh", "Red, Blue"),
  // Neither the app nor OMP keeps spaces around an answer.
  string({ minLength: 1 }).map((text) => `${text.trim()}.`),
);

interface OmpChoice {
  title: string;
  labels: string[];
  multi: boolean;
  checked: string[];
  /** A form keeps asking after a typed answer; the older ask ends there. */
  form: boolean;
}

/** The question OMP shows after the taps so far, and the rows under it. */
function ompPrompt(choice: OmpChoice, count: number, picks: number) {
  const done = choice.multi && (choice.form || picks > 0) ? [DONE] : [];
  return {
    title: choice.multi && count > 0 ? `(${count} selected) ${choice.title}` : choice.title,
    rows: [...choice.labels, OTHER, ...done],
  };
}

/** What Paseo answered OMP's prompt with, or null when it cancelled. */
function answerTo(omp: OmpHarness, id: string): string | null {
  const response = omp.extensionUiResponses().find((sent) => sent.id === id)?.response;
  return response && "value" in response ? response.value : null;
}

/**
 * OMP's side of one choice: a prompt per tap until it has its answer, which stays null when the
 * choice is cancelled. `card` is the question the owner saw.
 */
async function askChoice(
  omp: OmpHarness,
  choice: OmpChoice,
  answers: string[],
): Promise<{ card: unknown; answer: { picked: string[]; typed: string | null } | null }> {
  let card: unknown;
  const picked = new Set(choice.checked);
  let typed: string | null = null;
  for (let step = 0; step < 50; step += 1) {
    const id = `${choice.title}-${step}`;
    const prompt = ompPrompt(choice, picked.size + (typed === null ? 0 : 1), picked.size);
    select(omp, id, prompt.title, prompt.rows);
    if (step === 0) {
      card = omp.pendingPermissions()[0]?.input?.questions?.[0];
      await omp.respondToPermission(id, {
        behavior: "allow",
        updatedInput: {
          answers: { Response: answers.join(", ") },
          answerLists: { Response: answers },
        },
      });
    }
    const row = answerTo(omp, id);
    if (row === null) return { card, answer: null };
    if (row === DONE) return { card, answer: { picked: [...picked].toSorted(), typed } };
    if (row !== OTHER) {
      if (!picked.delete(row)) picked.add(row);
      if (!choice.multi) return { card, answer: { picked: [row], typed: null } };
      continue;
    }
    omp.emit({
      type: "extension_ui_request",
      id: `${id}-text`,
      method: "editor",
      title: choice.title,
    });
    typed = answerTo(omp, `${id}-text`);
    if (!choice.multi) return { card, answer: { picked: [], typed } };
    if (!choice.form) return { card, answer: { picked: [...picked].toSorted(), typed } };
  }
  throw new Error("OMP never got its answer");
}

test("rule: OMP gets the options I tick and the text I type, commas and all", async () => {
  const question = record({
    labels: uniqueArray(answerText, { minLength: 1, maxLength: 5 }),
    multi: boolean(),
  }).chain(({ labels, multi }) =>
    record({
      labels: constantFrom(labels),
      multi: constantFrom(multi),
      ticked: subarray(labels, multi ? {} : { maxLength: 1 }),
      // Often what trips a splitter: an option's own words, a comma, and more.
      typed: option(
        oneof(
          answerText,
          constantFrom(...labels).map((label) => `${label}, warm`),
        ),
      ),
    }),
  );
  await assertProperty(
    asyncProperty(question, async ({ labels, multi, ticked, typed }) => {
      // Text that equals an option is that option, and a single choice holds one answer.
      const text = typed !== null && !labels.includes(typed) ? typed : null;
      const picked = !multi && text !== null ? [] : ticked;
      // The card cannot be sent empty.
      if (picked.length === 0 && text === null) return;
      const omp = new OmpHarness();
      await omp.start();
      omp.emit({
        type: "tool_execution_start",
        toolCallId: "ask-1",
        toolName: "ask",
        args: {
          questions: [
            { id: "q", question: "Which?", multi, options: labels.map((label) => ({ label })) },
          ],
        },
      });
      const answers = text === null ? picked : [...picked, text];
      const choice = { title: "Which?", labels, multi, checked: [], form: false };
      const { answer: received } = await askChoice(omp, choice, answers);
      expect(received).toEqual({ picked: picked.toSorted(), typed: text });
    }),
  );
});

describe("OMP ask RPC UI", () => {
  test("recognizes ask arguments from the assistant message before the UI request", async () => {
    const omp = new OmpHarness();
    await omp.start();
    omp.emit({
      type: "message_end",
      message: {
        role: "assistant",
        content: [
          {
            type: "toolCall",
            id: "ask-1",
            name: "ask",
            arguments: {
              questions: [
                {
                  id: "colors",
                  question: "Which colors?",
                  multi: true,
                  options: [
                    { label: "Red", description: "Warm" },
                    { label: "Blue", description: "Cool" },
                  ],
                },
              ],
            },
          },
        ],
      },
    });
    select(omp, "select-1", "Which colors?", ["Red", "Blue", "Other (type your own)"]);
    expect(omp.pendingPermissions()[0]?.input?.questions?.[0]).toMatchObject({
      multiSelect: true,
      allowOther: true,
    });
    startAsk(omp, true);
  });
  test("answers the multi-select loop from one Paseo question", async () => {
    const omp = new OmpHarness();
    await omp.start();
    startAsk(omp, true);
    select(omp, "select-1", "Which colors?", ["Red", "Blue", "Other (type your own)"]);

    expect(omp.pendingPermissions()).toHaveLength(1);
    expect(omp.pendingPermissions()[0]).toMatchObject({
      kind: "question",
      input: {
        questions: [
          {
            question: "Which colors?",
            multiSelect: true,
            allowOther: true,
            options: [{ label: "Red" }, { label: "Blue" }],
          },
        ],
      },
    });
    await omp.respondToPermission("select-1", {
      behavior: "allow",
      updatedInput: { answers: { Response: "Blue, Red" } },
    });
    select(omp, "select-2", "(1 selected) Which colors?", [
      "Red",
      "Blue",
      "✓ Done selecting",
      "Other (type your own)",
    ]);
    select(omp, "select-3", "(2 selected) Which colors?", [
      "Red",
      "Blue",
      "✔ Done selecting",
      "Other (type your own)",
    ]);

    expect(omp.pendingPermissions()).toHaveLength(0);
    expect(omp.extensionUiResponses()).toEqual([
      { id: "select-1", response: { value: "Blue" } },
      { id: "select-2", response: { value: "Red" } },
      { id: "select-3", response: { value: "✔ Done selecting" } },
    ]);
  });

  test("passes a single-select Other answer through OMP's editor", async () => {
    const omp = new OmpHarness();
    await omp.start();
    startAsk(omp, false);
    select(omp, "select-1", "Which colors?", ["Red", "Blue", "Other (type your own)"]);
    expect(omp.pendingPermissions()[0]?.input?.questions?.[0]).toMatchObject({ allowOther: true });
    await omp.respondToPermission("select-1", {
      behavior: "allow",
      updatedInput: { answers: { Response: "Violet" } },
    });
    omp.emit({
      type: "extension_ui_request",
      id: "editor-1",
      method: "editor",
      title: "Which colors? ○ Red ○ Blue ◉ Other (type your own) Enter your response:",
    });

    expect(omp.pendingPermissions()).toHaveLength(0);
    expect(omp.extensionUiResponses()).toEqual([
      { id: "select-1", response: { value: "Other (type your own)" } },
      { id: "editor-1", response: { value: "Violet" } },
    ]);
  });

  test("passes multi-select choices and Other through the same editor flow", async () => {
    const omp = new OmpHarness();
    await omp.start();
    startAsk(omp, true);
    select(omp, "select-1", "Which colors?", ["Red", "Blue", "Other (type your own)"]);
    await omp.respondToPermission("select-1", {
      behavior: "allow",
      updatedInput: { answers: { Response: "Red, Violet" } },
    });
    select(omp, "select-2", "(1 selected) Which colors?", [
      "Red",
      "Blue",
      "✓ Done selecting",
      "Other (type your own)",
    ]);
    omp.emit({
      type: "extension_ui_request",
      id: "editor-1",
      method: "editor",
      title: "(1 selected) Which colors?",
    });

    expect(omp.pendingPermissions()).toHaveLength(0);
    expect(omp.extensionUiResponses()).toEqual([
      { id: "select-1", response: { value: "Red" } },
      { id: "select-2", response: { value: "Other (type your own)" } },
      { id: "editor-1", response: { value: "Violet" } },
    ]);
  });

  test("keeps an Other answer that starts with an option label apart from the choices", async () => {
    const omp = new OmpHarness();
    await omp.start();
    startAsk(omp, true);
    select(omp, "select-1", "Which colors?", ["Red", "Blue", "Other (type your own)"]);
    await omp.respondToPermission("select-1", {
      behavior: "allow",
      updatedInput: {
        answers: { Response: "Red, Blue, but darker" },
        answerLists: { Response: ["Red", "Blue, but darker"] },
      },
    });
    select(omp, "select-2", "(1 selected) Which colors?", [
      "Red",
      "Blue",
      "✓ Done selecting",
      "Other (type your own)",
    ]);
    omp.emit({
      type: "extension_ui_request",
      id: "editor-1",
      method: "editor",
      title: "(1 selected) Which colors?",
    });

    expect(omp.pendingPermissions()).toHaveLength(0);
    expect(omp.extensionUiResponses()).toEqual([
      { id: "select-1", response: { value: "Red" } },
      { id: "select-2", response: { value: "Other (type your own)" } },
      { id: "editor-1", response: { value: "Blue, but darker" } },
    ]);
  });

  test("cancels an ask without leaving replay state behind", async () => {
    const omp = new OmpHarness();
    await omp.start();
    startAsk(omp, true);
    select(omp, "select-1", "Which colors?", ["Red", "Blue", "Other (type your own)"]);
    await omp.respondToPermission("select-1", { behavior: "deny" });
    select(omp, "select-after-cancel", "Another question", ["One", "Two"]);

    expect(omp.extensionUiResponses()).toEqual([{ id: "select-1", response: { cancelled: true } }]);
    expect(omp.pendingPermissions()).toHaveLength(1);
    expect(omp.pendingPermissions()[0]?.id).toBe("select-after-cancel");
  });

  test("keeps single choices, tool approvals, and free-form input independent", async () => {
    const omp = new OmpHarness();
    await omp.start();
    startAsk(omp, false);
    select(omp, "select-1", "Which colors?", ["Red", "Blue", "Other (type your own)"]);
    await omp.respondToPermission("select-1", {
      behavior: "allow",
      updatedInput: { answers: { Response: "Blue" } },
    });
    expect(omp.extensionUiResponses()).toContainEqual({
      id: "select-1",
      response: { value: "Blue" },
    });

    omp.emit({
      type: "tool_execution_end",
      toolCallId: "ask-1",
      toolName: "ask",
      result: "Blue",
      isError: false,
    });
    omp.requestToolApproval({ id: "approval", tool: "bash", detail: "echo hi" });
    expect(omp.pendingPermissions()[0]).toMatchObject({ id: "approval", kind: "tool" });
    await omp.respondToPermission("approval", { behavior: "allow" });
    expect(omp.extensionUiResponses()).toContainEqual({
      id: "approval",
      response: { value: "Approve" },
    });

    omp.emit({ type: "extension_ui_request", id: "input", method: "input", title: "Type a value" });
    expect(omp.pendingPermissions()[0]).toMatchObject({ id: "input", kind: "question" });
    await omp.respondToPermission("input", {
      behavior: "allow",
      updatedInput: { answers: { Response: "typed value" } },
    });
    expect(omp.extensionUiResponses()).toContainEqual({
      id: "input",
      response: { value: "typed value" },
    });
  });

  test("recognizes OMP's numbered question title", async () => {
    const omp = new OmpHarness();
    await omp.start();
    startAsk(omp, true);
    select(omp, "select-1", "Which colors? (1/2)", ["Red", "Blue", "Other (type your own)"]);
    expect(omp.pendingPermissions()[0]?.input?.questions?.[0]).toMatchObject({ multiSelect: true });
  });

  test("keeps descriptions with their labels when a select event reorders rows", async () => {
    const omp = new OmpHarness();
    await omp.start();
    startAsk(omp, true);
    select(omp, "select-1", "Which colors?", ["Blue", "Red", "Other (type your own)"]);

    expect(omp.pendingPermissions()[0]?.input?.questions?.[0]?.options).toEqual([
      { label: "Blue", description: "Cool" },
      { label: "Red", description: "Warm" },
    ]);
  });

  test("keeps a recommended option's description with its display label", async () => {
    const omp = new OmpHarness();
    await omp.start();
    startAsk(omp, false);
    select(omp, "select-1", "Which colors?", [
      "Red (Recommended)",
      "Blue",
      "Other (type your own)",
    ]);
    expect(omp.pendingPermissions()[0]?.input?.questions?.[0]?.options).toEqual([
      { label: "Red (Recommended)", description: "Warm" },
      { label: "Blue", description: "Cool" },
    ]);
  });

  test("cancels cleanly when OMP omits Done selecting in a multi-question ask", async () => {
    const omp = new OmpHarness();
    await omp.start();
    omp.emit({
      type: "tool_execution_start",
      toolCallId: "ask-1",
      toolName: "ask",
      args: {
        questions: [
          {
            id: "colors",
            question: "Which colors?",
            multi: true,
            options: [{ label: "Red" }, { label: "Blue" }],
          },
          {
            id: "shape",
            question: "Which shape?",
            options: [{ label: "Round" }, { label: "Square" }],
          },
        ],
      },
    });
    select(omp, "select-1", "Which colors? (1/2)", ["Red", "Blue", "Other (type your own)"]);
    await omp.respondToPermission("select-1", {
      behavior: "allow",
      updatedInput: { answers: { Response: "Red" } },
    });
    // OMP's RPC select omits the right-arrow navigation callback and, with
    // allowForward true, also omits its Done row on every follow-up request.
    select(omp, "select-2", "(1 selected) Which colors? (1/2)", [
      "Red",
      "Blue",
      "Other (type your own)",
    ]);

    expect(omp.extensionUiResponses()).toEqual([
      { id: "select-1", response: { value: "Red" } },
      { id: "select-2", response: { cancelled: true } },
    ]);
    expect(omp.pendingPermissions()).toHaveLength(0);
    omp.emit({
      type: "tool_execution_end",
      toolCallId: "ask-1",
      toolName: "ask",
      result: "Ask tool was cancelled by the user",
      isError: true,
    });
    expect(omp.timeline()).toContainEqual(
      expect.objectContaining({
        type: "tool_call",
        name: "ask",
        status: "failed",
      }),
    );
  });
});

// Recorded from OMP 18.18.6 `--mode rpc-ui`: the assistant message, then the
// first prompt, then tool_execution_start; one prompt per field after that.
const FORM = `<form>
  <p>Sessions live in memory &amp; are lost on restart.</p>
  <fieldset>
    <legend>Session store</legend>
    <label><input type="radio" name="store" value="sqlite" checked> SQLite: one file</label>
    <label><input type="radio" name="store" value="redis"> Redis: shared</label>
  </fieldset>
  <fieldset>
    <legend>Extras</legend>
    <label><input type="checkbox" name="extras" value="a" checked> Alpha</label>
    <label><input type="checkbox" name="extras" value="b"> Beta</label>
  </fieldset>
  <label>Region <select name="region"><option value="us">US</option><option value="eu" selected>EU</option></select></label>
  <label>Lifetime (days) <input type="number" name="ttl" value="30" min="1"></label>
</form>`;
const STORE_ROWS = ["SQLite: one file", "Redis: shared", "Other (type your own)"];
const EXTRAS_ROWS = ["Alpha", "Beta", "Other (type your own)", "✔ Done selecting"];

function startFormAsk(omp: OmpHarness): void {
  const args = { html: FORM };
  omp.emit({
    type: "message_end",
    message: {
      role: "assistant",
      content: [{ type: "toolCall", id: "ask-html", name: "ask", arguments: args }],
    },
  });
  select(omp, "store", "Session store", STORE_ROWS);
  omp.emit({ type: "tool_execution_start", toolCallId: "ask-html", toolName: "ask", args });
}

async function answer(omp: OmpHarness, id: string, response: string): Promise<void> {
  await omp.respondToPermission(id, {
    behavior: "allow",
    updatedInput: { answers: { Response: response } },
  });
}

function escapeHtml(text: string): string {
  return text.replaceAll("&", "&amp;").replaceAll("<", "&lt;");
}

test("rule: each choice of an OMP form is a card that marks what is picked already, and OMP ends with my picks", async () => {
  const word = constantFrom("Alpha", "Beta & co", "Gamma <3", "Đỏ", "🚀 Ship", "a, b");
  const kind = record({
    labels: uniqueArray(word, { minLength: 1 }),
    multi: boolean(),
    dropdown: boolean(),
  });
  const field = kind.chain(({ labels, multi, dropdown }) =>
    record({
      labels: constantFrom(labels),
      multi: constantFrom(multi),
      dropdown: constantFrom(dropdown),
      checked: subarray(labels, multi ? {} : { maxLength: 1 }),
      mine: subarray(labels, multi ? {} : { minLength: 1, maxLength: 1 }),
    }),
  );
  await assertProperty(
    asyncProperty(array(field, { minLength: 1, maxLength: 3 }), async (fields) => {
      const controls: string[] = [];
      for (const [index, { labels, multi, dropdown, checked }] of fields.entries()) {
        if (dropdown) {
          const options = labels.map(
            (label) =>
              `<option${checked.includes(label) ? " selected" : ""}>${escapeHtml(label)}</option>`,
          );
          controls.push(
            `<label>Field ${index} <select name="f${index}"${multi ? " multiple" : ""}>${options.join("")}</select></label>`,
          );
          continue;
        }
        controls.push(`<fieldset><legend>Field ${index}</legend>`);
        for (const label of labels) {
          const mark = checked.includes(label) ? " checked" : "";
          const value = escapeHtml(label);
          const type = multi ? "checkbox" : "radio";
          controls.push(
            `<label><input type="${type}" name="f${index}" value="${value}"${mark}> ${value}</label>`,
          );
        }
        controls.push("</fieldset>");
      }
      const html = `<form><p>Sessions are lost on restart.</p>${controls.join("")}</form>`;
      const omp = new OmpHarness();
      await omp.start();
      omp.emit({
        type: "tool_execution_start",
        toolCallId: "ask-form",
        toolName: "ask",
        args: { html },
      });
      for (const [index, { labels, multi, checked, mine }] of fields.entries()) {
        const choice = { title: `Field ${index}`, labels, multi, checked, form: true };
        const { card, answer: received } = await askChoice(omp, choice, mine);
        expect(card).toEqual(
          expect.objectContaining({
            question: index === 0 ? "Sessions are lost on restart.\n\nField 0" : `Field ${index}`,
            multiSelect: multi,
            options: labels.map((label) =>
              checked.includes(label) ? { label, description: "Recommended" } : { label },
            ),
          }),
        );
        expect(received).toEqual({ picked: mine.toSorted(), typed: null });
      }
    }),
  );
});

describe("OMP ask RPC UI for an HTML form", () => {
  test("shows each choice field as a card and replays toggles, Other and Done", async () => {
    const omp = new OmpHarness();
    await omp.start();
    startFormAsk(omp);

    expect(omp.pendingPermissions()[0]).toMatchObject({
      kind: "question",
      title: "Session store",
      input: {
        questions: [
          {
            question: "Sessions live in memory & are lost on restart.\n\nSession store",
            options: [
              { label: "SQLite: one file", description: "Recommended" },
              { label: "Redis: shared" },
            ],
            multiSelect: false,
            allowOther: true,
          },
        ],
      },
    });
    await answer(omp, "store", "Postgres");
    omp.emit({
      type: "extension_ui_request",
      id: "store-text",
      method: "input",
      title: "Session store",
    });

    // Alpha is preselected, so OMP's first Extras prompt already counts it.
    select(omp, "extras", "(1 selected) Extras", EXTRAS_ROWS);
    expect(omp.pendingPermissions()[0]?.input?.questions?.[0]).toMatchObject({
      question: "Extras",
      options: [{ label: "Alpha", description: "Recommended" }, { label: "Beta" }],
      multiSelect: true,
      allowOther: true,
    });
    await answer(omp, "extras", "Beta, Gamma");
    select(omp, "extras-2", "Extras", EXTRAS_ROWS);
    select(omp, "extras-3", "(1 selected) Extras", EXTRAS_ROWS);
    omp.emit({ type: "extension_ui_request", id: "extras-text", method: "input", title: "Extras" });
    select(omp, "extras-4", "(2 selected) Extras", EXTRAS_ROWS);

    select(omp, "region", "Region", ["US", "EU"]);
    expect(omp.pendingPermissions()[0]?.input?.questions?.[0]).toMatchObject({
      question: "Region",
      options: [{ label: "US" }, { label: "EU", description: "Recommended" }],
      multiSelect: false,
    });
    expect(omp.pendingPermissions()[0]?.input?.questions?.[0]).not.toHaveProperty("allowOther");
    await answer(omp, "region", "US");

    omp.emit({
      type: "extension_ui_request",
      id: "ttl",
      method: "editor",
      title: "Lifetime (days)",
      prefill: "30",
    });
    expect(omp.pendingPermissions()[0]?.input?.questions?.[0]).toMatchObject({
      question: "Lifetime (days)",
      placeholder: "30",
      allowEmpty: true,
    });
    await answer(omp, "ttl", "");

    expect(omp.pendingPermissions()).toHaveLength(0);
    expect(omp.extensionUiResponses()).toEqual([
      { id: "store", response: { value: "Other (type your own)" } },
      { id: "store-text", response: { value: "Postgres" } },
      { id: "extras", response: { value: "Alpha" } },
      { id: "extras-2", response: { value: "Beta" } },
      { id: "extras-3", response: { value: "Other (type your own)" } },
      { id: "extras-text", response: { value: "Gamma" } },
      { id: "extras-4", response: { value: "✔ Done selecting" } },
      { id: "region", response: { value: "US" } },
      { id: "ttl", response: { value: "30" } },
    ]);
  });

  test("keeps preselected checkboxes the user leaves checked", async () => {
    const omp = new OmpHarness();
    await omp.start();
    startFormAsk(omp);
    await answer(omp, "store", "Redis: shared");
    select(omp, "extras", "(1 selected) Extras", EXTRAS_ROWS);
    await answer(omp, "extras", "Alpha");

    expect(omp.extensionUiResponses()).toEqual([
      { id: "store", response: { value: "Redis: shared" } },
      { id: "extras", response: { value: "✔ Done selecting" } },
    ]);
    expect(omp.pendingPermissions()).toHaveLength(0);
  });

  test("shows the form's answers on the finished ask", async () => {
    const omp = new OmpHarness();
    await omp.start();
    startFormAsk(omp);
    await answer(omp, "store", "Redis: shared");
    omp.emit({
      type: "tool_execution_end",
      toolCallId: "ask-html",
      toolName: "ask",
      result: {
        content: [{ type: "text", text: 'User answers:\n{"store": "redis"}' }],
        details: {
          answers: [
            { name: "store", question: "Session store", answer: "Redis: shared" },
            { name: "extras", question: "Extras", answer: "Alpha, Other: Gamma" },
          ],
        },
      },
      isError: false,
    });

    expect(omp.timeline()).toContainEqual(
      expect.objectContaining({
        type: "tool_call",
        name: "ask",
        detail: {
          type: "plain_text",
          label: "Session store",
          text: "Session store\nRedis: shared\n\nExtras\nAlpha, Other: Gamma",
        },
      }),
    );
  });
});

function form(omp: OmpHarness, id: string, html: string | undefined): void {
  omp.emit({
    type: "extension_ui_request",
    id,
    method: "form",
    ...(html === undefined ? {} : { html }),
  });
}

function questions(omp: OmpHarness): unknown {
  return omp.pendingPermissions()[0]?.input?.questions;
}

describe("OMP 19.1 HTML form ask", () => {
  // Captured from `omp --mode rpc-ui --no-session` 19.1.0 and 19.2.1 (issue #10471).
  const YES_NO =
    '<form><label><input type="radio" name="ok" value="yes" checked> Yes</label><label><input type="radio" name="ok" value="no"> No</label></form>';
  const COLOR =
    '<form><fieldset><legend>Which color do you prefer?</legend><label><input type="radio" name="color" value="Red" checked> Red</label><label><input type="radio" name="color" value="Blue"> Blue</label></fieldset></form>';

  test("shows a radio form as a question card and returns the chosen value", async () => {
    const omp = new OmpHarness();
    await omp.start();
    form(omp, "form-1", YES_NO);

    expect(omp.pendingPermissions()).toMatchObject([
      { id: "form-1", kind: "question", metadata: { extensionUiMethod: "form" } },
    ]);
    expect(questions(omp)).toEqual([
      {
        question: "ok",
        header: "ok",
        options: [{ label: "Yes", description: "Default" }, { label: "No" }],
        multiSelect: false,
        allowOther: true,
        allowEmpty: true,
      },
    ]);
    await omp.respondToPermission("form-1", {
      behavior: "allow",
      updatedInput: { answers: { ok: "No" } },
    });
    expect(omp.pendingPermissions()).toEqual([]);
    expect(omp.extensionUiResponses()).toEqual([
      { id: "form-1", response: { data: { ok: "no" } } },
    ]);
  });

  test("submits the preselected default when the question is left unanswered", async () => {
    const omp = new OmpHarness();
    await omp.start();
    form(omp, "form-1", COLOR);

    expect(questions(omp)).toMatchObject([
      { question: "Which color do you prefer?", header: "color" },
    ]);
    await omp.respondToPermission("form-1", { behavior: "allow", updatedInput: { answers: {} } });
    expect(omp.extensionUiResponses()).toEqual([
      { id: "form-1", response: { data: { color: "Red" } } },
    ]);
  });

  test("passes a typed Other answer as the radio value", async () => {
    const omp = new OmpHarness();
    await omp.start();
    form(omp, "form-1", COLOR);
    await omp.respondToPermission("form-1", {
      behavior: "allow",
      updatedInput: { answers: { color: "Green" } },
    });
    expect(omp.extensionUiResponses()).toEqual([
      { id: "form-1", response: { data: { color: "Green" } } },
    ]);
  });

  test("maps a multi-control form to one question per named control", async () => {
    const omp = new OmpHarness();
    await omp.start();
    form(
      omp,
      "form-1",
      `<form>
        <h2>Setup</h2>
        <p>Pick a store and the tools to install.</p>
        <label><input type="radio" name="store" value="sqlite" checked>SQLite</label>
        <label><input type="radio" name="store" value="pg">Postgres</label>
        <label><input type="radio" name="store" value="other">Other (describe)</label>
        <p>Which tools?</p>
        <label><input type="checkbox" name="tools" value="x,y">X, Y</label>
        <label><input type="checkbox" name="tools" value="z" checked>Z</label>
        <label><input type="checkbox" name="tools" value="w" disabled>W</label>
        <label>Days <input type="number" name="days" min="1"></label>
        <label for="note">Note</label><textarea id="note" name="note" placeholder="Anything else?">keep logs</textarea>
        <label>Region <select name="region"><option value="eu">Europe</option><option value="us" selected>US</option><option value="ap" disabled>Asia</option></select></label>
        <label><input type="checkbox" name="agree" value="yes"> I accept the terms</label>
        <input type="hidden" name="token" value="abc">
        <input type="text" placeholder="unnamed">
        <input type="file" name="upload">
        <button type="submit">Send</button>
      </form>`,
    );

    expect(questions(omp)).toEqual([
      {
        question: "Setup\n\nPick a store and the tools to install.",
        header: "store",
        options: [
          { label: "SQLite", description: "Default" },
          { label: "Postgres" },
          { label: "Other (describe)" },
        ],
        multiSelect: false,
        allowOther: false,
        allowEmpty: true,
      },
      {
        question: "Which tools?",
        header: "tools",
        options: [{ label: "X,Y" }, { label: "Z", description: "Default" }],
        multiSelect: true,
        allowOther: true,
        allowEmpty: true,
      },
      {
        question: "Days",
        header: "days",
        options: [],
        multiSelect: false,
        allowOther: false,
        allowEmpty: true,
      },
      {
        question: "Note",
        header: "note",
        options: [{ label: "keep logs", description: "Default" }],
        multiSelect: false,
        allowOther: true,
        allowEmpty: true,
        placeholder: "Anything else?",
      },
      {
        question: "Region",
        header: "region",
        options: [{ label: "Europe" }, { label: "US", description: "Default" }],
        multiSelect: false,
        allowOther: false,
        allowEmpty: true,
      },
      {
        question: "I accept the terms",
        header: "agree",
        options: [{ label: "Yes" }, { label: "No" }],
        multiSelect: false,
        allowOther: false,
        allowEmpty: false,
      },
    ]);

    await omp.respondToPermission("form-1", {
      behavior: "allow",
      updatedInput: {
        answers: {
          store: "Postgres",
          tools: "X,Y, Z, hammer",
          days: "7",
          note: "",
          region: "Europe",
          agree: "No",
        },
      },
    });
    expect(omp.extensionUiResponses()).toEqual([
      {
        id: "form-1",
        response: {
          data: {
            store: "pg",
            tools: ["x,y", "z", "hammer"],
            days: "7",
            note: "keep logs",
            region: "eu",
          },
        },
      },
    ]);
  });

  test("returns cancelled when the user dismisses the form", async () => {
    const omp = new OmpHarness();
    await omp.start();
    form(omp, "form-1", YES_NO);
    await omp.respondToPermission("form-1", { behavior: "deny" });
    expect(omp.extensionUiResponses()).toEqual([{ id: "form-1", response: { cancelled: true } }]);
  });

  test("closes the card without a reply when OMP cancels the form", async () => {
    const omp = new OmpHarness();
    await omp.start();
    form(omp, "form-1", YES_NO);
    omp.emit({
      type: "extension_ui_request",
      id: "cancel-1",
      method: "cancel",
      targetId: "form-1",
    });

    expect(omp.pendingPermissions()).toEqual([]);
    expect(omp.eventTypes()).toContain("permission_resolved");
    await expect(omp.respondToPermission("form-1", { behavior: "deny" })).rejects.toThrow();
    expect(omp.extensionUiResponses()).toEqual([]);
  });

  test("keeps Dismiss a cancel when a text field is prefilled", async () => {
    const omp = new OmpHarness();
    await omp.start();
    form(omp, "form-1", '<form><label>Branch <input name="branch" value="main"></label></form>');

    // The card submits on Dismiss only when every question is optional free text;
    // the prefilled value is an option, so Dismiss stays a cancel.
    expect(questions(omp)).toEqual([
      {
        question: "Branch",
        header: "branch",
        options: [{ label: "main", description: "Default" }],
        multiSelect: false,
        allowOther: true,
        allowEmpty: true,
      },
    ]);
    await omp.respondToPermission("form-1", { behavior: "allow", updatedInput: { answers: {} } });
    expect(omp.extensionUiResponses()).toEqual([
      { id: "form-1", response: { data: { branch: "main" } } },
    ]);
  });

  test("lets optional text fields stay blank and names Dismiss Skip when that submits", async () => {
    const omp = new OmpHarness();
    await omp.start();
    form(
      omp,
      "form-1",
      '<form><label>Why? <input name="why"></label><label>Notes <textarea name="notes"></textarea></label></form>',
    );

    expect(questions(omp)).toMatchObject([
      { header: "why", options: [], allowEmpty: true, dismissLabel: "Skip" },
      { header: "notes", options: [], allowEmpty: true, dismissLabel: "Skip" },
    ]);
    await omp.respondToPermission("form-1", {
      behavior: "allow",
      updatedInput: { answers: { why: "", notes: "" } },
    });
    expect(omp.extensionUiResponses()).toEqual([
      { id: "form-1", response: { data: { why: "", notes: "" } } },
    ]);
  });

  test("requires an answer for a required text field", async () => {
    const omp = new OmpHarness();
    await omp.start();
    form(
      omp,
      "form-1",
      '<form><label>Name <input name="name" required></label><label>Why? <input name="why"></label></form>',
    );

    expect(questions(omp)).toMatchObject([
      { header: "name", allowEmpty: false },
      { header: "why", allowEmpty: true },
    ]);
    expect(questions(omp)).toEqual(
      expect.not.arrayContaining([expect.objectContaining({ dismissLabel: expect.anything() })]),
    );
  });

  test("keeps multi-select answers distinct when a label joins other labels", async () => {
    const omp = new OmpHarness();
    await omp.start();
    const html =
      '<form><label><input type="checkbox" name="r" value="us">US</label><label><input type="checkbox" name="r" value="ca">Canada</label><label><input type="checkbox" name="r" value="both">US, Canada</label></form>';
    form(omp, "form-1", html);
    form(omp, "form-2", html);

    expect(questions(omp)).toMatchObject([
      { options: [{ label: "US" }, { label: "Canada" }, { label: "US,Canada" }] },
    ]);
    // The card joins checked labels with ", ".
    await omp.respondToPermission("form-1", {
      behavior: "allow",
      updatedInput: { answers: { r: "US, Canada" } },
    });
    await omp.respondToPermission("form-2", {
      behavior: "allow",
      updatedInput: { answers: { r: "US,Canada" } },
    });
    expect(omp.extensionUiResponses()).toEqual([
      { id: "form-1", response: { data: { r: ["us", "ca"] } } },
      { id: "form-2", response: { data: { r: ["both"] } } },
    ]);
  });

  test("offers None so an optional multi-select without a text input can submit no choices", async () => {
    const omp = new OmpHarness();
    await omp.start();
    const html =
      '<form><label>Tools <select name="tools" multiple><option value="d">Docker</option><option value="k">Kubernetes</option></select></label><label>Must <select name="must" multiple required><option value="a">A</option><option value="b">B</option></select></label></form>';
    form(omp, "form-1", html);
    form(omp, "form-2", html);

    expect(questions(omp)).toMatchObject([
      {
        header: "tools",
        options: [{ label: "Docker" }, { label: "Kubernetes" }, { label: "None" }],
        allowOther: false,
      },
      { header: "must", options: [{ label: "A" }, { label: "B" }] },
    ]);
    await omp.respondToPermission("form-1", {
      behavior: "allow",
      updatedInput: { answers: { tools: "None", must: "A" } },
    });
    await omp.respondToPermission("form-2", {
      behavior: "allow",
      updatedInput: { answers: { tools: "Docker, None", must: "B" } },
    });
    expect(omp.extensionUiResponses()).toEqual([
      { id: "form-1", response: { data: { tools: [], must: ["a"] } } },
      { id: "form-2", response: { data: { tools: ["d"], must: ["b"] } } },
    ]);
  });

  test("reads an option's text value the way OMP does when it wraps across lines", async () => {
    const omp = new OmpHarness();
    await omp.start();
    form(
      omp,
      "form-1",
      '<form><label>Region <select name="region"><option>Europe</option><option>North\n  America</option></select></label></form>',
    );

    expect(questions(omp)).toMatchObject([
      { options: [{ label: "Europe", description: "Default" }, { label: "North America" }] },
    ]);
    await omp.respondToPermission("form-1", {
      behavior: "allow",
      updatedInput: { answers: { region: "North America" } },
    });
    expect(omp.extensionUiResponses()).toEqual([
      { id: "form-1", response: { data: { region: "North America" } } },
    ]);
  });

  test("shows a form without controls as readable text with a Continue answer", async () => {
    const omp = new OmpHarness();
    await omp.start();
    form(
      omp,
      "form-1",
      "<form><p>Deploy <b>finished</b>.</p><ul><li>web</li><li>api</li></ul></form>",
    );

    expect(questions(omp)).toEqual([
      {
        question: "Deploy finished.\n\n- web\n- api",
        header: "Response",
        options: [{ label: "Continue" }],
        multiSelect: false,
        allowOther: false,
        allowEmpty: false,
      },
    ]);
    await omp.respondToPermission("form-1", {
      behavior: "allow",
      updatedInput: { answers: { Response: "Continue" } },
    });
    expect(omp.extensionUiResponses()).toEqual([{ id: "form-1", response: { data: {} } }]);
  });

  test("keeps malformed HTML readable instead of dropping the form", async () => {
    const omp = new OmpHarness();
    await omp.start();
    form(
      omp,
      "form-1",
      "<form><p>Pick one<label><input type=radio name=pick value=a>A<label><input type=radio name=pick value=b>B",
    );

    expect(questions(omp)).toMatchObject([
      { question: "Pick one", header: "pick", options: [{ label: "A" }, { label: "B" }] },
    ]);
  });

  test("answers an HTML request it cannot render as unavailable instead of leaving OMP waiting", async () => {
    const omp = new OmpHarness();
    await omp.start();
    omp.emit({
      type: "extension_ui_request",
      id: "form-future",
      method: "form_v2",
      html: '<form><input name="pick" value="a"></form>',
    });

    expect(omp.pendingPermissions()).toEqual([]);
    expect(omp.extensionUiResponses()).toEqual([
      { id: "form-future", response: { cancelled: true } },
    ]);
  });

  test("cancels a form request without HTML instead of leaving OMP waiting", async () => {
    const omp = new OmpHarness();
    await omp.start();
    form(omp, "form-1", undefined);

    expect(omp.pendingPermissions()).toEqual([]);
    expect(omp.extensionUiResponses()).toEqual([{ id: "form-1", response: { cancelled: true } }]);
  });
});
