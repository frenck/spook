# Comprueba el destino

## Borrador abierto desde la barra lateral de Home Assistant

El **guardado automático** conserva un borrador local. **Comparar con versión guardada** muestra qué cambiaría. Pulsa **Ctrl+S** (Mac **⌘S**) para publicar en Home Assistant. Los comentarios y el formato pueden perderse cuando Home Assistant guarda el documento. Encontrarás los cambios sin publicar en **Home Assistant → Borradores locales**.

## Archivo abierto desde el Explorador

**Guardar y el guardado automático** escriben directamente en el archivo. En la carpeta de configuración de tu casa, se modifica el archivo de tu casa. En una carpeta local vinculada, se modifica tu copia local.

## Qué se comprueba antes de guardar

En espacios de trabajo de confianza, la validación y la comprobación de plantillas son automáticas por defecto. Spook envía los cambios sin guardar a tu casa conectada para validarlos. La comprobación de plantillas incluye los comentarios del borrador gestionado o de las secciones compatibles de automatizaciones y scripts de archivos vinculados o remotos. Estas comprobaciones no guardan tu trabajo ni ejecutan acciones.

Para pasar a comprobaciones manuales, abre los ajustes y desactiva `spook.checks.askHome`.
