import type { WorkspaceDescriptorPayload } from "@getpaseo/protocol/messages";
import {
  array,
  assert as assertProperty,
  constantFrom,
  property,
  record,
  uniqueArray,
} from "fast-check";
import { describe, expect, test } from "vitest";
import { DirectorySyncService } from "./index.js";

function project(projectId: string, name: string) {
  return {
    projectId,
    projectDisplayName: name,
    projectRootPath: `/${projectId}`,
    projectKind: "git" as const,
  };
}

interface Entry {
  id: string;
  name: string;
}

type AgentDirectoryEntry =
  Parameters<DirectorySyncService["synchronizeAgents"]>[0] extends Iterable<infer Item>
    ? Item
    : never;

function list(
  service: DirectorySyncService,
  collection: "projects" | "workspaces" | "agents",
  entries: Entry[],
  device: object,
): void {
  if (collection === "projects") {
    const projects = entries.map(({ id, name }) => project(id, name));
    service.synchronizeProjects(projects, {}, device);
  } else if (collection === "workspaces") {
    service.synchronizeWorkspaces(entries as WorkspaceDescriptorPayload[], {}, true, device);
  } else {
    const agents = entries.map((agent) => ({ agent }) as unknown as AgentDirectoryEntry);
    service.synchronizeAgents(agents, {}, true, device);
  }
}

function changedIds(before: Entry[], after: Entry[]): string[] {
  const names = (entries: Entry[]) => new Map(entries.map(({ id, name }) => [id, name]));
  const [was, is] = [names(before), names(after)];
  return [...new Set([...was.keys(), ...is.keys()])]
    .filter((id) => was.get(id) !== is.get(id))
    .sort();
}

test("rule: every project, workspace and chat one device finds changed is told to the other devices", () => {
  const listing = record({
    collection: constantFrom("projects", "workspaces", "agents"),
    entries: uniqueArray(
      record({ id: constantFrom("a", "b", "c"), name: constantFrom("Old", "New") }),
      { selector: ({ id }) => id },
    ),
    device: constantFrom({ name: "phone" }, { name: "laptop" }),
  });
  assertProperty(
    property(array(listing, { maxLength: 12 }), (listings) => {
      const service = new DirectorySyncService("generation");
      const told: unknown[] = [];
      service.observeSnapshotChanges((change, foundBy) => {
        told.push({ ...change, ids: [...change.ids].sort(), foundBy });
      });
      const last = new Map<string, Entry[]>();
      const expected: unknown[] = [];
      for (const { collection, entries, device } of listings) {
        const before = last.get(collection);
        // Nobody has listed before the first time, so nobody can have missed a change.
        const ids = before ? changedIds(before, entries) : [];
        if (ids.length > 0) expected.push({ collection, ids, foundBy: device });
        last.set(collection, entries);
        list(service, collection, entries, device);
      }
      expect(told).toEqual(expected);
    }),
  );
});

describe("DirectorySyncService", () => {
  test("owns sequencing and returns wire-ready latest project changes", () => {
    const service = new DirectorySyncService("generation");
    expect(service.synchronizeProjects([project("one", "One")], {}).sync).toMatchObject({
      mode: "snapshot",
      headSeq: 1,
    });

    service.sequenceProjectUpdate({ kind: "upsert", project: project("one", "Renamed") }, true);
    service.sequenceProjectUpdate({ kind: "upsert", project: project("one", "Latest") }, true);
    expect(
      service.synchronizeProjects([project("one", "Latest")], {
        generation: "generation",
        afterSeq: 1,
      }),
    ).toEqual({
      projects: [{ ...project("one", "Latest"), syncSeq: 3 }],
      sync: { generation: "generation", mode: "changes", headSeq: 3, removals: [] },
    });
  });

  test("sequences a hard project removal once", () => {
    const service = new DirectorySyncService("generation");
    service.synchronizeProjects([project("one", "One")], {});
    const update = { kind: "remove" as const, projectId: "one" };
    expect(service.sequenceProjectUpdate(update, true)).toEqual({
      ...update,
      generation: "generation",
      seq: 2,
    });
    expect(service.sequenceProjectUpdate(update, true)).toEqual({
      ...update,
      generation: "generation",
      seq: 2,
    });
    expect(
      service.synchronizeProjects([], { generation: "generation", afterSeq: 1 }).sync.removals,
    ).toEqual([{ id: "one", seq: 2 }]);
  });

  test("keeps one daemon-wide version for repeated observations", () => {
    const service = new DirectorySyncService("generation");
    const update = { kind: "upsert" as const, project: project("one", "One") };
    const sequenced = { ...update, generation: "generation", seq: 1 };
    expect(service.sequenceProjectUpdate(update, true)).toEqual(sequenced);
    expect(service.sequenceProjectUpdate(update, true)).toEqual(sequenced);
  });

  test("sequences only the project whose effective icon changed", () => {
    const service = new DirectorySyncService("generation");
    const one = { ...project("one", "One"), projectIconRevision: "icon-a" };
    const two = { ...project("two", "Two"), projectIconRevision: "icon-a" };
    service.synchronizeProjects([one, two], {});
    const changed = { ...one, projectIconRevision: "icon-b" };
    service.sequenceProjectUpdate({ kind: "upsert", project: changed }, true);

    expect(
      service.synchronizeProjects([changed, two], {
        generation: "generation",
        afterSeq: 2,
      }),
    ).toEqual({
      projects: [{ ...changed, syncSeq: 3 }],
      sync: { generation: "generation", mode: "changes", headSeq: 3, removals: [] },
    });
  });

  test("falls back to a snapshot when the daemon generation changes", () => {
    const service = new DirectorySyncService("new-generation");
    const read = service.synchronizeProjects([project("one", "One")], {
      generation: "old-generation",
      afterSeq: 10,
    });
    expect(read.sync).toMatchObject({
      mode: "snapshot",
      reason: "generation_changed",
      headSeq: 1,
    });
  });

  test("announces only what a snapshot changed after the first one seeded the collection", () => {
    const service = new DirectorySyncService("generation");
    const heard: unknown[] = [];
    service.observeSnapshotChanges((change, origin) => heard.push({ ...change, origin }));
    const lister = {};
    // Live updates before the first snapshot leave nothing a client cursor could have skipped.
    service.sequenceProjectUpdate({ kind: "upsert", project: project("one", "One") }, true);
    service.synchronizeProjects([project("one", "One"), project("two", "Two")], {}, lister);
    service.synchronizeProjects([project("one", "One"), project("two", "Two")], {}, lister);
    expect(heard).toEqual([]);

    service.synchronizeProjects([project("one", "Renamed")], {}, lister);
    expect(heard).toEqual([{ collection: "projects", ids: ["one", "two"], origin: lister }]);
  });
});
