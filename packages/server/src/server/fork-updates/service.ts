import { readFile, stat } from "node:fs/promises";
import type pino from "pino";
import { z } from "zod";
import type { PushPayload } from "../push/index.js";
import { writePrivateFileAtomicSync } from "../private-files.js";
import {
  parseForkFeed,
  resolveForkUpdate,
  type ForkFeed,
  type ForkUpdatePlatform,
  type ForkFeedBuild,
  type ForkUpdateResolution,
} from "./feed.js";

// Fork-only (Khang5687/paseo). Serves the fork update feed to the apps and pushes "Paseo update
// ready" to fork phones once per new phone build. See docs/fork-updates.md.

// A phone that has not asked for this long gets no more update pushes.
const PHONE_FORGET_MS = 60 * 24 * 60 * 60 * 1000;
const POLL_MS = 60 * 1000;

const StoredPhoneSchema = z.object({
  token: z.string().min(1),
  sha: z.string(),
  lastSeenAt: z.number(),
  // The newest build this phone was told about, by push or by asking.
  notifiedBuildId: z.string().nullable(),
});
const StoredStateSchema = z.object({ phones: z.array(z.unknown()) });
type StoredPhone = z.infer<typeof StoredPhoneSchema>;

export interface ForkUpdatesDeps {
  /** The feed file; usually ~/.paseo-fork-build/updates.json on the build host. */
  feedPath: string;
  /** Where the phones that asked are kept; null keeps them in memory (tests). */
  statePath: string | null;
  serverId: string;
  sendPush: (tokens: string[], payload: PushPayload) => Promise<void>;
  logger: pino.Logger;
  now?: () => number;
}

export interface ForkUpdateStatus extends ForkUpdateResolution {
  /** False when this host has no feed: it is not the build host. */
  feed: boolean;
  /** Every build the feed keeps, newest first. */
  builds: ForkFeedBuild[];
}

/** "Nov 30 · 08:56" in this host's time zone, as the build list and the push say it. */
export function formatForkBuildLabel(builtAt: string, timeZone?: string): string {
  const date = new Date(builtAt);
  if (Number.isNaN(date.getTime())) return builtAt;
  const parts = new Intl.DateTimeFormat("en-US", {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
    timeZone,
  }).formatToParts(date);
  const part = (type: Intl.DateTimeFormatPartTypes) =>
    parts.find((entry) => entry.type === type)?.value ?? "";
  return `${part("month")} ${part("day")} · ${part("hour")}:${part("minute")}`;
}

export function forkUpdatePushPayload(input: {
  serverId: string;
  buildId: string;
  builtAt: string;
  changes: number;
}): PushPayload {
  const count = input.changes === 1 ? "1 change" : `${input.changes} changes`;
  return {
    title: "Paseo update ready",
    body: `Build ${formatForkBuildLabel(input.builtAt)} · ${count}. Tap to update.`,
    // Read by the app's notification router (notification-open): opens the update.
    data: { serverId: input.serverId, forkUpdate: input.buildId },
  };
}

export class ForkUpdatesService {
  private feed: ForkFeed | null = null;
  private feedMtimeMs: number | null = null;
  private phones = new Map<string, StoredPhone>();
  private timer: ReturnType<typeof setInterval> | null = null;
  private readonly now: () => number;
  // Feed reads and phone updates run one at a time, so a build is seen, and pushed, once.
  private queue: Promise<unknown>;

  constructor(private readonly deps: ForkUpdatesDeps) {
    this.now = deps.now ?? Date.now;
    this.queue = this.restorePhones().then(() => this.reloadFeed());
  }

  /**
   * Watches the feed; each new build tells the phones that are behind. Runs one pass at once, for
   * a build that landed while this host was down.
   */
  start(): void {
    if (this.timer) return;
    void this.serialize(() => this.notifyPhones());
    this.timer = setInterval(() => void this.poll(), POLL_MS);
    this.timer.unref?.();
  }

  stop(): void {
    clearInterval(this.timer ?? undefined);
    this.timer = null;
  }

  /** Rereads the feed when it changed, then pushes to the phones a new build leaves behind. */
  poll(): Promise<void> {
    return this.serialize(async () => {
      if (await this.reloadFeed()) await this.notifyPhones();
    });
  }

