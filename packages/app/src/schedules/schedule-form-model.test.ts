import type {
  AgentMode,
  AgentModelDefinition,
  ProviderSnapshotEntry,
} from "@getpaseo/protocol/agent-types";
import type { ScheduleSummary } from "@getpaseo/protocol/schedule/types";
import type { FormPreferences } from "@/create-agent-preferences/preferences";
import {
  assert as assertProperty,
  constantFrom,
  integer,
  oneof,
  property,
  shuffledSubarray,
  string,
} from "fast-check";
import { describe, expect, it } from "vitest";
import { buildProjects } from "@/utils/projects";
import {
  buildScheduleProjectTargets,
  buildProjectOptionId,
  type ScheduleProjectTarget,
} from "./schedule-project-targets";
import { MAX_RUNS_ERROR, openScheduleForm, type ScheduleFormSnapshot } from "./schedule-form-model";

type TestSchedule = ScheduleSummary & { serverId: string; serverName: string };

const HOSTS = [
  { serverId: "host-a", label: "Host A", supportsWorkspaceMultiplicity: true },
  { serverId: "host-b", label: "Host B", supportsWorkspaceMultiplicity: true },
] as const;

const MOCK_MODES: AgentMode[] = [{ id: "load-test", label: "Load test" }];

const HOST_A_MODELS: AgentModelDefinition[] = [
  {
    provider: "mock",
    id: "model-a",
    label: "Model A",
    isDefault: true,
  },
];

const HOST_B_MODELS: AgentModelDefinition[] = [
  {
    provider: "mock",
    id: "model-b",
    label: "Model B",
    aliases: ["model-b-legacy"],
    isDefault: true,
    defaultThinkingOptionId: "high",
    thinkingOptions: [
      { id: "low", label: "Low" },
      { id: "high", label: "High", isDefault: true },
    ],
  },
];

const THINKING_MODELS: AgentModelDefinition[] = [
  HOST_B_MODELS[0]!,
  {
    provider: "mock",
    id: "model-c",
    label: "Model C",
    defaultThinkingOptionId: "low",
    thinkingOptions: [
      { id: "low", label: "Low", isDefault: true },
      { id: "high", label: "High" },
    ],
  },
];

const ALL_MODELS = [...HOST_A_MODELS, ...HOST_B_MODELS];

function target(input: {
  serverId: string;
  projectKey: string;
  projectName: string;
  cwd: string;
  isGit?: boolean;
}): ScheduleProjectTarget {
  return {
    optionId: buildProjectOptionId(input.serverId, input.projectKey),
    serverId: input.serverId,
    serverName: input.serverId === "host-a" ? "Host A" : "Host B",
    projectViewKey: input.projectKey,
    projectName: input.projectName,
    cwd: input.cwd,
    isGit: input.isGit ?? true,
  };
}

const PROJECT_TARGETS = [
  target({
    serverId: "host-a",
    projectKey: "project-a",
    projectName: "Project A",
    cwd: "/repo/a",
  }),
  target({
    serverId: "host-b",
    projectKey: "project-b",
    projectName: "Project B",
    cwd: "/repo/b",
  }),
];

function scheduleOnHost(input: {
  serverId: string;
  serverName: string;
  cwd: string;
  model: string;
  provider?: string;
  thinkingOptionId?: string | null;
  cadence?: ScheduleSummary["cadence"];
}): TestSchedule {
  return {
    id: `schedule-${input.serverId}`,
    serverId: input.serverId,
    serverName: input.serverName,
    name: "Nightly",
    prompt: "Run the schedule",
    cadence: input.cadence ?? { type: "cron", expression: "0 9 * * *" },
    target: {
      type: "new-agent",
      config: {
        provider: input.provider ?? "mock",
        cwd: input.cwd,
        model: input.model,
        modeId: "load-test",
        thinkingOptionId:
          input.thinkingOptionId === undefined ? "high" : (input.thinkingOptionId ?? undefined),
        archiveOnFinish: false,
        isolation: "worktree",
      },
    },
    status: "active",
    createdAt: "2026-07-01T00:00:00.000Z",
    updatedAt: "2026-07-01T00:00:00.000Z",
    nextRunAt: "2026-07-02T00:00:00.000Z",
    lastRunAt: null,
    pausedAt: null,
    expiresAt: null,
    maxRuns: 3,
  };
}

