import assert from "node:assert/strict";
import { test } from "node:test";
import { jniClassNames, parseMapping, strippedJniClasses } from "./fork-android-r8.mjs";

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
