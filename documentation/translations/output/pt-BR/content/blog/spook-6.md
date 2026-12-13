---
# GENERATED FILE. Do not edit: the next translation run overwrites it.
# Translated by a machine from documentation/content/blog/spook-6.md.
# Something wrong? Report it, and it is fixed in what the machine works from:
# https://github.com/frenck/spook/issues/new/choose (see documentation/translations/corpus/README.md).
title: O Spook chega à UI & AI
description: Chegou o Spook 6, a caixa de ferramentas gratuita para o Home Assistant.
date: 2026-12-13
kind: release
tags: [release]
translate: true
image: /images/blog/spook-6.png
imageAlt: 'A barra lateral do Home Assistant, com o Spook selecionado. Ao lado, um fantasma ciano enorme, de braços para cima, rindo: "Bu! Agora eu moro aqui." Embaixo: O Spook 6 chegou. Agora na sua UI & AI.'
---

**Na UI:** veja o que está acontecendo na sua casa, resolva o que está errado e coloque cartões novos no seu dashboard.

**Na sua IA:** pergunte ao ChatGPT, ao Claude, ao Copilot ou ao Grok Bot. Por que aquela luz acendeu? O que está quebrado? Você consegue resolver? Com o Spook, ela consegue.

## O Spook na sua UI {#spook-in-your-ui}

### Está tudo bem com a minha casa? {#is-my-home-okay}

Selecione **Spook** na barra lateral, e você vê um número. 100 quer dizer que todas as verificações que contam estão em ordem.

::screenshot{name="panel-hero-ring" alt="O topo do painel do Spook: o fantasma em um anel quase cheio, e a frase Estou 87 por cento feliz com a sua casa."}
87 é muito bom. Ainda faltam algumas coisas para resolver.

::

O Spook consegue verificar mais de 120 coisas. Se as suas automações usam algo que sumiu. Se você tem um backup. Se uma bateria está quase vazia. Quanto mais coisa errada, menor o número, e mais triste o fantasma.

Embaixo do número, ele diz o que resolver primeiro, com um botão que leva você até lá.

::screenshot{name="panel-happiness-cheer" alt="O que mais me animaria: ainda sem backups automáticos, mais 12 no meu número, com um botão que abre os backups."}
Ainda sem backup? Aqui, é o que mais pesa: resolva isso, e 12 pontos voltam.

::

[Mais sobre o número](/happiness)

### É demais? Mande o Spook dar um tempo {#too-much-tell-spook-to-shut-up}

Muita gente pediu isso. Agora é você quem decide o que o Spook olha, e o que ele deixa em paz.

**Não liga para uma verificação?** Desligue. Uma por uma, ou um grupo inteiro de uma vez.

::screenshot{name="panel-guide-checks" alt="As verificações no painel do Spook, por grupo, como Alertas e Automações. Cada verificação tem uma chave, e cada grupo um botão para desligar tudo."}

::

**Quer abrir uma exceção?** Como aquela automação das luzes de Natal. Diga ao Spook para pular, e ele a deixa em paz. Isso também vale para um dispositivo, um dashboard ou um cômodo inteiro.

::screenshot{name="panel-guide-skips" alt="O que eu pulo, nas configurações do painel do Spook: o escritório, a rotina da manhã e o dashboard das câmeras estão na lista. Cada um tem um botão para sair dela."}

::

