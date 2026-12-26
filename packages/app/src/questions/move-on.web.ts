import { hasFinePointer } from "@/hooks/pointer-capabilities";
import { focusWithRetries } from "@/utils/web-focus";
import { OPEN_CARD_DATASET } from "./card-marks";

const CARD = "[data-answer-card]";
const FOOTER = "[data-answers-footer]";

/** The closest part of the page that holds both the cards and their Send. */
function listAround(element: HTMLElement): HTMLElement | null {
  let list: HTMLElement | null = element;
  while (list && !(list.querySelector(FOOTER) && list.querySelector(CARD))) {
    list = list.parentElement;
  }
  return list;
}

function focusField(card: HTMLElement): void {
  card.querySelector<HTMLElement>("textarea, input")?.focus();
}

const isUnanswered = (card: HTMLElement) =>
  card.dataset.answerCard === OPEN_CARD_DATASET.answerCard;

/** The Enter that finished the last answer may still be down, and Send must not hear it. */
function ignoreHeldKey(): void {
  const handleKeyDown = (event: KeyboardEvent) => {
    if (!event.repeat) return;
    event.preventDefault();
    event.stopPropagation();
  };
  document.addEventListener("keydown", handleKeyDown, true);
  document.addEventListener(
    "keyup",
    () => document.removeEventListener("keydown", handleKeyDown, true),
    { capture: true, once: true },
  );
}

/**
 * After an answer given with the keyboard: to the next question he has not answered, or to Send
 * once he answered them all. An answer given with the mouse or on a touch screen moves nothing.
 */
export function moveOnFromAnswer(card: unknown): void {
  if (!(card instanceof HTMLElement) || !hasFinePointer()) return;
  const active = document.activeElement;
  if (!active || !card.contains(active) || !active.matches(":focus-visible")) return;
  const list = listAround(card);
  if (!list) return;
  const cards = [...list.querySelectorAll<HTMLElement>(CARD)];
  const at = cards.indexOf(card);
  const next = [...cards.slice(at + 1), ...cards.slice(0, at)].find(isUnanswered);
  if (next) {
    focusField(next);
    return;
  }
  ignoreHeldKey();
  const send = () => [...list.querySelectorAll<HTMLElement>(`${FOOTER} button`)].at(-1);
  focusWithRetries({
    // Send works once the answer is in.
    deferInitialAttempt: true,
    focus: () => send()?.focus(),
    isFocused: () => document.activeElement === send(),
  });
}

/** Puts the cursor in the first question he has not answered. */
export function focusFirstOpenAnswer(footer: unknown): void {
  if (!(footer instanceof HTMLElement)) return;
  const cards = listAround(footer)?.querySelectorAll<HTMLElement>(CARD) ?? [];
  const first = [...cards].find(isUnanswered);
  if (first) focusField(first);
}
