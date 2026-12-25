import { prepareReplacement } from "./copilot-replacement.ts";
import { impact, projectHealth } from "./copilot-impact.ts";
import { automationScenario, behaviorDiff } from "./copilot-behavior.ts";
import { projectSummary } from "./copilot-project.ts";
import { isMap, isSeq, LineCounter } from "yaml";
import * as vscode from "vscode";
import type { Remote } from "../connection/session.ts";
import { t } from "../i18n.ts";
import { cleanupProblems } from "./cleanup/analysis.ts";
import { flowContext } from "./configuration/package-scope.ts";
import {
  configurationYaml,
  documentSections,
} from "./configuration/sections.ts";
import type { ConfigurationSource } from "./configuration/workspace.ts";
import type { Draft } from "./drafts/draft.ts";
import { diagnostics } from "./yaml/diagnostics.ts";

import {
  draftDiff,
  selection,
  traceSummary,
  type Snapshot,
} from "./copilot-summaries.ts";

type Editor = {
  stageProposal?: (input: unknown, source?: ConfigurationSource) => object;
  trace(uri: vscode.Uri): Snapshot | undefined;
  current(): Remote | undefined;
  lookup(uri: vscode.Uri): Draft | undefined;
  source(doc: vscode.TextDocument): Promise<ConfigurationSource | undefined>;
  linked(folder: vscode.WorkspaceFolder): boolean;
};

const tools = [
  "spook_project_context",
  "spook_validate_document",
  "spook_resolve_reference",
  "spook_validate_proposal",
  "spook_selection",
  "spook_draft_diff",
  "spook_project",
  "spook_trace",
  "spook_impact",
  "spook_health",
  "spook_scenario",
  "spook_stage_proposal",
] as const;
type Tool = (typeof tools)[number];

const limit = 20;
const unavailable = {
  status: "unavailable",
  reason:
    "No eligible active Home Assistant YAML editor or context changed. No check performed.",
};

function enabled() {
  return (
    vscode.workspace.isTrusted &&
    !vscode.workspace
      .getConfiguration("chat")
      .get("disableAIFeatures", false) &&
    vscode.workspace
      .getConfiguration("spook.ai")
      .get<boolean>("editorTools", true)
  );
}

// Whether a proposal with this in it cannot be applied. A draft that the parser
// only warns about is one that Home Assistant cannot get either.
export function blocks({ code, severity }: { code: string; severity: string }) {
  return (
    severity === "error" ||
    severity === "warning" ||
    code === "proposal.rootShape"
  );
}

// Recompute from the current revision. Problems from other providers and parser
// messages can include YAML excerpts, credentials or arbitrary tool instructions.
export function validate(
  doc: Pick<vscode.TextDocument, "version" | "getText"> & {
    positionAt(offset: number): { line: number; character: number };
  },
  draft?: Draft,
  source?: ConfigurationSource,
  base?: vscode.TextDocument,
) {
  const yaml = configurationYaml(doc);
  const items: {
    start: number;
    code: string;
    hint?: string;
    severity: string;
  }[] = yaml.errors.map(({ code, pos }) => ({
    start: pos[0],
    code,
    severity: "error",
  }));
  if (draft) {
    for (const warning of yaml.warnings)
      items.push({
        start: warning.pos[0],
        code: warning.code,
        severity: "warning",
      });
    if (!items.length) {
      // Only fixed structural messages are safe. Never forward parser output.
      for (const issue of diagnostics(doc.getText(), draft.kind, yaml))
        items.push({
          start: issue.start,
          code: "draft.structure",
          severity: "error",
          hint: issue.message,
        });
    }
  } else if (source && !items.length) {
    if (base) {
      const original = configurationYaml(base);
      const shape = (node: unknown) =>
        isMap(node) ? "mapping" : isSeq(node) ? "list" : "scalar";
      if (
        !original.errors.length &&
        original.contents &&
        shape(original.contents) !== shape(yaml.contents)
      )
        items.push({
          start: yaml.contents?.range?.[0] ?? 0,
          code: "proposal.rootShape",
          severity: "advice",
          hint: "The root shape differs from the active file. Use spookProject to verify the owning include and expected shape before recommending a replacement. Local checks do not establish schema validity.",
        });
    }
    for (const issue of cleanupProblems(doc, flowContext(source), true, true))
      items.push({ start: issue.start, code: issue.code, severity: "advice" });
  }
  return {
    checks: draft
      ? "Local YAML syntax and managed draft structure"
      : base
        ? "Local YAML syntax, root shape comparison and applicable cleanup rules"
        : "Local YAML syntax and applicable cleanup rules",
    excluded:
      "Home Assistant schemas, live references, template rendering and execution",
    total: items.length,
    truncated: items.length > limit,
    findings: items.slice(0, limit).map(({ start, ...finding }) => {
      const position = doc.positionAt(start);
      return {
        line: position.line + 1,
        column: position.character + 1,
        ...finding,
      };
    }),
  };
}

