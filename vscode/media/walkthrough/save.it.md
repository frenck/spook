# Verifica la destinazione

## Bozza aperta dalla barra laterale di Home Assistant

Il **salvataggio automatico** conserva una bozza locale. **Confronta con la versione salvata** mostra cosa cambierà. Premi **Ctrl+S** (Mac **⌘S**) per pubblicare su Home Assistant. Quando Home Assistant salva il documento, commenti e formattazione potrebbero andare persi. Trovi le modifiche non pubblicate in **Home Assistant → Bozze locali**.

## File aperto da Esplora risorse

Il **salvataggio manuale o automatico** scrive direttamente nel file. In un’area di lavoro di configurazione remota modifica il file della tua casa. In una cartella locale collegata modifica la copia locale.

## Controlli prima del salvataggio

In un’area di lavoro attendibile, la convalida e i controlli dei modelli sono automatici per impostazione predefinita. Spook invia le modifiche non salvate alla casa connessa per la convalida. I controlli dei modelli includono i commenti nella bozza gestita o nelle sezioni supportate di automazioni e script dei file collegati o remoti. Questi controlli non salvano il lavoro né eseguono azioni.

Per passare ai controlli manuali, cerca `@ext:frenck.spook checkOnEdit` nelle impostazioni. Disattiva `spook.validation.checkOnEdit` e `spook.templates.checkOnEdit`.
