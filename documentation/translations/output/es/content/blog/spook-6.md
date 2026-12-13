---
# GENERATED FILE. Do not edit: the next translation run overwrites it.
# Translated by a machine from documentation/content/blog/spook-6.md.
# Something wrong? Report it, and it is fixed in what the machine works from:
# https://github.com/frenck/spook/issues/new/choose (see documentation/translations/corpus/README.md).
title: Spook llega a la UI & AI
description: Ya está aquí Spook 6, la caja de herramientas gratuita para Home Assistant.
date: 2026-12-13
kind: release
tags: [release]
translate: true
image: /images/blog/spook-6.png
imageAlt: 'El panel lateral de Home Assistant, con Spook seleccionado. Al lado, un gran fantasma cian con los brazos en alto, riéndose: "¡Bu! Ahora vivo aquí." Debajo: Spook 6 ya está aquí. Ahora en tu UI & AI.'
---

**En la UI:** mira qué pasa en tu casa, arregla lo que va mal y pon tarjetas nuevas en tu panel de control.

**En tu IA:** pregúntale a ChatGPT, Claude, Copilot o Grok Bot. ¿Por qué se encendió esa luz? ¿Qué está roto? ¿Puedes arreglarlo? Con Spook, sí puede.

## Spook en tu UI {#spook-in-your-ui}

### ¿Está bien mi casa? {#is-my-home-okay}

Selecciona **Spook** en el panel lateral y verás un solo número. Un 100 significa que todas las comprobaciones que cuentan están bien.

::screenshot{name="panel-hero-ring" alt="La parte de arriba del panel de Spook: el fantasma en un anillo que está casi lleno, y las palabras Estoy un 87 por ciento contento con tu casa."}
Un 87 está bastante bien. Quedan algunas cosas por arreglar.

::

Spook puede comprobar más de 120 cosas. Si tus automatizaciones usan algo que ya no existe. Si tienes una copia de seguridad. Si una batería está a punto de agotarse. Cuantas más cosas van mal, más baja el número y más triste se pone el fantasma.

Debajo del número te dice qué arreglar primero, con un botón que te lleva hasta allí.

::screenshot{name="panel-happiness-cheer" alt="Lo que más me animaría: todavía no hay copias de seguridad automáticas, 12 más para mi número, con un botón que abre las copias de seguridad."}
¿Aún no tienes copia de seguridad? Aquí es lo que más cuenta: arréglalo y recuperas 12 puntos.

::

[Más sobre el número](/happiness)

### ¿Demasiado? Dile a Spook que cierre el pico {#too-much-tell-spook-to-shut-up}

Muchos lo habéis pedido. Ahora decides tú qué mira Spook y qué deja en paz.

**¿Una comprobación te da igual?** Desactívala. Una por una, o un grupo entero de golpe.

::screenshot{name="panel-guide-checks" alt="Las comprobaciones en el panel de Spook, por grupos, como Alertas y Automatizaciones. Cada comprobación tiene un interruptor, y cada grupo un botón para desactivarlas todas."}

::

**¿Quieres hacer una excepción?** Por ejemplo, con esa automatización de las luces de Navidad. Dile a Spook que la omita y la deja en paz. También funciona con un dispositivo, un panel de control o una habitación entera.

::screenshot{name="panel-guide-skips" alt="Lo que omito, en los ajustes del panel de Spook: en la lista están el despacho, la rutina de la mañana y el panel de control de las cámaras. Cada uno tiene un botón para quitarlo de la lista."}

::

