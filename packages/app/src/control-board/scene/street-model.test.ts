import { describe, expect, it } from "vitest";
import {
  assignSpots,
  buildStreet,
  diffStreet,
  findTapped,
  NO_PROJECT_SHOP,
  rememberedStreet,
  SHOP_SEATS,
  STREET_SPOTS,
  streetSign,
  streetWeather,
  type Street,
  type StreetInput,
  type StreetMemory,
} from "./street-model";

const NOW = 1_800_000_000_000;

function project(index: number) {
  return {
    viewKey: `project-${index}`,
    projectName: `Project${index}`,
    hosts: [{ serverId: "host", projectId: `p${index}` }],
  };
}

function chat(id: string, projectIndex: number | null) {
  return {
    key: `host:${id}`,
    serverId: "host",
    projectId: projectIndex === null ? null : `p${projectIndex}`,
  };
}

function input(patch: Partial<StreetInput>): StreetInput {
  return {
    projects: [],
    waiting: [],
    working: [],
    ready: [],
    managers: new Set(),
    helpers: new Map(),
    drones: 0,
    gauges: [],
    now: NOW,
    ...patch,
  };
}

function sumOfShops(street: Street) {
  return street.shops.reduce(
    (sum, shop) => ({
      asks: sum.asks + shop.asks,
      working: sum.working + shop.working,
      finished: sum.finished + shop.finished,
      failed: sum.failed + shop.failed,
    }),
    { asks: 0, working: 0, finished: 0, failed: 0 },
  );
}

/** `projects` projects, each with one chat; the chats ask, work, finished and failed in turn. */
function mixed(projects: number): StreetInput {
  const made = input({ projects: Array.from({ length: projects }, (_, index) => project(index)) });
  const lists = {
    waiting: [] as StreetInput["waiting"][number][],
    working: [] as StreetInput["working"][number][],
    ready: [] as StreetInput["ready"][number][],
  };
  for (let index = 0; index < projects; index += 1) {
    const one = chat(`c${index}`, index);
    if (index % 4 === 0) lists.waiting.push({ ...one, waitingSince: NOW - index * 60_000 });
    else if (index % 4 === 1) lists.working.push(one);
    else lists.ready.push({ ...one, kind: index % 4 === 2 ? "finished" : "failed" });
  }
  return { ...made, ...lists };
}

describe("buildStreet", () => {
  it.each([0, 1, 15])("shows %i projects with the board's own counts", (count) => {
    const { street } = buildStreet(mixed(count), {}, null);
    expect(street.shops).toHaveLength(count);
    expect(street.shops.every((shop) => shop.open)).toBe(true);
    expect(new Set(street.shops.map((shop) => shop.spot)).size).toBe(count);
    expect(sumOfShops(street)).toEqual(street.totals);
  });

  it("with 100 projects open keeps the ones that need him, and counts every chat in the totals", () => {
    const { street } = buildStreet(mixed(100), {}, null);
    expect(street.shops).toHaveLength(STREET_SPOTS);
    expect(street.totals).toEqual({ asks: 25, working: 25, finished: 25, failed: 25 });
    expect(street.shops.every((shop) => shop.asks === 1)).toBe(true);
  });

  it("keeps a project on its spot with its sign while it comes and goes", () => {
    const projects = [project(0), project(1), project(2)];
    const first = buildStreet(
      input({ projects, working: [chat("a", 0), chat("b", 1), chat("c", 2)] }),
      {},
      null,
    );
    const quiet = buildStreet(
      input({ projects, working: [chat("c", 2)] }),
      first.memory,
      first.street,
    );
    expect(quiet.street.shops.map((shop) => [shop.id, shop.open])).toEqual([
      ["project-0", false],
      ["project-1", false],
      ["project-2", true],
    ]);
    const back = buildStreet(
      input({ projects, working: [chat("d", 1), chat("c", 2)] }),
      quiet.memory,
      quiet.street,
    );
    const place = (street: Street, id: string) => {
      const shop = street.shops.find((entry) => entry.id === id);
      return [shop?.spot, shop?.sign];
    };
    expect(place(back.street, "project-1")).toEqual(place(first.street, "project-1"));
  });

  it("keeps people in their seats when the first one leaves", () => {
    const projects = [project(0)];
    const first = buildStreet(input({ projects, working: [chat("a", 0), chat("b", 0)] }), {}, null);
    const seatOfB = first.street.shops[0].people.find((person) => person.id === "host:b")?.seat;
    const later = buildStreet(
      input({ projects, working: [chat("b", 0)] }),
      first.memory,
      first.street,
    );
    expect(later.street.shops[0].people).toEqual([
      { id: "host:b", seat: seatOfB, state: "work", manager: false },
    ]);
  });

  it("seats who asks first when a shop is full, and still counts everyone", () => {
    const working = Array.from({ length: 12 }, (_, index) => chat(`w${index}`, 0));
    const { street } = buildStreet(
      input({
        projects: [project(0)],
        working,
        waiting: [
          { ...chat("late", 0), waitingSince: NOW - 1_000 },
          { ...chat("early", 0), waitingSince: NOW - 9_000 },
        ],
      }),
      {},
      null,
    );
    const [shop] = street.shops;
    expect(shop.people).toHaveLength(SHOP_SEATS);
    expect(shop.people.filter((person) => person.state === "ask")).toHaveLength(2);
    expect(new Set(shop.people.map((person) => person.seat)).size).toBe(SHOP_SEATS);
    expect([shop.asks, shop.working, shop.since]).toEqual([2, 12, NOW - 9_000]);
  });

  it("puts chats of no project in one shop, and marks managers and helpers", () => {
    const { street } = buildStreet(
      input({
        working: [chat("a", null), chat("b", null)],
        managers: new Set(["host:a"]),
        helpers: new Map([["host:a", 3]]),
      }),
      {},
      null,
    );
    expect(street.shops).toHaveLength(1);
    expect(street.shops[0]).toMatchObject({ id: NO_PROJECT_SHOP, sign: "CHATS", helpers: 3 });
    expect(street.shops[0].people.map((person) => person.manager)).toEqual([true, false]);
  });
});

