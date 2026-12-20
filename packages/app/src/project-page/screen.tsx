import { useCallback, useMemo, useState, type ReactElement, type ReactNode } from "react";
import { ScrollView, Text, View } from "react-native";
import { useIsFocused } from "expo-router/react-navigation";
import { StyleSheet } from "react-native-unistyles";
import { useTranslation } from "react-i18next";
import type { AgentOpenQuestion, AgentQuestionAnswer } from "@getpaseo/protocol/messages";
import { PermissionRequestCard } from "@/agent-stream/view";
import { openArchivedAgent } from "@/archived-agents";
import { AgentStatusDot } from "@/components/agent-status-dot";
import { CompactHeader } from "@/components/headers/compact-header";
import { MenuHeader } from "@/components/headers/menu-header";
import { ProjectIconView, projectIconInitial } from "@/components/project-icon-view";
import { Button } from "@/components/ui/button";
import { PressHighlight } from "@/components/ui/press-highlight";
import { resolveSendNowBehavior } from "@/composer/input/state";
import { useIsCompactFormFactor } from "@/constants/layout";
import { useToast } from "@/contexts/toast-context";
import type { SidebarProjectEntry } from "@/hooks/sidebar-workspaces-view-model";
import { useAppSettings } from "@/hooks/use-settings";
import { chatLabel, type NeedsYouChat } from "@/needs-you/model";
import { OwnerTodosSection } from "@/needs-you/owner-todos";
import { useProjectIcons } from "@/projects/icons";
import { isQuestionAnswered, resolveAnswer } from "@/questions/answer-message";
import { questionAnswerScopeKey, useQuestionAnswerStore } from "@/questions/answer-store";
import { QuestionCard } from "@/questions/question-card";
import { sendQuestionAnswers } from "@/questions/send-answers";
import { getHostRuntimeStore, useHostRuntimeClient } from "@/runtime/host-runtime";
import { navigateToWorkspace } from "@/stores/navigation-active-workspace-store";
import { resolveSidebarProjectIconTargets } from "@/utils/sidebar-project-row-model";
import { openExternalUrl } from "@/utils/open-external-url";
import { formatCompactTimeAgo } from "@/utils/time";
import {
  isAgentRunning,
  type EarlierManager,
  type ProjectFile,
  type ProjectPageAgent,
  type ProjectPageHost,
} from "./model";
import {
  useEarlierManagers,
  useManagerNow,
  useProjectFiles,
  useProjectPageAgents,
  useProjectPageProject,
  useProjectPullRequests,
  useProjectWaiting,
} from "./use-project-page";

const MANAGER_ICON_SIZE = 30;
/** Files past this many hide behind "Show all". */
const FILES_SHOWN = 6;

/**
 * The project page (owner decisions q541-q546, docs/project-page.md): one long page with the
 * project's manager, "Now", what waits on you, running subagents, open PRs and files.
 */
export function ProjectPageScreen({ viewKey }: { viewKey: string }): ReactElement {
  const isFocused = useIsFocused();
  if (!isFocused) return <View style={styles.container} />;
  return <ProjectPageContent viewKey={viewKey} />;
}

function ProjectPageContent({ viewKey }: { viewKey: string }): ReactElement {
  const { t } = useTranslation();
  const { project, loading } = useProjectPageProject(viewKey);
  const title = project
    ? t("projectPage.title", { project: project.projectName })
    : t("projectPage.titleMissing");

  return (
    <View style={styles.container} testID="project-page-screen">
      <ProjectPageHeader title={title} projectName={project?.projectName ?? null} />
      {project ? (
        <ProjectPageBody project={project} />
      ) : (
        <Text style={styles.empty} testID="project-page-missing">
          {loading ? t("projectPage.loading") : t("projectPage.missing")}
        </Text>
      )}
    </View>
  );
}

