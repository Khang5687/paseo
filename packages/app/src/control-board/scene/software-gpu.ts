/** A GPU done by the processor: every frame costs whole CPU cores, so Auto leaves the street off. */
export function isSoftwareRenderer(name: string): boolean {
  return /swiftshader|llvmpipe|softpipe|software|basic render/i.test(name);
}