[Mais sobre as verificações](/panel#checks) e [o que o Spook pula](/panel#what-i-skip)

### X-ray: enxergue através da sua casa {#x-ray-look-right-through-your-home}

Veja o que está acontecendo em cada cômodo. O que está offline, qual bateria está quase vazia, o que gasta energia e como tudo está conectado.

::screenshot{name="panel-xray" alt="X-ray: uma casa com três andares, um quadrado para cada dispositivo em cada cômodo, e o jardim embaixo da casa. Ao lado, as contagens da casa e o que vale uma olhada."}
Cada quadrado é um dispositivo. Riscado está offline, meio cheio é bateria fraca.

::

**Tem algo que não funciona?** Veja o que é, e em qual cômodo.

::screenshot{name="panel-xray-problems" alt="O X-ray pela lente Problemas. O quarto mostra dois dispositivos não acessíveis, o sensor de clima do banheiro está com a bateria em 11 por cento, e o corredor mostra a fechadura da porta da frente em 8 por cento."}

::

**Para onde vai tanta energia?** Veja qual cômodo gasta mais, agora mesmo.

::screenshot{name="panel-xray-energy-now" alt="O X-ray pela lente Energia: quanta energia cada cômodo usa agora, e ao lado da casa o total, 3.38 quilowatts, e o que usa mais."}

::

**Um dispositivo que vive caindo?** Veja como ele está conectado, e onde o sinal é fraco.

::screenshot{name="panel-xray-connections" alt="O X-ray pela lente Conexões: a casa inteira com um ícone para cada dispositivo, e linhas coloridas entre eles para Zigbee, Z-Wave, Wi-Fi e cabo."}
Laranja é Zigbee, azul é Z-Wave, verde é cabo.

::

**Vai trocar uma luminária?** Veja quais automações, scripts e dashboards usam a antiga, antes de jogar fora.

[Mais sobre o X-ray](/xray)

### Cartões novos para o seu dashboard {#new-cards-for-your-dashboard}

Os cartões vêm com o Spook. Não precisa instalar mais nada: adicione um cartão ao seu dashboard, e eles estão na lista.

#### Mais botões nos seus blocos {#more-buttons-on-your-tiles}

Um bloco é o cartão pequeno de um dispositivo. O Spook coloca controles nele, e você não precisa abrir nada.

**Diminua a luz do cômodo inteiro.** Um controle só para todas as luzes acesas. As apagadas continuam apagadas.

::screenshot{name="area-dimmer-feature" alt="Um cartão de área da sala e o bloco de uma luminária, cada um com um controle deslizante de brilho embaixo."}
[Dimmer de área](/area-dimmer)

::

::div{class="grid gap-x-6 md:grid-cols-2"}

:::div

**Coloque seus próprios botões.** Aqui, uma fechadura com as luzes ao lado.

::::screenshot{name="action-buttons-feature" alt="O bloco de uma fechadura com três botões embaixo: a luminária de piso, a fita de luz e a noite de cinema."}
[Botões de ação](/action-buttons)

::::

:::

:::div

**Digite algo e envie** para uma lista de tarefas, um celular ou um assistente de voz.

::::screenshot{name="text-send-feature" alt="O bloco de uma lista de compras com uma caixa de texto e um botão de enviar embaixo. A caixa diz Leite."}
[Envio de texto](/text-send)

::::

:::

:::div

**Dê mais um minuto ao temporizador.** O chá ainda não está pronto.

::::screenshot{name="timer-adjust-feature" alt="Os blocos de dois temporizadores de cozinha. O do chá está rodando, com botões para tirar ou adicionar minutos. O do macarrão está em pausa, e os botões dele estão cinza."}
[Ajuste do temporizador](/timer-adjust)

::::

:::

:::div

**Pause uma automação por uma hora.** Ela volta sozinha.

::::screenshot{name="automation-actions-feature" alt="Dois blocos de automação: uma ligada, com botões para executá-la e para adiá-la por um tempo, e uma adiada que diz quando volta."}
[Ações de automação](/automation-actions)

::::

:::

:::div

**Ajuste o despertador** direto no dashboard.

::::screenshot{name="time-set-feature" alt="Três blocos, para um alarme, um horário de acordar e uma partida, cada um com o horário em um campo embaixo e um botão para salvar."}
[Ajuste de horário](/time-set)

::::

:::

:::div

**Veja quantas luzes estão acesas.** Selecione o emblema para ver quais.

::::screenshot{name="count-badge" alt="O emblema de contagem das luzes acesas, com a lista das três luzes aberta embaixo."}
[Emblema de contagem](/count-badge)

::::

:::

::

#### Cartões que só aparecem quando você precisa {#cards-that-only-show-up-when-you-need-them}

Uma bateria está quase vazia, ou um dispositivo sumiu há um dia: aí o cartão aparece. Tudo certo? Então você não vê o cartão, e o seu dashboard continua limpo.

::div{class="grid gap-x-6 md:grid-cols-2"}

:::screenshot{name="batteries-card" alt="O emblema de baterias, e o cartão embaixo dele, listando as baterias que estão acabando."}
[Baterias](/batteries-card)

:::

:::screenshot{name="unavailable-devices-card" alt="O emblema de dispositivos indisponíveis, e o cartão embaixo dele, com um sensor da janela do quarto que sumiu há dois dias."}
[Dispositivos indisponíveis](/unavailable-devices-card)

:::

:::screenshot{name="failed-integrations-card" alt="O emblema de integrações com falha, e o cartão embaixo dele, listando uma integração que falhou ao configurar, por quê, e um botão Recarregar."}
[Integrações com falha](/failed-integrations-card)

:::

:::screenshot{name="held-automations-card" alt="O emblema de automações em espera, e o cartão embaixo dele, listando uma automação adiada com quando ela volta e um botão Acordar."}
[Automações em espera](/held-automations-card)

:::

::

Prefere não montar nada? Adicione **o dashboard do Spook**. Ele tem tudo isso em uma página só.

::screenshot{name="spook-dashboard" alt="O dashboard do Spook: emblemas no topo, o fantasma feliz em 87 por cento, depois reparos, uma integração com falha, um dispositivo indisponível, baterias fracas e uma automação adiada, cada um em um cartão próprio."}
[O dashboard do Spook](/spook-dashboard)

::

#### Um mural de câmeras {#a-wall-of-cameras}

Todas as suas câmeras em uma página. Quando uma câmera vê algo se mexer, ela vai para o topo, grande e ao vivo.

::screenshot{name="camera-wall" alt="O mural de câmeras: uma seção vermelha Atividade agora com a porta da frente grande e ao vivo, onde alguém traz uma encomenda, depois a sala, o corredor, a entrada da garagem e o jardim como imagens paradas."}
Tem alguém na porta com uma encomenda. [Mural de câmeras](/camera-wall)

::

[Todos os cartões e emblemas](/dashboards)

### Ajuda enquanto você escreve código {#help-while-you-write-code}

Você não precisa de código para usar o Spook. Mas se você gosta de YAML e templates, esta parte é para você.

O Spook lê junto enquanto você digita. Quando vê um erro, ele avisa, e muitas vezes tem um botão para corrigir.

::screenshot{name="editor-template-check" alt="A ferramenta de template com is_state na luz do corredor e o estado On. A dica diz que light.hallway_light nunca é On, pergunta se você quis dizer on e tem um botão Substituir por on."}
Uma luz fica `on`, nunca `On`. Com `On`, este template nunca é verdadeiro, e a culpa sobra para a luz.

::

Ele também coloca o nome do dispositivo depois do ID, para você saber do que se trata. E no YAML de uma automação, ele mostra se cada condição é verdadeira agora.

::screenshot{name="editor-automation" alt="Uma automação em YAML. O nome Temperatura da sala aparece depois do ID do termômetro. A primeira condição tem um visto verde na margem, a segunda um X laranja."}
A primeira condição é verdadeira agora, a segunda não. Então esta automação não rodaria.

::

[Mais sobre o editor de código](/code-editor)

### Mais de 40 temas {#over-40-themes}

Um tema muda as cores do Home Assistant, e às vezes o fundo também. Você escolhe um no seu perfil. Alguns são calmos, alguns são mais fáceis de ler, e alguns são pura bobagem.

::div{class="grid gap-x-6 md:grid-cols-2"}

:::screenshot{name="theme-christmas-dashboard" alt="Um dashboard no Home Assistant com o tema Christmas, com o trenó do Papai Noel cruzando a lua, um boneco de neve e uma árvore atrás dos cartões."}
Christmas

:::

:::screenshot{name="theme-synthwave-dashboard" alt="Um dashboard no Home Assistant com o tema Synthwave, com um pôr do sol de neon e palmeiras atrás dos cartões."}
Synthwave

:::

:::screenshot{name="theme-cyberpunk-dashboard" alt="Um dashboard no Home Assistant com o tema Cyberpunk, com um horizonte de neon atrás dos cartões."}
Cyberpunk

:::

:::screenshot{name="theme-halloween-dashboard" alt="Um dashboard no Home Assistant com o tema Halloween, com um fantasma, abóboras e uma lua cheia atrás dos cartões."}
Halloween. Claro.

:::

::

[Veja todos os temas](/themes)

### Mais de 4.000 ícones novos, e qualquer outro que você quiser {#over-4-000-new-icons-and-any-other-you-like}

O Home Assistant vem com muitos ícones, mas não para tudo. O Spook traz os que faltam, como uma bomba de calor desligada, uma persiana na metade ou uma casinha de ouriço.

::screenshot{name="icons-tab" alt="A página Ícones do painel do Spook: uma pesquisa por house, um botão por conjunto com a contagem dele, e uma grade com as casas de todos os conjuntos."}
Sim, é sério. Uma casinha de ouriço.

::

**O seu não está lá?** Pesquise entre mais de 450.000 ícones gratuitos do Iconify, direto no Home Assistant. Escolha um, e ele é seu.

::screenshot{name="icons-iconify-dashboard" alt="Um dashboard com dois blocos de aquecedores, cada um com o próprio ícone, tirado do Iconify."}
Dois aquecedores, com ícones do Iconify.

::

**Tem o seu próprio?** Envie o arquivo. O seu logo também serve.

[Veja os ícones](/icons)

## O Spook na sua IA {#spook-in-your-ai}

Você usa o ChatGPT, o Claude, o Copilot ou o Grok Bot? Dá para conectar ao Home Assistant, e aí perguntar sobre a sua própria casa:

> Por que a luz do corredor acendeu ontem à noite?

> Quais baterias estão quase vazias?

> Quero mudar o nome deste sensor. O que vai quebrar?

> Faça uma automação para o exaustor do banheiro. Confira antes de salvar.

Sem o Spook, a sua IA sabe pouco sobre como a sua casa é montada. Com o Spook, ela pode consultar. Agora são **215** coisas que ela pode consultar ou fazer para você. No Spook 5, eram 9.

**O que ela pode fazer por você?**

- **Explicar.** Por que uma luz acendeu, ou por que uma automação não rodou.
- **Encontrar.** Onde uma luminária é usada, o que está quebrado ou o que gasta mais energia.
- **Criar.** Uma automação, um script ou um dashboard inteiro.
- **Testar antes.** Veja o que uma automação faria, sem fazer de verdade.
- **Arrumar.** Dê aos seus dispositivos um cômodo, uma etiqueta ou um nome melhor.
- **Dar ideias.** Pergunte o que mais a sua casa pode fazer. O Spook tem mais de mil ideias, e escolhe as que combinam com os dispositivos que você tem.

### Quem manda é você {#you-are-the-boss}

Você escolhe o que a sua IA pode fazer com o Spook. Cada uma dessas 215 coisas tem a própria chave.

::screenshot{name="panel-agents-group" alt="O grupo Energia na página Agentes de IA do painel do Spook, aberto, com uma linha para cada coisa que os agentes de IA podem fazer. Cada uma tem uma chave e um emblema: Só olham, Podem mudar coisas ou Podem sobrescrever ou remover coisas."}
O emblema diz até onde ela pode ir: só olhar, mudar coisas ou remover coisas.

::

Quer que a sua IA olhe, mas nunca mude nada? Ligue **Deixar os agentes de IA só olharem, nunca mudarem** no Spook, e **Somente leitura** para as ferramentas do próprio Home Assistant. [É assim que se faz](/connect-your-ai-app#choose-what-it-may-do).

Só administradores podem usar isso, e os assistentes de voz ficam de fora. Então não, as crianças não conseguem excluir suas automações gritando com a caixa de som.

Não quer IA perto da sua casa? Tudo bem. Todo o resto deste post funciona sem ela.

Quer? Tem guias passo a passo para 16 apps de IA. [Conecte o seu](/connect-your-ai-app)

## E 157 ações novas {#and-157-new-actions}

Uma ação é algo que uma automação faz para você, como acender uma luz. O Spook 5 trazia 133 delas para o Home Assistant. O Spook 6 traz **290**. Algumas das novas:

| Você quer...                                                                 | Use esta                                                               |
| ---------------------------------------------------------------------------- | ---------------------------------------------------------------------- |
| Acordar com uma luz que clareia aos poucos                                   | [`light.fade`](/light#fade)                                            |
| Ligar o ventilador por 20 minutos, e depois desligar                         | [`fan.turn_on_for`](/fan#turn-on-for)                                  |
| Dizer "o jantar está pronto" bem alto, e depois voltar ao volume da música   | [`media_player.announce`](/media-player#announce)                      |
| Fazer uma pergunta no seu celular, com botões para responder                 | [`mobile_app.ask`](/mobile-app#ask)                                    |
| Guardar como as luzes estão agora, e deixar tudo assim de novo depois        | [`scene.snapshot`](/scene#snapshot)                                    |
| Rodar um script daqui a meia hora                                            | [`script.run_in`](/script#run-in)                                      |
| Avançar 30 segundos                                                          | [`media_player.seek_forward`](/media-player#seek-forward-and-backward) |
| Instalar todas as atualizações de uma vez, menos a do próprio Home Assistant | [`update.install_all`](/update#install-all-updates)                    |
| Deixar seu próprio celular entrar de novo depois de muitas senhas erradas    | [`http.unban_ip`](/http#unban-ip-address)                              |

Você as encontra no editor de automação, no meio de todas as outras. As que têm um 👻 depois do nome são do Spook.

::screenshot{name="action-light-fade" alt="A ferramenta Ações com Transição lenta 👻 escolhida e preenchida com um exemplo."}
Esta deixa a luminária do quarto mais clara, devagar, por meia hora. Sem precisar de código.

::

[Todas as 290 ações](/actions)

## Outras novidades {#also-new}

- **Ajuda com dispositivos novos.** Quando o Spook vê na sua rede um dispositivo que ele conhece, e você ainda não o configurou, ele diz de qual integração você precisa. [Descobrindo dispositivos](/discovery)
- **Quatro helpers novos.** [Conte coisas](/count). Lembre de [trocar o filtro](/recurring-task). Mostre a fechadura às visitas, [sem deixar que elas abram a porta](/read-only-copy). Transforme [um atributo em um sensor](/attribute-as-sensor).
- **Um site novo.** Você está nele. São mais de 200 páginas, em nove idiomas, e até as capturas de tela estão no seu idioma. Comece pelo [tour](/tour).

## Instale {#get-it}

**Ainda não conhece o Spook?** [É assim que você o instala](/installation). Leva alguns minutos.

**Já tem o Spook 5?** Suas automações continuam funcionando. Duas coisas para saber:

1. Você precisa do Home Assistant 2026.12.1 ou mais novo.
2. Já usava o Spook com um app de IA? Então talvez você precise selecionar **Spook** uma vez nas configurações. [É assim que se faz](/updating#ai-agents-select-spook).

Não está vendo os cartões novos? Recarregue a página, ou reinicie o app no celular.

Depois abra o Spook e olhe o seu número. Fiquei curioso: qual é o seu?

../Frenck
