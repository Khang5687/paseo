# Event loop stops

The daemon runs on one thread. While that thread is held, no message moves in any chat and no terminal echoes. `packages/server/src/server/stop-recorder.ts` writes one `event_loop_stopped` line to `daemon.log` for each stop over 200 ms, and nothing when there is none. The `eventLoopDelay` numbers in `ws_runtime_metrics` say how often and how long; this line says why.

## Reading a line

| Field               | Meaning                                                                                                                                  |
| ------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| `stopMs`            | How long the thread was held, up to 50 ms less than the real time. The line is written about 250 ms after the stop.                      |
| `upTo`              | The daemon was idle before this stop, so `stopMs` is all the busy time of one second, and can be several shorter stops.                  |
| `cpuMs`             | CPU time the main thread used in that time. Close to `stopMs`: it was computing. Far below: it was waiting. `null` on Node before 22.19. |
| `gcMs`, `majorGcMs` | Garbage collection during the stop.                                                                                                      |
| `majorFaults`       | Memory pages read back from disk, for the whole process. With low `cpuMs`: the daemon was swapped out.                                   |
| `preempted`         | Times the machine took a CPU away from the process. High, with low `cpuMs`: the machine was full.                                        |
| `work`              | What ran, per kind: how many, their total time, and the slowest one by name.                                                             |

Low `cpuMs` and a slow `database` entry is a disk wait or a lock. One `database` entry is a whole transaction, named after its slowest statement; the time counts until the next statement, so it includes what the caller did with the rows. `BEGIN IMMEDIATE` is a wait for the write lock. `COMMIT of <statement>` is a wait for the disk, named with the last statement before it. High `cpuMs`, little GC and an empty `work` is code nothing measures yet.

An empty `work` while an agent starts, wakes up or reloads: `agent.launch.ended` comes once per launch, with the agent, its provider, and the time and `busyMs` of every step. The step with about as much `busyMs` as `stopMs` held the thread, unless other work ran beside it.

Watching a checkout is not in `work`: on Linux, where every directory needs a watch of its own, the file observer does that on another thread. `fileChanges` is what the daemon does with the changes it reports.

A kind can hold another: a `request` includes the `database` time of its first synchronous part, so the times do not add up to `stopMs`. On macOS and Windows the clock runs on while the machine sleeps, so there a stop of 10 seconds or more with hardly any CPU time says `maybeSlept`.

## While the daemon is idle

Watching costs more than an idle daemon does: Node's 10 ms delay monitor and the recorder's 50 ms beat wake the process 120 times a second. When the loop was busy for less than 3% of the time between two `ws_runtime_metrics` lines, the recorder turns the monitor off and beats once a second. A second with 50 ms of work wakes it.

A one-second beat that only looks at the clock misses nearly every stop, because the stop is over when the beat is due. The idle beat reads `performance.eventLoopUtilization().active` instead, which adds up the time the loop was not waiting for events. So the first stop after an idle spell still gets its line, and its length still reaches `maxMs`. That number is a sum too, so `eventLoopDelay` then says `maxUpTo: true`: a phone that connects after a quiet spell does 400 ms of work in small pieces, and reads as 400. Delays under 50 ms go unmeasured while idle: `p50Ms` and `p99Ms` cover only the time the daemon was awake.

## Naming more work

Call `noteWork(kind, startedAt, detail)` after work that runs without an `await` and grows with the data. It costs two clock reads, so put it around a batch and not inside a loop. `detail` goes to the log: a message type, an event type or SQL text without its values, never content from a chat.
