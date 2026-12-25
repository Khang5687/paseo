import { act } from "react";
import {
  array,
  assert as assertProperty,
  asyncProperty,
  constantFrom,
  oneof,
  stringMatching,
} from "fast-check";
import { afterEach, expect, it, vi } from "vitest";
import { page } from "vitest/browser";
import { AppendSystemPromptRow } from "@/screens/settings/host-page";
import { MetadataGenerationPage } from "@/screens/settings/metadata-generation-page";
import { RestartRecoveryRow } from "@/screens/settings/restart-recovery-card";
import { dropSettingsEdit } from "@/settings-edits";
import { closePage, find, mountInApp, press, typeInto, unmountFromApp } from "@/test/mount-in-app";
import { loseHostClient, seedHosts } from "@/test/seed-hosts";

const HOST = "srv-text-rows";

/** Every long text in settings that opens in a sheet. */
const ROWS = {
  "system prompt": {
    row: <AppendSystemPromptRow serverId={HOST} />,
    editKey: `system-prompt::${HOST}`,
    opener: "host-page-append-system-prompt-edit",
    sheet: "host-page-append-system-prompt",
  },
  instructions: {
    row: <MetadataGenerationPage serverId={HOST} />,
    editKey: `metadata-instructions::${HOST}`,
    opener: "metadata-generation-instructions-row",
    sheet: "metadata-generation-instructions",
  },
  "resume prompt": {
    row: <RestartRecoveryRow serverId={HOST} />,
    editKey: `resume-prompt::${HOST}`,
    opener: "host-page-restart-recovery-edit",
    sheet: "host-page-restart-recovery",
  },
} as const;
type Row = (typeof ROWS)[keyof typeof ROWS];

const CONFIG = {
  appendSystemPrompt: "",
  metadataGeneration: { providers: [], instructions: "" },
  resumeOnStartup: true,
  resumePrompt: "Resume working.",
};

afterEach(() => {
  unmountFromApp();
  seedHosts([]);
  for (const { editKey } of Object.values(ROWS)) dropSettingsEdit(editKey);
  vi.restoreAllMocks();
});

function connect(patchDaemonConfig: (patch: object) => Promise<unknown>): void {
  seedHosts([
    {
      serverId: HOST,
      label: "Omen",
      online: {
        client: { getDaemonConfig: async () => ({ config: CONFIG }), patchDaemonConfig } as never,
        features: { resumeOnStartupSetting: true, metadataGenerationInstructions: true },
      },
    },
  ]);
}

const box = ({ sheet }: Row) => find<HTMLTextAreaElement>(`${sheet}-input`);
const readBox = (row: Row) => box(row)?.value ?? null;
const readError = ({ sheet }: Row) => find(`${sheet}-error`)?.textContent ?? "";

/** The opener is a button, or a row that holds one. */
async function open(row: Row): Promise<void> {
  await expect.poll(() => find(row.opener)).not.toBeNull();
  const opener = find(row.opener);
  const button = opener?.querySelector<HTMLElement>('[role="button"]') ?? opener;
  await act(async () => button?.click());
  await expect.poll(() => readBox(row)).not.toBeNull();
}

async function pressCancel(): Promise<void> {
  const cancel = [...document.querySelectorAll<HTMLElement>('[role="button"]')].find(
    (button) => button.textContent === "Cancel",
  );
  if (!cancel) throw new Error("No Cancel on screen");
  await act(async () => cancel.click());
}

const words = array(
  oneof(
    stringMatching(/^[a-z]{1,30}$/),
    constantFrom("\n", "Trả lời ngắn gọn. ", "🙂", "Always answer in short words. ".repeat(100)),
  ),
  { maxLength: 6 },
).map((parts) => `my words ${parts.join("")}`);

it("rule: a long settings text that could not be saved stays on his screen until he throws it away", async () => {
  await page.viewport(1100, 800);
  const confirm = vi.spyOn(window, "confirm");
  await assertProperty(
    asyncProperty(
      constantFrom(...(Object.keys(ROWS) as (keyof typeof ROWS)[])),
      words,
      constantFrom("the computer is away", "the computer refuses"),
      async (name, typed, why) => {
        const row = ROWS[name];
        confirm.mockReset().mockReturnValue(false);
        dropSettingsEdit(row.editKey);
        connect(async () => {
          throw new Error("Not allowed");
        });
        await mountInApp(row.row);
        await open(row);
        await typeInto(box(row), typed);

        if (why === "the computer is away") loseHostClient(HOST);
        await press(`${row.sheet}-save`);
        await expect.poll(() => readError(row)).not.toBe("");
        expect(readBox(row)).toBe(typed);

        await pressCancel();
        expect(confirm).toHaveBeenCalledTimes(1);
        expect(readBox(row)).toBe(typed);

        // The page is taken away and comes back, as when the connection drops for a while.
        unmountFromApp();
        connect(async () => ({ config: CONFIG }));
        await mountInApp(row.row);
        await expect.poll(() => readBox(row)).toBe(typed);

        confirm.mockReturnValue(true);
        await pressCancel();
        await expect.poll(() => readBox(row)).toBeNull();
      },
    ),
    { numRuns: 25 },
  );
}, 60_000);

it("says the computer is not connected when the system prompt could not be saved", async () => {
  await page.viewport(1100, 800);
  const row = ROWS["system prompt"];
  connect(async () => ({ config: CONFIG }));
  await mountInApp(row.row);
  await open(row);
  await typeInto(box(row), "Answer in short words");
  loseHostClient(HOST);
  await press(`${row.sheet}-save`);
  await expect.poll(() => readError(row)).toBe("Host is not connected");
  expect(readBox(row)).toBe("Answer in short words");
});

it("tells him the system prompt was not saved when he has left the page", async () => {
  await page.viewport(1100, 800);
  const row = ROWS["system prompt"];
  const answer = Promise.withResolvers<never>();
  connect(() => answer.promise);
  await mountInApp(row.row);
  await open(row);
  await typeInto(box(row), "Answer in short words");
  await press(`${row.sheet}-save`);
  closePage();
  await act(async () => answer.reject(new Error("Not allowed")));
  await expect.poll(() => document.body.innerText).toContain("Append system prompt: Not allowed");
});
