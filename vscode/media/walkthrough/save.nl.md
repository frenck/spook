# Controleer waar je opslaat

## Concept uit de zijbalk van Home Assistant

**Automatisch opslaan** bewaart een lokaal concept. **Met opgeslagen versie vergelijken** toont wat er verandert. Druk op **Ctrl+S** (Mac **⌘S**) om naar Home Assistant te publiceren. Als Home Assistant het document opslaat, kunnen opmerkingen en opmaak verdwijnen. Niet-gepubliceerde wijzigingen vind je onder **Home Assistant → Lokale concepten**.

## Bestand uit de Verkenner

**Opslaan en automatisch opslaan** schrijven rechtstreeks naar het bestand. In een werkruimte met een externe configuratie wijzigt dit het bestand op je huis. In een gekoppelde lokale map wijzigt het je lokale kopie.

## Controles voordat je opslaat

In een vertrouwde werkruimte staan automatische validatie en templatecontroles standaard aan. Spook stuurt niet-opgeslagen wijzigingen ter controle naar je verbonden huis. De templatecontroles omvatten ook opmerkingen in het beheerde concept of in de ondersteunde delen voor automatiseringen en scripts van een gekoppeld of extern bestand. Deze controles slaan je werk niet op en voeren geen acties uit.

Wil je handmatig controleren? Zoek in de instellingen naar `@ext:frenck.spook checkOnEdit`. Schakel `spook.validation.checkOnEdit` en `spook.templates.checkOnEdit` uit.
