const supported = new Set([
  "entities",
  "entity",
  "tile",
  "gauge",
  "button",
  "sensor",
  "glance",
  "statistic",
  "history-graph",
  "horizontal-stack",
  "vertical-stack",
  "grid",
  "conditional",
]);

const media =
  /(?:^|_)(?:image|picture|camera|url|media|video|audio|background|src)(?:_|$)/i;
const dynamic =
  /\{[{%#]|\[\[\[|(?:https?:|\/\/|data:|javascript:|blob:|media-source:|url\s*\()/i;

function passive(value: unknown): boolean {
  if (typeof value === "number")
    return (
      Number.isFinite(value) &&
      (!Number.isInteger(value) || Number.isSafeInteger(value))
    );
  if (typeof value === "string") return !dynamic.test(value);
  if (!value || typeof value !== "object") return true;
  if (Array.isArray(value)) return value.every(passive);
  const object = value as Record<string, unknown>;
  for (const [key, child] of Object.entries(object)) {
    if (/^(?:icon_)?(?:tap|hold|double_tap)_action$/.test(key)) {
      delete object[key];
      continue;
    }
    if (key === "type" && (typeof child !== "string" || !supported.has(child)))
      return false;
    if (
      media.test(key) ||
      dynamic.test(key) ||
      [
        "strategy",
        "card_mod",
        "style",
        "styles",
        "action",
        "service",
        "perform_action",
        "__proto__",
        "constructor",
        "prototype",
      ].includes(key) ||
      !passive(child)
    )
      return false;
  }
  return true;
}

/** Both clients enforce the same limits. Strip gestures before transmission. */
export function passiveCard(config: Record<string, unknown>) {
  return (
    typeof config.type === "string" &&
    supported.has(config.type) &&
    passive(config)
  );
}
