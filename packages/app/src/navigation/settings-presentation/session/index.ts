import { createSettingsBack } from "../content-presentation";
import { createSettingsPresentation } from "../model";

/** @package */
export const settingsPresentation = createSettingsPresentation();
export const beginSettingsSidebarVisit = settingsPresentation.beginSidebarVisit;
export const clearSettingsSidebarVisit = settingsPresentation.clearSidebarVisit;
export const presentSettingsSidebarVisit = settingsPresentation.presentContent;
export const settingsBack = createSettingsBack();
