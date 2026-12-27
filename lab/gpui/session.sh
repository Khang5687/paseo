#!/usr/bin/env bash
# Lab: keeps one Mac for a while. Every time lab/gpui/live.sh changes on the branch it runs, and
# what it leaves in $OUT goes to the branch lab/mac-gpui-out. A live.sh that says "stop" ends it.
set -u
cd "$GITHUB_WORKSPACE" || exit 1
publish() {
  rm -rf "$RUNNER_TEMP/pub"
  mkdir -p "$RUNNER_TEMP/pub"
  # Recordings are big; the numbers and single pictures are what is read.
  rsync -a --max-size=8m "$OUT/" "$RUNNER_TEMP/pub/"
  tail -c 60000 "$RUNNER_TEMP/daemon.log" > "$RUNNER_TEMP/pub/daemon-tail.log"
  cd "$RUNNER_TEMP/pub" || return
  git init -q -b out
  git add -A
  git -c user.name=lab -c user.email=lab@localhost commit -qm "$1"
  git push -qf "https://x-access-token:$GH_TOKEN@github.com/$GITHUB_REPOSITORY.git" out:lab/mac-gpui-out
  cd "$GITHUB_WORKSPACE" || return
}
last=""
end=$((SECONDS + 19000))
while ((SECONDS < end)); do
  git fetch -q --depth 1 origin lab/mac-gpui && git checkout -q FETCH_HEAD -- lab
  now=$(shasum lab/gpui/live.sh | cut -c1-12)
  if [[ $now != "$last" ]]; then
    last=$now
    head -3 lab/gpui/live.sh | grep -q '^# stop' && break
    echo "$(date +%T) run $now"
    echo "running $now" > "$OUT/state.txt"
    publish "running $now"
    bash lab/gpui/live.sh > "$OUT/live.log" 2>&1
    echo "done $now exit $?" > "$OUT/state.txt"
    tail -5 "$OUT/live.log"
    publish "done $now"
  fi
  sleep 15
done
publish "session over"