  status(input: {
    platform: ForkUpdatePlatform;
    sha: string;
    pushToken?: string;
  }): Promise<ForkUpdateStatus> {
    return this.serialize(async () => {
      const changed = await this.reloadFeed();
      if (!this.feed) {
        return { feed: false, newest: null, updateAvailable: false, changes: [], builds: [] };
      }
      const resolution = resolveForkUpdate(this.feed, input);
      const token = input.pushToken?.trim();
      if (input.platform === "android" && token) {
        // An app that asked already shows the card; the push is for the next build.
        const previous = this.phones.get(token);
        this.phones.set(token, {
          token,
          sha: input.sha,
          lastSeenAt: this.now(),
          notifiedBuildId: resolution.updateAvailable
            ? (resolution.newest?.id ?? null)
            : (previous?.notifiedBuildId ?? null),
        });
        this.persistPhones();
      }
      // A build this read found first still reaches the other phones; the answer does not wait.
      if (changed) void this.notifyPhones();
      return { feed: true, ...resolution, builds: this.feed.builds };
    });
  }

  /** The push service said the token is dead. */
  forgetToken(token: string): void {
    if (this.phones.delete(token.trim())) this.persistPhones();
  }

  private serialize<T>(run: () => Promise<T>): Promise<T> {
    const next = this.queue.then(run);
    this.queue = next.catch(() => undefined);
    return next;
  }

  private async notifyPhones(): Promise<void> {
    const feed = this.feed;
    if (!feed) return;
    const cutoff = this.now() - PHONE_FORGET_MS;
    const sends: Promise<void>[] = [];
    for (const phone of this.phones.values()) {
      if (phone.lastSeenAt < cutoff) continue;
      const resolution = resolveForkUpdate(feed, { platform: "android", sha: phone.sha });
      const newest = resolution.newest;
      if (!resolution.updateAvailable || !newest || phone.notifiedBuildId === newest.id) continue;
      phone.notifiedBuildId = newest.id;
      const payload = forkUpdatePushPayload({
        serverId: this.deps.serverId,
        buildId: newest.id,
        builtAt: newest.builtAt,
        changes: resolution.changes.length,
      });
      sends.push(
        this.deps.sendPush([phone.token], payload).catch((err: unknown) => {
          this.deps.logger.warn({ err }, "Failed to push a fork update");
        }),
      );
    }
    if (sends.length === 0) return;
    this.persistPhones();
    this.deps.logger.info({ phones: sends.length }, "Pushed a fork update");
    await Promise.all(sends);
  }

  /** True when the feed changed since the last read. A feed that cannot be read counts as none. */
  private async reloadFeed(): Promise<boolean> {
    const mtimeMs = await stat(this.deps.feedPath).then(
      (stats) => stats.mtimeMs,
      () => null,
    );
    if (mtimeMs === this.feedMtimeMs) return false;
    this.feedMtimeMs = mtimeMs;
    if (mtimeMs === null) {
      this.feed = null;
      return true;
    }
    try {
      this.feed = parseForkFeed(await readFile(this.deps.feedPath, "utf8"));
    } catch (err) {
      this.deps.logger.warn({ err, feedPath: this.deps.feedPath }, "Fork update feed unreadable");
      this.feed = null;
    }
    return true;
  }

  private async restorePhones(): Promise<void> {
    const statePath = this.deps.statePath;
    if (!statePath) return;
    let stored: readonly unknown[] = [];
    try {
      stored = StoredStateSchema.parse(JSON.parse(await readFile(statePath, "utf8"))).phones;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
        this.deps.logger.warn({ err: error }, "Failed to load fork update phones");
      }
    }
    for (const value of stored) {
      const parsed = StoredPhoneSchema.safeParse(value);
      if (parsed.success) this.phones.set(parsed.data.token, parsed.data);
    }
  }

  private persistPhones(): void {
    const statePath = this.deps.statePath;
    if (!statePath) return;
    const cutoff = this.now() - PHONE_FORGET_MS;
    for (const [token, phone] of this.phones) {
      if (phone.lastSeenAt < cutoff) this.phones.delete(token);
    }
    const payload = `${JSON.stringify({ phones: [...this.phones.values()] }, null, 2)}\n`;
    writePrivateFileAtomicSync(statePath, payload);
  }
}
