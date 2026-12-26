# Probeer een lichtactie

Zet de cursor in een stap van een automatisering achter `action:` en druk op **Ctrl+Spatie** om suggesties te krijgen. Een verbonden huis levert zijn eigen acties en entiteiten.

```yaml
actions:
  - action: light.turn_on
    target:
      entity_id: light.hallway
    data:
      brightness_pct: 75
```

Beweeg de muis over **light.turn_on** om te zien wat de actie doet en over **brightness_pct** om het bereik te zien. Vervang de entiteit uit het voorbeeld door een entiteit uit je huis.

Zet de cursor op een include-pad en druk op **F12** om het bestand te openen, ook offline.

## Livecontroles bekijken

Controleer een voorwaarde tijdens het bewerken met gegevens van je huis. Hier is de lichtsterkte in de gang 12 lx, onder de grens van 20 lx.

![Gangautomatisering in VS Code met de actuele lichtsterkte en een vervulde voorwaarde](../../showcase/hallway.png)
