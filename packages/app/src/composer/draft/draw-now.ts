/** The phone draws and types in two threads, so there is nothing to wait for here. */
export function drawNow(update: () => void): void {
  update();
}
