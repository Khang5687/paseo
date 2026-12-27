import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { page } from "vitest/browser";
import { ComposerNotice } from "@/composer/notice";
import { find, mountInApp, unmountFromApp } from "@/test/mount-in-app";

const LONG =
  "The upload of holiday-in-da-lat.jpg failed. The file is over the limit of 100 MB. Send a smaller one instead: requestType=send_agent_message_request_with_files";

beforeEach(() => page.viewport(360, 792));
afterEach(unmountFromApp);

it("gives a long error one line on a phone, all of it at a tap, and room for a finger", async () => {
  const onRetry = vi.fn();
  const onDismiss = vi.fn();
  await mountInApp(
    <ComposerNotice kind="error" text={LONG} onRetry={onRetry} onDismiss={onDismiss} />,
  );
  await expect.poll(() => find("composer-error")).not.toBeNull();
  const line = () => find("composer-error")!.parentElement!.getBoundingClientRect();
  expect(line().height).toBe(28);
  expect(line().right).toBeLessThanOrEqual(360);

  await page.getByText(LONG).click();
  await expect.poll(() => line().height).toBeGreaterThan(28);
  const words = page.getByText(LONG).element().getBoundingClientRect();
  expect(words.right).toBeLessThanOrEqual(
    find("composer-retry-send")!.getBoundingClientRect().left,
  );
  await page.getByText(LONG).click();
  await expect.poll(() => line().height).toBe(28);

  find("composer-retry-send")!.click();
  expect(onRetry).toHaveBeenCalledOnce();
  expect(onDismiss).not.toHaveBeenCalled();
  find("composer-error-dismiss")!.click();
  expect(onDismiss).toHaveBeenCalledOnce();
});
