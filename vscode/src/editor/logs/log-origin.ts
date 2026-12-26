import { type ExtensionContext, Uri } from "vscode";

import type { Remote } from "../../connection/session.ts";
import {
  configurationHome,
  configurationScheme,
} from "../workspace/home-workspace.ts";
import { homeAssistantLog } from "./home-logs.ts";
import { type LogDocuments, logScheme } from "./log-documents.ts";

export type LogOrigin = {
  // The connected home, to look up names in.
  remote?: Remote;
  // Whether this log is from that home.
  ofHome: boolean;
  // Whether Home Assistant writes it now, so it is of the version that runs.
  live: boolean;
};

// Whose log this is. A file on disk can be of any home.
export function logOrigin(
  context: ExtensionContext,
  documents: LogDocuments,
  uri: Uri,
  remote: Remote | undefined,
): LogOrigin {
  const unknown = { ofHome: false, live: false };
  if (!remote) return unknown;
  if (uri.scheme === logScheme) {
    const source = documents.sourceOf(uri);
    const live = source === homeAssistantLog;
    return source ? { remote, ofHome: true, live } : unknown;
  }

  if (uri.scheme !== configurationScheme) return { ...unknown, remote };
  const place = configurationHome(context, uri);
  if (place?.home !== remote.home) return unknown;
  // What Home Assistant wrote before it started has another name.
  const { path } = Uri.joinPath(place.root, "home-assistant.log");
  return { remote, ofHome: true, live: uri.path === path };
}
