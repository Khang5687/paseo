// Turns an agent's raw error text into a few plain words for a notification:
// "ChatGPT usage limit, back at 18:00". The raw text stays on the agent for the chat.

const GENERIC_REASON_LIMIT = 120;

// The first brand an error names; ChatGPT before Codex and OpenAI because Codex errors name all three.
const BRANDS: ReadonlyArray<readonly [string, RegExp]> = [
  ["ChatGPT", /chatgpt/i],
  ["Codex", /\bcodex\b/i],
  ["Claude", /claude|anthropic/i],
  ["OpenAI", /openai/i],
  ["Gemini", /gemini/i],
  ["Copilot", /copilot/i],
];

const SAFETY_PATTERN =
  /\brefusal\b|safety|content[\s_-]?(?:policy|filter)|usage polic|acceptable use|policy violation|flagged|moderation/i;
const BALANCE_PATTERN =
  /insufficient[\s_-]?(?:balance|funds|quota|credits?)|credit balance is too low|out of credits|run out of credits|balance[\s_-]?(?:exhausted|empty)|payment[\s_-]?required/i;
const USAGE_LIMIT_PATTERN =
  /usage[\s_-]?limit|usage_not_included|limit[\s_-]reached|limit has been reached|quota[\s_-]?(?:exceeded|reached)|out of (?:extra )?usage|hit your (?:\w+ )?limit|resource[\s_-]?exhausted/i;
const RATE_LIMIT_PATTERN = /rate[\s_-]?limit|too many requests|\b429\b/i;
const MISSING_API_KEY_PATTERN =
  /(?:no|missing)[\s_-]+api[\s_-]?key|api[\s_-]?key\b[^.\n]{0,40}\b(?:missing|not (?:set|found|configured|provided)|required)/i;
const INVALID_API_KEY_PATTERN = /(?:invalid|incorrect|bad)[\s_-]+api[\s_-]?key/i;
const LOGIN_PATTERN =
  /unauthori[sz]ed|\b401\b|authentication|not (?:logged|signed) in|log ?in again|sign ?in again|login|(?:token|session|credentials?)[^.\n]{0,20}expired|expired[^.\n]{0,20}(?:token|session|credentials?)|oauth|re-?auth/i;
const NETWORK_PATTERN =
  /ENOTFOUND|EAI_AGAIN|ECONNREFUSED|ECONNRESET|ETIMEDOUT|ENETUNREACH|EHOSTUNREACH|fetch failed|network (?:error|is unreachable)|socket hang up|getaddrinfo|connection (?:error|refused|reset|timed out)|unable to connect|no internet|offline/i;

const RESET_EPOCH_PATTERN =
  /(?:\|\s*|resets?[\s_-]?at\W{0,4}|retry[\s_-]?at\W{0,4})(\d{10}(?:\d{3})?)\b/i;
const RESET_DELAY_PATTERN =
  /(?:try again|retry|resets?|available again|back)\s+in\s+(?:about\s+|~\s*)?(\d+(?:\.\d+)?)\s*(seconds?|secs?|s|minutes?|mins?|m|hours?|hrs?|h|days?|d)\b/i;
const RESET_CLOCK_PATTERN =
  /(?:try again|resets?|available again|back)\s+(?:at\s+)?(\d{1,2}:\d{2}(?:\s*[ap]\.?m)?|\d{1,2}\s*[ap]\.?m)(?!\w)/i;

const UNIT_MS: Record<string, number> = { s: 1_000, m: 60_000, h: 3_600_000, d: 86_400_000 };

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

// Daemon-local clock time; a reset on another day also names the day.
function formatResetTime(resetMs: number, nowMs: number): string {
  const reset = new Date(resetMs);
  const now = new Date(nowMs);
  const clock = `${String(reset.getHours()).padStart(2, "0")}:${String(reset.getMinutes()).padStart(2, "0")}`;
  const sameDay =
    reset.getFullYear() === now.getFullYear() &&
    reset.getMonth() === now.getMonth() &&
    reset.getDate() === now.getDate();
  return sameDay ? clock : `${reset.getDate()} ${MONTHS[reset.getMonth()]} ${clock}`;
}

function findResetTime(error: string, nowMs: number): string | null {
  const epoch = RESET_EPOCH_PATTERN.exec(error);
  if (epoch) {
    const value = Number(epoch[1]);
    const resetMs = epoch[1].length === 13 ? value : value * 1_000;
    if (resetMs > nowMs) return formatResetTime(resetMs, nowMs);
  }
  const delay = RESET_DELAY_PATTERN.exec(error);
  if (delay) {
    const unitMs = UNIT_MS[delay[2].charAt(0).toLowerCase()];
    return formatResetTime(nowMs + Number(delay[1]) * unitMs, nowMs);
  }
  const clock = RESET_CLOCK_PATTERN.exec(error);
  if (clock) return clock[1].replace(/\s+/g, " ").trim();
  return null;
}

function withReset(error: string, words: string, nowMs: number): string {
  const reset = findResetTime(error, nowMs);
  return reset ? `${words}, back at ${reset}` : words;
}

function firstLine(error: string): string {
  const line =
    error
      .split("\n")
      .map((part) => part.trim())
      .find((part) => part.length > 0) ?? "";
  const jsonMessage = /"message"\s*:\s*"((?:[^"\\]|\\.)+)"/.exec(line)?.[1];
  const text = (jsonMessage ?? line).replace(/^(?:\w*error:\s*)+/i, "").trim();
  if (text.length <= GENERIC_REASON_LIMIT) return text;
  return `${text.slice(0, GENERIC_REASON_LIMIT - 3).trimEnd()}...`;
}

/** Codes a failed turn carries when the account's limit or balance is used up. */
const USED_UP_CODES: ReadonlySet<string> = new Set(["rate_limit", "billing_error"]);

/**
 * Whether a turn failed because the account's usage limit or balance is used up, so the next turn
 * would fail the same way. A short "too many requests" does not count.
 */
export function isUsageUsedUp(failure: { error: string; code?: string }): boolean {
  if (failure.code && USED_UP_CODES.has(failure.code)) return true;
  if (SAFETY_PATTERN.test(failure.error)) return false;
  return BALANCE_PATTERN.test(failure.error) || USAGE_LIMIT_PATTERN.test(failure.error);
}

/** A short plain reason for an agent error, or null when the error text is empty. */
export function describeAgentError(error: string | null | undefined, nowMs: number): string | null {
  const text = error?.trim();
  if (!text) return null;
  if (SAFETY_PATTERN.test(text)) return "safety refusal";
  const brand = BRANDS.find(([, pattern]) => pattern.test(text))?.[0];
  const branded = (words: string) => (brand ? `${brand} ${words}` : words);
  if (BALANCE_PATTERN.test(text)) return branded("balance empty");
  if (USAGE_LIMIT_PATTERN.test(text)) return withReset(text, branded("usage limit"), nowMs);
  if (RATE_LIMIT_PATTERN.test(text)) return withReset(text, branded("rate limit"), nowMs);
  if (MISSING_API_KEY_PATTERN.test(text)) return brand ? `no ${brand} API key` : "no API key";
  if (INVALID_API_KEY_PATTERN.test(text)) return branded("API key rejected");
  if (LOGIN_PATTERN.test(text)) return branded("login expired");
  if (NETWORK_PATTERN.test(text)) return "no internet";
  return firstLine(text) || null;
}
