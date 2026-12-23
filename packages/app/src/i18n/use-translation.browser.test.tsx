import { act } from "react";
import { createRoot } from "react-dom/client";
import { useTranslation } from "react-i18next";
import { expect, it, vi } from "vitest";
import { i18n } from "./i18next";

// Guards patches/react-i18next: hundreds of mounted components use this hook.
it("subscribes once per component and shares the translator, and still follows the language", async () => {
  await i18n.changeLanguage("en");
  const subscribe = vi.spyOn(i18n, "on");
  const translators = new Set<unknown>();
  function Label() {
    const { t, i18n: translator } = useTranslation();
    translators.add(translator);
    return <span>{`${translator.language} ${t("common.actions.cancel")}`}</span>;
  }
  const container = document.createElement("div");
  const root = createRoot(container);
  const render = () =>
    act(async () =>
      root.render(
        <>
          <Label />
          <Label />
        </>,
      ),
    );
  await render();
  const subscribed = subscribe.mock.calls.length;
  await render();
  await render();
  expect(subscribe.mock.calls.length).toBe(subscribed);
  expect(translators.size).toBe(1);
  expect(container.textContent).toBe("en Cancelen Cancel");

  await act(async () => {
    i18n.addResourceBundle("xx", "translation", { common: { actions: { cancel: "Stop" } } });
    await i18n.changeLanguage("xx");
  });
  expect(container.textContent).toBe("xx Stopxx Stop");
  await act(async () => root.unmount());
  await i18n.changeLanguage("en");
});
