import React, {
  forwardRef,
  useCallback,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useReducer,
  useState,
} from "react";
import { Platform, TextInput, type TextInputProps } from "react-native";
import { KeyboardController } from "react-native-keyboard-controller";
import { BottomSheetTextInput } from "@gorhom/bottom-sheet";
import PasteInput, {
  type PastedFile,
  type PasteTextInputInstance,
} from "@mattermost/react-native-paste-input";
import { useIsInsideBottomSheet } from "@/components/ui/bottom-sheet-scope";
import { reportNativeUserActivity } from "@/hooks/native-user-activity";
import { applyOrDeferLayoutUpdate, useLayoutCommitDeferral } from "@/utils/layout-commit-deferral";
import { LastWords } from "./last-words";
import type { EditingTextInputHandle, EditingTextInputProps } from "./types";

type NativeInput = (TextInput | PasteTextInputInstance) & {
  blur(): void;
  focus(): void;
  isFocused?(): boolean;
  clear?(): void;
  replaceText?(text: string, selection?: { start: number; end: number }): void;
  setNativeProps?(props: { text?: string; selection?: { start: number; end: number } }): void;
  setSelection?(start: number, end: number): void;
  getNativeRef?(): unknown;
};

/**
 * Whether `next` is `old` with a last change of the keyboard in it: "Eigh" to "Eight", "ư" to
 * "ừ". What he types into an emptied input is short beside the old text, or has little of it.
 */
function isChangeOf(oldText: string, nextText: string): boolean {
  if (oldText === "" || nextText === "") return false;
  // Letters and their marks apart.
  const old = oldText.normalize("NFD");
  const next = nextText.normalize("NFD");
  const length = Math.min(old.length, next.length);
  let start = 0;
  while (start < length && old[start] === next[start]) start += 1;
  let end = 0;
  while (end < length - start && old.at(-1 - end) === next.at(-1 - end)) end += 1;
  return start + end >= Math.max(old.length, next.length) / 2;
}

interface NativeInputProps {
  key: number;
  ref?: React.Ref<NativeInput>;
  props: TextInputProps;
}

/** An input that was sent stays, unseen, until the keyboard has handed over its last word. */
const LEFT_BEHIND_STYLE = { position: "absolute", top: 0, left: 0, right: 0, opacity: 0 } as const;

