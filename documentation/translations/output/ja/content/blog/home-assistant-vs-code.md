---
# GENERATED FILE. Do not edit: the next translation run overwrites it.
# Translated by a machine from documentation/content/blog/home-assistant-vs-code.md.
# Something wrong? Report it, and it is fixed in what the machine works from:
# https://github.com/frenck/spook/issues/new/choose (see documentation/translations/corpus/README.md).
title: Home Assistant用のSpookがVS Codeにやってきます
description: SSHもSambaも使わずに、VS CodeでHome Assistantを編集できます。サインインすれば、すべてのファイル、オートメーション、ダッシュボードが開けます。Spook 6.2の新機能で、GitHub Copilotにも対応しています。
date: 2026-12-28
kind: release
tags: [release]
translate: true
---

**VS Codeでは**：家のアドレスを入力して、サインインすれば完了です。すべてのファイル、オートメーション、ダッシュボードが、そのままエディタに並びます。

**オートメーションでは**：履歴を知っている新しい条件と、天気を知っているトリガーと条件が加わりました。今日、裏口のドアは開いていた？今夜は氷点下になる？テンプレートは要りません。

## VS CodeでHome Assistant {#home-assistant-in-vs-code}

UIよりエディタのほうが好きな人もいます。そういう人のためのものです。

**Spook for Home Assistant**は、Visual Studio Code用の無料の拡張機能です。Home Assistantのファイル、オートメーション、スクリプト、ダッシュボードを、SSHもSambaも使わずにVS Codeから編集できます。

### 一番いいところ：サインインするだけ {#the-best-part-just-sign-in}

SSHなし。Sambaなし。ファイル共有もなし。家のアドレスを入力してサインインすれば、もう中にいます。

しかも、全部そろっています。

- **すべてのファイル**。家の設定フォルダーを丸ごと、開いて、編集して、検索できます。開けないのは、データベース、バックアップ、サインイン情報が保存されている場所だけです。
- **オートメーション、スクリプト、シーン**。UIで作ったものも含みます。長いファイルをスクロールする必要はなく、1つずつ名前で開けます。
- **ダッシュボード**。UIで作ったものも含みます。それらは、そのまま開けるファイルには入っていませんでした。入力している間も、AIが作業している間も変わる、ライブプレビュー付きです。プレビューの中でカードをドラッグすれば、目の前でYAMLが変わります。

パソコンでも、ブラウザーでも、Studio Code Serverでも動きます。

::screenshot{name="vscode-sidebar" alt="VS CodeのHome Assistantサイドバー。家と、そのオートメーション、スクリプト、ダッシュボード、シーン、その下にデバイスとエンティティ。"}
UIで作ったものすべてが、1つのリストに。

::

[VS CodeにSpookをインストールする](/vscode-installation)

### 家のことを知っています {#it-knows-your-home}

照明の名前を入力すると、残りはSpookが補います。センサーにカーソルを合わせると、値が見えます。条件の横には、今それが満たされているかどうかが出ます。

::screenshot{name="vscode-hallway" alt="VS Codeのオートメーション「人が通ったら廊下の照明」。Spookが現在の値12 lxと、条件の横に緑のチェックを表示しています。"}
廊下は12 lxです。ルールは20未満。だから、この条件は満たされています。

::

間違えたときは、保存する前にSpookが知らせます。たいていは、直し方も用意しています。

[編集について詳しく](/vscode-editing)、[ライブの値について詳しく](/vscode-live-values)

### ライブプレビューを見ながらダッシュボードを編集 {#edit-your-dashboard-with-a-live-preview}

左にYAML、右に実際のダッシュボード。自分のテーマ、自分のカード、自分の家の値がそのまま出ます。

- **入力すると**、プレビューも一緒に変わります。
- **AIに任せて**、ダッシュボードがどうなるかを見られます。気に入らなければ、元に戻せます。
- **ドラッグアンドドロップ**でプレビューのカードを動かすことも、カードのダイアログで変えることもできます。YAMLがそれに続き、コメントは元の場所に残ります。

保存するまで、家では何も変わりません。プレビューで照明を選択しても、選択されるのはカードだけです。照明そのものは、そのままです。

::screenshot{name="vscode-live" alt="VS Codeで開いたダッシュボード「廊下」。左にYAML、右に実際のダッシュボードがあります。カーソルは廊下の照明のカードにあり、ダッシュボードではそのカードが枠で囲まれています。下の隅に小さなおばけがいます。"}

::

[ダッシュボードについて詳しく](/vscode-dashboards)

### オートメーションが動かなかったのはなぜ？ {#why-did-my-automation-not-run}

昨夜の実行を開いて、どの行で止まったかを見られます。今オートメーションが何をするかを聞くこともできます。Spookは1ステップずつ教えてくれて、何も操作しません。

::screenshot{name="vscode-run" alt="VS Codeでのオートメーション「人が通ったら廊下の照明」の実行記録。YAMLの横に、トリガーが発火し、照度の条件が満たされ、照明のアクションまで到達したことが表示されています。"}

::

[デバッグについて詳しく](/vscode-debugging)

