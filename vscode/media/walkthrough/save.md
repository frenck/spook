# Check the destination

## Draft opened from the Home Assistant sidebar

**Auto Save** keeps a local draft. **Compare with Saved** shows what would change. Press **Ctrl+S** (Mac **⌘S**) to publish to Home Assistant. Comments and formatting can disappear when Home Assistant stores the document. Find unpublished changes in **Home Assistant → Local Drafts**.

## File opened from Explorer

**Save and Auto Save** write directly to the file. In a remote configuration workspace, that changes the file on your home. In a linked local folder, it changes your local copy.

## What gets checked before you save

In a trusted workspace, automatic validation and template checks are on by default. Spook sends unsaved edits to your connected home for validation. Template checks include comments in the managed draft or the eligible automation and script sections of a linked or remote file. These checks do not save your work or run actions.

To switch to manual checks, open Settings and search for `@ext:frenck.spook checkOnEdit`. Turn off `spook.validation.checkOnEdit` and `spook.templates.checkOnEdit`.
