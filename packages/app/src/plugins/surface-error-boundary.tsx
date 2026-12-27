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
  /** Told the error, which the caller then shows itself: nothing is drawn here. */
  onFailed?(error: unknown): void;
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
      onFailed?.(error);
    },
    [onFailed],
  );
  return (
    <RenderErrorBoundary
      resetKeys={[installation, resetKey, Surface]}
      onError={handleError}
      renderError={onFailed ? renderNothing : (renderError ?? renderPluginFailed)}
    >
      {children}
    </RenderErrorBoundary>
  );
}

function renderNothing() {
  return null;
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
