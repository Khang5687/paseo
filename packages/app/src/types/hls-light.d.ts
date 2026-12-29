// hls.js ships types only for its full build. The light one has the same API for what we use.
declare module "hls.js/light" {
  export * from "hls.js";
  export { default } from "hls.js";
}
