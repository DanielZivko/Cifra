# Prompt de Implementação — Melhorias do app Cifra

> **Para o modelo de IA que vai executar este documento:** leia o arquivo inteiro antes de escrever qualquer código. Ele contém 11 melhorias/correções para o app **Cifra** (React 19 + TypeScript + Vite + Zustand + Dexie, empacotado com **Tauri** para macOS/Windows e **Capacitor** para Android/iOS). As tarefas estão organizadas em **etapas**, e a execução deve seguir o protocolo abaixo.

---

## 0. Protocolo de trabalho (obrigatório)

1. **Explore antes de agir.** Antes de cada etapa, leia os arquivos citados nas "Pistas no código" e encontre a causa real do problema. As pistas são pontos de partida, não verdades absolutas — confirme no código.
2. **Planeje cada etapa.** No início de cada etapa, escreva um plano curto: causa raiz encontrada, arquivos que vão mudar, abordagem escolhida e riscos. Se houver uma decisão de produto ambígua, **pergunte ao usuário antes de implementar**.
3. **Uma etapa por vez.** Não avance para a próxima etapa sem terminar e validar a atual. Dentro de cada etapa, implemente um item por vez.
4. **Corrija a causa, não o sintoma.** Prefira soluções gerais e limpas a remendos para casos específicos. Não encha o código de `if`s para casos isolados.
5. **Mantenha o padrão do projeto.** Siga a arquitetura, os nomes, o estilo (Tailwind, componentes em `src/ui/components`, estado em `src/store/useCifraStore.ts`) e a língua da interface (português) que já existem.
6. **Valide sempre.** Ao final de cada item rode:
   - `npm run typecheck`
   - `npm test` (adicione/atualize testes em `tests/` quando a lógica for testável — principalmente nas etapas 2 e 3)
   - Se possível, `npm run build`.
7. **Não quebre outras plataformas.** Toda alteração deve funcionar em macOS (Tauri), Web, Android e iOS (Capacitor). Quando algo for específico de uma plataforma, isole com detecção de plataforma (ver `src/platform/tauriBridge.ts` e `@capacitor/core`).
8. **Relate ao fim de cada etapa:** o que mudou (arquivos), como testar manualmente, e qualquer pendência. Depois **aguarde a confirmação do usuário** para seguir para a próxima etapa.
9. Não faça commit/push nem bump de versão sem o usuário pedir.

### Visão geral das etapas

| Etapa | Tema | Itens |
|---|---|---|
| 1 | Bugs críticos de estabilidade e fluxo de edição | 1.1, 1.2 |
| 2 | Editor de compassos | 2.1 |
| 3 | Renderização de acordes | 3.1 |
| 4 | Mobile / Android / Touchscreen | 4.1, 4.2, 4.3, 4.4 |
| 5 | Novas funcionalidades | 5.1, 5.2, 5.3 |

A ordem prioriza: primeiro bugs que bloqueiam o uso, depois correções de comportamento do editor, depois renderização, depois a experiência mobile e, por último, funcionalidades novas.

---

## ETAPA 1 — Bugs críticos de estabilidade e fluxo de edição

### 1.1 App trava no macOS após dar play/pause no áudio

**Problema relatado:** às vezes o app trava no macOS depois de dar play e pause no áudio de uma música. É preciso fechar e abrir o app de novo. Enquanto está travado, só o botão **"Sincronizando"** (sincronização com Google Drive) fica ativo e nada mais pode ser clicado.

**Comportamento esperado:** play/pause nunca pode congelar a interface. A sincronização com o Google Drive deve rodar em segundo plano sem bloquear a UI e sem ficar presa no estado `syncing`.

**O que investigar:**
- Se play/pause dispara uma alteração na música (ex.: salvar posição, pontos de sync, metadados de áudio) que agenda uma sincronização, e se isso causa um loop (salvar → sync → atualizar store → salvar...).
- Se algum overlay/modal/estado de "carregando" cobre a tela durante a sincronização (o que explicaria "não consigo clicar em nada").
- Promessas que nunca resolvem (ex.: `fetch` sem timeout, lock/mutex não liberado em caso de erro, `finally` ausente), fazendo `status` ficar em `'syncing'` para sempre.
- Trabalho pesado síncrono na thread principal (hash/serialização de músicas grandes, blobs de áudio, processamento WSOLA de pitch) disparado no play/pause.
- Interação entre `audioController` e o WebView do Tauri (ex.: `AudioContext` suspenso/retomado repetidamente).

