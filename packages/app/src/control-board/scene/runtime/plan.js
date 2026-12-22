// Where every shop stands and how it looks. The first three are hand-made. The rest are filled in by rule and stand
// to their right in order, so a shop's place and colours follow from its spot alone and a project keeps them.
import { rng } from "./art.js";

const FIRST = [
  {
    cx: -11,
    w: 8,
    floors: 2,
    depth: 7,
    wall: "concG",
    room: "gym",
    awning: "awnG",
    neon: ["#40f0e0", "#2a6a66"],
    nc: [0.15, 0.95, 0.85],
    flick: 2,
    glassCol: [0.75, 0.95, 1.0],
    roof: "garden",
    lit: { "0,0": "winPlant", "0,2": "winTV" },
    ac: [[2.6, 4.7]],
    balc: [[0, 3]],
    seed: 3,
  },
  {
    cx: 0,
    w: 9,
    floors: 3,
    depth: 7,
    wall: "conc",
    room: "bar",
    awning: "awnR",
    neon: ["#ff4fb0", "#7a3a5a"],
    nc: [1.0, 0.2, 0.62],
    flick: 3,
    glassCol: [1.0, 0.6, 0.28],
    roof: "tank",
    blade: true,
    lit: {
      "0,0": "winBlind",
      "0,2": "winPlant",
      "0,3": "winShadow",
      "1,1": "winTV",
      "1,3": "winCurtain",
    },
    ac: [
      [3.1, 4.9],
      [-3.1, 8.95],
    ],
    balc: [[1, 1]],
    seed: 4,
  },
  {
    cx: 12.5,
    w: 8,
    floors: 4,
    depth: 7,
    wall: "brick",
    room: "books",
    awning: "tiles",
    neon: ["#ffa040", "#6a3a20"],
    nc: [1.0, 0.5, 0.15],
    flick: 4,
    glassCol: [1.0, 0.55, 0.22],
    roof: "antennas",
    doorLeft: true,
    open: true,
    lit: {
      "0,1": "winShelf",
      "0,3": "winBlind",
      "1,0": "winCurtain",
      "1,2": "winShelf",
      "2,1": "winTV",
      "2,3": "winBlind",
    },
    ac: [
      [-2.6, 8.9],
      [2.6, 12.9],
    ],
    balc: [
      [0, 0],
      [1, 3],
      [2, 1],
    ],
    vines: true,
    seed: 5,
  },
];
const NEONS = [
  ["#ff5a40", [1.0, 0.25, 0.15]],
  ["#60b0ff", [0.25, 0.55, 1.0]],
  ["#c080ff", [0.65, 0.35, 1.0]],
  ["#ffd040", [1.0, 0.72, 0.15]],
  ["#50f090", [0.2, 0.95, 0.45]],
  ["#ff4fb0", [1.0, 0.2, 0.62]],
  ["#40f0e0", [0.15, 0.95, 0.85]],
  ["#ffa040", [1.0, 0.5, 0.15]],
];
const ROOMS = [
  ["bar", [1.0, 0.6, 0.28]],
  ["books", [1.0, 0.55, 0.22]],
  ["gym", [0.75, 0.95, 1.0]],
];
const WINS = ["winBlind", "winPlant", "winCurtain", "winTV", "winShelf", "winShadow"];

// closed neighbours with real fronts (the same building function, no shop floor)
const STAIR = {
  w: 4,
  floors: 3,
  depth: 6,
  wall: "nbWarm",
  ground: "stair",
  litP: 0.5,
  balc: [[0, 0]],
  vines: true,
};

// signs: the neon word of every spot, '' for a spot no project has
export function planStreet(signs) {
  const word = (i) => signs[i] || "",
    shops = FIRST.map((S, i) => Object.assign({}, S, { word: word(i) })),
    closed = [
      {
        cx: -21.25,
        w: 12.5,
        floors: 5,
        depth: 8,
        wall: "nbWall",
        ground: "shutterTag",
        seed: 11,
        litP: 0.35,
        ac: [
          [-3, 8.9],
          [4, 12.9],
          [1, 16.9],
        ],
        balc: [
          [1, 2],
          [3, 0],
        ],
      },
      { ...STAIR, cx: 6.5, seed: 12 },
    ];
  let x = 16.5; // the right wall of BIBLE
  const alleys = [];
  for (let i = 0; i < signs.length - 3; i++) {
    const [neon, nc] = NEONS[i % NEONS.length];
    // no two shops alike side by side: a stair house, an alley, or wall to wall
    if (i % 3 === 0) {
      closed.push({
        ...STAIR,
        cx: x + 2,
        floors: 2 + (i % 2) * 2,
        seed: 21 + i,
        wall: i % 2 ? "concSide" : "nbWarm",
      });
      x += 4;
    } else if (i % 3 === 2) {
      alleys.push(x);
      x += 2.5;
    }
    const q = rng(500 + i * 37),
      w = i % 4 === 1 ? 9 : 8,
      floors = [3, 2, 4, 2, 3, 4][i % 6],
      [room, glassCol] = ROOMS[i % 3],
      tiles = i % 5 === 3,
      cols = Math.floor(w / 2),
      lit = {};
    for (let r = 0; r < floors - 1; r++)
      for (let c = 0; c < cols; c++)
        if (q() < 0.42) lit[r + "," + c] = WINS[(q() * WINS.length) | 0];
    shops.push({
      word: word(i + 3),
      cx: x + w / 2,
      w,
      floors,
      depth: 7,
      wall: ["brick", "concG", "conc", "nbWarm"][i % 4],
      room,
      awning: tiles ? "tiles" : ["awnB", "awnY", "awnR", "awnG"][i % 4],
      neon: [neon, "#5a4a4a"],
      nc,
      flick: (q() * 5) | 0,
      glassCol,
      roof: ["antennas", "garden", "tank"][i % 3],
      doorLeft: tiles,
      open: tiles,
      lit,
      ac: floors > 2 ? [[q() < 0.5 ? 2.6 : -2.6, 8.8]] : [],
      balc: floors > 2 ? [[1 + ((q() * (floors - 2)) | 0), 1 + ((q() * (cols - 1)) | 0)]] : [],
      vines: q() < 0.3,
      seed: 31 + i,
    });
    x += w;
  }
  closed.push({
    cx: x + 5.75,
    w: 11.5,
    floors: 4,
    depth: 8,
    wall: "concSide",
    ground: "shutterHalf",
    seed: 13,
    litP: 0.3,
    ac: [
      [-2, 4.9],
      [3, 8.9],
    ],
    balc: [[1, 1]],
  });
  return { shops, closed, alleys, end: x + 11.5 };
}
