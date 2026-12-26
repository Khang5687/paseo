import { useRpc } from "@getpaseo/plugin/client";
import { Icon } from "@getpaseo/plugin/client/ui";
import { useQuery } from "@tanstack/react-query";
import { Image, Pressable, Text, View } from "react-native";
import { previewImage, type CardAttachment, type SendCard } from "../shared/approval";
import type { CardStyles } from "./styles";
import { sizeText } from "./wording";

/** Null when there is no chat to open the file in. */
export type OpenFile = ((path: string) => void) | null;

export function Attachments({ card, openFile, styles }: { card: SendCard; openFile: OpenFile; styles: CardStyles }) {
  if (card.attachments.length === 0) return null;
  return (
    <View style={styles.tiles}>
      {card.attachments.map((file, index) => {
        const props = { file, openFile, styles };
        return file.kind === "image" ? (
          <PictureTile key={index} {...props} cardId={card.id} index={index} alone={card.attachments.length === 1} />
        ) : (
          <FileTile key={index} {...props} />
        );
      })}
    </View>
  );
}

interface TileProps {
  file: CardAttachment;
  openFile: OpenFile;
  styles: CardStyles;
}

function PictureTile({
  file,
  openFile,
  styles,
  cardId,
  index,
  alone,
}: TileProps & { cardId: string; index: number; alone: boolean }) {
  const load = useRpc(previewImage);
  const { data } = useQuery({
    queryKey: ["chatbridge-preview", cardId, index],
    queryFn: () => load({ id: cardId, index }),
    staleTime: Infinity,
    enabled: file.path !== null,
  });
  if (!data?.uri) return <FileTile file={file} openFile={openFile} styles={styles} />;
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

function FileTile({ file, openFile, styles }: TileProps) {
  const { path } = file;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`Open file ${file.name}`}
      disabled={!openFile || !path}
      onPress={() => path && openFile?.(path)}
      style={styles.file}
      testID="send-card-file"
    >
      <Icon name={file.kind === "image" ? "Image" : "FileText"} size={18} color={styles.muted.color} />
      <View style={styles.fileText}>
        <Text numberOfLines={1} ellipsizeMode="middle" style={styles.fileName}>
          {file.name}
        </Text>
        {file.size === null ? null : <Text style={styles.small}>{sizeText(file.size)}</Text>}
      </View>
    </Pressable>
  );
}
