import { mapping } from "../../protocol/values.ts";
import { redact } from "../diagnostics/redaction.ts";
import { inputProblem, type InputField } from "../validation/input-schema.ts";

type Example = string | number | boolean;

const sensitive =
  /password|passwd|passphrase|secret|token|key|auth|credential|cookie|signature|webhook|session|bearer|private|passcode|passkey|pincode|(?:^|[\s_-])(?:code|pin|otp|jwt|pwd|pass|url|uri|email|phone)(?:$|[\s_-])/i;

function scalar(value: unknown): value is Example {
  if (typeof value === "boolean") return true;
  if (typeof value === "number")
    return Math.abs(value) <= Number.MAX_SAFE_INTEGER;
  // Metadata comes from integrations. Never preview templates, structured
  // YAML, URLs, credentials or control characters as plain examples.
  return (
    typeof value === "string" &&
    value.length > 0 &&
    value.length <= 120 &&
    value.trim() === value &&
    !/[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}{}\[\]<>$`@]|!(?:secret|include)|\bbearer\s|\/\/|\b(?:www\.|[a-z][a-z0-9+.-]*:)/iu.test(
      value,
    ) &&
    redact(value) === value
  );
}

function matches(value: Example, selector: unknown): boolean {
  if (selector === undefined) return true;
  if (!mapping(selector) || Object.keys(selector).length !== 1) return false;
  const [kind, settings] = Object.entries(selector)[0];
  const options = settings === null ? {} : settings;
  if (!mapping(options) || options.multiple) return false;
  switch (kind) {
    case "boolean":
      return typeof value === "boolean";
    case "text":
      return (
        typeof value === "string" &&
        (options.type === undefined || options.type === "text") &&
        !options.password &&
        !options.autocomplete
      );
    case "constant":
      return options.value === value;
    case "select":
      return (
        Array.isArray(options.options) &&
        options.options.some(
          (item) => (mapping(item) ? item.value : item) === value,
        )
      );
    case "color_temp":
    case "number": {
      if (typeof value !== "number") return false;
      const { min, max, step } = options;
      if (
        min !== undefined &&
        (typeof min !== "number" || !Number.isFinite(min) || value < min)
      )
        return false;
      if (
        max !== undefined &&
        (typeof max !== "number" || !Number.isFinite(max) || value > max)
      )
        return false;
      if (step === undefined || step === "any") return true;
      if (typeof step !== "number" || !Number.isFinite(step) || step <= 0)
        return false;
      const count = (value - (min ?? 0)) / step;
      return Math.abs(count - Math.round(count)) < 1e-8;
    }
    default:
      return false;
  }
}

export function safeActionExample(
  id: string,
  field: Record<string, unknown>,
  input?: InputField,
): Example | undefined {
  const { example, name, selector } = field;
  if (
    !scalar(example) ||
    field.sensitive ||
    field.secret ||
    field.password ||
    sensitive.test(id) ||
    (typeof name === "string" && sensitive.test(name))
  )
    return;
  if (input) {
    if (
      input.type &&
      (input.type === "integer"
        ? !Number.isSafeInteger(example)
        : typeof example !== input.type)
    )
      return;
    if (input.enum && !input.enum.includes(example)) return;
    if (inputProblem(input, example)) return;
  }
  if (matches(example, selector)) return example;
}

// A form default describes the visual editor. It is not a YAML fallback or
// a suggestion to insert an optional value.
export function safeFormDefault(
  id: string,
  field?: Record<string, unknown>,
  input?: InputField,
): string | undefined {
  if (!field || !Object.hasOwn(field, "default") || id === "entity_id") return;
  const value = safeActionExample(
    id,
    { ...field, example: field.default },
    input,
  );
  if (value !== undefined) return JSON.stringify(value);
}
