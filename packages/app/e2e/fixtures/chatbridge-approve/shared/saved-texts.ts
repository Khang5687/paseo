import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";

/** How many texts he changed are kept on this machine, of the send card and the post card. */
export const savedTexts = defineRpc({
  name: "chatbridge.saved-texts",
  input: z.object({}),
  output: z.object({ count: z.number() }),
});

/** Deletes all of them. Only for him. */
export const deleteSavedTexts = defineRpc({
  name: "chatbridge.delete-saved-texts",
  input: z.object({}),
  output: z.object({ ok: z.boolean() }),
});
