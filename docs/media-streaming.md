# Media streaming

Video and audio files play while they arrive from the host. The device's own player gets a web
address on the device itself; the app answers it with parts of the file, read over the connection it
already has. So the relay, a direct link, SSH and a routed host all work the same, and the host
opens no port and checks each part like any other file read.

```
player ──http──▶ address on this device ──▶ HostFile (parts, cache, retries) ──▶ file_explorer_request { range }
```

- `packages/app/src/media-stream/address.web.ts` + `public/paseo-media-worker.js`: a service worker,
  for browsers and the desktop app. The page answers; the worker only carries.
- `packages/app/src/media-stream/address.ts` + `modules/paseo-loopback`: a listener on `127.0.0.1`,
  for Android and iOS. The native part moves bytes and knows no HTTP answers.
- `answer.ts`, `host-file.ts` and `address-book.ts` are shared by both.

## The small copy

For a link too slow for a video, the host offers it at 720p and at most 2 Mbit/s, made by the
host's own `ffmpeg` while it plays. A row above the player names what plays and lets the user choose
Auto, Full or Small.

```
player ◀── list + 2 s pieces ◀── readHostPieces ──▶ file_explorer_request { smallCopy, range } ──▶ SmallCopies ──▶ ffmpeg
```

- `packages/server/src/server/small-copies`: what gets a copy (`ffmpeg.ts`: not HDR, not over 4K, not
  under 2.5 Mbit/s already) and who gets pieces. A host without `ffmpeg` and `ffprobe` offers none,
  and the row stays away.
- **It opens that one file only.** `ffmpeg` goes by what is in a file, not by its name, and a
  playlist named `.mp4` can point at other files and addresses. Keep the two whitelists in
  `ffmpeg.ts` on every command that reads a file.
- **One `ffmpeg` for the whole host.** It uses about 200 MB and three cores at low priority. The
  newest viewing has it. The one before plays the pieces that are there, then goes on with the
  original. A run makes five minutes at most and ends by itself, so a daemon that crashed leaves
  nothing behind; it also ends 30 s after the last request.
- Pieces stay in `$PASEO_HOME/cache/small-copies`, up to 1 GB, the oldest out first. Deleting the
  folder is always safe.
- **Auto** (`quality.ts`) compares what the video needs with what the link carries (`link-pace.ts`,
  learned from every piece of every file from that host). It goes down once and never up. Whatever
  goes wrong with the small copy ends in the original at the same second, never in an error.
- Phones read list and pieces from the address on the device. Browsers and the desktop app use hls.js
  with a loader that takes them straight from the page (`attach-pieces.web.ts`): Chrome refuses a
  playlist that a service worker answers (`DEMUXER_ERROR_COULD_NOT_PARSE`).

## Why it is built this way

- **No address on the host.** A phone that paired by QR code knows only the relay (a pairing offer
  holds nothing else), and the relay carries one encrypted WebSocket, not HTTP.
- **Real HTTP on iOS**, not an `AVAssetResourceLoader`: that one cannot serve the pieces of a
  playlist. An address holds a folder (`<key>/<name>`), so a playlist and its pieces fit on one.
- **The key is the only lock on a phone.** Every app on the phone can connect to `127.0.0.1`. The
  key is 128 random bits and dies with the player: keep it out of logs, error text and analytics.
  In a browser the worker also asks only the page the player is in. Android would send the address
  to a Wi-Fi proxy; `DirectLoopback.kt` keeps it on the phone.

## Traps

- A browser gives a service worker only to `https:` pages and `localhost`. The daemon's web UI
  opened at a plain-http IP address reads the whole file first, up to 100 MB.
- A structured clone of a `Uint8Array` view copies the whole buffer under it: `slice()` first.
- Players cancel a request and ask again from another place, also when they are only paused.
  Chrome does after about 20 MB. Blocks stay in memory so that costs the link nothing.
- More than three parts at once gains nothing: they share one link, and a jump then waits behind them.
- The panel is built anew when the connection is replaced or the saved copy steps in, and the address
  changes when the file does. The file pane therefore holds the moment (`MediaMoment`), not the player.
- iOS takes the listener away in the background and says nothing. On return the app connects to its
  own port, and listens there anew only when nobody answers: a plain restart cuts off what plays.
- Every `ffmpeg` run must put its pieces on the same clock (`-output_ts_offset`) and cut at the same
  moments (`-force_key_frames`), or the picture jumps where two runs meet. The offset starts at 10 s
  because a run that starts at zero shifts its clock by the frames it reorders.
- The first part of a piece also waits for `ffmpeg`, so it says nothing about the link.
- While parts still grow, a quick link to a host far away looks slow. `LinkPace` knows no speed then.

## Check route

1. `packages/app/e2e/browser/media-streaming.spec.ts`: play, jump, over 100 MB, a closed address, a
   restarted host, an older host.
2. On a phone: open a video over 20 MB from a chat. The first picture comes in a few seconds, not
   after the whole file. Drag to the middle, go to the home screen for two minutes, come back, play.
   `adb logcat -d | grep -E '[0-9a-f]{32}/media'` finds nothing.
3. The small copy, on a host with `ffmpeg`: open a video of over 2.5 Mbit/s and choose Small. It
   goes on at the same second, looks softer, and `$PASEO_HOME/cache/small-copies` fills. Drag to the
   middle: it plays there within a few seconds. Choose Full: the same second again. On a slow link
   the row says "Auto · Small" by itself. Playwright's own Chromium has no H.264, so a script that
   checks this needs `channel: "chrome"`.
