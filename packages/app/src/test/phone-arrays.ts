/** Runs `work` with the arrays of a phone: Hermes, its JS engine, has no `toSorted`. */
export function withPhoneArrays<T>(work: () => T): T {
  const toSorted = Object.getOwnPropertyDescriptor(Array.prototype, "toSorted")!;
  Reflect.deleteProperty(Array.prototype, "toSorted");
  try {
    return work();
  } finally {
    Reflect.defineProperty(Array.prototype, "toSorted", toSorted);
  }
}