export const EditingTextInput = forwardRef<EditingTextInputHandle, EditingTextInputProps>(
  function EditingTextInputNative(allProps, ref) {
    const isInsideBottomSheet = useIsInsideBottomSheet();
    const {
      initialValue = "",
      onChange,
      onChangeText,
      onSelectionChange,
      onPasteImages,
      onPasteError,
      onBlur,
      variant = isInsideBottomSheet ? "bottom-sheet" : "default",
      value: _,
      defaultValue: __,
      ...props
    } = allProps as EditingTextInputProps & { value?: unknown; defaultValue?: unknown };
    const inputRef = useRef<NativeInput | null>(null);
    const initialTextRef = useRef(initialValue);
    const textRef = useRef(initialTextRef.current);
    // Resetting the editor swaps the native input to reset intrinsic multiline
    // sizing. Text replacement (including an empty buffer) keeps the input mounted.
    // Until React commits that swap, `inputRef` still points at the doomed
    // instance: focusing it asks Android for the keyboard and then tears the
    // focused view down, which cancels the show. Fabric also runs view
    // commands before mount items, so a focus command sent alongside the swap
    // reaches a view that is not attached yet and the IME ignores it. Focus is
    // therefore carried by the replacement's `autoFocus`, which native applies
    // once the view is attached.
    const isAwaitingReplacementRef = useRef(false);
    const [replacement, setReplacement] = useState({
      revision: 0,
      autoFocus: false,
      leftBehind: null as number | null,
    });
    const revisionRef = useRef(0);
    /** What the input held when it was reset. */
    const resetTextRef = useRef("");
    const lastWordsRef = useRef<LastWords | null>(null);
    const leftBehindTextRef = useRef("");
    /** The start of his next message, typed into the old input, and when it went to the new one. */
    const carriedRef = useRef({ text: "", at: 0 });
    /** When the phone got the change that JavaScript hears now. */
    const changedAtRef = useRef(0);
    // Fabric re-measures the Android input when its `text` prop changes. A native edit only
    // refreshes a cached spannable, and batched IME deletes (Gboard hold-to-delete) leave the
    // measured height at the previous content, so an emptied draft keeps several lines. Render
    // again after every edit so `defaultValue` carries the current text and the input is
    // re-measured. Only this leaf renders; the composer stays isolated from typing.
    // `replaceText` renders again too: Android drops a text command sent to an input in a
    // hidden tab, and only the changed prop puts the new text on screen when the tab shows.
    const [, bumpTextRevision] = useReducer((revision: number) => revision + 1, 0);
    const layoutDeferral = useLayoutCommitDeferral();

    // A caller can replace this whole editor while the native input still has events queued.
    const isMountedRef = useRef(true);
    useLayoutEffect(() => {
      isMountedRef.current = true;
      return () => {
        isMountedRef.current = false;
        lastWordsRef.current?.end();
      };
    }, []);

    const assignInputRef = useCallback((input: NativeInput | null) => {
      inputRef.current = input;
      if (input) isAwaitingReplacementRef.current = false;
    }, []);

    const setReplacementFocus = useCallback((autoFocus: boolean) => {
      setReplacement((current) => ({ ...current, autoFocus }));
    }, []);

    const replaceText = useCallback<EditingTextInputHandle["replaceText"]>(
      (nextText, selection) => {
        textRef.current = nextText;
        // A draft that loads as its workspace comes on screen must not hold that commit up.
        applyOrDeferLayoutUpdate(layoutDeferral, bumpTextRevision);
        // The new input starts with this text, and the old one may still hold his last letter.
        if (isAwaitingReplacementRef.current) return;
        if (inputRef.current?.replaceText) {
          inputRef.current.replaceText(nextText, selection);
          return;
        }
        if (nextText === "") {
          inputRef.current?.clear?.();
          return;
        }
        inputRef.current?.setNativeProps?.({
          text: nextText,
          ...(selection ? { selection } : {}),
        });
        if (selection) inputRef.current?.setSelection?.(selection.start, selection.end);
      },
      [layoutDeferral],
    );

    useImperativeHandle(
      ref,
      () => ({
        focus: () => {
          if (isAwaitingReplacementRef.current) {
            setReplacementFocus(true);
            return;
          }
          const input = inputRef.current;
          // Back and the keyboard's hide key close Android's keyboard but leave the input
          // focused, and React Native skips focus() on a focused input. Ask for the keyboard back.
          if (Platform.OS === "android" && input?.isFocused?.()) {
            KeyboardController.setFocusTo("current");
            return;
          }
          input?.focus();
        },
        finishWord: (pressedAt) => {
          const input = inputRef.current;
          if (isAwaitingReplacementRef.current || !input?.isFocused?.()) return null;
          lastWordsRef.current?.end();
          carriedRef.current = { text: "", at: 0 };
          const lastWords = new LastWords(textRef.current, pressedAt, {
            blur: () => input.blur(),
            giveFocusToNext: () => {
              if (isAwaitingReplacementRef.current) setReplacementFocus(true);
              else inputRef.current?.focus();
            },
            onOver: () => {
              lastWordsRef.current = null;
              if (lastWords.isLeftBehind) {
                setReplacement((current) => ({ ...current, leftBehind: null }));
              }
            },
          });
          lastWordsRef.current = lastWords;
          return lastWords.heard;
        },
        blur: () => {
          if (lastWordsRef.current) {
            lastWordsRef.current.closeKeyboard();
            return;
          }
          if (isAwaitingReplacementRef.current) {
            setReplacementFocus(false);
            return;
          }
          inputRef.current?.blur();
        },
        isFocused: () => inputRef.current?.isFocused?.() ?? false,
        getText: () => textRef.current,
        replaceText,
        setSelection: (selection) => {
          if (inputRef.current?.setSelection) {
            inputRef.current.setSelection(selection.start, selection.end);
            return;
          }
          inputRef.current?.setNativeProps?.({ selection });
        },
        reset: () => {
          const lastWords = lastWordsRef.current;
          // Send and the draft it empties both ask.
          if (lastWords?.isLeftBehind && textRef.current === "") return;
          if (lastWords && !lastWords.isLeftBehind) {
            lastWords.isLeftBehind = true;
            leftBehindTextRef.current = textRef.current;
            textRef.current = "";
            isAwaitingReplacementRef.current = true;
            const leftBehind = revisionRef.current;
            revisionRef.current += 1;
            setReplacement({ revision: revisionRef.current, autoFocus: false, leftBehind });
            return;
          }
          if (textRef.current !== "") resetTextRef.current = textRef.current;
          textRef.current = "";
          revisionRef.current += 1;
          const autoFocus = inputRef.current?.isFocused?.() ?? false;
          if (inputRef.current?.replaceText) {
            inputRef.current.replaceText("");
          } else {
            inputRef.current?.clear?.();
          }
          isAwaitingReplacementRef.current = true;
          setReplacement({ revision: revisionRef.current, autoFocus, leftBehind: null });
        },
        getNativeRef: () => inputRef.current?.getNativeRef?.() ?? inputRef.current,
      }),
      [replaceText, setReplacementFocus],
    );

    const { revision, leftBehind } = replacement;
    const handleChange = useCallback(
      (event: Parameters<NonNullable<typeof onChange>>[0]) => {
        changedAtRef.current = event.timeStamp;
        onChange?.(event);
      },
      [onChange],
    );
    const hearLastWords = useCallback(
      (text: string) => {
        leftBehindTextRef.current = text;
        if (!lastWordsRef.current) return;
        const next = lastWordsRef.current.hear(text, changedAtRef.current);
        if (next === carriedRef.current.text) return;
        replaceText(next, { start: next.length, end: next.length });
        carriedRef.current = { text: next, at: performance.now() };
        onChangeText?.(next);
      },
      [onChangeText, replaceText],
    );
    const handleBlur = useCallback(
      (event: Parameters<NonNullable<typeof onBlur>>[0]) => {
        onBlur?.(event);
        lastWordsRef.current?.end();
      },
      [onBlur],
    );
    const handleChangeText = useCallback(
      (reported: string) => {
        if (!isMountedRef.current) return;
        let nextText = reported;
        // From the input that a reset replaces. A soft keyboard hands over its last letter late, on
        // the old text: the words he just sent would stand in the box again, and a double tap on
        // Send would send them twice.
        if (revision !== revisionRef.current) {
          if (lastWordsRef.current?.isLeftBehind) {
            hearLastWords(nextText);
            return;
          }
          if (!isAwaitingReplacementRef.current) return;
          if (isChangeOf(resetTextRef.current, nextText)) {
            // More late letters build on this one.
            resetTextRef.current = nextText;
            return;
          }
        }
        const carried = carriedRef.current;
        if (carried.text && changedAtRef.current < carried.at) {
          // Typed before the letters from the old input were in.
          nextText = carried.text + nextText;
          replaceText(nextText, { start: nextText.length, end: nextText.length });
          carriedRef.current = { text: nextText, at: performance.now() };
        }
        textRef.current = nextText;
        if (!lastWordsRef.current?.isLeftBehind) {
          lastWordsRef.current?.hear(nextText, changedAtRef.current);
        }
        // Soft and hardware keyboards type without touching the app's root view.
        reportNativeUserActivity();
        onChangeText?.(nextText);
        bumpTextRevision();
      },
      [hearLastWords, onChangeText, replaceText, revision],
    );
    const handleSelectionChange = useCallback(
      (event: Parameters<NonNullable<typeof onSelectionChange>>[0]) => {
        if (isMountedRef.current) onSelectionChange?.(event);
      },
      [onSelectionChange],
    );
    const handlePaste = useCallback(
      (error: string | null | undefined, files: PastedFile[]) => {
        if (error) {
          onPasteError?.(error);
        } else if (files.length > 0) {
          onPasteImages?.(files);
        }
      },
      [onPasteError, onPasteImages],
    );

    const autoFocus = revision === 0 ? props.autoFocus : replacement.autoFocus;

    const renderInput = (input: NativeInputProps) => {
      if (onPasteImages || onPasteError) {
        return (
          <PasteInput
            {...input.props}
            key={input.key}
            ref={input.ref as React.Ref<PasteTextInputInstance>}
            onPaste={handlePaste}
          />
        );
      }
      if (variant === "bottom-sheet") {
        return (
          <BottomSheetTextInput
            {...input.props}
            key={input.key}
            ref={input.ref as unknown as React.Ref<never>}
          />
        );
      }
      return <TextInput {...input.props} key={input.key} ref={input.ref as React.Ref<TextInput>} />;
    };

    return [
      leftBehind === null
        ? null
        : renderInput({
            key: leftBehind,
            props: {
              ...props,
              testID: undefined,
              onKeyPress: undefined,
              onFocus: undefined,
              pointerEvents: "none",
              importantForAccessibility: "no-hide-descendants",
              accessibilityElementsHidden: true,
              style: [props.style, LEFT_BEHIND_STYLE],
              // The same text the input holds, or React Native would write over the last word.
              defaultValue: leftBehindTextRef.current,
              onChange: handleChange,
              onChangeText: hearLastWords,
              onBlur: handleBlur,
            },
          }),
      renderInput({
        key: revision,
        ref: assignInputRef,
        props: {
          ...props,
          autoFocus,
          defaultValue: textRef.current,
          onChange: handleChange,
          onChangeText: handleChangeText,
          onSelectionChange: handleSelectionChange,
          onBlur: handleBlur,
        },
      }),
    ];
  },
);
