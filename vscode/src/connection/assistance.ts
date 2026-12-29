import {
  commands,
  env,
  type ExtensionContext,
  type QuickPickItem,
  type TextDocument,
  Uri,
  window,
  workspace,
} from "vscode";

import { t } from "../i18n.ts";
import { manifestOf } from "../manifest.ts";
import { can, type Capability } from "../protocol/capabilities.ts";
import { mapping, mappings } from "../protocol/values.ts";
import { referral } from "../referral.ts";
import { browserHome } from "./browser.ts";
import { mcpMessage, type McpStatus } from "./mcp/status.ts";
import type { Remote } from "./session.ts";

type EditorState = {
  topics?: string[];
  ownerConnected?: boolean;
  configuration: boolean;
  unpublished: boolean;
  editorTools: ReadonlySet<string>;
};

type Choice = QuickPickItem & {
  action:
    | "context"
    | "agent"
    | "workflows"
    | "skill"
    | "instructions"
    | "tools"
    | "backend"
    | "mcp"
    | "guide"
    | "trust";
};

type Contributes = ReturnType<typeof manifestOf>["contributes"];

// Which home, which file and which settings there were when the list opened.
type Situation = {
  home: Remote | undefined;
  mcp: McpStatus | undefined;
  trusted: boolean;
  doc: TextDocument | undefined;
  ownerConnected: boolean;
  unpublished: boolean;
  yaml: boolean;
  trace: boolean;
  shared: boolean;
  // There are editing instructions for this file.
  instructions: boolean;
  // The topics that fit what the person is looking at.
  topics: ReadonlySet<string>;
  editorTools: ReadonlySet<string>;
  // The tools for this file, the way Copilot refers to them.
  toolNames: string[];
  toolsEnabled: boolean;
};

const workflowLabels = (): Record<string, string> => ({
  "spook-design": t("Design an automation"),
  "spook-review": t("Review Home Assistant YAML"),
  "spook-diagnose": t("Diagnose an automation run"),
  "spook-migrate": t("Plan a migration"),
  "spook-dashboard": t("Build or troubleshoot a dashboard"),
});

const topicLabels = (): Record<string, string> => ({
  "home-assistant": t("Overview"),
  automation: t("Automation"),
  script: t("Script"),
  scene: t("Scene"),
  template: t("Templates"),
  dashboard: t("Dashboard"),
  blueprint: t("Blueprint"),
  packages: t("Packages"),
  draft: t("Draft"),
  remote: t("Remote YAML"),
  trace: t("Recorded run"),
});

const chatDisabled = () =>
  workspace.getConfiguration("chat").get("disableAIFeatures", false);

// This is a snapshot of Spook's contributions, not the chat client's tool
// selection, authentication or approval state. Opening it never starts a chat.
export async function showAssistance(
  context: ExtensionContext,
  current: () => Remote | undefined,
  status: () => Promise<McpStatus>,
  editor: () => EditorState,
) {
  const home = current();
  const trusted = workspace.isTrusted;
  const mcp = trusted && home ? await status() : undefined;
  if (current() !== home || trusted !== workspace.isTrusted) return;

  const { contributes } = manifestOf(context);
  const situation = situationNow(contributes, { home, trusted, mcp }, editor);
  const aiDisabled = chatDisabled();
  const item = await window.showQuickPick(choices(situation), {
    title: "Spook · " + t("AI Assistance…"),
    placeHolder: t("Check availability and permissions in your chat client."),
    matchOnDescription: true,
    matchOnDetail: true,
  });
  if (!item) return;

  try {
    switch (item.action) {
      case "backend":
        if (home) await showAgentTools(home, current);
        return;
      case "context":
        if (
          workspace.isTrusted &&
          window.activeTextEditor?.document === situation.doc &&
          current() === home
        )
          await showAvailability(situation, item);
        return;
      case "guide":
        if (
          !(await env.openExternal(
            Uri.parse(referral("https://spook.boo/agent-skill")),
          ))
        )
          throw new Error();
        return;
      case "agent":
      case "workflows":
      case "skill":
      case "instructions": {
        const file = await fileToPreview(item.action, contributes, situation);
        if (file)
          await commands.executeCommand(
            "markdown.showPreviewToSide",
            Uri.joinPath(context.extensionUri, file.path),
          );
        return;
      }
      case "tools":
        if (workspace.isTrusted)
          await commands.executeCommand(
            "workbench.action.openSettings",
            aiDisabled ? "chat.disableAIFeatures" : "spook.ai.editorTools",
          );
        else await commands.executeCommand("workbench.trust.manage");
        return;
      case "trust":
        await commands.executeCommand("workbench.trust.manage");
        return;
      case "mcp":
        if (!workspace.isTrusted)
          await commands.executeCommand("workbench.trust.manage");
        else if (trusted && current() === home)
          await commands.executeCommand(
            home ? "spook.mcpStatus" : "spook.connect",
          );
    }
  } catch {
    void window.showWarningMessage(t("Could not open this link."));
  }
}

