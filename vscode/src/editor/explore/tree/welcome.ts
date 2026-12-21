import { commands, window, workspace, type ExtensionContext } from "vscode";

export function sidebarWelcome(
  context: ExtensionContext,
  disconnected: () => boolean,
  show: () => void,
) {
  const sources = new Set<string>();
  let timer: ReturnType<typeof setTimeout> | undefined;
  context.subscriptions.push(
    commands.registerCommand("spook.showWelcome", show),
    { dispose: () => clearTimeout(timer) },
  );

  function eligible() {
    return (
      disconnected() &&
      !window.tabGroups.all.some((group) =>
        group.tabs.some((tab) => tab.isDirty),
      ) &&
      workspace.getConfiguration("spook.sidebar").get("showWelcome", true)
    );
  }

  return {
    visible(visible: boolean, source = "entities") {
      if (!visible) {
        sources.delete(source);
        if (!sources.size) clearTimeout(timer);
        return;
      }
      if (sources.has(source)) return;
      sources.add(source);
      clearTimeout(timer);
      // Let the workbench restore editors and skip brief sidebar switches.
      timer = setTimeout(() => {
        if (eligible()) show();
      }, 350);
    },
  };
}
