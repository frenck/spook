/**
 * Open in VS Code: what the button in Home Assistant's YAML editor and
 * template tool, the line in its menus and the panel do the same. The panel
 * has a dialog of its own, the others share one.
 *
 * It takes two selects. The first asks Spook for a ticket. The second, on
 * where to open it, keeps the launch of another app inside a user gesture,
 * also when the ticket took a while.
 */
import type { HomeAssistant } from "./hass";
import { referralLink } from "./referral";
import { requestSpookHandoff } from "./websocket/editor-handoff";
import {
  requestSpookTemplateHandoff,
  type SpookTemplate,
} from "./websocket/editor-handoff-template";
import type { SpookSavedDocument } from "./websocket/editor-saved-documents";

/** The apps a ticket can go to, by the scheme each one listens to. */
export const VSCODE_APPS = ["vscode", "vscode-insiders"] as const;
export type VSCodeApp = (typeof VSCODE_APPS)[number];

// Spook keeps a ticket for a minute.
const TICKET_LIFETIME = 60_000;

/** A ticket, and where it can go besides the apps. */
export interface VSCodeHandoff {
  ticket: string;
  /** The windows of VS Code for the Web, by the code each one shows. */
  windows: string[];
  /** Those of Studio Code Server. Undefined when that app is not there. */
  studio?: string[];
  /** Where Home Assistant shows that app. */
  studioPath?: string;
  /** When the ticket stops working, on the clock of this browser. */
  expires: number;
}

/** Where Home Assistant shows an app, for what looks like the slug of one. */
const appPath = (slug: unknown): string | undefined =>
  typeof slug === "string" && /^[a-z0-9_]+$/.test(slug)
    ? `/app/${slug}`
    : undefined;

/** What looks like the code of a window, each once. */
const windowCodes = (sessions: unknown): string[] => {
  const codes = (Array.isArray(sessions) ? sessions : []).filter(
    (code): code is string =>
      typeof code === "string" && /^[a-f0-9]{12}$/.test(code),
  );
  return [...new Set(codes)];
};

/** Asks for a ticket. Fails for an answer that is not one. */
export const askForVSCode = async (
  hass: Pick<HomeAssistant, "callWS">,
  target: SpookSavedDocument | SpookTemplate,
  issueId?: string,
): Promise<VSCodeHandoff> => {
  const expires = Date.now() + TICKET_LIFETIME;
  const answer: {
    ticket: unknown;
    sessions?: unknown;
    studio?: unknown;
    studio_app?: unknown;
  } =
    target.kind === "template"
      ? await requestSpookTemplateHandoff(hass, target)
      : await requestSpookHandoff(hass, target, issueId);

  // It ends up in an address, so only what looks like a ticket will do.
  const { ticket, sessions, studio, studio_app: studioApp } = answer;
  if (typeof ticket !== "string" || !/^[a-f0-9]{48}$/.test(ticket)) {
    throw new Error("Invalid ticket");
  }

  return {
    ticket,
    windows: windowCodes(sessions),
    studio: Array.isArray(studio) ? windowCodes(studio) : undefined,
    studioPath: appPath(studioApp),
    expires,
  };
};

/** Whether it is too late to use a ticket. */
export const isExpired = ({ expires }: VSCodeHandoff): boolean =>
  Date.now() >= expires;

/** The address that opens a ticket in an app. */
export const vscodeAddress = (
  app: VSCodeApp,
  { ticket }: VSCodeHandoff,
): string => `${app}://frenck.spook/open?ticket=${ticket}`;

/** Opens VS Code for the Web, to connect it first. It gets no ticket. */
export const openVSCodeForTheWeb = (): void => {
  window.open(
    referralLink("https://vscode.dev/"),
    "_blank",
    "noopener,noreferrer",
  );
};