function situationNow(
  { languageModelTools }: Contributes,
  connection: Pick<Situation, "home" | "trusted" | "mcp">,
  editor: () => EditorState,
): Situation {
  const { trusted } = connection;
  const {
    configuration,
    unpublished,
    editorTools,
    topics: found = [],
    ownerConnected = false,
  } = trusted
    ? editor()
    : {
        configuration: false,
        unpublished: false,
        editorTools: new Set<string>(),
      };

  const doc = window.activeTextEditor?.document;
  const scheme = doc?.uri.scheme;
  const template = doc?.languageId === "spook-jinja";
  const yaml = scheme === "spook" || configuration;
  const trace = scheme === "spook-trace";
  const shared = scheme === "spook-config";
  const instructions = yaml || shared || scheme === "spook-saved" || template;

  const topics = new Set(found);
  if (trusted) {
    if (trace) topics.add("trace");
    if (instructions) topics.add("home-assistant");
    if (shared) topics.add("remote");
    if (scheme === "spook") topics.add("draft");
    if (template) topics.add("template");
  }

  function fits(name: string) {
    if (!editorTools.has(name)) return false;
    if (name === "spook_trace") return trace;
    if (trace) return false;
    if (name === "spook_scenario") return yaml && topics.has("automation");
    if (name === "spook_draft_diff") return scheme === "spook";
    if (
      [
        "spook_project",
        "spook_impact",
        "spook_health",
        "spook_resolve_reference",
      ].includes(name)
    )
      return configuration;
    return yaml;
  }

  return {
    ...connection,
    doc,
    ownerConnected,
    unpublished,
    yaml,
    trace,
    shared,
    instructions,
    topics,
    editorTools,
    toolNames: languageModelTools
      .filter(({ name }) => fits(name))
      .map(({ toolReferenceName }) => "#" + toolReferenceName),
    toolsEnabled:
      !chatDisabled() &&
      workspace.getConfiguration("spook.ai").get<boolean>("editorTools", true),
  };
}

const bundled = ({ trusted }: Situation, matches: boolean) =>
  trusted && matches ? t("Matches current context") : t("Bundled");

