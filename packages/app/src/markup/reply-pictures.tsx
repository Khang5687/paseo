import {
  createContext,
  useContext,
  useEffect,
  useId,
  useMemo,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import type { ResolvedMarkdownSource } from "@/components/markdown/images";
import type { ReplyPicture } from "./pair";

/**
 * The pictures of one agent reply. A reply can be drawn by several Markdown parts (its question
 * lines split it), and a before and its after may sit in different ones.
 */
interface ReplyPictures {
  getSnapshot: () => readonly ReplyPicture[];
  subscribe: (listener: () => void) => () => void;
  setPart: (part: string, pictures: readonly ReplyPicture[]) => void;
}

const NO_PICTURES: readonly ReplyPicture[] = [];
const readNone = () => NO_PICTURES;
const subscribeNone = () => () => {};

function createReplyPictures(): ReplyPictures {
  const parts = new Map<string, readonly ReplyPicture[]>();
  const listeners = new Set<() => void>();
  let all = NO_PICTURES;
  return {
    getSnapshot: () => all,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    setPart: (part, pictures) => {
      if (pictures.length > 0) parts.set(part, pictures);
      else parts.delete(part);
      all = [...parts.values()].flat();
      for (const listener of listeners) listener();
    },
  };
}

const ReplyPicturesContext = createContext<ReplyPictures | null>(null);

/** Goes around one agent reply. */
export function ReplyPicturesProvider({ children }: { children: ReactNode }) {
  const [pictures] = useState(createReplyPictures);
  return <ReplyPicturesContext.Provider value={pictures}>{children}</ReplyPicturesContext.Provider>;
}

/** Adds one part's pictures to its reply and returns the whole reply's; none outside a reply. */
export function useReplyPictures(own: readonly ReplyPicture[]): readonly ReplyPicture[] {
  const reply = useContext(ReplyPicturesContext);
  const part = useId();
  useEffect(() => reply?.setPart(part, own), [own, part, reply]);
  useEffect(() => () => reply?.setPart(part, NO_PICTURES), [part, reply]);
  return useSyncExternalStore(
    reply?.subscribe ?? subscribeNone,
    reply?.getSnapshot ?? readNone,
    readNone,
  );
}

/** The pictures of this Markdown in reading order. Stable while they stay the same. */
export function useMarkdownPictures({
  images,
  imageSources,
}: Pick<ResolvedMarkdownSource, "images" | "imageSources">): readonly ReplyPicture[] {
  const urls = new Map(Object.entries(imageSources).map(([url, source]) => [source, url]));
  const pictures = images.map(({ source, alt }) => ({
    url: urls.get(source) ?? (/^(https?:|data:|blob:)/i.test(source) ? source : null),
    alt,
  }));
  const key = JSON.stringify(pictures);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  return useMemo(() => pictures, [key]);
}
