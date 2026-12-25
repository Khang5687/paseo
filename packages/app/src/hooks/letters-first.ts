import { subscribeNativeUserActivity } from "@/hooks/native-user-activity";

const STEP_MS = 60000;
let typedAt = -Infinity;
subscribeNativeUserActivity(() => {
  typedAt = performance.now();
});
export const isTyping = () => performance.now() - typedAt < 400;
/** The step of the clock we are in: a new one lets the reply grow once. */
export const replyStep = () => Math.floor(performance.now() / STEP_MS);
export const msToNextReplyStep = () => {
  const now = performance.now();
  return Math.min(STEP_MS - (now % STEP_MS), typedAt + 400 - now);
};
