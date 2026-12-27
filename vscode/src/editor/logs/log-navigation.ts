import {
  commands,
  Hover,
  languages,
  MarkdownString,
  Range,
  type TextDocument,
  type Uri,
  workspace,
} from "vscode";

import type { Remote } from "../../connection/session.ts";
import { t } from "../../i18n.ts";
import { askLink } from "../answer/link.ts";
import type { HomeData } from "../home/home-data.ts";
import { attributeHandle, attributeTarget } from "../hover/attribute-link.ts";
import {
  cardMarkdown,
  hoverContents,
  hoverImage,
} from "../hover/hover-markdown.ts";
import type { entityLocator } from "../navigation/entities/locate.ts";
import { targetItems } from "../targets/target-suggestions.ts";
import { logScheme } from "./log-documents.ts";
import { fileLocation, type FolderHost } from "./log-files.ts";
import { inHomeAssistantLog, lineText } from "./log-lines.ts";
import type { LogOrigin } from "./log-origin.ts";
import { type LogTarget, sourceAddress, targetAt } from "./log-targets.ts";

// By name, because the language of a log can be anything.
const selector = [
  { scheme: logScheme },
  { pattern: "**/home-assistant*.log*" },
];
const runsCommand = "spook.showLoggedRuns";

type Host = FolderHost & {
  current: () => Remote | undefined;
  data: () => HomeData | undefined;
  origin: (uri: Uri) => LogOrigin;
  // Where an entity is made, or what is known of it.
  locate: ReturnType<typeof entityLocator>;
};
type Asked = { line: number; character: number };
type Token = { isCancellationRequested: boolean };

function sourceHover(address: string) {
  return new MarkdownString("[")
    .appendText(t("Show This Line on GitHub"))
    .appendMarkdown(`](${address})`);
}

function runsLink(data: HomeData, id: string) {
  const handle = attributeHandle(data, id);
  return handle ? [askLink("history", t("Runs"), runsCommand, [handle])] : [];
}

async function entityId(target: LogTarget, data: HomeData) {
  if (target.kind === "script")
    return (await data.scripts()).entity(target.action);
  if ("id" in target) return target.id;
}

async function entityHover(target: LogTarget, data: HomeData) {
  const id = await entityId(target, data);
  if (!id) return;
  const [item] = await targetItems(data, "entity", "", undefined, id);
  if (!item?.card) return;
  const image = await hoverImage(data, item.card, id);
  // What wrote this line has runs of its own. The links that an entity has are
  // about what used it.
  return target.kind === "entity"
    ? hoverContents(item.card, image, data)
    : [cardMarkdown(item.card, image), ...runsLink(data, id)];
}

// From something in a line of a log to what it is about. This only looks at the
// line that somebody points at, and when they do. In a file on disk it looks
// for how that entry starts too.
export function registerLogNavigation(host: Host) {
  function pointedAt(
    doc: TextDocument,
    { line, character }: Asked,
    token: Token,
  ) {
    if (!workspace.isTrusted) return;
    const target = targetAt(lineText(doc, line), character);
    if (!target) return;
    if (doc.uri.scheme !== logScheme && !inHomeAssistantLog(doc, line)) return;

    const { version } = doc;
    const origin = host.origin(doc.uri);
    const valid = () =>
      !token.isCancellationRequested &&
      workspace.isTrusted &&
      !doc.isClosed &&
      doc.version === version &&
      host.origin(doc.uri).remote === origin.remote;
    return { ...origin, target, valid };
  }

  return [
    languages.registerHoverProvider(selector, {
      async provideHover(doc, position, token) {
        const pointed = pointedAt(doc, position, token);
        if (!pointed?.remote) return;
        const { target, remote, live, valid } = pointed;
        const { line } = position;
        const range = new Range(line, target.start, line, target.end);

        if (target.kind === "source") {
          const address =
            live && sourceAddress(target.place, remote.client.homeassistant);
          return address ? new Hover(sourceHover(address), range) : undefined;
        }
        const data = host.data();
        if (!data) return;
        // No answer means no hover. The next one asks again.
        const contents = await entityHover(target, data).catch(() => undefined);
        if (contents && valid()) return new Hover(contents, range);
      },
    }),
    languages.registerDefinitionProvider(selector, {
      async provideDefinition(doc, position, token) {
        const pointed = pointedAt(doc, position, token);
        if (!pointed) return;
        const { target, remote, ofHome, valid } = pointed;
        if (target.kind === "file")
          return fileLocation(doc, target.place, host, ofHome, valid);

        const data = host.data();
        if (!remote || !data) return;
        const id = await entityId(target, data).catch(() => undefined);
        const entities = id ? await data.entities().catch(() => []) : [];
        const entity = entities.find((entity) => entity.id === id);
        if (entity && valid()) return host.locate(remote, data, entity, valid);
      },
    }),
    commands.registerCommand(runsCommand, (handle: unknown) => {
      const remote = host.current();
      const id = attributeTarget(handle, host.data());
      if (!remote || !id) return;
      const [kind] = id.split(".");
      return commands.executeCommand("spook.showItemRuns", {
        remote,
        ref: { kind, id },
      });
    }),
  ];
}