**Pistas no código:** `src/ui/components/GoogleSyncButton.tsx` (estado `syncing`), `src/sync/syncEngine.ts`, `src/sync/useGoogleSyncStore.ts`, `src/sync/googleDriveClient.ts`, `src/audio/audioController.ts`, `src/audio/wsolaPitchShifter.ts`, `src/ui/components/PlayerDock.tsx`.

**Critérios de aceitação:**
- Reproduzir o bug (ou explicar a causa provável com evidência no código) antes de corrigir.
- Play/pause repetido (dezenas de vezes) não trava a UI.
- O estado de sincronização sempre sai de `syncing` (sucesso, erro ou timeout), e erros são exibidos sem bloquear a interface.
- Sincronização nunca bloqueia cliques no restante do app.

---

### 1.2 Scroll "pula" para cima ao concluir edição de texto clicando em um compasso

**Problema relatado:** ao editar um texto (ex.: texto de seção, anotação, título) e concluir a edição clicando em cima de um compasso, o app faz o scroll subir, mudando a posição da visualização e atrapalhando o fluxo de escrita.

**Comportamento esperado:** ao sair da edição de texto (por clique em compasso, Enter, Esc ou blur), a posição de scroll deve permanecer exatamente onde estava. O compasso clicado apenas recebe o cursor/seleção.

**O que investigar:**
- Chamadas de `focus()` sem `{ preventScroll: true }` em elementos fora da área visível (ex.: um input oculto/handler de teclado no topo da página).
- `scrollIntoView`/ajustes de `scrollTop` disparados quando o cursor muda.
- Re-render que desmonta/remonta o container de scroll ou altera a altura do conteúdo temporariamente (fazendo o navegador "resetar" o scroll).

**Pistas no código:** `src/ui/sheet/SheetCanvas.tsx`, `src/ui/keyboard/useKeyEngine.ts`, `src/ui/components/Inspector.tsx`, `src/App.tsx`.

**Critérios de aceitação:**
- Editar texto em qualquer ponto da partitura (inclusive no fim de uma música longa) e clicar em um compasso não altera o scroll.
- O auto-scroll que já existe propositalmente (ex.: seguir o cursor com setas do teclado ou seguir a reprodução) continua funcionando.

---

## ETAPA 2 — Editor de compassos

### 2.1 Inserir compasso **depois** do compasso selecionado + transferir quebra de linha

**Problema relatado:** o botão "adicionar compasso" (e o atalho `Ctrl+Shift+=`) insere o novo compasso **antes** do compasso/célula selecionada.

**Comportamento esperado:**
1. O novo compasso deve ser inserido **à frente (depois)** do compasso que contém a célula selecionada. O cursor vai para o novo compasso.
2. Se o compasso selecionado tiver **quebra de linha** (`lineBreakAfter === true`), essa quebra deve ser **removida** dele e **aplicada ao novo compasso** (que agora é o último daquela linha). Assim a quebra continua no fim da linha.
3. Avalie se a mesma lógica deve valer para outras propriedades "de fim de compasso" (ex.: barra final/`rightBarline` como `double`/`repeat-end`, finais de casa, marcações D.S./Coda à direita). Se for o caso, **pergunte ao usuário antes** de alterar esse comportamento — o requisito obrigatório é apenas a quebra de linha.

**Pistas no código:**
- `src/store/useCifraStore.ts` → `insertMeasureAt` (hoje faz `splice(index, 0, ...)` com `index = cursor.measureIndex`).
- `src/ui/components/Toolbar.tsx` (~linha 822) e `src/ui/keyboard/useKeyEngine.ts` (~linha 313) chamam `insertMeasureAt(cursor.measureIndex)`.
- Estado de quebra de linha: `lineBreakAfter` em `src/core/model/types.ts` e `getMeasureLineBreakState` em `src/core/model/defaults.ts` (atenção às quebras **automáticas** de seção, onde `lineBreakAfter === false` significa quebra suprimida — preserve essa semântica).
- Verifique se há outras chamadas de `insertMeasureAt` (ex.: menus de contexto, Inspector) e se elas devem manter "inserir antes" — se fizer sentido, crie uma ação explícita (`insertMeasureAfter`) em vez de mudar o significado da existente.

**Critérios de aceitação:**
- Testes unitários cobrindo: inserção no meio, no último compasso, em compasso com quebra manual, com quebra automática de seção e com quebra suprimida.
- Undo/redo continua funcionando com uma única operação.

