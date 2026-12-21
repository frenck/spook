# Prüfe das Speicherziel

## Entwurf aus der Home Assistant-Seitenleiste

**Automatisches Speichern** behält den Entwurf lokal. **Mit gespeicherter Version vergleichen** zeigt die Änderungen. Mit **Strg+S** (Mac **⌘S**) veröffentlichst du sie in Home Assistant. Beim Speichern in Home Assistant können Kommentare und Formatierung verloren gehen. Unveröffentlichte Änderungen findest du unter **Home Assistant → Lokale Entwürfe**.

## Datei aus dem Explorer

**Speichern und automatisches Speichern** schreiben direkt in die Datei. In einem entfernten Konfigurationsarbeitsbereich änderst du die Datei in deinem Zuhause, in einem verknüpften lokalen Ordner die lokale Kopie.

## Prüfungen vor dem Speichern

In vertrauenswürdigen Arbeitsbereichen sind Validierung und Template-Prüfungen standardmäßig automatisch aktiv. Spook sendet ungespeicherte Änderungen zur Prüfung an dein verbundenes Zuhause. Template-Prüfungen umfassen auch Kommentare im verwalteten Entwurf oder in den unterstützten Automations- und Skriptabschnitten verknüpfter oder entfernter Dateien. Dabei wird nichts gespeichert und keine Aktion ausgeführt.

Für manuelle Prüfungen suche in den Einstellungen nach `@ext:frenck.spook checkOnEdit`. Deaktiviere `spook.validation.checkOnEdit` und `spook.templates.checkOnEdit`.