function ProjectPageHeader({
  title,
  projectName,
}: {
  title: string;
  projectName: string | null;
}): ReactElement {
  const { t } = useTranslation();
  const isCompact = useIsCompactFormFactor();
  if (!isCompact) return <MenuHeader title={title} />;
  return (
    <CompactHeader
      navigation="back"
      title={projectName ?? title}
      subtitle={projectName ? t("projectPage.subtitle") : undefined}
      testID="project-page-header"
    />
  );
}

function ProjectPageBody({ project }: { project: SidebarProjectEntry }): ReactElement {
  const hosts: readonly ProjectPageHost[] = project.hosts;
  const { managers, subagents, newestChat } = useProjectPageAgents(hosts);
  const primary = managers[0] ?? null;
  // Files and PRs come from the manager's host, else the first host of the project.
  const mainHost = useMemo(
    () => hosts.find((host) => host.serverId === primary?.serverId) ?? hosts[0] ?? null,
    [hosts, primary?.serverId],
  );
  const fileWorkspaceId =
    primary?.workspaceId ??
    project.workspaces.find((workspace) => workspace.serverId === mainHost?.serverId)
      ?.workspaceId ??
    null;

  return (
    <ScrollView style={styles.scroll} contentContainerStyle={styles.scrollContent}>
      <ManagersSection
        project={project}
        managers={managers}
        subagents={subagents}
        newestChat={newestChat}
      />
      {primary ? <NowSection manager={primary} /> : null}
      <WaitingSection hosts={hosts} />
      <SubagentsSection subagents={subagents} />
      <PullRequestsSection host={mainHost} />
      <FilesSection
        host={mainHost}
        projectName={project.projectName}
        managers={managers}
        workspaceId={fileWorkspaceId}
      />
    </ScrollView>
  );
}

function Section({
  label,
  count,
  children,
  testID,
}: {
  label?: string;
  count?: number;
  children: ReactNode;
  testID: string;
}): ReactElement {
  return (
    <View style={styles.section} testID={testID}>
      {label ? (
        <View style={styles.sectionLabelRow}>
          <Text style={styles.sectionLabel}>{label}</Text>
          {count !== undefined && count > 0 ? (
            <View style={styles.countPill}>
              <Text style={styles.countText}>{count}</Text>
            </View>
          ) : null}
        </View>
      ) : null}
      {children}
    </View>
  );
}

function ManagersSection({
  project,
  managers,
  subagents,
  newestChat,
}: {
  project: SidebarProjectEntry;
  managers: readonly ProjectPageAgent[];
  subagents: readonly ProjectPageAgent[];
  newestChat: ProjectPageAgent | null;
}): ReactElement {
  const earlier = useEarlierManagers(project.hosts);
  const iconTargets = useMemo(() => resolveSidebarProjectIconTargets([project]), [project]);
  const icons = useProjectIcons({ projects: iconTargets });
  const iconDataUri = icons.get(project.viewKey) ?? null;
  const icon = useMemo<ManagerIconInput>(
    () => ({ iconDataUri, projectName: project.projectName, viewKey: project.viewKey }),
    [iconDataUri, project.projectName, project.viewKey],
  );

  return (
    <Section testID="project-page-managers">
      {managers.length === 0 ? (
        <NoManagerRow icon={icon} newestChat={newestChat} />
      ) : (
        managers.map((manager) => (
          <ManagerRow
            key={manager.key}
            manager={manager}
            icon={icon}
            subagentCount={subagents.length}
          />
        ))
      )}
      {earlier.length > 0 ? <EarlierManagersLine managers={earlier} /> : null}
    </Section>
  );
}

interface ManagerIconInput {
  iconDataUri: string | null;
  projectName: string;
  viewKey: string;
}

function ManagerIcon({ icon }: { icon: ManagerIconInput }): ReactElement {
  return (
    <ProjectIconView
      iconDataUri={icon.iconDataUri}
      initial={projectIconInitial(icon.projectName)}
      projectViewKey={icon.viewKey}
      size={MANAGER_ICON_SIZE}
      textStyle={styles.iconText}
    />
  );
}

