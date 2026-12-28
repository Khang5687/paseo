#!/usr/bin/env bash
# Lab: keeps one Mac for a while. Every time lab/gpui/live.sh changes on the branch it runs (a run
# still going is stopped first), and what it leaves in $OUT goes to the branch lab/mac-gpui-out,
# the log every two minutes. A live.sh that says "stop" ends it.
set -u
cd "$GITHUB_WORKSPACE" || exit 1
address=$(curl -s "https://dns.google/resolve?name=github.com&type=A" | jq -r '.Answer[-1].data')
publish() {
  (
    rm -rf "$RUNNER_TEMP/pub"
    mkdir -p "$RUNNER_TEMP/pub"
    # Recordings are big; the numbers and single pictures are what is read.
    rsync -a --max-size=8m "$OUT/" "$RUNNER_TEMP/pub/"
    tail -c 60000 "$RUNNER_TEMP/daemon.log" > "$RUNNER_TEMP/pub/daemon-tail.log"
    ps -axo pid,etime,time,command | grep -iE "paseo|screen|keys|measure" | cut -c1-200 > "$RUNNER_TEMP/pub/ps.txt"
    cd "$RUNNER_TEMP/pub" || return
    git init -q -b out
    git add -A
    git -c user.name=lab -c user.email=lab@localhost commit -qm "$1"
    # live.sh may have shut github.com out for the apps; git goes to its address by itself.
    git -c "http.curloptResolve=github.com:443:$address" push -qf \
      "https://x-access-token:$GH_TOKEN@github.com/$GITHUB_REPOSITORY.git" out:lab/mac-gpui-out
  )
}
last=""
job=0
beat=0
end=$((SECONDS + 19000))
while ((SECONDS < end)); do
  git -c "http.curloptResolve=github.com:443:$address" fetch -q --depth 1 origin lab/mac-gpui &&
    git checkout -q FETCH_HEAD -- lab
  now=$(shasum lab/gpui/live.sh | cut -c1-12)
  if [[ $now != "$last" ]]; then
    if ((job)); then
      kill -- "-$job" 2> /dev/null
      sleep 3
      kill -9 -- "-$job" 2> /dev/null
      sudo sed -i "" "/github.com/d" /etc/hosts
    fi
    last=$now
    head -3 lab/gpui/live.sh | grep -q '^# stop' && break
    echo "$(date +%T) run $now"
    echo "running $now" > "$OUT/state.txt"
    cp lab/gpui/live.sh "$RUNNER_TEMP/live.sh"
    set -m
    bash "$RUNNER_TEMP/live.sh" > "$OUT/live.log" 2>&1 &
    job=$!
    set +m
    beat=$SECONDS
  elif ((job)) && ! kill -0 "$job" 2> /dev/null; then
    wait "$job"
    echo "done $now exit $?" > "$OUT/state.txt"
    job=0
    tail -5 "$OUT/live.log"
    publish "done $now"
  elif ((job && SECONDS - beat > 120)); then
    beat=$SECONDS
    publish "running $now"
  fi
  sleep 10
done
publish "session over"
