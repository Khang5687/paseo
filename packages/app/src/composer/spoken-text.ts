import { wrapSpokenInput } from "@getpaseo/protocol/voice/spoken-input";

/**
 * What the agent gets for a message the user sent from the composer. Words from the message box
 * mic go in the spoken-input tag, so the agent knows they may be misheard. Titles, branch names
 * and commands take the plain words, never this.
 */
export function agentMessageText(text: string, spoken: boolean | undefined): string {
  return spoken && text.trim() ? wrapSpokenInput(text, "dictation") : text;
}
