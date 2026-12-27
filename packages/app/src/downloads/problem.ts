import { i18n } from "@/i18n/i18next";

/** What to tell the owner when a download fails: the phone's own words for a full disk are code. */
export function downloadProblem(error: unknown): string {
  const message = error instanceof Error ? error.message : i18n.t("downloads.failed");
  return /ENOSPC|no space left/i.test(message) ? i18n.t("downloads.phoneFull") : message;
}

/** The same for a folder Android's picker gave us, whose other failures name library calls. */
export function folderWriteProblem(error: unknown): Error {
  return writeProblem(error, i18n.t("downloads.folderRefused"));
}

/** The same for the phone's own Downloads folder, which the owner never picked. */
export function systemDownloadsProblem(error: unknown, where: string): Error {
  return writeProblem(error, i18n.t("downloads.systemRefused", { where }));
}

function writeProblem(error: unknown, refused: string): Error {
  const message = downloadProblem(error);
  return new Error(message === i18n.t("downloads.phoneFull") ? message : refused, { cause: error });
}
