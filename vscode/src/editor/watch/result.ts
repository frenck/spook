import { mapping } from "../../protocol/values.ts";
import { redact, redacted } from "../diagnostics/redaction.ts";
import { display } from "../explore/inspection/attributes.ts";

type Presentation = { description: string; tooltip: string };
const limit = 5;

function count(size: number, noun: string) {
  return size + " " + noun + (size === 1 ? "" : "s");
}

function safeText(value: string, width: number) {
  // URLs, including camera proxy paths, may carry credentials in any field.
  const text = value.slice(0, 1024).replace(/\p{Cf}/gu, "");
  if (/\/\/|[?&][^\s?#&=]+=|^\s*data:|\b(?:basic|bearer)\s+\S+/i.test(text))
    return redacted;
  return display(redact(text), width) || "(empty)";
}

function sensitive(key: string) {
  return /password|passwd|passphrase|credential|secret|token|apikey|privatekey|authorization|accesscode|cookie|signature|webhook|session|^(?:pwd|pass|auth|pin|code|key|otp|jwt)$/i.test(
    key.replace(/[^a-z0-9]/gi, ""),
  );
}

// Summarize nested collections without expanding the whole result.
function preview(value: unknown): string {
  if (Array.isArray(value)) return count(value.length, "item");
  if (mapping(value)) return count(Object.keys(value).length, "field");
  if (typeof value === "string") return safeText(value, 80);
  if (value === null || typeof value === "boolean" || Number.isFinite(value))
    return String(value);
  return "Unavailable";
}

export function watchResult(event: unknown): Presentation {
  const unavailable = { description: "Unavailable", tooltip: "Unavailable" };
  if (
    !mapping(event) ||
    "error" in event ||
    "template_errors" in event ||
    !Object.hasOwn(event, "result")
  )
    return unavailable;
  const value = event.result;
  if (value === null)
    return { description: "null", tooltip: "Null · No value" };
  if (
    typeof value === "string" ||
    typeof value === "boolean" ||
    Number.isFinite(value)
  ) {
    const type =
      typeof value === "string"
        ? "Text"
        : typeof value === "boolean"
          ? "Boolean"
          : "Number";
    const description = safeText(String(value), 100);
    return { description, tooltip: type + " · " + description };
  }
  if (!Array.isArray(value) && !mapping(value)) return unavailable;

  const list = Array.isArray(value);
  const keys = list ? [] : Object.keys(value);
  const size = list ? value.length : keys.length;
  const description = count(size, list ? "item" : "field");
  const lines = [(list ? "List" : "Mapping") + " · " + description];
  for (let i = 0; i < Math.min(limit, size); i++) {
    if (list) lines.push(i + 1 + ". " + preview(value[i]));
    else {
      const key = keys[i];
      const detail = sensitive(key) ? redacted : preview(value[key]);
      lines.push(safeText(key, 40) + " · " + detail);
    }
  }
  if (size > limit) lines.push("… " + (size - limit) + " more");
  return { description, tooltip: lines.join("\n") };
}
