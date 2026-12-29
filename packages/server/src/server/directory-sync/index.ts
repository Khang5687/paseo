import { randomUUID } from "node:crypto";
import type {
  AgentSnapshotPayload,
  ProjectPlacementPayload,
  SessionOutboundMessage,
  WorkspaceDescriptorPayload,
  WorkspaceProjectDescriptorPayload,
} from "@getpaseo/protocol/messages";
import type { BackgroundVisibility } from "../agent/directory.js";
import { type CollectionRead, VersionedCollection } from "../sync/versioned-collection.js";

interface AgentDirectoryEntry {
  agent: AgentSnapshotPayload;
  project: ProjectPlacementPayload | null;
}

interface DirectorySyncCursor {
  generation?: string;
  afterSeq?: number;
}

interface DirectoryVersion {
  generation: string;
  seq: number;
}

type ProjectUpdate = Extract<SessionOutboundMessage, { type: "project.update" }>;
type ProjectListResponse = Extract<
  SessionOutboundMessage,
  { type: "project.list.response" }
>["payload"];
type FetchWorkspacesResponse = Extract<
  SessionOutboundMessage,
  { type: "fetch_workspaces_response" }
>["payload"];
type FetchAgentsResponse = Extract<
  SessionOutboundMessage,
  { type: "fetch_agents_response" }
>["payload"];

/** Entries of one collection a snapshot found changed, with nothing live announcing them. */
export interface SnapshotChange {
  collection: "projects" | "workspaces" | "agents";
  ids: string[];
}
type SnapshotChangeListener = (change: SnapshotChange, origin: object | undefined) => void;

/** Daemon-global latest-state sequence owner for the active app directory. */
export class DirectorySyncService {
  private readonly generation: string;
  private readonly projects = new VersionedCollection<WorkspaceProjectDescriptorPayload>({
    getId: (project) => project.projectId,
  });
  private readonly workspaces = new VersionedCollection<WorkspaceDescriptorPayload>({
    getId: (workspace) => workspace.id,
  });
  private readonly agents = new VersionedCollection<AgentDirectoryEntry>({
    getId: (entry) => entry.agent.id,
  });
  private readonly snapshotChangeListeners = new Set<SnapshotChangeListener>();
  // Collections a full snapshot has seeded. Every cursor a client holds comes from a sequenced
  // read, or a live update after one, so before the first snapshot no change can be skipped.
  private readonly seeded = new Set<SnapshotChange["collection"]>();

  constructor(generation = randomUUID()) {
    this.generation = generation;
  }

  /**
   * Hears entries a `synchronize*` snapshot found changed that no live update announced, such as
   * an icon file appearing under a project root or a project rename moving an agent's placement.
   * Each change takes a sequence number, so a session that never hears it skips it for good once
   * a later live update moves its cursor. Listeners re-run their live path for these ids.
   */
  observeSnapshotChanges(listener: SnapshotChangeListener): () => void {
    this.snapshotChangeListeners.add(listener);
    return () => this.snapshotChangeListeners.delete(listener);
  }

  synchronizeProjects(
    snapshot: Iterable<WorkspaceProjectDescriptorPayload>,
    cursor: DirectorySyncCursor,
    origin?: object,
  ): Pick<ProjectListResponse, "projects" | "sync"> {
    this.replaceAll("projects", this.projects, snapshot, origin);
    const read = this.read(this.projects, cursor);
    return {
      projects: read.values.map(({ seq, value }) => ({ ...value, syncSeq: seq })),
      sync: this.metadata(read),
    };
  }

  synchronizeWorkspaces(
    snapshot: Iterable<WorkspaceDescriptorPayload>,
    cursor: DirectorySyncCursor,
    includeBackground: BackgroundVisibility = false,
    origin?: object,
  ): Pick<FetchWorkspacesResponse, "entries" | "emptyProjects" | "pageInfo" | "sync"> {
    this.replaceAll("workspaces", this.workspaces, snapshot, origin);
    const read = this.read(this.workspaces, cursor, includeBackground);
    return {
      entries: read.values.map(({ seq, value }) => ({ ...value, syncSeq: seq })),
      emptyProjects: [],
      pageInfo: { nextCursor: null, prevCursor: null, hasMore: false },
      sync: this.metadata(read, includeBackground),
    };
  }