function capabilities(home?: Remote) {
  const client = home?.client;
  if (!client) return;
  const version = (value: string) =>
    /^\d{1,4}\.\d{1,3}\.\d{1,4}(?:b\d+)?$/.test(value) ? value : undefined;
  return {
    homeAssistant: version(client.homeassistant),
    spook: version(client.result.version),
    serverValidation: client.result.capabilities.includes("editor.validate"),
    runHistory: client.result.capabilities.includes("entity.runs"),
    actionSchemas: client.result.capabilities.includes("action.schema"),
    platformSchemas: client.result.capabilities.includes("platform.schema"),
    templateChecks: client.result.capabilities.includes("template.check"),
    dependencies: client.result.capabilities.includes("xray.browse"),
    mcpServer: home.mcpServer,
  };
}

function proposal(
  input: unknown,
  doc: vscode.TextDocument,
  active: vscode.TextEditor,
  draft?: Draft,
  source?: ConfigurationSource,
) {
  const prepared = prepareReplacement(input, active);
  if (!prepared) return unavailable;
  const { target, next: text } = prepared;
  return {
    target,
    scope:
      "Only this input was checked. No changes applied. Review only? Finish with prose and omit all YAML examples. User requested corrected YAML? Check the exact correction separately with spookStageProposal or call spookValidateProposal again before displaying it.",
    ...validateProposalText(text, doc, draft, source),
    behavior: behaviorDiff(
      doc.getText(),
      text,
      doc.offsetAt(
        target === "selection"
          ? active.selection.start
          : active.selection.active,
      ),
      source ? flowContext(source) : draft?.kind,
    ),
  };
}

export function validateProposalText(
  text: string,
  doc: vscode.TextDocument,
  draft?: Draft,
  source?: ConfigurationSource,
) {
  // A distinct document identity keeps speculative analysis out of the editor cache.
  const lines = new LineCounter();
  lines.addNewLine(0);
  for (const match of text.matchAll(/\r\n?|\n/g))
    lines.addNewLine(match.index + match[0].length);
  const candidate = {
    version: 0,
    getText: () => text,
    positionAt(offset: number) {
      const { line, col } = lines.linePos(offset);
      return { line: line - 1, character: col - 1 };
    },
  };
  return validate(candidate, draft, source, doc);
}

function references({ data, path }: ConfigurationSource, offset: number) {
  const ref = data
    .documentEntities(path)
    .find(({ start, id }) => start <= offset && offset < start + id.length);
  if (!ref)
    return {
      status: "unavailable",
      reason: "Place the cursor on an indexed entity ID or script call.",
    };
  const hits = data.entityReferences(ref.id);
  const bySource = {
    automation: 0,
    script: 0,
    template: 0,
    dashboard: 0,
    other: 0,
  };
  for (const hit of hits) {
    const kind =
      data.domain(hit.path) ??
      (data.area(hit.path) === "dashboard" ? "dashboard" : "other");
    bySource[kind]++;
  }
  const local = hits.filter((hit) => hit.path === path);
  return {
    scope:
      "Indexed YAML references in this project. Dynamic references, external uses and registry renames may be missed.",
    limited: data.limited,
    occurrences: hits.length,
    occurrencesByFileDomain: bySource,
    otherFiles: new Set(
      hits.filter((hit) => hit.path !== path).map((hit) => hit.path),
    ).size,
    currentFileLines: local.slice(0, limit).map((hit) => hit.start.line),
    truncated: local.length > limit,
    ...(ref.id.startsWith("script.") && {
      scriptDefinitions: data.scriptDefinitions(ref.id).length,
    }),
  };
}

