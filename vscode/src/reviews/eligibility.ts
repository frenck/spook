const week = 7 * 24 * 60 * 60 * 1000;
const requiredDays = 5;
export const dismissed = "dismissed";

type Progress = { first: number; latestDay: number; days: number };

function progress(value: unknown): value is Progress {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const { first, latestDay, days } = value as Partial<Progress>;
  return (
    typeof first === "number" &&
    Number.isInteger(first) &&
    Number.isFinite(new Date(first).getTime()) &&
    Number.isSafeInteger(latestDay) &&
    typeof days === "number" &&
    Number.isInteger(days) &&
    days >= 1 &&
    days <= requiredDays
  );
}

export function advance(
  previous: unknown,
  now: Date,
): { state: unknown; eligible: boolean } | undefined {
  const time = now.getTime();
  if (previous === dismissed || !Number.isFinite(time)) return;
  // Calendar days are local, but the minimum elapsed time is exactly 168 hours.
  const day =
    now.getFullYear() * 10000 + (now.getMonth() + 1) * 100 + now.getDate();
  if (previous === undefined)
    return { state: { first: time, latestDay: day, days: 1 }, eligible: false };
  // Do not restart a dismissed or unrecognized version of the prompt.
  if (!progress(previous)) return;
  if (time < previous.first || day < previous.latestDay) return;

  const days = Math.min(
    requiredDays,
    previous.days + Number(day > previous.latestDay),
  );
  // The elapsed threshold can be crossed later on the same local day.
  if (days === requiredDays && time - previous.first >= week)
    return { state: dismissed, eligible: true };
  if (days === previous.days) return;
  return {
    state: { first: previous.first, latestDay: day, days },
    eligible: false,
  };
}