---

## ETAPA 3 — Renderização de acordes

### 3.1 Alinhamento vertical de extensões em acordes menores com baixo (ex.: `G-6/Bb`)

**Problema relatado:** em alguns acordes menores com baixo, como `G-6/Bb`, o `-6` fica muito para cima. O `-` deveria ficar alinhado mais ao **centro vertical** da nota principal (raiz), e o `6` poderia descer um pouco.

Exemplos do problema na mesma partitura: `G-6/Bb` aparece com o `-6` alto e "solto" da raiz, enquanto `B-` e `F#-7` (sem baixo) ficam corretos.

**Instrução do usuário (importante):** faça uma **pesquisa extensa** de quais acordes apresentam esse problema, identifique os **problemas fundamentais** do posicionamento e corrija de forma **fundamental**, **sem poluir o código com muitas alterações específicas**.

**Como abordar:**
1. Monte uma matriz de casos e renderize cada um (ex.: via teste que gera o scene/layout ou uma página de debug temporária): `G-`, `G-6`, `G-7`, `G-6/Bb`, `G-7/F`, `G-/F`, `G-Δ7/F#`, `G6/B`, `G7/B`, `Gø/Db`, `Go7/Bb`, `G7(9)/B`, `G7sus/A`, `GΔ7/B`, `G-11/C`, `G7#5/B`, etc.
2. Compare o posicionamento vertical do símbolo de qualidade (`-`, `ø`, `o`, `Δ`) e das extensões **com** e **sem** baixo. Identifique a regra que está divergindo (provavelmente o layout "empilhado" de acorde com baixo eleva toda a coluna de qualidade/extensão em vez de manter a qualidade ancorada na altura da raiz).
3. Defina uma regra única e consistente, por exemplo:
   - o símbolo de qualidade (`-`, `ø`, `o`, `Δ`) sempre ancorado na mesma altura relativa à raiz, com ou sem baixo;
   - extensões numéricas posicionadas por uma métrica comum (proporção do tamanho da fonte da raiz), não por ajustes por acorde;
   - o baixo (`/Bb`) se acomoda abaixo, sem empurrar a qualidade para cima.
4. Centralize as constantes de posicionamento (ratios) em um único lugar.

**Pistas no código:** `src/core/render/layoutEngine.ts` (funções de layout de acorde empilhado por volta das linhas 150–400: `slashHeightRatio`, `parts.kind === 'slash-only'`, comentário sobre "chordType / extensions / slash bass stacked"), `src/core/render/glyphs.ts`, `src/core/chord/chordEngine.ts` (parsing das partes do acorde). Verifique também se o exportador `src/core/pdf/pdfExporter.ts` usa o mesmo layout (o PDF deve ficar igual à tela).

**Critérios de aceitação:**
- `G-6/Bb` e similares: `-` alinhado na altura usada em `G-6` sem baixo; `6` levemente mais baixo que hoje.
- Nenhuma regressão visual nos acordes que hoje estão corretos (documente antes/depois para a matriz de casos).
- Testes de snapshot/coordenadas para os casos principais.

---

## ETAPA 4 — Mobile / Android / Touchscreen

### 4.1 Interface sobreposta às barras do sistema (safe areas)

**Problema relatado:** no celular, os limites da interface ficam sobrepostos à barra de notificações (topo) e à barra de botões/navegação (embaixo) do sistema.

**Comportamento esperado:** nenhuma parte da UI (toolbar, sidebar, player, modais, botões) fica escondida atrás da status bar, notch/câmera ou barra de navegação, em Android e iOS, em retrato e paisagem.

**Como abordar:**
- O `index.html` já usa `viewport-fit=cover`; aplique `env(safe-area-inset-top/right/bottom/left)` nos containers raiz e nos elementos fixos (toolbar superior, `PlayerDock`, modais em tela cheia, `StageViewBar`, `StageMiniPlayer`).
- No Android (Capacitor 7 / Android 15 edge-to-edge), o WebView pode não reportar `env(safe-area-inset-*)` corretamente. Avalie usar o plugin oficial `@capacitor/status-bar` (ou configuração nativa em `android/app/src/main/.../MainActivity` / `styles.xml`) e, se necessário, injetar os insets como variáveis CSS.
- Revise `capacitor.config.json` (`ios.contentInset`).

**Pistas no código:** `index.html`, `src/index.css`, `src/App.tsx`, `src/ui/components/Toolbar.tsx`, `PlayerDock.tsx`, `Modals.tsx`, `android/`, `ios/`, `capacitor.config.json`.

