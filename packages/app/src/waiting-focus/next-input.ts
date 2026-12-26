/** Native gives no focus on its own, so there is nothing for his next key or press to win over. */
export function onNextWordOrPress(_listener: () => void): () => void {
  return () => {};
}
