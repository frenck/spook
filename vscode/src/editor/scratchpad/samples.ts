import { parseDocument, stringify } from "yaml";
import { t } from "../../i18n.ts";
import { mapping } from "../../protocol/values.ts";
import type { Recording } from "../runs/trace-viewer.ts";

export type Sample = Pick<Recording, "inputs" | "domain" | "run" | "clock">;
export type Samples = Record<string, unknown>;

export const maxSamples = 32_768;

const help = () =>
  t(
    "Write names with values, as YAML or JSON. Up to 32,768 characters, without secrets.",
  );

// Home Assistant gets these as JSON, which has no word for infinity.
function plain(value: unknown): boolean {
  if (typeof value === "number") return Number.isFinite(value);
  if (Array.isArray(value)) return value.every(plain);
  if (mapping(value)) return Object.values(value).every(plain);
  return (
    value === null || typeof value === "string" || typeof value === "boolean"
  );
}

// JSON is YAML as well.
export function readSamples(text: string): Samples {
  if (!text.trim()) return {};
  if (text.length > maxSamples) throw new Error(help());
  let value: unknown;
  try {
    const doc = parseDocument(text, {
      logLevel: "silent",
      prettyErrors: false,
      stringKeys: true,
    });
    if (doc.errors.length || doc.warnings.length) throw new Error();
    value = doc.toJS();
  } catch {
    throw new Error(help());
  }
  // Only a comment is nothing filled in.
  if (value === null) return {};
  if (!mapping(value) || !plain(value)) throw new Error(help());
  return value;
}

// Only what may be shown of a run gets here. The raw trace never does.
export function recordedSamples({ inputs, domain }: Sample): Samples {
  const fields = Object.fromEntries(
    [...(inputs ?? [])].map(([key, value]) => [
      key.slice(key.indexOf(".") + 1),
      value,
    ]),
  );
  return domain === "automation" ? { trigger: fields } : fields;
}

export const samplesText = (samples: Samples) =>
  stringify(samples, { lineWidth: 0 });

// Where somebody can fill in a name, after what is there already.
export function withName(text: string, name: string) {
  let samples: Samples | undefined;
  try {
    samples = readSamples(text);
  } catch {
    // Leave what somebody is still writing alone.
  }
  if (!samples || Object.hasOwn(samples, name)) return text;
  if (text.trimStart().startsWith("{"))
    return samplesText({ ...samples, [name]: "" });
  return text + (text && !text.endsWith("\n") ? "\n" : "") + name + ": ";
}
