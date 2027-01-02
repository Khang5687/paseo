import type { Page } from "@playwright/test";

type SaveReply = { status: "cancelled" } | { status: "saved"; path: string; folderLabel: string };
interface SaveProbe {
  saves: Array<{ fileName: string; ask: boolean; bytes: number[] }>;
  reveals: string[];
}

/**
 * Poses as the desktop app: `files.save` and `files.reveal` record what they get, and a save is
 * answered with `answerSaves`, cancelled until then. The probe lives in localStorage so it survives
 * the reload that opens the workspace.
 */
export async function installSaveProbe(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const record = (key: string, entry: unknown) => {
      const entries = JSON.parse(localStorage.getItem(key) ?? "[]") as unknown[];
      localStorage.setItem(key, JSON.stringify([...entries, entry]));
    };
    (window as unknown as { paseoDesktop: unknown }).paseoDesktop = {
      platform: "linux",
      invoke: async () => null,
      getPendingOpenProject: async () => null,
      events: { on: async () => () => undefined },
      files: {
        save: async (input: { fileName: string; ask: boolean; bytes: Uint8Array }) => {
          record("probe:saves", {
            fileName: input.fileName,
            ask: input.ask,
            bytes: Array.from(input.bytes),
          });
          return JSON.parse(localStorage.getItem("probe:reply") ?? '{"status":"cancelled"}');
        },
        reveal: async (target: string) => {
          record("probe:reveals", target);
        },
      },
    };
  });
}

export async function answerSaves(page: Page, reply: SaveReply): Promise<void> {
  await page.evaluate((value) => localStorage.setItem("probe:reply", value), JSON.stringify(reply));
}

export function readSaveProbe(page: Page): Promise<SaveProbe> {
  return page.evaluate(() => ({
    saves: JSON.parse(localStorage.getItem("probe:saves") ?? "[]") as SaveProbe["saves"],
    reveals: JSON.parse(localStorage.getItem("probe:reveals") ?? "[]") as string[],
  }));
}
