import type { Entity } from "../home/entities.ts";

type Limits = { min: number; max: number; step?: number; unit?: string };

// Compare decimal grids exactly. Subtracting floats makes even
// (0.3 - 0.1) / 0.1 slightly less than two.
function aligned(origin: number, min: number, step: number) {
  if (origin === min) return true;
  const parts = [origin, min, step].map((value) => {
    const [digits, power] = value.toExponential().split("e");
    const fraction = digits.split(".")[1] ?? "";
    return {
      coefficient: BigInt(digits.replace(".", "")),
      exponent: Number(power) - fraction.length,
    };
  });
  const base = Math.min(...parts.map((part) => part.exponent));
  const [a, b, stride] = parts.map(
    ({ coefficient, exponent }) => coefficient * 10n ** BigInt(exponent - base),
  );
  return (b - a) % stride === 0n;
}

// Both set_value services check inclusive bounds in the entity's displayed
// unit. Step is a hint for the control, not a reason to round typed YAML.
export function numberTarget(
  action: string,
  field: string,
  entities: Entity[],
): Limits | undefined {
  if (
    field !== "value" ||
    (action !== "number.set_value" && action !== "input_number.set_value") ||
    !entities.length
  )
    return;
  const prefix = action.slice(0, action.indexOf(".") + 1);
  const { unit } = entities[0];
  const origin = entities[0].bounds?.min;
  if (origin === undefined) return;
  let step = entities[0].bounds?.step;
  let min = origin;
  let max = Infinity;
  for (const entity of entities) {
    const { bounds } = entity;
    if (
      !entity.id.startsWith(prefix) ||
      !entity.state ||
      entity.state === "unavailable" ||
      entity.state === "unknown" ||
      entity.unit !== unit ||
      !bounds ||
      !Number.isFinite(bounds.min) ||
      !Number.isFinite(bounds.max)
    )
      return;
    min = Math.max(min, bounds.min);
    max = Math.min(max, bounds.max);
    if (min > max) return;
    if (step === undefined) continue;
    if (
      bounds.step !== step ||
      !Number.isFinite(step) ||
      step <= 0 ||
      !aligned(origin, bounds.min, step)
    )
      step = undefined;
  }
  return {
    min,
    max,
    ...(step !== undefined && { step }),
    ...(unit && { unit }),
  };
}
