// Web and desktop keep running when the window is hidden; nothing to keep alive.

export interface SendKeepAliveNotice {
  title: string;
  channelName: string;
}

export function registerSendKeepAliveTask(_whenIdle: () => Promise<void>): void {}

export function startSendKeepAlive(_notice: SendKeepAliveNotice): void {}

export function stopSendKeepAlive(): void {}
