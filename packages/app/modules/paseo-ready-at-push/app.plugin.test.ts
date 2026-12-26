import { expect, it } from "vitest";

const { configureReadyHost } = require("./app.plugin");

const TEMPLATE = `  override val reactHost: ReactHost by lazy {
    ExpoReactHostFactory.getDefaultReactHost(
      context = applicationContext,
      packageList =
        PackageList(this).packages.apply {
          // add(MyReactNativePackage())
        }
    )
  }
`;

it("puts our host around Expo's, once", () => {
  const result = configureReadyHost(TEMPLATE);
  expect(result).toBe(`  override val reactHost: ReactHost by lazy {
    sh.paseo.readyatpush.ReadyReactHost(ExpoReactHostFactory.getDefaultReactHost(
      context = applicationContext,
      packageList =
        PackageList(this).packages.apply {
          // add(MyReactNativePackage())
        }
    ))
  }
`);
  expect(configureReadyHost(result)).toBe(result);
});

it("fails prebuild when the template has no place for it", () => {
  expect(() => configureReadyHost("changed template")).toThrow("Expo's React host");
});
