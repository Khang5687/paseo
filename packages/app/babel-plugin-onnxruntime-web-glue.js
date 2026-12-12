// Makes onnxruntime-web's wasm loader bundle with Metro on web (the "Hey Jarvis" wake word).
//
// 1. ORT loads its wasm glue with `import(url)`. Metro rejects any import() whose argument is not a
//    string literal (facebook/metro#52). That import() only ever loads the single-thread glue, so
//    point it at the glue module and Metro bundles it as a lazy chunk.
// 2. The glue ends with a top-level `await import("worker_threads")` for Node pthreads. Metro wraps
//    each module in a plain function, where top-level await is a syntax error. The browser never
//    takes that branch, so the await becomes an empty object.
const GLUE = "onnxruntime-web/dist/ort-wasm-simd-threaded.mjs";
const ORT_BUNDLE = /[/\\]node_modules[/\\]onnxruntime-web[/\\]dist[/\\]ort\./;
const ORT_GLUE = /[/\\]node_modules[/\\]onnxruntime-web[/\\]dist[/\\]ort-wasm-simd-threaded\.mjs$/;

function importSource(node) {
  if (node.type === "ImportExpression") return node.source;
  if (node.type === "CallExpression" && node.callee.type === "Import") return node.arguments[0];
  return null;
}

module.exports = function onnxruntimeWebGlue({ types: t }) {
  return {
    name: "onnxruntime-web-glue",
    visitor: {
      "CallExpression|ImportExpression"(path, state) {
        if (!ORT_BUNDLE.test(state.filename ?? "")) return;
        const source = importSource(path.node);
        if (!source || source.type === "StringLiteral") return;
        if (path.node.type === "ImportExpression") path.node.source = t.stringLiteral(GLUE);
        else path.node.arguments = [t.stringLiteral(GLUE)];
      },
      AwaitExpression(path, state) {
        if (!ORT_GLUE.test(state.filename ?? "") || path.getFunctionParent()) return;
        const source = importSource(path.node.argument);
        if (source?.type === "StringLiteral" && source.value === "worker_threads") {
          path.replaceWith(t.objectExpression([]));
        }
      },
    },
  };
};
