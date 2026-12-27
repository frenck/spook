import { countText, t } from "../../i18n.ts";
import { mapping } from "../../protocol/values.ts";
import { redact, redacted } from "../diagnostics/redaction.ts";
import { display } from "../explore/inspection/attributes.ts";

type Presentation = { description: string; tooltip: string };
const limit = 5;

function count(size: number, noun: string) {
  return noun === "item"
    ? countText(size, "{0} item", "{0} items")
    : countText(size, "{0} field", "{0} fields");
}

function safeText(value: string, width: number) {
  // URLs, including camera proxy paths, may carry credentials in any field.
  const text = value.slice(0, 1024).replace(/\p{Cf}/gu, "");
  if (/\/\/|[?&][^\s?#&=]+=|^\s*data:|\b(?:basic|bearer)\s+\S+/i.test(text))
    return redacted;
  return display(redact(text), width) || t("(empty)");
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
  return t("Unavailable");
}

function plainResult(type: string, text: string): Presentation {
  const description = safeText(text, 100);
  return { description, tooltip: type + " · " + description };
}

export function watchResult(event: unknown): Presentation {
  const unavailable = {
    description: t("Unavailable"),
    tooltip: t("Unavailable"),
  };
  if (
    !mapping(event) ||
    "error" in event ||
    "template_errors" in event ||
    !Object.hasOwn(event, "result")
  )
    return unavailable;
  const value = event.result;
  if (value === null)
    return { description: "null", tooltip: t("Null · No value") };
  if (typeof value === "string") return plainResult(t("Text"), value);
  if (typeof value === "boolean")
    return plainResult(t("Boolean"), String(value));
  if (typeof value === "number" && Number.isFinite(value))
    return plainResult(t("Number"), String(value));
  if (!Array.isArray(value) && !mapping(value)) return unavailable;

  const list = Array.isArray(value);
  const keys = list ? [] : Object.keys(value);
  const size = list ? value.length : keys.length;
  const description = count(size, list ? "item" : "field");
  const lines = [(list ? t("List") : t("Mapping")) + " · " + description];
  for (let i = 0; i < Math.min(limit, size); i++) {
    if (list) lines.push(i + 1 + ". " + preview(value[i]));
    else {
      const key = keys[i];
      const detail = sensitive(key) ? redacted : preview(value[key]);
      lines.push(safeText(key, 40) + " · " + detail);
    }
  }
  if (size > limit) lines.push(t("… {0} more", size - limit));
  return { description, tooltip: lines.join("\n") };
}
