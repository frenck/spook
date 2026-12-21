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

Druk op **F12** op een include-pad om het bestand te openen, ook offline.
