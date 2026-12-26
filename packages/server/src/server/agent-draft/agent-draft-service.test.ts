import { describe, expect, test } from "vitest";
import { applyDraftAppend, applyDraftSet, releasedUploadIds } from "./agent-draft-service.js";
import type { StoredAgentDraftFields } from "../agent/agent-storage.js";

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
