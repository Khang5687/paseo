import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { readEntries, readEntry, rewriteZip } from "./fork-zip.mjs";

let dir;
beforeEach(() => {
  dir = mkdtempSync(path.join(os.tmpdir(), "fork-zip-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const python = (script, ...args) =>
  execFileSync("python3", ["-c", script, ...args], { encoding: "utf8" });

// An app folder with an executable, a symlink, a stored and a deflated file, as `zip -y` packs an
// IPA. `streamed` writes the sizes after the data, as some packers do.
function makeZip(file) {
  python(
    `
import sys, zipfile
class Pipe:
    def __init__(self, f): self.f = f
    def write(self, b): return self.f.write(b)
    def flush(self): self.f.flush()
def add(z, name, data, mode, method):
    info = zipfile.ZipInfo(name, (2026, 12, 22, 1, 2, 4))
    info.create_system = 3
    info.external_attr = mode << 16
    info.compress_type = method
    z.writestr(info, data)
with open(sys.argv[1], "wb") as f, zipfile.ZipFile(Pipe(f), "w") as z:
    add(z, "App/run", b"\\x7fELF" * 500, 0o100755, zipfile.ZIP_DEFLATED)
    add(z, "App/link", b"run", 0o120777, zipfile.ZIP_STORED)
    add(z, "App/main.js", b"old" * 1000, 0o100644, zipfile.ZIP_STORED)
    add(z, "App/assets/old.png", b"old", 0o100644, zipfile.ZIP_STORED)
    add(z, "App/z", b"last" * 100, 0o100644, zipfile.ZIP_DEFLATED)
`,
    file,
  );
}

test("replaces, drops and adds files, and keeps every other entry as it was", () => {
  const source = path.join(dir, "in.zip");
  const target = path.join(dir, "out.zip");
  makeZip(source);
  const script = Buffer.from("new script ".repeat(500));
  rewriteZip({
    source,
    target,
    drop: (name) => name.startsWith("App/assets/"),
    add: [
      { name: "App/main.js", data: script, stored: true },
      { name: "App/assets/new é.png", data: Buffer.from("new") },
    ],
  });

  // Another zip reader checks every checksum and both headers of each entry.
  const listing = JSON.parse(
    python(
      `
import json, sys, zipfile
with zipfile.ZipFile(sys.argv[1]) as z:
    assert z.testzip() is None
    print(json.dumps([[i.filename, oct(i.external_attr >> 16), i.compress_type, z.read(i).decode("latin1")] for i in z.infolist()]))
`,
      target,
    ),
  );
  assert.deepEqual(listing, [
    ["App/run", "0o100755", 8, "\x7fELF".repeat(500)],
    ["App/link", "0o120777", 0, "run"],
    ["App/main.js", "0o100644", 0, script.toString()],
    ["App/z", "0o100644", 8, "last".repeat(100)],
    ["App/assets/new é.png", "0o100644", 8, "new"],
  ]);
  const before = readEntries(readFileSync(source)).find((entry) => entry.name === "App/run");
  const after = readEntries(readFileSync(target)).find((entry) => entry.name === "App/run");
  assert.equal(after.compressedSize, before.compressedSize);
  assert.deepEqual(readEntry(readFileSync(target), "App/main.js"), script);
  assert.equal(readEntry(readFileSync(target), "App/z").toString(), "last".repeat(100));
});

test("refuses a file that is not a zip, and a name the zip does not have", () => {
  const source = path.join(dir, "not.zip");
  writeFileSync(source, "x".repeat(100));
  assert.throws(() => readEntries(readFileSync(source)), /not a zip file/);
  makeZip(source);
  assert.throws(() => readEntry(readFileSync(source), "App/none"), /no App\/none/);
});
