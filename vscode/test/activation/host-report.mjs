import { appendFileSync } from "node:fs";

// Report the versions observed by the passing checks. "stable" alone moves
// over time and the desktop and browser builds can differ on release day.
export function reportHost(check, extension, editor, server) {
  const summary = process.env.GITHUB_STEP_SUMMARY;
  if (!summary) return;
  const versions = [extension, editor];
  if (server !== undefined) versions.push(server);
  if (
    !versions.every(
      (value) =>
        typeof value === "string" && /^\d+\.\d+\.\d+(?:-insider|-beta\.[1-9]\d*)?$/.test(value),
    )
  )
    throw new Error("Missing or invalid tested host version");
  const studio = server ? " · code-server " + server : "";
  appendFileSync(
    summary,
    "- **" +
      check +
      "** passed with Spook " +
      extension +
      " · VS Code " +
      editor +
      studio +
      "\n",
  );
}