function ManagerRow({
  manager,
  icon,
  subagentCount,
}: {
  manager: ProjectPageAgent;
  icon: ManagerIconInput;
  subagentCount: number;
}): ReactElement {
  const { t } = useTranslation();
  const handleOpen = useCallback(() => openAgentChat(manager), [manager]);
  const status = isAgentRunning(manager)
    ? t("projectPage.running")
    : t("projectPage.idleSince", { time: formatCompactTimeAgo(manager.lastActivityAt) });

  return (
    <View style={styles.managerRow} testID={`project-page-manager-${manager.agentId}`}>
      <ManagerIcon icon={icon} />
      <View style={styles.managerText}>
        <Text style={styles.managerTitle} numberOfLines={1}>
          {manager.title}
        </Text>
        <View style={styles.inlineRow}>
          <AgentStatusDot
            status={manager.status}
            requiresAttention={manager.requiresAttention}
            attentionReason={manager.attentionReason}
          />
          <Text style={styles.muted} numberOfLines={1}>
            {t("projectPage.managerStatus", { status, count: subagentCount })}
          </Text>
        </View>
      </View>
      <Button
        variant="default"
        size="sm"
        disabled={!manager.workspaceId}
        onPress={handleOpen}
        testID={`project-page-open-manager-${manager.agentId}`}
      >
        {t("projectPage.openChat")}
      </Button>
    </View>
  );
}

function openAgentChat(agent: ProjectPageAgent): void {
  if (!agent.workspaceId) return;
  navigateToWorkspace({
    serverId: agent.serverId,
    workspaceId: agent.workspaceId,
    target: { kind: "agent", agentId: agent.agentId },
  });
}

/** No live `role=main` chat in the project: say so, and open the newest chat instead. */
function NoManagerRow({
  icon,
  newestChat,
}: {
  icon: ManagerIconInput;
  newestChat: ProjectPageAgent | null;
}): ReactElement {
  const { t } = useTranslation();
  const handleOpen = useCallback(() => {
    if (newestChat) openAgentChat(newestChat);
  }, [newestChat]);
  return (
    <View style={styles.managerRow} testID="project-page-no-manager">
      <ManagerIcon icon={icon} />
      <View style={styles.managerText}>
        <Text style={styles.managerTitle}>{t("projectPage.noManager")}</Text>
        {newestChat ? (
          <Text style={styles.muted} numberOfLines={1}>
            {t("projectPage.newestChat", { title: newestChat.title })}
          </Text>
        ) : null}
      </View>
      {newestChat?.workspaceId ? (
        <Button variant="default" size="sm" onPress={handleOpen} testID="project-page-open-newest">
          {t("projectPage.openChat")}
        </Button>
      ) : null}
    </View>
  );
}

function EarlierManagersLine({ managers }: { managers: readonly EarlierManager[] }): ReactElement {
  const { t } = useTranslation();
  return (
    <View style={styles.earlierList}>
      <Text style={styles.muted}>{t("projectPage.earlierManagers")}</Text>
      {managers.map((manager) => (
        <EarlierManagerRow key={manager.key} manager={manager} />
      ))}
    </View>
  );
}

function EarlierManagerRow({ manager }: { manager: EarlierManager }): ReactElement {
  const { t } = useTranslation();
  const handleOpen = useCallback(() => {
    openArchivedAgent({
      kind: "archived-agent",
      serverId: manager.serverId,
      workspaceId: manager.workspaceId,
      id: manager.agentId,
      title: manager.title,
      provider: "",
      archivedAt: manager.archivedAt,
    });
  }, [manager]);
  const range = t("projectPage.earlierRange", {
    from: manager.startedAt.toLocaleDateString(undefined, { month: "short", day: "numeric" }),
    to: manager.archivedAt.toLocaleDateString(undefined, { month: "short", day: "numeric" }),
  });
  return (
    <PressHighlight
      accessibilityRole="button"
      onPress={handleOpen}
      style={styles.listRow}
      highlightStyle={styles.listRowPressed}
      testID={`project-page-earlier-${manager.agentId}`}
    >
      <Text style={styles.linkText} numberOfLines={1}>
        {`${manager.title}, ${range} ›`}
      </Text>
    </PressHighlight>
  );
}

