/**
 * @vitest-environment jsdom
 */
import { act } from "react";
import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  array,
  assert as assertProperty,
  asyncProperty,
  constant,
  constantFrom,
  integer,
  oneof,
  record,
} from "fast-check";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useAgentAutocomplete } from "./use-agent-autocomplete";

const host = vi.hoisted(() => {
  const client = { listCommands: async (): Promise<unknown> => undefined };
  const store = {
    getClient: () => client,
    getSnapshot: () => ({ client, connectionStatus: "online" }),
  };
  return { client, store };
});

vi.mock("@/runtime/host-runtime", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useHostRuntimeClient: () => host.client,
  useHostRuntimeIsConnected: () => true,
  useHostRuntimeConnectionStatus: () => "online",
  useHostRuntimeStore: () => host.store,
}));
vi.mock("@/hooks/use-providers-snapshot", () => ({
  useProvidersSnapshot: () => ({ entries: undefined }),
}));
vi.mock("@/plugins/plugin-list", () => ({
  usePluginList: () => ({ data: [] }),
  pluginDisplayName: () => "",
}));

const DRAFT = { status: "ready", config: { provider: "omp", cwd: "/repo" } } as const;

interface Menu {
  isVisible: boolean;
  dismiss: () => boolean;
  onKeyPress: ReturnType<typeof useAgentAutocomplete>["onKeyPress"];
  options: ReadonlyArray<{ id: string }>;
  status: object | null;
}

/** A composer whose text the test types and clears, with the / menu it shows. */
function openComposer(isDraft: boolean) {
  let menu: Menu | null = null;
  let shown = "";
  const setText = (next: string) => {
    shown = next;
  };
  function Composer({ text, cursor }: { text: string; cursor: number }) {
    menu = useAgentAutocomplete({
      userInput: text,
      cursorIndex: cursor,
      setUserInput: setText,
      serverId: "host",
      agentId: "chat",
      draft: isDraft ? DRAFT : undefined,
    });
    return null;
  }
  const queries = new QueryClient();
  const root = createRoot(document.createElement("div"));
  const type = (text: string, cursor = text.length) => {
    shown = text;
    return act(async () =>
      root.render(
        <QueryClientProvider client={queries}>
          <Composer text={text} cursor={cursor} />
        </QueryClientProvider>,
      ),
    );
  };
  return {
    type,
    /** Whether an open list took the key. */
    async escape() {
      let taken = false;
      await act(async () => {
        taken = menu?.dismiss() ?? false;
      });
      await type(shown);
      return taken;
    },
    text: () => shown,
    /** Whether an open list took the key, with `text` in the box and the cursor at its end. */
    async press(key: string, text: string) {
      let taken = false;
      const input = { text, selection: { start: text.length, end: text.length } };
      await act(async () => {
        taken = menu?.onKeyPress({ key, preventDefault: () => {}, input }) ?? false;
      });
      return taken;
    },
    menu() {
      if (!menu) throw new Error("The composer is not on screen");
      return menu;
    },
    async close() {
      await act(async () => root.unmount());
      queries.clear();
    },
  };
}

