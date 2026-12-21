# Documentação Completa de Contexto — Prompt Lab (`prompt-img`)

> **Finalidade:** Este documento concentra todo o conhecimento técnico, funcional, arquitetural e histórico da aplicação **Prompt Lab**. Foi escrito para permitir que qualquer agente de IA, modelo de linguagem (LLM) ou desenvolvedor compreenda integralmente o sistema sem precisar ler todos os arquivos linha por linha, mantendo também o rastreamento contínuo de todas as alterações planejadas e executadas.

---

## 1. Propósito e Domínio da Aplicação

O **Prompt Lab** é uma bancada local no navegador para testes comparativos e engenharia de prompts voltada a **modelos de geração de imagens locais** (como Z-Image-Turbo, FLUX.2 Klein 4B, FLUX.1 schnell, SDXL-Turbo e Juggernaut XL).

### Funcionalidades Atuais
1. **Biblioteca de Prompts:** 37 prompts curados de fábrica em 9 categorias (`Fotorealismo`, `Paisagens`, `Abstrato`, `Ilustração educacional`, `Cena complexa`, `Tipografia`, `Ilustração artística`, `3D e design`, `Macro e natureza`) + prompts personalizados do usuário.
2. **Busca, Filtros e Ordenação:** Busca insensível a acentos (normalização `NFD`) e caixa, filtro por categoria (chips), filtro "Somente favoritos", ordenação (`Padrão`, `A–Z`, `Mais recentes`) e sorteio aleatório.
3. **Bancada de Edição com Rascunhos:** Edição livre de prompt positivo e negativo com persistência automática em rascunho de sessão (`drafts`), indicador de modificação (`● Editado` / `● Gerado por IA (não salvo)`), restauração e estimador de palavras/caracteres/tokens com alerta visual acima de 77 tokens (1 bloco CLIP).
4. **Assistente de Prompt por IA Multi-Provedor:**
   - **Criar a partir de palavras-chave** (PT-BR → JSON com título, categoria, objetivo, positivo em EN e negativo em EN).
   - **Refinar / Expandir** o prompt positivo atual.
   - **Traduzir PT → EN** preservando textos literais entre aspas em português (para testes de tipografia).
   - **Preenchimento rápido dentro do modal** de Novo/Editar Prompt.
   - Provedores configurados atualmente: `OpenRouter (:free)`, `Groq Cloud`, `Google Gemini (AI Studio)`, **`Free.ai (sem chave obrigatória)`**, `Pollinations AI (sem chave)`, **`Local: llama.cpp / llamafile (http://127.0.0.1:8081/v1)`** e `Local: Ollama / Outro OpenAI-Compatible`.
5. **Perfis de Modelos de Imagem:** Seleção de perfil com carregamento automático de `CFG Scale`, `Steps`, `Sampler`, `Resolução`, `Seed` (com botões de sorteio e `-1`) e notas técnicas sobre suporte a prompt negativo. Permite criar/duplicar/editar perfis customizados.
6. **Cópia Formatada e Histórico de Testes:** Cópia individual (positivo/negativo/JSON de parâmetros) ou cópia do teste completo (`Ctrl+Enter`), que registra os últimos 15 testes no modal de Histórico com restauração de 1 clique na bancada.
7. **Backup Portátil e Tema:** Exportação/Importação JSON de prompts personalizados, modelos personalizados e favoritos (sem chaves de API), além de alternância entre tema escuro (padrão) e claro.

---

## 2. Arquitetura Geral e Fluxo de Dados

A aplicação segue um padrão **MVC simplificado cliente-side** em ES Modules nativos, sem framework e sem build step:

```mermaid
flowchart TD
    HTML["index.html"] -->|"script type=module"| APP["js/app.js (PromptLabApp)"]
    CSS["css/styles.css"] --> HTML

    APP -->|"bootstrap(): loadStaticData()"| DS["js/data-service.js"]
    DS -->|"fetch() paralelo"| JSONS["data/*.json (prompts, models, resolutions, ai-models)"]

    APP <-->|"leitura/escrita estado"| STORE["js/storage.js (AppStore)"]
    STORE <-->|"JSON serialize"| LS1["localStorage['prompt-lab:v1']"]
    STORE <-->|"JSON serialize (privado)"| LS2["localStorage['prompt-lab:ai-v1']"]

    APP -->|"generate / discover"| AIS["js/ai-service.js"]
    AIS -->|"fetch() direto do browser"| CLOUD["APIs Nuvem (OpenRouter, Groq, Gemini, Pollinations)"]
    AIS -->|"fetch() localhost"| LOCAL["LLMs Locais (Ollama, LM Studio, futuro llama.cpp / llamafile)"]
```

