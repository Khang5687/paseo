import { describe, expect, it } from "vitest";
import { UnconfirmedAlerts } from "./unconfirmed-alerts.js";

function setup() {
  let now = 0;
  const phone = {};
  const pushed: string[] = [];
  const alerts = new UnconfirmedAlerts<object>(() => now);
  const add = (name: string, watched: boolean) =>
    alerts.add(phone, {
      watched,
      push: async () => {
        pushed.push(name);
      },
    });
  return {
    alerts,
    phone,
    pushed,
    alert: (name: string) => add(name, false),
    watchedAlert: (name: string) => add(name, true),
    wait: (ms: number) => (now += ms),
  };
}

describe("UnconfirmedAlerts", () => {
  it("pushes what crossed the news that the user left the app, once", () => {
    const { alerts, phone, pushed, alert, watchedAlert, wait } = setup();
    alert("one");
    watchedAlert("two");
    wait(300);
    alerts.heardFrom(phone, false);
    alerts.heardFrom(phone, false);
    alerts.gone(phone);
    expect(pushed).toEqual(["one", "two"]);
  });

  it("does not take a word sent before the alert for a sign that the app is still open", () => {
    const { alerts, phone, pushed, alert, wait } = setup();
    alert("one");
    wait(100);
    alerts.heardFrom(phone, true);
    wait(100);
    alerts.heardFrom(phone, false);
    expect(pushed).toEqual(["one"]);
  });

  it("pushes nothing for an app that stayed open", () => {
    const { alerts, phone, pushed, alert, watchedAlert, wait } = setup();
    alert("one");
    watchedAlert("two");
    wait(5_000);
    alerts.heardFrom(phone, true);
    wait(1_000);
    alerts.heardFrom(phone, false);
    expect(pushed).toEqual([]);
  });

  it("pushes nothing for a chat he watched and left later, but does for another chat", () => {
    const { alerts, phone, pushed, alert, watchedAlert, wait } = setup();
    watchedAlert("watched");
    alert("other chat");
    wait(3_000);
    alerts.heardFrom(phone, false);
    expect(pushed).toEqual(["other chat"]);
  });

  it("pushes everything when the connection ends without a word", () => {
    const { alerts, phone, pushed, alert, watchedAlert, wait } = setup();
    alert("one");
    watchedAlert("two");
    wait(45_000);
    alerts.gone(phone);
    expect(pushed).toEqual(["one", "two"]);
  });

  it("keeps a new alert when an older one is settled", () => {
    const { alerts, phone, pushed, alert, wait } = setup();
    alert("old");
    wait(5_000);
    alert("new");
    alerts.heardFrom(phone, true);
    alerts.gone(phone);
    expect(pushed).toEqual(["new"]);
  });

  it("does not touch the alerts of another phone", () => {
    const { alerts, pushed, alert } = setup();
    alert("one");
    alerts.gone({});
    expect(pushed).toEqual([]);
  });

  it("pushes what he has not seen when the daemon stops", async () => {
    const { alerts, phone, pushed, alert, watchedAlert } = setup();
    alert("one");
    watchedAlert("two");
    await alerts.releaseAll();
    alerts.gone(phone);
    expect(pushed).toEqual(["one"]);
  });
});
