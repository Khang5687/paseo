import { useCallback } from "react";
import { Text, View } from "react-native";
import { useRouter, type Href } from "expo-router";
import ArrowLeftToLine from "lucide-react-native/icons/arrow-left-to-line";
import { useTranslation } from "react-i18next";
import { StyleSheet } from "react-native-unistyles";
import { Button } from "@/components/ui/button";

/** Why a link opens nothing on this device. */
export type DeadLinkReason = "unknownHost" | "agentNotFound" | "brokenWorkspace" | "unknownPage";

const TITLE_KEYS = {
  unknownHost: "workspace.route.deadLink.unknownHostTitle",
  agentNotFound: "workspace.route.deadLink.agentNotFoundTitle",
  brokenWorkspace: "workspace.route.recovery.unavailableTitle",
  unknownPage: "workspace.route.deadLink.unknownPageTitle",
} as const satisfies Record<DeadLinkReason, string>;

const DESCRIPTION_KEYS = {
  unknownHost: "workspace.route.deadLink.unknownHost",
  agentNotFound: "workspace.route.deadLink.agentNotFound",
  brokenWorkspace: "workspace.route.deadLink.brokenWorkspace",
  unknownPage: "workspace.route.deadLink.unknownPage",
} as const satisfies Record<DeadLinkReason, string>;

/**
 * What a link that goes nowhere shows, in the look of "Workspace unavailable". It never opens
 * another page instead: he would type his answer there, into the wrong chat.
 */
export function DeadLinkView({ reason }: { reason: DeadLinkReason }) {
  const { t } = useTranslation();
  const router = useRouter();
  const handleBack = useCallback(() => {
    if (router.canGoBack()) router.back();
    else router.replace("/" as Href);
  }, [router]);
  return (
    <View style={styles.page} testID={`dead-link-${reason}`}>
      <View style={styles.textStack}>
        <Text style={styles.title}>{t(TITLE_KEYS[reason])}</Text>
        <Text style={styles.description}>{t(DESCRIPTION_KEYS[reason])}</Text>
      </View>
      <Button
        variant="default"
        leftIcon={ArrowLeftToLine}
        onPress={handleBack}
        testID="dead-link-back"
      >
        {t("common.actions.back")}
      </Button>
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  page: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    gap: theme.spacing[3],
    paddingHorizontal: theme.spacing[6],
    backgroundColor: theme.colors.canvas,
  },
  textStack: {
    alignItems: "center",
    gap: theme.spacing[2],
    maxWidth: 520,
  },
  title: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.base,
    fontWeight: theme.fontWeight.normal,
    textAlign: "center",
  },
  description: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.base,
    textAlign: "center",
  },
}));
