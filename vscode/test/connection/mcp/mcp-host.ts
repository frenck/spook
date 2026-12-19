import { registerHooks } from "node:module";

// Load the real provider against a small in-memory VS Code API.
const api =
  "data:text/javascript," +
  encodeURIComponent(`
  export class EventEmitter {
    listeners = new Set();
    event = (listener) => {
      this.listeners.add(listener);
      return { dispose: () => this.listeners.delete(listener) };
    };
    fire() {
      for (const listener of [...this.listeners]) listener();
    }
    dispose() {
      this.listeners.clear();
    }
  }
  export class McpHttpServerDefinition {
    constructor(label, uri, headers, version) {
      Object.assign(this, { label, uri, headers, version });
    }
  }
  export const Uri = {
    parse: (value) => ({ path: value, toString: () => value }),
    joinPath: (uri, ...parts) => ({ path: [uri.path, ...parts].join("/") }),
  };
  export const commands = {};
  export const workspace = {};
  export const lm = {};
`);
export const { commands, workspace, lm } = await import(api);
const hooks = registerHooks({
  resolve(specifier, context, next) {
    return specifier === "vscode"
      ? { shortCircuit: true, url: api }
      : next(specifier, context);
  },
});
export const { registerMcp, mcpProviderId } =
  await import("../../../src/connection/mcp/provider.ts");
hooks.deregister();
