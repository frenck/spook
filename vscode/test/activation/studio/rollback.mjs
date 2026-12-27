import { lstat, readFile } from "node:fs/promises";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { isDeepStrictEqual } from "node:util";

import { parse } from "yaml";

const init = "rootfs/etc/s6-overlay/s6-rc.d/init-code-server/run";
const launcher = "rootfs/etc/s6-overlay/s6-rc.d/code-server/run";

async function stagedFile(root, relative) {
  let path = root;
  for (const part of relative.split("/")) {
    const entry = await lstat(path);
    if (!entry.isDirectory())
      throw new Error("Expected a staged app directory");
    path = join(path, part);
  }
  if (!(await lstat(path)).isFile())
    throw new Error("Expected a regular staged file");
  return readFile(path, "utf8");
}

async function configuration(root) {
  const config = parse(await stagedFile(root, "config.yaml"));
  if (!config || typeof config !== "object" || Array.isArray(config))
    throw new Error("Expected a Studio app configuration");
  // Keep the storage identity, mounts, access policy and startup options.
  // A rollback can change the release number and presentation metadata.
  for (const key of ["version", "name", "description", "url", "panel_icon"])
    delete config[key];
  return config;
}

// Read both startup scripts without running an older app's cleanup code.
// Only the version-specific list of default settings hashes may differ.
export async function checkRollbackStartup(current, previous) {
  const script = await stagedFile(previous, init);
  if (script.includes("/data/vscode/extensions/${extension,,}*")) {
    const list = await stagedFile(previous, "vscode.extensions");
    const ids = list
      .split("\n")
      .map((line) => line.split("#")[0].trim().toLowerCase())
      .filter(Boolean);
    const example = ids.includes("redhat.vscode-yaml")
      ? "redhat.vscode-yaml"
      : ids[0];
    throw new Error(
      "The rollback target removes user extensions by prefix." +
        (example
          ? " It can delete unrelated extensions such as " + example + "-tools."
          : ""),
    );
  }
  const expected = await stagedFile(current, init);
  const normalize = (text) =>
    text.replace(
      /^readonly -a PREVIOUS_DEFAULT_CONFIG_HASHES=\(\n(?: {4}[a-f0-9]{128}\n)+\)$/m,
      "# settings hashes",
    );
  if (
    !expected.includes("# Keep user-installed extensions in the preview.") ||
    normalize(script) !== normalize(expected)
  ) {
    throw new Error(
      "Unrecognized Studio startup changes. Inspect the rollback target before installing it.",
    );
  }
  if (
    (await stagedFile(previous, launcher)) !==
    (await stagedFile(current, launcher))
  )
    throw new Error(
      "Studio launcher changed. Check authentication and workspace selection before rollback.",
    );
  if (
    !isDeepStrictEqual(
      await configuration(previous),
      await configuration(current),
    )
  )
    throw new Error(
      "Studio app configuration changed. Check access and storage before rollback.",
    );
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  const [, , current, previous] = process.argv;
  if (!previous)
    throw new Error("Supply the staged preview and rollback app directories");
  await checkRollbackStartup(current, previous);
  console.log(
    "The rollback target matches the preview's extension retention logic, launcher and app configuration.",
  );
}
