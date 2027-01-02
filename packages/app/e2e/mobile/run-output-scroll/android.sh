#!/usr/bin/env bash
set -euo pipefail

# A finger on the output of a Run card scrolls the output, not the sheet around it.
# Run it from the repository root, on an Android phone or emulator.
# Open the "Waiting on you" sheet of a chat, press Run on a command that prints 25 lines or more
# and then waits, for example:
#   for i in $(seq 40); do echo "line $i"; done; read -r answer
session="${1:?Pass the agent-device session with the sheet and its running card open}"
artifacts="${2:-.artifacts/run-output-scroll}"
mkdir -p "$artifacts"

ad() {
  agent-device "$@" --session "$session"
}

# The last one is the sheet's: the chat behind it may show a card of its own.
box_of() {
  ad snapshot --json | jq -er --arg id "$1" '
    [.data.nodes[] | select(.identifier == $id and .rect.height > 0) | .rect] | last
    | [.x, .y, .width, .height] | map(floor) | @tsv
  '
}

fail() {
  printf '%s\n' "$1" >&2
  exit 1
}

card=$(box_of code-run-close)
read -r x y width height < <(box_of code-run-output)
middle_x=$((x + width / 3))
middle_y=$((y + height / 2))
step=$((height / 3))

# A picture of the output alone. The clock and the chat behind may change while the finger moves.
look() {
  ad screenshot "$artifacts/$1-screen.png" > /dev/null
  node -e '
    const [from, to, ...box] = process.argv.slice(1);
    const [left, top, width, height] = box.map(Number);
    require("sharp")(from).extract({ left, top, width, height }).png().toFile(to);
  ' "$artifacts/$1-screen.png" "$artifacts/$1.png" "$x" "$y" "$width" "$height"
}

look newest
ad gesture pan "$middle_x" "$((middle_y - step / 2))" 0 "$step" 900
sleep 2
[[ "$(box_of code-run-close)" == "$card" ]] || fail 'The sheet moved with a slow drag on the output.'
look older
if cmp -s "$artifacts/newest.png" "$artifacts/older.png"; then
  fail 'A slow drag did not scroll the output.'
fi

# A thumb goes sideways as much as down. The sheet's pan counts both, the scroll view only down.
ad gesture pan "$middle_x" "$((middle_y - step / 2))" "$step" "$step" 1500
sleep 2
[[ "$(box_of code-run-close)" == "$card" ]] || fail 'The sheet moved with a slanted drag on the output.'
look slanted
if cmp -s "$artifacts/older.png" "$artifacts/slanted.png"; then
  fail 'A slanted drag did not scroll the output.'
fi

for _ in 1 2 3; do
  ad swipe "$middle_x" "$((middle_y - step))" "$middle_x" "$((middle_y + step))"
done
sleep 2
[[ "$(box_of code-run-close)" == "$card" ]] || fail 'Flicks on the output moved or closed the sheet.'
look first
if cmp -s "$artifacts/slanted.png" "$artifacts/first.png"; then
  fail 'A flick did not scroll the output.'
fi
printf 'The output scrolls and the sheet stays.\n'
