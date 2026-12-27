import { setTimeout as delay } from "node:timers/promises";

interface Answer {
  id?: number;
  method?: string;
  params?: unknown;
  result?: Record<string, unknown>;
  error?: { message: string };
}

/**
 * One DevTools connection, to a page or to Electron's main process.
 *
 * Playwright tells every page it drives that it is in front (`setFocusEmulationEnabled`), so a
 * hidden window keeps working as if it showed. This connection changes nothing about the page.
 */
export class DevTools {
  private nextId = 0;
  private readonly waiting = new Map<number, (answer: Answer) => void>();
  private readonly listeners = new Map<string, (params: unknown) => void>();

  private constructor(private readonly socket: WebSocket) {
    socket.addEventListener("message", ({ data }) => {
      const answer = JSON.parse(String(data)) as Answer;
      if (answer.id !== undefined) {
        this.waiting.get(answer.id)?.(answer);
        this.waiting.delete(answer.id);
      } else if (answer.method) {
        this.listeners.get(answer.method)?.(answer.params);
      }
    });
  }

  /** Connects to the first target on `port` whose address passes `accepts`. */
  static async connect(port: number, accepts: (url: string) => boolean): Promise<DevTools> {
    const deadline = Date.now() + 60_000;
    for (;;) {
      const targets = await fetch(`http://127.0.0.1:${port}/json/list`)
        .then(
          (response) => response.json() as Promise<{ url: string; webSocketDebuggerUrl: string }[]>,
        )
        .catch(() => []);
      const target = targets.find(({ url }) => accepts(url));
      if (target) {
        const socket = new WebSocket(target.webSocketDebuggerUrl);
        await new Promise((resolve, reject) => {
          socket.addEventListener("open", resolve, { once: true });
          socket.addEventListener("error", reject, { once: true });
        });
        return new DevTools(socket);
      }
      if (Date.now() > deadline) throw new Error(`No DevTools target on port ${port}`);
      await delay(250);
    }
  }

  async send<T = Record<string, unknown>>(method: string, params: object = {}): Promise<T> {
    const id = (this.nextId += 1);
    const answer = await new Promise<Answer>((resolve) => {
      this.waiting.set(id, resolve);
      this.socket.send(JSON.stringify({ id, method, params }));
    });
    if (answer.error) throw new Error(`${method}: ${answer.error.message}`);
    return answer.result as T;
  }

  async evaluate<T>(expression: string): Promise<T> {
    const { result, exceptionDetails } = await this.send<{
      result: { value: T };
      exceptionDetails?: unknown;
    }>("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
    if (exceptionDetails) throw new Error(JSON.stringify(exceptionDetails));
    return result.value;
  }

  on(method: string, listener: (params: unknown) => void): void {
    this.listeners.set(method, listener);
  }

  close(): void {
    this.socket.close();
  }
}
