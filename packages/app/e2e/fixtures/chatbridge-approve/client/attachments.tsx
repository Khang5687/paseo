import { useRpc } from "@getpaseo/plugin/client";
import { Icon } from "@getpaseo/plugin/client/ui";
import { useQuery } from "@tanstack/react-query";
import { Image, Pressable, Text, View } from "react-native";
import { previewImage, type CardAttachment, type CardMessage } from "../shared/approval";
import type { PlanStyles } from "./plan-styles";
import type { CardStyles } from "./styles";
import { sizeText } from "./wording";

/** Null when there is no chat to open the file in. */
export type OpenFile = ((path: string) => void) | null;

interface AttachmentsProps {
  cardId: string;
  message: CardMessage;
  /** The job is over, so a file that is not here does not come any more. */
  jobDone: boolean;
  /** The ones he took off, by `index`. */
  without?: readonly number[];
  /** Set while he changes the message: takes a file off. */
  onTakeOff?: (index: number) => void;
  openFile: OpenFile;
  styles: CardStyles;
  plan: PlanStyles;
}

export function Attachments({ cardId, message, jobDone, without = [], onTakeOff, openFile, styles, plan }: AttachmentsProps) {
  const shown = message.attachments.filter(({ index }) => !without.includes(index));
  return (
    <View style={styles.tiles}>
      {shown.map((file) => {
        const { index } = file;
        const props = { file, jobDone, openFile, styles, plan };
        if (onTakeOff) return <FileTile key={index} {...props} onTakeOff={() => onTakeOff(index)} />;
        return file.kind === "image" ? (
          <PictureTile
            key={index}
            {...props}
            cardId={cardId}
            message={message.index}
            index={index}
            alone={shown.length === 1}
          />
        ) : (
          <FileTile key={index} {...props} />
        );
      })}
    </View>
  );
}

interface TileProps {
  file: CardAttachment;
  jobDone: boolean;
  openFile: OpenFile;
  styles: CardStyles;
  plan: PlanStyles;
}

function PictureTile({
  file,
  jobDone,
  openFile,
  styles,
  plan,
  cardId,
  message,
  index,
  alone,
}: TileProps & { cardId: string; message: number; index: number; alone: boolean }) {
  const load = useRpc(previewImage);
  const { data } = useQuery({
    queryKey: ["chatbridge-preview", cardId, message, index],
    queryFn: () => load({ id: cardId, message, index }),
    staleTime: Infinity,
    enabled: file.path !== null,
  });
  if (!data?.uri) return <FileTile file={file} jobDone={jobDone} openFile={openFile} styles={styles} plan={plan} />;
  const { path } = file;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`Open picture ${file.name}`}
      disabled={!openFile || !path}
      onPress={() => path && openFile?.(path)}
      style={alone ? styles.pictureAlone : styles.picture}
      testID="send-card-picture"
    >
      <Image source={{ uri: data.uri }} resizeMode="cover" style={styles.pictureImage} />
    </Pressable>
  );
}

function FileTile({ file, jobDone, openFile, styles, plan, onTakeOff }: TileProps & { onTakeOff?: () => void }) {
  const { path } = file;
  const comes = path === null && file.later;
  const still = jobDone ? "TriangleAlert" : "Hourglass";
  const tile = (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`Open file ${file.name}`}
      disabled={!openFile || !path}
      onPress={() => path && openFile?.(path)}
      style={comes ? [styles.file, plan.later] : styles.file}
      testID="send-card-file"
    >
      <View style={styles.fileIcon}>
        <Icon name={comes ? still : file.kind === "image" ? "Image" : "FileText"} size={18} color={styles.muted.color} />
      </View>
      <View style={styles.fileText}>
        <Text numberOfLines={1} ellipsizeMode="middle" style={styles.fileName}>
          {file.name}
        </Text>
        {comes ? <Text style={styles.small}>{jobDone ? "Missing" : "Comes with the job"}</Text> : null}
        {file.size === null ? null : <Text style={styles.small}>{sizeText(file.size)}</Text>}
      </View>
    </Pressable>
  );
  if (!onTakeOff) return tile;
  return (
    <View style={styles.tiles}>
      {tile}
      <Pressable accessibilityRole="button" accessibilityLabel={`Take ${file.name} off`} onPress={onTakeOff} style={plan.fileOff} testID="send-card-take-off">
        <Icon name="X" size={18} color={styles.muted.color} />
      </Pressable>
    </View>
  );
}
