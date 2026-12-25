import {
  Hover,
  languages,
  type Position,
  Range,
  type TextDocument,
} from "vscode";
import { parseDocument } from "yaml";

import { selectorHover } from "../configuration/blueprints/selector-items.ts";
import { configurationYaml } from "../configuration/sections.ts";
import { cardAttributeHover } from "../dashboards/card-options/live.ts";
import { dashboardSuggestions } from "../dashboards/dashboard-suggestions.ts";
import { inputDocumentation } from "../home/documentation.ts";
import type { HomeData } from "../home/home-data.ts";
import { dashboardHover } from "../hover/dashboard-hover.ts";
import { durationHover } from "../hover/duration.ts";
import { referenceCard } from "../hover/hover-card.ts";
import { hoverContents, hoverImage } from "../hover/hover-markdown.ts";
import { numberRange } from "../hover/number-range.ts";
import { structureHover } from "../hover/structure-hover.ts";
import { directScript } from "../scripts/identities.ts";
import { localInputHover } from "../scripts/local-hover.ts";
import { templateHover } from "../templates/template-hover.ts";
import { fieldOwner } from "./field-owner.ts";
import type { ReferencePosition } from "./reference-position.ts";
import {
  type CompletionSource,
  type ResolveSource,
  yamlSelector,
} from "./source.ts";
import { describe } from "./suggestions.ts";

type Request = {
  doc: TextDocument;
  position: Position;
  source: CompletionSource;
  // From the start of the text of the source.
  offset: number;
  tree?: ReturnType<typeof parseDocument>;
  range(span: { start: number; end: number }): Range;
  stale(): boolean;
};

async function templatePart({ source, offset, tree, range, stale }: Request) {
  const { text, data } = source;
  if (!tree || !(text.includes("{{") || text.includes("{%"))) return;
  const expression = await templateHover(source, offset, tree).catch(
    () => undefined,
  );
  if (!expression || stale()) return;
  const { card } = expression;
  const image =
    data && card.icon
      ? await hoverImage(data, card, card.id ?? card.title)
      : undefined;
  return new Hover(hoverContents(card, image, data), range(expression));
}

async function localScriptInput({ doc, source, offset, stale }: Request) {
  const { kind, text, data, readScript } = source;
  if (!kind || kind === "dashboard") return;
  if (data || !readScript || !text.includes("script.")) return;
  return localInputHover(doc, source, offset, () => !stale()).catch(
    () => undefined,
  );
}

async function durationUnit({ source, offset, range }: Request) {
  const { kind, text, data } = source;
  if (!kind || kind === "dashboard") return;
  const unit = await durationHover(text, offset, kind, data).catch(
    () => undefined,
  );
  if (!unit) return;
  const { title, description } = unit;
  return new Hover(
    hoverContents({ kind: "field", title, description }),
    range(unit),
  );
}

function scriptField({ doc, source, offset }: Request) {
  const { kind, text, start } = source;
  if (kind !== "script" || !text.includes("fields")) return;
  return selectorHover(doc, text, offset, start, "script");
}

async function setting({ source, offset, tree, range }: Request) {
  const { kind, text, data } = source;
  if (!kind || kind === "scene") return;
  const key =
    kind === "dashboard"
      ? (dashboardHover(text, offset, tree) ??
        (data && (await cardAttributeHover(data, text, offset))))
      : structureHover(text, offset, kind);
  if (key) return new Hover(hoverContents(key.card), range(key));
}

type Span = NonNullable<Awaited<ReturnType<ReferencePosition>>>;

async function reference(request: Request, positionFor: ReferencePosition) {
  const { doc, source, offset, tree, range, stale } = request;
  const { kind, text, data } = source;
  if (!data && kind !== "dashboard") return;
  const span = await positionFor(doc, source, offset, tree);
  if (!span || stale()) return;
  if (span.kind === "navigation" || span.kind === "theme") {
    const path =
      "decoded" in span && typeof span.decoded === "string"
        ? span.decoded
        : text.slice(span.start, span.end);
    const [item] = await dashboardSuggestions(data, span, "", path);
    if (item?.card) return new Hover(hoverContents(item.card), range(span));
    return;
  }
  if (data) return knownReference(request, data, span);
}

