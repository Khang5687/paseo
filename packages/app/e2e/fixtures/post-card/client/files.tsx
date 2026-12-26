import { useRpc } from "@getpaseo/plugin/client";
import { Icon } from "@getpaseo/plugin/client/ui";
import { useQuery } from "@tanstack/react-query";
import { Image, Pressable, Text, View } from "react-native";
import { previewImage, type CardFile, type PostCard } from "../shared/post";
import type { PostStyles } from "./post-styles";
import { fileFacts } from "./wording";

/** Null when there is no chat to open the file in. */
export type OpenFile = ((path: string) => void) | null;

const ICONS = { image: "Image", video: "Film", file: "FileText" } as const;

interface TileProps {
  file: CardFile;
  openFile: OpenFile;
  styles: PostStyles;
}

export function Files({ card, openFile, styles }: { card: PostCard; openFile: OpenFile; styles: PostStyles }) {
  return (
    <View style={styles.filesRow}>
      <View style={styles.tiles}>
        {card.files.map((file, index) =>
          file.kind === "image" ? (
            <PictureTile key={file.path} card={card} index={index} file={file} openFile={openFile} styles={styles} />
          ) : (
            <FileTile key={file.path} file={file} openFile={openFile} styles={styles} />
          ),
        )}
      </View>
    </View>
  );
}

function PictureTile({ card, index, file, openFile, styles }: TileProps & { card: PostCard; index: number }) {
  const load = useRpc(previewImage);
  const { id, version } = card;
  const { data } = useQuery({
    queryKey: ["post-card-preview", id, version, index],
    queryFn: () => load({ id, version, index }),
    staleTime: Infinity,
  });
  if (!data?.uri) return <FileTile file={file} openFile={openFile} styles={styles} />;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`Open picture ${file.name}`}
      disabled={!openFile}
      onPress={() => openFile?.(file.path)}
      style={card.files.length === 1 ? styles.pictureAlone : styles.picture}
      testID="post-card-picture"
    >
      <Image source={{ uri: data.uri }} resizeMode="cover" style={styles.pictureImage} />
    </Pressable>
  );
}

function FileTile({ file, openFile, styles }: TileProps) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`Open ${file.kind === "image" ? "picture" : file.kind} ${file.name}`}
      disabled={!openFile}
      onPress={() => openFile?.(file.path)}
      style={styles.file}
      testID="post-card-file"
    >
      <View style={styles.fileIcon}>
        <Icon name={ICONS[file.kind]} size={18} color={styles.muted.color} />
      </View>
      <View style={styles.fileText}>
        <Text numberOfLines={1} ellipsizeMode="middle" style={styles.fileName}>
          {file.name}
        </Text>
        <Text style={styles.small}>{fileFacts(file)}</Text>
      </View>
    </Pressable>
  );
}
