import type { Disposable, TextDocument, Uri } from "vscode";

import { registerTriggerBranches } from "./automations/branches/editor.ts";
import { registerStepReshaping } from "./automations/reshape/editor.ts";
import { registerRowEditing } from "./automations/rows/editor.ts";
import { registerStepWrapping } from "./automations/wrap/editor.ts";
import type { ResolveSource } from "./completion/source.ts";
import { givesIds } from "./configuration/ids/typing.ts";
import type { ConfigurationProjects } from "./configuration/workspace.ts";
import { registerCardFirst } from "./dashboards/card-first/provider.ts";
import { registerCardWrapping } from "./dashboards/editing/wrap-editor.ts";
import type { Draft } from "./drafts/draft.ts";
import { registerScriptInputs } from "./scripts/inputs/editor.ts";
import { registerEntityFirst } from "./target-insertion/entity-first/provider.ts";
import { registerTemplateHelp } from "./templates/template-help.ts";
import { registerTemplateBlocks } from "./templates/writing/block-navigation.ts";
import { closesBlocks } from "./templates/writing/closing-typing.ts";
import { registerTemplateComments } from "./templates/writing/comment-command.ts";
import { registerNormalConditions } from "./templates/writing/condition-action.ts";
import { registerNamedTemplates } from "./templates/writing/named-completion.ts";
import type { DraftFiles } from "./workspace/draft-files.ts";
import { registerAnchorEditing } from "./yaml/anchors/editor.ts";
import type { finishesLines } from "./yaml/line-end/typing.ts";
import { registerDashes, startsLines } from "./yaml/new-line/enter-typing.ts";
import { registerNewLines } from "./yaml/new-line/typing.ts";
import { registerYamlPaste } from "./yaml/paste/provider.ts";
import { registerRewrites } from "./yaml/rewrite/editor.ts";
import { registerAfterEnter } from "./yaml/typing/after-enter.ts";
import type { OwnChanges } from "./yaml/typing/own-changes.ts";

type Options = {
  own: OwnChanges;
  lines: ReturnType<typeof finishesLines>;
  // Home Assistant YAML, with or without a connection.
  recognized: (doc: TextDocument) => Promise<boolean>;
  resolveSource: ResolveSource;
  // Also knows templates without YAML around them.
  resolveTemplate: ResolveSource;
  projects: ConfigurationProjects;
  lookup: (uri: Uri) => Draft | undefined;
  openNew: DraftFiles["openNew"];
};

// What finishes, wraps and rewrites the YAML and templates that somebody types.
// VS Code can ask them in the order they are registered in.
export function registerWritingHelp({
  own,
  lines,
  recognized,
  resolveSource,
  resolveTemplate,
  projects,
  lookup,
  openNew,
}: Options): Disposable[] {
  return [
    registerNewLines(recognized, own),
    lines,
    registerAfterEnter(own, [
      startsLines(recognized, own),
      givesIds(projects, own),
      lines.help,
      closesBlocks(resolveTemplate, own),
    ]),
    registerDashes(recognized, own),
    registerRewrites(recognized),
    registerAnchorEditing(recognized),
    registerEntityFirst(resolveSource),
    registerCardFirst(resolveSource),
    registerTemplateHelp(resolveTemplate),
    registerNamedTemplates(resolveTemplate),
    registerTemplateBlocks(resolveTemplate),
    registerTemplateComments(recognized),
    registerYamlPaste(resolveSource, own),
    registerStepWrapping(resolveSource, lookup, openNew),
    registerRowEditing(resolveSource),
    registerTriggerBranches(resolveSource),
    registerStepReshaping(resolveSource),
    registerCardWrapping(resolveSource),
    registerScriptInputs(resolveSource),
    registerNormalConditions(resolveSource),
  ];
}
