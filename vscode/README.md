# Spook for Home Assistant

Run **Spook: Open Automation** from the Command Palette in an empty window.
After connecting, search by name or entity ID to open a UI-managed automation as YAML.
The home name in the status bar opens a menu to switch homes, inspect the connection
or disconnect. Each tab stays bound to its original home.

## Editing

- **Save** and **Auto Save** keep a local draft in VS Code SecretStorage.
  Reopen the automation through Spook to recover a draft.
- **Spook: Compare with Saved** shows the current Home Assistant version beside your draft.
- **Spook: Save to Home Assistant** asks for confirmation before validation, writing
  and reloading. A concurrent change blocks the save. Compare the versions before
  reconciling your changes.
- **Spook: Reload from Home Assistant** asks before discarding your draft.

The editor shows a YAML representation of the stored object. Comments and layout
may change after reopening. Automations in hand-written packages are read-only.

## Connecting

Run **Spook: Connect to Home Assistant** to connect without opening a document.
Choose a signed-in home, select a nearby Home Assistant instance or enter
a URL. Desktop discovery queries `_home-assistant._tcp.local` for a few
seconds while the picker is open. If multicast is unavailable, you can
still use saved homes or enter an address.

Sign in as an administrator in your browser. Desktop VS Code receives the
one-time authorization code on a temporary loopback port. Each home URL
has its own refresh token in VS Code SecretStorage. Run **Spook: Sign Out**
and select the home whose session you want to revoke.

Desktop prefers HTTPS and asks before using unencrypted HTTP on a private
IPv4 address or `.local` hostname. Check the address before signing in.
The browser and the desktop extension host must share the same loopback interface. The browser-only extension
still asks for a long-lived token for the current connection and does not save it.

The extension host must be able to reach Home Assistant directly.
**Spook: Disconnect from Home Assistant** closes the current connection
and leaves saved sign-ins available.

## Development

From this directory, use the Node.js version in `../frontend/.nvmrc` and run
`npm ci --ignore-scripts`, `npm test` and `npm run build`. Launch this directory
as an extension development host. For a test release, build the frontends
with `npm run build:release` in `../frontend`, then run
`python3 script/editor_package.py v6.1.1` from the repository root.
Both packages land in `vscode/dist`. Nothing is published.

## Source layout

- `src/extension.ts` registers the shared VS Code commands and status bar.
- `src/desktop.ts` adds OAuth, discovery and saved sessions from `src/desktop/`.
- `src/connection/` manages the selected home and connection lifetime.
- `src/protocol/` authenticates the socket, negotiates compatibility and matches replies.
- `src/automations/` handles the editor API, YAML drafts, virtual files and commands.
