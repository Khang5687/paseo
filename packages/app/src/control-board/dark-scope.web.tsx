import type { CSSProperties, ReactElement, ReactNode } from "react";
import { ScopedTheme, UnistylesRuntime } from "react-native-unistyles";

type Colors = ReturnType<typeof UnistylesRuntime.getTheme>["colors"];

const scopeByColors = new WeakMap<Colors, CSSProperties>();

/** The colours under the CSS names Unistyles gives them: `colors.syntax.keyword` is `--colors-syntax-keyword`. */
function listVariables(name: string, value: unknown): [string, string][] {
  if (typeof value === "string") return [[name, value]];
  if (typeof value !== "object" || value === null) return [];
  return Object.entries(value).flatMap(([key, inner]) =>
    listVariables(
      `${name}-${key.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`)}`,
      inner,
    ),
  );
}

function scopeOf(colors: Colors): CSSProperties {
  const known = scopeByColors.get(colors);
  if (known) return known;
  const scope: CSSProperties = {
    display: "contents",
    ...Object.fromEntries(listVariables("--colors", colors)),
  };
  scopeByColors.set(colors, scope);
  return scope;
}

/**
 * Web's dark theme for shared parts. `ScopedTheme` reaches only what renders together with it. A part
 * that renders alone later (code once its highlighter has loaded, a row under the mouse) reads its
 * colours from CSS variables, so those are dark in here too.
 */
export function DarkScope({ children }: { children: ReactNode }): ReactElement {
  return (
    <div style={scopeOf(UnistylesRuntime.getTheme("dark").colors)}>
      <ScopedTheme name="dark">{children}</ScopedTheme>
    </div>
  );
}
