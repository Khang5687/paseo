import { useCallback, type ReactNode } from "react";
import { Text } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { RenderErrorBoundary } from "@/components/render-error-boundary";

interface SurfaceErrorBoundaryProps {
  children: ReactNode;
  installation: object;
  resetKey?: unknown;
  Surface: unknown;
  renderError?(error: string): ReactNode;
  onFailed?(): void;
}

export function SurfaceErrorBoundary({
  children,
  installation,
  resetKey,
  Surface,
  renderError,
  onFailed,
}: SurfaceErrorBoundaryProps) {
  const handleError = useCallback(
    (error: unknown, componentStack: string | null | undefined) => {
      console.warn("[Plugins] Surface render failed", error, componentStack);
      onFailed?.();
    },
    [onFailed],
  );
  return (
    <RenderErrorBoundary
      resetKeys={[installation, resetKey, Surface]}
      onError={handleError}
      renderError={renderError ?? renderPluginFailed}
    >
      {children}
    </RenderErrorBoundary>
  );
}

function renderPluginFailed(error: string) {
  return <Text style={styles.errorText}>Plugin failed: {error}</Text>;
}

const styles = StyleSheet.create((theme) => ({
  errorText: {
    color: theme.colors.statusDanger,
    padding: theme.spacing[4],
  },
}));
