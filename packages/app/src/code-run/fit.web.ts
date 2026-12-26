import type { EditingTextInputHandle } from "@/components/ui/text-input";

/**
 * A textarea keeps its `rows` height whatever it holds; size it to its text so the answer box
 * grows line by line. The field's `maxHeight` caps it, and past that it scrolls.
 */
export function fitField(field: EditingTextInputHandle): void {
  const node = field.getNativeRef();
  if (!(node instanceof HTMLTextAreaElement)) return;
  node.style.height = "auto";
  node.style.height = `${node.scrollHeight}px`;
}
