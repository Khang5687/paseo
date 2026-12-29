import {
  array,
  assert as assertProperty,
  constant,
  constantFrom,
  oneof,
  property,
  record,
} from "fast-check";
import { afterEach, expect, test, vi } from "vitest";
import { buildNewWorkspaceDraftKey } from "@/stores/draft-keys";
import { useDraftStore } from "@/stores/draft-store";
import { createDeferred } from "@/test-utils/deferred";
import { buildSubmissionSlot, runSlotSubmission } from "./in-flight-submissions";
import {
  encodePickedProject,
  moveDraftToProject,
  parsePickedProject,
  type PickedProject,
} from "./picked-project";

vi.mock("@react-native-async-storage/async-storage", () => ({
  default: { getItem: async () => null, setItem: async () => {}, removeItem: async () => {} },
}));
vi.mock("@/attachments/service", () => ({ garbageCollectAttachments: async () => undefined }));

const project = (name: string): PickedProject => ({
  serverId: "host",
  projectId: `prj_${name}`,
  sourceDirectory: `/repo/${name}`,
  displayName: name,
});
const PROJECTS = [
  project("alpha"),
  project("beta"),
  project("gamma"),
  { serverId: "host", noProject: true },
] satisfies PickedProject[];

const drafts = () => useDraftStore.getState();
const wordsIn = (draftKey: string) => drafts().getDraftInput(draftKey)?.text ?? "";
const wordsFor = (picked: PickedProject) => wordsIn(buildNewWorkspaceDraftKey(picked));

/** The form's address, as the route reads it: a "+" opens it for a project, a pick changes it. */
function openForm(entry: PickedProject) {
  let draftKey = buildNewWorkspaceDraftKey(entry);
  let box = wordsIn(draftKey);
  return {
    words: () => wordsIn(draftKey),
    /** The web saves what he types a moment later, `unsaved` until then. */
    type(words: string, { unsaved = false } = {}) {
      box = box ? `${box} ${words}` : words;
      drafts().stageDraftText({ draftKey, text: box });
      if (!unsaved) drafts().flushDraftText(draftKey);
    },
    pick(picked: PickedProject) {
      const from = draftKey;
      if (moveDraftToProject({ from, project: picked }))
        draftKey = buildNewWorkspaceDraftKey(picked);
      if (draftKey !== from) box = wordsIn(draftKey);
    },
  };
}

function saveAllWords() {
  for (const each of PROJECTS) drafts().flushDraftText(buildNewWorkspaceDraftKey(each));
}

afterEach(() => {
  useDraftStore.setState({ drafts: {}, metadataByDraftKey: {} });
});

const step = oneof(
  record({ does: constant("open" as const), project: constantFrom(...PROJECTS) }),
  record({ does: constant("pick" as const), project: constantFrom(...PROJECTS) }),
  record({ does: constant("type" as const), project: constantFrom(...PROJECTS) }),
  record({ does: constant("type fast" as const), project: constantFrom(...PROJECTS) }),
);

test("rule: the words in the new chat form go to the project he picked for them, and are never lost", () => {
  assertProperty(
    property(constantFrom(...PROJECTS), array(step, { maxLength: 14 }), (entry, steps) => {
      saveAllWords();
      useDraftStore.setState({ drafts: {}, metadataByDraftKey: {} });
      // Which project each word was last written for.
      const projectOf = new Map<string, PickedProject>();
      let shown = entry;
      let form = openForm(entry);
      for (const [index, { does, project: target }] of steps.entries()) {
        if (does === "open") {
          saveAllWords();
          form = openForm(target);
          shown = target;
        } else if (does === "pick") {
          form.pick(target);
          for (const [word, written] of projectOf)
            if (written === shown) projectOf.set(word, target);
          shown = target;
        } else {
          form.type(`word${index}`, { unsaved: does === "type fast" });
          projectOf.set(`word${index}`, shown);
          if (does === "type fast") continue;
        }
        saveAllWords();
        // The box shows them, and so does the project's "+" the next time.
        for (const candidate of PROJECTS) {
          const expected = [...projectOf].filter(([, written]) => written === candidate);
          const words = wordsFor(candidate).split(/\s+/).filter(Boolean);
          expect(words.toSorted()).toEqual(expected.map(([word]) => word).toSorted());
        }
        expect(form.words()).toBe(wordsFor(shown));
      }
    }),
  );
});

test("words typed for beta in the form of alpha wait under beta", () => {
  const [alpha, beta] = PROJECTS;
  const form = openForm(alpha!);
  form.type("add a dark mode");
  form.pick(beta!);
  expect(form.words()).toBe("add a dark mode");
  expect(wordsFor(alpha!)).toBe("");
  expect(openForm(beta!).words()).toBe("add a dark mode");
});

test("a chat that is starting keeps the words it was sent with", async () => {
  const [alpha, beta] = PROJECTS;
  drafts().editDraftText({
    draftKey: buildNewWorkspaceDraftKey(beta!),
    text: "already on its way",
  });
  const started = createDeferred();
  const slot = buildSubmissionSlot({
    serverId: "host",
    draftKey: buildNewWorkspaceDraftKey(beta!),
  });
  const submission = runSlotSubmission(slot, () => started.promise);
  const form = openForm(alpha!);
  form.type("another one");

  form.pick(beta!);

  expect(wordsFor(beta!)).toBe("already on its way");
  expect(form.words()).toBe("another one");
  started.resolve();
  await submission;
});

test("the picked project survives the form's address, and a broken address picks none", () => {
  for (const picked of PROJECTS)
    expect(parsePickedProject(encodePickedProject(picked))).toEqual(picked);
  for (const broken of [undefined, "", "{", "[]", '{"projectId":"p"}', ["a"]])
    expect(parsePickedProject(broken)).toBeNull();
});
