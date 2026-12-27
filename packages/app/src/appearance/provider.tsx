import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
} from "react";
import { useColorScheme } from "react-native";
import { ReduceMotion, ReducedMotionConfig } from "react-native-reanimated";
import { UnistylesRuntime } from "react-native-unistyles";
import { resolveContentMaxWidth, useAppSettings, type AppSettings } from "@/hooks/use-settings";
import { usePluginCatalogStatus } from "@/plugins/registry";
import {
  pluginThemeOption,
  rememberPluginThemeHost,
  resolveContributedTheme,
  snapshotPluginTheme,
  usePluginThemeCatalog,
  type PluginThemeOption,
} from "@/plugins/themes";
import { useHostRegistryLoaded, useHosts } from "@/runtime/host-runtime";
import { useSkinSurfaces } from "@/skins/active";
import { applySkinSurfaces } from "@/skins/apply-surfaces";
import { resolveActiveScheme, SkinSchemeContext } from "@/skins/scheme";
import {
  DEFAULT_THEME_PREFERENCE,
  isSystemThemePreference,
  PLUGIN_THEME_NAMES,
  PLUGIN_THEME_PREFERENCE,
  SYSTEM_DARK_THEMES,
  THEME_TO_UNISTYLES,
} from "@/styles/theme";
import { applyAppearance } from "./apply";
import { setComfortParts } from "./comfort";
import { resolveComfortParts } from "./comfort/settings";
import { AppearanceSystemBars } from "./system-bars";
import { WarmTintClock } from "./warm-tint";

interface ContributedThemes {
  options: PluginThemeOption[];
  selected: PluginThemeOption | null;
  select: (option: PluginThemeOption) => void;
}

interface ApplyThemeInput {
  preference: AppSettings["theme"];
  contributedTheme: PluginThemeOption | null;
  /** Paint Nikus, cream on dark grey, over the chosen theme, which stays the setting. */
  softenDark: boolean;
}

const ContributedThemesContext = createContext<ContributedThemes | null>(null);

function applyTheme({ preference, contributedTheme, softenDark }: ApplyThemeInput): void {
  if (softenDark) {
    UnistylesRuntime.setAdaptiveThemes(false);
    UnistylesRuntime.setTheme(THEME_TO_UNISTYLES.nikus);
    return;
  }
  if (contributedTheme) {
    const themeName = PLUGIN_THEME_NAMES[contributedTheme.theme.colorScheme];
    UnistylesRuntime.updateTheme(themeName, () => contributedTheme.theme);
    UnistylesRuntime.setAdaptiveThemes(false);
    UnistylesRuntime.setTheme(themeName);
    return;
  }

  const builtInPreference =
    preference === PLUGIN_THEME_PREFERENCE ? DEFAULT_THEME_PREFERENCE : preference;
  if (isSystemThemePreference(builtInPreference)) {
    UnistylesRuntime.updateTheme("dark", () => SYSTEM_DARK_THEMES[builtInPreference]);
    UnistylesRuntime.setAdaptiveThemes(true);
    return;
  }

  UnistylesRuntime.setAdaptiveThemes(false);
  UnistylesRuntime.setTheme(THEME_TO_UNISTYLES[builtInPreference]);
}

