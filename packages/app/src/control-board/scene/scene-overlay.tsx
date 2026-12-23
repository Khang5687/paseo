import { useContext, type ReactElement, type ReactNode } from "react";
import { View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { Portal } from "@gorhom/portal";
import { KeyLegendContext } from "../keycap";
import { ProjectLinksContext } from "../view-parts";
import { SCENE_OVERLAY_HOST } from "./scene-host";
import { useSceneStore } from "./scene-store";

/**
 * What the board draws on the street's lower edge. The street's web view sits at the app's root and
 * paints over the whole board, so while it shows, this draws in a layer over it that has the same
 * place and corners; else on the board itself. A touch beside its keys goes through to the street.
 */
export function OverStreet({ children }: { children: ReactNode }): ReactElement {
  const live = useSceneStore((state) => state.live);
  const viewKeyFor = useContext(ProjectLinksContext);
  const legend = useContext(KeyLegendContext);
  // A portal draws under the root, out of reach of the board's own contexts.
  const edge = (
    <View style={styles.edge} pointerEvents="box-none">
      <ProjectLinksContext.Provider value={viewKeyFor}>
        <KeyLegendContext.Provider value={legend}>{children}</KeyLegendContext.Provider>
      </ProjectLinksContext.Provider>
    </View>
  );
  return live ? <Portal hostName={SCENE_OVERLAY_HOST}>{edge}</Portal> : edge;
}

const styles = StyleSheet.create({
  edge: {
    position: "absolute",
    left: 0,
    right: 0,
    bottom: 0,
  },
});
