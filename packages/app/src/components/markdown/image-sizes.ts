import { createContext } from "react";
import type { RasterImageDimensions } from "@/assistant-image/raster-dimensions";

/** The size of each picture whose file header gives one, by the URL it is shown from. */
export type MarkdownImageSizes = ReadonlyMap<string, RasterImageDimensions>;

/** Web pictures read their own size here. Native ones read it from the file (`measuredPictures`). */
export const MarkdownImageSizesContext = createContext<MarkdownImageSizes>(new Map());
