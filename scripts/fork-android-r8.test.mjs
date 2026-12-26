import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import {
  jniClassNames,
  JNI_LOOKUPS,
  parseMapping,
  strippedJniClasses,
} from "./fork-android-r8.mjs";
import {
  assert as assertProperty,
  constantFrom,
  property,
  record,
  stringMatching,
  uniqueArray,
} from "./property-tests.mjs";

// What libonnxruntime4j_jni.so holds: class names and JNI signatures among other strings.
const library = Buffer.concat([
  Buffer.from([0x7f, 0x45, 0x4c, 0x46, 0, 1]),
  Buffer.from("ai/onnxruntime/TensorInfo\0"),
  Buffer.from("(J)Lai/onnxruntime/OnnxTensor;\0"),
  Buffer.from("ai/onnxruntime/OrtException\0java/lang/String\0"),
]);

const NEEDED = [
  "ai.onnxruntime.OnnxTensor",
  "ai.onnxruntime.OrtException",
  "ai.onnxruntime.TensorInfo",
];

// Shaped like R8's mapping.txt with `-keep class ai.onnxruntime.** { *; }`.
const KEPT = `# compiler: R8
# pg_map_id: 1
ai.onnxruntime.OnnxTensor -> ai.onnxruntime.OnnxTensor:
# {"id":"sourceFile","fileName":"OnnxTensor.java"}
    long nativeHandle -> nativeHandle
    1:3:void <init>(long,long,ai.onnxruntime.TensorInfo):40:42 -> <init>
    4:9:java.nio.FloatBuffer getFloatBuffer():120:125 -> getFloatBuffer
    10:12:void ai.onnxruntime.OnnxValue.close():30:32 -> getFloatBuffer
ai.onnxruntime.OrtException -> ai.onnxruntime.OrtException:
    1:1:void <init>(int,java.lang.String):60:60 -> <init>
ai.onnxruntime.TensorInfo -> ai.onnxruntime.TensorInfo:
    long[] shape -> shape
    1:5:void <init>(long[],ai.onnxruntime.OnnxJavaType,ai.onnxruntime.TensorInfo$OnnxTensorType):10:14 -> <init>
    1:6:java.lang.String lambda$toString$0(java.lang.String):254:254 -> a
expo.modules.twowayaudio.WakeWordDetector -> expo.modules.twowayaudio.WakeWordDetector:
    float threshold -> a
`;

// The 0.21.3 phone build: no keep rule, TensorInfo gone and OnnxTensor's members renamed.
const STRIPPED = `ai.onnxruntime.OnnxTensor -> ai.onnxruntime.OnnxTensor:
    long nativeHandle -> c
    1:3:void <init>(long,long,ai.onnxruntime.TensorInfo):40:42 -> <init>
ai.onnxruntime.OrtException -> Ae.k:
    1:1:void <init>(int,java.lang.String):60:60 -> <init>
`;

test("reads the class names a native library looks up, signatures included", () => {
  assert.deepEqual(jniClassNames(library, "ai/onnxruntime/"), NEEDED);
});

test("a build with the keep rule passes", () => {
  assert.deepEqual(strippedJniClasses(parseMapping(KEPT), NEEDED), []);
});

test("names each class R8 removed, renamed, or renamed members of", () => {
  assert.deepEqual(strippedJniClasses(parseMapping(STRIPPED), NEEDED), [
    "ai.onnxruntime.OnnxTensor: members renamed (nativeHandle -> c)",
    "ai.onnxruntime.OrtException: renamed to Ae.k",
    "ai.onnxruntime.TensorInfo: removed",
  ]);
});

/** The packages whose classes the app's own R8 rules keep whole, under their own names. */
function keptPackages() {
  const module = path.join(import.meta.dirname, "..", "packages/expo-two-way-audio/android");
  const [, rulesFile] = /consumerProguardFiles\s*\(?["']([^"']+)["']/.exec(
    readFileSync(path.join(module, "build.gradle"), "utf8"),
  ) ?? [null, null];
  if (rulesFile === null) return [];
  const rules = readFileSync(path.join(module, rulesFile), "utf8");
  return [...rules.matchAll(/^-keep class ([\w.]+)\.\*\* \{ \*; \}$/gm)].map(([, name]) => name);
}

test("rule: every class the wake word's native code looks up by name keeps its name in the phone app", () => {
  const name = stringMatching(/^([a-z]{1,5}\/){0,2}[A-Z][A-Za-z0-9]{0,8}(\$[A-Z][a-z]{0,5})?$/);
  const kept = keptPackages();
  const keepsClass = (className) => kept.some((folder) => className.startsWith(`${folder}.`));
  // What R8 does to a class no rule keeps.
  const lookedUp = record({ name, unkept: constantFrom("removed", "renamed", "members renamed") });
  assertProperty(
    property(
      uniqueArray(lookedUp, { minLength: 1, maxLength: 6, selector: (c) => c.name }),
      (all) => {
        const [{ packagePath }] = JNI_LOOKUPS;
        const strings = all.map((one, index) =>
          index % 2 === 0 ? `${packagePath}${one.name}\0` : `(J)L${packagePath}${one.name};\0`,
        );
        const mapping = all.flatMap(({ name: file, unkept }) => {
          const className = `${packagePath}${file}`.replaceAll("/", ".");
          const isKept = keepsClass(className);
          if (!isKept && unkept === "removed") return [];
          const newName = !isKept && unkept === "renamed" ? "Ae.k" : className;
          const newMember = !isKept && unkept === "members renamed" ? "c" : "nativeHandle";
          return [`${className} -> ${newName}:`, `    long nativeHandle -> ${newMember}`];
        });
        const names = jniClassNames(Buffer.from(strings.join("")), packagePath);
        assert.equal(names.length, all.length);
        assert.deepEqual(strippedJniClasses(parseMapping(mapping.join("\n")), names), []);
      },
    ),
  );
});
