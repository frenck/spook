# Confira o destino

## Rascunho aberto na barra lateral do Home Assistant

O **salvamento automático** mantém um rascunho local. **Comparar com a versão salva** mostra o que mudaria. Pressione **Ctrl+S** (Mac **⌘S**) para publicar no Home Assistant. Os comentários e a formatação podem desaparecer quando o Home Assistant salva o documento. Encontre as alterações não publicadas em **Home Assistant → Rascunhos locais**.

## Arquivo aberto no Explorador

O **salvamento manual ou automático** grava diretamente no arquivo. Em um espaço de trabalho de configuração remota, isso altera o arquivo na sua casa. Em uma pasta local vinculada, altera a cópia local.

## Verificações antes de salvar

Em um espaço de trabalho confiável, a validação e as verificações de templates são automáticas por padrão. O Spook envia as edições não salvas à casa conectada para validação. As verificações de templates incluem comentários no rascunho gerenciado ou nas seções compatíveis de automações e scripts de arquivos vinculados ou remotos. Essas verificações não salvam seu trabalho nem executam ações.

Para mudar para verificações manuais, procure `@ext:frenck.spook checkOnEdit` nas configurações. Desative `spook.validation.checkOnEdit` e `spook.templates.checkOnEdit`.
