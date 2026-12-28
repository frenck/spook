---
# GENERATED FILE. Do not edit: the next translation run overwrites it.
# Translated by a machine from documentation/content/blog/home-assistant-vs-code.md.
# Something wrong? Report it, and it is fixed in what the machine works from:
# https://github.com/frenck/spook/issues/new/choose (see documentation/translations/corpus/README.md).
title: Spook para Home Assistant llega a VS Code
description: Edita Home Assistant en VS Code, sin SSH ni Samba. Inicia sesión y abre todos tus archivos, automatizaciones y paneles de control. Nuevo en Spook 6.2, con soporte para GitHub Copilot.
date: 2026-12-28
kind: release
tags: [release]
translate: true
---

**En VS Code:** escribe la dirección de tu casa, inicia sesión y listo. Todos tus archivos, automatizaciones y paneles de control, directamente en tu editor.

**En tus automatizaciones:** nuevas condiciones que conocen el historial, y disparadores y condiciones que conocen el tiempo. ¿Estuvo abierta hoy la puerta de atrás? ¿Va a helar esta noche? Sin plantillas.

## Home Assistant en VS Code {#home-assistant-in-vs-code}

Hay gente que simplemente prefiere un editor a una UI. Si eres de esos, esto es para ti.

**Spook for Home Assistant** es una extensión gratuita para Visual Studio Code. Con ella editas los archivos, automatizaciones, scripts y paneles de control de tu Home Assistant desde VS Code, sin SSH ni Samba.

### Lo mejor: solo tienes que iniciar sesión {#the-best-part-just-sign-in}

Sin SSH. Sin Samba. Sin compartir archivos. Escribe la dirección de tu casa, inicia sesión y ya estás dentro.

Y lo tienes todo:

- **Todos tus archivos.** La carpeta de configuración entera de tu casa, para abrir, editar y buscar. Solo la base de datos, las copias de seguridad y los sitios donde se guardan credenciales siguen cerrados.
- **Tus automatizaciones, scripts y escenas.** También las que hiciste en la UI. Sin desplazarte por un archivo larguísimo: abres cada una por su nombre.
- **Tus paneles de control.** También los que hiciste en la UI, que nunca estuvieron en un archivo que pudieras abrir sin más. Con una vista previa en vivo que cambia mientras escribes, o mientras tu IA trabaja en ellos. O arrastra una tarjeta en la vista previa y mira cómo cambia el YAML delante de tus narices.

Funciona en tu ordenador, en tu navegador y en Studio Code Server.

::screenshot{name="vscode-sidebar" alt="El panel lateral de Home Assistant en VS Code: una casa con sus automatizaciones, scripts, paneles de control y escenas, y debajo sus dispositivos y entidades."}
Todo lo que hiciste en la UI, en una lista.

::

[Instala Spook en VS Code](/vscode-installation)

### Conoce tu casa {#it-knows-your-home}

Escribe el nombre de una luz y Spook completa el resto. Señala un sensor y ves su valor. Junto a una condición, ves si se cumple ahora mismo.

::screenshot{name="vscode-hallway" alt="La automatización Luz del pasillo al detectar movimiento en VS Code. Spook muestra la lectura actual de 12 lx y una marca verde junto a la condición."}
Hay 12 lx en el pasillo. La regla dice menos de 20. Así que esta se cumple.

::

¿Cometes un error? Spook te lo dice antes de que guardes, y casi siempre tiene la solución preparada.

[Más sobre la edición](/vscode-editing) y los [valores en vivo](/vscode-live-values)

### Edita tu panel de control con una vista previa en vivo {#edit-your-dashboard-with-a-live-preview}

A la izquierda el YAML, a la derecha tu panel de verdad: tu tema, tus propias tarjetas, los valores de tu casa.

- **Escribe,** y la vista previa cambia contigo.
- **Deja que lo haga tu IA,** y mira qué hace con tu panel. ¿No te gusta? Deshacer.
- **Arrastra y suelta** una tarjeta en la vista previa, o cámbiala en su propio diálogo. El YAML la sigue, y tus comentarios se quedan donde están.

Nada cambia en tu casa hasta que guardas. Selecciona una luz en la vista previa y solo seleccionas su tarjeta. La luz en sí se queda como está.

::screenshot{name="vscode-live" alt="Un panel de control Pasillo en VS Code: su YAML a la izquierda, el panel de verdad a la derecha. El cursor está en la tarjeta de la luz del pasillo, y esa tarjeta tiene un borde en el panel. En la esquina inferior hay un pequeño fantasma."}

::

[Más sobre los paneles de control](/vscode-dashboards)

### ¿Por qué no se ejecutó mi automatización? {#why-did-my-automation-not-run}

Abre la ejecución de anoche y mira en qué línea se paró. O pregunta qué haría una automatización ahora mismo. Spook te lo dice, paso a paso, y no enciende ni apaga nada.

::screenshot{name="vscode-run" alt="Una ejecución registrada de la automatización Luz del pasillo al detectar movimiento en VS Code. Al lado del YAML: el disparador se activó, la condición del nivel de luz se cumplió, y se llegó a la acción de la luz."}

::

[Más sobre la depuración](/vscode-debugging)