function heartbeatOnHost(cadence: ScheduleSummary["cadence"]): TestSchedule {
  return {
    id: "heartbeat-host-a",
    serverId: "host-a",
    serverName: "Host A",
    name: "Babysit",
    prompt: "Check status",
    cadence,
    target: { type: "agent", agentId: "agent-1" },
    status: "active",
    createdAt: "2026-07-01T00:00:00.000Z",
    updatedAt: "2026-07-01T00:00:00.000Z",
    nextRunAt: "2026-07-02T00:00:00.000Z",
    lastRunAt: null,
    pausedAt: null,
    expiresAt: null,
    maxRuns: null,
  };
}

function providerSnapshot(
  models: AgentModelDefinition[],
  status: ProviderSnapshotEntry["status"] = "ready",
): { entries: ProviderSnapshotEntry[] } {
  return {
    entries: [
      {
        provider: "mock",
        label: "Mock",
        status,
        enabled: true,
        fetchedAt: "2026-07-01T00:00:00.000Z",
        models,
        modes: MOCK_MODES,
        defaultModeId: "load-test",
      },
    ],
  };
}

function open(snapshot: Omit<ScheduleFormSnapshot, "hosts">) {
  return openScheduleForm({
    ...snapshot,
    hosts: HOSTS,
  });
}

function openWithHosts(snapshot: ScheduleFormSnapshot) {
  return openScheduleForm(snapshot);
}

function applyPreferences(form: ReturnType<typeof open>, preferences: FormPreferences) {
  form.applyPreferences(preferences);
}

const STEPS = ["prompt", "project", "model"] as const;
const anyMaxRuns = oneof(
  integer({ min: -5, max: 500 }).map(String),
  constantFrom("", "  ", " 7 ", "2.5", "abc", "1e3", "٣", "99999999999999999999"),
);

it("rule: Create is ready, or the form says what is still missing", () => {
  assertProperty(
    property(shuffledSubarray([...STEPS]), anyMaxRuns, (steps, maxRuns) => {
      const form = open({
        mode: "create",
        defaults: { serverId: "host-a", projectTargets: PROJECT_TARGETS, preferences: {} },
      });
      const isPicked = { prompt: false, project: false, model: false };
      form.setMaxRuns(maxRuns);
      for (const step of steps) {
        isPicked[step] = true;
        if (step === "prompt") form.setPrompt("Run on a selected project.");
        if (step === "project") {
          form.setProject(buildProjectOptionId("host-a", "project-a"), { label: "Project A" });
          form.applyProviderSnapshot("host-a", providerSnapshot(HOST_A_MODELS));
          // Another project can have other models, so he picks one again.
          isPicked.model = false;
        }
        // The list of models comes with the project.
        if (step === "model") {
          if (isPicked.project) form.setModel("mock", "model-a");
          else isPicked.model = false;
        }
        const { canSubmit, submitBlocker, maxRunsError } = form.getState();
        const isWholeNumber = maxRuns.trim() === "" || /^[1-9]\d{0,14}$/.test(maxRuns.trim());
        expect(submitBlocker).toBe(STEPS.find((name) => !isPicked[name]) ?? null);
        expect(maxRunsError).toBe(isWholeNumber ? null : MAX_RUNS_ERROR);
        expect(canSubmit).toBe(submitBlocker === null && maxRunsError === null);
      }
    }),
  );
});

/** Where he came from: a chat on one of the two hosts, one on a host that is gone, or no chat. */
const STARTS = {
  "chat on host a": { serverId: "host-a", cwd: "/repo/a", provider: "mock", model: "model-a" },
  "chat on host b": {
    serverId: "host-b",
    cwd: "/repo/b",
    provider: "mock",
    model: "model-b",
    thinkingOptionId: "low",
  },
  "project without an agent": { serverId: "host-a", cwd: "/repo/a" },
  "chat on a host that is gone": { serverId: "host-c", cwd: "/repo/c", provider: "mock" },
  "no chat": null,
};
const LAST_MODEL_B: FormPreferences = {
  provider: "mock",
  isolation: "worktree",
  providerPreferences: { mock: { model: "model-b" } },
};
const MODELS_OF = { "host-a": HOST_A_MODELS, "host-b": HOST_B_MODELS };
const CWD_OF = { "host-a": "/repo/a", "host-b": "/repo/b" };

