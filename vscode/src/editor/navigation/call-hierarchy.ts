import {
  CallHierarchyIncomingCall,
  CallHierarchyItem,
  CallHierarchyOutgoingCall,
  type CancellationToken,
  languages,
  Range,
  SymbolKind,
  type TextDocument,
} from "vscode";

import type { ConfigurationFile } from "../configuration/file-providers.ts";
import {
  type ConfigurationSource,
  projectUri,
} from "../configuration/workspace.ts";
import type { HomeData } from "../home/home-data.ts";
import type { Flow } from "./script-calls.ts";
import type { IndexedLink } from "./script-links.ts";
import { scriptLookup } from "./script-lookup.ts";

function range({ from, to }: Pick<IndexedLink, "from" | "to">) {
  return new Range(from.line - 1, from.col - 1, to.line - 1, to.col - 1);
}

type Session = {
  source: ConfigurationSource;
  doc: TextDocument;
  version: number;
  home?: HomeData;
  graph: ReturnType<ConfigurationSource["data"]["calls"]>;
};

export function registerCallHierarchy(
  local: ConfigurationFile,
  live?: (doc: TextDocument) => Promise<HomeData | undefined>,
) {
  const items = new WeakMap<
    CallHierarchyItem,
    { flow: Flow; session: Session }
  >();

  // Each expansion has its own cancellation token. Never retain the token
  // used to prepare the root item in the graph.
  async function snapshot(
    state: Pick<Session, "doc" | "version" | "source"> | Session,
    token: CancellationToken,
  ) {
    const { doc, version, source } = state;
    const current = () =>
      !token.isCancellationRequested &&
      !doc.isClosed &&
      doc.version === version &&
      source.current();
    if (!current()) return;
    const lookup = scriptLookup(async () => live?.(doc), current);
    const identities = await lookup.read();
    if (
      !(await lookup.valid()) ||
      ("graph" in state && lookup.home !== state.home)
    )
      return;
    return { home: lookup.home, identities };
  }

  async function expand(value: CallHierarchyItem, token: CancellationToken) {
    const state = items.get(value);
    if (!state) return;
    const next = await snapshot(state.session, token);
    if (
      !next ||
      !state.session.graph.valid(next.identities) ||
      token.isCancellationRequested
    )
      return;
    return state;
  }

  function item(session: Session, flow: Flow) {
    const { name, kind, path, line, column } = flow;
    const value = new CallHierarchyItem(
      kind === "script" ? SymbolKind.Function : SymbolKind.Event,
      name,
      path,
      projectUri(session.source.folder, path),
      range(flow),
      new Range(line, column, line, column),
    );
    items.set(value, { flow, session });
    return value;
  }
  return languages.registerCallHierarchyProvider(local.selector, {
    async prepareCallHierarchy(doc, position, token) {
      const version = doc.version;
      const source = await local.source(doc);
      if (!source) return;
      const next = await snapshot({ doc, version, source }, token);
      if (!next || token.isCancellationRequested) return;
      const graph = source.data.calls(next.identities);
      const flow = graph.at(source.path, doc.offsetAt(position));
      if (flow)
        return item({ source, doc, version, home: next.home, graph }, flow);
    },
    async provideCallHierarchyIncomingCalls(value, token) {
      const state = await expand(value, token);
      if (!state) return [];
      const { flow, session } = state;
      return Array.from(
        session.graph.incoming.get(flow) ?? [],
        ([caller, sites]) =>
          new CallHierarchyIncomingCall(
            item(session, caller),
            sites.map(range),
          ),
      );
    },
    async provideCallHierarchyOutgoingCalls(value, token) {
      const state = await expand(value, token);
      if (!state) return [];
      const { flow, session } = state;
      return Array.from(
        session.graph.outgoing.get(flow) ?? [],
        ([target, sites]) =>
          new CallHierarchyOutgoingCall(
            item(session, target),
            sites.map(range),
          ),
      );
    },
  });
}
