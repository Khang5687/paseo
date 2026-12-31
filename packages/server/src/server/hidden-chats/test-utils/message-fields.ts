import type { z } from "zod";

/** One message with a value of the test's in one of its string fields. */
export interface FieldMessage {
  type: string;
  /** `.payload.agents[].id`; `{}` is a record's value and `{key}` its key. */
  path: string;
  message: unknown;
  /** Whether the schema accepts the message. */
  valid: boolean;
}

interface Def {
  type: string;
  shape: Record<string, z.ZodType>;
  element: z.ZodType;
  options: z.ZodType[];
  left: z.ZodType;
  right: z.ZodType;
  keyType: z.ZodType;
  valueType: z.ZodType;
  items: z.ZodType[];
  in: z.ZodType;
  innerType?: z.ZodType;
  getter(): z.ZodType;
}

// The one place that reads a schema's own description, which zod types per kind of schema.
const defOf = (schema: z.ZodType) => schema._zod.def as unknown as Def;

/** Some checks throw on a value of another kind, such as `new URL` on a word. */
function accepts(schema: z.ZodType, value: unknown): boolean {
  try {
    return schema.safeParse(value).success;
  } catch {
    return false;
  }
}

/**
 * Every message of a union of messages with `value` in one string field, one message per field and
 * per variant that has it. The rest of the message is the least its schema accepts.
 */
export function messagesThrough(union: z.ZodType, value: string): FieldMessage[] {
  const found: FieldMessage[] = [];
  for (const schema of defOf(union).options) {
    for (const { path, build } of fields(schema, value, [])) {
      const message = build() as { type: string };
      const valid = accepts(union, message);
      found.push({ type: message.type, path, message, valid });
    }
  }
  return found;
}

interface Field {
  path: string;
  build(): unknown;
}

function* fields(schema: z.ZodType, value: string, above: z.ZodType[]): Generator<Field> {
  if (above.includes(schema)) return;
  const def = defOf(schema);
  if (def.type === "string" && accepts(schema, value)) yield { path: "", build: () => value };
  if (def.type === "record" && accepts(def.keyType, value))
    yield { path: ".{key}", build: () => ({ [value]: leastOf(def.valueType) }) };
  for (const { step, child, wrap } of partsOf(schema)) {
    for (const { path, build } of fields(child, value, [...above, schema]))
      yield { path: `${step}${path}`, build: () => wrap(build()) };
  }
}

interface Part {
  step: string;
  child: z.ZodType;
  /** The least value of the whole schema with this in the part's place. */
  wrap(inner: unknown): unknown;
}

const sameValue = (child: z.ZodType): Part => ({ step: "", child, wrap: (inner) => inner });

function partsOf(schema: z.ZodType): Part[] {
  const def = defOf(schema);
  switch (def.type) {
    case "object":
      return Object.entries(def.shape).map(([key, child]) => ({
        step: `.${key}`,
        child,
        wrap: (inner) => ({ ...least(schema), [key]: inner }),
      }));
    case "array":
      return [{ step: "[]", child: def.element, wrap: (inner) => [inner] }];
    case "tuple":
      return def.items.map((child, at) => ({
        step: "[]",
        child,
        wrap: (inner) => def.items.map((item, index) => (index === at ? inner : leastOf(item))),
      }));
    case "record":
      return [{ step: ".{}", child: def.valueType, wrap: (inner) => ({ key: inner }) }];
    case "union":
      return def.options.map(sameValue);
    case "intersection":
      return [
        {
          step: "",
          child: def.left,
          wrap: (inner) => ({ ...least(def.right), ...(inner as object) }),
        },
        {
          step: "",
          child: def.right,
          wrap: (inner) => ({ ...least(def.left), ...(inner as object) }),
        },
      ];
    case "pipe":
      return [sameValue(def.in)];
    case "lazy":
      return [sameValue(def.getter())];
    default:
      return def.innerType ? [sameValue(def.innerType)] : [];
  }
}

const SAMPLES = [
  "https://example.com",
  "x",
  "",
  0,
  1,
  false,
  true,
  null,
  "2026-03-01T12:00:00.000Z",
  "00000000-0000-4000-8000-000000000000",
  "/tmp",
  "0".repeat(40),
  "0".repeat(64),
  "a/b",
  "1.0.0",
  "image/png",
];

/** The least a schema accepts, as far as this guesses; the caller checks the whole message. */
function least(schema: z.ZodType): object {
  return leastOf(schema) as object;
}

function leastOf(schema: z.ZodType): unknown {
  const def = defOf(schema);
  const [literal] = schema._zod.values ?? [];
  if (literal !== undefined) return literal;
  switch (def.type) {
    case "optional":
    case "default":
    case "prefault":
      return undefined;
    case "nullable":
      return null;
    case "object": {
      const required = Object.entries(def.shape)
        .map(([key, child]) => [key, leastOf(child)] as const)
        .filter(([, child]) => child !== undefined);
      return Object.fromEntries(required);
    }
    case "array":
      return accepts(schema, []) ? [] : [leastOf(def.element)];
    case "tuple":
      return def.items.map(leastOf);
    case "record":
      return {};
    case "union":
      return def.options.map(leastOf).find((option) => accepts(schema, option));
    case "intersection":
      return { ...least(def.left), ...least(def.right) };
    case "pipe":
      return leastOf(def.in);
    case "lazy":
      return leastOf(def.getter());
    default:
      if (def.innerType) return leastOf(def.innerType);
      return SAMPLES.find((sample) => accepts(schema, sample));
  }
}
