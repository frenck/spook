# 试试照明动作

在自动化步骤中，将光标放在 `action:` 后面，按 **Ctrl+空格** 获取建议。连接家庭后，建议会包含该家庭的动作和实体。

```yaml
actions:
  - action: light.turn_on
    target:
      entity_id: light.hallway
    data:
      brightness_pct: 75
```

将鼠标悬停在 **light.turn_on** 上可查看动作的用途，悬停在 **brightness_pct** 上可查看取值范围。请将示例实体替换为自己家庭中的实体。

在引用路径上按 **F12** 即可打开对应文件，离线时也能使用。
