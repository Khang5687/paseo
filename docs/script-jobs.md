# Script jobs

A script job is a long script an agent starts outside its provider: a fork build, a fork release.
The script registers itself with the daemon, and the agent's chat shows it as a pill above the
composer: its name, a progress bar and the time left. Tapping the pill opens the log. While it runs
the chat counts as waiting on it (hourglass, "Waiting: Fork build", the steady blue dot). When it
ends you get one push that opens the chat.

## Registering a job

```bash
id=$(paseo job start --name "Fork build" --agent "$PASEO_AGENT_ID" --log /abs/path/stderr.log --pid "$$" --json | jq -r .jobId)
# ... the long work ...
paseo job end "$id" --status ok --summary "build OK"
```

- `--agent` defaults to `$PASEO_AGENT_ID`. Without either the command fails.
- `--log` must be an absolute path. The daemon reads its last 16 KB every 5 s and shows the last 20
  lines, ANSI colors stripped.
- `--pid` defaults to the CLI's parent process. Pass it explicitly from scripts: the parent is
  often a short-lived subshell (`$(...)`, a pipe, an npm wrapper), and a gone pid fails the job on
  the next check. `$$` in bash, `process.pid` in Node.
- `--status` is `ok` or `failed`; anything else is refused.
- `paseo job end` on a job that already ended exits with `JOB_NOT_RUNNING`.
- A host without the feature (`server_info.features.scriptJobs`) exits with
  `DAEMON_UPDATE_REQUIRED`.

Registering never fails the script: `scripts/fork-build-bg.mjs`, `scripts/fork-release-bg.mjs`
(`--name "Fork release"`) and `scripts/fork-sync-bg.mjs` (`--name "Fork sync"`) call the CLI
through a helper that logs and carries on when the daemon cannot be reached.

## Time left

The estimate is the median of the last 5 `ok` runs with the same name. Failed runs do not count,
since a build that dies in minute 2 says nothing about a full one. The daemon keeps the last 10
durations per name in `$PASEO_HOME/script-jobs.json`, so estimates survive a restart.

- No history yet: no bar, the pill counts up ("running 12 min").
- Before the estimate: a bar and "about 42 min left".
- Past the estimate: a full striped bar and "longer than usual · 92 min".

## When a job ends without `end`

The daemon checks every 5 s. A job is marked failed when:

- its pid is gone ("The script stopped without reporting its end."), or
- it has run for 24 hours ("No end reported after 24 hours.").

Running jobs are saved in the same file. After a daemon restart they come back, and a job whose pid
died while the daemon was down fails at once.

## After the end

The row turns green ("done · 84 min") or red ("failed · 84 min") and stays for 1 hour, in memory
only; a restart drops ended rows. The push says "Fork build finished: ok" with the duration and the
summary, and opens the chat. It follows the normal notification rules (no push while you look at
that chat, none for a snoozed project). No message goes to the agent: it started the job and can
read the result from the log or the script's own report.

Jobs cannot be stopped from the app. Stop the script itself (for a fork build, `systemctl --user
stop paseo-fork-build-<time>`); the daemon then marks the job failed.

## Agent steps

The same chat surfaces show how far an agent is through its own to-do list: "3 of 7 steps", read
from the newest `todo` item in its timeline. It shows on the sidebar row and on the Waiting pill
while the agent runs, never as a time guess. An agent with no to-do list shows nothing extra. The
count lives in daemon memory (`todoProgress` on the agent payload); after a restart it comes back
with the agent's next to-do update.

## Check it again

1. Start a dev daemon on its own home and port with the mock provider, as in
   [ad-hoc daemon testing](testing.md#ad-hoc-daemon-testing).
2. Start a chat, then from a shell:
   `paseo job start --name "Fork build" --agent <id> --log /tmp/job.log --pid <pid of a sleep 600>`.
   The chat shows the pill with "running 0 min"; the sidebar row shows "Waiting: Fork build".
3. To see the bar, seed `durations` in `$PASEO_HOME/script-jobs.json` before the daemon starts
   (`{"running":[],"durations":{"Fork build":[3600000]}}`); to see "longer than usual", seed a
   duration shorter than the run.
4. `paseo job end <job id> --status ok --summary "build OK"`: the pill turns green and reads
   "done · N min".
5. `packages/app/e2e/browser/script-jobs.spec.ts` does all of this at desktop and phone width.
