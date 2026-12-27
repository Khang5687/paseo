/** How long a terminal nobody can see keeps its output before parsing it in one batch. */
export const HIDDEN_TERMINAL_OUTPUT_BEAT_MS = 1_000;

/** Live output a hidden terminal may hold. It bounds the memory and the parse a return waits for. */
export const HIDDEN_TERMINAL_OUTPUT_LIMIT = 32 * 1024;
