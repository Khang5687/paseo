import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactElement,
  type ReactNode,
  type RefObject,
} from "react";
import {
  ScrollView,
  Text,
  View,
  type LayoutChangeEvent,
  type StyleProp,
  type ViewStyle,
} from "react-native";
import { useIsFocused } from "expo-router/react-navigation";
import { router, type Href } from "expo-router";
import { ScopedTheme, StyleSheet } from "react-native-unistyles";
import { useTranslation } from "react-i18next";
import { PermissionRequestCard } from "@/agent-stream/view";
import { useAndroidBack } from "@/components/picture-stage";
import { useRegisterAppShellToastChrome } from "@/components/toast-host";
import { PressHighlight } from "@/components/ui/press-highlight";
import {
  compactHeaderInnerHeight,
  HEADER_INNER_HEIGHT,
  HEADER_TOP_PADDING_MOBILE,
  useIsCompactFormFactor,
} from "@/constants/layout";
import { useAppSettings } from "@/hooks/use-settings";
import { useSidebarWorkspacesList } from "@/hooks/use-sidebar-workspaces-list";
import type { AnswerFor, NeedsYouChat } from "@/needs-you/model";
import { useAnswerFor } from "@/needs-you/send-every-chat";
import { useNeedsYouChats, useOwnerTodos } from "@/needs-you/use-needs-you";
import { isQuestionAnswered } from "@/questions/answer-message";
import { saveQuestionAnswer } from "@/questions/answer-store";
import { KeyboardRoom } from "@/keyboard/shift";
import { hostSupportsFeature } from "@/runtime/host-features";
import { useHostRuntimeClient, useHosts } from "@/runtime/host-runtime";
import { useViewportSnapshot } from "@/shell-layout/viewport-context";
import { useLastWorkspaceSelection } from "@/stores/navigation-active-workspace-store";
import { useSessionStore } from "@/stores/session-store";
import { buildHostRootRoute, buildNewWorkspaceRoute } from "@/utils/host-routes";
import { AlertEdge, useBoardAlert, WashLayer } from "./alert-view";
import {
  afterTyping,
  AnswerScrollView,
  AnswerTypingArea,
  useTypedCardInView,
  useTypingInLittleRoom,
} from "./answer-typing";
import { BOARD } from "./board-colors";
import { useBoardSend } from "./board-send";
import type { CatchUpCounts, CatchUpKind } from "./catch-up";
import { CatchUpLine } from "./catch-up-line";
import { BoardChatPhone, BoardChatSplit, SheetQuestion } from "./chat-layout";
import type { BoardChatTarget } from "./chat-side";
import { releaseBoardAudio, setBoardFeedbackSettings } from "./feedback";
import { SegmentGauge, useBoardGauges } from "./gauge";
import type { BoardGauge } from "./gauges";
import { describeHeldChat, heldLine, HeldView, type HeldChat } from "./held-view";
import { HoldKey, Key } from "./keycap";
import {
  allChatsAnswered,
  countReadyToSend,
  hideSentQuestions,
  findSendFailure,
  isChatFullyAnswered,
  listBoardQuestions,
  listPicksToTake,
  listWorkingChats,
  nextChatKey,
  type BoardQuestion,
  type BoardQueue,
  type PickToTake,
  type WorkingChat,
} from "./model";
import { openFullChat } from "./open";
import { Annunciator, ElapsedReadout, Engraved, HostChip, Lamp, Panel, Readout } from "./parts";
import {
  closeBoardChat,
  focusBoardChat,
  leaveBoardFor,
  openFocusedChat,
  releaseBoardChat,
  setBoardSent,
  setBoardView,
  setQuestionUp,
  showRound,
  useBoardPlace,
  type BoardReply,
  type BoardView,
} from "./place-store";
import { findProjectViewKey, groupProjectChats } from "./projects";
import { ProjectView } from "./project-view";
import { BoardQuestionCard } from "./question-card";
import type { ReadyChat } from "./ready";
import { ReadyView, useReadyChats } from "./ready-view";
import { ReviewView } from "./review-view";
import { listReviewGroups } from "./review";
import {
  ScriptJobReadout,
  ScriptLogView,
  useRunningScriptJobs,
  type BoardScriptJob,
} from "./script-jobs";
import { BoardSettingsPanel } from "./settings-panel";
import { useAskRoom, type AskRoomRefs } from "./scene/ask-room";
import { StreetStack } from "./scene/street-stack";
import { TodoBlock, TodoRunView, type TodoRunFocus } from "./todo-block";
import { bigRunCommands, buildBoardTodos, type BigRun, type BoardTodo } from "./todos";
import { describeAsk, describeQuestionBar } from "./question-bar";
import { SendFailureNote } from "./send-failure-note";
import { useBoardChats } from "./use-board-chats";
import { useBoardRound, waitingChatTarget } from "./use-board-round";
import { MINUTE_MS, useBoardKeepAwake, useNow } from "./use-now";
import { BoardMarkUpPad } from "./markup-pad";
import { BigViewHead, KeptScrollView, ProjectLink, ProjectLinksContext } from "./view-parts";

// The control board (docs/control-board.md): a full-screen cockpit for the iPad and the phone.
// The big area answers one waiting chat at a time; the rail shows what else waits and what runs;
// one SEND answers every chat. It reads and writes what Needs you does.

/** `low`: a phone on its side, where the board is one page over the strip of keys. */
type BoardMode = "wide" | "tall" | "phone" | "low";
/** The least height that shows a question beside the side lists. */
const LOW_BOARD_HEIGHT = 500;

export function BoardScreen(): ReactElement | null {
  // Stack screens stay mounted under the next one; the board's timers, keep-awake and session
  // reads stop while it is hidden.
  const isFocused = useIsFocused();
  return isFocused ? <BoardContent /> : null;
}

function useHostLabels(): ReadonlyMap<string, string> {
  const hosts = useHosts();
  return useMemo(() => new Map(hosts.map((host) => [host.serverId, host.label])), [hosts]);
}

function useWorkingChats(): WorkingChat[] {
  const sessions = useSessionStore((state) => state.sessions);
  return useMemo(() => listWorkingChats(sessions), [sessions]);
}

function resolveBoardMode({
  width,
  height,
  isCompact,
  isPage,
}: {
  width: number;
  height: number;
  isCompact: boolean;
  isPage: boolean;
}): BoardMode {
  if (isPage && width > height && height < LOW_BOARD_HEIGHT) return "low";
  if (isCompact) return "phone";
  return height > width ? "tall" : "wide";
}

function todoBlockStyle(mode: BoardMode): StyleProp<ViewStyle> {
  if (mode === "wide") return styles.railBlockWide;
  if (mode === "tall") return styles.todosTall;
  return null;
}

function railBlockStyle(mode: BoardMode): StyleProp<ViewStyle> {
  if (mode === "wide") return styles.railBlockWide;
  if (mode === "tall") return styles.railBlockTall;
  return null;
}

/** Lists the hosts whose chats take to-do run reports, as one string so a store change of anything
 *  else does not re-render the board. */
function selectHostsRunningTodoCommands(state: ReturnType<typeof useSessionStore.getState>) {
  return Object.entries(state.sessions)
    .filter(([, session]) => hostSupportsFeature(session?.serverInfo, "ownerTodoCommands"))
    .map(([serverId]) => serverId)
    .join("\n");
}

/**
 * Keeps app toasts clear of the wait timer and SEND (docs/control-board.md). Toasts sit at the top
 * of the screen; with a chat in the big area they drop to just under its head, where the timer
 * is. SEND sits at the bottom, out of their way on every layout.
 */
function useBoardToastClearance(headBottom: number | null, insetTop: number): void {
  const isCompact = useIsCompactFormFactor();
  const { fontScale } = useViewportSnapshot();
  const toastTop =
    insetTop +
    (isCompact
      ? HEADER_TOP_PADDING_MOBILE + compactHeaderInnerHeight(fontScale)
      : HEADER_INNER_HEIGHT);
  const chrome = useMemo(
    () => ({
      topExtra: headBottom === null ? 0 : Math.max(1, Math.ceil(headBottom - toastTop)),
      left: 0,
      right: 0,
    }),
    [headBottom, toastTop],
  );
  useRegisterAppShellToastChrome(headBottom !== null, chrome);
}

const ALL_HOSTS: readonly string[] = [];

function useBoardTodos(): BoardTodo[] {
  const ownerTodos = useOwnerTodos();
  const runningHostsKey = useSessionStore(selectHostsRunningTodoCommands);
  return useMemo(() => {
    const runningHosts = new Set(runningHostsKey.split("\n"));
    return buildBoardTodos(ownerTodos, (serverId) => runningHosts.has(serverId));
  }, [ownerTodos, runningHostsKey]);
}

function useBoardReplies(): BoardReply[] {
  const replies = useBoardPlace((state) => state.replies);
  return useMemo(() => Object.values(replies), [replies]);
}

