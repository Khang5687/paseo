// "Attach a photo": a spoken command that opens the app's photo and video picker. Fixed English
// and Vietnamese words matched on the whole utterance, no model, like "go to" (voice-navigate.ts).
// The daemon only asks; the app opens the picker, uploads what the owner picked and answers.

import type { InlineAttachmentRef, UploadedFileAttachment } from "@getpaseo/protocol/messages";
import { wordsOf } from "@getpaseo/protocol/voice/chat-match";

/** What the app answers after its picker closed (`voice.attach_media.response`). */
export interface VoiceMediaPick {
  attachments: UploadedFileAttachment[];
  /** Names of picked files over the upload limit, left out. */
  tooLarge: string[];
  /** The picker or an upload broke. */
  failed: boolean;
}

/** How long the picker may stay open before voice stops waiting and listens again. */
export const MEDIA_PICK_TIMEOUT_MS = 10 * 60 * 1000;

// Said when a file is over the upload limit. Each device picks its own limit in Settings, so the
// daemon says it without a number; the app's toast shows the size.
const UPLOAD_LIMIT_SPEECH = "the upload limit";

export const OPENING_PICKER_SPEECH = "Opening photos.";
export const NOTHING_ATTACHED_SPEECH = "No photos attached.";
export const PICK_FAILED_SPEECH = "I couldn't attach those.";

// wordsOf drops accents ("gửi ảnh" is "gui anh") and turns "one" into "1"; đ has no accent mark
// to drop, so both spellings are listed.
const LEAD = /^(?:(?:ok|okay|hey|please|now|and|so|can you|could you|i want to|let me|lets) )+/;
const TRAIL = / (?:please|now|over|for me|to (?:this|the) (?:chat|message))+$/;
const ENGLISH =
  /^(?:attach|send|add|share|pick|choose|select|upload)(?: (?:a|an|the|some|my|1|2|3|4|5|more))? (?:photos?|pictures?|pics?|images?|videos?|media)(?: (?:and|or) (?:a |some )?(?:photos?|pictures?|videos?))?$/;
const VIETNAMESE =
  /^(?:gui|đinh kem|dinh kem|them|chon)(?: (?:mot|may|vai|cac|nhung))? (?:anh|hinh|hinh anh|video|clip)(?: (?:va|hoac) (?:anh|hinh|video|clip))?$/;

/**
 * The whole utterance asks to attach photos or videos: "attach a photo", "send pictures", "add a
 * video", "gửi ảnh", "đính kèm ảnh", "gửi video". Longer sentences ("send a picture of the bug to
 * Bob") are talk for the agent.
 */
export function isAttachMediaCommand(transcript: string): boolean {
  const spoken = wordsOf(transcript).join(" ").replace(LEAD, "").replace(TRAIL, "");
  return ENGLISH.test(spoken) || VIETNAMESE.test(spoken);
}

/**
 * Labels the picks the way the composer labels its attachments ("Image #1", "File #2"): the agent
 * gets each file's path, and the chat shows them as it does a typed message's.
 */
export function spokenAttachmentRefs(
  attachments: readonly UploadedFileAttachment[],
): InlineAttachmentRef[] {
  return attachments.map((attachment, index) => ({
    label: `${attachment.role === "image" ? "Image" : "File"} #${index + 1}`,
    attachmentIndex: index,
  }));
}

function leftOutSpeech(tooLarge: number): string {
  if (tooLarge === 0) return "";
  if (tooLarge === 1) return `One file is over ${UPLOAD_LIMIT_SPEECH} and was left out.`;
  return `${tooLarge} files are over ${UPLOAD_LIMIT_SPEECH} and were left out.`;
}

/** What voice says once the picker closed. */
export function buildMediaPickSpeech(pick: VoiceMediaPick | null): string {
  if (!pick) return NOTHING_ATTACHED_SPEECH;
  const count = pick.attachments.length;
  const over = leftOutSpeech(pick.tooLarge.length);
  if (count === 0) {
    if (over) return over;
    return pick.failed ? PICK_FAILED_SPEECH : NOTHING_ATTACHED_SPEECH;
  }
  return [`Attached ${count}.`, over, "Say your message."].filter(Boolean).join(" ");
}