**Critérios de aceitação:** testado (ou descrito como testar) em emulador Android com navegação por gestos e por 3 botões, e em iPhone com notch; nada fica encoberto.

---

### 4.2 Download de MP3 do YouTube não funciona no Android

**Problema relatado:** no celular e no tablet Android não é possível baixar o MP3 da música a partir do YouTube. No macOS funciona normalmente.

**Ponto de partida da investigação:** `src/audio/ytCacheManager.ts` faz `fetch('/api/yt-cache/download')`. Esse endpoint parece ser servido por `src/server/ytCachePlugin.ts` (plugin do servidor Vite) e/ou pelo backend Tauri (`src-tauri/`). No Android, o app roda a partir de arquivos estáticos dentro do Capacitor, **sem esse servidor**, então o endpoint provavelmente não existe lá.

**O que fazer:**
1. Confirme a causa (inspecione como o macOS resolve esse endpoint — Tauri command, sidecar `yt-dlp`, etc. — e o que acontece no Android).
2. Proponha ao usuário a solução **antes de implementar**, com prós e contras. Opções possíveis: um plugin nativo Capacitor que faça o download/extração no dispositivo; um serviço remoto próprio; ou outra abordagem. Considere limitações técnicas, termos de uso do YouTube e políticas da Play Store, e deixe isso claro na proposta.
3. Enquanto não houver suporte, a UI no Android deve informar claramente que o recurso não está disponível, em vez de falhar silenciosamente.

**Pistas no código:** `src/audio/ytCacheManager.ts`, `src/server/ytCachePlugin.ts`, `src/audio/useSongAudioLoader.ts`, `src/audio/linkParser.ts`, `src/platform/tauriBridge.ts`, `src-tauri/`, `vite.config.ts`, `android/`.

**Critérios de aceitação:** causa raiz documentada; solução aprovada e implementada (ou fallback claro na UI); macOS continua funcionando.

---

### 4.3 Controles inacessíveis em telas touchscreen

**Problema relatado:** em dispositivos touchscreen não é possível usar alguns controles de setlist, como **renomear setlist** e **arrastar músicas para cima/baixo** na setlist. Esses controles poderiam ser acessíveis por **clicar e segurar (long press)**. Além disso, o usuário pede uma **varredura geral** do app em busca de outras funções que dependem demais de atalhos de teclado, duplo clique, botão direito ou hover.

**Como abordar:**
1. Setlists (`src/ui/components/Sidebar.tsx`): hoje usam `onDoubleClick` (renomear, ~linha 731), `draggable`/`onDragStart` (HTML5 Drag and Drop, que **não funciona com toque**, ~linha 852) e `onContextMenu`.
   - Implemente reordenação com **Pointer Events** (funciona em mouse e toque), ativada por long press (~400–500 ms) ou por uma alça de arraste visível, com feedback visual e auto-scroll da lista.
   - Long press em setlist/música abre um menu de ações (Renomear, Excluir, Mover, etc.) equivalente ao menu de contexto.
   - Crie um hook reutilizável (ex.: `useLongPress`) em vez de lógica duplicada.
2. Varredura: liste **todas** as ações que só existem via teclado (`src/ui/keyboard/useKeyEngine.ts`), duplo clique (ex.: `handleBarlineDoubleClick` em `SheetCanvas.tsx`), botão direito ou hover (tooltips/botões que só aparecem no hover). Apresente essa lista ao usuário com a proposta de alternativa touch para cada uma e implemente as aprovadas (ex.: botões na Toolbar/Inspector, menus de long press).
3. Garanta alvos de toque com no mínimo ~44×44 px.

**Critérios de aceitação:** renomear setlist, reordenar músicas e acessar ações de contexto funcionam por toque no Android/iOS e continuam funcionando com mouse no desktop; lista da varredura entregue.

---

### 4.4 Botão TAP gigante no celular durante a criação de pontos de sincronização

**Problema relatado:** ao criar pontos de sincronização da música (tap), em Android e iPhone o botão de TAP deve ficar **muito grande**, ocupando quase a tela inteira, para que o usuário possa ouvir a música e tocar na tela **sem precisar olhar para o celular**.