/** The board's projects, as the sidebar groups them, and how a chat finds its project. */
function useBoardProjects() {
  const { projects, isInitialLoad } = useSidebarWorkspacesList({ hostFilters: ALL_HOSTS });
  const viewKeyFor = useCallback(
    (place: { serverId: string; projectId: string | null }) => findProjectViewKey(projects, place),
    [projects],
  );
  return { projects, isInitialLoad, viewKeyFor };
}

/** The to-do run the big area shows, following the live row; null when its view is not open. */
function findTodoRun(view: BoardView, todos: readonly BoardTodo[]) {
  if (view.kind !== "todo") return null;
  const todo = todos.find(
    (entry) =>
      entry.row.key === view.key &&
      entry.commands.some((command) => command.command.label === view.label),
  );
  return todo ? { todo, label: view.label } : null;
}

function openCatchUp(kind: CatchUpKind): void {
  if (kind === "waiting") showRound();
  else afterTyping(() => setBoardView({ kind: "ready", filter: kind }));
}

function openReady(): void {
  afterTyping(() => setBoardView({ kind: "ready", filter: "all" }));
}

function openReview(): void {
  afterTyping(() => setBoardView({ kind: "review" }));
}

function openScriptLog(key: string): void {
  afterTyping(() => setBoardView({ kind: "script", key }));
}

/** Shows the chat in focus beside its question. */
function openRoundChat(chat: NeedsYouChat): void {
  const target = waitingChatTarget(chat);
  if (target) openFocusedChat(target);
  else openFullChat(chat);
}

/** A SEND that answered everything the open chat asked takes both sides to the next chat. */
function moveOnFromAnswered(chats: readonly NeedsYouChat[], sent: ReadonlySet<string>): void {
  const shownKey = useBoardPlace.getState().chatShown?.key;
  const waits = (list: readonly NeedsYouChat[]) => list.some((chat) => chat.key === shownKey);
  if (waits(chats) && !waits(hideSentQuestions(chats, sent))) releaseBoardChat();
}

/** Android's Back lowers the phone's question, then closes the chat, before it leaves the board. */
function stepBackFromChat(): void {
  if (useBoardPlace.getState().questionUp) setQuestionUp(false);
  else closeBoardChat();
}

function runTodo(focus: TodoRunFocus): void {
  afterTyping(() => setBoardView({ kind: "todo", key: focus.key, label: focus.label }));
}

function BoardContent(): ReactElement {
  const { t } = useTranslation();
  const { settings } = useAppSettings();
  const boardSettings = settings.controlBoard;
  useBoardKeepAwake(settings.startInBoard);
  useEffect(() => setBoardFeedbackSettings(boardSettings), [boardSettings]);
  useEffect(() => releaseBoardAudio, []);
  useEffect(() => leaveBoardFor(null), []);
  const viewport = useViewportSnapshot();
  const isCompact = useIsCompactFormFactor();
  const insets = viewport.safeArea;

  const waiting = useNeedsYouChats();
  const { alert, flashing, onTouch } = useBoardAlert(waiting, boardSettings.settleMs);
  const chats = useBoardChats();
  const view = useBoardPlace((state) => state.view);
  const round = useBoardRound(chats);
  const { queue } = round;
  const { side } = round;
  // A chat beside the question, and the Mark up pad, take the whole height by themselves.
  const isPage = side === null && view.kind !== "markup";
  const mode = resolveBoardMode({ ...viewport, isCompact, isPage });
  useAndroidBack(side !== null, stepBackFromChat);
  const answerFor = useAnswerFor();
  const replies = useBoardReplies();
  const ready = useMemo(
    () => countReadyToSend(chats, answerFor, replies),
    [answerFor, chats, replies],
  );
  const { sending, send } = useBoardSend(answerFor);
  const sendFailures = useBoardPlace((state) => state.sendFailures);
  const working = useWorkingChats();
  const readyChats = useReadyChats();
  const hostLabels = useHostLabels();
  const hosts = useHosts();
  const lastSelection = useLastWorkspaceSelection();
  const { gauges, readers: gaugeReaders } = useBoardGauges(mode === "phone" ? 2 : 4);
  const { jobs, readers: jobReaders } = useRunningScriptJobs();
  const projects = useBoardProjects();
  const todos = useBoardTodos();
  const todoRun = useMemo(() => findTodoRun(view, todos), [todos, view]);
  // A to-do a clean run ticked off leaves the list: the big area goes back to the round.
  useEffect(() => {
    if (view.kind === "todo" && !todoRun) showRound();
  }, [todoRun, view.kind]);
  const catchUp = useMemo(
    () => ({
      waiting: chats.length,
      finished: readyChats.filter((chat) => chat.kind === "finished").length,
      failed: readyChats.filter((chat) => chat.kind === "failed").length,
    }),
    [chats.length, readyChats],
  );

  const scrollRef = useRef<ScrollView>(null);
  // A new view in the big area starts at its top, and so does another chat he picked: on the phone
  // the big area is the page's top, out of sight from the Next up row he tapped.
  const focusKey = useBoardPlace((state) => state.focusKey);
  const shown = useRef({ view, focusKey });
  useEffect(() => {
    if (shown.current.view === view && shown.current.focusKey === focusKey) return;
    shown.current = { view, focusKey };
    scrollRef.current?.scrollTo({ y: 0, animated: true });
  }, [focusKey, view]);

  const [headBottom, setHeadBottom] = useState<number | null>(null);
  // Measured in the window: add the scroll, so the toast clears the head where it sits unscrolled.
  const handleHeadBottom = useCallback(
    (bottom: number | null) =>
      setHeadBottom(
        bottom === null ? null : bottom + (useBoardPlace.getState().scroll[PAGE_SCROLL] ?? 0),
      ),
    [],
  );
  useBoardToastClearance(headBottom, insets.top);
  const [stripHeight, setStripHeight] = useState(0);
  const handleStripLayout = useCallback(
    (event: LayoutChangeEvent) => setStripHeight(event.nativeEvent.layout.height),
    [],
  );

  const [settingsOpen, setSettingsOpen] = useState(false);
  const openSettings = useCallback(() => setSettingsOpen(true), []);
  const closeSettings = useCallback(() => setSettingsOpen(false), []);
  const handleNewChat = useCallback(() => router.push(buildNewWorkspaceRoute()), []);
  // A touch anywhere ends the alert; the board never claims the touch.
  const handleTouchCapture = useCallback(() => {
    onTouch();
    return false;
  }, [onTouch]);

  const sendAndHide = useCallback(async () => {
    const result = await send(chats, replies);
    if (result.sentQuestions.length > 0) {
      const sent = new Set([...useBoardPlace.getState().sent, ...result.sentQuestions]);
      setBoardSent(sent);
      moveOnFromAnswered(chats, sent);
    }
    if (useBoardPlace.getState().view.kind === "review") showRound();
  }, [chats, replies, send]);
  const handleSend = useCallback(() => afterTyping(() => void sendAndHide()), [sendAndHide]);
  const handleBack = useCallback(() => {
    if (router.canGoBack()) {
      router.back();
      return;
    }
    // Opened straight from startup: go where the app would have opened.
    const serverId = lastSelection?.serverId ?? hosts[0]?.serverId;
    if (serverId) router.replace(buildHostRootRoute(serverId) as Href);
  }, [hosts, lastSelection?.serverId]);

  const phone = mode === "phone";
  const low = mode === "low";
  /** The board's parts are one page that scrolls; else each part scrolls by itself. */
  const onePage = phone || low;
  // The street (docs/control-board.md, "The street") sits over the board's own parts.
  const streetSource = useMemo(
    () => ({
      projects: projects.projects,
      loading: projects.isInitialLoad,
      waiting: chats,
      working,
      ready: readyChats,
      gauges,
    }),
    [chats, gauges, projects.isInitialLoad, projects.projects, readyChats, working],
  );
  const underStreet = (parts: ReactElement) => (
    <StreetStack
      source={streetSource}
      phone={phone}
      covered={settingsOpen}
      busy={ready.answers > 0 || side !== null || view.kind === "markup"}
      waiting={chats.length > 0}
      layout={`${mode} ${Math.round(viewport.width)}x${Math.round(viewport.height)}`}
      below={phone ? PHONE_BAR + insets.bottom : 0}
    >
      {parts}
    </StreetStack>
  );
  const held = describeHeldChat(side?.key, readyChats, working);
  const big = (
    <BigArea
      mode={mode}
      view={view}
      chats={chats}
      queue={queue}
      side={side}
      held={held}
      answerFor={answerFor}
      hostLabels={hostLabels}
      onHeadBottom={handleHeadBottom}
      gauges={gauges}
      jobs={jobs}
      todos={todos}
      todoRun={todoRun}
      replies={replies}
      readyChats={readyChats}
      working={working}
      projects={projects}
      catchUp={catchUp}
    />
  );
  const counts = (
    <CountsPanel
      needYou={chats.length}
      working={working.length}
      ready={readyChats.length}
      catchUp={catchUp}
      flashing={flashing}
    />
  );
  const todoBlock = (
    <TodoBlock
      todos={todos}
      hostLabels={hostLabels}
      onRun={runTodo}
      scrolls={!onePage}
      style={todoBlockStyle(mode)}
    />
  );
  const nextUp = (
    <NextUpBlock
      chats={queue.nextUp}
      answerFor={answerFor}
      hostLabels={hostLabels}
      style={railBlockStyle(mode)}
      scrolls={!onePage}
    />
  );
  const running = (
    <RunningBlock
      chats={working}
      hostLabels={hostLabels}
      style={railBlockStyle(mode)}
      scrolls={!onePage}
    />
  );
  const sendKey = (
    <SendKey
      answers={ready.answers}
      chats={ready.chats}
      projects={ready.projects}
      sending={sending}
      onPress={handleSend}
      phone={phone}
      low={low}
    />
  );
  const newChatKey = (
    <Key label={t("board.newChat")} small={low} onPress={handleNewChat} testID="board-new-chat" />
  );
  const settingsKey = (
    <Key
      label={t("board.settings")}
      small
      tone="dark"
      onPress={openSettings}
      testID="board-settings-key"
    />
  );
  const overlays = (
    <>
      {gaugeReaders}
      {jobReaders}
      {alert.phase === "edge" ? <AlertEdge phone={phone} /> : null}
      {settingsOpen ? (
        <BoardSettingsPanel phone={phone} bottomInset={insets.bottom} onClose={closeSettings} />
      ) : null}
    </>
  );
  const washing = alert.phase === "wash";
  // Idle, the big area shows the limits and the script sized up under the clock, so the strip
  // leaves them out.
  const bigIdle = round.idle;

  const stripGauges = bigIdle ? NO_GAUGES : gauges;
  const stripJobs = bigIdle ? NO_JOBS : jobs;
  const pageOf = (
    contentStyle: StyleProp<ViewStyle>,
    keyboard: { below: number; covered: number },
  ) => (
    <BoardPage scrollRef={scrollRef} contentStyle={contentStyle} {...keyboard}>
      {big}
      {counts}
      <PageInfo gauges={stripGauges} jobs={stripJobs} />
      {todoBlock}
      {nextUp}
      {running}
    </BoardPage>
  );

  let layout: ReactElement;
  if (phone && side) {
    layout = (
      <View
        style={styles.root}
        testID="board-screen"
        onStartShouldSetResponderCapture={handleTouchCapture}
      >
        <WashLayer on={washing} />
        <BoardChatPhone
          target={side}
          onHeadBottom={setHeadBottom}
          {...describeQuestionBar({
            focus: queue.focus,
            held: t(heldLine(held)),
            notSent: queue.focus !== null && findSendFailure(sendFailures, queue.focus) !== null,
            answerFor,
            t,
          })}
          topInset={insets.top}
          bottomInset={insets.bottom}
        >
          <SheetQuestion bottomInset={insets.bottom}>
            {big}
            <Panel style={[styles.sheetBar, { paddingBottom: 8 + insets.bottom }]}>
              {newChatKey}
              {sendKey}
            </Panel>
          </SheetQuestion>
        </BoardChatPhone>
        {overlays}
      </View>
    );
  } else if (phone) {
    layout = (
      <View
        style={styles.root}
        testID="board-screen"
        onStartShouldSetResponderCapture={handleTouchCapture}
      >
        <WashLayer on={washing} />
        <View style={[styles.topBar, { paddingTop: 6 + insets.top }]}>
          <WashLayer on={washing} testID={null} />
          <Key label={t("board.back")} small onPress={handleBack} testID="board-back" />
          <Text style={styles.topTitle}>{t("board.title")}</Text>
          {settingsKey}
          <ClockReadout style={styles.topClock} />
        </View>
        {underStreet(
          pageOf([styles.phoneContent, { paddingBottom: 96 + insets.bottom }], {
            below: 0,
            covered: insets.bottom,
          }),
        )}
        <Panel style={[styles.bottomBar, { paddingBottom: 8 + insets.bottom }]}>
          {newChatKey}
          {sendKey}
        </Panel>
        {overlays}
      </View>
    );
  } else {
    const padding = {
      paddingTop: (low ? 6 : 12) + insets.top,
      paddingBottom: (low ? LOW_BOTTOM : BOARD_BOTTOM) + insets.bottom,
      paddingLeft: 14 + insets.left,
      paddingRight: 14 + insets.right,
    };
    const strip = (
      <BoardStrip
        tall={mode === "tall"}
        low={low}
        gauges={stripGauges}
        jobs={stripJobs}
        onBack={handleBack}
      >
        {settingsKey}
        {newChatKey}
        {sendKey}
      </BoardStrip>
    );
    let main: ReactElement;
    if (low) {
      main = pageOf(styles.lowContent, {
        below: stripHeight + LOW_GAP + LOW_BOTTOM,
        covered: 0,
      });
    } else if (side) {
      main = (
        <>
          <FoldedCounts catchUp={catchUp} working={working.length} />
          <BoardChatSplit
            tall={mode === "tall"}
            questionHasHead={queue.focus !== null}
            target={side}
            onHeadBottom={setHeadBottom}
            belowHeight={stripHeight + BOARD_GAP + BOARD_BOTTOM}
          >
            {big}
          </BoardChatSplit>
        </>
      );
    } else if (mode === "tall") {
      main = (
        <>
          {big}
          {counts}
          {todoBlock}
          <View style={styles.tallRail}>
            {nextUp}
            {running}
          </View>
        </>
      );
    } else {
      main = (
        <View style={styles.wideRow}>
          <View style={styles.wideMain}>{big}</View>
          <View style={styles.wideRail}>
            {counts}
            {todoBlock}
            {nextUp}
            {running}
          </View>
        </View>
      );
    }
    layout = (
      <View
        style={[styles.root, low ? styles.lowGap : styles.boardGap, padding]}
        testID="board-screen"
        onStartShouldSetResponderCapture={handleTouchCapture}
      >
        <WashLayer on={washing} />
        {underStreet(main)}
        <View onLayout={handleStripLayout}>{strip}</View>
        {overlays}
      </View>
    );
  }
  return (
    <ProjectLinksContext.Provider value={projects.viewKeyFor}>
      {layout}
    </ProjectLinksContext.Provider>
  );
}

