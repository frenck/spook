# Check the result

Choose checks that can answer the actual question. Stop at the boundary of the requested work. Use available client equivalents when Spook tools are absent.

| Question                    | Useful evidence                                                                                                                  | Limit                                                                                                        |
| --------------------------- | -------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| Does the fragment fit?      | Check YAML shape, indentation, duplicate keys and placement in the parent.                                                       | A generic parser may reject Home Assistant tags or miss schema errors.                                       |
| Will the home accept it?    | Check installed schemas and supported options. Use the configuration check for the files it actually reads.                      | A saved-file check misses unpublished drafts.                                                                |
| Are references valid?       | Resolve targets and actions in the correct home. Use `spook__check_draft` for a supported automation, script, scene or card.     | Inspect invalid fields, unknown references and lint separately. A blueprint instance may expose only inputs. |
| Which path would run?       | Check the trigger and conditions with representative inputs. Use `spook__dry_run` on an automation or script draft when offered. | Report skipped steps, assumptions and unresolved templates. Simulation cannot prove a device responded.      |
| Did the change take effect? | Read back the saved revision, check loaded status and inspect a matching subsequent trace when available.                        | A successful write alone proves only persistence.                                                            |

Send the smallest necessary fragment to an authorized validator. Exclude credentials and unrelated data. Never invent values for unresolved includes or secrets to get a passing result. If validation is unavailable, walk through representative inputs and identify the remaining uncertainty.

## When deployment is requested

Check the target and current revision again. Keep the previous version recoverable. Explain nontrivial effects including interrupted runs. Respect confirmations and review the actual proposed changes before applying them. Use the owning editor or supported save path. A managed save can replace the whole object. Avoid overwriting concurrent edits.

If a write times out, reconcile with the remote copy first. If it saved but failed to load, report both outcomes and assess a restore against the latest revision. Use the narrowest authorized reload. Firing events, changing states and running actions can trigger other automations. Use a real test only within the user's authorization and identify affected devices first.
