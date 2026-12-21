import {
  commands,
  env,
  Uri,
  window,
  workspace,
  type ExtensionContext,
  type QuickPickItem,
} from "vscode";
import { t } from "../i18n.ts";
import { browserHome } from "./browser.ts";
import { mapping } from "../protocol/values.ts";
import { referral } from "../referral.ts";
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

function workflowLabels(): Record<string, string> {
  return {
    "spook-design": t("Design an automation"),
    "spook-review": t("Review Home Assistant YAML"),
    "spook-diagnose": t("Diagnose an automation run"),
    "spook-migrate": t("Plan a migration"),
    "spook-dashboard": t("Build or troubleshoot a dashboard"),
  };
}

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
  const {
    configuration,
    unpublished,
    editorTools,
    topics = [],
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
  const yaml = scheme === "spook" || configuration;
  const trace = scheme === "spook-trace";
  const shared = scheme === "spook-config";
  const instructions =
    yaml ||
    shared ||
    scheme === "spook-shared" ||
    scheme === "spook-saved" ||
    doc?.languageId === "spook-jinja";
  const matching = new Set(trusted ? topics : []);
  if (trusted && trace) matching.add("trace");
  if (trusted && instructions) matching.add("home-assistant");
  if (trusted && shared) matching.add("remote");
  if (trusted && scheme === "spook") matching.add("draft");
  if (trusted && doc?.languageId === "spook-jinja") matching.add("template");
  const aiDisabled = workspace
    .getConfiguration("chat")
    .get("disableAIFeatures", false);
  const enabled =
    !aiDisabled &&
    workspace
      .getConfiguration("spook.copilot")
      .get<boolean>("editorTools", true);
  const { contributes } = context.extension.packageJSON;
  const names = contributes.languageModelTools
    .filter(({ name }: { name: string }) => {
      if (!editorTools.has(name)) return false;
      if (name === "spook_trace") return trace;
      if (trace) return false;
      if (name === "spook_scenario") return yaml && matching.has("automation");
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
    })
    .map((tool: { toolReferenceName: string }) => "#" + tool.toolReferenceName);
  const labels: Record<string, string> = {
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
  };
  const items: Choice[] = [];
  if (trusted && (instructions || trace))
    items.push({
      action: "context",
      label: "$(inspect) " + t("Current availability"),
      description: ownerConnected ? t("Connected") : t("Disconnected"),
      detail: [...matching]
        .map((topic) => labels[topic])
        .filter(Boolean)
        .join(" · "),
    });
  if (!trusted)
    items.push({
      action: "trust",
      label: "$(shield) " + t("Workspace Trust"),
      detail: t(
        "Trust this workspace before connecting Copilot to Home Assistant.",
      ),
    });
  const bundled = (matches: boolean) =>
    trusted && matches ? t("Matches current context") : t("Bundled");
  const guidance = bundled(!!home || instructions || trace);
  items.push(
    {
      action: "agent",
      label: "$(hubot) Home Assistant by Spook",
      description: guidance,
      detail: t(
        "Copilot can delegate a read-only review. Preview the specialist and its tools.",
      ),
    },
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
      description: bundled(instructions || trace),
      detail:
        trusted && unpublished
          ? t("Unpublished draft · Auto Save stays local")
          : trusted && shared
            ? t("Auto Save can write directly to your home.")
            : t("Preview the editing instructions · VS Code 1.105+"),
    },
    {
      action: "tools",
      label: "$(tools) " + t("Editor tools"),
      description:
        !editorTools.size && trusted
          ? t("Unavailable")
          : enabled && trusted
            ? t("Enabled")
            : t("Disabled"),
      detail: !trusted
        ? t("Workspace Trust")
        : !editorTools.size
          ? t("Unavailable")
          : !enabled
            ? t("Open Settings")
            : !yaml && !trace
              ? t(
                  "Open a Home Assistant configuration file or a managed Spook draft.",
                )
              : names.join(" · ") || t("Unavailable"),
    },
    {
      action: "mcp",
      label: "$(plug) " + t("Copilot and MCP…"),
      description: home?.name ?? t("Disconnected"),
      detail: !trusted
        ? mcpMessage("untrusted")
        : mcp
          ? mcpMessage(mcp)
          : t("Connect to Home Assistant"),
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
  const item = await window.showQuickPick(items, {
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
      case "context": {
        if (
          !workspace.isTrusted ||
          window.activeTextEditor?.document !== doc ||
          current() !== home
        )
          return;
        const offered = (capability: string) =>
          ownerConnected &&
          home?.client?.result.capabilities.includes(capability)
            ? t("Enabled")
            : t("Unavailable");
        await window.showQuickPick(
          [
            { label: t("Editing instructions"), detail: item.detail },
            {
              label: t("Editor tools"),
              description:
                enabled && names.length ? t("Enabled") : t("Disabled"),
            },
            ...(enabled ? names.map((label: string) => ({ label })) : []),
            { label: t("Home Assistant"), description: item.description },
            { label: t("Validation"), description: offered("editor.validate") },
            { label: t("Templates"), description: offered("template.check") },
            {
              label: t("Home Assistant Runs"),
              description: offered("entity.runs"),
            },
            { label: "X-ray", description: offered("xray.browse") },
          ],
          {
            title: t("Current availability"),
            placeHolder: t(
              "Check availability and permissions in your chat client.",
            ),
          },
        );
        return;
      }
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
        const [skill, ...workflows] = contributes.chatSkills;
        let entry = skill;
        if (item.action === "workflows") {
          const labels = workflowLabels();
          entry = await window.showQuickPick(
            workflows.map(({ path }: { path: string }) => {
              const name = path.split("/").at(-2)!;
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
          if (!entry) return;
        } else if (item.action === "agent") entry = contributes.chatAgents[0];
        else if (item.action === "instructions") {
          entry = await window.showQuickPick(
            contributes.chatInstructions.map(({ path }: { path: string }) => {
              const topic = path.split("/").at(-1)!.split(".")[0];
              return {
                path,
                label: labels[topic],
                description: bundled(matching.has(topic)),
              };
            }),
            { title: t("Editing instructions"), matchOnDescription: true },
          );
          if (!entry) return;
        }
        await commands.executeCommand(
          "markdown.showPreviewToSide",
          Uri.joinPath(context.extensionUri, entry.path),
        );
        return;
      }
      case "tools":
        if (!workspace.isTrusted) {
          await commands.executeCommand("workbench.trust.manage");
          return;
        }
        await commands.executeCommand(
          "workbench.action.openSettings",
          aiDisabled ? "chat.disableAIFeatures" : "spook.copilot.editorTools",
        );
        return;
      case "trust":
        await commands.executeCommand("workbench.trust.manage");
        return;
      case "mcp":
        if (!workspace.isTrusted) {
          await commands.executeCommand("workbench.trust.manage");
        } else if (trusted && current() === home) {
          await commands.executeCommand(
            home ? "spook.mcpStatus" : "spook.connect",
          );
        }
    }
  } catch {
    void window.showWarningMessage(t("Could not open this link."));
  }
}

export async function showAgentTools(
  home: Remote,
  current: () => Remote | undefined,
) {
  if (!workspace.isTrusted || current() !== home) return;
  // The admin response also contains private household instructions.
  // Project only bounded tool metadata into this local picker.
  const result = await home.client
    .request<unknown>("spook/agent_tools/list")
    .catch(() => undefined);
  if (!workspace.isTrusted || current() !== home) return;
  const rows: QuickPickItem[] = [];
  if (mapping(result) && Array.isArray(result.tools)) {
    const groups = new Set(
      Array.isArray(result.groups_off) ? result.groups_off : [],
    );
    for (const tool of result.tools) {
      if (
        !mapping(tool) ||
        typeof tool.name !== "string" ||
        !/^spook__[a-z0-9_]{1,100}$/.test(tool.name) ||
        typeof tool.handed_out !== "boolean"
      )
        continue;
      const kind =
        tool.kind === "looks"
          ? t("Read only")
          : tool.kind === "changes"
            ? t("Can modify")
            : tool.kind === "removes"
              ? t("Can delete")
              : undefined;
      const reason = tool.handed_out
        ? undefined
        : tool.on === false
          ? t("Tool disabled")
          : groups.has(tool.group)
            ? t("Group disabled")
            : result.look_only === true && tool.kind !== "looks"
              ? t("Read-only mode")
              : undefined;
      if (kind)
        rows.push({
          label: tool.name,
          description: tool.handed_out ? t("Enabled") : t("Disabled"),
          detail: reason ? kind + " · " + reason : kind,
        });
    }
  }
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
  const selected = await window.showQuickPick(
    [...rows.sort((a, b) => a.label.localeCompare(b.label)), manage],
    {
      title: t("Spook agent tools") + " · " + home.name,
      placeHolder: t(
        "Inspect tool permissions on this home. MCP and Copilot may offer fewer tools.",
      ),
      matchOnDescription: true,
      matchOnDetail: true,
    },
  );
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