const PAGE_SCROLL = "page";
/** The keys that sit over the bottom of the phone's board. */
const PHONE_BAR = 76;
const BOARD_GAP = 12;
const BOARD_BOTTOM = 10;
const LOW_GAP = 6;
const LOW_BOTTOM = 4;
// With the chat on top, its head is the one toasts have to clear.
const ignoreHeadBottom = () => {};
const NO_GAUGES: readonly BoardGauge[] = [];
const NO_JOBS: readonly BoardScriptJob[] = [];

interface BoardPageProps {
  scrollRef: RefObject<ScrollView | null>;
  contentStyle: StyleProp<ViewStyle>;
  /** From the page's bottom to the bottom safe area: keys the keyboard covers first. */
  below: number;
  /** The page's own foot in the bottom safe area, which stays under the keyboard. */
  covered: number;
  children: ReactNode;
}

/** The board as one page: it ends at the keyboard and brings the card typed in into view. */
function BoardPage({ below, ...page }: BoardPageProps): ReactElement {
  return (
    <AnswerTypingArea below={below}>
      <View style={styles.flex}>
        <PageScroll {...page} />
        <KeyboardRoom below={below} />
      </View>
    </AnswerTypingArea>
  );
}

function PageScroll({
  scrollRef,
  contentStyle,
  covered,
  children,
}: Omit<BoardPageProps, "below">): ReactElement {
  const { contentRef, onLayout, onContentLayout } = useTypedCardInView(scrollRef, covered);
  return (
    <KeptScrollView
      area={PAGE_SCROLL}
      scrollRef={scrollRef}
      style={styles.flex}
      onLayout={onLayout}
    >
      <View ref={contentRef} onLayout={onContentLayout} style={contentStyle} collapsable={false}>
        {children}
      </View>
    </KeptScrollView>
  );
}

/** On a one-page board the gauges and the running script are a panel of their own. */
function PageInfo({
  gauges,
  jobs,
}: {
  gauges: readonly BoardGauge[];
  jobs: readonly BoardScriptJob[];
}): ReactElement | null {
  if (gauges.length === 0 && jobs.length === 0) return null;
  return (
    <Panel style={styles.stripPhone} testID="board-info">
      {gauges.map((gauge) => (
        <SegmentGauge key={gauge.key} gauge={gauge} />
      ))}
      <ScriptJobReadout jobs={jobs} onOpen={openScriptLog} />
    </Panel>
  );
}

/**
 * The tablet strip. Wide: one row. Tall has no room for that: the keys (children) share Back's
 * row and the gauges and script take a row under it. Low: a thin row of small keys, with the
 * gauges and script on the page.
 */
