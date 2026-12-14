# ONNX Runtime's JNI code finds its Java classes, constructors and fields by name
# (ai/onnxruntime/TensorInfo, OnnxTensor, ...). Its AAR ships no keep rules, so R8 in a minified
# release renames or removes them and the first OrtSession.run aborts the app with
# "java_class == null in call to GetMethodID". ONNX Runtime documents this rule for R8 builds.
-keep class ai.onnxruntime.** { *; }
