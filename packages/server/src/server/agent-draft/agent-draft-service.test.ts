import { existsSync } from "node:fs";
import {
  array,
  assert as assertProperty,
  asyncProperty,
  constant,
  constantFrom,
  oneof,
  record,
  subarray,
} from "fast-check";
import { describe, expect, test } from "vitest";
import { createTempDirSync } from "../../test-utils/temp-dir.js";
import { createTestLogger } from "../../test-utils/test-logger.js";
import {
  AgentDraftService,
  applyDraftAppend,
  applyDraftSet,
  releasedUploadIds,
} from "./agent-draft-service.js";
import type { AgentStorage, StoredAgentDraftFields } from "../agent/agent-storage.js";
import { createUploadFile } from "../file-upload/upload-location.js";
import { createStub } from "../test-utils/class-mocks.js";

const DAY = 24 * 60 * 60 * 1000;
const policy = { now: 10 * DAY, retentionMs: 7 * DAY };

function set(
  fields: StoredAgentDraftFields,
  text: string,
  extra: Partial<{ clientId: string }> = {},
) {
  return applyDraftSet(
    fields,
    {
      text,
      attachments: [],
      updatedAt: policy.now,
      baseRevision: fields.draft?.revision ?? null,
      clientId: extra.clientId ?? "mac",
    },
    policy,
  );
}

/** The drafts of one chat, held in memory in place of its saved record. */
function draftsOfOneChat(paseoHome: string) {
  let fields: StoredAgentDraftFields = {};
  const storage = createStub<AgentStorage>({
    get: async () => ({ ...fields }) as Awaited<ReturnType<AgentStorage["get"]>>,
    mutateDraft: async (_agentId, mutate) => {
      const next = mutate(fields);
      fields = next.fields;
      return next.result;
    },
  });
  const service = new AgentDraftService({ storage, paseoHome, logger: createTestLogger() });
  return { service, fields: () => fields };
}

test("rule: a file I attached stays on the host whatever becomes of the draft, so the agent can open it", async () => {
  const paseoHome = createTempDirSync("agent-draft-rule-");
  const names = ["plan.pdf", "data.zip", "photo.png", "shot.png"];
  const step = oneof(
    {
      weight: 5,
      arbitrary: record({
        do: constant("write" as const),
        text: constantFrom("", "please", "please refactor the session store into modules"),
        attached: subarray(names),
      }),
    },
    { weight: 2, arbitrary: record({ do: constant("restore" as const) }) },
    { weight: 1, arbitrary: record({ do: constant("archive" as const) }) },
  );
  await assertProperty(
    asyncProperty(array(step, { minLength: 1, maxLength: 8 }), async (steps) => {
      const uploads = await Promise.all(names.map((name) => createUploadFile(paseoHome, name)));
      const { service, fields } = draftsOfOneChat(paseoHome);
      for (const [index, action] of steps.entries()) {
        const draft = fields().draft;
        if (action.do === "archive") await service.clearForArchive("agent");
        else if (action.do === "restore") {
          const snapshotId = fields().draftHistory?.[0]?.id;
          if (snapshotId) await service.restore("agent", { snapshotId, clientId: "mac" });
        } else {
          const attachments = action.attached.map((name) => ({
            kind: name.endsWith(".png") ? "image" : "file",
            uploadId: uploads[names.indexOf(name)].id,
            value: {},
          }));
          await service.set("agent", {
            text: action.text,
            attachments,
            updatedAt: index,
            baseRevision: draft?.revision ?? null,
            clientId: "mac",
          });
        }
        expect(uploads.slice(0, 2).map(({ path }) => existsSync(path))).toEqual([true, true]);
      }
    }),
  );
});

describe("applyDraftSet", () => {
  test("snapshots when the box is emptied or loses more than half its text", () => {
    const long = set({}, "please refactor the session store into smaller modules").fields;
    expect(set(long, "").fields.draftHistory?.[0]?.text).toBe(long.draft?.text);
    expect(set(long, "please").fields.draftHistory?.[0]?.text).toBe(long.draft?.text);
    expect(set(long, "please refactor the session store into modules").fields.draftHistory).toEqual(
      [],
    );
  });

  test("ignores small shrinks of short drafts", () => {
    expect(set(set({}, "hello there").fields, "he").fields.draftHistory).toEqual([]);
  });

  test("drops snapshots past the retention window and keeps at most ten", () => {
    let fields: StoredAgentDraftFields = {
      draftHistory: [{ id: "old", createdAt: policy.now - 8 * DAY, text: "old", attachments: [] }],
    };
    for (let i = 0; i < 12; i++) fields = set(set(fields, `draft number ${i}`).fields, "").fields;
    expect(fields.draftHistory).toHaveLength(10);
    expect(fields.draftHistory?.some((snapshot) => snapshot.id === "old")).toBe(false);
    expect(fields.draftHistory?.[0]?.text).toBe("draft number 11");
  });

  test("an edit that drops attachments releases image uploads but never file uploads", () => {
    const image = { kind: "image", uploadId: "upload_i", value: {} };
    const file = { kind: "file", uploadId: "upload_f", value: {} };
    const text = "[Image #1] logo [File #2] assets";
    const before: StoredAgentDraftFields = {
      draft: { text, attachments: [image, file], revision: 1, updatedAt: 0, updatedBy: "mac" },
    };
    // What the composer pushes while its send is in flight: same text, no attachments.
    const after = applyDraftSet(
      before,
      { text, attachments: [], updatedAt: policy.now, baseRevision: 1, clientId: "mac" },
      policy,
    ).fields;
    expect(after.draftHistory).toEqual([]);
    expect(releasedUploadIds(before, after)).toEqual(["upload_i"]);
  });
});

describe("applyDraftAppend", () => {
  test("voice words land after a typed draft and keep its attachments", () => {
    const image = { kind: "image", uploadId: "upload_i", value: {} };
    // Written later on another device's clock than the daemon's.
    const typed: StoredAgentDraftFields = {
      draft: {
        text: "Check the logs ",
        attachments: [image],
        revision: 4,
        updatedAt: policy.now + 5000,
        updatedBy: "phone",
      },
    };
    const next = applyDraftAppend(typed, { text: "Reboot the Omen.", clientId: "voice" }, policy);
    expect(next.accepted).toBe(true);
    expect(next.fields.draft).toMatchObject({
      text: "Check the logs\n\nReboot the Omen.",
      attachments: [image],
      revision: 5,
      updatedBy: "voice",
    });
    expect(next.fields.draft?.updatedAt).toBeGreaterThan(policy.now + 5000);
  });

  test("an empty box gets the words alone", () => {
    const next = applyDraftAppend({}, { text: "Reboot the Omen.", clientId: "voice" }, policy);
    expect(next.fields.draft?.text).toBe("Reboot the Omen.");
  });
});
