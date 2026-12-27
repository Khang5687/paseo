import { encodeConnectionOffer } from "@getpaseo/protocol/connection-offer";
import {
  assert as assertProperty,
  asyncProperty,
  constantFrom,
  double,
  integer,
  stringMatching,
} from "fast-check";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { page } from "vitest/browser";
import { i18n } from "@/i18n/i18next";
import { getHostRuntimeStore, type LinkPairing } from "@/runtime/host-runtime";
import { find, mountInApp, press, typeInto, unmountFromApp } from "@/test/mount-in-app";
import { DaemonConnectionTestError } from "@/utils/test-daemon-connection";
import { AddHostModal } from "./add-host-modal";
import { openPairLink } from "./pair-link-model";
import { PairLinkModal } from "./pair-link-modal";

const NOOP = () => {};
const NO_ANSWER =
  "Nothing answered there. Is the computer on, is Paseo running on it, and is the name right?";
const NO_SPACES = "A host name has no spaces. Try `omen` or `100.70.1.2`.";
const BROKEN_LINK = "This link is not complete. Copy the whole link again.";
const LANGUAGES = ["ar", "en", "es", "fr", "ja", "ko", "pt-BR", "ru", "vi", "zh-CN"];

function attempt<T>(run: (signal: AbortSignal) => Promise<T>): Promise<T> {
  return run(new AbortController().signal);
}

beforeEach(async () => {
  await page.viewport(900, 844);
  vi.spyOn(window, "alert").mockImplementation(NOOP);
  vi.spyOn(console, "warn").mockImplementation(NOOP);
});
afterEach(async () => {
  unmountFromApp();
  await i18n.changeLanguage("en");
  vi.restoreAllMocks();
});

async function openPairSheet(): Promise<void> {
  const pairLink = openPairLink({
    pairing: getHostRuntimeStore().beginLinkPairing(),
    attempt,
    onConnected: NOOP,
    onDeclined: NOOP,
  });
  await mountInApp(<PairLinkModal pairLink={pairLink} onClose={NOOP} onCancel={NOOP} />);
}

async function readPairAnswer(link: string): Promise<string | null | undefined> {
  await openPairSheet();
  await typeInto(find<HTMLInputElement>("pair-link-input"), link);
  await press("pair-link-submit");
  await expect.poll(() => find("pair-link-field-error")).not.toBeNull();
  return find("pair-link-field-error")?.textContent;
}

it("rule: a pairing link that lost its end tells him to copy the whole link again", async () => {
  await assertProperty(
    asyncProperty(
      stringMatching(/^srv_[a-z0-9]{4,20}$/),
      stringMatching(/^[A-Za-z0-9+/]{43}=$/),
      double({ min: 0, max: 1, maxExcluded: true, noNaN: true }),
      async (serverId, daemonPublicKeyB64, kept) => {
        const offer = encodeConnectionOffer({
          v: 2,
          serverId,
          daemonPublicKeyB64,
          relay: { endpoint: "relay.paseo.sh:443", useTls: true },
        });
        const cut = offer.slice(0, Math.floor(kept * offer.length));
        expect(await readPairAnswer(`https://app.paseo.sh/#offer=${cut}`)).toBe(BROKEN_LINK);
      },
    ),
    { numRuns: 25 },
  );
}, 60_000);

it("tells him to copy the whole link again for #offer=abc", async () => {
  expect(await readPairAnswer("https://app.paseo.sh/#offer=abc")).toBe(BROKEN_LINK);
});

it("rule: the pairing sheet says which command on the computer gives the link, in his language", async () => {
  await assertProperty(
    asyncProperty(constantFrom(...LANGUAGES), async (language) => {
      await i18n.changeLanguage(language);
      await openPairSheet();
      await expect.poll(() => find("pair-link-input")).not.toBeNull();
      expect(find("pair-link-modal")?.textContent ?? document.body.textContent).toContain(
        "paseo daemon pair",
      );
    }),
    { numRuns: 25 },
  );
}, 60_000);

async function readDirectAnswer(host: string, port: number): Promise<string> {
  await mountInApp(<AddHostModal visible onClose={NOOP} attempt={attempt} />);
  await typeInto(find<HTMLInputElement>("direct-host-input"), host);
  await typeInto(find<HTMLInputElement>("direct-port-input"), String(port));
  await press("direct-host-submit");
  await expect.poll(() => find("direct-host-error")).not.toBeNull();
  return find("direct-host-error")?.textContent ?? "";
}

it("rule: a host name with a space in it is answered with how a host name looks", async () => {
  await assertProperty(
    asyncProperty(
      stringMatching(/^[a-z]{1,8}( [a-z0-9]{1,8}){1,3}$/),
      integer({ min: 1, max: 65535 }),
      async (host, port) => {
        expect(await readDirectAnswer(host, port)).toBe(NO_SPACES);
      },
    ),
    { numRuns: 25 },
  );
}, 60_000);

it("answers `my omen pc` with how a host name looks", async () => {
  expect(await readDirectAnswer("my omen pc", 6829)).toBe(NO_SPACES);
});

/** Every connection fails with these words from the browser or the phone. */
function failConnectionsWith(words: string): void {
  const failed = async () => ({
    status: "failed" as const,
    error: new DaemonConnectionTestError(words, { reason: words, lastError: words }),
  });
  const pairing: LinkPairing = { submit: failed, submitExternal: failed, submitDirect: failed };
  vi.spyOn(getHostRuntimeStore(), "beginLinkPairing").mockReturnValue(pairing);
}

it("rule: an address that does not answer is named with what to check, without the network's own words", async () => {
  await assertProperty(
    asyncProperty(
      stringMatching(/^[a-z][a-z0-9]{0,12}$/),
      integer({ min: 1, max: 65535 }),
      stringMatching(/^(Transport|Socket|WebSocket) (closed|error|failed) \(code [1-9]\d{3}\)$/),
      async (host, port, words) => {
        failConnectionsWith(words);
        const answer = await readDirectAnswer(host, port);
        expect(answer).toContain(`${host}:${port}`);
        expect(answer).toContain(NO_ANSWER);
        expect(answer).not.toContain(words);
      },
    ),
    { numRuns: 25 },
  );
}, 60_000);

it("asks whether the computer is on when `omne` does not answer", async () => {
  failConnectionsWith("Transport closed (code 1006)");
  expect(await readDirectAnswer("omne", 6829)).toBe(
    `We failed to connect to omne:6829.\n${NO_ANSWER}`,
  );
});
