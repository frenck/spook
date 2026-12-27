# Optional Copilot hook for Home Assistant

This example asks the Copilot harness to deny direct `edit` and `create` calls targeting `secrets.yaml`, `secrets.yml` or `.storage` at any depth. It returns an empty decision for other tools and ordinary paths, leaving normal permission checks in place. The script runs locally, reads only the hook event and writes only the decision. It does not read the target file or log arguments.

## Try it offline

From this directory, run `node --test spook-protect.test.cjs`. The tests use synthetic events and need only Node.js 20 or newer. No Copilot login or Home Assistant connection is needed.

## Opt in for one project

1. Review both `spook-protect.json` and `spook-protect.cjs`. Hook commands run automatically. Spook does not install these files.
2. In a trusted Home Assistant repository, copy those two files into `.github/hooks/` at the repository root. Keep their names and leave existing hooks intact. Keep the files uncommitted for personal use.
3. Ensure `node` is on the path where the Copilot harness runs, including on a remote host. The command assumes the repository root as its working directory.
4. Choose the Copilot harness in VS Code and start a fresh session. Check the Hooks list in Agent Customizations. Verify behavior in a disposable project with dummy files before relying on it. Never test with real credentials.
5. To remove the example, delete both copied files and start a new session.

## Scope

This sample expects the camelCase `preToolUse` event and `toolArgs.path`, with arguments supplied as JSON text or an object. It matches normalized path names only. Other input shapes without a path get no decision. Malformed JSON is denied without echoing the input.

This is a reminder for common editing tools. It cannot prevent reads, shell commands, patches, other write tools, symlink access, manual edits or live Home Assistant operations. Tool names and payloads vary by harness. Hooks are in preview and timeouts fall back to normal permissions. Keep credentials out of prompts and use filesystem permissions to control access.

See [VS Code agent hooks](https://code.visualstudio.com/docs/agent-customization/hooks) and the [GitHub Copilot hooks reference](https://docs.github.com/en/copilot/reference/hooks-reference).
