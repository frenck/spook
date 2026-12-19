import type { Remote } from "../../connection/session.ts";
import { mapping } from "../../protocol/values.ts";
import { validPath } from "./model.ts";

const command = "spook/editor/shared_yaml";
const unavailable =
  "This file is unavailable. Check that the home still shares it and that its YAML is safe to open.";

export class SharedFileRevoked extends Error {}

async function request(remote: Remote, path?: string) {
  if (!remote.client.result.capabilities.includes("editor.shared_yaml"))
    throw new Error("Update Spook and reconnect to browse shared YAML.");
  try {
    return await remote.client.request<unknown>(command, path ? { path } : {});
  } catch (error) {
    if (
      path &&
      error instanceof Error &&
      "code" in error &&
      (error.code === "not_found" || error.code === "unauthorized")
    )
      throw new SharedFileRevoked(unavailable);
    throw new Error(
      path
        ? "The shared file is temporarily unavailable. Check your connection and try again."
        : "Could not list shared files. Check the connection and your administrator access.",
    );
  }
}

export async function listShared(remote: Remote): Promise<string[] | null> {
  const result = await request(remote);
  if (mapping(result)) {
    const { files } = result;
    if (files === null) return null;
    if (
      Array.isArray(files) &&
      files.length <= 128 &&
      files.every(validPath) &&
      files.length === new Set(files).size
    )
      return files;
  }
  throw new Error("Home Assistant returned an invalid list of shared files.");
}

export async function readShared(remote: Remote, path: string) {
  if (!validPath(path)) throw new Error(unavailable);
  const result = await request(remote, path);
  if (
    !mapping(result) ||
    typeof result.text !== "string" ||
    result.text.length > 524288 ||
    new TextEncoder().encode(result.text).length > 524288 ||
    /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]/.test(result.text)
  )
    throw new Error(unavailable);
  return result.text;
}
