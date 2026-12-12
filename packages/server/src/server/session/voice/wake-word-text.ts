// "Hey Jarvis" wakes the mic on the device. When the mic was already open the words reach STT
// too, so a leading "Hey Jarvis" is dropped from the transcript: "Hey Jarvis, list chats" must
// run the "list chats" command, and "Hey Jarvis" alone must send nothing. STT writes it as
// "Hey Jarvis.", "Hey, Jarvis!" or "Hi Jarvis,". "Jarvis" without the greeting stays: it may be
// a name in the message.
const LEADING_WAKE_WORD =
  /^\s*(?:hey|hi|hay)[\s,.!?;:\u2013\u2014-]*jarvis(?![\p{L}\p{N}'\u2019])[\s,.!?;:\u2026\u2013\u2014-]*/iu;

export function dropWakeWord(transcript: string): string {
  return transcript.replace(LEADING_WAKE_WORD, "");
}
