# Terminals

Rules for the terminal worker, rendering and performance. Read this before changing anything under `packages/server/src/terminal/` or `packages/app/src/terminal/`.

## Terminals outlive the daemon

Every PTY lives in the terminal worker, so restarts, crashes and upgrades keep terminals running. Outside a connected daemon, only the reaper signals terminal processes. On Windows, a desktop stop still closes them, because a surviving worker would lock the install folder.

## Worker protocol

Raise `TERMINAL_WORKER_PROTOCOL_VERSION` when a request changes, or when one side would misread the other ([what needs no bump](#protocol-numbers)). Keep an adapter for the previous version so its worker can drain, and drop the adapter for the one before.

The frame format, `hello`/`helloAck`, the `listTerminals` info fields and `shutdown` never change. That lets any daemon close any worker.

## Rendering

xterm owns the grid. It decides which column each cell occupies, and font shaping never moves a cell. Cursor, selection, hit-testing and copy depend on that.

Daemon, native and web buffers must use the same character width table. A mismatch moves the cursor after a replay.

Android grapheme clusters follow the OS ICU version. We accept that to avoid bundling about 14 MB of ICU4J data.

Rows draw left to right in logical order, so Arabic letters join on the wrong side. Fixing it changes which column a character appears in, so decide that product behavior before you write code.

## Size, replay and input

- Only a `claim` (focus or direct interaction) transfers PTY size. An `update` from any other connection is ignored, so an idle phone cannot steal it.
- Do not resize the renderer during a replay. Apply the latest size after the replay and before live bytes.
- Input is dropped until the terminal reattaches. Queued input would run against a screen the user has not seen.
- Plugin sessions report queued IPC bytes as `bufferedAmount`, which feeds terminal backpressure.

## Performance

Terminal frames share the daemon's main event loop with all agent traffic. Add no per-chunk work there.

Measure before and after a change to the pipeline:

- Server: `npx tsx scripts/benchmark-terminal-latency.ts`. Baseline (2026-06): echo p50 about 2.3 ms, p95 about 3.3 ms.
- Browser: the `terminal-performance` and `terminal-keystroke-stress` specs in `packages/app/e2e/browser`, with `PASEO_TERMINAL_PERF_E2E=1`.
- Production: `eventLoopDelay` and `bufferedAmount` in the `ws_runtime_metrics` line of `daemon.log`. p50 and p99 leave out the time the daemon was idle, and with `maxUpTo: true` the max is a sum ([why](event-loop-stops.md#while-the-daemon-is-idle)).

For native rendering, use the scripts in `packages/app/e2e/mobile/terminal-rendering`. Focus the terminal first on iOS. In a debug build, the dev client's gear button covers some ruler cells and fails them.

## Agent hooks

Installing terminal agent hooks edits the user's real agent config, so it is opt-in. Hooks fail open, and uninstalling removes only Paseo's own entries.

## Known limits

- macOS can miss a HUP-ignoring child of a shell that exited before cleanup started.
- Linux never signals a job that cleared its environment (`env -i`). It reports the pid as unconfirmed.
- A shell keeps the activity URL it started with, even if the daemon's listen address changes.
- Terminals are not restored after a reboot.
- Shells measure width with the C library, so a line editor can disagree with the terminal on emoji and Indic conjuncts.

## In the fork

### A daemon that fails to start

A stop closes terminals only when somebody asked for it. A daemon that ends before it was ready keeps the terminals the last one left, whether it could not start, was the replacement in a crash loop, or got SIGTERM while starting, and the next daemon that starts adopts them. `paseo daemon stop` closes leftovers itself, so it still ends them after such a start. SIGTERM to a daemon that was ready closes them.

Check route for the failed start: with a throwaway `PASEO_HOME` and `PASEO_LISTEN`, start a daemon, run `while :; do date >> ticks; sleep 1; done` in a terminal, and stop the daemon with `paseo daemon stop --keep-terminals`. Hold its port with another program and start the daemon again: it exits with `EADDRINUSE`, `daemon.log` has no `Closing terminals` after it, and `ticks` keeps growing. Free the port and start it once more: the terminal is there and takes input. `supervisor.terminal-cleanup.test.ts` covers the other ways a daemon ends.

A stop that keeps terminals waits for requests it already sent (an owner move, for example) before it closes the worker socket; the worker drops them otherwise.

### Protocol numbers

A request change always needs a new version. An event type or optional field the other side may ignore needs none: every daemon's event switch drops a type it does not know, and a missing optional field reads as "not reported". `terminalSecretInputChange` and `secretInput` ([Hidden input](#hidden-input)) were added that way, so a daemon rolled back past them keeps driving a newer worker.

Protocol 9 adds `joinWrapped` to `captureTerminal`. A draining protocol 8 worker ignores it and answers with the screen's rows, so a long line in a Run card stays cut until that terminal closes. The daemon does not join the rows itself: a line that is exactly as wide as the terminal looks the same as a wrapped one. Protocol 7 workers are two versions old and close during startup.

`terminal-worker-protocol.test.ts` holds a digest of every request type and fails when one changes without a new version. The numbers are shared with upstream: when a sync brings upstream's own next version, take the number after both, or a worker of one would be adopted as the other.

### Hidden input

When a program reads a line with echo off (sudo, ssh's password prompt, `read -s`), the phone keyboard turns into a password keyboard. The session reads that from the pty, never from the prompt text (`terminal-secret-input.ts`).

- It runs `stty -a` on the pty's slave device (node-pty's `ptsName`; `-F` on Linux, `-f` on macOS). Linux reports the slave's flags through the master too, macOS does not, so both read the slave.
- Hidden means echo off in canonical mode. Raw mode (`-icanon`) turns echo off as well: the bash and zsh line editors at the prompt, full-screen programs, and the ssh and tmux clients. Raw mode reads as "cannot tell", so a password asked on the far side of ssh or inside tmux is not seen. sudo runs its command in a pty of its own (`use_pty`, on by default since sudo 1.9.14) and keeps the outer one raw, so a script under sudo that asks for a secret is not seen either. There the Run card goes by the question's words: "hidden", "secret", "token", "API key" (`SECRET_PROMPT` in `code-run/command.ts`).
- A look runs only after output or input, at most twice a second, with one more look 600 ms later; an idle terminal spawns nothing. A capture (`captureTerminal`) looks first, so the Run card's answer field matches the screen it got.
- Windows has no reading.

The worker sends `terminalSecretInputChange` when the line turns hidden or visible. The daemon puts `secretInput: true` on that terminal in `terminals_changed` and `list_terminals`; `capture_terminal_response` carries `true`, `false`, or nothing for "cannot tell". Hosts with it set `server_info.features.terminalSecretInput`.

In the app, the native terminal input sets the password keyboard while `secretInput` is set: Android adds `TYPE_TEXT_VARIATION_PASSWORD` and restarts the input; iOS sets `secureTextEntry` and refocuses once, since React Native changes the trait on a focused input without reloading its keyboard. The web terminal types into xterm's own textarea, which has no password mode, so web keeps its keyboard. The Run card reads the capture value ([markdown-renderer.md](markdown-renderer.md#mermaid-and-runnable-fences)).

Check route: in the Paseo Debug app on the phone, open a terminal, tap it so the keyboard opens, and run `stty -echo; read x; stty echo`. While `read` waits, `adb shell dumpsys input_method | grep -m1 inputType` prints `inputType=0x80081` (text, no suggestions, password); after Enter it prints `0x80001` again. `sudo -k; sudo true` does the same through sudo. The tests: `terminal-secret-input.test.ts` (flag parsing, look throttling) and the "secret input" case in `terminal.posix.test.ts` (a real pty).

### What streams on a phone

On iOS and Android, only the terminal tab on screen streams, and only while the app is active. A phone parses every byte in a JS emulator and repaints it, so hidden output costs battery; switching back reattaches and replays. The policy lives in `resolveTerminalStreamTarget` (`packages/app/src/utils/terminal-renderer-readiness.ts`).

### Stops of the event loop

For a stop over 200 ms, `event_loop_stopped` in `daemon.log` says [what held the loop](event-loop-stops.md).
