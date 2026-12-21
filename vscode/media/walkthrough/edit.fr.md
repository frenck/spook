# Essayez une action d’éclairage

Dans une étape d’automatisation, placez le curseur après `action:` et appuyez sur **Ctrl+Espace** pour obtenir des suggestions. Une maison connectée fournit ses propres actions et entités.

```yaml
actions:
  - action: light.turn_on
    target:
      entity_id: light.hallway
    data:
      brightness_pct: 75
```

Survolez **light.turn_on** pour découvrir le rôle de l’action, puis **brightness_pct** pour voir la plage de valeurs. Remplacez l’entité de l’exemple par une entité de votre maison.

Appuyez sur **F12** sur un chemin d’inclusion pour ouvrir le fichier, même hors connexion.