**Comportamento esperado:**
- Em telefones/tablets touch, ao entrar no modo de sincronização por tap, exibir uma área de TAP em tela (quase) cheia.
- Deixar livres apenas os controles essenciais: pausar/retomar a música e parar/sair da sincronização (e, se já existir, desfazer o último tap).
- Feedback a cada toque (flash visual e, se disponível, vibração leve via API nativa/`navigator.vibrate`).
- Usar `onPointerDown` (não `onClick`) para mínima latência, evitar zoom/seleção por duplo toque (`touch-action: manipulation`) e respeitar safe areas (item 4.1).
- No desktop, manter o comportamento atual.

**Pistas no código:** `src/core/sync/tapTempo.ts`, `src/core/sync/beatSyncEngine.ts`, `src/ui/components/PlayerDock.tsx`, `src/ui/components/Modals.tsx`, `src/ui/components/Inspector.tsx`, `src/ui/keyboard/useKeyEngine.ts` (procure onde o tap é acionado hoje).

**Critérios de aceitação:** em telas touch o TAP ocupa a maior parte da tela; taps registram com precisão igual ou melhor que antes; pausar e sair continuam acessíveis.

---

## ETAPA 5 — Novas funcionalidades

### 5.1 Painel de Configurações + opção de sincronizar áudios no Google Drive

**Pedido:** criar um **painel de configurações** onde o usuário possa escolher se quer sincronizar os **arquivos de áudio locais** e os **MP3 baixados do YouTube** em uma pasta dentro do Google Drive dele. Por padrão essa sincronização fica **desligada** (como hoje, em que ela não existe); a opção é para quem quiser.

**Como abordar:**
1. Verifique se já existe algum painel/modal de configurações; se existir, estenda-o. Se não, crie um painel de Configurações acessível pela Toolbar/Sidebar, já estruturado para receber outras opções no futuro (persistido localmente).
2. Opção: "Sincronizar arquivos de áudio com o Google Drive" (padrão: desligado). Quando ligada:
   - Enviar os áudios locais (`localAudioPersistence`) e os MP3 em cache do YouTube para uma pasta dedicada no Drive (ex.: `Cifra/Audio`), sem duplicar arquivos (use hash/ID estável).
   - Em outro dispositivo, baixar sob demanda o áudio quando a música for aberta (ou opção de baixar todos).
   - Mostrar progresso e espaço usado; uploads grandes não podem bloquear a UI (ver item 1.1).
3. Hoje o `syncEngine.ts` remove de propósito as referências de áudio local antes de enviar (`localAudioId`, `localFileName`). Ajuste para que, com a opção ligada, a música guarde uma referência ao arquivo no Drive; com a opção desligada, o comportamento atual permanece idêntico.
4. Ao desligar a opção, pergunte se o usuário quer manter ou apagar os áudios já enviados ao Drive.
5. Verifique se os escopos OAuth atuais (`src/sync/googleConfig.ts`, `googleAuth.ts`) permitem isso (ex.: `drive.file`); se for necessário mudar escopo, avise o usuário antes.

**Pistas no código:** `src/sync/syncEngine.ts`, `src/sync/googleDriveClient.ts`, `src/sync/googleConfig.ts`, `src/sync/googleAuth.ts`, `src/audio/localAudioPersistence.ts`, `src/audio/ytCacheManager.ts`, `src/store/db.ts`, `docs/GOOGLE_DRIVE_SYNC_SETUP.md`.

**Critérios de aceitação:** opção desligada por padrão sem nenhuma mudança de comportamento; ligada, um áudio adicionado em um dispositivo toca em outro após sincronizar.

---

### 5.2 Filtros e ordenação na lista "Todas as músicas"

**Pedido:** na aba **"Todas as músicas"**, permitir:
- **Filtros de visualização:** por **artista** e por **estilo**.
- **Ordenação:** ordem **alfabética**, ordem de **BPM**, **última visualização** e **editado pela última vez**.

**Como abordar:**
- Controles compactos acima da lista (dropdowns/chips), combináveis com a busca existente (se houver).
- Permitir inverter a direção da ordenação (crescente/decrescente).
- Persistir a última escolha do usuário.
- Verifique se os campos necessários existem no modelo (`src/core/model/types.ts`): artista/compositor, estilo, BPM, data de última visualização e de última edição. Se "última visualização" não for registrada hoje, crie o campo e atualize-o ao abrir uma música — com cuidado para **não** disparar sincronização/alteração de "editado" só por abrir a música (guarde de preferência localmente).
- Músicas sem o campo (ex.: sem BPM ou sem artista) vão para o fim da lista / grupo "Sem artista".
- Interface usável também em touch (ver item 4.3).

