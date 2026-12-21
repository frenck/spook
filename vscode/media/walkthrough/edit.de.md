# Probiere eine Lichtaktion aus

Setze den Cursor in einem Automationsschritt hinter `action:` und drücke **Strg+Leertaste**, um Vorschläge abzurufen. Wenn du verbunden bist, stammen die Aktionen und Entitäten aus deinem Zuhause.

```yaml
actions:
  - action: light.turn_on
    target:
      entity_id: light.hallway
    data:
      brightness_pct: 75
```

Zeige mit der Maus auf **light.turn_on**, um die Funktion der Aktion zu sehen, und auf **brightness_pct** für den Wertebereich. Ersetze die Beispielentität durch eine aus deinem Zuhause.

Drücke auf einem Include-Pfad **F12**, um die Datei auch offline zu öffnen.
