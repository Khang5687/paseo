// An email on the card: who it goes to, its subject, the mail it answers, and its words with his signature.
import { Icon } from "@getpaseo/plugin/client/ui";
import { useState, type ReactNode } from "react";
import { Pressable, Text, View } from "react-native";
import type { CardMessage } from "../shared/approval";
import { addressFault, addressesIn, isAddress, joinMail, splitMail, type Mail } from "../shared/mail";
import type { Edit, MailField } from "./card-memory";
import type { MailStyles } from "./mail-styles";
import { Bubble } from "./review-parts";
import type { CardStyles } from "./styles";
import { clockText } from "./wording";

const LABELS: Record<MailField, string> = { to: "To", cc: "Cc", subject: "Subject", body: "Text" };
/** While he changes one part: its name, what stands in the box, and where his words go. */
export interface FieldEdit {
  name: string;
  text: string;
  isAddresses: boolean;
  put: (text: string) => Partial<Edit>;
}

/** One address on each line, in the box. */
const typedFor = (mail: Mail, edit: Edit, field: "to" | "cc"): string => edit[field] ?? mail[field].join("\n");

export function fieldOf(message: CardMessage, edit: Edit, field: MailField = "body"): FieldEdit | null {
  const { mail } = message;
  if (!mail) return null;
  const name = LABELS[field];
  if (field === "to" || field === "cc") return { name, isAddresses: true, text: typedFor(mail, edit, field), put: (text) => ({ [field]: text }) };
  const words = splitMail(edit.text) ?? { subject: "", body: edit.text };
  return { name, isAddresses: false, text: words[field], put: (text) => ({ text: joinMail({ ...words, [field]: text }) }) };
}

/** Who gets it, with what he changed. */
export function peopleOf(mail: Mail, edit: Partial<Edit> | undefined): Pick<Mail, "to" | "cc"> {
  const { to, cc } = edit ?? {};
  return { to: to === undefined ? mail.to : addressesIn(to), cc: cc === undefined ? mail.cc : addressesIn(cc) };
}

/** A typing mistake in an address. It cannot go out with one. */
export function faultOf({ mail }: CardMessage, edit: Edit | undefined): string | null {
  if (!mail) return null;
  const { to, cc } = peopleOf(mail, edit);
  return addressFault(to, cc);
}

/** One the owner emptied is no email. */
export function isEmptyMail({ mail, attachments }: CardMessage, { text, without, to }: Edit): boolean {
  const words = splitMail(text);
  const isFileless = attachments.every(({ index }) => without.includes(index));
  return mail !== null && (!words?.subject.trim() || (!words.body.trim() && isFileless) || (to !== undefined && addressesIn(to).length === 0));
}

interface MailMessageProps {
  mail: Mail;
  edit: Edit | undefined;
  /** Drawn with the marks in them. */
  subject: ReactNode;
  body: ReactNode;
  /** The words alone. */
  text: string;
  /** Null where he cannot change it any more. */
  onEdit: ((field: MailField) => void) | null;
  /** The files. */
  children?: ReactNode;
  styles: CardStyles;
  mailStyles: MailStyles;
}

export function MailMessage({ mail, edit, subject, body, text, onEdit, children, styles, mailStyles }: MailMessageProps) {
  const { to, cc } = peopleOf(mail, edit);
  const words = splitMail(text) ?? { subject: "", body: text };
  const row = { onEdit, styles, mailStyles };
  return (
    <View testID="send-card-mail">
      <View style={mailStyles.line}>
        <Row {...row} label="From" about={mail.from}>
          <People list={[mail.from]} mailStyles={mailStyles} />
        </Row>
        {cc.length === 0 && onEdit ? <AddCc onPress={() => onEdit("cc")} styles={styles} mailStyles={mailStyles} /> : null}
      </View>
      <Row {...row} field="to" label="To" about={to.join(", ")}>
        <People list={to} mailStyles={mailStyles} />
      </Row>
      {cc.length > 0 ? (
        <Row {...row} field="cc" label="Cc" about={cc.join(", ")}>
          <People list={cc} mailStyles={mailStyles} />
        </Row>
      ) : null}
      <Row {...row} field="subject" label="Subject" about={words.subject} strong>
        {subject}
      </Row>
      {mail.thread ? <Answered thread={mail.thread} styles={styles} mailStyles={mailStyles} /> : null}
      <Bubble
        text={words.body.trim() || "No text"}
        words={
          <>
            {words.body.trim() ? body : <Text style={mailStyles.aside}>No text</Text>}
            <Signature signature={mail.signature} mailStyles={mailStyles} />
          </>
        }
        edit={onEdit && { label: "Edit text", onPress: () => onEdit("body") }}
        styles={styles}
      >
        {children}
      </Bubble>
    </View>
  );
}

