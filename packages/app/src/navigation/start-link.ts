/**
 * The link the app starts with. When Android shut the app behind his back, its task is still there:
 * a tapped link reaches the new process as a second intent, and React Native's `getInitialURL` keeps
 * naming the first one, so the app opened on the last page instead. `readLatest` knows the second.
 * Only the first start of a process asks it: after Back closes the app, it still holds a link he
 * opened long ago.
 */
export function createStartLink(
  readLatest: () => string | null,
): <Link extends string | null>(link: Link) => string | Link {
  let isProcessStart = true;
  return (link) => {
    if (!isProcessStart) return link;
    isProcessStart = false;
    return readLatest() ?? link;
  };
}
