import { createContext, memo, type ReactNode, useContext } from "react";
import { View, type ViewProps } from "react-native";

const Content = createContext<ReactNode>(null);

function ContentSlot() {
  return useContext(Content);
}

const Frame = memo(function Frame(props: Omit<ViewProps, "children">) {
  return (
    <View {...props}>
      <ContentSlot />
    </View>
  );
});

/**
 * A View around content that changes many times a second, like a reply being written. New content
 * does not draw the View again, as long as its other props stay the same objects. Drawing a View
 * again costs more than comparing it: its styles are resolved, and its element is let go and
 * registered once more.
 */
export function StillView({ children, ...props }: ViewProps) {
  return (
    <Content.Provider value={children}>
      <Frame {...props} />
    </Content.Provider>
  );
}
