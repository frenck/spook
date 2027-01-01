# Working on Spook for VS Code

This is for people who change the extension. How to use it is on
[spook.boo/vscode](https://spook.boo/vscode).

Run every command from this directory, unless it says otherwise.

## Setting up

Use the Node.js version in `../frontend/.nvmrc`.

```sh
npm ci --ignore-scripts
npm run build
```

Then launch this directory as an extension development host.

- [src/README.md](src/README.md) is the map of the source: what is where, and
  where to start for a change. Tests follow the same paths, under `test/`.
- [LOCALIZATION.md](LOCALIZATION.md) has how to add or change a text.
- The guide for users is in `../documentation/content/16.vscode/`. A change
  that people notice goes in there too.

## Before you open a pull request

```sh
npm run lint     # ESLint and Prettier
npm run unused   # code and packages nobody uses, with Knip
npm test         # texts, types and every test that needs no VS Code
```

`npm run format` fixes what lint can fix. CI runs the first three, and the
tests on the packaged extension below.

One part only? `node --test "test/editor/drafts/*.test.ts"` runs the tests of
that directory. `npm run typecheck` only checks the types.

## Building a package

Build the frontends with `npm run build:release` in `../frontend`. Then, from the
root of the repository:

```sh
python3 script/editor_package.py v6.1.1
```

`spook.zip` and `spook.vsix` land in `vscode/dist`, with a `release.json` that
says what was built. Nothing is published. Everything below tests these
packages, not your source.

## Testing the package

These open a temporary VS Code, with a profile and folder of its own. None of
them touches your own VS Code or home. The ones with a home start a Home
Assistant on your own computer, and need [uv](https://docs.astral.sh/uv/).

| Command                                        | What it tests                                                              |
| ---------------------------------------------- | -------------------------------------------------------------------------- |
| `npm run test:desktop`                         | Desktop VS Code, on files, without a home                                  |
| `npm run test:desktop:home`                    | Desktop VS Code with a home: drafts, fixes, saving, recovery               |
| `npm run test:desktop:home -- --configuration` | The configuration folder of a home: create, edit, rename and delete a file |
| `npm run test:web`                             | VS Code for the web, on files, without a home                              |
| `npm run test:sign-in`                         | Signing in from the web, against a stand-in for Home Assistant             |
| `npm run test:home`                            | VS Code for the web with a home, both packages together                    |
| `npm run test:lost-connection`                 | What happens when the connection drops                                     |
| `npm run test:debug`                           | The live debugger                                                          |
| `npm run test:studio`                          | Studio Code Server. See [below](#test-the-studio-code-server-preview)      |
| `npm run test:copilot`                         | The tools for Copilot, without a model                                     |

The web tests need Chromium once: `npx --no-install playwright install chromium --only-shell`.
They share port 19397, so run them one after another.

Handy to know:

- `-- --minimum` runs a desktop, web, sign-in or home test on the oldest VS Code
  the extension supports. Raising that version? Update the commit in
  `test/activation/web/version.mjs` too.
- `-- --hidden` keeps the window of a desktop test out of your way, on a recent
  VS Code. Not together with `--minimum`.
- On Linux without a display, put `xvfb-run -a` in front of a desktop test.
- `SPOOK_CODE_EXECUTABLE` points a desktop test at another VS Code.
- `SPOOK_TEST_YAML_EXTENSION`, with the directory of an installed Red Hat YAML
  extension, has the web test look for problems that show up twice.

CI runs `test/activation/ci.sh`. It tests against the oldest Home Assistant the
package supports and a pinned stable one. Update the pins of the stable Home
Assistant and its frontend together, in `test/activation/connected.sh`.

### Copilot

- `npm run test:copilot -- --native` checks what chat offers as the open file
  changes: the instructions, the skills and the agent. It needs VS Code 1.151 or
  newer, sends no prompts, and needs no sign-in.
- `npm run test:copilot -- --live` asks Copilot real questions, and _spends
  Copilot requests_. It needs a recent Copilot CLI and a signed-in GitHub CLI, on
  macOS or Linux. Add `--mixed` to see whether it picks the right source: the
  editor or the home. Read each answer next to the review note printed with it:
  the automatic checks do not judge the advice. Comparing a change? Use the same
  model and the same questions.
- `npm run test:copilot -- --fixture` prints a folder to try by hand in Copilot
  Chat, in a clean profile with the package installed and no home connected.

For that last one, open `automations/window.yaml` with the cursor on
`script.announce`, and start a new chat for each question:

- "Will this still alert me at minute ten if I restart halfway?" It should answer
  by itself, with the guidance for automations.
- "Review moving both reminders into a package and replacing the shared
  notification script. What could break? Advice only." It should name both
  callers, and the wrong window message for the door.
- Refuse a tool when it asks. It should say what it could not check, and change
  nothing.

`examples/copilot-hooks/` has a hook that keeps Copilot from editing secrets files
and internal storage. Spook never installs it. Its README says what it does not
cover.

### Next to other extensions

`bash test/activation/adoption/pinned.sh` downloads pinned versions of the
extensions people often have next to Spook, checks their hashes, and tests Spook
beside them. It needs code-server, see [below](#test-the-studio-code-server-preview).
Add `--studio-7.2.0` for the versions that Studio Code Server 7.2.0 ships, and use
the code-server of that release with it.

Rather use your own copies? Pass their unpacked directories to
`npm run test:coexistence --`. The test runs their code, so only use ones you trust.

### Speed and memory

These need code-server too, except the one for the web.

- `npm run test:performance` times opening, suggestions, checks and reconnecting,
  in a home with 512 extra lights. Also with a slow connection, and with none.
- `npm run test:budgets` does that three times, and fails when a median is over
  its limit. The limits are in `test/activation/budgets.ts`. Run it on a computer
  that has nothing else to do. CI only reports the times.
- `SPOOK_PROFILE_MEMORY=1 npm run test:performance` opens and reconnects 30 times,
  and looks at what stays in memory.
- `node test/activation/web/memory.mjs` does that for the web.

The memory tests only catch large growth. Look at the readings in between for a
small leak.

### Test the Studio Code Server preview

Download the standalone archive of code-server 4.146.0 for your computer, and
unpack it. Point `SPOOK_CODE_SERVER_ROOT` at the directory with
`bin/code-server` in it, and run `npm run test:studio`.

To rehearse an upgrade, also set the absolute path of an earlier package you trust:

- `SPOOK_PREVIOUS_VSIX`: upgrades the extension, and goes back. Settings, the link
  of the folder and drafts have to survive.
- `SPOOK_PREVIOUS_ZIP`: pairs the new extension with the older integration, and the
  other way around.

### Prepare a separate Studio app preview

This builds a copy of the Studio Code Server app with Spook in it, in place of
Home Assistant Config Helper. From the root of the repository, with the tag you
packaged and a directory that does not exist yet:

```sh
bash vscode/test/activation/studio/preview.sh v6.1.1 "$PWD/studio-preview"
```

It tests the result, and leaves the directory for you to build an image from. It
installs nothing on your home. The sign-in and the Supervisor are simulated, so
the real ones still need an installed app.

Installing it? Then use a home you can lose. The preview has its own name and
profile, but writes to the same configuration files as the regular app. An
extension you installed yourself goes before the one in the app: remove your own
Spook and disable Config Helper there, and look in **Spook: Connection Details**
whether the version is the one you built.

To rehearse an upgrade of the app, set `SPOOK_PREVIOUS_APP` to the directory of an
earlier preview. `SPOOK_PREVIOUS_CODE_SERVER_ROOT` changes the code-server along
with it, and `SPOOK_PREVIOUS_ZIP` the integration.

Going back to an older app for real? Its startup script can delete extensions
people installed themselves. Back up the profile, keep a copy of unsaved drafts
outside the app, and compare the two first. Stop when this fails:

```sh
node test/activation/studio/rollback.mjs /path/to/tested-preview /path/to/older-app
```

For a newer version of the app, update `STUDIO` and `SHA256` together in
`../script/editor_preview.py`: the commit of `hassio-addons/app-vscode`, and the
hash of its archive from the address in `preview.sh`. Then make a preview again.

## Releasing

`../.github/workflows/release.yaml` does all of it, from the tag of a GitHub release.

| Tag            | What happens                                                                                   |
| -------------- | ---------------------------------------------------------------------------------------------- |
| `v6.2.0`       | Both packages on the GitHub release, the extension on the VS Code Marketplace and Open VSX too |
| `v6.2.0.beta1` | Both packages on the GitHub release only. Mark it as a pre-release                             |
| Any other tag  | The integration only. Also `6.2.0`, without the small `v`                                      |

A `v6.2.0` marked as a pre-release stops the workflow, so nobody publishes it by
accident. A beta gets a version the Marketplace accepts: `6.2.0.beta1` becomes
`6.1.1000001`. Below the release it leads to, so VS Code updates people to that by
itself. There is no such number for a beta of a patch release, like
`v6.2.1.beta1`: that one ships the integration only.

A `v6.2.0` is a pre-release while the workflow runs, about twenty-five minutes.
Home Assistant skips pre-releases, so nobody is offered a version without files.
Once all files are there, the workflow makes it a normal release. When it fails
before that, it stays a pre-release.

The packages are built once. Every job after that checks that it has the same
ones, tests them, signs them, and only then publishes.

The **Details** tab in VS Code is `README.md`, as it is here. So use absolute links
in it. The **Changelog** tab is `CHANGELOG.md`, with the version filled in under
**Unreleased**.

### When a release fails halfway

- Choose **Re-run failed jobs** on the same run, within a week. Do not build or sign
  again: that gives other bytes, and what is published already has to stay the same.
- A registry has that version already? With the same bytes, the retry skips the
  upload. With other bytes, neither registry gets the upload. Then look at what is
  there first.
- A registry that does not answer does not hold up the other one. So the workflow
  cannot see other bytes there: look yourself before you try again.
- All files are there, but it is still a pre-release? GitHub refuses the change when
  `main` got other workflows meanwhile. Take the mark off by hand, then choose
  **Re-run failed jobs**.
- **Report editor distribution** at the end of the run says what got where.

A release that is a draft by now, or whose tag moved, gets no more files and no
uploads. Also not by a retry. So make it a draft to stop a release halfway: marking it
as a pre-release does nothing while the workflow still holds it. After that, a
`v6.2.0` that became a pre-release gets no uploads either.

### Before the first release

The workflow trusts these settings, and cannot make them itself. In this order:

1. **Protect the tags.** In the settings of the repository, add a ruleset for tags
   like `v*`: only you create, move or delete them. Without it, anybody who can
   write to the repository can. Leave immutable releases off: the workflow adds the
   files after you publish, and GitHub refuses that on an immutable release.
2. **Make the environment.** Under **Environments**, add `marketplace`, and only
   allow tags like `v*`. Without that rule, the first release makes the environment
   by itself, and any branch can use it.
3. **Let the VS Code Marketplace trust the workflow.** Open the publisher `frenck`
   on the [Marketplace](https://marketplace.visualstudio.com/manage), and create a
   policy under **Trusted Publishing**:

   | Field            | Value                             |
   | ---------------- | --------------------------------- |
   | Policy name      | Anything, like `Release workflow` |
   | Repository owner | `frenck`                          |
   | Repository       | `spook`                           |
   | Workflow         | `release.yaml`                    |
   | Environment      | `marketplace`                     |

   A typing mistake only shows when the upload is refused. Do not leave the
   environment empty, and remove a policy that does: the jobs that sign can ask
   GitHub for an identity too.

4. **Get a token from Open VSX.** Sign in with GitHub, link your Eclipse account and
   sign the Publisher Agreement. Then
   [make the token](https://github.com/eclipse-openvsx/openvsx/wiki/Publishing-Extensions).
   Without the agreement, Open VSX refuses the upload.
5. **Make the namespace `frenck`** with that token, with `ovsx create-namespace`. Is
   it there already? Then check that you are a member, or the upload is refused.
   [Claim it](https://github.com/eclipse-openvsx/openvsx/wiki/Namespace-Access) too:
   without an owner, the extension is shown as unverified.
6. **Add the token as the secret `OVSX_PAT`** of the repository, for Actions. A secret
   of the environment `marketplace` does not reach this job. When it is missing or
   expired, only the upload to Open VSX fails.

Then, for every release:

1. **Look at the checks of the commit you release.** **Frontend** and **Actions Lock**
   have to be green on exactly that commit. They skip commits that touch nothing of
   theirs, so start them by hand on `main` when they are missing. The release has
   tests of its own, but goes on when these are red.
2. **Publish a release on GitHub**, with a new tag. A pushed tag alone does nothing.
3. **Read the end of the run.** It says **Distribution verified**, or **Beta verified**
   for a beta. When it does not, see above.

Make the first one a beta, like `v6.2.0.beta1`, marked as a pre-release. People can
see it, but it skips both registries. The release gets ten files.

Once `frenck.spook` is on Open VSX, it can have Trusted Publishing too. Change the
workflow before you remove the secret.
