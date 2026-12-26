# Prova un’azione di illuminazione

In un passaggio di un’automazione, posiziona il cursore dopo `action:` e premi **Ctrl+Spazio** per vedere i suggerimenti. La casa connessa fornisce le proprie azioni ed entità.

```yaml
actions:
  - action: light.turn_on
    target:
      entity_id: light.hallway
    data:
      brightness_pct: 75
```

Passa il puntatore su **light.turn_on** per vedere cosa fa l’azione e su **brightness_pct** per vedere l’intervallo di valori. Sostituisci l’entità di esempio con una della tua casa.

Premi **F12** su un percorso di inclusione per aprire il file anche offline.

## Vedi verifiche in tempo reale

Verifica una condizione con i dati della casa mentre modifichi. Il corridoio misura 12 lx, sotto la soglia di 20 lx.

![Automazione corridoio in VS Code con luminosità attuale e condizione soddisfatta](../../showcase/hallway.png)
