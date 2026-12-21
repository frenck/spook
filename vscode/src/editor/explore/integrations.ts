import { compareText, t } from "../../i18n.ts";
import {
  commands,
  env,
  type ExtensionContext,
  Uri,
  window,
  workspace,
} from "vscode";
import { browserHome } from "../../connection/browser.ts";
import type { Remote } from "../../connection/session.ts";
import { domainName, type DomainTitles } from "../home/domain-names.ts";
import { translations } from "../home/translations.ts";
import { display } from "./inspection/attributes.ts";

function loaded(components: unknown, titles: DomainTitles) {
  if (!Array.isArray(components)) return [];
  const domains = new Set<string>();
  const platforms = new Map<string, Set<string>>();
  // get_config includes both integration domains and platform names such
  // as hue.light. A platform alone does not establish a loaded integration.
  for (const component of components) {
    if (
      typeof component !== "string" ||
      !/^[a-z0-9_]{1,64}(?:\.[a-z0-9_]{1,64})?$/.test(component)
    )
      continue;
    const [domain, platform] = component.split(".");
    if (!platform) {
      domains.add(domain);
      continue;
    }
    const names = platforms.get(domain) ?? new Set<string>();
    names.add(platform);
    platforms.set(domain, names);
  }
  return [...domains]
    .map((domain) => {
      const names = [...(platforms.get(domain) ?? [])].sort();
      return {
        label: display(domainName(domain, titles)) || domain,
        description: domain,
        detail: names.length
          ? t("Loaded platforms · {0}", names.join(", "))
          : undefined,
      };
    })
    .sort(
      (a, b) =>
        compareText(a.label, b.label) ||
        compareText(a.description, b.description),
    );
}

export function registerIntegrations(
  context: ExtensionContext,
  current: () => Remote | undefined,
) {
  context.subscriptions.push(
    commands.registerCommand("spook.browseIntegrations", async () => {
      const remote = current();
      if (!remote || !workspace.isTrusted) return;
      const valid = () => current() === remote && workspace.isTrusted;
      const { client } = remote;
      const [config, titles] = await Promise.all([
        client
          .request<{ components?: unknown }>("get_config")
          .catch(() => undefined),
        translations(client, env.language, "title")(),
      ]);
      if (!valid()) return;
      if (!Array.isArray(config?.components)) {
        void window.showWarningMessage(
          t("Could not read the loaded components from Home Assistant."),
        );
        return;
      }
      const items = loaded(config.components, titles);
      if (!items.length) {
        void window.showInformationMessage(
          t("Home Assistant reported no loaded integration domains."),
        );
        return;
      }
      const selected = await window.showQuickPick(items, {
        title: t("Loaded components") + " · " + display(remote.name),
        placeHolder: t(
          "Search name or domain. Enter opens Integrations. Some components have no configuration entries.",
        ),
        matchOnDescription: true,
        matchOnDetail: true,
      });
      if (!selected || !valid()) return;
      // A component may be provided by YAML or by Home Assistant itself.
      // Its presence does not establish an individual settings page.
      try {
        const base = await browserHome(remote.home);
        if (!base || !valid()) return;
        const url = new URL("config/integrations", base);
        if (url.hostname.endsWith(".invalid")) return;
        if (await env.openExternal(Uri.parse(url.href))) return;
      } catch {
        // Avoid exposing a browser address or transport error.
      }
      if (valid())
        void window.showWarningMessage(
          t(
            "Could not open Integrations. Check the Home Assistant browser address.",
          ),
        );
    }),
  );
}
