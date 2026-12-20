# Check the destination

## Draft opened from Home Assistant

**Compare with Saved** shows what would change. **Ctrl+S** (Mac **⌘S**) sends the draft to Home Assistant. Auto Save keeps it local. YAML comments and formatting can disappear when Home Assistant stores the document.

Spook checks YAML syntax locally. **Validate Draft in Home Assistant** sends the parsed configuration, including unsaved values. **Check Templates in Home Assistant** sends the entire YAML draft, including comments, if it contains templates. Neither command saves the draft or runs its actions.

Both automatic checks are off by default. In Settings, search for `@ext:frenck.spook checkOnEdit` to choose which checks to enable.

## File in your configuration folder

**Save** writes to disk. Linking adds editor assistance. It does not turn the file into a managed draft or reload Home Assistant.

## Return to an edit

**Local Drafts** lists changes kept in this workspace. Open one to review it before publishing.
