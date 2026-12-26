import type { DaemonClient } from "@getpaseo/client/internal/daemon-client";
import {
  array,
  assert as assertProperty,
  asyncProperty,
  boolean,
  constantFrom,
  record as shape,
} from "fast-check";
import { afterEach, beforeEach, expect, it } from "vitest";
import { i18n } from "@/i18n/i18next";
import type { SupportedLocale } from "@/i18n/locales";
import { useSessionStore } from "@/stores/session-store";
import {
  chatTitle,
  chatWork,
  makeChat,
  seedChats,
  seedProviderSubagents,
  workFields,
} from "@/test/chat-family";
import { seedSessionHosts } from "@/test/seed-session";
import {
  buildRestartConfirmDialog,
  buildUpdateConfirmDialog,
  getHostRunningWork,
} from "./daemon-restart-confirm";

const SERVER_ID = "server-restart";

interface RestartWords {
  goesOn: RegExp;
  staysStopped: RegExp;
  closesTerminals: RegExp;
}

const WORDS: Record<SupportedLocale, RestartWords> = {
  ar: { goesOn: /يطلب Paseo/, staysStopped: /لا يتابعون/, closesTerminals: /الطرفيات/ },
  en: {
    goesOn: /tells stopped agents to go on/,
    staysStopped: /not go on/,
    closesTerminals: /closes every terminal/,
  },
  es: { goesOn: /pide a los agentes/, staysStopped: /no continúan/, closesTerminals: /terminales/ },
  fr: {
    goesOn: /demande aux agents/,
    staysStopped: /ne reprennent pas/,
    closesTerminals: /terminaux/,
  },
  ja: {
    goesOn: /続きを頼みます/,
    staysStopped: /続きを始めません/,
    closesTerminals: /ターミナルがすべて閉じ/,
  },
  ko: {
    goesOn: /이어서 하라고/,
    staysStopped: /이어서 하지 않습니다/,
    closesTerminals: /터미널이 닫히고/,
  },
  "pt-BR": {
    goesOn: /pede aos agentes/,
    staysStopped: /não continuam/,
    closesTerminals: /terminais/,
  },
  ru: { goesOn: /попросит/, staysStopped: /не продолжат/, closesTerminals: /терминалы/ },
  vi: { goesOn: /bảo các agent/, staysStopped: /không tự làm tiếp/, closesTerminals: /terminal/ },
  "zh-CN": { goesOn: /继续工作/, staysStopped: /不会自动继续/, closesTerminals: /终端都会关闭/ },
};

beforeEach(() => {
  seedSessionHosts([SERVER_ID]);
  useSessionStore.getState().initializeSession(SERVER_ID, {} as DaemonClient);
});
afterEach(async () => {
  await i18n.changeLanguage("en");
  seedSessionHosts([]);
  useSessionStore.setState((state) => ({ ...state, sessions: {} }));
});

it("rule: the restart and update questions say how many agents stop, and if they go on by themselves", async () => {
  await assertProperty(
    asyncProperty(
      array(shape({ title: chatTitle, work: chatWork, archived: boolean() }), { maxLength: 8 }),
      // Null: an older host that does not say.
      constantFrom(true, false, null),
      shape({ killTerminals: boolean(), terminalsSurviveRestart: boolean() }),
      constantFrom(...(Object.keys(WORDS) as SupportedLocale[])),
      async (chats, resumesAgents, terminals, language) => {
        await i18n.changeLanguage(language);
        seedChats(
          SERVER_ID,
          chats.map(({ title, work, archived }, index) =>
            makeChat({
              serverId: SERVER_ID,
              id: `chat-${index}`,
              title,
              archivedAt: archived ? new Date(0) : null,
              ...workFields(work),
            }),
          ),
        );
        for (const [index, { work }] of chats.entries()) {
          seedProviderSubagents(SERVER_ID, `chat-${index}`, work);
        }
        const impact = { ...getHostRunningWork(SERVER_ID), resumesAgents };
        const restart = buildRestartConfirmDialog({ hostName: "Omen", impact, ...terminals });
        const update = buildUpdateConfirmDialog({ hostName: "Omen", impact });

        const open = chats.filter((chat) => !chat.archived).map((chat) => chat.work);
        const working = open.filter((work) => work.working).length;
        const jobs = open.reduce((sum, work) => sum + work.jobs, 0);
        // Some languages write "one" as a word.
        const counts = [working, jobs].filter((count) => count > 1).map(String);
        const words = WORDS[language];
        for (const { message } of [restart, update]) {
          expect({ message, counts: message.match(/\d+/g) ?? [] }).toEqual({
            message,
            counts: expect.arrayContaining(counts),
          });
          expect({
            message,
            goesOn: words.goesOn.test(message),
            staysStopped: words.staysStopped.test(message),
          }).toEqual({
            message,
            goesOn: working > 0 && resumesAgents === true,
            staysStopped: working > 0 && resumesAgents === false,
          });
        }
        expect(words.closesTerminals.test(restart.message)).toBe(
          terminals.killTerminals || !terminals.terminalsSurviveRestart,
        );
      },
    ),
  );
});

it("says that a restart stops 2 working agents, and never that they keep going", () => {
  const working = workFields({ working: true, jobs: 0, jobsReportedAs: "summary" });
  seedChats(
    SERVER_ID,
    ["one", "two"].map((id) => makeChat({ serverId: SERVER_ID, id, ...working })),
  );

  expect(
    buildRestartConfirmDialog({
      hostName: "Omen",
      impact: { ...getHostRunningWork(SERVER_ID), resumesAgents: false },
      killTerminals: false,
      terminalsSurviveRestart: true,
    }),
  ).toMatchObject({
    message:
      "This stops 2 agents that are working now.\nStopped agents do not go on by themselves.",
    confirmLabel: "Stop agents and restart",
  });
});
