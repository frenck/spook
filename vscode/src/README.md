# The source of Spook for VS Code

Spook for VS Code connects an editor to one Home Assistant at a time. It opens the automations, scripts, scenes, dashboards and blueprints of that home as YAML, helps while you type with what the home knows, and saves them back. It helps in the same way with configuration files in a folder that is linked to a home. Those are saved as files. The other half runs in Home Assistant: the Spook integration, which answers over a WebSocket.

## Two hosts

VS Code loads one of two bundles. `build.mjs` makes both.

| Where                                     | Starts in    | Bundle              |
| ----------------------------------------- | ------------ | ------------------- |
| VS Code on a computer, Studio Code Server | `desktop.ts` | `dist/desktop.cjs`  |
| VS Code in a browser                      | `web.ts`     | `dist/extension.js` |

They differ in how to sign in, where to keep that, and how to find a home. Each puts its own way in a `ConnectionHost` (`connection/host.ts`) and hands it to `register` in `extension.ts`. From there on everything is shared, so shared code never imports anything but types from `desktop/` or `web/`, and never uses Node.

On a computer, every request to a home goes through `desktop/pass.ts`: `homeFetch` instead of `fetch`, and `passOptions` for a WebSocket. It knows for which address a client certificate or headers go along, and never follows a redirect with them.

## From the start to the first suggestion

1. VS Code calls `activate`. It makes the `ConnectionHost` and calls `register`.
2. `register` makes the one connection of this window (`connection/controller.ts`) and registers every feature (`editor/documents.ts`). Nothing is asked of a home yet.
3. `connection.start()` decides if there is a home to begin with (`connection/startup.ts`). On a computer, a trusted window with a folder goes back to the home it had, without a question when the sign-in is saved. A folder that belongs to a home asks to connect, unless somebody disconnected there before. Everything else waits for **Connect**.
4. `connection/session.ts` opens the socket. `protocol/client.ts` signs in over it, and settles with the integration what both can do.
5. The controller shows the new home to `connection/screen.ts`, and that tells the editor: `LiveHome.update` in `editor/live-home.ts`. Every feature that keeps something about a home is a `HomeFollower` and hears it there, in one order.
6. You type. VS Code asks the providers that registered for that kind of file. They ask `resolveSource` (`editor/sources.ts`) which text this is and what its home knows, and get a `CompletionSource`.
7. The provider reads what it needs from `HomeData` (`editor/home/home-data.ts`), which asks the home once and remembers the answer for a while. If the text is still the same when the answer is there, you see the suggestion.

No Spook in that home? The status bar says so. Once a person asked and went to Home Assistant to install it, `connection/waiting.ts` looks every few seconds whether it is there, and the connection goes on by itself.

When a home drops out, the same path runs with an `Away` instead of a connection. What was on the screen stays, and says from when it is.

## Where to find what

Tests follow the same paths under `test/`.

| Folder        | What is in it                                                                    |
| ------------- | -------------------------------------------------------------------------------- |
| `connection/` | Which home this window has: connecting, coming back, the status bar, the account |
| `desktop/`    | Signing in, finding and saving homes on a computer, and Studio Code Server       |
| `web/`        | Signing in and saving homes in a browser                                         |
| `protocol/`   | The messages to and from Home Assistant, and what an older Spook cannot do       |
| `editor/`     | Everything about YAML, one folder for each feature                               |
| `pages/`      | The look that every web page in VS Code shares                                   |
| `reviews/`    | When to ask for a review in the Marketplace                                      |

`editor/documents.ts` is the table of contents of the editor. `editor/features/` puts the folders below together in groups, each with its commands.

| In `editor/`                                                     | What it is for                                                        |
| ---------------------------------------------------------------- | --------------------------------------------------------------------- |
| `home/`                                                          | What is read from the connected home, and how long that is remembered |
| `drafts/`, `roundtrip/`, `summary/`                              | Opening, saving, merging, and what a save changes                     |
| `workspace/`                                                     | The files on the screen, the sidebar with them, and their commands    |
| `configuration/`, `configuration-folder/`                        | Configuration files: a linked folder, and the folder of the home      |
| `yaml/`                                                          | Reading, writing and formatting YAML, and what typing does            |
| `completion/`, `hover/`, `validation/`                           | Suggestions, explanations and problems                                |
| `templates/`, `variables/`, `scratchpad/`                        | Templates, what is known inside them, and a place to try one          |
| `automations/`, `scripts/`, `scenes/`, `blueprints/`, `helpers/` | What only one kind of item needs                                      |
| `dashboards/`                                                    | Cards, and the live dashboard next to the YAML                        |
| `targets/`, `target-insertion/`, `actions/`, `icons/`            | Entities, areas, actions and icons: choosing, checking and renaming   |
| `navigation/`, `outline/`, `search/`, `used-by/`                 | Going to a definition, the outline, searching, and who uses what      |
| `explore/`, `watch/`, `esphome/`                                 | Browsing entities, following a few of them, and ESPHome firmware      |
| `dry-run/`, `simulation/`, `run-now/`, `live/`                   | What would happen, making it happen, and how conditions are now       |
| `runs/`, `why/`                                                  | What happened: recorded runs, the debugger, and why an entity changed |
| `diagnostics/`, `logs/`, `operations/`, `cleanup/`               | Repairs and logs, reloading and restarting, and old syntax            |
| `inspection/`                                                    | A selection that follows between the YAML and the page of the home    |
| `copilot/`                                                       | The tools for chat                                                    |
| `answer/`, `practice/`                                           | A page with an answer, and a home to practice with                    |

Requests that start with `spook/editor/` end in Python, in `custom_components/spook/ectoplasms/spook/websocket/editor/`: one module for each command. The others, like `get_states`, are answered by Home Assistant itself.

## Rules this code follows

- **Look again after every `await`.** In the meantime the home can be gone, the text can be different and the tab can be closed. That is what `if (current() !== remote) return;`, `source.current()` and `signal.aborted` are for. They stay, also where the types say that it cannot happen.
- **A home is known by its key, not by where it is.** `home` looks like an address and can be an old one. Send something only to an `Address` (`connection/home.ts`).
- **Registering has an order.** VS Code shows hovers and suggestions by who registered first. Moving a line in `documents.ts` changes the screen.
- **Every text goes through `t()`** (`i18n.ts`), with English as the key. `LOCALIZATION.md` says how a new one gets translated. Text for a web page is escaped with `webview-text.ts`.
- **The log never holds anything private.** `log.ts` has every line and every word that can be in it.
- **A home can have an older Spook.** What needs a newer one goes in `editor/too-old.ts`, and asks with `requireSpook`.
- **Starting costs next to nothing.** Every module is loaded at the start, so it does no work at the top level. `yaml`, `ws`, `multicast-dns` and the list of integrations load at their first use on a computer: `lazy-dependencies.mjs` arranges that, and `test/activation/lazy.test.mjs` checks it.
- **Whatever is registered is also disposed**, through `context.subscriptions` or by the feature that made it.

## Where to begin

Read `extension.ts` from top to bottom, and then `editor/documents.ts`. After that, follow one feature: `editor/features/dry-runs.ts` is a small group with everything in it, a command, something that follows the home and a page.

To follow how an automation is saved, start at `editor/features/saving.ts`. `drafts/save-editor.ts` asks what has to be asked, `drafts/draft.ts` knows which version it started from, and `drafts/api.ts` sends it. In Home Assistant, `websocket/editor/automations/save_automation.py` takes over.
