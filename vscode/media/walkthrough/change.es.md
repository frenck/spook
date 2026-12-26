# Prueba una acción de iluminación

En un paso de una automatización, coloca el cursor después de `action:` y pulsa **Ctrl+Espacio** para ver sugerencias. Una casa conectada aporta sus propias acciones y entidades.

```yaml
actions:
  - action: light.turn_on
    target:
      entity_id: light.hallway
    data:
      brightness_pct: 75
```

Pasa el cursor por **light.turn_on** para ver qué hace la acción y por **brightness_pct** para ver su intervalo. Sustituye la entidad del ejemplo por una de tu casa.

Pulsa **F12** en una ruta de inclusión para abrir el archivo, incluso sin conexión.

## Ver comprobaciones en vivo

Comprueba una condición con datos de tu hogar al editar. El pasillo marca 12 lx, por debajo del umbral de 20 lx.

![Automatización del pasillo en VS Code con iluminancia actual y condición cumplida](../../showcase/hallway.png)
