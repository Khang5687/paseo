import {
  assert as assertProperty,
  constantFrom,
  dictionary,
  property,
  uniqueArray,
} from "fast-check";
import { describe, expect, test } from "vitest";
import { daemonLaunchEnvironment } from "./config-environment.js";
import { createExternalProcessEnv } from "./paseo-env.js";
import { takePrivateEnv } from "./private-env.js";

const NAMES = ["ELEVENLABS_API_KEY", "OPENROUTER_API_KEY", "OPENAI_API_KEY", "PATH", "HOME"];
const name = constantFrom(...NAMES);

function split(env: Record<string, string>, privateNames: string[]) {
  const entries = Object.entries(env);
  return {
    hidden: Object.fromEntries(entries.filter(([key]) => privateNames.includes(key))),
    visible: Object.fromEntries(entries.filter(([key]) => !privateNames.includes(key))),
    absent: privateNames.filter((key) => !(key in env)),
  };
}

describe("private environment variables", () => {
  test("a private name reaches a child only through an overlay, and every other name arrives", () => {
    assertProperty(
      property(
        dictionary(name, constantFrom("base-1", "base-2")),
        uniqueArray(name),
        dictionary(name, constantFrom("overlay-1", "overlay-2")),
        constantFrom(",", ", ", " ", ",,\n"),
        (base, privateNames, overlay, separator) => {
          const env: NodeJS.ProcessEnv = {
            ...base,
            PASEO_PRIVATE_ENV: privateNames.join(separator),
          };

          const { taken, unmatched } = takePrivateEnv(env, "linux");
          // Some launches pass an already merged environment through a second time.
          const child = createExternalProcessEnv(createExternalProcessEnv(env, overlay));

          const { hidden, visible, absent } = split(base, privateNames);
          expect(child).toEqual({ ...visible, ...overlay });
          expect(taken).toEqual(hidden);
          expect(unmatched).toEqual(absent);
        },
      ),
    );
  });

  test("without a list the environment stays as it is", () => {
    assertProperty(
      property(dictionary(name, constantFrom("value")), (before) => {
        const env = { ...before };

        expect(takePrivateEnv(env, "linux")).toEqual({ taken: {}, unmatched: [] });
        expect(env).toEqual(before);
      }),
    );
  });

  test("Windows names match in any case", () => {
    const env = { Paseo_Private_Env: "openai_api_key", OpenAI_Api_Key: "key", Path: "C:\\bin" };

    expect(takePrivateEnv(env, "win32")).toEqual({
      taken: { OPENAI_API_KEY: "key" },
      unmatched: [],
    });
    expect(env).toEqual({ Path: "C:\\bin" });
  });

  test("a managed launch keeps the list, so the keys it also keeps stay private", () => {
    const env = daemonLaunchEnvironment({
      env: { PASEO_PRIVATE_ENV: "OPENAI_API_KEY", OPENAI_API_KEY: "key" },
      home: "/home/user/.paseo",
      mode: "managed",
      platform: "linux",
    });

    expect(env).toMatchObject({ PASEO_PRIVATE_ENV: "OPENAI_API_KEY", OPENAI_API_KEY: "key" });
  });
});