function NowSection({ manager }: { manager: ProjectPageAgent }): ReactElement {
  const { t } = useTranslation();
  const { data: now, isLoading } = useManagerNow(manager);
  const label = now
    ? t("projectPage.nowFrom", { time: formatCompactTimeAgo(now.at) })
    : t("projectPage.now");
  let body: ReactNode;
  if (now) {
    body = (
      <>
        {now.goal ? <NowLine label={t("projectPage.goal")} text={now.goal} /> : null}
        {now.left.length === 0 ? (
          <NowLine label={t("projectPage.left")} text={t("projectPage.nothingLeft")} />
        ) : (
          now.left.map((item) => (
            <NowLine key={item.key} label={t("projectPage.left")} text={item.text} />
          ))
        )}
      </>
    );
  } else {
    body = (
      <Text style={styles.muted}>
        {isLoading ? t("projectPage.loading") : t("projectPage.nowMissing")}
      </Text>
    );
  }
  return (
    <Section label={label} testID="project-page-now">
      {body}
    </Section>
  );
}

function NowLine({ label, text }: { label: string; text: string }): ReactElement {
  return (
    <Text style={styles.body}>
      <Text style={styles.strong}>{`${label}: `}</Text>
      {text}
    </Text>
  );
}

type AnswerFor = (
  serverId: string,
  agentId: string,
  question: AgentOpenQuestion,
) => AgentQuestionAnswer | undefined;

function WaitingSection({ hosts }: { hosts: readonly ProjectPageHost[] }): ReactElement {
  const { t } = useTranslation();
  const { chats, todos } = useProjectWaiting(hosts);
  const local = useQuestionAnswerStore((state) => state.answers);
  const answerFor = useCallback<AnswerFor>(
    (serverId, agentId, question) =>
      resolveAnswer(
        local[questionAnswerScopeKey(serverId, agentId)]?.[question.id],
        question.answer,
      ),
    [local],
  );
  const count = chats.length + todos.length;
  return (
    <Section label={t("projectPage.waiting")} count={count} testID="project-page-waiting">
      {count === 0 ? <Text style={styles.muted}>{t("projectPage.nothingWaiting")}</Text> : null}
      {chats.map((chat) => (
        <WaitingChat key={chat.key} chat={chat} answerFor={answerFor} />
      ))}
      {todos.length > 0 ? <OwnerTodosSection rows={todos} /> : null}
    </Section>
  );
}