describe("assignSpots", () => {
  it("gives a new project the spot of the one shut the longest", () => {
    const memory: StreetMemory = {};
    for (let spot = 0; spot < STREET_SPOTS; spot += 1) {
      memory[`old-${spot}`] = { spot, sign: `OLD${spot}`, seen: spot === 7 ? 1 : 1_000 + spot };
    }
    const next = assignSpots(memory, [{ id: "new", name: "Fresh", rank: 0 }], NOW);
    expect(next.new).toMatchObject({ spot: 7, sign: "FRESH" });
    expect(next["old-7"]).toBeUndefined();
    expect(Object.keys(next)).toHaveLength(STREET_SPOTS);
  });

  it("returns the same memory when nothing changed, so the device writes nothing", () => {
    const open = [{ id: "a", name: "Bible", rank: 0 }];
    const memory = assignSpots({}, open, NOW);
    expect(assignSpots(memory, open, NOW + 1_000)).toBe(memory);
  });
});

describe("streetSign", () => {
  it.each([
    ["Bible scroll app", "BIBLE"],
    ["đi chợ", "DI"],
    ["homelab-config", "HOMELAB"],
    ["中文", "NO4"],
  ])("writes %s as %s", (name, sign) => {
    expect(streetSign(name, new Set(), 3)).toBe(sign);
  });

  it("tells two projects with the same first word apart", () => {
    expect(streetSign("Fretz app", new Set(["FRETZ"]), 3)).toBe("FRETZAP");
    expect(streetSign("Paseo", new Set(["PASEO"]), 3)).toBe("PASEO4");
  });
});

describe("streetWeather", () => {
  const gauge = (key: string, usedPct: number) => ({ key: `host\u0000${key}`, usedPct });
  it("follows the 5 hour limit that is used most, not the weekly one", () => {
    expect(streetWeather([gauge("five_hour", 20), gauge("weekly", 95)])).toBe("dry");
    expect(streetWeather([gauge("five_hour", 20), gauge("five_hour", 60)])).toBe("rain");
    expect(streetWeather([gauge("five_hour", 80)])).toBe("storm");
    expect(streetWeather([])).toBe("rain");
  });
});

describe("diffStreet", () => {
  const projects = [project(0), project(1)];
  const before = buildStreet(input({ projects, working: [chat("a", 0), chat("b", 1)] }), {}, null);

  it("sends only the shop that changed, and nothing when nothing did", () => {
    const { street } = buildStreet(
      input({
        projects,
        working: [chat("a", 0)],
        waiting: [{ ...chat("b", 1), waitingSince: NOW }],
      }),
      before.memory,
      before.street,
    );
    expect(diffStreet(before.street, street)?.shops.map((shop) => shop.id)).toEqual(["project-1"]);
    expect(diffStreet(street, street)).toBeNull();
  });

  it("sends a new page everything, also an empty street", () => {
    expect(diffStreet(null, before.street)?.shops).toHaveLength(2);
    expect(diffStreet(null, rememberedStreet({}))).toEqual({
      shops: [],
      gone: [],
      weather: "rain",
      drones: 0,
    });
  });

  it("names the shops that lost their spot", () => {
    expect(diffStreet(before.street, rememberedStreet({}))?.gone).toEqual([
      "project-0",
      "project-1",
    ]);
  });
});

describe("findTapped", () => {
  it("finds what the street has and nothing else", () => {
    const { street } = buildStreet(
      input({ projects: [project(0)], waiting: [{ ...chat("a", 0), waitingSince: null }] }),
      {},
      null,
    );
    expect(findTapped(street, { target: "chat", id: "host:a" })?.person?.state).toBe("ask");
    expect(findTapped(street, { target: "shop", id: "project-0" })?.person).toBeNull();
    expect(findTapped(street, { target: "chat", id: "project-0" })).toBeNull();
    expect(findTapped(null, { target: "shop", id: "project-0" })).toBeNull();
  });
});