function choices(situation: Situation) {
  const { home, mcp, trusted, ownerConnected, topics, trace, instructions } =
    situation;
  // In the folder of a home on another computer, VS Code still offers agents,
  // and then Copilot does not find them. So package.json leaves ours out there.
  const folders = workspace.workspaceFolders ?? [];
  const inHomeFolder =
    folders.length > 0 &&
    folders.every(({ uri }) => uri.scheme === "spook-config");
  const items: Choice[] = [];
  if (trusted && (instructions || trace)) {
    const labels = topicLabels();
    items.push({
      action: "context",
      label: "$(inspect) " + t("Current availability"),
      description: ownerConnected ? t("Connected") : t("Disconnected"),
      detail: [...topics]
        .map((topic) => labels[topic])
        .filter(Boolean)
        .join(" · "),
    });
  }
  if (!trusted)
    items.push({
      action: "trust",
      label: "$(shield) " + t("Workspace Trust"),
      detail: t(
        "Trust this workspace before connecting Copilot to Home Assistant.",
      ),
    });

  const guidance = bundled(situation, !!home || instructions || trace);
  if (!inHomeFolder)
    items.push({
      action: "agent",
      label: "$(hubot) Home Assistant by Spook",
      description: guidance,
      detail: t(
        "Copilot can delegate a read-only review. Preview the specialist and its tools.",
      ),
    });
  items.push(
    {
      action: "workflows",
      label: "$(list-ordered) " + t("Guided workflows"),
      description: guidance,
      detail: t(
        "Copilot can choose a workflow automatically. You can also type its slash command.",
      ),
    },
    {
      action: "skill",
      label: "$(book) home-assistant",
      description: guidance,
      detail: t("Preview the agent skill · VS Code 1.109+"),
    },
    {
      action: "instructions",
      label: "$(file-code) " + t("Editing instructions"),
      description: bundled(situation, instructions || trace),
      detail: instructionsDetail(situation),
    },
    {
      action: "tools",
      label: "$(tools) " + t("Editor tools"),
      ...toolsText(situation),
    },
    {
      action: "mcp",
      label: "$(plug) " + t("Copilot and MCP…"),
      description: home?.name ?? t("Disconnected"),
      detail: mcpDetail(trusted, mcp, home?.home),
    },
    {
      action: "guide",
      label: "$(link-external) " + t("Install the skill in another app"),
      description: "spook.boo",
      detail: "Claude Code · Codex · Copilot CLI",
    },
  );
  if (trusted && home)
    items.push({
      action: "backend",
      label: "$(list-unordered) " + t("Spook agent tools"),
      description: home.name,
      detail: t(
        "Inspect tool permissions on this home. MCP and Copilot may offer fewer tools.",
      ),
    });
  return items;
}

function instructionsDetail({ trusted, unpublished, shared }: Situation) {
  if (trusted && unpublished)
    return t("Unpublished draft · Auto Save stays local");
  if (trusted && shared) return t("Auto Save can write directly to your home.");
  return t("Preview the editing instructions · VS Code 1.105+");
}

function toolsText(situation: Situation) {
  const { trusted, editorTools, toolsEnabled, toolNames, yaml, trace } =
    situation;
  if (!trusted)
    return { description: t("Disabled"), detail: t("Workspace Trust") };
  if (!editorTools.size)
    return { description: t("Unavailable"), detail: t("Unavailable") };
  if (!toolsEnabled)
    return { description: t("Disabled"), detail: t("Open Settings") };
  return {
    description: t("Enabled"),
    detail:
      yaml || trace
        ? toolNames.join(" · ") || t("Unavailable")
        : t(
            "Open a Home Assistant configuration file or a managed Spook draft.",
          ),
  };
}

function mcpDetail(
  trusted: boolean,
  mcp: McpStatus | undefined,
  home?: string,
) {
  if (!trusted) return mcpMessage("untrusted");
  return mcp ? mcpMessage(mcp, home) : t("Connect to Home Assistant");
}

async function showAvailability(
  { home, ownerConnected, toolsEnabled, toolNames }: Situation,
  { detail, description }: Choice,
) {
  const offered = (capability: Capability) =>
    ownerConnected && can(home, capability) ? t("Enabled") : t("Unavailable");
  await window.showQuickPick(
    [
      { label: t("Editing instructions"), detail },
      {
        label: t("Editor tools"),
        description:
          toolsEnabled && toolNames.length ? t("Enabled") : t("Disabled"),
      },
      ...(toolsEnabled ? toolNames.map((label) => ({ label })) : []),
      { label: t("Home Assistant"), description },
      { label: t("Validation"), description: offered("editor.validate") },
      { label: t("Templates"), description: offered("template.check") },
      { label: t("Home Assistant Runs"), description: offered("entity.runs") },
      { label: "X-ray", description: offered("xray.browse") },
    ],
    {
      title: t("Current availability"),
      placeHolder: t("Check availability and permissions in your chat client."),
    },
  );
}