function pass(ms: number) {
  return act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

function commandList(names: string[]) {
  return {
    error: null,
    commands: names.map((name) => ({ name, description: "", argumentHint: "", kind: "skill" })),
  };
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("rule: the / menu is open 0.3 s after I type /, and stays open, whatever the host does", async () => {
  const reply = record({
    after: integer({ min: 0, max: 60_000 }),
    gives: constantFrom("commands", "no commands", "an error", "a lost connection"),
  });
  const text = constantFrom("/", "/rev", "/không-có🙏", "please /rev");
  await assertProperty(
    asyncProperty(
      array(reply, { minLength: 1, maxLength: 4 }),
      text,
      constantFrom(true, false),
      async (replies, typed, isDraft) => {
        let asked = 0;
        host.client.listCommands = async () => {
          const { after, gives } = replies[Math.min(asked, replies.length - 1)];
          asked += 1;
          await new Promise((resolve) => setTimeout(resolve, after));
          if (gives === "a lost connection") throw new Error("Connection lost");
          if (gives === "an error") return { error: "OMP did not answer", commands: [] };
          return commandList(gives === "commands" ? ["review", "deploy"] : []);
        };
        const composer = openComposer(isDraft);
        await composer.type(typed);
        await pass(300);
        let more = typed;
        for (const wait of [0, 5_000, 60_000, 240_000]) {
          await pass(wait);
          expect(composer.menu().isVisible).toBe(true);
          // Another letter never makes the open menu blink away.
          more += "e";
          await composer.type(more);
          const { isVisible, options, status } = composer.menu();
          expect(isVisible).toBe(true);
          // Never an empty box: the list, or one line that says what is going on.
          expect(options.length > 0).toBe(status === null);
        }
        await composer.close();
      },
    ),
  );
});

it("rule: Escape closes an open / list once, loses no other word, and a new / opens it again", async () => {
  await assertProperty(
    asyncProperty(
      constantFrom("", "please ", "first line\n"),
      constantFrom("/", "/rev"),
      integer({ min: 0, max: 1_000 }),
      integer({ min: 0, max: 1_000 }),
      async (before, command, hostTakes, pressedAfter) => {
        host.client.listCommands = async () => {
          await new Promise((resolve) => setTimeout(resolve, hostTakes));
          return commandList(["review"]);
        };
        const composer = openComposer(false);
        await composer.type(`${before}${command}`);
        await pass(pressedAfter);

        expect(await composer.escape()).toBe(true);
        await pass(2_000);
        expect(composer.menu().isVisible).toBe(false);
        expect(composer.text()).toBe(before === "" ? "" : `${before}${command}`);
        // The next Escape is free to stop the agent, and going on with the word opens nothing.
        await composer.type(`${composer.text()}${before === "" ? "" : "x"}`);
        expect(await composer.escape()).toBe(false);

        // Nor does a look at an earlier word, or a fix in it.
        if (before !== "") {
          await composer.type(composer.text(), 2);
          await composer.type(`oh ${composer.text()}`, 3);
          await composer.type(composer.text());
          await pass(2_000);
          expect(composer.menu().isVisible).toBe(false);
        }

        // A / typed over the whole message is a new one.
        if (before !== "") {
          await composer.type("/");
          await pass(2_000);
          expect(composer.menu().isVisible).toBe(true);
        }

        await composer.type(before);
        await composer.type(`${before}/`);
        await pass(2_000);
        expect(composer.menu().isVisible).toBe(true);
        await composer.close();
      },
    ),
  );
});

it("rule: Enter right after a picked command sends the message, also while the list is still up", async () => {
  await assertProperty(
    asyncProperty(
      constantFrom("", "please ", 'Read @"docs/release notes.md" then '),
      constantFrom("", "it", "it now", "the last change"),
      async (before, more) => {
        host.client.listCommands = async () => commandList(["review"]);
        const composer = openComposer(false);
        await composer.type(`${before}/rev`);
        await pass(300);
        expect(composer.menu().isVisible).toBe(true);

        // The box is ahead of the list: it already holds the picked command and the next words.
        expect(await composer.press("Enter", `${before}/review ${more}`)).toBe(false);
        // A word still being typed is the list's, which never picks from an older search.
        expect(await composer.press("Enter", `${before}/revi`)).toBe(true);
        expect(composer.text()).toBe(`${before}/rev`);

        expect(await composer.press("Enter", `${before}/rev`)).toBe(true);
        expect(composer.text()).toBe(`${before}/review `);
        await composer.close();
      },
    ),
  );
});

it("rule: Enter right after /goal never sends a goal that is not whole", async () => {
  const choice = (name: string) => ({ name, description: "" });
  const goal = {
    name: "goal",
    description: "",
    argumentHint: "<pause|resume>",
    kind: "command",
    subcommands: [choice("pause"), choice("resume")],
  };
  host.client.listCommands = async () => ({ error: null, commands: [goal] });
  await assertProperty(
    asyncProperty(
      constantFrom(
        { text: "/goal ", isWhole: false },
        { text: "/goal p", isWhole: false },
        { text: "/goal res", isWhole: false },
        { text: "/goal pause", isWhole: true },
        { text: "/goal resume", isWhole: true },
        { text: "/goal win the race", isWhole: true },
      ),
      constantFrom("/go", "/goal ", "/goal p"),
      async ({ text, isWhole }, listFor) => {
        const composer = openComposer(false);
        await composer.type(listFor);
        await pass(300);
        expect(composer.menu().isVisible).toBe(true);

        // The same answer while the list is still for an older text and once it has caught up.
        if (text !== listFor) {
          expect(await composer.press("Enter", text)).toBe(!isWhole);
          expect(composer.text()).toBe(listFor);
        }
        await composer.type(text);
        await pass(300);
        expect(await composer.press("Enter", text)).toBe(!isWhole);
        await composer.close();
      },
    ),
  );
});

it("rule: a skill installed while Paseo is open is in the / menu ten seconds later", async () => {
  const step = oneof(
    record({ do: constantFrom("install" as const, "look" as const) }),
    record({ do: constant("wait" as const), ms: integer({ min: 0, max: 15_000 }) }),
  );
  await assertProperty(
    asyncProperty(
      array(step, { maxLength: 10 }),
      constantFrom(true, false),
      async (steps, isDraft) => {
        const installed: Array<{ name: string; at: number }> = [];
        host.client.listCommands = async () => commandList(installed.map(({ name }) => name));
        const composer = openComposer(isDraft);
        for (const action of [...steps, { do: "look" as const }]) {
          if (action.do === "install") {
            installed.push({ name: `skill-${installed.length}`, at: Date.now() });
          } else if (action.do === "wait") {
            await pass(action.ms);
          } else {
            const due = installed.filter(({ at }) => Date.now() - at >= 10_000);
            await composer.type("/");
            await pass(300);
            const shown = composer.menu().options.map((option) => option.id);
            expect(shown).toEqual(expect.arrayContaining(due.map(({ name }) => name)));
            await composer.type("");
          }
        }

        await composer.close();
      },
    ),
  );
});
