// Fork-only (Khang5687/paseo); never upstreamed.
// Replaces files inside an APK or IPA (both are zip files) and copies every other entry byte for
// byte: same compressed data, permissions and symlinks. The build host has no `zip`, and one that
// unpacks and packs again loses those. An APK's signature is not an entry, so the copy has none:
// sign it afterwards.
import { closeSync, openSync, readFileSync, renameSync, writeSync } from "node:fs";
import { crc32, deflateRawSync, inflateRawSync } from "node:zlib";

const LOCAL = 0x04034b50;
const CENTRAL = 0x02014b50;
const END = 0x06054b50;
const STORED = 0;
const DEFLATED = 8;
// Sizes and offsets are 32 bits in a plain zip; all ones means "look in the zip64 record".
const LIMIT = 0xffffffff;
// 1981-01-01 01:01:02, the time the Android build tools write.
const DOS_TIME = (1 << 11) | (1 << 5) | 1;
const DOS_DATE = (1 << 9) | (1 << 5) | 1;
const UTF8 = 0x0800;

/** The entries of a zip held in `zip`, in central directory order. */
export function readEntries(zip) {
  let end = zip.length - 22;
  while (end >= 0 && zip.readUInt32LE(end) !== END) end -= 1;
  if (end < 0) throw new Error("not a zip file: no end record");
  const count = zip.readUInt16LE(end + 10);
  let at = zip.readUInt32LE(end + 16);
  if (count === 0xffff || at === LIMIT) throw new Error("zip64 files are not supported");
  const entries = [];
  for (let index = 0; index < count; index += 1) {
    if (zip.readUInt32LE(at) !== CENTRAL) throw new Error(`broken zip: entry ${index}`);
    const nameLength = zip.readUInt16LE(at + 28);
    const length = 46 + nameLength + zip.readUInt16LE(at + 30) + zip.readUInt16LE(at + 32);
    entries.push({
      name: zip.toString("utf8", at + 46, at + 46 + nameLength),
      method: zip.readUInt16LE(at + 10),
      crc: zip.readUInt32LE(at + 16),
      compressedSize: zip.readUInt32LE(at + 20),
      size: zip.readUInt32LE(at + 24),
      offset: zip.readUInt32LE(at + 42),
      header: zip.subarray(at, at + length),
    });
    at += length;
  }
  return entries;
}

/** The compressed bytes of `entry`. Its local header has its own name and extra lengths. */
function rawData(zip, entry) {
  if (zip.readUInt32LE(entry.offset) !== LOCAL) throw new Error(`broken zip: ${entry.name}`);
  const start =
    entry.offset + 30 + zip.readUInt16LE(entry.offset + 26) + zip.readUInt16LE(entry.offset + 28);
  return zip.subarray(start, start + entry.compressedSize);
}

/** The content of the file `name` in the zip held in `zip`. */
export function readEntry(zip, name) {
  const entry = readEntries(zip).find((candidate) => candidate.name === name);
  if (!entry) throw new Error(`the zip has no ${name}`);
  const data = rawData(zip, entry);
  return entry.method === DEFLATED ? inflateRawSync(data) : data;
}

function newEntry({ name, data, stored = false }) {
  const body = stored ? data : deflateRawSync(data);
  const nameBytes = Buffer.from(name, "utf8");
  const header = Buffer.alloc(46 + nameBytes.length);
  header.writeUInt32LE(CENTRAL, 0);
  header.writeUInt16LE((3 << 8) | 20, 4); // made on unix, so the permissions below count
  header.writeUInt16LE(20, 6);
  header.writeUInt16LE(UTF8, 8);
  header.writeUInt16LE(stored ? STORED : DEFLATED, 10);
  header.writeUInt16LE(DOS_TIME, 12);
  header.writeUInt16LE(DOS_DATE, 14);
  header.writeUInt32LE(crc32(data), 16);
  header.writeUInt32LE(body.length, 20);
  header.writeUInt32LE(data.length, 24);
  header.writeUInt16LE(nameBytes.length, 28);
  header.writeUInt32LE((0o100644 << 16) >>> 0, 38);
  nameBytes.copy(header, 46);
  return { header, body };
}

/** The local header for an entry, built from its central one: sizes known, no extra field. */
function localHeader(header) {
  const nameLength = header.readUInt16LE(28);
  const local = Buffer.alloc(30 + nameLength);
  local.writeUInt32LE(LOCAL, 0);
  // Version needed through name length sit in the same order in both headers. Bit 3 would promise
  // the sizes after the data; they are in the header here.
  header.copy(local, 4, 6, 30);
  local.writeUInt16LE(local.readUInt16LE(6) & ~0x0008, 6);
  header.copy(local, 30, 46, 46 + nameLength);
  return local;
}

/**
 * Writes `source` to `target` without the entries `drop(name)` picks and with `add`
 * (`{ name, data, stored? }`), each in place of a dropped entry of the same name, else at the end.
 */
export function rewriteZip({ source, target, drop, add }) {
  const zip = readFileSync(source);
  const pending = new Map(add.map((entry) => [entry.name, entry]));
  const partial = `${target}.partial`;
  const file = openSync(partial, "w");
  const central = [];
  let offset = 0;
  const write = (header, body) => {
    const placed = Buffer.from(header);
    placed.writeUInt16LE(placed.readUInt16LE(8) & ~0x0008, 8);
    placed.writeUInt32LE(offset, 42);
    central.push(placed);
    const local = localHeader(header);
    writeSync(file, local);
    writeSync(file, body);
    offset += local.length + body.length;
    if (offset >= LIMIT) throw new Error("the result needs zip64, which is not supported");
  };
  const writeNew = (entry) => {
    const { header, body } = newEntry(entry);
    write(header, body);
    pending.delete(entry.name);
  };
  try {
    for (const entry of readEntries(zip)) {
      if (pending.has(entry.name)) writeNew(pending.get(entry.name));
      else if (!drop(entry.name)) write(entry.header, rawData(zip, entry));
    }
    for (const entry of pending.values()) writeNew(entry);
    const directory = Buffer.concat(central);
    const end = Buffer.alloc(22);
    end.writeUInt32LE(END, 0);
    end.writeUInt16LE(central.length, 8);
    end.writeUInt16LE(central.length, 10);
    end.writeUInt32LE(directory.length, 12);
    end.writeUInt32LE(offset, 16);
    writeSync(file, directory);
    writeSync(file, end);
  } finally {
    closeSync(file);
  }
  renameSync(partial, target);
}
