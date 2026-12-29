// Auto: picks High, Medium or Low from measured frames. Pure logic, no drawing, so it can be tested with made-up frames.
// It starts at Medium. Rules:
//  - the first 2.5 s after any change do not count (new buffers and shaders make one long frame)
//  - it judges 3 s windows, never one frame; two bad windows in a row move it down, one if frames are under half speed
//  - before it moves down it asks for a probe: a few frames with nothing drawn. If the device still ticks slowly the
//    system caps the frames (iOS Low Power Mode, 30 a second), so the level stays and the cap becomes the target
//  - clean windows move it up. If the higher level then fails, it goes back and waits 1 minute before the next try,
//    then 2, 4, 8, 16
export const LEVELS = ["low", "medium", "high"];
const SKIP = 2500,
  WINDOW = 3000,
  TRIAL = 20000,
  FULL_TICK = 25;

export class AutoLevel {
  constructor(fps, start = "medium") {
    this.fps = fps;
    this.level = start;
    this.cap = 0;
    this.moves = [];
    this.block = {};
    this.wait = {};
    this.cameUp = -1e9;
    this.advised = false;
    this.fails = 0;
    this.settle(0);
  }
  // forget what was measured: a new level, a new size, back from the background, a rebuilt context
  settle(now) {
    this.from = now + SKIP;
    this.good = this.bad = 0;
    this.clear();
  }
  clear() {
    this.n = 0;
    this.sum = 0;
    this.late = 0;
    this.ticks = [];
  }
  target() {
    const f = this.fps[this.level];
    return this.cap ? Math.min(f, this.cap) : f;
  }
  move(to, now, why) {
    this.moves.push({ from: this.level, to, at: now, why });
    this.level = to;
    this.settle(now);
    return { to, why };
  }
  // dt: time since the last drawn frame; tick: time since the last screen tick, drawn or not
  frame(now, dt, tick) {
    if (now < this.from) return null;
    this.n++;
    this.sum += dt;
    this.ticks.push(tick);
    if (dt > 1500 / this.target()) this.late++;
    if (this.sum < WINDOW) return null;
    const fps = (1000 * this.n) / this.sum,
      late = this.late / this.n,
      mid = this.ticks.sort((a, b) => a - b)[this.ticks.length >> 1];
    this.clear();
    if (this.cap && mid < FULL_TICK) {
      this.cap = 0;
      this.good = this.bad = 0;
      return null;
    } // the system lifted its cap
    const want = this.target(),
      i = LEVELS.indexOf(this.level);
    if (fps < want * 0.85) {
      this.good = 0;
      this.bad++;
      if (this.advised && i === 0) return null; // nothing lower to go to, and the page already said so
      if (this.bad >= 2 || fps < want * 0.5) return { probe: true, fps };
      return null;
    }
    this.bad = 0;
    this.fails = 0;
    if (fps < want * 0.97 || late > 0.02 || this.cap) {
      this.good = 0;
      return null;
    }
    this.good++;
    const up = LEVELS[i + 1];
    if (up && this.good >= 3 && now >= (this.block[up] || 0)) {
      this.cameUp = now;
      return this.move(up, now, "smooth");
    }
    return null;
  }
  // idle: the screen's tick in ms with nothing drawn
  probed(now, idle, fps) {
    const cap = 1000 / idle;
    if (idle > FULL_TICK && fps > cap * 0.85) {
      const news = !this.cap;
      this.cap = Math.round(cap);
      this.settle(now);
      return news ? { cap: this.cap } : null;
    }
    const i = LEVELS.indexOf(this.level);
    if (i > 0) {
      if (now - this.cameUp < TRIAL) {
        const w = (this.wait[this.level] = Math.min((this.wait[this.level] || 30000) * 2, 960000));
        this.block[this.level] = now + w;
      } else this.block[this.level] = now + 60000;
      return this.move(LEVELS[i - 1], now, "slow");
    }
    this.settle(now);
    if (++this.fails >= 2 && !this.advised) {
      this.advised = true;
      return { advise: "off" };
    }
    return null;
  }
}
