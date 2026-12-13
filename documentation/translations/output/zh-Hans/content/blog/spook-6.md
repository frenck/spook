---
# GENERATED FILE. Do not edit: the next translation run overwrites it.
# Translated by a machine from documentation/content/blog/spook-6.md.
# Something wrong? Report it, and it is fixed in what the machine works from:
# https://github.com/frenck/spook/issues/new/choose (see documentation/translations/corpus/README.md).
title: Spook 走进 UI & AI
description: Spook 6 来了，Home Assistant 的免费工具箱。
date: 2026-12-13
kind: release
tags: [release]
translate: true
image: /images/blog/spook-6.png
imageAlt: Home Assistant 的侧边栏，选中了 Spook。旁边是一个大大的青色幽灵，举着双臂大笑：“Boo! 我现在住这儿了。”下面写着：Spook 6 来了。就在你的 UI & AI 里。
---

**在 UI 里**：看看家里什么情况，把坏了的修好，再给仪表盘添几张新卡片。

**在 AI 里**：去问 ChatGPT、Claude、Copilot 或 Grok Bot。那盏灯怎么自己亮了？哪里坏了？能帮我修好吗？有了 Spook，它就能。

## UI 里的 Spook {#spook-in-your-ui}

### 我家还好吗？ {#is-my-home-okay}

在侧边栏里选择 **Spook**，你会看到一个数字。100 就是说，计入数字的每项检查都没问题。

::screenshot{name="panel-hero-ring" alt="Spook 面板的顶部：幽灵在一个快要满的圆环里，旁边写着，我对你的家满意程度是 87%。"}
87 已经很不错了。只剩几样东西要修。

::

Spook 能检查 120 多样东西。比如自动化是不是用到了已经不在的东西，你有没有备份，有没有电池快没电了。问题越多，数字就越低，幽灵也越难过。

数字下面，它会告诉你先修什么，还有一个按钮直接带你过去。

::screenshot{name="panel-happiness-cheer" alt="什么最能让我开心起来：还没有自动备份，修好后数字加 12，旁边有一个打开备份的按钮。"}
还没有备份？在这里，这一项扣分最多：解决它，就能拿回 12 分。

::

[这个数字是怎么来的](/happiness)

### 话太多？让 Spook 少说两句 {#too-much-tell-spook-to-shut-up}

这是很多人都想要的功能。现在，Spook 看什么、不管什么，都由你决定。

**有项检查你不在乎**？关掉它。可以一项一项关，也可以一次关掉一整组。

::screenshot{name="panel-guide-checks" alt="Spook 面板里的检查，按组排列，比如警报和自动化。每项检查都有一个开关，每组都有一个全部关闭的按钮。"}

::

**想留个例外**？比如圣诞彩灯的那个自动化。让 Spook 跳过它，Spook 就不管它了。设备、仪表盘，甚至整个房间，也都可以跳过。

::screenshot{name="panel-guide-skips" alt="Spook 面板设置里的我跳过的东西：列表里有书房、早晨的自动化和摄像机仪表盘。每一项都有一个把它移出列表的按钮。"}

::

