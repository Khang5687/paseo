import { randomUUID } from "node:crypto";
import { mkdtempSync, renameSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// Settings Paseo needs from OMP. No RPC changes a setting, so they ride in a `--config`
// overlay, which OMP layers above the user's global and project config.
//
// `goal.continuationModes`: OMP continues an active goal between turns only in the run modes
// listed here, and the default lists the TUI alone. Without "rpc" a goal stops when the agent
// first yields.
//
// `display.shellVisualization`: a trace of the running shell command for the TUI's live card.
// Paseo does not draw it, and OMP resends the whole trace, up to 1 MB, several times a second.
// Shell loops then pass OMP's 128 MiB limit on unread output, and OMP exits mid-turn.
const OMP_CONFIG_OVERLAY = `goal:
  continuationModes:
    - interactive
    - rpc
display:
  shellVisualization: false
`;

let overlayDirectory: string | null = null;

/**
 * Writes the overlay and returns its path. OMP refuses to launch when a `--config` file is
 * missing or unreadable, so every launch rewrites it (the OS may clean the temp dir) and
 * swaps it in with a rename. The directory comes from `mkdtemp` (mode 0700): an overlay can
 * set any OMP setting, so it must not sit at a predictable path other users can write.
 * Synchronous so the launch spawns OMP in the same tick it was asked to.
 */
export function writeOmpConfigOverlay(): string {
  try {
    overlayDirectory ??= mkdtempSync(join(tmpdir(), "paseo-omp-"));
    return writeOverlay(overlayDirectory);
  } catch {
    overlayDirectory = mkdtempSync(join(tmpdir(), "paseo-omp-"));
    return writeOverlay(overlayDirectory);
  }
}

function writeOverlay(directory: string): string {
  const path = join(directory, "config.yml");
  const staging = `${path}.${randomUUID()}`;
  writeFileSync(staging, OMP_CONFIG_OVERLAY, { mode: 0o600 });
  renameSync(staging, path);
  return path;
}
