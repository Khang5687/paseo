import type { TFunction } from "i18next";
import type { DiffStatusLabels } from "./types";

export function diffStatusLabels(t: TFunction): DiffStatusLabels {
  return {
    arriving: t("common.loading"),
    binary: t("workspace.git.diff.binaryFile"),
    picture: t("workspace.git.diff.picture"),
    tooLarge: t("workspace.git.diff.tooLarge"),
    movedFrom: t("workspace.git.diff.movedFrom"),
    emptyAdded: t("workspace.git.diff.emptyAdded"),
    emptyDeleted: t("workspace.git.diff.emptyDeleted"),
    noLines: t("workspace.git.diff.noLines"),
  };
}
