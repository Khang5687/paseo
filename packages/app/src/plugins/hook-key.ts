const keys = new WeakMap<object, string>();
let lastKey = 0;

/**
 * A React key for the component that calls a plugin's hook. A reload of the plugin brings a new hook
 * under the same id; with this key it starts afresh, and not with the old hook's state, which a
 * query keeps tied to the client of the plugin copy that is gone.
 */
export function pluginHookKey(hook: (...args: never[]) => unknown): string {
  let key = keys.get(hook);
  if (!key) {
    lastKey += 1;
    key = String(lastKey);
    keys.set(hook, key);
  }
  return key;
}