export function AppearanceProvider({ children }: { children: ReactNode }) {
  const { settings, updateSettings, isLoading } = useAppSettings();
  const systemScheme = useColorScheme();
  const [hasAppliedAppearance, setHasAppliedAppearance] = useState(false);
  const usesPluginTheme = settings.theme === PLUGIN_THEME_PREFERENCE;
  const storedSnapshot = usesPluginTheme ? settings.pluginThemeSnapshot : null;
  const options = usePluginThemeCatalog(storedSnapshot);
  const storedCatalogStatus = usePluginCatalogStatus(storedSnapshot?.serverId ?? null);
  const hostRegistryLoaded = useHostRegistryLoaded();
  const hosts = useHosts();
  const storedHostRemoved =
    hostRegistryLoaded &&
    storedSnapshot !== null &&
    !hosts.some((host) => host.serverId === storedSnapshot.serverId);
  const { selected: live, snapshot } = useMemo(
    () =>
      usesPluginTheme
        ? resolveContributedTheme({
            pluginThemeId: settings.pluginThemeId,
            options,
            stored: settings.pluginThemeSnapshot,
            storedHostReady: storedCatalogStatus === "ready",
            storedHostRemoved,
          })
        : { selected: null, snapshot: null },
    [
      options,
      settings.pluginThemeId,
      settings.pluginThemeSnapshot,
      storedCatalogStatus,
      storedHostRemoved,
      usesPluginTheme,
    ],
  );
  // Until a host contributes the theme, the stored snapshot paints the app and names the picker.
  const selected = useMemo(() => {
    if (live) return live;
    return usesPluginTheme && snapshot ? pluginThemeOption(snapshot) : null;
  }, [live, snapshot, usesPluginTheme]);
  const scheme = resolveActiveScheme({
    preference: settings.theme,
    contributedTheme: selected,
    systemScheme,
  });
  const skinSurfaces = useSkinSurfaces(scheme);
  const comfort = useMemo(() => resolveComfortParts(settings.comfort), [settings.comfort]);
  const softenDark = comfort.softerDark && scheme === "dark";

  useEffect(() => {
    if (snapshot) rememberPluginThemeHost(snapshot);
  }, [snapshot]);

  useEffect(() => {
    if (isLoading || snapshot === settings.pluginThemeSnapshot) return;
    void updateSettings({ pluginThemeSnapshot: snapshot });
  }, [isLoading, snapshot, settings.pluginThemeSnapshot, updateSettings]);

  // Before the effect that lets the screens mount, so their first render reads the right parts.
  useEffect(() => {
    if (!isLoading) setComfortParts(comfort);
  }, [comfort, isLoading]);

  const contentMaxWidth = resolveContentMaxWidth(settings);
  useEffect(() => {
    if (isLoading) return;
    applyTheme({ preference: settings.theme, contributedTheme: selected, softenDark });
    applyAppearance({
      uiFontFamily: settings.uiFontFamily,
      monoFontFamily: settings.monoFontFamily,
      uiBaseFontSize: settings.uiBaseFontSize,
      contentFontSize: settings.contentFontSize,
      codeFontSize: settings.codeFontSize,
      contentMaxWidth,
      syntaxTheme: settings.syntaxTheme,
      dotColors: settings.dotColors,
      moreLineSpace: comfort.lineSpace,
      biggerButtons: comfort.biggerButtons,
    });
    setHasAppliedAppearance(true);
  }, [
    isLoading,
    selected,
    softenDark,
    comfort.lineSpace,
    comfort.biggerButtons,
    settings.theme,
    settings.uiFontFamily,
    settings.monoFontFamily,
    settings.uiBaseFontSize,
    settings.contentFontSize,
    settings.codeFontSize,
    contentMaxWidth,
    settings.syntaxTheme,
    settings.dotColors,
  ]);

  // The main effect above rewrites the plugin theme slot whenever any of its inputs change,
  // discarding canvas patches. Skin surfaces derive from the base tokens, so re-apply them after
  // every run of that effect and whenever the skin inputs change.
  useEffect(() => {
    if (isLoading) return;
    applySkinSurfaces(skinSurfaces);
  }, [
    isLoading,
    selected,
    softenDark,
    comfort.lineSpace,
    comfort.biggerButtons,
    settings.theme,
    settings.uiFontFamily,
    settings.monoFontFamily,
    settings.uiBaseFontSize,
    settings.contentFontSize,
    settings.codeFontSize,
    contentMaxWidth,
    settings.syntaxTheme,
    settings.dotColors,
    skinSurfaces,
  ]);

  const select = useCallback(
    (option: PluginThemeOption) => {
      rememberPluginThemeHost(option);
      void updateSettings({
        theme: PLUGIN_THEME_PREFERENCE,
        pluginThemeId: option.id,
        pluginThemeSnapshot: snapshotPluginTheme(option),
      });
    },
    [updateSettings],
  );
  const value = useMemo(() => ({ options, selected, select }), [options, selected, select]);

  // The first settings load changes appearance keys. Mount screens only after applying it
  // so startup does not destroy and recreate an already-visible workspace.
  if (!hasAppliedAppearance) return null;

  return (
    <ContributedThemesContext.Provider value={value}>
      <SkinSchemeContext.Provider value={scheme}>
        <AppearanceSystemBars />
        {comfort.warmTint ? <WarmTintClock /> : null}
        {/* Reaches every Reanimated animation; `useReducedMotion` covers the rest. */}
        {comfort.lessMotion ? <ReducedMotionConfig mode={ReduceMotion.Always} /> : null}
        {children}
      </SkinSchemeContext.Provider>
    </ContributedThemesContext.Provider>
  );
}

export function useContributedThemes(): ContributedThemes {
  const themes = useContext(ContributedThemesContext);
  if (themes === null) throw new Error("useContributedThemes requires AppearanceProvider");
  return themes;
}
