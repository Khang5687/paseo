import { useCallback, useMemo, type ReactElement, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { ScrollView, View } from "react-native";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import ChevronDown from "lucide-react-native/icons/chevron-down";
import {
  MenuItem,
  MenuRoot,
  MenuSeparator,
  MenuSubTrigger,
  MenuSurface,
  useMenuTrigger,
  type MenuPageDefinition,
} from "@/components/ui/menu";
import { Pill } from "@/components/ui/pill";
import { useProjects } from "@/hooks/use-projects";
import { buildProjectNameHints, formatProjectNameWithHint } from "@/utils/project-display-name";
import { useHosts } from "@/runtime/host-runtime";
import type { Theme } from "@/styles/theme";
import {
  DEFAULT_MESSAGE_SEARCH_FILTERS,
  moreFilterCount,
  useMessageSearchFilters,
  type MessageSearchArchived,
  type MessageSearchAuthor,
  type MessageSearchDate,
  type MessageSearchFacets,
} from "./filters";

const MENU_WIDTH = 240;
const ThemedChevronDown = withUnistyles(ChevronDown, (theme: Theme) => ({
  color: theme.colors.foregroundMuted,
}));
const CHIP_CHEVRON = <ThemedChevronDown size={12} />;

const ARCHIVED_OPTIONS: readonly MessageSearchArchived[] = ["show", "hide", "only"];
const DATE_OPTIONS: readonly MessageSearchDate[] = ["any", "day", "week", "month", "year"];
const AUTHOR_OPTIONS: readonly MessageSearchAuthor[] = ["any", "user", "assistant"];
const STATUS_OPTIONS = ["running", "idle", "error", "closed"] as const;

/** A chip: its name until set, then its value. Opens its options, as a sheet on a phone. */
function Chip({
  label,
  active,
  testID,
  sheetTitle,
  pages,
  children,
}: {
  label: string;
  active: boolean;
  testID: string;
  sheetTitle: string;
  pages?: readonly MenuPageDefinition[];
  children: ReactNode;
}): ReactElement {
  return (
    <MenuRoot compactMode="sheet">
      <ChipTrigger label={label} active={active} testID={testID} />
      <MenuSurface
        align="start"
        width={MENU_WIDTH}
        scrollable
        pages={pages}
        sheetTitle={sheetTitle}
        testID={`${testID}-menu`}
      >
        {children}
      </MenuSurface>
    </MenuRoot>
  );
}

function ChipTrigger({
  label,
  active,
  testID,
}: {
  label: string;
  active: boolean;
  testID: string;
}): ReactElement {
  const trigger = useMenuTrigger();
  const state = useMemo(() => ({ expanded: trigger.open }), [trigger.open]);
  return (
    <Pill
      {...trigger.webProps}
      ref={trigger.ref}
      label={label}
      raised={active || trigger.open}
      onPress={trigger.onPress}
      accessibilityRole="button"
      accessibilityState={state}
      trailing={CHIP_CHEVRON}
      style={active ? styles.activeChip : null}
      testID={testID}
    />
  );
}

/** One option of a chip, checked when it is the chip's value. */
function Choice<T>({
  value,
  selected,
  onChoose,
  testID,
  children,
}: {
  value: T;
  selected: boolean;
  onChoose: (value: T) => void;
  testID?: string;
  children: ReactNode;
}): ReactElement {
  const select = useCallback(() => onChoose(value), [onChoose, value]);
  return (
    <MenuItem selected={selected} showSelectedCheck onSelect={select} testID={testID}>
      {children}
    </MenuItem>
  );
}

/**
 * The full message list's filters, one chip each: Archived, Host, Project, Date, then More for
 * the rest. Every chip says its value once set, so the list never looks emptier for no reason.
 */
export function MessageSearchChips({ facets }: { facets: MessageSearchFacets }): ReactElement {
  const { t } = useTranslation();
  const filters = useMessageSearchFilters((state) => state.filters);
  const set = useMessageSearchFilters((state) => state.set);
  const hosts = useHosts();
  const { projects } = useProjects();
  // Same-name projects read "repo1 · a", or the filter lists three identical "repo1" rows.
  const projectLabels = useMemo(() => {
    const named = projects.map((project) => ({
      key: project.viewKey,
      name: project.projectCustomName ?? project.projectName,
      path: project.hosts[0]?.repoRoot ?? "",
      hostLabel: project.hosts[0]?.serverName,
    }));
    const hints = buildProjectNameHints(named);
    return new Map(
      named.map((project) => [
        project.key,
        formatProjectNameWithHint(project.name, hints.get(project.key)),
      ]),
    );
  }, [projects]);
  const selectedHost = hosts.find((host) => filters.serverIds.includes(host.serverId));
  const more = moreFilterCount(filters);

  const chooseArchived = useCallback((archived: MessageSearchArchived) => set({ archived }), [set]);
  const chooseHost = useCallback(
    (serverId: string | null) => set({ serverIds: serverId ? [serverId] : [] }),
    [set],
  );
  const chooseProject = useCallback(
    (key: string | null) => {
      const project = projects.find((candidate) => candidate.viewKey === key);
      set({
        project: project
          ? {
              key: project.viewKey,
              name: projectLabels.get(project.viewKey) ?? project.projectName,
              idsByServer: Object.fromEntries(
                project.hosts.map((host) => [host.serverId, host.projectId]),
              ),
            }
          : null,
      });
    },
    [projectLabels, projects, set],
  );
  const chooseDate = useCallback((date: MessageSearchDate) => set({ date }), [set]);
  const chooseAuthor = useCallback((author: MessageSearchAuthor) => set({ author }), [set]);
  const chooseProvider = useCallback((provider: string | null) => set({ provider }), [set]);
  const chooseStatus = useCallback((status: string | null) => set({ status }), [set]);
  const chooseLabel = useCallback(
    (label: { key: string; value: string } | null) => set({ label }),
    [set],
  );
  const clearMore = useCallback(
    () =>
      set({
        author: DEFAULT_MESSAGE_SEARCH_FILTERS.author,
        provider: null,
        status: null,
        label: null,
      }),
    [set],
  );

  const morePages = useMemo<MenuPageDefinition[]>(
    () => [
      {
        id: "author",
        title: t("messageSearch.filters.author"),
        content: AUTHOR_OPTIONS.map((author) => (
          <Choice
            key={author}
            value={author}
            selected={filters.author === author}
            onChoose={chooseAuthor}
            testID={`message-search-author-${author}`}
          >
            {t(`messageSearch.filters.authors.${author}`)}
          </Choice>
        )),
      },
      {
        id: "provider",
        title: t("messageSearch.filters.provider"),
        content: [null, ...facets.providers].map((provider) => (
          <Choice
            key={provider ?? ""}
            value={provider}
            selected={filters.provider === provider}
            onChoose={chooseProvider}
          >
            {provider ?? t("messageSearch.filters.anyProvider")}
          </Choice>
        )),
      },
      {
        id: "status",
        title: t("messageSearch.filters.status"),
        content: [null, ...STATUS_OPTIONS].map((status) => (
          <Choice
            key={status ?? ""}
            value={status}
            selected={filters.status === status}
            onChoose={chooseStatus}
          >
            {status
              ? t(`messageSearch.filters.statuses.${status}`)
              : t("messageSearch.filters.anyStatus")}
          </Choice>
        )),
      },
      {
        id: "label",
        title: t("messageSearch.filters.label"),
        content: [null, ...facets.labels].map((label) => (
          <Choice
            key={label ? `${label.key}=${label.value}` : ""}
            value={label}
            selected={
              label === null
                ? filters.label === null
                : filters.label?.key === label.key && filters.label.value === label.value
            }
            onChoose={chooseLabel}
          >
            {label ? `${label.key}: ${label.value}` : t("messageSearch.filters.anyLabel")}
          </Choice>
        )),
      },
    ],
    [
      chooseAuthor,
      chooseLabel,
      chooseProvider,
      chooseStatus,
      facets,
      filters.author,
      filters.label,
      filters.provider,
      filters.status,
      t,
    ],
  );

  return (
    <ScrollView
      horizontal
      showsHorizontalScrollIndicator={false}
      keyboardShouldPersistTaps="always"
      contentContainerStyle={styles.row}
      testID="message-search-chips"
    >
      <Chip
        label={
          filters.archived === "show"
            ? t("messageSearch.filters.archived")
            : t(`messageSearch.filters.archivedValues.${filters.archived}`)
        }
        active={filters.archived !== "show"}
        testID="message-search-chip-archived"
        sheetTitle={t("messageSearch.filters.archived")}
      >
        {ARCHIVED_OPTIONS.map((archived) => (
          <Choice
            key={archived}
            value={archived}
            selected={filters.archived === archived}
            onChoose={chooseArchived}
            testID={`message-search-archived-${archived}`}
          >
            {t(`messageSearch.filters.archivedValues.${archived}`)}
          </Choice>
        ))}
      </Chip>
      {hosts.length > 1 ? (
        <Chip
          label={selectedHost?.label ?? t("messageSearch.filters.host")}
          active={selectedHost !== undefined}
          testID="message-search-chip-host"
          sheetTitle={t("messageSearch.filters.host")}
        >
          <Choice value={null} selected={filters.serverIds.length === 0} onChoose={chooseHost}>
            {t("messageSearch.filters.anyHost")}
          </Choice>
          {hosts.map((host) => (
            <Choice
              key={host.serverId}
              value={host.serverId}
              selected={filters.serverIds.includes(host.serverId)}
              onChoose={chooseHost}
            >
              {host.label}
            </Choice>
          ))}
        </Chip>
      ) : null}
      <Chip
        label={filters.project?.name ?? t("messageSearch.filters.project")}
        active={filters.project !== null}
        testID="message-search-chip-project"
        sheetTitle={t("messageSearch.filters.project")}
      >
        <Choice value={null} selected={filters.project === null} onChoose={chooseProject}>
          {t("messageSearch.filters.anyProject")}
        </Choice>
        {projects.map((project) => (
          <Choice
            key={project.viewKey}
            value={project.viewKey}
            selected={filters.project?.key === project.viewKey}
            onChoose={chooseProject}
          >
            {projectLabels.get(project.viewKey) ?? project.projectName}
          </Choice>
        ))}
      </Chip>
      <Chip
        label={
          filters.date === "any"
            ? t("messageSearch.filters.date")
            : t(`messageSearch.filters.dates.${filters.date}`)
        }
        active={filters.date !== "any"}
        testID="message-search-chip-date"
        sheetTitle={t("messageSearch.filters.date")}
      >
        {DATE_OPTIONS.map((date) => (
          <Choice
            key={date}
            value={date}
            selected={filters.date === date}
            onChoose={chooseDate}
            testID={`message-search-date-${date}`}
          >
            {t(`messageSearch.filters.dates.${date}`)}
          </Choice>
        ))}
      </Chip>
      <Chip
        label={
          more > 0
            ? t("messageSearch.filters.moreCount", { count: more })
            : t("messageSearch.filters.more")
        }
        active={more > 0}
        testID="message-search-chip-more"
        sheetTitle={t("messageSearch.filters.more")}
        pages={morePages}
      >
        <MenuSubTrigger
          id="author"
          value={t(`messageSearch.filters.authors.${filters.author}`)}
          testID="message-search-more-author"
        >
          {t("messageSearch.filters.author")}
        </MenuSubTrigger>
        <MenuSubTrigger id="provider" value={filters.provider ?? undefined}>
          {t("messageSearch.filters.provider")}
        </MenuSubTrigger>
        <MenuSubTrigger
          id="status"
          value={filters.status ? t(`messageSearch.filters.statuses.${filters.status}`) : undefined}
        >
          {t("messageSearch.filters.status")}
        </MenuSubTrigger>
        <MenuSubTrigger
          id="label"
          value={filters.label ? `${filters.label.key}: ${filters.label.value}` : undefined}
        >
          {t("messageSearch.filters.label")}
        </MenuSubTrigger>
        {more > 0 ? (
          <>
            <MenuSeparator />
            <MenuItem onSelect={clearMore}>{t("messageSearch.filters.clearMore")}</MenuItem>
          </>
        ) : null}
      </Chip>
      <View style={styles.trailingGap} />
    </ScrollView>
  );
}

const styles = StyleSheet.create((theme) => ({
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[2],
    paddingHorizontal: theme.spacing[3],
    paddingVertical: theme.spacing[1.5],
  },
  activeChip: {
    borderColor: theme.colors.foregroundMuted,
  },
  trailingGap: { width: theme.spacing[1] },
}));
