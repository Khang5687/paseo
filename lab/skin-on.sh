#!/usr/bin/env bash
# Draws a lab picture behind the app, whatever is picked in Settings, and fills the pill row past
# its width. Run at the repo's root.
set -euo pipefail
f=packages/app/src/skins/active.ts
perl -0pi -e 's/^import /import { useLabSkin } from ".\/lab-skin";\nimport /m; s/^  if \(id === null\) return \{ state: "off"/  const lab = useLabSkin();\n  if (lab) return lab;\n$&/m' "$f"
grep -n -i "lab" "$f"
# The phone's own question about notifications covers the app at any time.
q=packages/app/src/push-notifications/native-notifications.ts
perl -pi -e 's/await Notifications\.requestPermissionsAsync\(\)/{ status: "denied", granted: false }/' "$q"
grep -n '"denied", granted' "$q"
