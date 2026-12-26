import { type Fake, fakeModule } from "../fake-vscode.ts";

const nothing = async () => {};

// All that the desktop entry only passes on.
const around: Record<string, Fake> = {
  "./connection/controller.ts": { ownContract: nothing },
  "./desktop/connections/ui.ts": { connectionUI: {} },
  // No home answers. Really looking for one takes seconds, on a real network.
  "./desktop/diagnosis.ts": {
    async probeWebSocket() {
      throw new Error("nobody there");
    },
  },
  "./desktop/handoff/receiver.ts": { registerHandoff: nothing },
  "./desktop/handoff/studio.ts": { registerStudioHandoff: nothing },
  "./desktop/join.ts": { finishJoins: nothing, offerJoin: nothing },
  "./desktop/mcp-proxy.ts": { desktopMcp: nothing },
  "./desktop/socket.ts": { desktopSocket: nothing },
  "./desktop/terminal/profile.ts": { registerTerminal: nothing },
  "./editor/workspace/clear-pins.ts": { clearHomePins: nothing },
};

// The real desktop entry, without the parts around it. `register` is where it
// hands over its host. `own` are the modules that a test has another idea of.
export async function desktopEntry(
  register: Fake[string],
  own: typeof around = {},
) {
  const modules = { "./extension.ts": { register }, ...around, ...own };
  for (const [name, fake] of Object.entries(modules)) fakeModule(name, fake);

  return import("../../src/desktop.ts");
}
