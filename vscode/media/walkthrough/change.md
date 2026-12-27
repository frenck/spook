# Try a light action

In an automation, place the cursor after `action:` in a step and press **Ctrl+Space** to request suggestions. A connected home supplies its own actions and entities.

```yaml
actions:
  - action: light.turn_on
    target:
      entity_id: light.hallway
    data:
      brightness_pct: 75
```

Hover over **light.turn_on** to see what the action does. Hover over **brightness_pct** to see its range. Replace the sample entity with one from your home.

Use **F12** on an include path to open its file, even offline.

## See live checks

Check a condition against your home while you edit. Here the hallway reads 12 lx, below the 20 lx threshold.

![A hallway automation with the current light level and a passing condition in VS Code](../../showcase/hallway.png)