function BoardStrip({
  tall,
  low,
  gauges,
  jobs,
  onBack,
  children,
}: {
  tall: boolean;
  low: boolean;
  gauges: readonly BoardGauge[];
  jobs: readonly BoardScriptJob[];
  onBack: () => void;
  children: ReactNode;
}): ReactElement {
  const { t } = useTranslation();
  const hasInfo = !low && (gauges.length > 0 || jobs.length > 0);
  // The gauges two by two, then the running script, which shrinks to the room left.
  const info = hasInfo ? (
    <View style={[styles.stripInfo, tall ? null : styles.flex]}>
      {gauges.length > 0 ? (
        <View style={styles.stripGauges}>
          {gauges.map((gauge) => (
            <SegmentGauge key={gauge.key} gauge={gauge} />
          ))}
        </View>
      ) : null}
      <ScriptJobReadout jobs={jobs} onOpen={openScriptLog} />
    </View>
  ) : null;
  const head = (
    <>
      <Key label={t("board.back")} small={low} onPress={onBack} testID="board-back" />
      <View style={styles.stripTitle}>
        {low ? null : <Engraved>{t("board.title")}</Engraved>}
        <ClockReadout />
      </View>
    </>
  );
  const keys = <View style={styles.stripKeys}>{children}</View>;
  if (tall) {
    return (
      <Panel style={[styles.strip, styles.stripTall]} testID="board-strip">
        <View style={styles.stripRow}>
          {head}
          <View style={styles.flex} />
          {keys}
        </View>
        {info}
      </Panel>
    );
  }
  return (
    <Panel style={[styles.strip, low ? styles.stripLow : null]} testID="board-strip">
      {head}
      {info ?? <View style={styles.flex} />}
      {keys}
    </Panel>
  );
}

function sendStyle(phone: boolean, low: boolean): StyleProp<ViewStyle> {
  if (low) return styles.sendLow;
  return phone ? styles.sendPhone : styles.send;
}

/**
 * SEND and its legend: a lit window that says what goes ("5 answers / 3 projects"). The legend
 * is a key of its own: it opens the review of everything the SEND sends.
 */
function SendKey({
  answers,
  chats,
  projects,
  sending,
  onPress,
  phone,
  low,
}: {
  answers: number;
  chats: number;
  projects: number;
  sending: boolean;
  onPress: () => void;
  phone: boolean;
  low: boolean;
}): ReactElement {
  const { t } = useTranslation();
  const lit = answers > 0;
  return (
    <View style={[styles.sendGroup, phone ? styles.sendGroupPhone : null]}>
      {lit ? (
        <PressHighlight
          onPress={openReview}
          accessibilityRole="button"
          accessibilityLabel={t("board.reviewLabel", {
            answers: t("board.answersCount", { count: answers }),
            projects: t("board.projectsCount", { count: projects }),
          })}
          testID="board-send-review"
          style={[
            styles.sendLegend,
            phone || low ? styles.sendLegendPhone : null,
            low ? styles.sendLegendLow : null,
          ]}
          highlightStyle={styles.sendLegendPressed}
        >
          <Text style={styles.sendLegendText} numberOfLines={1}>
            {t("board.answersCount", { count: answers })}
          </Text>
          <Text style={styles.sendLegendText} numberOfLines={1}>
            {t("board.projectsCount", { count: projects })}
          </Text>
        </PressHighlight>
      ) : null}
      <Key
        label={t("board.send")}
        tone={lit ? "lit" : "dark"}
        lamp="off"
        disabled={!lit || sending}
        onPress={onPress}
        style={sendStyle(phone, low)}
        testID="board-send"
        accessibilityLabel={t("board.sendLabel", { answers, count: chats })}
      />
    </View>
  );
}

function ClockReadout({ style }: { style?: StyleProp<ViewStyle> }): ReactElement {
  const now = useNow(MINUTE_MS);
  const { i18n } = useTranslation();
  const time = new Date(now).toLocaleTimeString(i18n.language, {
    hour: "2-digit",
    minute: "2-digit",
  });
  return (
    <Readout style={style} testID="board-clock">
      {time}
    </Readout>
  );
}

function WaitTimer({
  since,
  seconds = true,
  large = false,
  tone = "ask",
}: {
  since: number | null;
  seconds?: boolean;
  large?: boolean;
  tone?: "ask" | "green";
}): ReactElement | null {
  if (since === null) return null;
  return (
    <ElapsedReadout
      since={since}
      seconds={seconds}
      tone={tone}
      textStyle={large ? styles.waitLarge : styles.waitSmall}
    />
  );
}

interface BigAreaProps {
  mode: BoardMode;
  view: BoardView;
  chats: readonly NeedsYouChat[];
  queue: BoardQueue;
  /** The chat shown beside the round; null while the chat side is closed. */
  side: BoardChatTarget | null;
  /** Where that chat stands once it no longer waits. */
  held: HeldChat;
  answerFor: AnswerFor;
  hostLabels: ReadonlyMap<string, string>;
  onHeadBottom: (bottom: number | null) => void;
  gauges: readonly BoardGauge[];
  jobs: readonly BoardScriptJob[];
  todos: readonly BoardTodo[];
  /** A to-do's run the owner opened: it takes the big area until it ends or he closes it. */
  todoRun: { todo: BoardTodo; label: string } | null;
  replies: readonly BoardReply[];
  readyChats: readonly ReadyChat[];
  working: readonly WorkingChat[];
  projects: ReturnType<typeof useBoardProjects>;
  catchUp: CatchUpCounts;
}

/** What the big area shows besides the round: a list, a project, a log or a run. */
function BigListView(props: BigAreaProps & { phone: boolean }): ReactElement | null {
  const { view, phone, hostLabels } = props;
  if (view.kind === "todo") {
    if (!props.todoRun) return null;
    const { todo, label } = props.todoRun;
    return (
      <TodoRunView
        todo={todo}
        label={label}
        hostLabel={hostLabels.get(todo.row.serverId) ?? todo.row.serverId}
        phone={phone}
        onClose={showRound}
      />
    );
  }
  if (view.kind === "review") return <ReviewBig {...props} />;
  if (view.kind === "ready") {
    return (
      <ReadyView
        chats={props.readyChats}
        filter={view.filter}
        hostLabels={hostLabels}
        phone={phone}
        onClose={showRound}
      />
    );
  }
  if (view.kind === "project") return <ProjectBig {...props} viewKey={view.viewKey} />;
  if (view.kind === "markup") return <BoardMarkUpPad pad={view.pad} phone={phone} />;
  if (view.kind === "script") {
    const job = props.jobs.find((entry) => entry.key === view.key);
    return job ? (
      <ScriptLogView job={job} phone={phone} onClose={showRound} />
    ) : (
      <EndedView phone={phone} />
    );
  }
  return null;
}

function ReviewBig({
  chats,
  answerFor,
  replies,
  phone,
}: BigAreaProps & { phone: boolean }): ReactElement {
  const groups = useMemo(
    () => listReviewGroups(chats, answerFor, replies),
    [answerFor, chats, replies],
  );
  return <ReviewView groups={groups} phone={phone} onClose={showRound} />;
}

function ProjectBig({
  viewKey,
  chats,
  working,
  readyChats,
  projects,
  hostLabels,
  phone,
}: BigAreaProps & { phone: boolean; viewKey: string }): ReactElement {
  const project = projects.projects.find((entry) => entry.viewKey === viewKey) ?? null;
  const groups = useMemo(
    () =>
      groupProjectChats(project ?? { viewKey, hosts: [] }, {
        needYou: chats,
        working,
        ready: readyChats,
      }),
    [chats, project, readyChats, viewKey, working],
  );
  if (!project && projects.isInitialLoad) return <View testID="board-project" />;
  return (
    <ProjectView
      project={project}
      groups={groups}
      hostLabels={hostLabels}
      phone={phone}
      onClose={showRound}
    />
  );
}

/** A script whose log was open has ended: it left the running list. */
function EndedView({ phone }: { phone: boolean }): ReactElement {
  const { t } = useTranslation();
  return (
    <View style={phone ? null : styles.flex} testID="board-script-log">
      <BigViewHead title={t("board.scriptLog")} onClose={showRound} />
      <Text style={[styles.notice, phone ? styles.noticePhone : null]}>
        {t("board.scriptEnded")}
      </Text>
    </View>
  );
}

function bigStyle(mode: BoardMode): StyleProp<ViewStyle> {
  if (mode === "low") return styles.bigLow;
  return mode === "phone" ? styles.bigPhone : styles.flex;
}