function fileToPreview(
  action: "agent" | "workflows" | "skill" | "instructions",
  { chatSkills, chatAgents, chatInstructions }: Contributes,
  situation: Situation,
) {
  const [skill, ...workflows] = chatSkills;
  if (action === "skill") return skill;
  if (action === "agent") return chatAgents[0];

  if (action === "workflows") {
    const labels = workflowLabels();
    return window.showQuickPick(
      workflows.map(({ path }) => {
        const name = path.split("/").at(-2) ?? "";
        return { path, label: "/" + name, description: labels[name] };
      }),
      {
        title: t("Guided workflows"),
        matchOnDescription: true,
        placeHolder: t(
          "Copilot can choose a workflow automatically. You can also type its slash command.",
        ),
      },
    );
  }

  const labels = topicLabels();
  return window.showQuickPick(
    chatInstructions.map(({ path }) => {
      const topic = path.slice(path.lastIndexOf("/") + 1).split(".")[0];
      return {
        path,
        label: labels[topic],
        description: bundled(situation, situation.topics.has(topic)),
      };
    }),
    { title: t("Editing instructions"), matchOnDescription: true },
  );
}

// What a tool can do in the home. Undefined for a kind this Spook does not know.
function reach(kind: unknown) {
  if (kind === "looks") return t("Read only");
  if (kind === "changes") return t("Can modify");
  if (kind === "removes") return t("Can delete");
  return;
}

function agentToolRows(answer: Record<string, unknown>) {
  const off = new Set(
    Array.isArray(answer.groups_off) ? answer.groups_off : [],
  );
  const whyDisabled = ({ on, group, kind }: Record<string, unknown>) => {
    if (on === false) return t("Tool disabled");
    if (off.has(group)) return t("Group disabled");
    if (answer.look_only === true && kind !== "looks")
      return t("Read-only mode");
    return;
  };

  const rows: QuickPickItem[] = [];
  for (const tool of mappings(answer.tools)) {
    const { name, handed_out: enabled } = tool;
    const kind = reach(tool.kind);
    if (
      typeof name !== "string" ||
      !/^spook__[a-z0-9_]{1,100}$/.test(name) ||
      typeof enabled !== "boolean" ||
      !kind
    )
      continue;
    const reason = enabled ? undefined : whyDisabled(tool);
    rows.push({
      label: name,
      description: enabled ? t("Enabled") : t("Disabled"),
      detail: reason ? kind + " · " + reason : kind,
    });
  }
  return rows.sort((a, b) => a.label.localeCompare(b.label));
}

export async function showAgentTools(
  home: Remote,
  current: () => Remote | undefined,
) {
  if (!workspace.isTrusted || current() !== home) return;
  // The admin response also contains private household instructions.
  // Project only bounded tool metadata into this local picker.
  // Without an answer there are no rows, and the message below says why.
  const result = await home.client
    .request<unknown>("spook/agent_tools/list")
    .catch(() => undefined);
  if (!workspace.isTrusted || current() !== home) return;
  const rows = mapping(result) ? agentToolRows(result) : [];
  if (!rows.length) {
    void window.showWarningMessage(
      t(
        "Could not list Spook tools. Check administrator access and the installed version.",
      ),
    );
    return;
  }
  const manage = {
    label: "$(settings-gear) " + t("Manage agent permissions"),
    description: home.name,
  };
  const selected = await window.showQuickPick([...rows, manage], {
    title: t("Spook agent tools") + " · " + home.name,
    placeHolder: t(
      "Inspect tool permissions on this home. MCP and Copilot may offer fewer tools.",
    ),
    matchOnDescription: true,
    matchOnDetail: true,
  });
  if (selected !== manage || !workspace.isTrusted || current() !== home) return;
  const base = await browserHome(home.home);
  if (!base || !workspace.isTrusted || current() !== home) return;
  if (
    !(await env.openExternal(
      Uri.parse(new URL("spook/settings/agents", base).href),
    ))
  )
    throw new Error();
}
