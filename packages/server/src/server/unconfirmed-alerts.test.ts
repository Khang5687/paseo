import { describe, expect, it } from "vitest";
import { UnconfirmedAlerts } from "./unconfirmed-alerts.js";

function setup() {
  let now = 0;
  const phone = {};
  const pushed: string[] = [];
  const alerts = new UnconfirmedAlerts<object>(() => now);
  return {
    alerts,
    phone,
    pushed,
    alert: (name: string) => alerts.add(phone, () => pushed.push(name)),
    wait: (ms: number) => (now += ms),
  };
}

describe("UnconfirmedAlerts", () => {
  it("pushes what crossed the news that the user left the app, once", () => {
    const { alerts, phone, pushed, alert, wait } = setup();
    alert("one");
    alert("two");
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
    const { alerts, phone, pushed, alert, wait } = setup();
    alert("one");
    wait(5_000);
    alerts.heardFrom(phone, true);
    wait(1_000);
    alerts.heardFrom(phone, false);
    expect(pushed).toEqual([]);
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
});