function BigArea(props: BigAreaProps): ReactElement {
  const { mode, view, queue, side, answerFor, hostLabels, chats } = props;
  // In a page the big area is as high as what it shows.
  const phone = mode === "phone" || mode === "low";
  const focus = queue.focus;
  let content: ReactElement | null = null;
  if (view.kind !== "round") content = <BigListView {...props} phone={phone} />;
  else if (focus)
    content = (
      <RoundView
        phone={phone}
        low={mode === "low"}
        chat={focus}
        chats={chats}
        answerFor={answerFor}
        todos={props.todos}
        hostLabel={hostLabels.get(focus.serverId) ?? focus.serverId}
        chatOpen={side !== null}
        onHeadBottom={side && mode !== "wide" ? ignoreHeadBottom : props.onHeadBottom}
      />
    );
  else if (side)
    content = (
      <HeldView
        target={side}
        chats={chats}
        held={props.held}
        answerFor={answerFor}
        hostLabel={hostLabels.get(side.serverId) ?? side.serverId}
        phone={phone}
      />
    );
  else
    content = (
      <IdleView phone={phone} gauges={props.gauges} jobs={props.jobs} catchUp={props.catchUp} />
    );
  return (
    <Panel style={[styles.big, bigStyle(mode)]} testID="board-big">
      {content}
    </Panel>
  );
}

function IdleView({
  phone,
  gauges,
  jobs,
  catchUp,
}: {
  phone: boolean;
  gauges: readonly BoardGauge[];
  jobs: readonly BoardScriptJob[];
  catchUp: CatchUpCounts;
}): ReactElement {
  const { i18n } = useTranslation();
  const date = new Date(useNow(MINUTE_MS));
  return (
    <View style={styles.idle} testID="board-idle">
      <View style={styles.idleClockRow}>
        <Readout textStyle={phone ? styles.idleClockPhone : styles.idleClock}>
          {date.toLocaleTimeString(i18n.language, { hour: "2-digit", minute: "2-digit" })}
        </Readout>
        <View style={styles.idleDate}>
          <Text style={[styles.idleDay, phone ? styles.idleDayPhone : null]}>
            {date.toLocaleDateString(i18n.language, { weekday: "long" })}
          </Text>
          <Text style={styles.idleDateText}>
            {date.toLocaleDateString(i18n.language, {
              day: "numeric",
              month: "long",
              year: "numeric",
            })}
          </Text>
        </View>
      </View>
      {gauges.length > 0 ? (
        <View style={styles.idleGauges} testID="board-idle-limits">
          {gauges.map((gauge) => (
            <SegmentGauge key={gauge.key} gauge={gauge} large={!phone} />
          ))}
        </View>
      ) : null}
      {jobs.length > 0 ? (
        <View style={styles.idleScript}>
          <ScriptJobReadout jobs={jobs} large={!phone} onOpen={openScriptLog} />
        </View>
      ) : null}
      <View style={styles.idleNote}>
        <CatchUpLine counts={catchUp} large={!phone} onOpen={openCatchUp} />
      </View>
    </View>
  );
}

/** The first thing in the round's body he can still answer with; null when nothing is left. */
function findFirstAsk(
  chat: NeedsYouChat,
  questions: readonly BoardQuestion[],
  bigRuns: readonly BigRun[],
  answerFor: AnswerFor,
): string | null {
  if (chat.permissions.length > 0) return chat.permissions[0].key;
  if (bigRuns.length > 0) return `${chat.key} runs`;
  if (questions.length === 0) return chat.waitingCommands.length > 0 ? null : `${chat.key} chat`;
  const open = questions.find(
    (entry) => !isQuestionAnswered(answerFor(chat.serverId, entry.agentId, entry.question)),
  );
  return open?.key ?? null;
}

function headStyle(phone: boolean, low: boolean): StyleProp<ViewStyle> {
  if (low) return styles.headLow;
  return phone ? styles.headPhone : null;
}

function headSideStyle(phone: boolean, low: boolean): StyleProp<ViewStyle> {
  if (low) return styles.headSideLow;
  return phone ? styles.headSidePhone : styles.headSide;
}

function RoundView({
  phone,
  low,
  chat,
  chats,
  answerFor,
  todos,
  hostLabel,
  chatOpen,
  onHeadBottom,
}: {
  phone: boolean;
  /** The head is one row, with Next chat in it, so the question starts right under it. */
  low: boolean;
  chat: NeedsYouChat;
  chats: readonly NeedsYouChat[];
  answerFor: AnswerFor;
  todos: readonly BoardTodo[];
  hostLabel: string;
  /** Its chat shows beside it, so it needs no key to open it. */
  chatOpen: boolean;
  onHeadBottom: (bottom: number | null) => void;
}): ReactElement {
  const { t } = useTranslation();
  const questions = useMemo(() => listBoardQuestions(chat), [chat]);
  const headRef = useRef<View>(null);
  const handleHeadLayout = useCallback(() => {
    headRef.current?.measureInWindow((_x, y, _width, height) => onHeadBottom(y + height));
  }, [onHeadBottom]);
  useEffect(() => () => onHeadBottom(null), [onHeadBottom]);
  const answeredCount = questions.filter((entry) =>
    isQuestionAnswered(answerFor(chat.serverId, entry.agentId, entry.question)),
  ).length;
  const handleOpenChat = useCallback(() => openRoundChat(chat), [chat]);
  const bigRuns = useMemo(() => bigRunCommands(chat, todos), [chat, todos]);
  const askKey = findFirstAsk(chat, questions, bigRuns, answerFor);
  const room = useAskRoom(askKey);
  const body = (
    <RoundBody
      room={room}
      askKey={askKey}
      phone={phone}
      low={low}
      chat={chat}
      questions={questions}
      answerFor={answerFor}
      bigRuns={bigRuns}
      onOpenChat={chatOpen ? null : handleOpenChat}
    />
  );
  // Beside or under its chat the keyboard leaves about 330 points: while he types they all go to
  // the card. The chat's own head still names it, and everything is back with the keyboard down.
  // The phone's question scrolls as one page, so nothing has to go there.
  const typingInLittleRoom = useTypingInLittleRoom();
  const onlyCards = !phone && typingInLittleRoom;

  return (
    <View style={phone ? null : styles.flex} testID={`board-chat-${chat.workspaceId}`}>
      {onlyCards ? null : (
        <View
          ref={headRef}
          onLayout={handleHeadLayout}
          style={[styles.head, headStyle(phone, low)]}
        >
          <View style={[styles.headText, low ? styles.headTextLow : null]}>
            <View style={[styles.crumb, low ? styles.crumbLow : null]}>
              <ProjectLink
                serverId={chat.serverId}
                projectId={chat.projectId}
                name={chat.projectName}
                textStyle={[styles.crumbText, phone ? styles.crumbTextPhone : null]}
                testID="board-crumb-project"
              />
              <Text
                style={[styles.crumbText, styles.crumbTitle, phone ? styles.crumbTextPhone : null]}
                numberOfLines={low ? 1 : undefined}
              >
                {chat.title}
              </Text>
              <HostChip label={hostLabel} />
            </View>
            {questions.length > 0 ? (
              <View style={styles.meta}>
                {low ? null : (
                  <Text style={styles.metaText}>
                    {t("board.questions", { count: questions.length })}
                    {answeredCount > 0 ? (
                      <Text style={styles.metaAnswered}>
                        {`  ·  ${t("board.answered", { count: answeredCount })}`}
                      </Text>
                    ) : null}
                  </Text>
                )}
                <QuestionLamps chat={chat} answerFor={answerFor} />
              </View>
            ) : null}
          </View>
          <View style={headSideStyle(phone, low)}>
            <View style={styles.waitBox}>
              {low ? null : <Engraved style={styles.waitLabel}>{t("board.waiting")}</Engraved>}
              <WaitTimer since={chat.waitingSince} large={!phone} />
            </View>
            {chatOpen ? null : (
              <Key
                label={t("board.openChat")}
                small
                onPress={handleOpenChat}
                testID="board-open-chat"
              />
            )}
            {low ? <NextChatKey chat={chat} chats={chats} answerFor={answerFor} small /> : null}
          </View>
        </View>
      )}
      {phone ? (
        <View style={styles.bodyPhone}>{body}</View>
      ) : (
        <View ref={room.view} onLayout={room.measure} style={styles.body} collapsable={false}>
          <AnswerScrollView style={styles.flex} contentContainerStyle={styles.bodyContent}>
            {body}
          </AnswerScrollView>
        </View>
      )}
      {onlyCards ? null : (
        <RoundFoot
          phone={phone}
          hasNext={!low}
          chat={chat}
          chats={chats}
          hasQuestions={questions.length > 0}
          answerFor={answerFor}
        />
      )}
    </View>
  );
}

/**
 * Takes the agent's pick on every listed question, keeping files already attached. The cards fold,
 * so an answer box with the cursor in it loses it first.
 */
function takePicks(picks: readonly PickToTake[]): void {
  afterTyping(() => {
    for (const { serverId, agentId, questionId, files } of picks) {
      saveQuestionAnswer({
        serverId,
        agentId,
        questionId,
        answer: { pick: true, text: "", files },
      });
    }
  });
}