it("rule: a new schedule opens with the project and model of the chat he came from", () => {
  assertProperty(
    property(
      constantFrom(...Object.values(STARTS)),
      constantFrom<FormPreferences>({}, LAST_MODEL_B),
      constantFrom("before", "after"),
      constantFrom(null, "host-a" as const, "host-b" as const),
      (start, preferences, projectsArrive, otherProject) => {
        const form = open({
          mode: "create",
          defaults: {
            serverId: null,
            start,
            projectTargets: projectsArrive === "before" ? PROJECT_TARGETS : [],
            preferences,
          },
        });
        expect(form.getState().isolation).toBe(preferences.isolation ?? "local");
        form.setPrompt("Look at the tests.");
        form.applyProjectTargets(PROJECT_TARGETS);
        const isOpen = start !== null && start.serverId !== "host-c";
        expect(form.getState().workingDir).toBe(isOpen ? start.cwd : "");
        if (!isOpen) expect(form.getState().selectedServerId).toBeNull();

        if (otherProject) {
          const key = otherProject === "host-a" ? "project-a" : "project-b";
          form.setProject(buildProjectOptionId(otherProject, key), { label: key });
        }
        const serverId = otherProject ?? (isOpen ? (start.serverId as "host-a" | "host-b") : null);
        if (!serverId) return;
        form.applyProviderSnapshot(serverId, providerSnapshot(MODELS_OF[serverId]));
        // His saved choices can arrive again at any time.
        form.applyPreferences({ ...preferences });
        const state = form.getState();
        expect(state.workingDir).toBe(CWD_OF[serverId]);
        expect(state.isolation).toBe(preferences.isolation ?? "local");
        if (isOpen && start.serverId === serverId && "model" in start) {
          expect(state).toMatchObject({ selectedModel: start.model, canSubmit: true });
          if ("thinkingOptionId" in start) {
            expect(state.selectedThinkingOptionId).toBe(start.thinkingOptionId);
          }
        } else {
          // As before: the model he took last, or the first one there is, or none.
          const last = preferences.provider ? MODELS_OF[serverId][0]!.id : "";
          expect(state.selectedModel).toBe(last);
        }
      },
    ),
  );
});

