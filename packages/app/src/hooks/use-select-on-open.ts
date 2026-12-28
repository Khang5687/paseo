import { useEffect, useRef } from "react";
import type { EditingTextInputHandle } from "@/components/ui/text-input";
import { isWeb } from "@/constants/platform";
import { useStableEvent } from "@/hooks/use-stable-event";

/**
 * A rename field opens focused with its whole value selected, ready to type over. Spread the
 * returned props onto the field.
 */
export function useSelectOnOpen(visible: boolean, initialValue: string) {
  const inputRef = useRef<EditingTextInputHandle>(null);

  // Web focuses the field as it mounts (`autoFocus`) and selects the value here. A field that
  // mounts again with text already typed is not selected: the caret goes to its end.
  const attach = useStableEvent((input: EditingTextInputHandle | null) => {
    inputRef.current = input;
    if (!isWeb || !input) return;
    const text = input.getText();
    input.setSelection({ start: text === initialValue ? 0 : text.length, end: text.length });
  });

  // A dialog reopened before it has faded out kept its field, so `autoFocus` does not run again.
  useEffect(() => {
    const input = inputRef.current;
    if (!isWeb || !visible || !input || input.isFocused()) return;
    input.focus();
    input.setSelection({ start: 0, end: input.getText().length });
  }, [visible]);

  // Native focuses shortly after the sheet mounts.
  useEffect(() => {
    if (isWeb || !visible) return;
    const length = initialValue.length;
    const timeout = setTimeout(() => {
      const node = inputRef.current;
      if (!node) return;
      node.focus();
      if (length > 0) {
        node.setSelection({ start: 0, end: length });
      }
    }, 50);
    return () => clearTimeout(timeout);
  }, [visible, initialValue]);

  return { ref: attach, autoFocus: isWeb };
}