async function knownReference(
  { doc, position, source, offset, tree, range: rangeOf, stale }: Request,
  data: HomeData,
  span: Exclude<Span, { kind: "navigation" | "theme" }>,
) {
  const { text } = source;
  const scalar =
    span.kind === "option" ? numberRange(text, offset, tree) : undefined;
  const range = scalar
    ? rangeOf(scalar)
    : doc.getWordRangeAtPosition(
        position,
        /[\p{L}\p{N}_-]+(?:\.[\p{L}\p{N}_-]+)?/u,
      );
  if (!range) return;
  const id = doc.getText(range);
  const entry = await describe(data, span, id, {
    text,
    offset: span.start,
  }).catch(() => undefined);
  if (!entry || stale()) return;
  const card = referenceCard(
    span.kind === "platform"
      ? span.scope
      : span.kind === "registry"
        ? span.target
        : span.kind,
    id,
    entry,
  );

  // An input is explained on the page of the action or platform it belongs to.
  const input = card.kind === "field" || card.kind === "option";
  const field = !input
    ? undefined
    : span.kind === "field"
      ? id
      : span.kind === "option"
        ? span.field
        : undefined;
  const action =
    span.kind === "action"
      ? id
      : input && "action" in span
        ? span.action
        : undefined;
  const platform =
    "platform" in span &&
    (input || span.kind === "platform") &&
    span.section !== "target"
      ? span
      : undefined;
  const [image, page] = await Promise.all([
    hoverImage(data, card, id),
    action
      ? data.actionDocs(action).catch(() => undefined)
      : platform
        ? data
            .platformDocs(
              platform.scope,
              platform.kind === "platform" ? id : platform.platform,
            )
            .catch(() => undefined)
        : undefined,
  ]);

  const script =
    action && (directScript(action) || action === "script.turn_on");
  const docs = script
    ? field
      ? "/integrations/script/#passing-values-to-a-script-in-yaml"
      : "/integrations/script/#waiting-for-a-script-to-finish-in-yaml"
    : inputDocumentation(page, field);
  const detail =
    span.kind === "field" || span.kind === "option"
      ? fieldOwner(card, span)
      : card;
  return new Hover(
    hoverContents(docs ? { ...detail, docs } : detail, image, data),
    range,
  );
}

// A dashboard is the whole document, so its tree is there already. The others
// only need one for a template.
function treeOf(doc: TextDocument, { kind, text, start }: CompletionSource) {
  if (kind === "dashboard" && !start && text === doc.getText())
    return configurationYaml(doc);
  if (text.includes("{{") || text.includes("{%"))
    return parseDocument(text, {
      stringKeys: true,
      prettyErrors: false,
      logLevel: "error",
    });
}

export function registerActionHover(
  resolve: ResolveSource,
  positionFor: ReferencePosition,
) {
  // The first one that knows this place answers.
  const explanations = [
    templatePart,
    localScriptInput,
    durationUnit,
    scriptField,
    setting,
    (request: Request) => reference(request, positionFor),
  ];

  return languages.registerHoverProvider(yamlSelector, {
    async provideHover(doc, position, token) {
      const cursor = doc.offsetAt(position);
      const source = await resolve(doc, cursor);
      if (!source) return;
      const { start } = source;
      const stale = () => token.isCancellationRequested || !source.current();
      if (stale()) return;
      const request: Request = {
        doc,
        position,
        source,
        offset: cursor - start,
        tree: treeOf(doc, source),
        range: (span) =>
          new Range(
            doc.positionAt(start + span.start),
            doc.positionAt(start + span.end),
          ),
        stale,
      };
      for (const explain of explanations) {
        const hover = await explain(request);
        if (stale()) return;
        if (hover) return hover;
      }
    },
  });
}