/** The Run key, big, for a chat that waits only on a command; the run opens in the big area. */
function BigRunKey({ run }: { run: BigRun }): ReactElement {
  const { t } = useTranslation();
  const handlePress = useCallback(
    () => runTodo({ key: run.todo.row.key, label: run.label }),
    [run.label, run.todo.row.key],
  );
  return (
    <Key
      label={t(run.failed ? "board.runAgain" : "board.runCommand", { command: run.label })}
      tone="lit"
      onPress={handlePress}
      style={styles.bigRun}
      testID={`board-big-run-${run.label}`}
    />
  );
}

function RoundBody({
  room,
  askKey,
  phone,
  low,
  chat,
  questions,
  answerFor,
  bigRuns,
  onOpenChat,
}: {
  /** Tells the street how much of this has to show. */
  room: AskRoomRefs;
  /** `findFirstAsk`. */
  askKey: string | null;
  phone: boolean;
  low: boolean;
  chat: NeedsYouChat;
  questions: ReturnType<typeof listBoardQuestions>;
  answerFor: AnswerFor;
  bigRuns: readonly BigRun[];
  /** Null while the chat already shows beside the question. */
  onOpenChat: (() => void) | null;
}): ReactElement {
  const { t } = useTranslation();
  const client = useHostRuntimeClient(chat.serverId);
  const failure = useBoardPlace((state) => findSendFailure(state.sendFailures, chat));
  const hasCards = questions.length > 0 || chat.permissions.length > 0;
  const askRef = (key: string) => (key === askKey ? room.ask : null);
  return (
    <View ref={room.content} onLayout={room.measure} style={styles.cards} collapsable={false}>
      {failure ? (
        <SendFailureNote failure={failure} testID={`board-not-sent-${chat.workspaceId}`} />
      ) : null}
      {chat.permissions.map((permission) => (
        <View
          key={permission.key}
          ref={askRef(permission.key)}
          style={styles.permission}
          collapsable={false}
        >
          <Engraved>{t("board.permission")}</Engraved>
          {/* The shared permission card, in the dark theme so it sits on the board. */}
          <ScopedTheme name="dark">
            <PermissionRequestCard permission={permission} client={client} />
          </ScopedTheme>
        </View>
      ))}
      {chat.waitingCommands.length > 0 ? (
        <Text style={[styles.notice, phone ? styles.noticePhone : null]}>
          {t(bigRuns.length > 0 ? "board.commandsWaitingHere" : "needsYou.commandsWaiting", {
            commands: chat.waitingCommands.join(", "),
          })}
        </Text>
      ) : null}
      {bigRuns.length > 0 ? (
        <View
          ref={askRef(`${chat.key} runs`)}
          style={styles.bigRuns}
          testID="board-big-runs"
          collapsable={false}
        >
          {bigRuns.map((run) => (
            <BigRunKey key={run.label} run={run} />
          ))}
        </View>
      ) : null}
      {!hasCards && chat.waitingCommands.length === 0 ? (
        <View ref={askRef(`${chat.key} chat`)} style={styles.proseAsk} collapsable={false}>
          <Text style={[styles.notice, phone ? styles.noticePhone : null]}>
            {t(onOpenChat ? "needsYou.answerInChat" : "board.answerInThisChat")}
          </Text>
          {onOpenChat ? (
            <Key
              label={t("board.openChat")}
              tone="lit"
              onPress={onOpenChat}
              testID="board-open-chat-lit"
            />
          ) : null}
        </View>
      ) : null}
      {questions.map((entry) => (
        <View key={entry.key} ref={askRef(entry.key)} collapsable={false}>
          <BoardQuestionCard
            serverId={chat.serverId}
            agentId={entry.agentId}
            question={entry.question}
            answer={answerFor(chat.serverId, entry.agentId, entry.question)}
            low={low}
          />
        </View>
      ))}
    </View>
  );
}

/** The words beside Next chat: how many still wait on him, or that every chat is answered. */
function FootNote({
  phone,
  allAnswered,
  waitingCount,
}: {
  phone: boolean;
  allAnswered: boolean;
  waitingCount: number;
}): ReactElement {
  const { t } = useTranslation();
  if (allAnswered) {
    return (
      <Text
        style={[styles.othersLabel, styles.allAnswered, phone ? styles.allAnsweredPhone : null]}
        testID="board-all-answered"
      >
        {t("board.allAnsweredNote")}
      </Text>
    );
  }
  if (!phone && waitingCount > 0) {
    return (
      <Text style={styles.othersLabel}>{t("board.othersWaiting", { count: waitingCount })}</Text>
    );
  }
  return <View style={phone ? null : styles.flex} />;
}

/** Next chat skips chats he has fully answered; it never moves by itself. */
function NextChatKey({
  chat,
  chats,
  answerFor,
  small = false,
  style,
}: {
  chat: NeedsYouChat;
  chats: readonly NeedsYouChat[];
  answerFor: AnswerFor;
  small?: boolean;
  style?: StyleProp<ViewStyle>;
}): ReactElement {
  const { t } = useTranslation();
  const arrow = useMemo(() => <Text style={styles.arrow}>›</Text>, []);
  const nextKey = useMemo(
    () => nextChatKey(chats, chat.key, answerFor),
    [answerFor, chat.key, chats],
  );
  const allAnswered = useMemo(() => allChatsAnswered(chats, answerFor), [answerFor, chats]);
  const handlePress = useCallback(() => {
    if (nextKey) afterTyping(() => focusBoardChat(nextKey));
  }, [nextKey]);
  return (
    <Key
      label={t(allAnswered ? "board.allAnswered" : "board.nextChat")}
      small={small}
      lamp={nextKey ? "on" : "off"}
      disabled={!nextKey}
      onPress={handlePress}
      trailing={allAnswered ? undefined : arrow}
      style={style}
      testID="board-next-chat"
    />
  );
}

function RoundFoot({
  phone,
  hasNext,
  chat,
  chats,
  hasQuestions,
  answerFor,
}: {
  phone: boolean;
  /** Next chat is here, not in the head. */
  hasNext: boolean;
  chat: NeedsYouChat;
  chats: readonly NeedsYouChat[];
  hasQuestions: boolean;
  answerFor: AnswerFor;
}): ReactElement {
  const { t } = useTranslation();
  const chatPicks = useMemo(() => listPicksToTake([chat], answerFor), [answerFor, chat]);
  const allPicks = useMemo(() => listPicksToTake(chats, answerFor), [answerFor, chats]);
  const handleChatPicks = useCallback(() => takePicks(chatPicks), [chatPicks]);
  const handleAllPicks = useCallback(() => takePicks(allPicks), [allPicks]);
  const allAnswered = useMemo(() => allChatsAnswered(chats, answerFor), [answerFor, chats]);
  const waitingCount = chats.filter(
    (entry) => entry.key !== chat.key && !isChatFullyAnswered(entry, answerFor),
  ).length;
  return (
    <View style={[styles.foot, phone ? styles.footPhone : null]}>
      {hasQuestions ? (
        <Key
          label={t("board.allPicks")}
          tone={chatPicks.length > 0 ? "lit" : "dark"}
          disabled={chatPicks.length === 0}
          onPress={handleChatPicks}
          style={phone ? styles.footKeyPhone : null}
          testID="board-all-picks"
        />
      ) : null}
      <HoldKey
        label={t("board.allPicksAllChats")}
        hint={t("board.hold")}
        disabled={allPicks.length === 0}
        onConfirm={handleAllPicks}
        testID="board-all-picks-all-chats"
      />
      <FootNote phone={phone} allAnswered={allAnswered} waitingCount={waitingCount} />
      {hasNext ? (
        <NextChatKey
          chat={chat}
          chats={chats}
          answerFor={answerFor}
          style={phone ? styles.footKeyPhone : null}
        />
      ) : null}
    </View>
  );
}

function QuestionLamps({
  chat,
  answerFor,
}: {
  chat: NeedsYouChat;
  answerFor: AnswerFor;
}): ReactElement {
  return (
    <View style={styles.lamps}>
      {listBoardQuestions(chat).map((entry) => (
        <Lamp
          key={entry.key}
          small
          on
          tone={
            isQuestionAnswered(answerFor(chat.serverId, entry.agentId, entry.question))
              ? "green"
              : "ask"
          }
        />
      ))}
    </View>
  );
}

/** The rail's head: the catch-up line, then the three annunciators. */
function CountsPanel({
  needYou,
  working,
  ready,
  catchUp,
  flashing,
}: {
  needYou: number;
  working: number;
  ready: number;
  catchUp: CatchUpCounts;
  flashing: boolean;
}): ReactElement {
  const { t } = useTranslation();
  return (
    <Panel style={styles.countsPanel}>
      <CatchUpLine counts={catchUp} onOpen={openCatchUp} />
      <View style={styles.counts}>
        <Annunciator
          count={needYou}
          label={t("board.needYou")}
          tone="ask"
          flashing={flashing}
          onPress={showRound}
          testID="board-count-need-you"
        />
        <Annunciator
          count={ready}
          label={t("board.ready")}
          tone="amber"
          onPress={openReady}
          testID="board-count-ready"
        />
        <Annunciator
          count={working}
          label={t("board.working")}
          tone="green"
          testID="board-count-working"
        />
      </View>
    </Panel>
  );
}

