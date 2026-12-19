export function elapsedDuration(elapsed: number) {
  if (!Number.isFinite(elapsed) || elapsed < 0) return;
  if (elapsed > 0 && elapsed < 1) return "<1 ms";
  if (elapsed < 999.5) return Math.round(elapsed) + " ms";
  if (elapsed < 59995) return Number((elapsed / 1000).toFixed(2)) + " s";
  const seconds = Math.round(elapsed / 1000);
  return [
    seconds >= 3600 && Math.floor(seconds / 3600) + " h",
    Math.floor(seconds / 60) % 60 && (Math.floor(seconds / 60) % 60) + " min",
    seconds % 60 && (seconds % 60) + " s",
  ]
    .filter(Boolean)
    .join(" ");
}
