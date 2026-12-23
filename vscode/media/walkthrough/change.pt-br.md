# Teste uma ação de iluminação

Em uma etapa de uma automação, coloque o cursor após `action:` e pressione **Ctrl+Espaço** para ver sugestões. Uma casa conectada fornece suas próprias ações e entidades.

```yaml
actions:
  - action: light.turn_on
    target:
      entity_id: light.hallway
    data:
      brightness_pct: 75
```

Passe o mouse sobre **light.turn_on** para ver o que a ação faz e sobre **brightness_pct** para ver o intervalo de valores. Substitua a entidade de exemplo por uma da sua casa.

Pressione **F12** em um caminho de inclusão para abrir o arquivo mesmo offline.

## Ver verificações em tempo real

Confira uma condição com dados da casa durante a edição. O corredor marca 12 lx, abaixo do limite de 20 lx.

![Automação do corredor no VS Code com iluminação atual e condição atendida](../../showcase/hallway.png)
