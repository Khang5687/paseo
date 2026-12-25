import { useEffect, useRef } from "react";
import type { EditingTextInputHandle } from "@/components/ui/text-input";
import { FormTextInput, type FormTextInputProps } from "@/components/ui/form-field";
import { useStableEvent } from "@/hooks/use-stable-event";

interface SavedTextInputProps extends Omit<
  FormTextInputProps,
  "initialValue" | "resetKey" | "onChangeText" | "onBlur" | "onSubmitEditing"
> {
  saved: string;
  /** What this field keeps for the text he typed, or null when it is of no use. */
  accept: (typed: string) => string | null;
  /** Resolves false when the text was not stored after all. */
  onSave: (text: string) => void | Promise<boolean>;
  /** Every change of the text on screen, for a preview. */
  onShow?: (text: string) => void;
}

/**
 * A settings box without a Save button. It saves when he leaves it: another field, Enter, or
 * closing the page. Whenever he is not typing it shows the saved text, never something that was
 * turned down or cut to its limits.
 */
export function SavedTextInput({ saved, accept, onSave, onShow, ...input }: SavedTextInputProps) {
  const ref = useRef<EditingTextInputHandle>(null);
  const typed = useRef<string | null>(null);

  const show = useStableEvent((text: string) => {
    ref.current?.replaceText(text);
    onShow?.(text);
  });
  const handleChange = useStableEvent((text: string) => {
    typed.current = text;
    onShow?.(text);
  });
  const showSaved = useStableEvent(() => {
    if (typed.current === null) show(saved);
  });
  const commit = useStableEvent(() => {
    if (typed.current === null) return;
    const next = accept(typed.current) ?? saved;
    typed.current = null;
    show(next);
    if (next === saved) return;
    const store = async () => {
      if ((await onSave(next)) === false) showSaved();
    };
    void store();
  });

  const lastSaved = useRef(saved);
  useEffect(() => {
    if (lastSaved.current === saved) return;
    lastSaved.current = saved;
    showSaved();
  }, [saved, showSaved]);
  // A page that closes takes the box with it before it reports a blur.
  useEffect(() => commit, [commit]);

  return (
    <FormTextInput
      {...input}
      ref={ref}
      initialValue={saved}
      onChangeText={handleChange}
      onBlur={commit}
      onSubmitEditing={commit}
    />
  );
}
