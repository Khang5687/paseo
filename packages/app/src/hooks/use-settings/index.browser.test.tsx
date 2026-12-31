import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it } from "vitest";
import { DEFAULT_CLIENT_SETTINGS, useAppSettings, type AppSettings } from "./index";
import { APP_SETTINGS_QUERY_KEY } from "./storage";

function Reader({ seen }: { seen: Set<AppSettings> }) {
  seen.add(useAppSettings().settings);
  return null;
}

it("parses the saved settings once for every component that reads them", async () => {
  const client = new QueryClient();
  client.setQueryData<AppSettings>(APP_SETTINGS_QUERY_KEY, DEFAULT_CLIENT_SETTINGS);
  const seen = new Set<AppSettings>();
  const readers = Array.from({ length: 50 }, (_, index) => <Reader key={index} seen={seen} />);
  const root = createRoot(document.createElement("div"));
  await act(async () => {
    root.render(<QueryClientProvider client={client}>{readers}</QueryClientProvider>);
  });
  expect(seen.size).toBe(1);

  seen.clear();
  await act(async () => {
    client.setQueryData<AppSettings>(APP_SETTINGS_QUERY_KEY, {
      ...DEFAULT_CLIENT_SETTINGS,
      vimKeybindings: true,
    });
  });
  expect([...seen].map((settings) => settings.vimKeybindings)).toEqual([true]);
  await act(async () => root.unmount());
});