### ¿Prefieres que lo haga la IA? GitHub Copilot ya conoce Home Assistant {#rather-let-ai-do-it-github-copilot-knows-home-assistant-now}

Spook también ayuda con eso. Ya le da a tu agente de IA más de 200 herramientas para hacer su trabajo en tu casa. Esa fue la gran novedad de Spook 6, y funciona con ChatGPT, Claude, Copilot y Grok Bot.

Ahora GitHub Copilot en VS Code lo recibe todo de serie. Instala la extensión, abre una automatización y pregunta:

> ¿Podría esto dejar encendida la luz del pasillo después del amanecer?

Copilot sabe cómo funciona Home Assistant, ve en qué estás trabajando y puede comprobar su propio YAML antes de enseñártelo. ¿Usas el servidor MCP de Home Assistant? Entonces Spook conecta también Copilot con tu casa. Sin copiar ningún token.

::screenshot{name="vscode-assistance" alt="Spook: Asistencia de IA… en VS Code, sobre una automatización. Lista Home Assistant by Spook, los flujos de trabajo guiados, la skill home-assistant, las instrucciones de edición, las herramientas del editor, Copilot y MCP, y la skill para otras apps."}
Todo lo que Copilot recibe de Spook, en una lista.

::

[Más sobre Copilot](/vscode-copilot)

## Condiciones que conocen el historial {#conditions-that-know-history}

Una condición normal mira el ahora mismo. Estas miran atrás. ¿Estuvo abierta hoy la puerta de atrás? Sin plantilla, sin ayudante extra.

::screenshot{name="condition-was" alt="La condición Estuvo seleccionada en el editor de automatización, comprobando si la puerta principal o la puerta de atrás estuvo abierta en la última hora."}
Solo cuando la puerta principal o la puerta de atrás estuvo abierta en la última hora.

::

| Quieres saber...                                   | Usa esto                                                                 |
| -------------------------------------------------- | ------------------------------------------------------------------------ |
| ¿Estuvo abierta hoy la puerta de atrás?            | [Estuvo](/other-features#was)                                            |
| ¿La calefacción funcionó hoy menos de 2 horas?     | [Tiempo en el estado](/other-features#time-spent)                        |
| ¿Cuántas veces se abrió la puerta principal?       | [Cuántas veces](/other-features#how-often)                               |
| ¿Cuándo funcionó por última vez el lavavajillas?   | [Última vez](/other-features#last-time)                                  |
| ¿Hizo hoy más de 25 grados?                        | [Historial de valores](/other-features#value-history)                    |
| ¿He gastado más electricidad que la semana pasada? | [Historial de valores](/other-features#value-history), con Comparado con |

[Más sobre el historial](/other-features#history)

## Disparadores y condiciones que conocen el tiempo {#triggers-and-conditions-that-know-the-weather}

Recoge el toldo antes de que llegue el viento. Envía un mensaje cuando vaya a helar esta noche. Deja apagados los aspersores cuando vaya a llover.

Spook mira la previsión por ti. Hay ocho, cada una como disparador y como condición: lluvia, nieve, tormenta, temperatura, viento, UV, un tramo seco, y una para todo lo demás.

::screenshot{name="trigger-temperature-expected" alt="El disparador Temperatura prevista seleccionado en el editor de automatización, que se activa cuando la previsión de casa tiene una temperatura por debajo de 0 °C esta noche."}
Esta noche va a helar. Es hora de tapar las plantas.

::

**¿Cuándo se puede tender la ropa fuera?** Una acción nueva encuentra el primer tramo que sigue seco el tiempo suficiente, y sin demasiado viento.

::screenshot{name="action-spook-find-weather-window" alt="La herramienta Acciones con Buscar una ventana de buen tiempo 👻 ejecutada para la previsión de casa, las próximas 12 horas, seco durante 3 horas con viento por debajo de 40 km/h, y su respuesta debajo: el inicio y el final del tramo."}

::

[Más sobre el tiempo](/other-features#weather-expected)

## También nuevo {#also-new}

- **Automatizaciones que nunca pueden funcionar.** Algunos pasos se cargan bien, y luego fallan siempre. Ahora Spook los encuentra, en tus automatizaciones, scripts y escenas, y dice qué hay que cambiar.
- **Matter.** Spook ya te decía cuándo un dispositivo Zigbee o Z-Wave está sin conexión. Ahora también lo hace con Matter.
- **Tus propias reparaciones, con Ignorar.** ¿Creas tus propias reparaciones con una automatización? Ahora puedes dejar que la gente las ignore.
- **Más espacio.** En una pantalla grande, el panel de Spook la aprovecha más.
- **Menos trabajo para tu sistema.** Spook hace menos al arrancar, y ya no vuelve a leer los planos que no han cambiado.
- **En más idiomas.** Todo lo nuevo está traducido, en 37 idiomas.

## Consíguelo {#get-it}

**¿Tienes Spook 6?** Actualízalo y listo.

**¿Nuevo con Spook?** [Así se instala](/installation). Lleva unos minutos.

**Para VS Code**, instala también la extensión: busca **Spook for Home Assistant** en las extensiones de VS Code. Inicias sesión como administrador. [Así se hace](/vscode-installation).

Necesitas Home Assistant 2026.12.1 o posterior.

../Frenck
