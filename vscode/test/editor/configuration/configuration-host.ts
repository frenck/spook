import { registerHooks } from "node:module";

import type { WorkspaceFolder } from "vscode";

// Load the real configuration commands against a small in-memory VS Code API.
const api =
  "data:text/javascript," +
  encodeURIComponent(`
  export const FileType = { File: 1 };
  export const FileSystemError = {};
  export const Uri = {
    joinPath: (uri, name) => uri.path + "/" + name,
    parse: (value) => ({ with: () => ({ toString: () => value }) }),
  };
  export const commands = {};
  export const languages = {};
  export const workspace = {};
  export const window = {};
`);
export const { workspace, window, commands, languages } = await import(api);
const hooks = registerHooks({
  resolve(specifier, context, next) {
    return specifier === "vscode"
      ? { shortCircuit: true, url: api }
      : next(specifier, context);
  },
});
export const { linkOffer } =
  await import("../../../src/editor/configuration/link-offer.ts");
export const { registerBindings } =
  await import("../../../src/editor/configuration/binding.ts");
hooks.deregister();

export function folder(name: string, scheme = "file", query = "") {
  const path = "/" + name;
  return {
    name,
    uri: { scheme, query, path, toString: () => scheme + ":" + path },
  } as WorkspaceFolder;
}