/** The rail folded to one line while the chat side has the room; each number opens its list. */
function FoldedCounts({
  catchUp,
  working,
}: {
  catchUp: CatchUpCounts;
  working: number;
}): ReactElement {
  const { t } = useTranslation();
  return (
    <Panel style={styles.foldedCounts} testID="board-counts-line">
      <CatchUpLine counts={catchUp} onOpen={openCatchUp} />
      {working > 0 ? (
        <View style={styles.foldedWorking}>
          <Lamp on tone="green" small />
          <Text style={styles.foldedWorkingText}>
            {t("board.workingCount", { count: working })}
          </Text>
        </View>
      ) : null}
    </Panel>
  );
}

function RailBlock({
  title,
  count,
  empty,
  scrolls,
  style,
  children,
  testID,
}: {
  title: string;
  count: number;
  empty: string;
  scrolls: boolean;
  style?: StyleProp<ViewStyle>;
  children: ReactElement[];
  testID: string;
}): ReactElement {
  const rows = children.length > 0 ? children : <Text style={styles.none}>{empty}</Text>;
  return (
    <Panel style={[styles.block, style]} testID={testID}>
      <View style={styles.blockHead}>
        <Engraved>{title}</Engraved>
        <Text style={styles.blockCount}>{count}</Text>
      </View>
      {scrolls ? (
        <ScrollView
          style={styles.blockScroll}
          contentContainerStyle={styles.blockRows}
          keyboardShouldPersistTaps="handled"
        >
          {rows}
        </ScrollView>
      ) : (
        <View style={styles.blockRows}>{rows}</View>
      )}
    </Panel>
  );
}

function NextUpBlock({
  chats,
  answerFor,
  hostLabels,
  scrolls,
  style,
}: {
  chats: readonly NeedsYouChat[];
  answerFor: AnswerFor;
  hostLabels: ReadonlyMap<string, string>;
  scrolls: boolean;
  style?: StyleProp<ViewStyle>;
}): ReactElement {
  const { t } = useTranslation();
  return (
    <RailBlock
      title={t("board.nextUp")}
      count={chats.length}
      empty={t("board.nothingElse")}
      scrolls={scrolls}
      style={style}
      testID="board-next-up"
    >
      {chats.map((chat) => (
        <NextUpRow
          key={chat.key}
          chat={chat}
          answerFor={answerFor}
          hostLabel={hostLabels.get(chat.serverId) ?? chat.serverId}
        />
      ))}
    </RailBlock>
  );
}

function NextUpRow({
  chat,
  answerFor,
  hostLabel,
}: {
  chat: NeedsYouChat;
  answerFor: AnswerFor;
  hostLabel: string;
}): ReactElement {
  const { t } = useTranslation();
  const handlePress = useCallback(() => afterTyping(() => focusBoardChat(chat.key)), [chat.key]);
  const notSent = useBoardPlace((state) => findSendFailure(state.sendFailures, chat) !== null);
  const kind = notSent ? t("board.notSent") : describeAsk(chat, t);
  // The row's key lies under its words, beside the project's key and not around it: a button inside
  // a button is invalid HTML. The words let presses through to it.
  return (
    <View style={styles.row}>
      <PressHighlight
        onPress={handlePress}
        accessibilityRole="button"
        accessibilityLabel={[chat.title, chat.projectName, kind].filter(Boolean).join(", ")}
        testID={`board-next-${chat.workspaceId}`}
        style={styles.rowKey}
        highlightStyle={styles.rowKeyPressed}
      />
      <View style={styles.rowText} pointerEvents="box-none">
        <View pointerEvents="none">
          <Text style={styles.rowTitle} numberOfLines={1}>
            {chat.title}
          </Text>
        </View>
        <View style={styles.rowSub} pointerEvents="box-none">
          <ProjectLink
            serverId={chat.serverId}
            projectId={chat.projectId}
            name={chat.projectName}
            textStyle={styles.rowProject}
            compact
            testID={`board-next-project-${chat.workspaceId}`}
          />
          <View style={styles.rowSubWords} pointerEvents="none">
            <HostChip label={hostLabel} small />
            <Text style={[styles.rowSubText, notSent ? styles.notSent : null]} numberOfLines={1}>
              {kind}
            </Text>
          </View>
        </View>
      </View>
      <View style={styles.rowSide} pointerEvents="none">
        <WaitTimer since={chat.waitingSince} seconds={false} />
        <QuestionLamps chat={chat} answerFor={answerFor} />
      </View>
    </View>
  );
}

function RunningBlock({
  chats,
  hostLabels,
  scrolls,
  style,
}: {
  chats: readonly WorkingChat[];
  hostLabels: ReadonlyMap<string, string>;
  scrolls: boolean;
  style?: StyleProp<ViewStyle>;
}): ReactElement {
  const { t } = useTranslation();
  return (
    <RailBlock
      title={t("board.runningNow")}
      count={chats.length}
      empty={t("board.nothingRunning")}
      scrolls={scrolls}
      style={style}
      testID="board-running"
    >
      {chats.map((chat) => (
        <View key={chat.key} style={styles.row} testID={`board-running-${chat.workspaceId}`}>
          <Lamp on tone="green" small />
          <View style={styles.rowText}>
            <Text style={styles.rowTitle} numberOfLines={1}>
              {chat.title}
            </Text>
            <View style={styles.rowSub}>
              <ProjectLink
                serverId={chat.serverId}
                projectId={chat.projectId}
                name={chat.projectName}
                textStyle={styles.rowProject}
                compact
                testID={`board-running-project-${chat.workspaceId}`}
              />
              <HostChip label={hostLabels.get(chat.serverId) ?? chat.serverId} small />
            </View>
          </View>
          <WaitTimer since={chat.runningSince} tone="green" seconds={false} />
        </View>
      ))}
    </RailBlock>
  );
}

