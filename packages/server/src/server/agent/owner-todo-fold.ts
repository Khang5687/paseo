import type { Logger } from "pino";

const FOLD_INTERVAL_MS = 10 * 60 * 1000;

/**
 * Folds old to-dos away at startup and every 10 minutes, so a dot goes by itself when its 7 days
 * pass. Returns the stop function.
 */
export function startOwnerTodoFold(options: {
  fold: () => Promise<void>;
  logger: Logger;
}): () => void {
  const fold = () => {
    options.fold().catch((err: unknown) => {
      options.logger.warn({ err }, "agent.owner_todos.fold_failed");
    });
  };
  fold();
  const timer = setInterval(fold, FOLD_INTERVAL_MS);
  timer.unref();
  return () => clearInterval(timer);
}