function WaitingChat({
  chat,
  answerFor,
}: {
  chat: NeedsYouChat;
  answerFor: AnswerFor;
}): ReactElement {
  const { t } = useTranslation();
  const client = useHostRuntimeClient(chat.serverId);
  const handleOpen = useCallback(() => {
    navigateToWorkspace({ serverId: chat.serverId, workspaceId: chat.workspaceId });
  }, [chat.serverId, chat.workspaceId]);
  return (
    <View style={styles.waitingChat} testID={`project-page-waiting-${chat.workspaceId}`}>
      <PressHighlight
        accessibilityRole="button"
        onPress={handleOpen}
        style={styles.listRow}
        highlightStyle={styles.listRowPressed}
      >
        <Text style={styles.rowTitle} numberOfLines={1}>
          {chatLabel({ projectName: null, title: chat.title })}
        </Text>
        {chat.waitingSince === null ? null : (
          <Text style={styles.rowMeta}>
            {t("projectPage.waitingSince", {
              time: formatCompactTimeAgo(new Date(chat.waitingSince)),
            })}
          </Text>
        )}
      </PressHighlight>
      {chat.questionGroups.flatMap((group) =>
        group.questions.map((question) => (
          <QuestionCard
            key={`${group.agentId}:${question.id}`}
            serverId={chat.serverId}
            agentId={group.agentId}
            question={question}
            answer={answerFor(chat.serverId, group.agentId, question)}
          />
        )),
      )}
      {chat.permissions.map((permission) => (
        <PermissionRequestCard key={permission.key} permission={permission} client={client} />
      ))}
      {chat.waitingCommands.length > 0 ? (
        <Text style={styles.muted}>
          {t("needsYou.commandsWaiting", { commands: chat.waitingCommands.join(", ") })}
        </Text>
      ) : null}
      {chat.questionGroups.length === 0 &&
      chat.permissions.length === 0 &&
      chat.waitingCommands.length === 0 ? (
        <Text style={styles.muted}>{t("needsYou.answerInChat")}</Text>
      ) : null}
      <SendAnswersButton chat={chat} answerFor={answerFor} />
    </View>
  );
}

/** Sends one chat the answers given on its cards, as Needs you's Send does for every chat. */
function SendAnswersButton({
  chat,
  answerFor,
}: {
  chat: NeedsYouChat;
  answerFor: AnswerFor;
}): ReactElement | null {
  const { t } = useTranslation();
  const toast = useToast();
  const { settings } = useAppSettings();
  const [sending, setSending] = useState(false);
  const answered = chat.questionGroups.reduce(
    (sum, group) =>
      sum +
      group.questions.filter((question) =>
        isQuestionAnswered(answerFor(chat.serverId, group.agentId, question)),
      ).length,
    0,
  );
  const handleSend = useCallback(() => {
    const client = getHostRuntimeStore().getClient(chat.serverId);
    if (!client) return;
    setSending(true);
    void Promise.all(
      chat.questionGroups.map((group) =>
        sendQuestionAnswers({
          client,
          serverId: chat.serverId,
          agentId: group.agentId,
          questions: group.questions,
          answerFor: (question) => answerFor(chat.serverId, group.agentId, question),
          activeTurnBehavior: resolveSendNowBehavior(settings),
        }),
      ),
    )
      .then(() => toast.show(t("needsYou.sent", { count: 1 })))
      .catch(() => toast.error(t("needsYou.sendFailed", { title: chat.title })))
      .finally(() => setSending(false));
  }, [answerFor, chat, settings, t, toast]);
  if (answered === 0) return null;
  return (
    <View style={styles.sendRow}>
      <Button
        variant="secondary"
        size="sm"
        loading={sending}
        onPress={handleSend}
        testID={`project-page-send-${chat.workspaceId}`}
      >
        {t("needsYou.send", { count: answered })}
      </Button>
    </View>
  );
}

function SubagentsSection({ subagents }: { subagents: readonly ProjectPageAgent[] }): ReactElement {
  const { t } = useTranslation();
  const running = subagents.filter(isAgentRunning).length;
  return (
    <Section label={t("projectPage.subagents")} count={running} testID="project-page-subagents">
      {subagents.length === 0 ? (
        <Text style={styles.muted}>{t("projectPage.noSubagents")}</Text>
      ) : (
        subagents.map((agent) => <SubagentRow key={agent.key} agent={agent} />)
      )}
    </Section>
  );
}

