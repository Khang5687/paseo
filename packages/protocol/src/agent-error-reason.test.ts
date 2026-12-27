import { describe, expect, it } from "vitest";
import { describeAgentError, isUsageUsedUp } from "./agent-error-reason.js";

// Local clock times, so the expected "back at" text does not depend on the machine's time zone.
const NOW_MS = new Date(2026, 11, 10, 17, 15).getTime();
const SIX_PM_SECONDS = Math.floor(new Date(2026, 11, 10, 18, 0).getTime() / 1000);

it.each([
  ["You've hit your usage limit. Try again at 6:04 PM.", true],
  ["You've hit your session limit · resets 3pm", true],
  ["You've hit your weekly limit · resets Oct 9 at 9am", true],
  ["You've hit your monthly spend limit", true],
  ["Claude AI usage limit reached|1766833200", true],
  ["Your credit balance is too low to access the Anthropic API.", true],
  ["429 Too Many Requests", false],
  ["API Error: Server is temporarily limiting requests (not your usage limit)", false],
  ["Rate limit reached for gpt-5 in organization org-1 on tokens per min (TPM)", false],
  ["Context limit reached", false],
  ["refusal: this message breaks the usage policy limit reached", false],
  ["Login expired", false],
])("knows whether the next turn would hit the same limit: %s", (error, usedUp) => {
  expect(isUsageUsedUp(error)).toBe(usedUp);
});

describe("describeAgentError", () => {
  it.each([
    [
      "Codex usage limit with a delay",
      "You have hit your ChatGPT usage limit (plus plan). Try again in ~45 min.",
      "ChatGPT usage limit, back at 18:00",
    ],
    [
      "Codex usage limit code with an epoch reset",
      '429 {"error":{"type":"usage_limit_reached","message":"The usage limit has been reached","resets_at":' +
        `${SIX_PM_SECONDS}}}`,
      "usage limit, back at 18:00",
    ],
    [
      "Claude usage limit with a pipe epoch",
      `Claude AI usage limit reached|${SIX_PM_SECONDS}`,
      "Claude usage limit, back at 18:00",
    ],
    [
      "usage limit with a clock time",
      "You've hit your usage limit. Upgrade to Pro or try again at 6:04 PM.",
      "usage limit, back at 6:04 PM",
    ],
    [
      "usage limit with a reset on another day",
      "Claude usage limit reached. Try again in 2 days.",
      "Claude usage limit, back at 12 Dec 17:15",
    ],
    ["usage limit without a reset", "Weekly usage limit reached", "usage limit"],
    [
      "rate limit",
      "ChatGPT rate limit exceeded. Try again in ~2 min.",
      "ChatGPT rate limit, back at 17:17",
    ],
    ["rate limit as HTTP 429", "429 Too Many Requests", "rate limit"],
    [
      "no internet",
      "request to https://api.openai.com/v1/responses failed, reason: getaddrinfo ENOTFOUND api.openai.com",
      "no internet",
    ],
    ["no internet as fetch failure", "TypeError: fetch failed", "no internet"],
    ["login expired", "OAuth token has expired. Please run /login again.", "login expired"],
    ["login expired as 401", "401 Unauthorized", "login expired"],
    ["no API key", "No API key found for provider anthropic", "no Claude API key"],
    ["API key rejected", "Invalid API key · Please run /login", "API key rejected"],
    [
      "balance empty",
      "Your credit balance is too low to access the Anthropic API.",
      "Claude balance empty",
    ],
    ["balance empty as OpenAI quota", "insufficient_quota: check your plan", "balance empty"],
    [
      "safety refusal",
      "Claude Code is unable to respond to this request, which appears to violate our Usage Policy.",
      "safety refusal",
    ],
    ["safety refusal stop reason", "stop_reason: refusal", "safety refusal"],
  ])("maps %s", (_name, error, expected) => {
    expect(describeAgentError(error, NOW_MS)).toBe(expected);
  });

  it("falls back to the error's first line without its Error prefix", () => {
    expect(describeAgentError("Error: Provider crashed\n    at stack line", NOW_MS)).toBe(
      "Provider crashed",
    );
  });

  it("reads the message out of a JSON error body", () => {
    expect(
      describeAgentError(
        '500 {"type":"error","error":{"message":"Internal server error"}}',
        NOW_MS,
      ),
    ).toBe("Internal server error");
  });

  it("cuts a long first line short", () => {
    const reason = describeAgentError(`Something odd happened: ${"x".repeat(300)}`, NOW_MS);
    expect(reason?.length).toBe(120);
    expect(reason?.endsWith("...")).toBe(true);
  });

  it("returns null for an empty error", () => {
    expect(describeAgentError(undefined, NOW_MS)).toBeNull();
    expect(describeAgentError("   ", NOW_MS)).toBeNull();
  });
});