const styles = StyleSheet.create((theme) => ({
  root: {
    flex: 1,
    backgroundColor: BOARD.background,
  },
  flex: {
    flex: 1,
    minHeight: 0,
    minWidth: 0,
  },
  boardGap: {
    gap: 12,
  },
  lowGap: {
    gap: LOW_GAP,
  },
  wideRow: {
    flex: 1,
    minHeight: 0,
    flexDirection: "row",
    gap: 12,
  },
  // Not 2 to 1 by `flex`: Yoga starts the rail at its minWidth and shares out only what is left,
  // which makes the two about equal on a tablet.
  wideMain: {
    flex: 1,
    minWidth: 0,
  },
  wideRail: {
    width: "33%",
    minWidth: 330,
    gap: 8,
  },
  railBlockWide: {
    flexShrink: 1,
    minHeight: 0,
  },
  railBlockTall: {
    flex: 1,
    minWidth: 0,
  },
  tallRail: {
    flexDirection: "row",
    gap: 12,
    maxHeight: 280,
  },
  todosTall: {
    maxHeight: 220,
  },
  topBar: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    paddingHorizontal: 12,
    paddingBottom: 6,
    backgroundColor: "#141519",
    borderBottomWidth: 1,
    borderBottomColor: "#050506",
    boxShadow: "0 1px 0 rgba(255,255,255,0.05)",
  },
  topTitle: {
    flex: 1,
    color: BOARD.text,
    fontSize: 16,
    fontWeight: "700",
  },
  topClock: {
    alignSelf: "center",
  },
  phoneContent: {
    gap: 12,
    paddingTop: 12,
    paddingHorizontal: 10,
  },
  lowContent: {
    gap: 12,
  },
  sheetBar: {
    flexDirection: "row",
    gap: 10,
    paddingTop: 10,
    paddingHorizontal: 12,
    borderRadius: 0,
  },
  bottomBar: {
    position: "absolute",
    left: 0,
    right: 0,
    bottom: 0,
    flexDirection: "row",
    gap: 10,
    paddingTop: 10,
    paddingHorizontal: 12,
    borderBottomLeftRadius: 0,
    borderBottomRightRadius: 0,
  },
  strip: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    paddingTop: 8,
    paddingBottom: 6,
    paddingLeft: 12,
    paddingRight: 10,
  },
  stripTall: {
    flexDirection: "column",
    alignItems: "stretch",
    gap: 10,
  },
  stripLow: {
    paddingTop: 6,
    paddingBottom: 2,
  },
  stripRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
  },
  stripTitle: {
    gap: 4,
    alignItems: "flex-start",
  },
  stripInfo: {
    minWidth: 0,
    flexDirection: "row",
    alignItems: "center",
    gap: 16,
  },
  stripGauges: {
    width: 2 * 158 + 12,
    flexDirection: "row",
    flexWrap: "wrap",
    columnGap: 12,
    rowGap: 4,
  },
  stripKeys: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
  },
  stripPhone: {
    flexDirection: "row",
    alignItems: "center",
    flexWrap: "wrap",
    columnGap: 14,
    rowGap: 10,
    paddingTop: 10,
    paddingHorizontal: 14,
    paddingBottom: 10,
  },
  send: {
    minWidth: 184,
  },
  sendPhone: {
    flex: 1,
    minWidth: 0,
  },
  sendLow: {
    minWidth: 112,
    minHeight: 44,
  },
  sendGroup: {
    flexDirection: "row",
    alignItems: "stretch",
    gap: 8,
  },
  sendGroupPhone: {
    flex: 1,
    minWidth: 0,
  },
  sendLegend: {
    justifyContent: "center",
    minHeight: 48,
    paddingHorizontal: 12,
    borderRadius: 10,
    backgroundColor: BOARD.window,
    boxShadow: BOARD.windowShadow,
  },
  sendLegendPhone: {
    paddingHorizontal: 9,
  },
  sendLegendLow: {
    minHeight: 44,
  },
  sendLegendPressed: {
    backgroundColor: "#1d1d12",
  },
  sendLegendText: {
    color: BOARD.lcd,
    fontFamily: theme.fontFamily.mono,
    fontSize: 13,
    lineHeight: 17,
    fontWeight: "700",
    textShadow: `0 0 6px ${BOARD.lcdGlow}`,
  },
  bigRuns: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 12,
    paddingHorizontal: 6,
  },
  bigRun: {
    minHeight: 72,
    minWidth: 220,
  },
  big: {
    paddingTop: 20,
    paddingHorizontal: 24,
    paddingBottom: 12,
    overflow: "hidden",
  },
  bigLow: {
    paddingTop: 8,
    paddingHorizontal: 14,
    paddingBottom: 10,
  },
  bigPhone: {
    paddingTop: 14,
    paddingHorizontal: 14,
    paddingBottom: 10,
  },
  head: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: 14,
  },
  headPhone: {
    flexDirection: "column",
    gap: 10,
  },
  headLow: {
    alignItems: "center",
    gap: 10,
  },
  headText: {
    flex: 1,
    minWidth: 0,
    gap: 8,
    paddingTop: 2,
    paddingLeft: 6,
  },
  crumb: {
    flexDirection: "row",
    alignItems: "center",
    flexWrap: "wrap",
    gap: 9,
  },
  headTextLow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    paddingTop: 0,
  },
  crumbLow: {
    flexShrink: 1,
    minWidth: 0,
    flexWrap: "nowrap",
  },
  crumbText: {
    flexShrink: 1,
    color: "#cfcfd7",
    fontSize: 17,
  },
  crumbTextPhone: {
    fontSize: 14.5,
  },
  crumbTitle: {
    color: "#ffffff",
    fontWeight: "600",
  },
  meta: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    flexWrap: "wrap",
  },
  metaText: {
    color: "#b9b9c2",
    fontSize: 14,
  },
  metaAnswered: {
    color: BOARD.greenText,
    fontWeight: "600",
  },
  lamps: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    flexWrap: "wrap",
  },
  // The key left of the clock, so the question starts higher; under it when the panel is narrow.
  headSide: {
    flexDirection: "row-reverse",
    flexWrap: "wrap",
    alignItems: "flex-end",
    maxWidth: "55%",
    gap: 12,
  },
  headSidePhone: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    alignSelf: "stretch",
    gap: 10,
    paddingLeft: 2,
  },
  headSideLow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
  },
  waitBox: {
    alignItems: "flex-end",
    gap: 4,
  },
  waitLabel: {
    fontSize: 10.5,
  },
  waitLarge: {
    fontSize: 40,
    lineHeight: 46,
    letterSpacing: -1,
  },
  waitSmall: {
    fontSize: 13,
  },
  body: {
    flex: 1,
    minHeight: 0,
    marginTop: 14,
  },
  bodyContent: {
    paddingHorizontal: 4,
    paddingBottom: 8,
  },
  bodyPhone: {
    marginTop: 10,
  },
  cards: {
    gap: 12,
  },
  permission: {
    gap: 8,
  },
  proseAsk: {
    gap: 16,
    alignItems: "flex-start",
  },
  notice: {
    color: "#c9c9d2",
    fontSize: 19,
    lineHeight: 28,
    paddingHorizontal: 6,
  },
  noticePhone: {
    fontSize: 15.5,
    lineHeight: 22,
    paddingHorizontal: 2,
  },
  foot: {
    flexDirection: "row",
    alignItems: "flex-start",
    flexWrap: "wrap",
    gap: 12,
    paddingTop: 12,
    marginHorizontal: -24,
    paddingHorizontal: 24,
    borderTopWidth: 1,
    borderTopColor: "#0a0a0c",
    boxShadow: "inset 0 1px 0 rgba(255,255,255,0.05)",
  },
  footPhone: {
    marginTop: 6,
    marginHorizontal: -14,
    paddingHorizontal: 14,
    gap: 10,
  },
  footKeyPhone: {
    flexGrow: 1,
  },
  othersLabel: {
    // Its own words' width, so with too little room beside the keys it takes the next line whole.
    // It may not shrink: Android would squeeze it to a letter per line instead of moving it down.
    flexGrow: 1,
    flexShrink: 0,
    maxWidth: "100%",
    alignSelf: "center",
    textAlign: "right",
    color: BOARD.muted,
    fontSize: 12.5,
  },
  notSent: {
    color: BOARD.red,
  },
  allAnswered: {
    color: BOARD.greenText,
    fontSize: 14,
    fontWeight: "600",
  },
  allAnsweredPhone: {
    flexBasis: "100%",
    textAlign: "left",
  },
  arrow: {
    color: BOARD.keyInk,
    fontSize: 22,
    lineHeight: 22,
    fontWeight: "500",
    marginTop: -3,
  },
  idle: {
    gap: 22,
  },
  idleClockRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 18,
    flexWrap: "wrap",
  },
  idleClock: {
    fontSize: 58,
    lineHeight: 64,
    letterSpacing: -1,
  },
  idleClockPhone: {
    fontSize: 36,
    lineHeight: 42,
  },
  idleDate: {
    gap: 2,
  },
  idleDay: {
    color: BOARD.text,
    fontSize: 22,
    fontWeight: "600",
  },
  idleDayPhone: {
    fontSize: 17,
  },
  idleDateText: {
    color: BOARD.muted,
    fontSize: 15,
  },
  idleGauges: {
    flexDirection: "row",
    flexWrap: "wrap",
    columnGap: 28,
    rowGap: 14,
    paddingLeft: 6,
  },
  idleScript: {
    paddingLeft: 6,
  },
  idleNote: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    paddingLeft: 6,
  },
  foldedCounts: {
    flexDirection: "row",
    alignItems: "center",
    alignContent: "center",
    flexWrap: "wrap",
    columnGap: 10,
    minHeight: 44,
    paddingHorizontal: 12,
  },
  foldedWorking: {
    flexDirection: "row",
    alignItems: "center",
    gap: 7,
    minHeight: 44,
  },
  foldedWorkingText: {
    color: BOARD.text,
    fontSize: 14,
    fontWeight: "600",
  },
  countsPanel: {
    gap: 2,
    paddingTop: 4,
    paddingHorizontal: 10,
    paddingBottom: 8,
  },
  counts: {
    flexDirection: "row",
    gap: 8,
    paddingHorizontal: 4,
  },
  block: {
    gap: 6,
    paddingTop: 8,
    paddingHorizontal: 12,
    paddingBottom: 10,
  },
  blockHead: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingHorizontal: 10,
    height: 16,
  },
  blockCount: {
    color: "#e6e6ee",
    fontFamily: theme.fontFamily.mono,
    fontSize: 12,
  },
  blockScroll: {
    flexShrink: 1,
    minHeight: 0,
  },
  blockRows: {
    gap: 6,
  },
  none: {
    color: BOARD.muted,
    fontSize: 13,
    paddingHorizontal: 10,
    paddingTop: 2,
    paddingBottom: 4,
  },
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    minHeight: 52,
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: BOARD.rowBorder,
    backgroundColor: BOARD.row,
    boxShadow: "inset 0 1px 3px rgba(0,0,0,0.7)",
  },
  rowKey: {
    // Not absoluteFillObject: React Native 0.86 dropped it, so on a phone the key had no size.
    ...StyleSheet.absoluteFill,
    borderRadius: 9,
  },
  rowKeyPressed: {
    backgroundColor: "#16161b",
  },
  rowSubWords: {
    flexShrink: 1,
    minWidth: 0,
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
  },
  rowText: {
    flex: 1,
    minWidth: 0,
    gap: 3,
  },
  rowTitle: {
    color: BOARD.text,
    fontSize: 14.5,
    fontWeight: "500",
  },
  rowSub: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
  },
  rowSubText: {
    flexShrink: 1,
    color: BOARD.muted,
    fontSize: 12,
  },
  rowProject: {
    fontSize: 12.5,
  },
  rowSide: {
    alignItems: "flex-end",
    gap: 6,
  },
}));