function SubagentRow({ agent }: { agent: ProjectPageAgent }): ReactElement {
  const { t } = useTranslation();
  const handleOpen = useCallback(() => openAgentChat(agent), [agent]);
  const meta = isAgentRunning(agent)
    ? t("projectPage.running")
    : t("projectPage.idleSince", { time: formatCompactTimeAgo(agent.lastActivityAt) });
  return (
    <PressHighlight
      accessibilityRole="button"
      onPress={handleOpen}
      style={styles.listRow}
      highlightStyle={styles.listRowPressed}
      testID={`project-page-subagent-${agent.agentId}`}
    >
      <AgentStatusDot
        status={agent.status}
        requiresAttention={agent.requiresAttention}
        attentionReason={agent.attentionReason}
        showInactive
      />
      <Text style={styles.rowTitle} numberOfLines={1}>
        {agent.title}
      </Text>
      <Text style={styles.rowMeta}>{meta}</Text>
    </PressHighlight>
  );
}

function PullRequestsSection({ host }: { host: ProjectPageHost | null }): ReactElement {
  const { t } = useTranslation();
  const { data, isLoading, error } = useProjectPullRequests(host);
  const items = data?.items ?? [];
  let body: ReactNode;
  if (isLoading) {
    body = <Text style={styles.muted}>{t("projectPage.loading")}</Text>;
  } else if (error || data?.error || (data && data.authState !== "authenticated")) {
    body = <Text style={styles.muted}>{t("projectPage.prsUnavailable")}</Text>;
  } else if (items.length === 0) {
    body = <Text style={styles.muted}>{t("projectPage.noPrs")}</Text>;
  } else {
    body = items.map((item) => <PullRequestRow key={item.url} item={item} />);
  }
  return (
    <Section label={t("projectPage.prs")} count={items.length} testID="project-page-prs">
      {body}
    </Section>
  );
}

function PullRequestRow({
  item,
}: {
  item: { number: number; title: string; url: string; updatedAt?: string };
}): ReactElement {
  const handleOpen = useCallback(() => {
    void openExternalUrl(item.url);
  }, [item.url]);
  return (
    <PressHighlight
      accessibilityRole="link"
      onPress={handleOpen}
      style={styles.listRow}
      highlightStyle={styles.listRowPressed}
      testID={`project-page-pr-${item.number}`}
    >
      <Text style={styles.rowTitle} numberOfLines={1}>
        {`#${item.number} ${item.title}`}
      </Text>
      {item.updatedAt ? (
        <Text style={styles.rowMeta}>{formatCompactTimeAgo(new Date(item.updatedAt))}</Text>
      ) : null}
    </PressHighlight>
  );
}

function FilesSection({
  host,
  projectName,
  managers,
  workspaceId,
}: {
  host: ProjectPageHost | null;
  projectName: string;
  managers: readonly ProjectPageAgent[];
  workspaceId: string | null;
}): ReactElement {
  const { t } = useTranslation();
  const [showAll, setShowAll] = useState(false);
  const briefLabels = useMemo(
    () => [...new Set(managers.flatMap((manager) => manager.briefLabel ?? []))],
    [managers],
  );
  const { files, loading } = useProjectFiles({ host, projectName, briefLabels });
  const shown = showAll ? files : files.slice(0, FILES_SHOWN);
  const handleShowAll = useCallback(() => setShowAll(true), []);
  let body: ReactNode;
  if (files.length === 0) {
    body = (
      <Text style={styles.muted}>
        {loading ? t("projectPage.loading") : t("projectPage.noFiles")}
      </Text>
    );
  } else {
    body = (
      <>
        {shown.map((file) => (
          <FileRow
            key={file.path}
            file={file}
            serverId={host?.serverId ?? null}
            workspaceId={workspaceId}
          />
        ))}
        {files.length > shown.length ? (
          <Button variant="ghost" size="sm" onPress={handleShowAll} testID="project-page-files-all">
            {t("projectPage.showAllFiles", { count: files.length })}
          </Button>
        ) : null}
      </>
    );
  }
  return (
    <Section label={t("projectPage.files")} testID="project-page-files">
      {body}
    </Section>
  );
}

