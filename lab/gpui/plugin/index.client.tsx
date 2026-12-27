/* oxlint-disable */
// Style rules are off here: a throwaway plugin that only has to draw every slot.
// Lab: one plugin with every slot the owner's own plugins use, and the building blocks they use.
import type { PluginClientContext, PluginSidebarItemProps } from "@getpaseo/plugin/client";
import {
  FlatList,
  Icon,
  Modal,
  ScrollView,
  SidebarRow,
  TextInput,
} from "@getpaseo/plugin/client/ui";
import { useRef, useState } from "react";
import { PICTURE } from "./client/picture";
import {
  ActivityIndicator,
  Animated,
  Image,
  PanResponder,
  Pressable,
  Text,
  View,
} from "react-native";

const DOT =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAoAAAAKCAYAAACNMs+9AAAAFUlEQVR42mNk+M9Qz0AEYBxVSF+FABJADveWkH6oAAAAAElFTkSuQmCC";

function Card({ title }: { title: string }) {
  const [count, setCount] = useState(0);
  return (
    <View
      testID={`lab-${title}`}
      style={{ padding: 10, borderRadius: 8, backgroundColor: "#7c5cff33" }}
    >
      <Text style={{ color: "#a08cff" }}>Lab slot: {title}</Text>
      <Pressable accessibilityRole="button" onPress={() => setCount(count + 1)}>
        <Text style={{ color: "#a08cff" }}>Pressed {count} times</Text>
      </Pressable>
    </View>
  );
}

let applyPicture = () => {};

function Screen() {
  const [text, setText] = useState("");
  const [open, setOpen] = useState(false);
  const x = useRef(new Animated.Value(0)).current;
  const pan = useRef(
    PanResponder.create({
      onMoveShouldSetPanResponder: () => true,
      onPanResponderMove: Animated.event([null, { dx: x }], { useNativeDriver: false }),
    }),
  ).current;
  return (
    <ScrollView testID="lab-screen" style={{ flex: 1, padding: 16 }}>
      <Card title="screen" />
      <Icon name="Send" size={20} color="#a08cff" />
      <Image source={{ uri: DOT }} style={{ width: 40, height: 40 }} />
      <ActivityIndicator />
      <TextInput value={text} onChangeText={setText} placeholder="Type here" />
      <Animated.View
        {...pan.panHandlers}
        style={{
          width: 60,
          height: 30,
          backgroundColor: "#a08cff",
          transform: [{ translateX: x }],
        }}
      />
      <Pressable onPress={() => applyPicture()}>
        <Text style={{ color: "#a08cff" }}>Use the lab picture</Text>
      </Pressable>
      <Pressable onPress={() => setOpen(true)}>
        <Text style={{ color: "#a08cff" }}>Open the box</Text>
      </Pressable>
      <Modal title="Lab box" open={open} onOpenChange={setOpen}>
        <Text>In the box</Text>
      </Modal>
      <FlatList
        data={["one", "two", "three"]}
        keyExtractor={(item: string) => item}
        renderItem={({ item }: { item: string }) => (
          <Text style={{ color: "#a08cff" }}>Row {item}</Text>
        )}
      />
    </ScrollView>
  );
}

const Item = ({ currentScreen, openScreen }: PluginSidebarItemProps) => (
  <SidebarRow
    icon="ScrollText"
    active={currentScreen?.screenId === "slots"}
    onPress={() => openScreen({ screenId: "slots" })}
  />
);

export default function contribute(client: PluginClientContext) {
  const picture = async () => ({ base64: PICTURE, mimeType: "image/jpeg" as const });
  client.addSkin({
    id: "bright",
    name: "Lab picture",
    version: "1",
    appearance: "light",
    intensity: { home: 1, workspace: 1, utility: 1 },
    loadImage: picture,
    loadThumbnail: picture,
  });
  applyPicture = () => void client.applySkin("bright");
  client.addScreen({ id: "slots", title: "Lab slots", Component: Screen });
  client.addSidebarHeaderItem({ id: "slots", title: "Lab slots", Component: Item });
  client.addProjectRailItem({ id: "slots", title: "Lab slots", icon: "Gauge", screen: "slots" });
  client.addComposerCard({ id: "card", Component: () => <Card title="composer-card" /> });
  client.addComposerPillItem({
    id: "pill",
    title: "Lab pill",
    Component: () => <Text>Lab pill</Text>,
  });
  client.addNeedsYouItem({
    id: "need",
    title: "Lab needs you",
    icon: "Send",
    everyHost: true,
    useCount: () => 1,
    Component: () => <Card title="needs-you" />,
  });
  client.addNeedsYouLink({
    id: "link",
    title: "Lab link",
    icon: "Send",
    screenId: "slots",
    everyHost: true,
    useNote: () => "a note",
  });
  client.addSettingsScreen({
    id: "settings",
    title: "Lab settings",
    icon: "Send",
    Component: () => <Card title="settings" />,
  });
  client.addSlashCommand({
    name: "lab",
    description: "Lab command",
    argumentHint: "",
    context: "agent",
    onSubmit: async () => {},
  });
  client.addCommandCenterItem({
    id: "cmd",
    title: "Lab command",
    icon: "ListChecks",
    keywords: [],
    context: "global",
    onSelect: () => {},
  });
  return () => {};
}