### AIに任せたい？GitHub CopilotはもうHome Assistantを知っています {#rather-let-ai-do-it-github-copilot-knows-home-assistant-now}

それもSpookが手伝います。Spookはすでに、家で仕事をするための200以上のツールをAIエージェントに渡しています。それがSpook 6の目玉で、ChatGPT、Claude、Copilot、Grok Botで使えます。

これからは、VS CodeのGitHub Copilotがそのすべてを最初から使えます。拡張機能をインストールして、オートメーションを開いて、聞いてみてください。

> これだと、日の出のあとも廊下の照明がついたままになることはある？

CopilotはHome Assistantの仕組みを知っていて、今の作業を見て、自分のYAMLを見せる前にチェックできます。Home AssistantのMCPサーバーを使っている場合は、SpookがCopilotを家にもつなぎます。トークンをコピーする必要はありません。

::screenshot{name="vscode-assistance" alt="オートメーションの上に開いたVS CodeのSpook: AI アシスタンス…。Home Assistant by Spook、ガイド付きのワークフロー、home-assistantスキル、編集の指示、エディタのツール、CopilotとMCP、そしてほかのアプリ向けのスキルが並んでいます。"}
CopilotがSpookから受け取るものすべてが、1つのリストに。

::

[Copilotについて詳しく](/vscode-copilot)

## 履歴を知っている条件 {#conditions-that-know-history}

普通の条件は、今を見ます。これらの条件は、振り返ります。今日、裏口のドアは開いていた？テンプレートも、追加のヘルパーも要りません。

::screenshot{name="condition-was" alt="オートメーションエディタで選択したWasの条件。直近1時間に玄関のドアか裏口のドアが開いていたかを確認します。"}
直近1時間に玄関のドアか裏口のドアが開いていたときだけ。

::

| 知りたいこと                          | 使うもの                                                  |
| ------------------------------------- | --------------------------------------------------------- |
| 今日、裏口のドアは開いていた？        | [状態だった](/other-features#was)                         |
| 今日、暖房が動いていたのは2時間未満？ | [状態だった時間](/other-features#time-spent)              |
| 玄関のドアは何回開いた？              | [状態になった回数](/other-features#how-often)             |
| 食洗機が最後に動いたのはいつ？        | [最後に状態だったとき](/other-features#last-time)         |
| 今日は25度より暖かかった？            | [値の履歴](/other-features#value-history)                 |
| 先週より電気を多く使った？            | [値の履歴](/other-features#value-history)、比較対象を設定 |

[履歴について詳しく](/other-features#history)

## 天気を知っているトリガーと条件 {#triggers-and-conditions-that-know-the-weather}

風が来る前にオーニングを閉じます。今夜氷点下になるなら、メッセージを送ります。雨が降るなら、スプリンクラーは止めたままにします。

予報はSpookが見ます。全部で8つあり、それぞれトリガーとしても条件としても使えます：雨、雪、雷、気温、風、UV、雨の降らない時間帯、そしてそれ以外のすべてに使えるものです。

::screenshot{name="trigger-temperature-expected" alt="オートメーションエディタで選択したTemperature expectedのトリガー。自宅の予報で、今夜0 °Cより下の気温が出てきたときに発火します。"}
今夜は氷点下になります。植物に覆いをかける時間です。

::

**洗濯物はいつ外に干せる？** 新しいアクションが、十分に長く雨が降らず、風も強すぎない最初の時間帯を見つけます。

::screenshot{name="action-spook-find-weather-window" alt="自宅の予報について、今後12時間、風速40 km/h未満で3時間雨が降らない条件でFind a weather window 👻を実行したアクションツールと、その下のレスポンス。時間帯の始まりと終わりが表示されています。"}

::

[天気について詳しく](/other-features#weather-expected)

## ほかにも新しいこと {#also-new}

- **決して動かないオートメーション**。問題なく読み込まれるのに、毎回失敗するステップがあります。Spookはそれをオートメーション、スクリプト、シーンから見つけて、何を変えればいいかを伝えます。
- **Matter**。ZigbeeやZ-Waveのデバイスがオフラインになると、Spookはこれまでも知らせていました。これからはMatterでも知らせます。
- **無視できる自作の修復**。オートメーションで自分の修復を作っていますか？これからは、それをほかの人が無視できるようにできます。
- **もっと広く**。大きな画面では、Spookのパネルが画面をより広く使います。
- **システムの仕事を減らしました**。Spookが起動時にすることが減り、変わっていないブループリントは読み直さなくなりました。
- **もっと多くの言語で**。新しいものはすべて、37の言語に翻訳されています。

## 手に入れる {#get-it}

**Spook 6を使っていますか？** 更新すれば完了です。

**Spookは初めてですか？** [インストール方法はこちら](/installation)。数分で終わります。

**VS Codeで使うには**、拡張機能もインストールします。VS Codeの拡張機能で**Spook for Home Assistant**を検索してください。サインインは管理者として行います。[手順はこちら](/vscode-installation)。

Home Assistant 2026.12.1以降が必要です。

../Frenck