  synchronizeAgents(
    snapshot: Iterable<AgentDirectoryEntry>,
    cursor: DirectorySyncCursor,
    includeBackground: BackgroundVisibility = false,
    origin?: object,
  ): Pick<FetchAgentsResponse, "entries" | "pageInfo" | "sync"> {
    this.replaceAll("agents", this.agents, snapshot, origin);
    const read = this.read(this.agents, cursor, includeBackground);
    return {
      entries: read.values.map(({ seq, value }) => ({ ...value, syncSeq: seq })),
      pageInfo: { nextCursor: null, prevCursor: null, hasMore: false },
      sync: this.metadata(read, includeBackground),
    };
  }

  sequenceProjectUpdate(
    update: ProjectUpdate["payload"],
    includeSequence: boolean,
  ): ProjectUpdate["payload"] {
    if (!includeSequence) {
      return update;
    }
    if (update.kind === "upsert") {
      this.projects.replace(update.project);
    } else {
      this.projects.remove(update.projectId);
    }
    const id = update.kind === "upsert" ? update.project.projectId : update.projectId;
    return this.withVersion(update, includeSequence, this.version(this.projects, id));
  }

  sequenceWorkspaceUpdate<T extends object>(
    payload: T,
    value: WorkspaceDescriptorPayload | null,
    id: string,
    includeSequence: boolean,
    includeBackground: BackgroundVisibility = false,
  ): T & Partial<DirectoryVersion> {
    if (!includeSequence) {
      return payload;
    }
    if (value) {
      this.workspaces.replace(value);
    } else {
      this.workspaces.remove(id);
    }
    return this.withVersion(
      payload,
      includeSequence,
      this.version(this.workspaces, id),
      includeBackground,
    );
  }

  sequenceAgentUpdate<T extends object>(
    payload: T,
    value: AgentDirectoryEntry | null,
    id: string,
    includeSequence: boolean,
    includeBackground: BackgroundVisibility = false,
  ): T & Partial<DirectoryVersion> {
    if (!includeSequence) {
      return payload;
    }
    if (value) {
      this.agents.replace(value);
    } else {
      this.agents.remove(id);
    }
    return this.withVersion(
      payload,
      includeSequence,
      this.version(this.agents, id),
      includeBackground,
    );
  }

  private replaceAll<T>(
    collection: SnapshotChange["collection"],
    values: VersionedCollection<T>,
    snapshot: Iterable<T>,
    origin: object | undefined,
  ): void {
    const changes = values.replaceAll(snapshot);
    if (!this.seeded.has(collection)) {
      this.seeded.add(collection);
      return;
    }
    if (changes.upserts.length === 0 && changes.removals.length === 0) return;
    const change: SnapshotChange = {
      collection,
      ids: [
        ...changes.upserts.map(({ value }) => values.idOf(value)),
        ...changes.removals.map(({ id }) => id),
      ],
    };
    for (const listener of this.snapshotChangeListeners) listener(change, origin);
  }

  private metadata(
    read: CollectionRead<unknown, "generation_changed">,
    includeBackground: BackgroundVisibility = false,
  ) {
    return {
      generation: this.generationFor(includeBackground),
      headSeq: read.headSeq,
      mode: read.mode,
      ...(read.reason ? { reason: read.reason } : {}),
      removals: read.removals,
    };
  }

  private withVersion<T extends object>(
    payload: T,
    includeSequence: boolean,
    version: DirectoryVersion | null,
    includeBackground: BackgroundVisibility = false,
  ): T & Partial<DirectoryVersion> {
    return version && includeSequence
      ? { ...payload, ...version, generation: this.generationFor(includeBackground) }
      : payload;
  }

  private read<T>(
    collection: VersionedCollection<T>,
    cursor: DirectorySyncCursor,
    includeBackground: BackgroundVisibility = false,
  ): CollectionRead<T, "generation_changed"> {
    if (cursor.generation !== this.generationFor(includeBackground)) {
      return collection.readSnapshot(
        cursor.generation === undefined ? "no_cursor" : "generation_changed",
      );
    }
    if (cursor.afterSeq === undefined) {
      return collection.readSnapshot("no_cursor");
    }
    return collection.readAfter(cursor.afterSeq);
  }

  // Each visibility scope admits a different subset, so cursors never cross scopes.
  private generationFor(includeBackground: BackgroundVisibility): string {
    if (includeBackground === "workspaces") return `${this.generation}:background-workspaces`;
    return includeBackground ? `${this.generation}:background` : this.generation;
  }

  private version<T>(collection: VersionedCollection<T>, id: string): DirectoryVersion | null {
    const seq = collection.sequenceFor(id);
    return seq === null ? null : { generation: this.generation, seq };
  }
}
