#!/usr/bin/env bash
# Draws a lab picture behind the app, whatever is picked in Settings. Run at the repo's root.
set -euo pipefail
f=packages/app/src/skins/active.ts
sed -i '0,/^import /s//import { useLabSkin } from ".\/lab-skin";\nimport /' "$f"
sed -i 's/^  if (id === null) return { state: "off", id, error: null, metadata: null, images: null };/  const lab = useLabSkin();\n  if (lab) return lab;\n&/' "$f"
grep -n -i "lab" "$f"