**Pistas no código:** `src/ui/components/Sidebar.tsx` (aba "Todas as músicas", ~linha 404–436), `src/store/useCifraStore.ts`, `src/store/db.ts`, `src/core/model/types.ts`.

**Critérios de aceitação:** filtros e ordenações funcionam combinados, com bom desempenho em bibliotecas grandes (milhares de músicas importadas do iReal Pro).

---

### 5.3 Botão "Destacar símbolos de forma" (marca-texto) no modo visualizador

**Pedido:** no **modo visualizador**, adicionar na barra superior um botão de função "destacar símbolos de forma", **somente com ícone de marca-texto** (ex.: `Highlighter` do `lucide-react`). Ao clicar, o usuário escolhe entre as cores **Amarelo, Laranja, Verde ou Azul** (tons claros/pastel, lembrando marca-texto). Então **todas as marcas de forma da música** ficam com um "rabiscado" de marca-texto por trás.

**Elementos que devem receber o destaque:** sinais de Segno, Coda, "To Coda", "D.S. al Coda", "D.C. al Fine", Fine, ritornelos (barras de repetição), contagem de repetições (ex.: "3x"), números de casa (finais 1, 2, 3...), e demais marcações de navegação/forma existentes no app.

**Referência visual (imagem enviada pelo usuário):** o destaque é um traço largo e semitransparente, de bordas levemente irregulares, como uma caneta marca-texto real passada atrás do símbolo — **não** um retângulo sólido perfeito. Ex.: atrás do ícone de Segno no início da seção A, atrás de "To Coda ⊕" e atrás de "D.S. al Coda".

**Como abordar:**
- O destaque é **apenas de visualização** (não altera os dados da música); a escolha de cor/ligado-desligado pode ser persistida como preferência do usuário.
- Opções do seletor: as 4 cores + "Desligado".
- Implemente no pipeline de render: marque no scene graph (`src/core/render/sceneTypes.ts`) quais elementos são "de forma" e desenhe o destaque por trás deles numa camada inferior — uma única solução genérica, sem casos especiais por símbolo.
- Gere o formato "rabiscado" de forma determinística (mesmo desenho a cada render, sem "tremer"), por exemplo um path com leves ondulações baseado na posição do elemento.
- O destaque deve funcionar no tema atual e ter boa legibilidade; avalie se deve aparecer na exportação PDF (pergunte ao usuário — padrão sugerido: não).

**Pistas no código:** `src/ui/components/StageViewBar.tsx` (barra superior do modo visualizador), `src/core/render/layoutEngine.ts` (desenho de To Coda/D.S., ~linhas 1270–1360), `src/core/render/sceneTypes.ts`, `src/core/render/glyphs.ts`, `src/ui/components/MusicalIcons.tsx`, `src/ui/sheet/SheetCanvas.tsx`.

**Critérios de aceitação:** com uma cor escolhida, todos os símbolos de forma da música ficam destacados; desligar remove todos; nada muda no modo de edição nem nos dados salvos.

---

## Checklist final (após todas as etapas)

- [ ] `npm run typecheck` sem erros
- [ ] `npm test` passando (com novos testes das etapas 2 e 3)
- [ ] `npm run build` ok
- [ ] Teste manual em macOS (Tauri) e Android (Capacitor); iOS se possível
- [ ] Resumo final para o usuário: o que foi feito por item, como testar e pendências/decisões em aberto

---

<details>
<summary>Fontes originais das anotações (para referência)</summary>

| Item | Origem |
|---|---|
| 1.1 | Captura de Tela 2026-12-12 às 12.01.18 |
| 1.2 | Captura de Tela 2026-12-12 às 12.01.37 |
| 2.1 | Captura de Tela 2026-12-12 às 12.01.31 |
| 3.1 | Captura de Tela 2026-12-12 às 12.01.24 |
| 4.1 | Áudio WhatsApp Ptt 2026-12-10 at 21.28.07 |
| 4.2 | Áudio WhatsApp Ptt 2026-12-10 at 21.29.26 |
| 4.3 | Áudio WhatsApp Ptt 2026-12-10 at 21.31.47 |
| 4.4 | Áudio WhatsApp Ptt 2026-12-10 at 21.30.38 |
| 5.1 | Áudio WhatsApp Ptt 2026-12-10 at 21.28.47 |
| 5.2 | Captura de Tela 2026-12-12 às 12.01.59 |
| 5.3 | Captura de Tela 2026-12-12 às 12.01.50 |

</details>
