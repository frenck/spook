import { fakeVscode } from "../../fake-vscode.ts";

// Load the real provider against a small in-memory VS Code API.
export const { commands, env, workspace, lm } = fakeVscode({
  McpHttpServerDefinition: class {
    constructor(label: string, uri: any, headers: any, version: any) {
      Object.assign(this, { label, uri, headers, version });
    }
  },
  Uri: {
    parse: (value) => ({ path: value, toString: () => value }),
    joinPath: (uri, ...parts) => ({
      path: [uri.path, ...parts].join("/"),
    }),
  },
  env: {},
  lm: {},
});

export const { registerMcp, mcpProviderId } =
  await import("../../../src/connection/mcp/provider.ts");
