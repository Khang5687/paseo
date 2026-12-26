import { requireOptionalNativeModule } from "expo";
import type { PaseoFilesModule } from "./index";

/** Null on an Android binary built before the module. */
export const paseoFiles = requireOptionalNativeModule<PaseoFilesModule>("PaseoFiles");
