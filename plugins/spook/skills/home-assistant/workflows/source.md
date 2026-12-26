# Find the source

Resolve the smallest unit that owns the requested change. In a workspace with several homes, match the project, connected instance and object identity before mixing their data. If ambiguous, work offline until the target is clear.

## Follow the configuration

Start at the relevant key in `configuration.yaml` or the supplied fragment. Follow includes and package declarations to the actual definition. Keep tags, anchors, comments, ordering and unrelated entries. Never expand `!secret` or read `secrets.yaml` to validate a reference.

| Parent                                       | Shape to preserve in the included file          |
| -------------------------------------------- | ----------------------------------------------- |
| `automation: !include automations.yaml`      | List of automations, each beginning with a dash |
| `script: !include scripts.yaml`              | Mapping keyed by script ID                      |
| `automation: !include_dir_list rules/`       | One automation mapping per file                 |
| `automation: !include_dir_merge_list rules/` | List per file, even for one automation          |
| A package                                    | Integration keys within the package             |

A full automation editor takes one mapping. Keep an existing file's automation ID stable. A script's YAML key, entity ID and display name can differ. Match by stable identity and confirm with content. Search other included files before assuming an object is missing.

## Choose one writer

A UI-managed object may also appear in a file. Use the supported editor or API for managed changes. Respect an explicit source-controlled file workflow and avoid concurrent writes through both paths. Never edit internal `.storage` records. For UI-only integrations use the supported configuration flow.

Read the newest available buffer before disk. If it differs from saved content, retain the user's changes and check the revision again before applying a patch. When a shared file can publish on Auto Save, use a proposed diff for draft-only requests. If only a snippet is available, return the fragment in the caller's shape and say where it belongs.
