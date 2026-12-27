# Event loop stops

The daemon runs on one thread. While that thread is held, no message moves in any chat and no terminal echoes. `packages/server/src/server/stop-recorder.ts` writes one `event_loop_stopped` line to `daemon.log` for each stop over 200 ms, and nothing when there is none. The `eventLoopDelay` numbers in `ws_runtime_metrics` say how often and how long; this line says why.

## Reading a line

| Field               | Meaning                                                                                                                                  |
| ------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| `stopMs`            | How long the thread was held. The line is written about 250 ms after the stop.                                                           |
| `cpuMs`             | CPU time the main thread used in that time. Close to `stopMs`: it was computing. Far below: it was waiting. `null` on Node before 22.19. |
| `gcMs`, `majorGcMs` | Garbage collection during the stop.                                                                                                      |
| `majorFaults`       | Memory pages read back from disk, for the whole process. With low `cpuMs`: the daemon was swapped out.                                   |
| `preempted`         | Times the machine took a CPU away from the process. High, with low `cpuMs`: the machine was full.                                        |
| `work`              | What ran, per kind: how many, their total time, and the slowest one by name.                                                             |

Low `cpuMs` and a slow `database` entry is a disk wait or a lock. High `cpuMs`, little GC and an empty `work` is code nothing measures yet.

A kind can hold another: a `request` includes the `database` time of its first synchronous part, so the times do not add up to `stopMs`. A machine that slept is not reported.

## Naming more work

Call `noteWork(kind, startedAt, detail)` after work that runs without an `await` and grows with the data. It costs two clock reads, so put it around a batch and not inside a loop. `detail` goes to the log: a message type, an event type or SQL text without its values, never content from a chat.
