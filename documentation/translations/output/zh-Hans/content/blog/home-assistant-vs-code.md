---
# GENERATED FILE. Do not edit: the next translation run overwrites it.
# Translated by a machine from documentation/content/blog/home-assistant-vs-code.md.
# Something wrong? Report it, and it is fixed in what the machine works from:
# https://github.com/frenck/spook/issues/new/choose (see documentation/translations/corpus/README.md).
title: 适用于 Home Assistant 的 Spook 来到 VS Code
description: 在 VS Code 里编辑 Home Assistant，不用 SSH，也不用 Samba。登录之后，就能打开你所有的文件、自动化和仪表盘。Spook 6.2 新功能，支持 GitHub Copilot。
date: 2026-12-28
kind: release
tags: [release]
translate: true
---

**在 VS Code 里**：输入你家的地址，登录，完成。你所有的文件、自动化和仪表盘，就在你的编辑器里。

**在你的自动化里**：新增了了解历史的条件，还有了解天气的触发条件和条件。今天后门开过吗？今晚会结冰吗？不用写模板。

## 在 VS Code 里使用 Home Assistant {#home-assistant-in-vs-code}

有些人就是更喜欢编辑器，而不是 UI。如果你也是，那这个就是给你的。

**Spook for Home Assistant** 是 Visual Studio Code 的一个免费扩展。有了它，你可以在 VS Code 里编辑 Home Assistant 的文件、自动化、脚本和仪表盘，不用 SSH，也不用 Samba。

### 最棒的地方：登录就行 {#the-best-part-just-sign-in}

不用 SSH。不用 Samba。不用文件共享。输入你家的地址，登录，就进来了。

而且什么都有：

- **你所有的文件**。你家的整个配置文件夹，可以打开、编辑和搜索。只有数据库、备份，以及保存登录信息的地方，还是打不开。
- **你的自动化、脚本和场景**。在 UI 里创建的也算。不用在一个长长的文件里翻找，每一个都可以按名称打开。
- **你的仪表盘**。在 UI 里创建的也算，它们从来不在一个你能直接打开的文件里。带实时预览，你一边输入，或者你的 AI 一边修改，它一边变化。也可以直接在预览里拖动一张卡片，看着 YAML 在你眼前变化。

在你的电脑上、浏览器里和 Studio Code Server 里都能用。

::screenshot{name="vscode-sidebar" alt="VS Code 里的 Home Assistant 侧边栏：一个家，以及它的自动化、脚本、仪表盘和场景，下面是它的设备和实体。"}
你在 UI 里创建的一切，都在一个列表里。

::

[在 VS Code 里安装 Spook](/vscode-installation)

### 它了解你的家 {#it-knows-your-home}

输入一盏灯的名称，剩下的由 Spook 补全。指向一个传感器，就能看到它的值。条件旁边，会显示它现在是否成立。

::screenshot{name="vscode-hallway" alt="VS Code 里的“走廊有人时开灯”自动化。Spook 显示当前读数 12 lx，条件旁边有一个绿色的勾。"}
走廊里是 12 lx。规则要求低于 20。所以这一条通过了。

::

写错了？Spook 会在你保存之前告诉你，而且多半已经准备好了修复办法。

[进一步了解编辑](/vscode-editing)和[实时值](/vscode-live-values)

### 用实时预览编辑你的仪表盘 {#edit-your-dashboard-with-a-live-preview}

左边是 YAML，右边是你真正的仪表盘：你的主题，你自己的卡片，你家里的值。

- **输入**，预览就跟着变。
- **让你的 AI 来做**，看看它把你的仪表盘变成什么样。不满意？撤销就好。
- **拖放**预览里的卡片，或者在它自己的对话框里修改。YAML 会跟着变，你的注释留在原处。

在你保存之前，家里什么都不会变。在预览里选择一盏灯，你选中的只是它的卡片。灯本身保持原样。

::screenshot{name="vscode-live" alt="VS Code 里的走廊仪表盘：左边是它的 YAML，右边是真正的仪表盘。光标在走廊灯的卡片上，仪表盘里的这张卡片有一圈边框。下方的角落里有一个小幽灵。"}

::

[进一步了解仪表盘](/vscode-dashboards)

### 我的自动化为什么没有运行？ {#why-did-my-automation-not-run}

打开昨晚的运行记录，看看它停在了哪一行。或者问一问，某个自动化现在会做什么。Spook 会一步一步告诉你，而且不会开关任何东西。

::screenshot{name="vscode-run" alt="VS Code 里“走廊有人时开灯”自动化的一次运行记录。YAML 旁边：触发条件已触发，光照度条件通过，灯光动作已执行到。"}

