import { describe, expect, it } from "vitest";
import { findOutputCopies } from "./output-copies";

const codes = (output: string) =>
  findOutputCopies(output)
    .filter((copy) => copy.kind === "code")
    .map((copy) => copy.text);

describe("findOutputCopies", () => {
  it.each([
    ["! First copy your one-time code: 3F8A-91BC", "3F8A-91BC"],
    ["Enter this code in your browser: WDJB-MJHT", "WDJB-MJHT"],
    ["Please visit https://x.dev/device and enter WDJB-MJHT", "WDJB-MJHT"],
    [
      "To sign in, open the page https://microsoft.com/devicelogin and enter the code C7NX8QK2D to authenticate.",
      "C7NX8QK2D",
    ],
    ["Your verification code is 482913.", "482913"],
    ["482913 is your login code", "482913"],
    ["PIN: 4821", "4821"],
    ["Your one-time code:\n\n    ABCD-EFGH\n\nWaiting…", "ABCD-EFGH"],
    ["Enter the code below to sign in\n│ 123456 │", "123456"],
    ["Code (expires in 15 minutes): ABC-DEF-GHI", "ABC-DEF-GHI"],
  ])("finds the code in %j", (output, code) => {
    expect(codes(output)).toEqual([code]);
  });

  it.each([
    "Process finished with exit code 1270",
    "npm error code ELIFECYCLE",
    "npm ERR! code E401",
    "Request failed with status code 4040",
    "Error code: MSB-3073",
    "Invalid code: ABCD-1234",
    "Build failed, code: 1234",
    "{ code: 'ERR_MODULE_NOT_FOUND' }",
    "code: 'ENOENT'",
    "Country code: 8400",
    "released 2027-01-01 with code 2027-01-01",
    "commit A1B2C3D4E5",
    "checksum code SHA-256",
    "Mode code: READ-ONLY",
    "listening on 127.0.0.1:8080",
    "code/ABCD-1234/index.ts",
    "src code ABCD-1234.ts",
    "enter the name of your project",
    "Source code:\nREADME",
    "PROJ-1234 fixed",
    "total 123456",
    "1234567",
    "$ enter your-branch-name",
    "https://x.dev/device?user_code=ABCD-1234",
  ])("offers no code for %j", (output) => {
    expect(codes(output)).toEqual([]);
  });

  it("offers codes before addresses, newest first, once each, three at most", () => {
    const output = [
      "Open https://x.dev/old",
      "Your one-time code: AAAA-1111",
      "Your one-time code: BBBB-2222",
      "Open https://x.dev/device",
      "Open https://x.dev/new and https://x.dev/device",
      "Your one-time code: AAAA-1111",
    ].join("\n");
    expect(findOutputCopies(output)).toEqual([
      { kind: "code", text: "AAAA-1111" },
      { kind: "code", text: "BBBB-2222" },
      { kind: "link", text: "https://x.dev/device" },
    ]);
  });

  it("finds nothing in plain output", () => {
    expect(findOutputCopies("")).toEqual([]);
    expect(findOutputCopies("added 12 packages in 3s\nv1.2.3\n")).toEqual([]);
  });
});
