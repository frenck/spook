---
# GENERATED FILE. Do not edit: the next translation run overwrites it.
# Translated by a machine from documentation/content/blog/home-assistant-vs-code.md.
# Something wrong? Report it, and it is fixed in what the machine works from:
# https://github.com/frenck/spook/issues/new/choose (see documentation/translations/corpus/README.md).
title: O Spook para Home Assistant chega ao VS Code
description: Edite o Home Assistant no VS Code, sem SSH nem Samba. Faça login e abra todos os seus arquivos, automações e dashboards. Novidade do Spook 6.2, com suporte ao GitHub Copilot.
date: 2026-12-28
kind: release
tags: [release]
translate: true
---

**No VS Code:** digite o endereço da sua casa, faça login, pronto. Todos os seus arquivos, automações e dashboards, direto no seu editor.

**Nas suas automações:** novas condições que conhecem o histórico, e gatilhos e condições que conhecem o tempo. A porta dos fundos esteve aberta hoje? Vai gear esta noite? Sem precisar de templates.

## O Home Assistant no VS Code {#home-assistant-in-vs-code}

Tem gente que simplesmente prefere um editor a uma UI. Se é o seu caso, esta é para você.

**Spook for Home Assistant** é uma extensão gratuita para o Visual Studio Code. Com ela, você edita os arquivos, automações, scripts e dashboards do seu Home Assistant pelo VS Code, sem SSH nem Samba.

### A melhor parte: é só fazer login {#the-best-part-just-sign-in}

Sem SSH. Sem Samba. Sem compartilhamento de arquivos. Digite o endereço da sua casa, faça login, e você está dentro.

E você tem tudo:

- **Todos os seus arquivos.** A pasta de configuração inteira da sua casa, para abrir, editar e pesquisar. Só o banco de dados, os backups e os lugares onde ficam as credenciais continuam fechados.
- **Suas automações, scripts e cenas.** Também os que você fez na UI. Sem rolar um arquivo enorme: você abre cada um pelo nome.
- **Seus dashboards.** Também os que você fez na UI, que nunca estiveram em um arquivo que você pudesse simplesmente abrir. Com uma prévia ao vivo que muda enquanto você digita, ou enquanto a sua IA trabalha neles. Ou arraste um cartão na prévia, e veja o YAML mudar bem debaixo do seu nariz.

Funciona no seu computador, no seu navegador e no Studio Code Server.

::screenshot{name="vscode-sidebar" alt="A barra lateral do Home Assistant no VS Code: uma casa com suas automações, scripts, dashboards e cenas, e os dispositivos e entidades embaixo."}
Tudo o que você fez na UI, em uma lista.

::

[Instale o Spook no VS Code](/vscode-installation)

### Ele conhece a sua casa {#it-knows-your-home}

Digite o nome de uma luz, e o Spook completa o resto. Aponte para um sensor, e você vê o valor dele. Ao lado de uma condição, você vê se ela é verdadeira agora.

::screenshot{name="vscode-hallway" alt="A automação Luz do corredor com movimento no VS Code. O Spook mostra a leitura atual de 12 lx e um check verde ao lado da condição."}
Tem 12 lx no corredor. A regra diz abaixo de 20. Então esta passa.

::

Cometeu um erro? O Spook avisa antes de você salvar, e quase sempre já tem a solução pronta.

[Mais sobre a edição](/vscode-editing) e os [valores ao vivo](/vscode-live-values)

### Edite seu dashboard com uma prévia ao vivo {#edit-your-dashboard-with-a-live-preview}

À esquerda o YAML, à direita o seu dashboard de verdade: o seu tema, os seus próprios cartões, os valores da sua casa.

- **Digite,** e a prévia muda com você.
- **Deixe a sua IA fazer,** e veja o que ela faz do seu dashboard. Não ficou bom? Desfazer.
- **Arraste e solte** um cartão na prévia, ou mude o cartão na caixa de diálogo dele. O YAML acompanha, e os seus comentários ficam onde estão.

Nada muda na sua casa até você salvar. Selecione uma luz na prévia, e você só seleciona o cartão dela. A luz em si fica como está.

::screenshot{name="vscode-live" alt="Um dashboard Corredor no VS Code: o YAML à esquerda, o dashboard de verdade à direita. O cursor está no cartão da luz do corredor, e esse cartão tem um contorno no dashboard. Um pequeno fantasma fica no canto de baixo."}

::

[Mais sobre os dashboards](/vscode-dashboards)

### Por que a minha automação não executou? {#why-did-my-automation-not-run}

Abra a execução da noite passada, e veja em que linha ela parou. Ou pergunte o que uma automação faria agora. O Spook conta para você, passo a passo, e não liga nem desliga nada.

::screenshot{name="vscode-run" alt="Uma execução registrada da automação Luz do corredor com movimento no VS Code. Ao lado do YAML: o gatilho foi acionado, a condição do nível de luz passou, e a ação da luz foi alcançada."}

::

[Mais sobre a depuração](/vscode-debugging)