/** As it goes out, when its copy is here. The box itself adds it. */
function Signature({ signature, mailStyles }: { signature: Mail["signature"]; mailStyles: MailStyles }) {
  if (!signature) return null;
  return signature.text === null ? (
    <Text style={mailStyles.aside}>{"\n\nGmail adds your signature here"}</Text>
  ) : (
    <Text style={mailStyles.signature}>{`\n\n${signature.text}`}</Text>
  );
}

/** One on each line, so a wrong one among many stands out. A long one breaks before its @ and not in the middle of a name. */
function People({ list, mailStyles }: { list: readonly string[]; mailStyles: MailStyles }) {
  return list.map((address, at) => (
    <Text key={address} style={isAddress(address) ? mailStyles.address : [mailStyles.address, mailStyles.wrong]}>
      {`${at === 0 ? "" : "\n"}${address.replace("@", "\u200b@")}`}
    </Text>
  ));
}

function AddCc({ onPress, styles, mailStyles }: { onPress: () => void; styles: CardStyles; mailStyles: MailStyles }) {
  return (
    <Pressable accessibilityRole="button" accessibilityLabel="Add Cc" onPress={onPress} style={mailStyles.addCc} testID="send-card-add-cc">
      <Text style={styles.small}>+ Cc</Text>
    </Pressable>
  );
}

interface RowProps {
  label: string;
  /** For a screen reader. */
  about: string;
  /** A tap opens this part. From has none: the agent names the box, and the box is the address. */
  field?: MailField;
  strong?: boolean;
  onEdit: ((field: MailField) => void) | null;
  children: ReactNode;
  styles: CardStyles;
  mailStyles: MailStyles;
}

function Row({ label, about, field, strong = false, onEdit, children, styles, mailStyles }: RowProps) {
  const open = field && onEdit ? () => onEdit(field) : null;
  const words = (
    <>
      <Text style={mailStyles.label}>{label}</Text>
      <Text selectable={strong && open === null} style={strong ? [mailStyles.value, mailStyles.strong] : mailStyles.value} testID={`send-card-mail-${label}`}>
        {children}
      </Text>
    </>
  );
  if (!open) return <View style={mailStyles.row}>{words}</View>;
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={`Edit ${label}: ${about}`} onPress={open} style={[mailStyles.row, mailStyles.touch]} testID={`send-card-edit-${field}`}>
      {words}
      <Pencil styles={styles} />
    </Pressable>
  );
}

function Pencil({ styles }: { styles: CardStyles }) {
  return (
    <View style={styles.pencil}>
      <Icon name="Pencil" size={14} color={styles.muted.color} />
    </View>
  );
}

/** The mail it answers, as the agent gave it. Two lines, and all of it on a tap. */
function Answered({ thread, styles, mailStyles }: { thread: NonNullable<Mail["thread"]>; styles: CardStyles; mailStyles: MailStyles }) {
  const [open, setOpen] = useState(false);
  return (
    <Pressable accessibilityRole="button" accessibilityState={{ expanded: open }} onPress={() => setOpen(!open)} style={mailStyles.quote} testID="send-card-answers">
      <Text numberOfLines={open ? undefined : 1} style={styles.small}>
        {/* With its day, also today: he looks it up in his mail. */}
        {`Answers ${thread.from}, ${clockText(thread.at, 0)}`}
      </Text>
      <Text numberOfLines={open ? undefined : 2} style={mailStyles.quoteText}>
        {open ? thread.text : thread.text.replace(/\s+/g, " ")}
      </Text>
    </Pressable>
  );
}
