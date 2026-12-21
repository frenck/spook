# 照明のアクションを試す

オートメーションのステップで `action:` の後にカーソルを置き、**Ctrl+Space** を押すと候補が表示されます。ホームに接続している場合、そのホームのアクションやエンティティが候補になります。

```yaml
actions:
  - action: light.turn_on
    target:
      entity_id: light.hallway
    data:
      brightness_pct: 75
```

**light.turn_on** にマウスを合わせてアクションの動作を確認し、**brightness_pct** で値の範囲を確認できます。例のエンティティを自分のホームのものに置き換えてください。

インクルードパス上で **F12** を押すと、オフラインでも対象のファイルを開けます。
