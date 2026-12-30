/**
 * @vitest-environment jsdom
 */
import {
  array,
  assert as assertProperty,
  asyncProperty,
  boolean,
  constantFrom,
  integer,
  oneof,
  uint8Array,
} from "fast-check";
import { afterEach, beforeEach, describe, expect, it, test, vi } from "vitest";
import type { DesktopHostBridge } from "@/desktop/host";
import { MAX_SKIN_BYTES } from "@/skins/image-limits";
import { resolvePickedSkinOriginal } from "./picked-image";

const PICKED_PATH = "/Users/test/Pictures/harbor.png";
const MANAGED_DIR = "/Users/test/.paseo/desktop-attachments";
const PNG_BASE64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";

interface DesktopFiles {
  byteSize: number;
  commands: { command: string; args: Record<string, unknown> | undefined }[];
}

// The Electron main process only reads files it copied into managed storage
// (`packages/desktop/src/features/attachments.ts`); this fake keeps that rule.
function installDesktopHost(byteSize: number): DesktopFiles {
  const files: DesktopFiles = { byteSize, commands: [] };
  const managed = new Map<string, string>();
  const host: DesktopHostBridge = {
    invoke: async (command, args) => {
      files.commands.push({ command, args });
      switch (command) {
        case "copy_attachment_file": {
          if (args?.sourcePath !== PICKED_PATH) throw new Error("ENOENT");
          const path = `${MANAGED_DIR}/${String(args.attachmentId)}${String(args.extension)}`;
          managed.set(path, PNG_BASE64);
          return { path, byteSize: files.byteSize };
        }
        case "read_file_base64": {
          const base64 = managed.get(String(args?.path));
          if (base64 === undefined) {
            throw new Error("Attachment path must stay within desktop-managed storage.");
          }
          return base64;
        }
        case "delete_attachment_file":
          managed.delete(String(args?.path));
          return true;
        default:
          throw new Error(`Unexpected desktop command ${command}`);
      }
    },
  };
  window.paseoDesktop = host;
  return files;
}

function commandsNamed(files: DesktopFiles, name: string) {
  return files.commands.filter((entry) => entry.command === name);
}

const pickedPath = array(
  constantFrom("Pictures", "Ảnh cưới", "50% off", "my harbor", "a#b", "what?", "x.y"),
  { minLength: 1, maxLength: 4 },
).chain((folders) =>
  constantFrom(
    "harbor.png",
    "Biển đêm.JPG",
    "photo.of.sea.webp",
    "scan 100%.jpeg",
    "no-ending",
  ).map((name) => `/${folders.join("/")}/${name}`),
);

test("rule: a picture he picks on the computer comes in whole, and no copy of it is left behind", async () => {
  // The computer reads only the files it copied into its own folder.
  const stored = new Map<string, string>();
  const run = { path: "", bytes: "", byteSize: 0, readFails: false };
  const commands: Record<string, (args: Record<string, unknown>) => unknown> = {
    copy_attachment_file: ({ sourcePath, attachmentId, extension }) => {
      if (sourcePath !== run.path) throw new Error("ENOENT");
      const path = `${MANAGED_DIR}/${String(attachmentId)}${String(extension ?? "")}`;
      stored.set(path, run.bytes);
      return { path, byteSize: run.byteSize };
    },
    read_file_base64: ({ path }) => {
      const bytes = stored.get(String(path));
      if (bytes === undefined || run.readFails) throw new Error("not readable");
      return bytes;
    },
    delete_attachment_file: ({ path }) => stored.delete(String(path)),
  };
  window.paseoDesktop = { invoke: async (command, args) => commands[command](args ?? {}) };
  vi.stubGlobal("fetch", async () => {
    throw new TypeError("Failed to fetch");
  });
  try {
    await assertProperty(
      asyncProperty(
        pickedPath,
        boolean(),
        uint8Array({ minLength: 1, maxLength: 40 }),
        oneof(
          integer({ min: 1, max: MAX_SKIN_BYTES }),
          constantFrom(MAX_SKIN_BYTES, MAX_SKIN_BYTES + 1),
        ),
        boolean(),
        async (path, asUri, bytes, byteSize, readFails) => {
          Object.assign(run, {
            path,
            bytes: btoa(String.fromCharCode(...bytes)),
            byteSize,
            readFails,
          });
          const encoded = path.split("/").map(encodeURIComponent).join("/");
          const result = await resolvePickedSkinOriginal({
            source: { kind: "file_uri", uri: asUri ? `file://${encoded}` : path },
            mimeType: "image/png",
            fileName: "picture",
          }).then(
            ({ original }) => original,
            () => "refused",
          );

          const comesIn = byteSize <= MAX_SKIN_BYTES && !readFails;
          expect(result).toEqual(
            comesIn ? { kind: "base64", base64: run.bytes, mimeType: "image/png" } : "refused",
          );
          expect([...stored.keys()]).toEqual([]);
        },
      ),
    );
  } finally {
    vi.unstubAllGlobals();
    delete window.paseoDesktop;
  }
});

describe("resolvePickedSkinOriginal on the desktop app", () => {
  const fetchSpy = vi.fn(async () => {
    throw new TypeError("Failed to fetch");
  });

  beforeEach(() => {
    vi.stubGlobal("fetch", fetchSpy);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    fetchSpy.mockClear();
    delete window.paseoDesktop;
  });

  it("reads a path from the desktop open dialog through the desktop bridge", async () => {
    const files = installDesktopHost(68);

    const { original } = await resolvePickedSkinOriginal({
      source: { kind: "file_uri", uri: PICKED_PATH },
      mimeType: "image/png",
      fileName: "harbor.png",
    });

    expect(original).toEqual({ kind: "base64", base64: PNG_BASE64, mimeType: "image/png" });
    expect(fetchSpy).not.toHaveBeenCalled();
    const [copy] = commandsNamed(files, "copy_attachment_file");
    const [deletion] = commandsNamed(files, "delete_attachment_file");
    expect(deletion?.args?.path).toMatch(new RegExp(`^${MANAGED_DIR}/`));
    expect(copy?.args?.sourcePath).toBe(PICKED_PATH);
  });

  it("rejects an image over the skin size limit without reading it into the renderer", async () => {
    const files = installDesktopHost(MAX_SKIN_BYTES + 1);

    await expect(
      resolvePickedSkinOriginal({
        source: { kind: "file_uri", uri: PICKED_PATH },
        mimeType: "image/png",
        fileName: "harbor.png",
      }),
    ).rejects.toThrow("Image is larger than 16 MiB");

    expect(commandsNamed(files, "read_file_base64")).toEqual([]);
    expect(commandsNamed(files, "delete_attachment_file")).toHaveLength(1);
  });
});
