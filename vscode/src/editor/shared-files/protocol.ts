import { t } from "../../i18n.ts";
import { requireSpook } from "../too-old.ts";
import { possibleCredential } from "../configuration/credentials.ts";
import type { Remote } from "../../connection/session.ts";
import { mapping } from "../../protocol/values.ts";
import { configurationPath, validPath } from "./model.ts";

const command = "spook/editor/shared_yaml";
const unavailable = () =>
  t(
    "This file is unavailable. Check that the home still shares it and that its contents are safe to open.",
  );

export class SharedFileRevoked extends Error {}

function requireCapability(remote: Remote, configuration: boolean) {
  if (configuration)
    requireSpook(remote, "editor.configuration_files", "files");
  else requireSpook(remote, "editor.shared_yaml", "sharedFiles");
}

async function request(
  remote: Remote,
  path?: string,
  configuration = false,
  includeRevisions = false,
) {
  requireCapability(remote, configuration);
  try {
    return await remote.client.request<unknown>(command, {
      ...(path ? { path } : {}),
      ...(configuration ? { workspace: true } : {}),
      ...(includeRevisions ? { include_revisions: true } : {}),
    });
  } catch (error) {
    if (
      path &&
      error instanceof Error &&
      "code" in error &&
      (error.code === "not_found" || error.code === "unauthorized")
    )
      throw new SharedFileRevoked(unavailable());
    throw new Error(
      path
        ? t(
            "The shared file is temporarily unavailable. Check your connection and try again.",
          )
        : t(
            "Could not list shared files. Check the connection and your administrator access.",
          ),
    );
  }
}

export async function listShared(
  remote: Remote,
  configuration = false,
): Promise<string[] | null> {
  return (await listGrants(remote, configuration)).files;
}

export async function listGrants(
  remote: Remote,
  configuration = true,
  includeRevisions = false,
): Promise<{
  files: string[] | null;
  // The home has no sharing settings yet. Without it, a home without files
  // has settings nobody can read, or an integration that cannot tell.
  missing?: boolean;
  writable: string[];
  directories: string[];
  created: Map<string, string>;
  fileRevisions?: Map<string, string>;
}> {
  const result = await request(
    remote,
    undefined,
    configuration,
    includeRevisions,
  );
  if (mapping(result)) {
    const { files } = result;
    if (files === null)
      return {
        files: null,
        missing: result.missing === true,
        writable: [],
        directories: [],
        created: new Map(),
      };
    if (
      Array.isArray(files) &&
      files.length <= 128 &&
      files.every(configuration ? configurationPath : validPath) &&
      files.length === new Set(files).size
    ) {
      const directories = configuration
        ? (result.managed_directories ?? [])
        : [];
      const created = new Map<string, string>();
      const revisions = configuration ? (result.created_directories ?? {}) : {};
      if (!mapping(revisions))
        throw new Error(t("Invalid configuration folder list."));
      for (const [path, revision] of Object.entries(revisions)) {
        if (
          !Array.isArray(directories) ||
          !directories.includes(path) ||
          typeof revision !== "string" ||
          !/^[0-9a-f]{64}$/.test(revision)
        )
          throw new Error(t("Invalid configuration folder revision."));
        created.set(path, revision);
      }
      // Older homes have no metadata. Fall back to rotating content checks
      // if the optional hints are absent or malformed.
      let fileRevisions: Map<string, string> | undefined;
      if (includeRevisions && mapping(result.file_revisions)) {
        const entries = Object.entries(result.file_revisions);
        if (
          entries.length <= files.length &&
          entries.every(
            (entry): entry is [string, string] =>
              files.includes(entry[0]) &&
              typeof entry[1] === "string" &&
              entry[1].length > 0 &&
              entry[1].length <= 256,
          )
        )
          fileRevisions = new Map(entries);
      }
      const writable = configuration ? (result.writable ?? []) : [];
      if (
        Array.isArray(directories) &&
        directories.length <= 16 &&
        new Set(directories).size === directories.length &&
        directories.every(
          (dir) => typeof dir === "string" && configurationPath(dir + "/a.yml"),
        ) &&
        Array.isArray(writable) &&
        writable.length <= files.length &&
        new Set(writable).size === writable.length &&
        writable.every((path) => files.includes(path))
      )
        return { files, writable, directories, created, fileRevisions };
    }
  }
  throw new Error(
    t("Home Assistant returned an invalid list of shared files."),
  );
}

export async function readShared(
  remote: Remote,
  path: string,
  configuration = false,
) {
  if (!(configuration ? configurationPath : validPath)(path))
    throw new Error(unavailable());
  const result = await request(remote, path, configuration);
  if (
    !mapping(result) ||
    typeof result.text !== "string" ||
    result.text.length > 524288 ||
    new TextEncoder().encode(result.text).length > 524288 ||
    /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]/.test(result.text)
  )
    throw new Error(unavailable());
  return result.text;
}

export async function saveConfiguration(
  remote: Remote,
  path: string,
  revision: string | undefined,
  bytes: Uint8Array,
) {
  if (!configurationPath(path) || bytes.length > 524288)
    throw new Error(t("Choose a shared configuration file up to 512 KiB."));
  if (revision === undefined && path.endsWith(".jinja"))
    throw new Error(unavailable());
  const text = new TextDecoder("utf-8", {
    fatal: true,
    ignoreBOM: true,
  }).decode(bytes);
  if (possibleCredential(text)) {
    throw new Error(
      t(
        "Possible credential detected. Use a !secret reference before saving. Nothing was sent.",
      ),
    );
  }
  return mutate(
    remote,
    path,
    revision === undefined
      ? { change: { create: text } }
      : { save: { revision, text } },
  );
}

export function changeDirectory(
  remote: Remote,
  path: string,
  revision?: string,
) {
  if (!configurationPath(path + "/a.yml") || /\.ya?ml$/.test(path))
    throw new Error(unavailable());
  return mutate(remote, path, {
    change: revision ? { rmdir: true, revision } : { mkdir: true },
  });
}

export function moveConfiguration(
  remote: Remote,
  path: string,
  revision: string,
  destination?: string,
) {
  if (
    !configurationPath(path) ||
    path.endsWith(".jinja") ||
    destination?.endsWith(".jinja") ||
    (destination !== undefined && !configurationPath(destination))
  )
    throw new Error(unavailable());
  return mutate(remote, path, {
    change:
      destination === undefined
        ? { revision, delete: true }
        : { revision, rename: destination },
  });
}

async function mutate(remote: Remote, path: string, operation: object) {
  requireCapability(remote, true);
  try {
    const result = await remote.client.request<unknown>(command, {
      workspace: true,
      path,
      ...operation,
    });
    if (
      mapping(result) &&
      typeof result.revision === "string" &&
      /^[0-9a-f]{64}$/.test(result.revision)
    )
      return result.revision;
  } catch (error) {
    if (error instanceof Error && "code" in error) {
      if (error.code === "conflict")
        throw new Error(
          t(
            "This file changed in Home Assistant. Compare your edits with the saved file before retrying.",
          ),
        );
      if (error.code === "not_editable")
        throw new Error(
          t(
            "Check the file for errors or exposed credentials, and check write access in spook-workspace.json.",
          ),
        );
    }
  }
  throw new Error(
    t(
      "Could not confirm the file change. Check the file in Home Assistant before retrying.",
    ),
  );
}