### Sequência de Inicialização (`bootstrap()` em `js/app.js`)
1. `loadStaticData()` faz `Promise.all` nos 4 JSONs em `./data/` e enriquece os prompts builtin com `_searchIndex` e `defaultNegative`.
2. `new AppStore(staticData)` lê `prompt-lab:v1` e `prompt-lab:ai-v1` do `localStorage`, aplica fallbacks seguros e migra chaves legadas de OpenRouter se existirem.
3. `new PromptLabApp(store).init()`:
   - Aplica tema (`data-theme` em `<html>`).
   - Restaura controles de filtro (`favoritesOnly`, `sort`).
   - Popula `<select>` de resoluções.
   - Renderiza chips de categorias, `<select>` de categoria do modal e estilo da IA.
   - Renderiza modelos de imagem e restaura `sessionParams` caso correspondam ao modelo selecionado.
   - Seleciona o último prompt aberto (com rascunho se existir) e renderiza a lista lateral.
   - Atualiza status visual da IA e contador de histórico.
   - Registra todos os event listeners em `bindEvents()`.

---

## 3. Referência Módulo a Módulo

### 3.1 `index.html` (447 linhas)
Define o layout de 2 colunas (`.layout`: `<aside>` biblioteca + `<section class="workspace">` com 2 `<article class="panel">`), o elemento `#toast` e 5 modais (`.modal-backdrop`):
- `#promptModal` — Criar/editar/duplicar prompt (inclui gerador IA interno `#modalAiKeywords` / `#modalAiGenerateBtn`).
- `#modelsModal` — Criar/editar/duplicar perfil de modelo de imagem.
- `#aiModal` — Configuração multi-provedor de IA (provedor, API Key, lista de modelos, modelo manual, endpoint local).
- `#historyModal` — Lista dos últimos 15 testes copiados com ações `restore` e `copy`.
- `#confirmModal` — Substituto acessível para `window.confirm()`.

### 3.2 `css/styles.css`
- Variáveis CSS em `:root` (dark) e `[data-theme="light"]` (light).
- Breakpoints responsivos: `<= 1050px`, `<= 780px`, `<= 420px`.
- `.toast` usa `z-index: 50` (acima de `.modal-backdrop` `z-index: 20`).
- Inclui classes `.ai-presets` e `.probe-status` (`ok` / `warn` / `err`) para diagnóstico local no modal de IA.

### 3.3 `js/data-service.js` (81 linhas)
Exports:
- `normalizeSearchText(text)`: normaliza via `NFD`, remove diacríticos (`[\u0300-\u036f]`) e converte para minúsculas (`pt-BR`).
- `enrichPrompt(prompt, fallbackNegative, isBuiltin)`: normaliza campos e gera `_searchIndex` (concatenação de `title`, `description`, `category`, `positive`).
- `loadStaticData()`: retorna `{ builtinPrompts, defaultModels, config, aiConfig, defaultNegative }`.

### 3.4 `js/storage.js` (563 linhas)
Classe `AppStore`:
- Constantes: `STORAGE_KEY = 'prompt-lab:v1'`, `AI_STORAGE_KEY = 'prompt-lab:ai-v1'`, `MAX_HISTORY_ITEMS = 15`.
- Caches internos invalidados em mutações: `_cachedAllPrompts`, `_cachedAllModels`.
- Favoritos em `Set` (`favoritesSet`) para verificação O(1).
- Principais métodos:
  - IA: `getAiProviderDefinition`, `getAiProviderSettings`, `saveAiProviderSettings`, `getAvailableAiModels`.
  - Prompts: `getAllPrompts`, `getCategories`, `getPromptById`, `saveCustomPrompt`, `deleteCustomPrompt`, `getDraft`, `setDraft`, `clearDraft`.
  - Modelos: `getAllModels`, `getModelById`, `saveCustomModel`, `deleteCustomModel`.
  - Histórico & Favoritos: `addHistoryEntry`, `clearHistory`, `isFavorite`, `toggleFavorite`.
  - Persistência & Backup: `persist`, `createBackupPayload`, `importBackupData`.

