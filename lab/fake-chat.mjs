#!/usr/bin/env node
// Plays `chat deliver`: spends the token like the real senders do, sends nothing, answers by FAKE_CHAT_DIR/mode.
import { createHash } from "node:crypto";
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";

const dir = process.env.FAKE_CHAT_DIR;
const job = JSON.parse(readFileSync(0, "utf8"));
// "ok,blocked": one word for each message, the last one stays.
const [mode, ...later] = readFileSync(join(dir, "mode"), "utf8").trim().split(",");
if (later.length > 0) writeFileSync(join(dir, "mode"), later.join(","));
const mark = (path) => ({
  name: basename(path),
  sha256: createHash("sha256").update(readFileSync(path)).digest("hex"),
});
const answer = (result) => console.log(JSON.stringify({ ok: false, msg_ids: [], error: null, not_sent: false, ...result }));
await new Promise((r) => setTimeout(r, 1300));
if (mode === "slow") await new Promise((r) => setTimeout(r, 15_000));
const res = await fetch(`http://127.0.0.1:${process.env.CHATBRIDGE_APPROVE_PORT}/consume`, {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({
    v: 2,
    token: job.token,
    platform: job.platform,
    chat_id: job.chat_id,
    text: job.text,
    images: job.images.map(mark),
    files: job.files.map(mark),
    ...(job.mail ? { mail: job.mail } : {}),
  }),
});
const { ok } = await res.json();
appendFileSync(join(dir, "sent.jsonl"), `${JSON.stringify({ allowed: ok, mode, text: job.text, ...(job.mail ? { mail: job.mail } : {}), files: [...job.images, ...job.files].map((p) => basename(p)) })}\n`);
if (!ok) answer({ error: "send refused: not approved", not_sent: true });
else if (mode === "blocked") answer({ error: "WhatsApp said no: you are not in this group any more", not_sent: true });
else if (mode === "timeout") answer({ error: "timed out waiting for message send response" });
else if (mode === "part") answer({ msg_ids: ["m1", "m2"], error: "file is larger than 100 MB", not_sent: true });
else answer({ ok: true, msg_ids: ["m1"] });