[进一步了解检查](/panel#checks)和 [Spook 跳过的东西](/panel#what-i-skip)

### X 光：把你的家看个透 {#x-ray-look-right-through-your-home}

每个房间什么情况，一看就知道。什么离线了，哪块电池快没电了，什么在用电，还有所有东西是怎么连接的。

::screenshot{name="panel-xray" alt="X 光：一栋三层的房子，每个房间里每个设备一个方块，房子下面是花园。旁边是这个家的各项数量，以及值得一看的东西。"}
每个方块都是一个设备。打叉的是离线，半满的是电量低。

::

**有东西不工作了**？看看是什么，在哪个房间。

::screenshot{name="panel-xray-problems" alt="X 光的问题视角。卧室里有两个设备无法访问，浴室的温湿度传感器电量为 11%，走廊里的前门门锁电量为 8%。"}

::

**电都用到哪儿去了**？看看现在哪个房间用电最多。

::screenshot{name="panel-xray-energy-now" alt="X 光的能源视角：每个房间现在用多少电，房子旁边是总数 3.38 千瓦，以及什么用电最多。"}

::

**有个设备老是掉线**？看看它是怎么连接的，哪里信号弱。

::screenshot{name="panel-xray-connections" alt="X 光的连接视角：整栋房子，每个设备一个图标，设备之间有彩色的线，分别代表 Zigbee、Z-Wave、Wi-Fi 和网线。"}
橙色是 Zigbee，蓝色是 Z-Wave，绿色是网线。

::

**要换一盏灯**？扔掉之前，先看看有哪些自动化、脚本和仪表盘用到了它。

[进一步了解 X 光](/xray)

### 仪表盘的新卡片 {#new-cards-for-your-dashboard}

这些卡片是 Spook 自带的，不用再装别的东西：往仪表盘上添加卡片时，它们就在列表里。

#### 磁贴上多几个按钮 {#more-buttons-on-your-tiles}

磁贴就是一个设备的小卡片。Spook 在上面加了控件，你什么都不用打开。

**调暗整个房间**。一个滑块，管所有开着的灯。关着的灯还是关着。

::screenshot{name="area-dimmer-feature" alt="客厅的区域卡片和一盏灯的磁贴，下面各有一个亮度滑块。"}
[区域调光](/area-dimmer)

::

::div{class="grid gap-x-6 md:grid-cols-2"}

:::div

**加上你自己的按钮**。比如这把门锁，旁边就是灯。

::::screenshot{name="action-buttons-feature" alt="一把锁的磁贴，下面有三个按钮：落地灯、灯带和电影之夜。"}
[动作按钮](/action-buttons)

::::

:::

:::div

**输入一句话，发出去**：发到待办事项清单、手机或语音助手都行。

::::screenshot{name="text-send-feature" alt="购物清单的磁贴，下面有一个文本框和一个发送按钮。文本框里写着牛奶。"}
[发送文本](/text-send)

::::

:::

:::div

**给计时器加一分钟**。茶还没泡好。

::::screenshot{name="timer-adjust-feature" alt="两个厨房计时器的磁贴。茶正在计时，带有减少或增加分钟数的按钮。意面已暂停，按钮是灰色的。"}
[调整计时器](/timer-adjust)

::::

:::

:::div

**让自动化暂停一小时**。到时间它会自己恢复。

::::screenshot{name="automation-actions-feature" alt="两个自动化磁贴：一个已启用，带有运行它和让它打盹一段时间的按钮；另一个在打盹，写着什么时候恢复。"}
[自动化动作](/automation-actions)

::::

:::

:::div

**设闹钟**，直接在仪表盘上就行。

::::screenshot{name="time-set-feature" alt="三个磁贴，分别是闹钟、起床时间和出门时间，下面各有一个时间输入框和一个保存按钮。"}
[设置时间](/time-set)

::::

:::

:::div

**看看开着几盏灯**。选择徽章，就知道是哪几盏。

::::screenshot{name="count-badge" alt="显示开着几盏灯的计数徽章，下面展开了这三盏灯的列表。"}
[计数徽章](/count-badge)

::::

:::

::

#### 需要时才出现的卡片 {#cards-that-only-show-up-when-you-need-them}

电池快没电了，或者有设备不见了一天，卡片就会出现。一切正常？那你就看不到它，仪表盘也清清爽爽。

::div{class="grid gap-x-6 md:grid-cols-2"}

:::screenshot{name="batteries-card" alt="电池徽章，下面是它的卡片，列出快没电的电池。"}
[电池](/batteries-card)

:::

:::screenshot{name="unavailable-devices-card" alt="不可用设备徽章，下面是它的卡片，里面有一个两天前就不见了的卧室窗户传感器。"}
[不可用的设备](/unavailable-devices-card)

:::

:::screenshot{name="failed-integrations-card" alt="失败集成徽章，下面是它的卡片，列出一个没有设置成功的集成、原因，以及一个重新加载按钮。"}
[失败的集成](/failed-integrations-card)

:::

:::screenshot{name="held-automations-card" alt="挂起的自动化徽章，下面是它的卡片，列出一个在打盹的自动化、它什么时候恢复，以及一个唤醒按钮。"}
[挂起的自动化](/held-automations-card)

:::

::

不想自己动手搭？那就添加 **Spook 仪表盘**。这些卡片全在一页上。

::screenshot{name="spook-dashboard" alt="Spook 仪表盘：顶部是徽章，开心的幽灵显示 87%，然后是修复、一个失败的集成、一个不可用的设备、电量低的电池和一个在打盹的自动化，每样各有一张卡片。"}
[Spook 仪表盘](/spook-dashboard)

::

#### 一整面摄像机墙 {#a-wall-of-cameras}

所有摄像机都在一页上。哪台摄像机看到有东西在动，就会跳到最上面，大画面实时显示。

::screenshot{name="camera-wall" alt="摄像机墙：红色的当前活动部件里，前门以大画面实时显示，有人正送来一个包裹，然后是客厅、走廊、车道和花园的静态图像。"}
有人拿着包裹站在门口。[摄像机墙](/camera-wall)

::

[所有卡片和徽章](/dashboards)

### 写代码时有个帮手 {#help-while-you-write-code}

用 Spook 不需要写代码。不过，你要是喜欢 YAML 和模板，这一段就是给你的。

你一边输入，Spook 一边跟着读。看到错误，它会告诉你，而且常常有个按钮可以直接修好。

::screenshot{name="editor-template-check" alt="模板工具里，is_state 检查走廊灯的状态是不是 On。悬停提示说 light.hallway_light 从来不会是 On，问你是不是指 on，还有一个替换为 on 的按钮。"}
灯的状态是 `on`，从来不是 `On`。写成 `On`，这个模板就永远不成立，背锅的却是那盏灯。

::

它还会把设备的名称写在标识符后面，让你知道自己看的是什么。在自动化的 YAML 里，它还会显示每个条件现在成不成立。

::screenshot{name="editor-automation" alt="一个 YAML 格式的自动化。温度计的标识符后面写着名称客厅温度。第一个条件在行号栏里有一个绿色的勾，第二个有一个橙色的叉。"}
第一个条件现在成立，第二个不成立。所以这个自动化现在不会运行。

::

[进一步了解代码编辑器](/code-editor)

### 40 多个主题 {#over-40-themes}

主题会改变 Home Assistant 的颜色，有时连背景也一起换。在你的个人资料里选一个就行。有的很素净，有的更容易看清，有的纯粹是好玩。

::div{class="grid gap-x-6 md:grid-cols-2"}

:::screenshot{name="theme-christmas-dashboard" alt="一个用了 Christmas 主题的 Home Assistant 仪表盘，卡片后面是圣诞老人的雪橇从月亮前飞过，还有一个雪人和一棵树。"}
Christmas

:::

:::screenshot{name="theme-synthwave-dashboard" alt="一个用了 Synthwave 主题的 Home Assistant 仪表盘，卡片后面是霓虹色的日落和棕榈树。"}
Synthwave

:::

:::screenshot{name="theme-cyberpunk-dashboard" alt="一个用了 Cyberpunk 主题的 Home Assistant 仪表盘，卡片后面是霓虹闪烁的城市天际线。"}
Cyberpunk

:::

:::screenshot{name="theme-halloween-dashboard" alt="一个用了 Halloween 主题的 Home Assistant 仪表盘，卡片后面有幽灵、南瓜和一轮满月。"}
Halloween。这还用说。

:::

::

[查看所有主题](/themes)

### 4,000 多个新图标，还有你喜欢的任何图标 {#over-4-000-new-icons-and-any-other-you-like}

Home Assistant 自带很多图标，但不是什么都有。Spook 补上了缺的那些，比如关着的热泵、半开的百叶窗，或者刺猬屋。

::screenshot{name="icons-tab" alt="Spook 面板的图标页面：搜索了 house，每个图标集一个带数量的按钮，以及一个网格，里面是每个图标集里的房子。"}
对，真的有。刺猬住的小屋。

::

**没有你要的**？直接在 Home Assistant 里搜索 Iconify 的 450,000 多个免费图标。选一个，就能用了。

::screenshot{name="icons-iconify-dashboard" alt="一个仪表盘，上面有两个取暖器的磁贴，各用一个来自 Iconify 的图标。"}
两台取暖器，图标来自 Iconify。

::

**自己有图标**？上传就行。你自己的标志也可以。

[浏览图标](/icons)

## AI 里的 Spook {#spook-in-your-ai}

你在用 ChatGPT、Claude、Copilot 或 Grok Bot 吗？把它连接到 Home Assistant，就可以问它你自己家里的事：

> 昨晚走廊的灯为什么亮了？

> 哪些电池快没电了？

> 我想给这个传感器改个名。会弄坏什么？

> 帮我给浴室的排气扇做一个自动化。保存之前先检查一下。

没有 Spook，你的 AI 不太清楚你家是怎么搭起来的。有了 Spook，它可以自己去查。现在，它能替你查或替你做的事有 **215** 件。在 Spook 5 里，是 9 件。

**它能帮你做什么**？

- **解释**：灯为什么亮了，或者自动化为什么没运行。
- **查找**：一盏灯用在哪里，什么坏了，或者什么用电最多。
- **搭建**：一个自动化、一个脚本，或者一整个仪表盘。
- **先试试**：看看一个自动化会做什么，但不真的去做。
- **整理**：给你的设备分好房间，贴上标签，或者起个更好的名称。
- **找点子**：问问你的家还能做什么。Spook 有一千多个点子，会挑出适合你家设备的。

### 你说了算 {#you-are-the-boss}

你的 AI 可以用 Spook 做什么，由你来选。这 215 件事，每一件都有自己的开关。

::screenshot{name="panel-agents-group" alt="Spook 面板里 AI 智能体页面上展开的能源组，AI 智能体能做的每件事各占一行。每行都有一个开关和一个徽章：只查看、可以更改，或者可以覆盖或移除。"}
徽章写明了它能做到哪一步：只查看、更改，还是移除。

::

想让你的 AI 只看，什么都不改？在 Spook 里打开**只让 AI 智能体查看，不许改动**，再为 Home Assistant 自己的工具打开**只读**。[方法在这里](/connect-your-ai-app#choose-what-it-may-do)。

只有管理员能用这些，语音助手拿不到。所以放心，孩子对着音箱大喊，也删不掉你的自动化。

不想让 AI 靠近你的家？没问题。这篇文章里的其他东西，没有 AI 也照样能用。

想用？我们有 16 个 AI 应用的分步指南。[连接你的应用](/connect-your-ai-app)

## 还有 157 个新动作 {#and-157-new-actions}

动作就是自动化替你做的事，比如开灯。Spook 5 给 Home Assistant 添加了 133 个动作。Spook 6 添加了 **290** 个。先看几个新的：

| 你想……                                    | 用这个                                                                 |
| ----------------------------------------- | ---------------------------------------------------------------------- |
| 让灯慢慢变亮，叫你起床                    | [`light.fade`](/light#fade)                                            |
| 让风扇开 20 分钟，然后关掉                | [`fan.turn_on_for`](/fan#turn-on-for)                                  |
| 大声喊一句“开饭了”，再回到放音乐的音量    | [`media_player.announce`](/media-player#announce)                      |
| 在手机上问你一个问题，用按钮回答          | [`mobile_app.ask`](/mobile-app#ask)                                    |
| 记住灯现在的样子，以后再恢复              | [`scene.snapshot`](/scene#snapshot)                                    |
| 半小时后运行一个脚本                      | [`script.run_in`](/script#run-in)                                      |
| 快进 30 秒                                | [`media_player.seek_forward`](/media-player#seek-forward-and-backward) |
| 一次装完所有更新，Home Assistant 自己除外 | [`update.install_all`](/update#install-all-updates)                    |
| 密码输错太多次被封了，给自己的手机解封    | [`http.unban_ip`](/http#unban-ip-address)                              |

它们就在自动化编辑器里，和其他动作放在一起。名称后面带 👻 的，就是 Spook 的。

::screenshot{name="action-light-fade" alt="动作工具，选中了带 👻 的渐变动作，并填好了一个示例。"}
这个动作让卧室的灯在半小时里慢慢变亮。不用写代码。

::

[全部 290 个动作](/actions)

## 还有这些新东西 {#also-new}

- **帮你搞定新设备**。Spook 在你的网络上看到它认识的设备，而你还没设置时，会告诉你需要哪个集成。[发现设备](/discovery)
- **四个新的辅助元素**。[数东西](/count)。记得[换滤网](/recurring-task)。让客人看到门锁的状态，[但开不了锁](/read-only-copy)。把[属性变成传感器](/attribute-as-sensor)。
- **全新的网站**。你现在看的就是。它有 200 多页，九种语言，连截图都是你的语言。从[导览](/tour)开始吧。

## 装上它 {#get-it}

**第一次用 Spook**？[安装方法在这里](/installation)。几分钟就好。

**已经有 Spook 5**？你的自动化会照常工作。有两件事要知道：

1. 你需要 Home Assistant 2026.12.1 或更新的版本。
2. 你已经在 AI 应用里用 Spook 了？那你可能需要在设置里选择一次 **Spook**。[方法在这里](/updating#ai-agents-select-spook)。

看不到新卡片？重新加载页面，或者重启手机上的应用。

然后打开 Spook，看看你的数字。我很好奇：你的是多少？

../Frenck