### 3.5 `js/ai-service.js`
Exports:
- `normalizeOpenAICompatibleUrls(rawUrl, fallback)`: normaliza origin puro, `/v1` ou `/v1/chat/completions` para `{ origin, baseUrl, chatUrl, modelsUrl, healthUrl, propsUrl, ollamaTagsUrl }`.
- `probeLocalServer(rawEndpoint, { apiKey, timeoutMs, signal })`: testa `/health` (detecta `503 Loading`), descobre modelos via `GET /v1/models` (OpenAI-compatible) com fallback para `/api/tags` (Ollama) e `/props` (`llama.cpp`), retornando latência e status estruturado.
- `fetchOllamaLocalModels(chatEndpoint, apiKey)`: alias retrocompatível sobre `probeLocalServer`.
- `fetchOpenRouterFreeModels(modelsEndpoint)`: consulta `https://openrouter.ai/api/v1/models`, filtra modelos `:free` ou preço `0` e atualiza cache em memória `liveOpenRouterFreeCache`.
- `fetchFreeAiModels(modelsEndpoint, apiKey)`: consulta `https://api.free.ai/v1/models`, filtra modelos de chat com preço `0` (priorizando aliases próprios como `auto`, `auto-fast`, `auto-chat`, `auto-coding`, `auto-reasoning`).
- `parseLLMResponse(rawContent, { allowPlainTextFallback })`: pipeline resiliente (`stripThinkingAndFences` → `JSON.parse` direto → bloco ```` ```json ```` → `{...}` → `repairJsonString` → `extractFieldsFallback`); quando o texto vem apenas de `reasoning_content`, `allowPlainTextFallback` é `false` para evitar promover raciocínio truncado como prompt positivo.
- `generatePromptFromKeywords(options)`:
  - Modos suportados: `'create' | 'refine' | 'translate'`.
  - Suporta `signal` (`AbortController`) e `timeoutSec` configurável (padrão `120s` local, `45s` nuvem).
  - Interrompe o loop de fallback imediatamente em erros de rede/CORS, autenticação (`401`/`403`), aborto do usuário ou `503`/timeout em servidor local.

### 3.6 `js/app.js` (1.811 linhas)
Classe `PromptLabApp`:
- Controla toda a interface, métricas (`computePromptMetrics`), modais (`openModal`, `closeModal`, `askConfirm`), clipboard (`copyText` com fallback `execCommand('copy')`), eventos delegados (`#chips`, `#promptList`, `#historyList`), debounces (`150ms` busca, `250ms` draft, `200ms` parâmetros) e atalhos de teclado.
- **Atalhos globais (quando nenhum modal está aberto):**
  - `Ctrl + Enter`: copia teste completo e registra no histórico.
  - `Ctrl + Shift + C`: copia apenas o prompt positivo.
  - `Ctrl + K` ou `/` (fora de inputs): foca na busca.
  - `Alt + ↑` / `Alt + ↓`: navega entre prompts filtrados.
  - `Escape`: fecha modais abertos (e resolve `confirmModal` como `false`).

---

## 4. Schemas de Dados e Persistência

### 4.1 `data/prompts.json`
```json
{
  "defaultNegative": "string",
  "prompts": [
    {
      "id": "built-0",
      "category": "Fotorealismo",
      "title": "Retrato editorial",
      "description": "Avalia pele, mãos, detalhes faciais e iluminação.",
      "positive": "English prompt..."
    }
  ]
}
```

### 4.2 `data/models.json`
```json
[
  {
    "id": "zimage",
    "name": "Z-Image-Turbo",
    "cfg": 1,
    "steps": 8,
    "sampler": "Euler",
    "res": "1024 × 1024",
    "negative": false,
    "note": "string"
  }
]
```

### 4.3 `data/resolutions.json`
```json
{
  "resolutions": ["512 × 512", "768 × 768", "1024 × 1024", "..."],
  "defaultPromptId": "built-20",
  "defaultModelId": "zimage",
  "defaultSeed": 42,
  "flashAttentionOptions": [{ "value": "...", "label": "..." }],
  "samplerMap": { "euler": "euler", "..." : "..." }
}
```
> **Nota:** `defaultSeed`, `flashAttentionOptions` e `samplerMap` existem no JSON mas atualmente não são consumidos por `js/app.js` (herança do módulo `sd-cli.exe` presente em `Prompt_Lab_v1_1.html`).

### 4.4 `data/ai-models.json`
```json
{
  "defaultProvider": "openrouter",
  "providers": {
    "<providerId>": {
      "id": "openrouter | groq | gemini | freeai | pollinations | llamacpp | custom",
      "name": "Nome exibido no select",
      "isLocal": false,
      "endpoint": "https://.../v1/chat/completions ou http://127.0.0.1:8081/v1",
      "modelsEndpoint": "https://.../v1/models (opcional)",
      "requiresKey": true,
      "allowOptionalKey": false,
      "defaultTimeoutSec": 45,
      "presets": [{ "label": "llama.cpp (:8081)", "endpoint": "http://127.0.0.1:8081/v1" }],
      "keyPlaceholder": "string",
      "keyUrl": "string",
      "keyHelp": "string",
      "defaultModel": "string",
      "fallbackModels": ["model-id"],
      "models": [{ "id": "string", "name": "string" }]
    }
  }
}
```

### 4.5 `localStorage['prompt-lab:v1']`
```json
{
  "selected": "built-20",
  "modelId": "zimage",
  "theme": "dark",
  "filters": { "category": "Todas", "favoritesOnly": false, "sort": "default" },
  "sessionParams": {
    "modelId": "zimage",
    "seed": 42,
    "cfg": 1,
    "steps": 8,
    "sampler": "Euler",
    "resolution": "1024 × 1024"
  },
  "drafts": {
    "<promptId>": {
      "positive": "string",
      "negative": "string",
      "title": "opcional (quando gerado por IA)",
      "category": "opcional",
      "description": "opcional"
    }
  },
  "testHistory": [
    {
      "id": "hist-...",
      "timestamp": "ISO-8601",
      "promptId": "string",
      "promptTitle": "string",
      "positive": "string",
      "negative": "string",
      "settings": {
        "modelId": "string",
        "model": "string",
        "cfg": 1,
        "steps": 8,
        "sampler": "Euler",
        "resolution": "1024 × 1024",
        "seed": 42,
        "negative_supported": false
      }
    }
  ],
  "prompts": [/* prompts personalizados (mine-*) sem _searchIndex */],
  "models": [/* modelos personalizados (custom-*) */],
  "favorites": ["built-0", "mine-..."]
}
```

### 4.6 `localStorage['prompt-lab:ai-v1']` (Privado — Nunca Exportado)
```json
{
  "activeProvider": "openrouter",
  "cachedFreeModels": [{ "id": "...", "name": "..." }],
  "cachedModelsByProvider": {
    "openrouter": [{ "id": "...", "name": "..." }],
    "llamacpp": [{ "id": "qwen2.5-7b.gguf", "name": "qwen2.5-7b.gguf" }]
  },
  "providers": {
    "openrouter": { "apiKey": "", "model": "openrouter/free", "customEndpoint": "", "timeoutSec": 45 },
    "groq": { "apiKey": "", "model": "llama-3.3-70b-versatile", "customEndpoint": "", "timeoutSec": 45 },
    "gemini": { "apiKey": "", "model": "gemini-2.5-flash", "customEndpoint": "", "timeoutSec": 45 },
    "pollinations": { "apiKey": "", "model": "openai", "customEndpoint": "", "timeoutSec": 45 },
    "llamacpp": { "apiKey": "", "model": "local-model", "customEndpoint": "", "timeoutSec": 120 },
    "custom": { "apiKey": "", "model": "llama3.2", "customEndpoint": "", "timeoutSec": 120 }
  }
}
```

### 4.7 Formato de Backup JSON (Exportar / Importar)
```json
{
  "app": "Prompt Lab",
  "version": 1,
  "exportedAt": "ISO-8601",
  "prompts": [/* apenas IDs que NÃO começam com built- */],
  "models": [/* apenas IDs que começam com custom- */],
  "favorites": ["string"]
}
```

---

## 5. Mapa de IDs Críticos do DOM (`index.html`)

| Área | IDs Principais |
| :--- | :--- |
| **Topo** | `themeBtn`, `historyBtn`, `aiConfigBtn`, `exportBtn`, `importBtn`, `fileInput`, `newBtn` |
| **Biblioteca** | `search`, `favoritesOnly`, `sort`, `chips`, `count`, `clearFiltersBtn`, `customCount`, `promptList` |
| **Bancada Prompt** | `categoryLabel`, `dirtyBadge`, `originLabel`, `promptTitle`, `promptDescription`, `favoriteBtn`, `editBtn`, `deleteBtn`, `randomBtn`, `positive`, `negative`, `positiveMetrics`, `negativeMetrics`, `copyPositive`, `copyNegative`, `resetText`, `saveText` |
| **Assistente IA** | `aiStatusDot`, `aiActiveModelLabel`, `aiInlineConfigBtn`, `aiKeywords`, `aiCategory`, `aiGenerateBtn`, `aiRefineBtn`, `aiTranslateBtn`, `aiCancelBtn` |
| **Perfil Modelo** | `modelDirtyBadge`, `modelsBtn`, `modelSelect`, `seed`, `randomSeedBtn`, `resetSeedBtn`, `cfg`, `steps`, `sampler`, `resolution`, `modelInfo`, `modelNote`, `resetParams`, `copyParams`, `copyAll` |
| **Modais & Feedback** | `toast`, `promptModal`, `promptForm`, `modalAiKeywords`, `modalAiGenerateBtn`, `modalAiCancelBtn`, `formTitle`, `formCategory`, `formCategoryCustom`, `formDescription`, `formPositive`, `formNegative`, `modelsModal`, `modelForm`, `deleteModelBtn`, `aiModal`, `aiForm`, `formAiProvider`, `formAiKey`, `formAiKeyLabel`, `formAiKeyHelp`, `refreshFreeModelsBtn`, `formAiModelSelect`, `formAiCustomModel`, `aiAdvancedRow`, `aiLocalPresets`, `formAiEndpoint`, `formAiTimeout`, `localProbeStatus`, `clearAiKeyBtn`, `historyModal`, `historyList`, `clearHistoryBtn`, `confirmModal`, `confirmOkBtn`, `confirmCancelBtn` |

---

## 6. Integração Planejada com Modelos Locais (`llama.cpp` / `llamafile`)

Esta é a principal evolução planejada no sistema (especificação completa em [`docs/RELATORIO_ANALISE_MELHORIAS.md`](RELATORIO_ANALISE_MELHORIAS.md#3-especificação-técnica-suporte-nativo-a-llamacpp-llama-server-e-llamafile)):

- **Alvo:** Servidores locais OpenAI-compatible como **`llama-server` (`llama.cpp`)** e **`llamafile`** rodando em endereços como `http://127.0.0.1:8081/v1` (ou `:8080/v1`, `:11434/v1`, `:1234/v1`).
- **Mudanças arquiteturais planejadas:**
  1. **Provedor dedicado `llamacpp`** (com presets rápidos para `llama.cpp :8081`, `llamafile :8080`, `LM Studio :1234` e `Ollama :11434`).
  2. **Normalizador de Base URL (`normalizeOpenAICompatibleUrls`)**: aceita origin puro, `/v1` ou `/v1/chat/completions` e deriva `chatUrl`, `modelsUrl`, `healthUrl`, `propsUrl` e `ollamaTagsUrl`.
  3. **Descoberta universal (`probeLocalServer`)**: testa `/health` (identificando `503 Loading model`), lista modelos via `GET /v1/models` (OpenAI-compatible) com fallback para `/api/tags` e `/props`, e persiste modelos por provedor em `cachedModelsByProvider`.
  4. **API Key opcional (`allowOptionalKey: true`)**: mantém `#formAiKey` habilitado para servidores iniciados com `--api-key`.
  5. **Structured Outputs (`response_format: json_schema`)**: garante JSON válido via gramática GBNF em modelos locais 3B–14B, com retry automático sem `response_format` em versões antigas do `llamafile`.
  6. **Timeout + `AbortController` + botão Cancelar + Streaming SSE (`stream: true`)**: melhora experiência em inferência CPU/GPU local e permite abortar requisições longas.
  7. **Diagnóstico de erros locais**: diferencia servidor offline, CORS, Mixed Content (`https://` → `http://127.0.0.1`), `503 Loading` e `401 Unauthorized`.

---

## 7. Histórico de Evolução (Git) e Relação com Legado

| Commit | Data | Resumo |
| :--- | :--- | :--- |
| `7f0b5d4` | 2026-11-10 | Estrutura inicial modular do Prompt Lab (`index.html`, `css/`, `js/`, `data/`) junto ao arquivo legado `Prompt_Lab_v1_1.html`. |
| `9e6f77c` | 2026-11-10 | Adição de suporte multi-provedor de IA (`ai-models.json`, `ai-service.js`, `storage.js`, `app.js`) e `resolutions.json` estendido. |
| `f403d53` | 2026-11-12 | Adição de `favicon.ico` (e dois atalhos `.lnk` removidos localmente posteriormente). |
| `44fc41a` | 2026-11-12 | Adição da logo `img/ia.png` e ajustes visuais em `css/styles.css` e `index.html`. |
| `de3804d` | 2026-12-02 | Melhorias no controlador principal e bindings de UI em `js/app.js` e `index.html` (ex.: seletor de categoria com opção `＋ Nova categoria…`). |

**Recursos presentes apenas no legado `Prompt_Lab_v1_1.html` (candidatos a reintegração na fase P2):**
- Gerador de comando PowerShell para `sd-cli.exe` (`stable-diffusion.cpp`) com download `.ps1` (explica a presença de `flashAttentionOptions` e `samplerMap` em `data/resolutions.json`).
- Perfil de modelo extra `flux2q8` (`FLUX.2 Klein 4B (Q8)` em `768 × 768`).

---

## 8. Changelog Vivo (Registro de Alterações)

> **Instrução para Agentes de IA:** Sempre que uma alteração de código, dados ou schema for aplicada ao repositório, adicione uma nova entrada no topo desta tabela com data, escopo, arquivos afetados e impacto em schemas/compatibilidade.

| Data | Versão / Fase | Descrição das Alterações | Arquivos Afetados | Impacto em Schema / Compatibilidade |
| :--- | :--- | :--- | :--- | :--- |
| 2026-12-21 | v1.2 / Provedor Free.ai | Adição do provedor `freeai` (`https://api.free.ai/v1`, sem API Key obrigatória / chave opcional, CORS liberado), função `fetchFreeAiModels()` com persistência em `cachedModelsByProvider.freeai` e atualização da UI e docs. | `data/ai-models.json`, `js/ai-service.js`, `js/app.js`, `index.html`, `README.md`, `AGENTS.md`, `docs/CONTEXTO_APLICACAO.md` | Retrocompatível: adiciona provedor `freeai` em `data/ai-models.json` e `prompt-lab:ai-v1`. |
| 2026-12-21 | v1.2 / Docs | Criação do `README.md` com descrição completa da aplicação, execução local, configuração de IA (nuvem e `llama.cpp`/`llamafile`), atalhos, privacidade e estrutura do projeto; melhoria no diagnóstico de *Local / Private Network Access* em `js/ai-service.js`. | `README.md`, `js/ai-service.js`, `AGENTS.md`, `docs/CONTEXTO_APLICACAO.md` | Nenhum. |
| 2026-12-20 | v1.2 / Fase P0 | Implementação completa da Fase P0: suporte nativo a `llama.cpp` (`llama-server`) e `llamafile` (`http://127.0.0.1:8081/v1`), `normalizeOpenAICompatibleUrls`, `probeLocalServer` (`/health`, `/v1/models`, `/api/tags`, `/props`), presets locais, API Key opcional (`--api-key`), timeout + `AbortController` + botão Cancelar, persistência de modelos detectados por provedor (`cachedModelsByProvider`), correção de `BUG-01` (`z-index` toast), `BUG-02` (`clearDraft`), `BUG-03` (fallback em erro de rede), `BUG-04` (`reasoning_content` truncado), limpeza de textos legados (`NVIDIA`/OpenRouter) e criação de `.gitignore`. | `data/ai-models.json`, `js/storage.js`, `js/ai-service.js`, `js/app.js`, `index.html`, `css/styles.css`, `.gitignore`, `AGENTS.md`, `docs/CONTEXTO_APLICACAO.md`, `docs/RELATORIO_ANALISE_MELHORIAS.md` | Retrocompatível: adiciona provedor `llamacpp`, `cachedModelsByProvider` (migrando `cachedFreeModels`) e `timeoutSec` por provedor em `prompt-lab:ai-v1`. |
| 2026-12-20 | Documentação Base | Criação da auditoria completa, especificação de integração `llama.cpp` / `llamafile` e documentação de contexto para agentes de IA. | `AGENTS.md`, `docs/CONTEXTO_APLICACAO.md`, `docs/RELATORIO_ANALISE_MELHORIAS.md` | Nenhum (apenas documentação). |
