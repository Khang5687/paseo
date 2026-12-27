import { beforeEach, expect, it, vi } from "vitest";
import { fetchDeviceCopy } from "./device-copy";

const harness = vi.hoisted(() => ({
  status: "online",
  saved: null as { path: string } | null,
  addSavedFile: vi.fn(),
}));

vi.mock("@/runtime/host-runtime", () => ({
  getHostRuntimeStore: () => ({ getSnapshot: () => ({ connectionStatus: harness.status }) }),
  isHostRuntimeConnected: (snapshot: { connectionStatus: string }) =>
    snapshot.connectionStatus === "online",
}));
vi.mock("@/stores/download-store", () => ({
  withTransferProgress: (_input: unknown, run: (onProgress: () => void) => unknown) =>
    run(() => {}),
}));
vi.mock("./saver", () => ({ addSavedFile: harness.addSavedFile }));
vi.mock("./store", () => ({ getOfflineFile: async () => harness.saved }));

const fromHost = { path: "/w/report.docx", savedAt: 2 };

beforeEach(() => {
  harness.status = "online";
  harness.saved = { path: "/w/report.docx" };
  harness.addSavedFile.mockResolvedValue({ status: "saved", file: fromHost });
});

it("asks a connected host, whose file may be newer than the saved copy", async () => {
  await expect(fetchDeviceCopy("omen", "/w/report.docx")).resolves.toBe(fromHost);
});

it("hands over the saved copy while the host is away", async () => {
  harness.status = "offline";
  harness.addSavedFile.mockResolvedValue({ status: "failed", error: "Host is not connected" });

  await expect(fetchDeviceCopy("omen", "/w/report.docx")).resolves.toBe(harness.saved);
});

it("says the host is away when there is no saved copy", async () => {
  harness.status = "offline";
  harness.saved = null;
  harness.addSavedFile.mockResolvedValue({ status: "failed", error: "Host is not connected" });

  await expect(fetchDeviceCopy("omen", "/w/report.docx")).rejects.toThrow("Host is not connected");
});
