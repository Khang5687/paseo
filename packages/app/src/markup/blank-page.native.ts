import { ImageFormat, Skia } from "@shopify/react-native-skia";
import { persistAttachmentFromBytes } from "@/attachments/service";
import type { AttachmentMetadata } from "@/attachments/types";

// Landscape, like the board's big area on an iPad; big enough that a pen line stays sharp.
const WIDTH = 1600;
const HEIGHT = 1200;

/** A white page in the attachment store, for drawing on the board pad without a picture. */
export async function makeBlankPage(): Promise<AttachmentMetadata> {
  const surface = Skia.Surface.Make(WIDTH, HEIGHT);
  if (!surface) throw new Error(`Could not make a ${WIDTH}x${HEIGHT} surface`);
  surface.getCanvas().clear(Skia.Color("white"));
  surface.flush();
  const bytes = surface.makeImageSnapshot().encodeToBytes(ImageFormat.PNG, 100);
  if (bytes.length === 0) throw new Error("Could not encode the blank page");
  return await persistAttachmentFromBytes({ bytes, mimeType: "image/png", fileName: "page.png" });
}
