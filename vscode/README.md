# Spook for Home Assistant

Run **Spook: Check Compatibility** from the Command Palette in an empty window.
Enter your Home Assistant address and sign in as an administrator in your
browser. Desktop VS Code receives the one-time authorization code on a
temporary loopback port. It stores one home's refresh token in VS Code
SecretStorage. Run **Spook: Sign Out** to revoke it. Connecting to another
home replaces the previous session.

Use HTTPS or a local loopback address. The browser and the desktop extension
host must share the same loopback interface. The browser-only extension
still asks for a long-lived token for a single check and does not save it.

This development build checks the editor protocol only. It cannot change your
home. The extension host must be able to reach Home Assistant directly.

## Development

From this directory, use the Node.js version in `../frontend/.nvmrc` and run
`npm ci --ignore-scripts`, `npm test` and `npm run build`. Launch this directory
as an extension development host. For a test release, build the frontends
with `npm run build:release` in `../frontend`, then run
`python3 script/editor_package.py v6.1.1` from the repository root.
Both packages land in `vscode/dist`. Nothing is published.
