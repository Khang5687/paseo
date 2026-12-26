// Lab only, never shipped. Loaded before everything else in the probe build: notes what runs on the JS thread and when.
// A span is [name, start, end], a mark is [time, name, data]. driver.js hands them over.
const now = () => performance.now();
const lab = { on: false, spans: [], marks: [], open: 0, model: null };
globalThis.__lab = lab;
lab.mark = (name, data) => {
  if (lab.on) lab.marks.push([now(), name, data ?? null]);
};
lab.span = (name, run) => {
  if (!lab.on) return run();
  const span = [name, now(), 0];
  lab.spans.push(span);
  lab.open += 1;
  try {
    return run();
  } finally {
    span[2] = now();
    lab.open -= 1;
  }
};
/** Promise callbacks run after the body of a task and belong to it. */
const stretch = (span, left) =>
  queueMicrotask(() => {
    span[2] = Math.max(span[2], now());
    if (left > 0) stretch(span, left - 1);
  });
/** Something the app was called for from outside. */
lab.task = (name, run) => {
  if (!lab.on || lab.open > 0) return run();
  const at = lab.spans.length;
  try {
    return lab.span(name, run);
  } finally {
    if (lab.spans[at]) stretch(lab.spans[at], 30);
  }
};

for (const name of ["setTimeout", "setInterval", "setImmediate", "requestAnimationFrame"]) {
  const real = globalThis[name];
  const value = (run, ...rest) =>
    real(typeof run === "function" ? (...args) => lab.task(name, () => run(...args)) : run, ...rest);
  Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
}
const parse = JSON.parse;
JSON.parse = (text, reviver) =>
  lab.on && typeof text === "string" && text.length > 200
    ? lab.span("JSON.parse", () => parse(text, reviver))
    : parse(text, reviver);

const wrap = (object, method, around) => {
  const real = object[method];
  if (typeof real !== "function") {
    lab.missing = [...(lab.missing ?? []), method];
    return;
  }
  object[method] = function (...args) {
    return lab.on ? around.call(this, () => real.apply(this, args), ...args) : real.apply(this, args);
  };
};
const spans = (object, names) => {
  for (const [method, name] of Object.entries(names))
    wrap(object, method, (run) => lab.span(name, run));
};
const idOf = (text) => /"requestId":"([^"]+)"/.exec(text)?.[1] ?? null;

/** Once the app runs: the client, the find model, and native events. */
lab.attach = () => {
  if (lab.isAttached) return lab.missing ?? [];
  lab.isAttached = true;
  wrap(require("react-native").DeviceEventEmitter, "emit", (run, name) => lab.task(`native ${name}`, run));

  const client = Object.getPrototypeOf(
    require("@getpaseo/client/internal/daemon-client").DaemonClient.prototype,
  );
  let question = null;
  wrap(client, "searchAgentTimeline", (run, { query, cursor }) => {
    question = { query, cursor: cursor ?? null };
    const mine = question;
    const answer = run();
    question = null;
    void answer.then(
      () => lab.mark("answer taken", mine),
      () => {},
    );
    return answer;
  });
  wrap(client, "sendTransportFrame", (run, frame) => {
    const result = lab.span("send", run);
    if (typeof frame !== "string") return result;
    const id = idOf(frame.slice(0, 2000));
    if (question) question.id = id;
    lab.mark("sent", { id, size: frame.length, type: /"type":"([a-z_.]+request)"/.exec(frame)?.[1], ...question });
    return result;
  });
  wrap(client, "receiveTransportMessage", (run) => lab.span("socket message", run));
  const codecs = new WeakSet();
  wrap(client, "handleJsonPayload", function (run, payload) {
    if (!codecs.has(this.codec)) {
      const codec = { ...this.codec };
      wrap(codec, "validateOutbound", (check) => lab.span("schema check", check));
      codecs.add(codec);
      this.codec = codec;
    }
    // The ID is near the start or the end of an answer.
    const id = idOf(payload.slice(0, 600)) ?? idOf(payload.slice(-600));
    lab.mark("message in", { id, size: payload.length });
    run();
    lab.mark("message done", { id });
  });
  wrap(client, "handleSessionMessage", (run, message) => {
    lab.mark("checked", { id: message.payload?.requestId ?? null, type: message.type });
    return lab.span(`deliver ${message.type}`, run);
  });

  const model = require("./agent-stream/chat-find/model").ChatFindModel.prototype;
  spans(model, {
    reset: "model reset",
    update: "model update",
    listMatches: "model list matches",
    countNext: "model count a message",
    stayOn: "model stay on",
    updateHistory: "model new history",
  });
  wrap(model, "publish", function (run, change) {
    lab.model = this;
    lab.span("model publish", run);
    const { phase, query, count, complete, selectedItemId } = this.getSnapshot();
    lab.mark("state", { phase, query, count, complete, selected: selectedItemId, keys: Object.keys(change) });
  });
  wrap(model, "askHost", (run) => {
    lab.mark("ask host");
    return run();
  });
  wrap(model, "ask", function (run, terms, _signal, cursor) {
    lab.mark("ask", { query: terms.text, cursor: cursor ?? null, open: this.asking.size });
    return run();
  });
  return lab.missing ?? [];
};
