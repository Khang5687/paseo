// The words the lab looks for. seed.mjs puts them in, the measuring scripts type them.
export const WORDS = {
  common: "harbor", // in about 2000 messages
  old: "zephyrite", // in one message near the start, never loaded when a chat opens
  last: "marzipanel", // in the last messages only
  deep: "quillfern", // far down in the longest reply, in the middle of the chat
  none: "xylotrope",
  near: "thistledove", // in the reader's message one turn up, loaded when the chat opens
  middle: "ferrowick", // one of OLD_WORDS, in the middle of the chat
  // At the end of the reply before the last turn:
  plainText: "marigoldine",
  bold: "boldfennel",
  link: "linkthrush",
  url: "mossgate", // in a bare address
  path: "pinewhistle", // in a file path
  code: "cloverbolt", // in inline code
  inBold: "saffronel", // in the middle of a bold phrase
  signs: "quartzine", // beside a plain star and a plain bracket
  accented: "được",
  plain: "duoc", // finds "được" on a host with timelineSearchAnyAccent
};
/** Each in one message that is not loaded when the chat opens: how far into the chat, and which message of the turn. */
export const OLD_WORDS = [
  { word: "jasperlune", at: 0, reply: "ask" },
  { word: "kestrelmoor", at: 0.002, reply: "last" },
  { word: "brontalux", at: 0.02, reply: "last" },
  { word: "cindervane", at: 0.15, reply: "ask" },
  { word: "dovetarnish", at: 0.33, reply: "last" },
  { word: "ferrowick", at: 0.52, reply: "middle" },
  { word: "glimmerquay", at: 0.7, reply: "last" },
  { word: "hollowspire", at: 0.88, reply: "ask" },
];
export const CHAT_TITLE = "The big made-up chat";
export const LONG_TITLE =
  "Wedding photo archive and print orders for the whole family, second try after the move";
export const PORT = 6812;