[Más sobre las comprobaciones](/panel#checks) y [lo que Spook omite](/panel#what-i-skip)

### X-ray: mira a través de las paredes de tu casa {#x-ray-look-right-through-your-home}

Mira qué pasa en cada habitación. Qué no tiene conexión, qué batería está casi agotada, qué gasta electricidad y cómo está conectado todo.

::screenshot{name="panel-xray" alt="X-ray: una casa de tres plantas, un cuadrado por cada dispositivo en cada habitación, y el jardín debajo de la casa. Al lado, los recuentos de la casa y lo que merece un vistazo."}
Cada cuadrado es un dispositivo. Si está tachado, no tiene conexión, y si está medio lleno, le queda poca batería.

::

**¿Algo no funciona?** Mira qué es y en qué habitación está.

::screenshot{name="panel-xray-problems" alt="X-ray con la lente Problemas. El dormitorio muestra dos dispositivos no accesibles, el climatizador del baño tiene la batería al 11 por ciento, y el pasillo muestra la cerradura de la puerta de entrada al 8 por ciento."}

::

**¿Adónde se va tanta electricidad?** Mira qué habitación gasta más ahora mismo.

::screenshot{name="panel-xray-energy-now" alt="X-ray con la lente Energía: cuánta potencia usa cada habitación ahora mismo, y al lado de la casa el total, 3.38 kilovatios, y lo que más gasta."}

::

**¿Un dispositivo que se desconecta cada dos por tres?** Mira cómo está conectado y dónde es débil la señal.

::screenshot{name="panel-xray-connections" alt="X-ray con la lente Conexiones: toda la casa con un icono por cada dispositivo, y líneas de colores entre ellos para Zigbee, Z-Wave, Wi-Fi y cable."}
El naranja es Zigbee, el azul es Z-Wave y el verde es cable.

::

**¿Vas a cambiar una lámpara?** Mira qué automatizaciones, scripts y paneles de control la usan, antes de tirarla.

[Más sobre X-ray](/xray)

### Tarjetas nuevas para tu panel de control {#new-cards-for-your-dashboard}

Las tarjetas vienen con Spook. No hay que instalar nada más: añade una tarjeta a tu panel de control y ahí están, en la lista.

#### Más botones en tus mosaicos {#more-buttons-on-your-tiles}

Un mosaico es la tarjeta pequeña de un solo dispositivo. Spook le añade controles, para que no tengas que abrir nada.

**Atenúa una habitación entera.** Un solo control deslizante para todas las luces encendidas. Las que están apagadas siguen apagadas.

::screenshot{name="area-dimmer-feature" alt="Una tarjeta de área del salón y el mosaico de una lámpara, cada uno con un control deslizante de brillo debajo."}
[Atenuador de área](/area-dimmer)

::

::div{class="grid gap-x-6 md:grid-cols-2"}

:::div

**Añade tus propios botones.** Aquí, la cerradura de una puerta con las luces al lado.

::::screenshot{name="action-buttons-feature" alt="El mosaico de una cerradura con tres botones debajo: la lámpara de pie, la tira de luz y la noche de cine."}
[Botones de acción](/action-buttons)

::::

:::

:::div

**Escribe algo y envíalo** a una lista de tareas pendientes, a un móvil o a un asistente de voz.

::::screenshot{name="text-send-feature" alt="El mosaico de una lista de la compra con un cuadro de texto y un botón de enviar debajo. En el cuadro pone Leche."}
[Enviar texto](/text-send)

::::

:::

:::div

**Dale un minuto más a un temporizador.** Al té todavía le falta.

::::screenshot{name="timer-adjust-feature" alt="Los mosaicos de dos temporizadores de cocina. El del té está en marcha, con botones para quitar o añadir minutos. El de la pasta está en pausa, y sus botones están en gris."}
[Ajustar el temporizador](/timer-adjust)

::::

:::

:::div

**Pausa una automatización durante una hora.** Luego se vuelve a activar sola.

::::screenshot{name="automation-actions-feature" alt="Dos mosaicos de automatizaciones: uno de una activada, con botones para ejecutarla y para posponerla un rato, y otro de una pospuesta que dice cuándo vuelve."}
[Acciones de automatización](/automation-actions)

::::

:::

:::div

**Pon tu despertador** en el propio panel de control.

::::screenshot{name="time-set-feature" alt="Tres mosaicos para una alarma, la hora de levantarse y una salida, cada uno con la hora en un campo debajo y un botón para guardarla."}
[Ajustar la hora](/time-set)

::::

:::

:::div

**Mira cuántas luces hay encendidas.** Selecciona la insignia para ver cuáles son.

::::screenshot{name="count-badge" alt="La insignia de recuento para las luces encendidas, con la lista de las tres luces abierta debajo."}
[Insignia de recuento](/count-badge)

::::

:::

::

#### Tarjetas que solo salen cuando hacen falta {#cards-that-only-show-up-when-you-need-them}

Una batería se está agotando, o un dispositivo lleva un día desaparecido: entonces sale la tarjeta. ¿Todo bien? Entonces no la ves, y tu panel de control sigue limpio.

::div{class="grid gap-x-6 md:grid-cols-2"}

:::screenshot{name="batteries-card" alt="La insignia de baterías, y debajo la tarjeta, que lista las baterías que se están agotando."}
[Baterías](/batteries-card)

:::

:::screenshot{name="unavailable-devices-card" alt="La insignia de dispositivos no disponibles, y debajo la tarjeta, con un sensor de ventana del dormitorio que lleva dos días desaparecido."}
[Dispositivos no disponibles](/unavailable-devices-card)

:::

:::screenshot{name="failed-integrations-card" alt="La insignia de integraciones con fallos, y debajo la tarjeta, que lista una integración que no se ha podido configurar, por qué, y un botón Recargar."}
[Integraciones con fallos](/failed-integrations-card)

:::

:::screenshot{name="held-automations-card" alt="La insignia de automatizaciones en espera, y debajo la tarjeta, que lista una automatización pospuesta con cuándo vuelve y un botón Despertar."}
[Automatizaciones en espera](/held-automations-card)

:::

::

¿Prefieres no montar nada? Añade **el panel de control de Spook**. Lo tiene todo en una sola página.

::screenshot{name="spook-dashboard" alt="El panel de control de Spook: insignias arriba, el fantasma contento al 87 por ciento, y después reparaciones, una integración con fallos, un dispositivo no disponible, baterías bajas y una automatización pospuesta, cada cosa en su propia tarjeta."}
[El panel de control de Spook](/spook-dashboard)

::

#### Un muro de cámaras {#a-wall-of-cameras}

Todas tus cámaras en una sola página. Cuando una cámara ve que algo se mueve, sube arriba del todo, en grande y en directo.

::screenshot{name="camera-wall" alt="El muro de cámaras: una sección roja Actividad ahora con la puerta de entrada en grande y en directo, donde alguien trae un paquete, y después el salón, el pasillo, la entrada de coches y el jardín como imágenes fijas."}
Hay alguien en la puerta con un paquete. [Muro de cámaras](/camera-wall)

::

[Todas las tarjetas e insignias](/dashboards)

### Ayuda mientras escribes código {#help-while-you-write-code}

No necesitas código para usar Spook. Pero si te gustan el YAML y las plantillas, esto es para ti.

Spook va leyendo mientras escribes. Cuando ve un error te lo dice, y muchas veces tiene un botón para arreglarlo.

::screenshot{name="editor-template-check" alt="La herramienta de plantillas con is_state sobre la luz del pasillo y el estado On. La ayuda dice que light.hallway_light nunca está en On, pregunta si querías decir on, y tiene un botón Sustituir por on."}
Una luz está en `on`, nunca en `On`. Con `On`, esta plantilla no se cumple nunca, y la culpa se la lleva la luz.

::

También pone el nombre de un dispositivo detrás de su ID, para que sepas qué estás mirando. Y en el YAML de una automatización, muestra si cada condición se cumple ahora mismo.

::screenshot{name="editor-automation" alt="Una automatización en YAML. El nombre Temperatura del salón aparece detrás del ID del termómetro. La primera condición tiene una marca verde en el margen, la segunda una cruz naranja."}
La primera condición se cumple ahora mismo, la segunda no. Así que esta automatización no se ejecutaría.

::

[Más sobre el editor de código](/code-editor)

### Más de 40 temas {#over-40-themes}

Un tema cambia los colores de Home Assistant, y a veces también el fondo. Lo eliges en tu perfil. Algunos son tranquilos, otros se leen mejor, y otros son simplemente una tontería.

::div{class="grid gap-x-6 md:grid-cols-2"}

:::screenshot{name="theme-christmas-dashboard" alt="Un panel de control en Home Assistant, con el tema Christmas, con el trineo de Papá Noel cruzando la luna, un muñeco de nieve y un árbol detrás de las tarjetas."}
Christmas

:::

:::screenshot{name="theme-synthwave-dashboard" alt="Un panel de control en Home Assistant, con el tema Synthwave, con una puesta de sol de neón y palmeras detrás de las tarjetas."}
Synthwave

:::

:::screenshot{name="theme-cyberpunk-dashboard" alt="Un panel de control en Home Assistant, con el tema Cyberpunk, con un horizonte de neón detrás de las tarjetas."}
Cyberpunk

:::

:::screenshot{name="theme-halloween-dashboard" alt="Un panel de control en Home Assistant, con el tema Halloween, con un fantasma, calabazas y una luna llena detrás de las tarjetas."}
Halloween. Cómo no.

:::

::

[Ver todos los temas](/themes)

### Más de 4000 iconos nuevos, y cualquier otro que te guste {#over-4-000-new-icons-and-any-other-you-like}

Home Assistant trae muchos iconos, pero no para todo. Spook añade los que faltan, como una bomba de calor apagada, unas persianas a medio abrir o una casita para erizos.

::screenshot{name="icons-tab" alt="La página Iconos del panel de Spook: una búsqueda de house, un botón por conjunto con su recuento, y una cuadrícula con las casas de todos los conjuntos."}
Sí, en serio. Una casita para erizos.

::

**¿No está el tuyo?** Busca entre más de 450.000 iconos gratuitos de Iconify, sin salir de Home Assistant. Elige uno y ya lo puedes usar.

::screenshot{name="icons-iconify-dashboard" alt="Un panel de control con dos mosaicos de calefactores, cada uno con su propio icono sacado de Iconify."}
Dos calefactores, con iconos de Iconify.

::

**¿Tienes uno propio?** Súbelo. Tu propio logotipo también vale.

[Explora los iconos](/icons)

## Spook en tu IA {#spook-in-your-ai}

¿Usas ChatGPT, Claude, Copilot o Grok Bot? Puedes conectarlo a Home Assistant y preguntarle por tu propia casa:

> ¿Por qué se encendió anoche la luz del pasillo?

> ¿Qué baterías están casi agotadas?

> Quiero cambiarle el nombre a este sensor. ¿Qué se va a romper?

> Hazme una automatización para el extractor del baño. Compruébala antes de guardarla.

Sin Spook, tu IA sabe poco de cómo está montada tu casa. Con Spook, puede consultarlo. Ya hay **215** cosas que puede consultar o hacer por ti. En Spook 5 eran 9.

**¿Qué puede hacer por ti?**

- **Explicar.** Por qué se encendió una luz, o por qué no se ejecutó una automatización.
- **Encontrar.** Dónde se usa una lámpara, qué está roto o qué gasta más electricidad.
- **Crear.** Una automatización, un script o un panel de control entero.
- **Probar antes.** Ver qué haría una automatización, sin hacerlo de verdad.
- **Ordenar.** Darles a tus dispositivos una habitación, una etiqueta o un nombre mejor.
- **Dar ideas.** Pregúntale qué más puede hacer tu casa. Spook tiene más de mil ideas, y elige las que encajan con los dispositivos que tienes.

### Aquí mandas tú {#you-are-the-boss}

Tú eliges qué puede hacer tu IA con Spook. Cada una de esas 215 cosas tiene su propio interruptor.

::screenshot{name="panel-agents-group" alt="El grupo Energía de la página Agentes de IA del panel de Spook, abierto, con una fila por cada cosa que pueden hacer los agentes de IA. Cada una tiene un interruptor y una insignia: Solo mira, Puede cambiar cosas o Puede sobrescribir o quitar cosas."}
La insignia dice hasta dónde puede llegar: solo mirar, cambiar cosas o quitar cosas.

::

¿Quieres que tu IA mire, pero que nunca cambie nada? Activa **Dejar que los agentes de IA solo miren, sin cambiar nunca nada** en Spook, y **Solo lectura** para las herramientas propias de Home Assistant. [Así se hace](/connect-your-ai-app#choose-what-it-may-do).

Solo los administradores pueden usarlo, y los asistentes de voz no tienen acceso. Así que no, los niños no pueden borrar tus automatizaciones gritándole al altavoz.

¿No quieres IA cerca de tu casa? Perfecto. Todo lo demás de este artículo funciona sin ella.

¿Sí que quieres? Hay guías paso a paso para 16 apps de IA. [Conecta la tuya](/connect-your-ai-app)

## Y 157 acciones nuevas {#and-157-new-actions}

Una acción es algo que una automatización hace por ti, como encender una luz. Spook 5 añadía 133 a Home Assistant. Spook 6 añade **290**. Algunas de las nuevas:

| Quieres...                                                                            | Usa esto                                                               |
| ------------------------------------------------------------------------------------- | ---------------------------------------------------------------------- |
| Despertarte con una luz que sube poco a poco                                          | [`light.fade`](/light#fade)                                            |
| Encender el ventilador 20 minutos y que luego se apague                               | [`fan.turn_on_for`](/fan#turn-on-for)                                  |
| Decir "la cena está lista" bien alto y volver luego al volumen de la música           | [`media_player.announce`](/media-player#announce)                      |
| Hacer una pregunta en tu móvil, con botones para responder                            | [`mobile_app.ask`](/mobile-app#ask)                                    |
| Recordar cómo están las luces ahora y volver a dejarlas así más tarde                 | [`scene.snapshot`](/scene#snapshot)                                    |
| Ejecutar un script dentro de media hora                                               | [`script.run_in`](/script#run-in)                                      |
| Saltar 30 segundos hacia delante                                                      | [`media_player.seek_forward`](/media-player#seek-forward-and-backward) |
| Instalar todas las actualizaciones de una vez, menos la del propio Home Assistant     | [`update.install_all`](/update#install-all-updates)                    |
| Dejar entrar otra vez a tu propio móvil después de demasiadas contraseñas mal puestas | [`http.unban_ip`](/http#unban-ip-address)                              |

Las encuentras en el editor de automatización, entre todas las demás. Las que llevan un 👻 detrás del nombre son de Spook.

::screenshot{name="action-light-fade" alt="La herramienta Acciones con Transición gradual 👻 elegida y rellenada con un ejemplo."}
Esta sube el brillo de la lámpara del dormitorio, despacio, durante media hora. Sin nada de código.

::

[Las 290 acciones](/actions)

## Más novedades {#also-new}

- **Ayuda con los dispositivos nuevos.** Cuando Spook ve en tu red un dispositivo que conoce, y aún no lo has configurado, te dice qué integración necesitas para él. [Descubrir dispositivos](/discovery)
- **Cuatro ayudantes nuevos.** [Contar cosas](/count). Acordarte de [cambiar el filtro](/recurring-task). Enseñarles la cerradura de la puerta a tus invitados, [sin que puedan abrirla](/read-only-copy). Convertir [un atributo en un sensor](/attribute-as-sensor).
- **Una web nueva.** La estás viendo. Tiene más de 200 páginas, en nueve idiomas, y hasta las capturas de pantalla están en tu idioma. Empieza por [el recorrido](/tour).

## Consíguelo {#get-it}

**¿Nuevo con Spook?** [Así se instala](/installation). Son unos minutos.

**¿Tienes Spook 5?** Tus automatizaciones siguen funcionando. Solo tienes que saber dos cosas:

1. Necesitas Home Assistant 2026.12.1 o más nuevo.
2. ¿Ya usabas Spook con una app de IA? Entonces puede que tengas que seleccionar **Spook** una vez en la configuración de Home Assistant. [Así se hace](/updating#ai-agents-select-spook).

¿No ves las tarjetas nuevas? Vuelve a cargar la página, o reinicia la app en tu móvil.

Luego abre Spook y mira tu número. Tengo curiosidad: ¿cuál es el tuyo?

../Frenck