describe("schedule form model", () => {
  it("keeps Ultra Code available in the schedule effort picker", () => {
    const model = "claude-opus-4-8";
    const form = open({
      mode: "edit",
      schedule: scheduleOnHost({
        serverId: "host-a",
        serverName: "Host A",
        cwd: "/repo/a",
        provider: "claude",
        model,
        thinkingOptionId: "ultracode",
      }),
      defaults: { serverId: null, projectTargets: PROJECT_TARGETS, preferences: {} },
    });
    form.applyProviderSnapshot("host-a", {
      ...providerSnapshot([]),
      entries: [
        {
          provider: "claude",
          status: "ready",
          enabled: true,
          models: [
            {
              provider: "claude",
              id: model,
              label: "Opus 4.8",
              thinkingOptions: [
                { id: "high", label: "High" },
                {
                  id: "xhigh",
                  label: "Extra high",
                  metadata: { replacesThinkingOptionId: "ultracode" },
                },
              ],
            },
          ],
        },
      ],
    });
    expect(form.getState().selectedThinkingOptionId).toBe("ultracode");
    expect(form.getState().availableThinkingOptions.map((option) => option.id)).toContain(
      "ultracode",
    );
    form.setThinking("high");
    expect(form.getState().selectedThinkingOptionId).toBe("high");
    expect(form.getState().availableThinkingOptions.map((option) => option.id)).toContain(
      "ultracode",
    );
  });

  it("opens edit from the schedule host snapshot and completes that host resolution", () => {
    const previous = open({
      mode: "edit",
      schedule: scheduleOnHost({
        serverId: "host-a",
        serverName: "Host A",
        cwd: "/repo/a",
        model: "model-a",
      }),
      defaults: { serverId: null, projectTargets: PROJECT_TARGETS, preferences: {} },
    });
    previous.applyProviderSnapshot("host-a", providerSnapshot(HOST_A_MODELS));
    previous.close();

    const form = open({
      mode: "edit",
      schedule: scheduleOnHost({
        serverId: "host-b",
        serverName: "Host B",
        cwd: "/repo/b",
        model: "model-b",
      }),
      defaults: { serverId: null, projectTargets: PROJECT_TARGETS, preferences: {} },
    });

    expect(form.getState()).toMatchObject({
      mode: "edit",
      selectedServerId: "host-b",
      workingDir: "/repo/b",
      selectedProvider: "mock",
      selectedModel: "model-b",
      selectedMode: "load-test",
      selectedThinkingOptionId: "high",
      projectDisplay: { label: "Project B" },
      selectedProjectOptionId: buildProjectOptionId("host-b", "project-b"),
      archiveOnFinish: false,
      isolation: "worktree",
      effectiveIsolation: "worktree",
      providerResolutionByServerId: { "host-b": "pending" },
      providerSnapshotRequest: {
        serverId: "host-b",
        cwd: "/repo/b",
      },
    });

    form.applyProviderSnapshot("host-b", providerSnapshot(HOST_B_MODELS));

    expect(form.getState()).toMatchObject({
      selectedServerId: "host-b",
      selectedModelDisplay: { label: "Model B" },
      selectedModeDisplay: { label: "Load test" },
      selectedThinkingDisplay: { label: "High" },
      providerResolutionByServerId: { "host-b": "complete" },
      providerSnapshotRequest: null,
    });
  });

  it("reconciles untouched thinking when a loading provider snapshot becomes ready", () => {
    const form = open({
      mode: "edit",
      schedule: scheduleOnHost({
        serverId: "host-b",
        serverName: "Host B",
        cwd: "/repo/b",
        model: "model-b",
        thinkingOptionId: null,
      }),
      defaults: { serverId: null, projectTargets: PROJECT_TARGETS, preferences: {} },
    });
    const loadingModel = { ...HOST_B_MODELS[0] };
    delete loadingModel.thinkingOptions;
    delete loadingModel.defaultThinkingOptionId;

    form.applyProviderSnapshot("host-b", providerSnapshot([loadingModel], "loading"));
    expect(form.getState().selectedThinkingOptionId).toBe("");

    form.applyProviderSnapshot("host-b", providerSnapshot(HOST_B_MODELS));

    expect(form.getState()).toMatchObject({
      selectedModel: "model-b",
      selectedThinkingOptionId: "high",
      selectedThinkingDisplay: { label: "High" },
    });

    form.setThinking("low");
    form.applyProviderSnapshot("host-b", providerSnapshot(HOST_B_MODELS));
    expect(form.getState().selectedThinkingOptionId).toBe("low");
  });

  it("preserves per-model thinking across model switches and snapshot updates", () => {
    const form = open({
      mode: "edit",
      schedule: scheduleOnHost({
        serverId: "host-b",
        serverName: "Host B",
        cwd: "/repo/b",
        model: "model-b-legacy",
        thinkingOptionId: "low",
      }),
      defaults: { serverId: null, projectTargets: PROJECT_TARGETS, preferences: {} },
    });
    form.applyProviderSnapshot("host-b", providerSnapshot(THINKING_MODELS));

    form.setModel("mock", "model-b");
    expect(form.getState().selectedThinkingOptionId).toBe("low");

    form.setThinking("high");
    form.setModel("mock", "model-c");
    expect(form.getState().selectedThinkingOptionId).toBe("low");

    form.setModel("mock", "model-b");
    expect(form.getState().selectedThinkingOptionId).toBe("high");

    form.setModel("mock", "model-b");
    expect(form.getState().selectedThinkingOptionId).toBe("high");

    form.applyProviderSnapshot("host-b", providerSnapshot(THINKING_MODELS));
    expect(form.getState().selectedThinkingOptionId).toBe("high");
  });

  it("opens create pristine after an edit instance closes", () => {
    const edit = open({
      mode: "edit",
      schedule: scheduleOnHost({
        serverId: "host-b",
        serverName: "Host B",
        cwd: "/repo/b",
        model: "model-b",
      }),
      defaults: { serverId: null, projectTargets: PROJECT_TARGETS, preferences: {} },
    });
    edit.close();

    const create = open({
      mode: "create",
      defaults: { serverId: "host-a", projectTargets: PROJECT_TARGETS, preferences: {} },
    });

    expect(create.getState()).toMatchObject({
      mode: "create",
      selectedServerId: "host-a",
      workingDir: "",
      selectedProvider: null,
      selectedModel: "",
      selectedMode: "",
      selectedThinkingOptionId: "",
      projectDisplay: null,
      selectedProjectOptionId: "",
      selectedModelDisplay: null,
      selectedThinkingDisplay: null,
      archiveOnFinish: true,
      isolation: "local",
      effectiveIsolation: "local",
      providerResolutionByServerId: {},
    });
  });

  it("derives the host to project to model disclosure chain from model state", () => {
    const form = open({
      mode: "create",
      defaults: { serverId: "host-a", projectTargets: PROJECT_TARGETS, preferences: {} },
    });

    expect(form.getState().disclosure).toEqual({
      showProjectField: true,
      showModelField: false,
      showThinkingField: false,
      showModeField: false,
      showIsolationField: false,
      showArchiveOnFinishField: false,
    });

    form.setProject(buildProjectOptionId("host-a", "project-a"), { label: "Project A" });

    expect(form.getState().disclosure).toEqual({
      showProjectField: true,
      showModelField: true,
      showThinkingField: false,
      showModeField: false,
      showIsolationField: true,
      showArchiveOnFinishField: true,
    });

    form.applyProviderSnapshot("host-a", providerSnapshot(HOST_B_MODELS));
    form.setModel("mock", "model-b");

    expect(form.getState().disclosure).toEqual({
      showProjectField: true,
      showModelField: true,
      showThinkingField: true,
      showModeField: true,
      showIsolationField: true,
      showArchiveOnFinishField: true,
    });
  });

  it("offers isolation for a Git project before any workspace is opened", () => {
    const { projects } = buildProjects({
      hosts: [
        {
          serverId: "host-a",
          serverName: "Host A",
          isOnline: true,
          projects: [
            {
              projectId: "repo",
              projectKey: null,
              projectDisplayName: "Repo",
              projectCustomName: null,
              projectRootPath: "/tmp/repo",
              projectKind: "git",
            },
          ],
          workspaces: [],
        },
      ],
    });
    const projectTargets = buildScheduleProjectTargets(projects);
    const form = open({
      mode: "create",
      defaults: { serverId: "host-a", projectTargets, preferences: {} },
    });
    form.setProject(projectTargets[0]!.optionId, { label: "Repo" });
    expect(form.getState().disclosure.showIsolationField).toBe(true);
    form.setIsolation("worktree");
    expect(form.getState().submitIsolation).toBe("worktree");
  });

  it("hides isolation unless the selected project can create a worktree", () => {
    const nonGitTarget = target({
      serverId: "host-a",
      projectKey: "plain-project",
      projectName: "Plain Project",
      cwd: "/tmp/plain",
      isGit: false,
    });
    const nonGit = open({
      mode: "create",
      defaults: { serverId: "host-a", projectTargets: [nonGitTarget], preferences: {} },
    });

    nonGit.setProject(nonGitTarget.optionId, { label: "Plain Project" });

    expect(nonGit.getState().disclosure).toMatchObject({
      showIsolationField: false,
      showArchiveOnFinishField: true,
    });

    const gitTarget = target({
      serverId: "host-a",
      projectKey: "git-project",
      projectName: "Git Project",
      cwd: "/tmp/git",
      isGit: true,
    });
    const unsupportedHost = openWithHosts({
      mode: "create",
      hosts: [{ serverId: "host-a", label: "Host A" }],
      defaults: { serverId: "host-a", projectTargets: [gitTarget], preferences: {} },
    });

    unsupportedHost.setProject(gitTarget.optionId, { label: "Git Project" });

    expect(unsupportedHost.getState().disclosure).toMatchObject({
      showIsolationField: false,
      showArchiveOnFinishField: false,
    });
    expect(
      Object.prototype.hasOwnProperty.call(unsupportedHost.getState(), "submitIsolation"),
    ).toBe(true);
    expect(
      Object.prototype.hasOwnProperty.call(unsupportedHost.getState(), "submitArchiveOnFinish"),
    ).toBe(true);
    expect(
      (unsupportedHost.getState() as unknown as { submitIsolation?: string }).submitIsolation,
    ).toBeUndefined();
    expect(
      (unsupportedHost.getState() as unknown as { submitArchiveOnFinish?: boolean })
        .submitArchiveOnFinish,
    ).toBeUndefined();
  });

  it("shows modes for providers without selectable models", () => {
    const form = open({
      mode: "create",
      defaults: { serverId: "host-a", projectTargets: PROJECT_TARGETS, preferences: {} },
    });

    form.setProject(buildProjectOptionId("host-a", "project-a"), { label: "Project A" });
    form.applyProviderSnapshot("host-a", providerSnapshot([]));
    form.setModel("mock", "");

    expect(form.getState()).toMatchObject({
      selectedProvider: "mock",
      selectedModel: "",
      disclosure: {
        showModeField: true,
        showThinkingField: false,
      },
    });
  });

  it("preserves stored worktree isolation until host resolution proves it unavailable", () => {
    const nonGitTarget = target({
      serverId: "host-b",
      projectKey: "plain-project",
      projectName: "Plain Project",
      cwd: "/repo/b",
      isGit: false,
    });
    const form = open({
      mode: "edit",
      schedule: scheduleOnHost({
        serverId: "host-b",
        serverName: "Host B",
        cwd: "/repo/b",
        model: "model-b",
      }),
      defaults: { serverId: null, projectTargets: [nonGitTarget], preferences: {} },
    });

    expect(form.getState()).toMatchObject({
      isolation: "worktree",
      effectiveIsolation: "worktree",
      canUseWorktreeIsolation: false,
      providerResolutionByServerId: { "host-b": "pending" },
    });

    form.applyProviderSnapshot("host-b", providerSnapshot(HOST_B_MODELS));

    expect(form.getState()).toMatchObject({
      isolation: "worktree",
      effectiveIsolation: "local",
      canUseWorktreeIsolation: false,
      providerResolutionByServerId: { "host-b": "complete" },
    });
  });

  it("displays a representable legacy interval without submitting a cadence change", () => {
    const form = open({
      mode: "edit",
      schedule: scheduleOnHost({
        serverId: "host-a",
        serverName: "Host A",
        cwd: "/repo/a",
        model: "model-a",
        cadence: { type: "every", everyMs: 60_000 },
      }),
      defaults: {
        serverId: null,
        projectTargets: PROJECT_TARGETS,
        preferences: {},
        timezone: "Europe/Madrid",
      },
    });

    expect(form.getState().cadence).toEqual({
      type: "cron",
      expression: "* * * * *",
      timezone: "Europe/Madrid",
    });
    form.setName("Renamed without touching cadence");

    expect(form.getState().submitCadence).toBeUndefined();
  });

  it("does not rewrite an unrepresentable legacy interval until cadence changes", () => {
    const originalCadence = { type: "every" as const, everyMs: 90 * 60_000 };
    const form = open({
      mode: "edit",
      schedule: scheduleOnHost({
        serverId: "host-a",
        serverName: "Host A",
        cwd: "/repo/a",
        model: "model-a",
        cadence: originalCadence,
      }),
      defaults: {
        serverId: null,
        projectTargets: PROJECT_TARGETS,
        preferences: {},
        timezone: "Europe/Madrid",
      },
    });

    expect(form.getState().cadence).toEqual({
      type: "cron",
      expression: "*/59 * * * *",
      timezone: "Europe/Madrid",
    });

    form.setName("Renamed without touching cadence");

    expect(form.getState().submitCadence).toBeUndefined();

    form.setCadence({
      type: "cron",
      expression: "0 9 * * *",
      timezone: "Europe/Madrid",
    });

    expect(form.getState().submitCadence).toEqual({
      type: "cron",
      expression: "0 9 * * *",
      timezone: "Europe/Madrid",
    });
  });

  it("requires a cron choice before updating a legacy heartbeat", () => {
    const form = open({
      mode: "edit",
      schedule: heartbeatOnHost({ type: "every", everyMs: 90 * 60_000 }),
      defaults: {
        serverId: null,
        projectTargets: PROJECT_TARGETS,
        preferences: {},
        timezone: "Europe/Madrid",
      },
    });

    expect(form.getState()).toMatchObject({ targetKind: "agent", canSubmit: false });

    form.setCadence({ type: "cron", expression: "0 9 * * *", timezone: "Europe/Madrid" });

    expect(form.getState()).toMatchObject({
      submitCadence: { type: "cron", expression: "0 9 * * *", timezone: "Europe/Madrid" },
      canSubmit: true,
    });
  });

  it("clears provider selection while resolving a different project", () => {
    const form = open({
      mode: "create",
      defaults: { serverId: "host-a", projectTargets: PROJECT_TARGETS, preferences: {} },
    });
    form.setPrompt("Run on a selected project.");
    form.setProject(buildProjectOptionId("host-a", "project-a"), { label: "Project A" });
    form.applyProviderSnapshot("host-a", providerSnapshot(HOST_A_MODELS));
    form.setModel("mock", "model-a");

    expect(form.getState()).toMatchObject({
      selectedServerId: "host-a",
      workingDir: "/repo/a",
      selectedProvider: "mock",
      selectedModel: "model-a",
      canSubmit: true,
    });

    form.setProject(buildProjectOptionId("host-b", "project-b"), { label: "Project B" });

    expect(form.getState()).toMatchObject({
      selectedServerId: "host-b",
      workingDir: "/repo/b",
      selectedProvider: null,
      selectedModel: "",
      modelSelectorProviders: [],
      canSubmit: false,
      providerResolutionByServerId: { "host-a": "complete", "host-b": "pending" },
      providerSnapshotRequest: { serverId: "host-b", cwd: "/repo/b" },
    });

    form.applyProviderSnapshot("host-b", providerSnapshot(HOST_B_MODELS));

    expect(form.getState()).toMatchObject({
      selectedServerId: "host-b",
      selectedProvider: null,
      selectedModel: "",
      providerResolutionByServerId: { "host-a": "complete", "host-b": "complete" },
      providerSnapshotRequest: null,
      modelSelectorProviders: [expect.objectContaining({ id: "mock", label: "Mock" })],
    });
  });

  it("applies new project targets without resetting selected values", () => {
    const projectA = PROJECT_TARGETS[0];
    const form = open({
      mode: "create",
      defaults: { serverId: "host-a", projectTargets: [projectA], preferences: {} },
    });
    form.setName("Draft name");
    form.setPrompt("Draft prompt");
    form.setProject(projectA.optionId, { label: "Project A" });

    form.applyProjectTargets([
      projectA,
      target({
        serverId: "host-a",
        projectKey: "project-c",
        projectName: "Project C",
        cwd: "/repo/c",
      }),
    ]);

    expect(form.getState()).toMatchObject({
      name: "Draft name",
      prompt: "Draft prompt",
      selectedServerId: "host-a",
      workingDir: "/repo/a",
      projectDisplay: { label: "Project A" },
      selectedProjectOptionId: projectA.optionId,
      projectOptions: [
        {
          id: projectA.optionId,
          value: projectA.optionId,
          label: "Project A",
          testID: "schedule-project-option-project-a",
        },
        {
          id: buildProjectOptionId("host-a", "project-c"),
          value: buildProjectOptionId("host-a", "project-c"),
          label: "Project C",
          testID: "schedule-project-option-project-c",
        },
      ],
    });
  });

  it("tells same-name projects apart by their folders", () => {
    const form = open({
      mode: "create",
      defaults: {
        serverId: "host-a",
        projectTargets: [
          target({ serverId: "host-a", projectKey: "a", projectName: "repo1", cwd: "/x/a/repo1" }),
          target({ serverId: "host-a", projectKey: "b", projectName: "repo1", cwd: "/x/b/repo1" }),
          target({ serverId: "host-a", projectKey: "c", projectName: "repo2", cwd: "/x/c/repo2" }),
        ],
        preferences: {},
      },
    });

    expect(form.getState().projectOptions.map((option) => option.label)).toEqual([
      "repo1 · a",
      "repo1 · b",
      "repo2",
    ]);
  });

  it("blocks submit while Max runs is not a whole number above 0", () => {
    const form = open({
      mode: "create",
      defaults: { serverId: "host-a", projectTargets: PROJECT_TARGETS, preferences: {} },
    });
    form.setPrompt("Run on a selected project.");
    form.setProject(buildProjectOptionId("host-a", "project-a"), { label: "Project A" });
    form.applyProviderSnapshot("host-a", providerSnapshot(HOST_A_MODELS));
    form.setModel("mock", "model-a");
    expect(form.getState()).toMatchObject({ maxRunsError: null, canSubmit: true });

    for (const raw of ["-5", "0", "abc", "2.5"]) {
      form.setMaxRuns(raw);
      expect(form.getState()).toMatchObject({ maxRunsError: MAX_RUNS_ERROR, canSubmit: false });
    }

    form.setMaxRuns("3");
    expect(form.getState()).toMatchObject({ maxRunsError: null, canSubmit: true });
    form.setMaxRuns("");
    expect(form.getState()).toMatchObject({ maxRunsError: null, canSubmit: true });
  });

  it("names the first thing a new schedule still needs", () => {
    const form = open({
      mode: "create",
      defaults: { serverId: "host-a", projectTargets: PROJECT_TARGETS, preferences: {} },
    });
    expect(form.getState()).toMatchObject({ submitBlocker: "prompt", canSubmit: false });

    form.setPrompt("Run on a selected project.");
    expect(form.getState()).toMatchObject({ submitBlocker: "project", canSubmit: false });

    form.setProject(buildProjectOptionId("host-a", "project-a"), { label: "Project A" });
    form.applyProviderSnapshot("host-a", providerSnapshot(HOST_A_MODELS));
    expect(form.getState()).toMatchObject({ submitBlocker: "model", canSubmit: false });

    form.setModel("mock", "model-a");
    expect(form.getState()).toMatchObject({ submitBlocker: null, canSubmit: true });
  });

  it("hydrates an edited schedule's project label when its host targets arrive", () => {
    const form = open({
      mode: "edit",
      schedule: scheduleOnHost({
        serverId: "host-b",
        serverName: "Host B",
        cwd: "/repo/b",
        model: "model-b",
      }),
      defaults: { serverId: null, projectTargets: [], preferences: {} },
    });

    expect(form.getState().projectDisplay).toEqual({ label: "/repo/b" });

    form.applyProjectTargets(PROJECT_TARGETS);

    expect(form.getState()).toMatchObject({
      projectDisplay: { label: "Project B" },
      selectedProjectOptionId: buildProjectOptionId("host-b", "project-b"),
    });
  });

  it("hydrates late create preferences without overwriting user changes or edited schedules", () => {
    const savedPreferences: FormPreferences = {
      provider: "mock",
      providerPreferences: {
        mock: {
          model: "model-b",
          mode: "load-test",
          thinkingByModel: { "model-b": "high" },
        },
      },
      isolation: "worktree",
    };

    const create = open({
      mode: "create",
      defaults: { serverId: "host-a", projectTargets: PROJECT_TARGETS, preferences: {} },
    });
    create.applyProviderSnapshot("host-a", providerSnapshot(ALL_MODELS));

    applyPreferences(create, savedPreferences);

    expect(create.getState()).toMatchObject({
      selectedProvider: "mock",
      selectedModel: "model-b",
      selectedMode: "load-test",
      selectedThinkingOptionId: "high",
      isolation: "worktree",
    });

    const userEdited = open({
      mode: "create",
      defaults: { serverId: "host-a", projectTargets: PROJECT_TARGETS, preferences: {} },
    });
    userEdited.applyProviderSnapshot("host-a", providerSnapshot(ALL_MODELS));
    userEdited.setModel("mock", "model-a");
    userEdited.setIsolation("local");

    applyPreferences(userEdited, savedPreferences);

    expect(userEdited.getState()).toMatchObject({
      selectedProvider: "mock",
      selectedModel: "model-a",
      isolation: "local",
    });

    const edit = open({
      mode: "edit",
      schedule: scheduleOnHost({
        serverId: "host-a",
        serverName: "Host A",
        cwd: "/repo/a",
        model: "model-a",
      }),
      defaults: { serverId: null, projectTargets: PROJECT_TARGETS, preferences: {} },
    });
    edit.applyProviderSnapshot("host-a", providerSnapshot(ALL_MODELS));

    applyPreferences(edit, { ...savedPreferences, isolation: "local" });

    expect(edit.getState()).toMatchObject({
      selectedProvider: "mock",
      selectedModel: "model-a",
      selectedMode: "load-test",
      isolation: "worktree",
    });
  });
});

describe("closing the schedule form", () => {
  it("rule: asks exactly while a value he typed differs from the one the form opened with", () => {
    assertProperty(
      property(
        constantFrom("setName" as const, "setPrompt" as const, "setMaxRuns" as const),
        string({ maxLength: 3 }),
        (edit, value) => {
          const model = open({
            mode: "create",
            defaults: { serverId: "host-a", projectTargets: PROJECT_TARGETS, preferences: {} },
          });
          expect(model.hasTypedChanges()).toBe(false);
          model[edit](value);
          expect(model.hasTypedChanges()).toBe(value !== "");
          model[edit]("");
          expect(model.hasTypedChanges()).toBe(false);
        },
      ),
    );
  });
});