function FileRow({
  file,
  serverId,
  workspaceId,
}: {
  file: ProjectFile;
  serverId: string | null;
  workspaceId: string | null;
}): ReactElement {
  const { t } = useTranslation();
  const handleOpen = useCallback(() => {
    if (!serverId || !workspaceId) return;
    navigateToWorkspace({
      serverId,
      workspaceId,
      target: { kind: "file", path: file.path },
    });
  }, [file.path, serverId, workspaceId]);
  return (
    <PressHighlight
      accessibilityRole="button"
      disabled={!serverId || !workspaceId}
      onPress={handleOpen}
      style={styles.listRow}
      highlightStyle={styles.listRowPressed}
      testID={`project-page-file-${file.name}`}
    >
      <View style={styles.tag}>
        <Text style={styles.tagText}>
          {file.tag === "brief" ? t("projectPage.tagBrief") : t("projectPage.tagDecisions")}
        </Text>
      </View>
      <Text style={styles.rowTitle} numberOfLines={1}>
        {file.name}
      </Text>
      <Text style={styles.rowMeta}>{formatCompactTimeAgo(file.modifiedAt)}</Text>
    </PressHighlight>
  );
}

const styles = StyleSheet.create((theme) => ({
  container: {
    flex: 1,
    backgroundColor: theme.colors.canvas,
  },
  scroll: {
    flex: 1,
    minHeight: 0,
  },
  scrollContent: {
    width: "100%",
    maxWidth: 760,
    alignSelf: "center",
    gap: theme.spacing[3],
    paddingHorizontal: { xs: theme.spacing[3], md: theme.spacing[6] },
    paddingTop: theme.spacing[4],
    paddingBottom: theme.spacing[6],
  },
  empty: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.base,
    textAlign: "center",
    paddingTop: theme.spacing[8],
  },
  section: {
    gap: theme.spacing[2],
    padding: theme.spacing[3],
    borderRadius: theme.borderRadius.lg,
    borderWidth: 1,
    borderColor: theme.colors.border,
    backgroundColor: theme.colors.surface1,
  },
  sectionLabelRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[2],
  },
  sectionLabel: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
    fontWeight: theme.fontWeight.medium,
  },
  countPill: {
    minWidth: 20,
    paddingHorizontal: theme.spacing[1],
    borderRadius: theme.borderRadius.full,
    backgroundColor: theme.colors.surface3,
    alignItems: "center",
  },
  countText: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.sm,
  },
  managerRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[3],
    minHeight: 40,
  },
  managerText: {
    flex: 1,
    minWidth: 0,
  },
  managerTitle: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.base,
    fontWeight: theme.fontWeight.medium,
  },
  inlineRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[1],
  },
  iconText: {
    fontSize: theme.fontSize.sm,
    fontWeight: theme.fontWeight.medium,
  },
  earlierList: {
    gap: theme.spacing[1],
  },
  linkText: {
    flex: 1,
    minWidth: 0,
    color: theme.colors.accent,
    fontSize: theme.fontSize.sm,
  },
  muted: {
    flexShrink: 1,
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
  },
  body: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.base,
  },
  strong: {
    fontWeight: theme.fontWeight.medium,
  },
  waitingChat: {
    gap: theme.spacing[2],
  },
  sendRow: {
    flexDirection: "row",
    justifyContent: "flex-end",
  },
  listRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[2],
    minHeight: 36,
    paddingHorizontal: theme.spacing[2],
    marginHorizontal: -theme.spacing[2],
    borderRadius: theme.borderRadius.md,
  },
  listRowPressed: {
    backgroundColor: theme.colors.surface2,
  },
  rowTitle: {
    flex: 1,
    minWidth: 0,
    color: theme.colors.foreground,
    fontSize: theme.fontSize.base,
  },
  rowMeta: {
    flexShrink: 0,
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
  },
  tag: {
    paddingHorizontal: theme.spacing[1],
    borderRadius: theme.borderRadius.sm,
    backgroundColor: theme.colors.surface2,
  },
  tagText: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
  },
}));
