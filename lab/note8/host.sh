#!/usr/bin/env bash
# host.sh start|stop|fill: the daemon that holds the big chat, on 127.0.0.1:6832 only, with its own home beside this file.
# start comes back once the daemon answers and every message is in its index; the daemon runs on until stop.
# fill makes the home and ids.json, once. The work is in host.mjs: some agents run "bash x.sh" inside their own
# shell, whose process numbers are not real ones.
exec node "$(dirname "$0")/host.mjs" "$@"