// Object identities stay local. An opaque handle lets a later proposal
// reject evidence from another file, connection, selection or project scan.
const identities = new WeakMap<object, number>();
let nextIdentity = 0;
function identity(value?: object) {
  if (!value) return;
  let id = identities.get(value);
  if (!id) {
    id = ++nextIdentity;
    identities.set(value, id);
  }
  return id;
}
const evidence = new WeakMap<
  vscode.TextDocument,
  { key: string; id: string }
>();

async function inspect(
  name: Tool,
  editor: Editor,
  token: vscode.CancellationToken,
  input: unknown,
) {
  const active = vscode.window.activeTextEditor;
  if (!active || !enabled() || token.isCancellationRequested)
    return unavailable;
  const { document: doc } = active;
  const { uri, version } = doc;
  if (
    doc.isClosed ||
    /(?:^|\/)(?:secrets\.ya?ml$|\.storage\/)/i.test(uri.path) ||
    !/\.ya?ml$/i.test(uri.path) ||
    doc.getText().length > 1_000_000
  )
    return unavailable;
  const home = editor.current();
  if (name === "spook_trace") {
    const recording =
      uri.scheme === "spook-trace" ? editor.trace(uri) : undefined;
    return recording &&
      recording.home === home?.home &&
      recording.text === doc.getText()
      ? { version, ...traceSummary(doc, recording) }
      : unavailable;
  }
  if (uri.scheme === "spook-trace") return unavailable;
  const range = active.selection;
  const cursor = active.selection.active;
  const draft = editor.lookup(uri);
  const source = uri.scheme === "spook" ? undefined : await editor.source(doc);
  if (
    !enabled() ||
    token.isCancellationRequested ||
    vscode.window.activeTextEditor !== active ||
    active.document !== doc ||
    doc.isClosed ||
    doc.version !== version ||
    !cursor.isEqual(active.selection.active) ||
    (range !== active.selection && !range.isEqual(active.selection)) ||
    editor.current() !== home ||
    editor.lookup(uri) !== draft ||
    (source && !source.current()) ||
    (!draft && !source) ||
    draft?.accessIssue ||
    draft?.busy
  )
    return unavailable;

  const offset = doc.offsetAt(cursor);
  let snapshot = evidence.get(doc);
  if (
    name === "spook_project_context" ||
    name === "spook_stage_proposal" ||
    name === "spook_validate_proposal"
  ) {
    const key = JSON.stringify([
      version,
      offset,
      range.anchor && doc.offsetAt(range.anchor),
      identity(home),
      identity(draft),
      draft?.revision,
      draft?.conflict,
      identity(source?.data),
      source && editor.linked(source.folder),
    ]);
    if (name === "spook_project_context" && snapshot?.key !== key) {
      snapshot = {
        key,
        id: Array.from(crypto.getRandomValues(new Uint32Array(4)), (n) =>
          n.toString(16).padStart(8, "0"),
        ).join(""),
      };
      evidence.set(doc, snapshot);
    }
    if (
      name !== "spook_project_context" &&
      input &&
      typeof input === "object" &&
      "contextId" in input
    ) {
      const { contextId, ...proposalInput } = input;
      if (!snapshot || snapshot.key !== key || snapshot.id !== contextId)
        return {
          ...unavailable,
          reason:
            "Editor context changed. Refresh spookContext and reconsider the proposal.",
        };
      input = proposalInput;
    }
  }
  if (name === "spook_stage_proposal")
    return editor.stageProposal?.(input, source) ?? unavailable;
  if (name === "spook_validate_proposal")
    return { version, ...proposal(input, doc, active, draft, source) };
  if (name === "spook_scenario")
    return {
      version,
      ...automationScenario(
        doc.getText(),
        offset,
        input,
        source ? flowContext(source) : draft?.kind,
      ),
    };
  if (name === "spook_impact")
    return source ? { version, ...impact(source, offset) } : unavailable;
  if (name === "spook_health")
    return source
      ? {
          version,
          ...projectHealth(source),
          activeDocument: validate(doc, draft, source),
        }
      : unavailable;
  if (name === "spook_selection") return { version, ...selection(doc, offset) };
  if (name === "spook_draft_diff")
    return draft
      ? {
          version,
          conflict: draft.conflict,
          ...draftDiff(doc, draft.original, draft.kind),
        }
      : unavailable;
  if (name === "spook_project")
    return source ? { version, ...projectSummary(source) } : unavailable;
  if (name === "spook_resolve_reference")
    return source ? { version, ...references(source, offset) } : unavailable;
  if (name === "spook_validate_document")
    return { version, ...validate(doc, draft, source) };
  // Assemble these from the same verified editor revision. No extra reads
  // or live calls, and no separate tool approvals for basic orientation.
  const cursorContext = selection(doc, offset);
  const localChecks = validate(doc, draft, source);
  if (draft) {
    return {
      version,
      contextId: snapshot?.id,
      cursorContext,
      localChecks,
      kind: draft.kind,
      source: "managed draft",
      save: "Auto Save stays local. Spook: Save to Home Assistant publishes.",
      ownerConnected: home?.home === draft.home,
      capabilities: home?.home === draft.home ? capabilities(home) : undefined,
      unsavedBuffer: doc.isDirty,
      newDraft: draft.isNew,
      changedFromBase:
        draft.original === undefined ? null : doc.getText() !== draft.original,
      conflict: draft.conflict,
    };
  }
  if (!source) return unavailable;
  const usage = references(source, offset);
  const owners = source.data.parents(source.path);
  const remote = uri.scheme === "spook-config";
  const section = documentSections(doc, flowContext(source)).find(
    (s) => s.start <= offset && offset < s.end,
  );
  return {
    version,
    contextId: snapshot?.id,
    cursorContext,
    localChecks,
    ownership: {
      parents: owners.length,
      via: [...new Set(owners.map(({ link }) => link.tag))],
      shape: source.data.conventionFacts(source.path)?.shape,
    },
    references: "occurrences" in usage ? usage : undefined,
    source: remote ? "remote configuration" : "project file",
    save: remote
      ? "Auto Save can write directly to the home without reloading."
      : "Save writes the file without reloading Home Assistant.",
    ownerConnected: editor.linked(source.folder),
    capabilities: editor.linked(source.folder) ? capabilities(home) : undefined,
    unsavedBuffer: doc.isDirty,
    indexLimited: source.data.limited,
    kind:
      section?.kind ??
      source.data.domain(source.path) ??
      (source.data.area(source.path) === "dashboard"
        ? "dashboard"
        : "configuration"),
    ...(section && {
      sectionStartLine: doc.positionAt(section.start).line + 1,
    }),
  };
}