::

[进一步了解调试](/vscode-debugging)

### 更想交给 AI？GitHub Copilot 现在了解 Home Assistant 了 {#rather-let-ai-do-it-github-copilot-knows-home-assistant-now}

这方面 Spook 也能帮忙。它已经给你的 AI 智能体提供了 200 多个工具，让它在你家里干活。那是 Spook 6 的重头戏，ChatGPT、Claude、Copilot 和 Grok Bot 都能用。

现在，VS Code 里的 GitHub Copilot 开箱就有这一切。安装扩展，打开一个自动化，然后问：

> 这会不会让走廊的灯在日出之后还亮着？

Copilot 知道 Home Assistant 怎么工作，看得到你正在做什么，还能在把 YAML 给你看之前先自己检查一遍。你在用 Home Assistant 的 MCP 服务器吗？那 Spook 也会把 Copilot 连接到你的家。不用复制令牌。

::screenshot{name="vscode-assistance" alt="VS Code 里，自动化上方的 Spook: AI 辅助…。它列出 Home Assistant by Spook、引导式工作流、home-assistant 技能、编辑说明、编辑器工具、Copilot 和 MCP，以及给其他应用用的技能。"}
Copilot 从 Spook 得到的一切，都在一个列表里。

::

[进一步了解 Copilot](/vscode-copilot)

## 了解历史的条件 {#conditions-that-know-history}

普通的条件看的是现在。这些条件会往回看。今天后门开过吗？不用模板，也不用额外的辅助元素。

::screenshot{name="condition-was" alt="自动化编辑器中选中的曾处于条件，检查过去一小时内前门或后门是否开过。"}
只在过去一小时内前门或后门开过的时候。

::

| 你想知道……                    | 用这个                                                  |
| ----------------------------- | ------------------------------------------------------- |
| 今天后门开过吗？              | [曾处于](/other-features#was)                           |
| 今天暖气运行了不到 2 小时吗？ | [累计时长](/other-features#time-spent)                  |
| 前门开了多少次？              | [次数](/other-features#how-often)                       |
| 洗碗机上一次运行是什么时候？  | [上一次](/other-features#last-time)                     |
| 今天超过 25 度了吗？          | [数值历史](/other-features#value-history)               |
| 我用的电比上周多吗？          | [数值历史](/other-features#value-history)，配合比较对象 |

[进一步了解历史](/other-features#history)

## 了解天气的触发条件和条件 {#triggers-and-conditions-that-know-the-weather}

在起风之前收起遮阳篷。今晚要结冰时发一条消息。要下雨时，就让洒水器关着。

Spook 替你看天气预报。一共有八种，每一种都可以用作触发条件，也可以用作条件：雨、雪、雷暴、温度、风、紫外线、一段不下雨的时间，还有一种用于其他所有情况。

::screenshot{name="trigger-temperature-expected" alt="自动化编辑器中选中的 Temperature expected 触发条件，在家里的预报今晚温度低于 0 °C 时触发。"}
今晚要结冰。该给植物盖上了。

::

**衣服什么时候可以晾到外面？** 一个新的动作会找出第一段不下雨的时间，要足够长，风也不能太大。

::screenshot{name="action-spook-find-weather-window" alt="动作工具，对家里的预报执行了 Find a weather window 👻，未来 12 小时，3 小时不下雨且风速低于 40 km/h，下面是它的响应：这段时间的开始和结束。"}

::

[进一步了解天气](/other-features#weather-expected)

## 其他新内容 {#also-new}

- **永远不可能正常工作的自动化**。有些步骤加载时没问题，但每次运行都会失败。Spook 现在会在你的自动化、脚本和场景里找出它们，并告诉你要改什么。
- **Matter**。Zigbee 或 Z-Wave 设备离线时，Spook 本来就会告诉你。现在 Matter 设备也一样。
- **你自己的修复，可以忽略**。你会用自动化创建自己的修复吗？现在你可以让别人忽略它们。
- **更多空间**。在大屏幕上，Spook 的面板会用上更多的空间。
- **系统的负担更小**。Spook 启动时做的事更少了，也不再重复读取没有变化的蓝图。
- **更多语言**。所有新内容都已翻译成 37 种语言。

## 开始使用 {#get-it}

**已经有 Spook 6 了？** 更新一下就好。

**第一次用 Spook？** [安装方法在这里](/installation)。只要几分钟。

**要在 VS Code 里用**，还要安装扩展：在 VS Code 的扩展里搜索 **Spook for Home Assistant**。你要以管理员身份登录。[方法在这里](/vscode-installation)。

你需要 Home Assistant 2026.12.1 或更新的版本。

../Frenck
