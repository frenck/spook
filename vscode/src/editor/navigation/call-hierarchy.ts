import {
  CallHierarchyItem,
  CallHierarchyIncomingCall,
  CallHierarchyOutgoingCall,
  languages,
  Range,
  SymbolKind,
} from "vscode";
import type { ConfigurationFile } from "../configuration/file-providers.ts";
import {
  projectUri,
  type ConfigurationSource,
} from "../configuration/workspace.ts";
import type { Flow } from "./script-calls.ts";
import type { IndexedLink } from "./script-links.ts";

function range({ from, to }: Pick<IndexedLink, "from" | "to">) {
  return new Range(from.line - 1, from.col - 1, to.line - 1, to.col - 1);
}

export function registerCallHierarchy(local: ConfigurationFile) {
  const items = new WeakMap<
    CallHierarchyItem,
    { flow: Flow; source: ConfigurationSource }
  >();
  function item(source: ConfigurationSource, flow: Flow) {
    const { name, kind, path, line, column } = flow;
    const value = new CallHierarchyItem(
      kind === "script" ? SymbolKind.Function : SymbolKind.Event,
      name,
      path,
      projectUri(source.folder, path),
      range(flow),
      new Range(line, column, line, column),
    );
    items.set(value, { flow, source });
    return value;
  }
  return languages.registerCallHierarchyProvider(local.selector, {
    async prepareCallHierarchy(doc, position, token) {
      const source = await local.source(doc);
      if (!source || token.isCancellationRequested) return;
      const flow = source.data.calls().at(source.path, doc.offsetAt(position));
      if (flow) return item(source, flow);
    },
    provideCallHierarchyIncomingCalls(value, token) {
      const state = items.get(value);
      if (!state?.source.current() || token.isCancellationRequested) return [];
      const { flow, source } = state;
      return Array.from(
        source.data.calls().incoming.get(flow) ?? [],
        ([caller, sites]) =>
          new CallHierarchyIncomingCall(item(source, caller), sites.map(range)),
      );
    },
    provideCallHierarchyOutgoingCalls(value, token) {
      const state = items.get(value);
      if (!state?.source.current() || token.isCancellationRequested) return [];
      const { flow, source } = state;
      return Array.from(
        source.data.calls().outgoing.get(flow) ?? [],
        ([target, sites]) =>
          new CallHierarchyOutgoingCall(item(source, target), sites.map(range)),
      );
    },
  });
}