export function registerEditorTools(
  context: vscode.ExtensionContext,
  editor: Editor,
) {
  const registered = new Set<string>();
  if (
    typeof vscode.lm?.registerTool !== "function" ||
    !vscode.LanguageModelToolResult ||
    !vscode.LanguageModelTextPart
  )
    return registered;
  for (const name of tools) {
    try {
      context.subscriptions.push(
        vscode.lm.registerTool(name, {
          prepareInvocation() {
            if (name === "spook_stage_proposal")
              return {
                confirmationMessages: {
                  title: t("Stage a YAML proposal for review?"),
                  message: t(
                    "Keep the proposed YAML in memory for up to ten minutes. Review the diff before applying. No edits or saves are made by this tool.",
                  ),
                },
              };
            return {
              confirmationMessages: {
                title: t("Share a Home Assistant editor summary?"),
                message: t(
                  "Share editor and project summaries, versions, YAML structure, checks or recorded step outcomes. No raw YAML, file names or recorded values are returned.",
                ),
              },
            };
          },
          async invoke(options, token) {
            const result = await inspect(
              name,
              editor,
              token,
              options.input,
            ).catch(() => unavailable);
            return new vscode.LanguageModelToolResult([
              new vscode.LanguageModelTextPart(JSON.stringify(result)),
            ]);
          },
        }),
      );
      registered.add(name);
    } catch {
      // Some VS Code distributions expose the API but disable extension tools.
    }
  }
  return registered;
}
