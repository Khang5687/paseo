# Tell the agent when it ends

A switch on the Run box. While it is on, the chat gets one message when the command ends: the
command, how it ended, how long it took and the last 40 lines. While it is off, nothing is sent.

## Who does what

- **The chat's daemon owns it**: the switch (`runTells` on the agent), the watched runs
  (`$PASEO_HOME/run-tells.json`) and the message (`server/agent/run-tells/`). No app has to be open.
- **The daemon with the terminal knows the end** (`terminal/run-ends.ts`). When they are two
  daemons, the chat's asks the other over [connected hosts](connected-hosts.md) and asks again
  after a lost link, for 7 days. It never takes a result it did not ask for.
- **The app only flips it.** It arms the run after the terminal opens and before the command is
  typed. His flip is kept per block, beats `tell=agent` on the fence, and holds for the next run.

A chat that stopped at a used-up limit is not woken; the message waits in its queue, like every
notice of the daemon.

The switch needs `features.runTells` on the chat's daemon. If the run's daemon lacks it, or the
two cannot reach each other, the box gives the reason where the switch would be. Only the owner's
app may flip it: an agent's client is refused, because the message says the owner's box asked.

## Rules that are easy to break

- **No polling.** The run's last line ends with the shell-integration code for "command finished"
  (OSC 633;D), so the daemon looks at a terminal only when it says so, or when it exits. A run from
  an app that does not print that code is found when its shell reports the prompt, or when its
  terminal closes.
- **One message or none.** A run id is armed once. It goes from the watched list to the message
  queue under the id `run-ended:<run id>`, and the queue drops an id it has seen.
- **Never a false success.** Only an exit line is a result, or the shell's own exit code once the
  command was seen to start. A closed terminal, or a Ctrl-C in the last 10 seconds, is "stopped by
  hand", whatever the exit code. A terminal that is gone after a restart is "lost, result unknown".
  A command that did not reach its terminal within 60 seconds "never started", and the app no longer
  types it then. Only a real exit
  ticks the to-do.
- **The command is the one that ran.** A terminal's name carries the run id and a hash of the
  command. A run on another host is named in the message only when that hash fits.
- **A refusal is final, a lost link is not.** When the other host says no, or is no longer
  connected, the run is lost at once, with the reason.
- **Output is not the owner.** The message is a `command-ended` envelope and opens by saying whose
  words it is not. It is always a prompt of its own: joined with the owner's message, the whole
  prompt would read as his. The output sits in a fence longer than any fence inside it, and `<paseo-` and
  `<system-` in it are defused. A hidden answer (echo off) never reaches the terminal's text, so
  it cannot reach the message.

## Marker

```
<paseo-message kind="command-ended" message-id="run-ended:paseo-run-…" run-id="paseo-run-…" title="C6 ended, 41m 03s" outcome="ended" exit-code="0" seconds="2463" note="…" length="…"/>
```

The chat shows it as the tool call `command_ended`, closed to its title. A tap
opens its parts (`commandEnd` on the detail, `code-run/command-end.tsx`): how it ended, the command and
the last lines. The daemon reads them back from the text with `readRunEndedText`, which sits beside
the code that writes it and leaves out the paragraph for the agent. Text it cannot read shows whole.

## Check it again

1. Start a throwaway daemon ([ad-hoc daemon testing](testing.md#ad-hoc-daemon-testing)) and a
   cheap chat. Ask it to reply with a ` ```bash tell=agent ` block that holds `sleep 60; seq 1 50`.
2. Tap Run. The box shows the switch on, and the chat shows one background job.
3. Close the app. After a minute, open it: the chat has the closed notice "… ended, 1m 00s", and
   the agent answered it. A tap on the notice shows lines 11 to 50.
4. Tests: `daemon-e2e/run-tells.e2e.test.ts` (real terminals, busy chat, restart),
   `agent/run-tells/index.test.ts`, `terminal/run-ends.test.ts`, and
   `packages/app/e2e/browser/run-tells.spec.ts` (the box and the notice).
