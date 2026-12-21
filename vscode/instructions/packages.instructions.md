---
name: Home Assistant · Packages and includes
description: Use when organizing Home Assistant configuration, includes or packages.
applyTo: "**/*.yaml,**/*.yml"
---

Follow the include chain from the configuration root and check every owner before changing a shared file. A named directory uses filenames as keys. A list directory takes one item per file. Merged directories take lists or mappings in each file. Check for duplicate keys and preserve the existing split.

For a package, identify where the package name is supplied before adding an integration section. Preserve labeled integration keys. Avoid creating a second copy of an existing definition. Treat unresolved, cyclic or partial indexes as incomplete evidence.