### Prefere deixar para a IA? O GitHub Copilot agora conhece o Home Assistant {#rather-let-ai-do-it-github-copilot-knows-home-assistant-now}

O Spook ajuda com isso também. Ele já dá ao seu agente de IA mais de 200 ferramentas para trabalhar na sua casa. Essa foi a grande novidade do Spook 6, e funciona com ChatGPT, Claude, Copilot e Grok Bot.

Agora o GitHub Copilot no VS Code já vem com tudo isso. Instale a extensão, abra uma automação, e pergunte:

> Isso poderia deixar a luz do corredor acesa depois do nascer do sol?

O Copilot sabe como o Home Assistant funciona, vê no que você está trabalhando, e pode verificar o próprio YAML antes de mostrar para você. Usa o servidor MCP do Home Assistant? Então o Spook conecta o Copilot à sua casa também. Nenhum token para copiar.

::screenshot{name="vscode-assistance" alt="Spook: Assistência de IA… no VS Code, sobre uma automação. Lista Home Assistant by Spook, os fluxos de trabalho guiados, a skill home-assistant, as instruções de edição, as ferramentas do editor, Copilot e MCP, e a skill para outros apps."}
Tudo o que o Copilot recebe do Spook, em uma lista.

::

[Mais sobre o Copilot](/vscode-copilot)

## Condições que conhecem o histórico {#conditions-that-know-history}

Uma condição normal olha para o agora. Estas olham para trás. A porta dos fundos esteve aberta hoje? Sem template, sem helper extra.

::screenshot{name="condition-was" alt="A condição Was selecionada no editor de automação, verificando se a porta da frente ou a porta dos fundos esteve aberta na última hora."}
Só quando a porta da frente ou a porta dos fundos esteve aberta na última hora.

::

| Você quer saber...                              | Use isto                                                                 |
| ----------------------------------------------- | ------------------------------------------------------------------------ |
| A porta dos fundos esteve aberta hoje?          | [Estava](/other-features#was)                                            |
| O aquecedor funcionou menos de 2 horas hoje?    | [Tempo gasto](/other-features#time-spent)                                |
| Quantas vezes a porta da frente abriu?          | [Quantas vezes](/other-features#how-often)                               |
| Quando a lava-louças funcionou pela última vez? | [Última vez](/other-features#last-time)                                  |
| Fez mais de 25 graus hoje?                      | [Histórico de valores](/other-features#value-history)                    |
| Gastei mais energia do que na semana passada?   | [Histórico de valores](/other-features#value-history), com Comparado com |

[Mais sobre o histórico](/other-features#history)

## Gatilhos e condições que conhecem o tempo {#triggers-and-conditions-that-know-the-weather}

Recolha o toldo antes que o vento chegue. Envie uma mensagem quando for gear esta noite. Deixe os irrigadores desligados quando for chover.

O Spook olha a previsão para você. São oito, cada um como gatilho e como condição: chuva, neve, trovoada, temperatura, vento, UV, um período seco, e um para todo o resto.

::screenshot{name="trigger-temperature-expected" alt="O gatilho Temperature expected selecionado no editor de automação, disparando quando a previsão de casa tem uma temperatura abaixo de 0 °C esta noite."}
Vai gear esta noite. Hora de cobrir as plantas.

::

**Quando dá para pendurar a roupa lá fora?** Uma nova ação encontra o primeiro período que fica seco por tempo suficiente, e sem vento demais.

::screenshot{name="action-spook-find-weather-window" alt="A ferramenta Ações com Find a weather window 👻 executada para a previsão de casa, as próximas 12 horas, seco por 3 horas com vento abaixo de 40 km/h, e a resposta logo abaixo: o início e o fim do trecho."}

::

[Mais sobre o tempo](/other-features#weather-expected)

## Também é novo {#also-new}

- **Automações que nunca podem funcionar.** Alguns passos carregam bem, e depois falham toda vez. Agora o Spook encontra esses passos, nas suas automações, scripts e cenas, e diz o que mudar.
- **Matter.** O Spook já avisava quando um dispositivo Zigbee ou Z-Wave está offline. Agora ele faz isso para o Matter também.
- **Os seus próprios reparos, com Ignorar.** Você cria os seus próprios reparos com uma automação? Agora pode deixar as pessoas ignorarem.
- **Mais espaço.** Em uma tela grande, o painel do Spook usa mais dela.
- **Menos trabalho para o seu sistema.** O Spook faz menos na inicialização, e não lê de novo os blueprints que não mudaram.
- **Em mais idiomas.** Tudo o que é novo está traduzido, em 37 idiomas.

## Como ter o seu {#get-it}

**Já tem o Spook 6?** Atualize, e pronto.

**Primeira vez com o Spook?** [Veja como instalar](/installation). Leva alguns minutos.

**Para o VS Code**, instale também a extensão: pesquise por **Spook for Home Assistant** nas extensões do VS Code. Você faz login como administrador. [Veja como](/vscode-installation).

Você precisa do Home Assistant 2026.12.1 ou mais recente.

../Frenck
