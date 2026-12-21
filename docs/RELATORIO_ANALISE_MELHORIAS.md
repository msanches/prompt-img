# Relatório de Análise Completa, Ajustes, Melhorias e Oportunidades — Prompt Lab

> **Projeto:** Prompt Lab (`prompt-img`)  
> **Data da análise:** 20/12/2026  
> **Escopo:** Auditoria integral de código, arquitetura, UX, segurança, débitos técnicos e especificação de implementação para suporte nativo a modelos locais rodando em **llama.cpp (`llama-server`)** e **llamafile** (ex.: `http://127.0.0.1:8081/v1`).

---

## 1. Sumário Executivo

O **Prompt Lab** é uma aplicação web estática, *zero-build* e *zero-dependencies* (HTML5, CSS3, JavaScript ES Modules e JSONs estáticos) voltada para organização, comparação, refinamento e geração assistida por IA de prompts para modelos de geração de imagens locais (Z-Image-Turbo, FLUX.2 Klein, FLUX.1 schnell, SDXL-Turbo, Juggernaut XL, etc.).

### Pontos Fortes Identificados
- **Base limpa e portátil:** Sem dependências externas ou etapa de build; roda em qualquer servidor HTTP estático.
- **Segurança DOM exemplar contra XSS:** Toda renderização dinâmica usa `document.createElement` + `textContent` e `CSS.escape()` em seletores — zero uso de `innerHTML`.
- **Boa engenharia de UX no núcleo:** Tema claro/escuro, renderização cirúrgica na lista lateral (`DocumentFragment` + toggle O(1) de `.active`), busca sem acentos pré-indexada (`_searchIndex`), rascunhos temporários (`drafts`), histórico de testes copiados, métricas de tokens com alerta CLIP (`> 77 tokens`), modais acessíveis com restauração de foco e atalhos de teclado.
- **Resiliência no parsing de LLMs:** O `js/ai-service.js` já implementa limpeza de `<think>...</think>`, reparo de JSON malformado, extração tolerante por regex/Markdown e fallback em cascata para modelos gratuitos.
- **Privacidade no backup:** A exportação JSON (`createBackupPayload`) exclui propositalmente as chaves de API (`prompt-lab:ai-v1`).

### Principais Fragilidades e Lacunas
1. **Suporte incompleto a LLMs locais OpenAI-compatible (`llama.cpp` / `llamafile`):** O provedor `custom` atual é acoplado ao Ollama (`/api/tags`), exige o path completo `/v1/chat/completions` (quebra se o usuário informar `http://127.0.0.1:8081/v1`), desabilita o campo de API Key opcional (`--api-key`), não persiste modelos detectados, não possui *health check*, não possui timeout/cancelamento (`AbortController`) e não aproveita `response_format` (gramática GBNF nativa do `llama.cpp`).
2. **Bugs pontuais de UI, estado e fluxo de erro:** Toast atrás de modais (`z-index: 10 < 20`), rascunho de prompt apagado ao criar um novo prompt, retentativas inúteis de fallback em erro de rede, fallback de texto livre podendo capturar `reasoning_content` truncado como prompt, persistência desnecessária no `localStorage` durante busca e ausência de validação numérica em parâmetros.
3. **Débito estrutural e resíduos de refatoração:** `js/app.js` monolítico com 1.811 linhas, referências legadas a `NVIDIA` / `OpenRouter` na UI, dados não utilizados em `data/resolutions.json` (`flashAttentionOptions`, `samplerMap`, `defaultSeed`), arquivo monolítico antigo `Prompt_Lab_v1_1.html` na raiz (que possuía gerador de comando `sd-cli.exe` ausente na v1.0 modular), falta de `.gitignore` e ausência de testes automatizados.

---

## 2. Diagnóstico Detalhado: Bugs e Ajustes Imediatos

### 2.1 Bugs Funcionais e Visuais

| ID | Severidade | Arquivo / Localização | Problema Identificado | Ajuste Recomendado |
| :--- | :---: | :--- | :--- | :--- |
| **BUG-01** | Alta | `css/styles.css:788` e `:807` | `#toast` tem `z-index: 10` e `.modal-backdrop` tem `z-index: 20`. Qualquer erro ou status de IA disparado com um modal aberto (`#aiModal`, `#promptModal`) fica **escondido atrás do backdrop**. | Elevar `.toast` para `z-index: 50` (ou superior a `.modal-backdrop`). |
| **BUG-02** | Alta | `js/app.js:1645` | Ao submeter `#promptForm`, chama `this.store.clearDraft(this.store.selectedPromptId)` incondicionalmente. Se o usuário clicou em **＋ Novo prompt** enquanto possuía um rascunho em edição na bancada, esse rascunho é **apagado silenciosamente**. | Limpar o draft apenas quando `this.editingPromptId === this.store.selectedPromptId` ou quando o editor foi aberto a partir do estado atual da bancada (`_openedFromCurrentDraft`). |
| **BUG-03** | Alta | `js/ai-service.js:576-583` | Em erros de rede (`TypeError: Failed to fetch`, servidor offline ou CORS), `err.status` é `undefined` e `err.message` não contém `"CORS"`. O loop tenta todos os modelos da fila de fallback (até 5 requisições falhas seguidas). | Marcar erros de rede (`err.isNetworkError = true`) e abortar o loop de fallback imediatamente quando o erro for de conectividade/CORS/aborto, exibindo diagnóstico claro. |
| **BUG-04** | Média | `js/ai-service.js:428-438` e `:118-132` | Quando um modelo de raciocínio local/nuvem estoura `max_tokens` dentro de `reasoning_content` sem gerar `content`, `rawText` usa `msg.reasoning_content` e `extractFieldsFallback` pode cair no último recurso (`plainText.length >= 15`), inserindo o raciocínio em inglês como se fosse o prompt positivo! | Só usar `msg.reasoning_content` se houver JSON estruturado/campos extraíveis nele; nunca promover `reasoning_content` puro para `positive` pelo fallback de texto livre. |
| **BUG-05** | Média | `js/app.js:1461-1474` e `js/storage.js:180-206` | Modelos detectados localmente no botão `↻ Detectar modelos` são inseridos apenas no `<select>` do DOM e **não são persistidos** no `localStorage`. Ao reabrir o modal, somem e voltam para `llama3.2` / `qwen2.5:14b`. | Migrar `cachedFreeModels` para `cachedModelsByProvider: Record<string, Array<{id, name}>>` no `AppStore`. |
| **BUG-06** | Média | `js/app.js:656-666` e `:684-696` | `Number($('seed').value)` converte campo vazio para `0` (em vez de `-1`), e campos `cfg`/`steps` aceitam valores inválidos ou `NaN` ao salvar sessão/copiar. | Criar helper `parseNumericInput(value, fallback, min, max)` e aplicar em `saveSessionParams()` e `getCurrentSettings()`. |
| **BUG-07** | Média | `js/app.js:317-322` | `renderPromptList()` chama `this.store.persist()` em toda execução — incluindo inicialização e cada digitação na busca (mesmo a busca não sendo persistida). | Persistir `filters` apenas nos handlers de alteração de categoria, favoritos e ordenação (não dentro do render). |
| **BUG-08** | Baixa | `js/app.js:1525-1539` e `index.html:152` | O botão `#saveText` sempre exibe `"Salvar como meu prompt"`, mas quando o prompt atual já é personalizado (`!builtin`) e não veio da IA, ele sobrescreve o prompt existente em vez de criar uma cópia. | Atualizar dinamicamente o texto do botão: `"Salvar alterações"` (para prompt custom editado) vs `"Salvar como meu prompt"` (para builtin ou gerado por IA). |
| **BUG-09** | Baixa | `js/storage.js:500-550` | `importBackupData` valida tamanho/tipo de `title`, `positive` e `negative`, mas não valida `description`, `sampler`, `res`, `note`, nem normaliza `created` quando ausente. | Completar sanitização de todos os campos importados e atribuir `created: Number(p.created) || Date.now()`. |
| **BUG-10** | Baixa | `index.html:16, 23, 102, 104, 227` e comentários JS | Textos legados inconsistentes: versão `v1.0` (vs `Prompt_Lab_v1_1.html` `v1.1`), menções a `NVIDIA` (provedor removido), rodapé e tooltip citando apenas `OpenRouter`. | Padronizar versão (`v1.2` ou `v2.0` após melhorias), remover referências a `NVIDIA` e tornar textos agnósticos ao provedor ativo. |

### 2.2 Higiene de Repositório e Dados Órfãos
- **Arquivos `.lnk` deletados no `git status`:** `Iniciar o servidor.lnk` e `teste 2.lnk` foram commitados anteriormente e deletados localmente. Remover do rastreamento (`git rm`) e criar um `.gitignore` (ignorando `*.lnk`, `.DS_Store`, `Thumbs.db`, `.vscode/`, `node_modules/`, etc.).
- **Arquivo legado `Prompt_Lab_v1_1.html`:** Mover para `archive/` ou remover após migrar seus recursos úteis (gerador PowerShell `sd-cli.exe` e perfil `FLUX.2 Klein 4B (Q8)`), evitando que usuários ou agentes de IA editem o arquivo errado.
- **Chaves não utilizadas em `data/resolutions.json`:** `defaultSeed`, `flashAttentionOptions` e `samplerMap` existem no JSON mas não são lidos por `js/app.js`. Decidir entre: (a) reconectar `defaultSeed` na inicialização e `flashAttentionOptions`/`samplerMap` no módulo reintegrado de `sd-cli`, ou (b) limpar o arquivo caso não sejam usados.
- **Execução local documentada:** Como ES Modules + `fetch()` exigem HTTP (falham em `file://`), adicionar um script `iniciar.ps1` / `iniciar.bat` (ex.: `python -m http.server 8000` com abertura automática do navegador) e um `README.md`.

---

## 3. Especificação Técnica: Suporte Nativo a `llama.cpp` (`llama-server`) e `llamafile`

Esta é a principal oportunidade de alto impacto para consolidar o Prompt Lab como um verdadeiro **Laboratório de IA 100% Local**.

### 3.1 Diferenças Técnicas entre Backends Locais

| Característica | `llama.cpp` (`llama-server`) | `llamafile` | Ollama | LM Studio |
| :--- | :--- | :--- | :--- | :--- |
| **Porta padrão comum** | `8080` ou `8081` (custom) | `8080` ou `8081` (`--port`) | `11434` | `1234` |
| **Chat Completions** | `POST /v1/chat/completions` | `POST /v1/chat/completions` | `POST /v1/chat/completions` | `POST /v1/chat/completions` |
| **Listar Modelos** | `GET /v1/models` | `GET /v1/models` | `GET /v1/models` e `GET /api/tags` | `GET /v1/models` |
| **Health Check** | `GET /health` (`ok` / `503 loading`) | `GET /health` (depende da versão) | `GET /` (`Ollama is running`) | `GET /v1/models` |
| **Metadados extras** | `GET /props` (slots, contexto, alias) | `GET /props` (versões recentes) | `GET /api/ps` | — |
| **API Key** | Opcional (`--api-key`) | Opcional (`--api-key`) | Não usa (ou proxy) | Opcional |
| **JSON Estruturado (GBNF)** | Sim (`json_schema` / `json_object`) | Parcial (versões antigas retornam 400 em `json_schema`) | Sim (`json_object` / `json_schema`) | Sim (`json_schema`) |
| **Streaming SSE** | Sim (`stream: true`) | Sim (`stream: true`) | Sim (`stream: true`) | Sim (`stream: true`) |

### 3.2 Arquitetura Proposta para Integração Local

```mermaid
flowchart LR
    UI["Modal IA / Bancada"] --> Norm["normalizeLocalBaseUrl()"]
    Norm -->|"http://127.0.0.1:8081/v1"| Probe["probeLocalServer()"]
    Probe -->|"1. GET /health"| Health["Status: Online / Loading 503"]
    Probe -->|"2. GET /v1/models"| Models["Lista de Modelos (OpenAI)"]
    Models -->|"Fallback 404"| Tags["GET /api/tags (Ollama)"]
    UI --> Gen["generatePromptFromKeywords()"]
    Gen -->|"AbortController + Timeout"| Chat["POST /v1/chat/completions"]
    Chat -->|"SSE opcional + json_schema opcional"| Parser["parseLLMResponse()"]
    Chat -->|"400 em json_schema"| Retry["Retry sem response_format"]
    Chat -->|"TypeError: Failed to fetch"| Diag["Diagnóstico CORS / Mixed Content / Offline"]
```

### 3.3 Mudanças Necessárias Passo a Passo

#### Passo 1 — Novo Provedor / Presets em `data/ai-models.json`
Adicionar o provedor dedicado `llamacpp` (ou unificar locais com presets rápidos) mantendo compatibilidade com configurações salvas do provedor `custom`:

```json
"llamacpp": {
  "id": "llamacpp",
  "name": "Local: llama.cpp / llamafile (http://127.0.0.1:8081/v1)",
  "isLocal": true,
  "protocol": "openai-local",
  "endpoint": "http://127.0.0.1:8081/v1",
  "requiresKey": false,
  "allowOptionalKey": true,
  "supportsJsonSchema": true,
  "defaultTimeoutMs": 120000,
  "keyPlaceholder": "Opcional (preencha apenas se usar --api-key)",
  "keyUrl": "",
  "keyHelp": "Roda 100% local via llama-server (llama.cpp) ou llamafile. Informe a Base URL (ex.: http://127.0.0.1:8081/v1) e clique em Testar / Detectar modelos.",
  "presets": [
    { "label": "llama.cpp (:8081)", "endpoint": "http://127.0.0.1:8081/v1" },
    { "label": "llamafile (:8080)", "endpoint": "http://127.0.0.1:8080/v1" },
    { "label": "LM Studio (:1234)", "endpoint": "http://127.0.0.1:1234/v1" },
    { "label": "Ollama (:11434)", "endpoint": "http://127.0.0.1:11434/v1" }
  ],
  "defaultModel": "local-model",
  "fallbackModels": [],
  "models": [
    {
      "id": "local-model",
      "name": "Modelo ativo no servidor (auto)"
    }
  ]
}
```

> **Dica de compatibilidade:** Manter o provedor `custom` existente (ou migrá-lo suavemente no `AppStore` preservando `customEndpoint` já salvo) para não quebrar quem já usa Ollama.

#### Passo 2 — Normalização Inteligente de URLs (`js/ai-service.js`)
Aceitar qualquer formato que o usuário digitar (`http://127.0.0.1:8081`, `http://127.0.0.1:8081/v1`, `http://127.0.0.1:8081/v1/`, `http://127.0.0.1:8081/v1/chat/completions`):

```js
export function normalizeOpenAICompatibleUrls(rawUrl, fallback = 'http://127.0.0.1:8081/v1') {
  const input = String(rawUrl || fallback).trim().replace(/\/+$/, '');
  const parsed = new URL(input);
  const origin = parsed.origin;

  // Remove sufixo /chat/completions se o usuário colou a URL completa
  const cleanPath = parsed.pathname
    .replace(/\/chat\/completions\/?$/i, '')
    .replace(/\/models\/?$/i, '')
    .replace(/\/+$/, '');

  // Garante /v1 quando o usuário informou apenas http://127.0.0.1:8081
  const v1Base = cleanPath ? `${origin}${cleanPath}` : `${origin}/v1`;

  return {
    origin,
    baseUrl: v1Base,
    chatUrl: `${v1Base}/chat/completions`,
    modelsUrl: `${v1Base}/models`,
    healthUrl: `${origin}/health`,
    propsUrl: `${origin}/props`,
    ollamaTagsUrl: `${origin}/api/tags`
  };
}
```

#### Passo 3 — Descoberta Universal de Modelos + Health Check (`probeLocalServer`)
Substituir `fetchOllamaLocalModels` por uma função universal `probeLocalServer(endpoint, apiKey)`:
1. Consulta `GET {healthUrl}` (timeout 3s, silencioso se `404`):
   - Se `503`: retorna status `loading` ("Servidor encontrado, aguardando carregamento do modelo na memória...").
2. Consulta `GET {modelsUrl}` (enviando `Authorization: Bearer ${apiKey}` se informada):
   - Parseia `json.data` no padrão OpenAI (`m.id`, exibindo nome amigável sem caminhos longos de `.gguf`).
3. Se `/v1/models` falhar com `404` (ex.: Ollama antigo ou proxy sem `/v1/models`), tenta fallback `GET {ollamaTagsUrl}` e, em seguida, `GET {propsUrl}` (`llama.cpp` retorna `model_alias` ou `default_generation_settings.model`).
4. Retorna `{ ok: true, status: 'ready', latencyMs, models, serverType }`.
5. Salva os modelos descobertos em `store.saveAiProviderSettings({ providerId, cachedModels: models })` e seleciona automaticamente o primeiro modelo válido.

#### Passo 4 — Structured Outputs (JSON Schema / GBNF) com Fallback Seguro
Modelos locais menores (3B, 4B, 7B, 8B quantizados Q4_K_M) frequentemente adicionam texto antes/depois do JSON ou quebram aspas. O `llama-server` resolve isso na raiz com amostragem guiada por gramática GBNF quando recebe `response_format`:

```js
const PROMPT_JSON_SCHEMA = {
  type: 'json_schema',
  json_schema: {
    name: 'prompt_lab_output',
    strict: true,
    schema: {
      type: 'object',
      additionalProperties: false,
      required: ['title', 'category', 'description', 'positive', 'negative'],
      properties: {
        title: { type: 'string' },
        category: { type: 'string' },
        description: { type: 'string' },
        positive: { type: 'string' },
        negative: { type: 'string' }
      }
    }
  }
};
```

- Enviar `response_format: PROMPT_JSON_SCHEMA` quando a opção `"Forçar JSON estruturado (recomendado para llama.cpp)"` estiver ativa (padrão `true` para `llamacpp`).
- **Fallback automático:** Se o servidor local (ex.: `llamafile` mais antigo) responder `HTTP 400` ou `422` rejeitando `response_format`, repetir automaticamente a requisição uma única vez sem `response_format` e usar o `parseLLMResponse` tolerante.
- **Controle de thinking em modelos locais (Qwen3 / DeepSeek-R1):** Adicionar checkbox opcional `"Desativar raciocínio longo (chat_template_kwargs)"` enviando `chat_template_kwargs: { enable_thinking: false }` quando suportado (ou sufixo `/no_think` opcional), reduzindo a latência local em 3x–10x.

#### Passo 5 — Timeout, Cancelamento (`AbortController`) e Streaming SSE
- Adicionar `AbortController` na `PromptLabApp` (`this.aiAbortController`):
  - Timeout configurável (ex.: `30s` para nuvem, `120s` ou `180s` para local).
  - Durante a geração, exibir botão **`⏹ Cancelar`** ao lado do botão em andamento.
- **Streaming (`stream: true`):** Especialmente valioso em `llama.cpp` / `llamafile` rodando em CPU:
  - Ler chunks SSE (`data: {...}\n\n`), exibir contador em tempo real (`⏳ Recebendo… 48 tokens · 12.4 tok/s`) e ao final parsear o JSON completo.
  - Se o servidor não suportar streaming ou retornar `application/json`, cair automaticamente para o modo não-streaming.

#### Passo 6 — Melhorias na UI do Modal `#aiModal` para Servidores Locais
1. **Permitir API Key opcional (`allowOptionalKey: true`):** Não desabilitar `#formAiKey` quando `isLocal === true`; exibir rótulo `"API Key (Opcional — use apenas se o servidor tiver --api-key)"`.
2. **Barra de Presets Locais:** Botões rápidos de 1 clique (`llama.cpp :8081`, `llamafile :8080`, `Ollama :11434`, `LM Studio :1234`) acima do campo `#formAiEndpoint`.
3. **Botão `⚡ Testar conexão & detectar modelos`:** Mostra badge inline de status (`🟢 Online · 14ms · qwen2.5-7b-instruct.gguf`, `🟡 Carregando modelo (503)` ou `🔴 Offline / CORS`).
4. **Parâmetros avançados recolhíveis (`<details>`):** `max_tokens`, `timeout (s)`, `JSON estruturado (GBNF)`, `Streaming SSE`, `Desativar thinking`.
5. **Guia rápido de inicialização (CORS & Mixed Content):** Se ocorrer erro de conexão em endpoint `localhost`/`127.0.0.1`, exibir mensagem orientada com os comandos prontos:
   - **llama.cpp:** `llama-server -m modelo.gguf --host 127.0.0.1 --port 8081 -c 4096`
   - **llamafile:** `modelo.llamafile --server --nobrowser --host 127.0.0.1 --port 8081`
   - **Aviso de Mixed Content:** Se `window.location.protocol === 'https:'` tentando chamar `http://127.0.0.1:...`, avisar o usuário para abrir o Prompt Lab em `http://127.0.0.1` / `http://localhost` (Chrome permite `localhost` em contextos seguros, mas Firefox/Safari/políticas corporativas podem bloquear).

---

## 4. Melhorias de Arquitetura, UX, Acessibilidade e Segurança

### 4.1 Arquitetura e Modularização
`js/app.js` possui **1.811 linhas** em uma única classe. Recomenda-se fatiar mantendo *zero-build* (ES Modules nativos):

```text
js/
├── app.js                  # Bootstrap e coordenação de alto nível (~250 linhas)
├── store.js                # AppStore (antigo storage.js, com migrações versionadas)
├── services/
│   ├── data-service.js     # Carregamento JSON e busca normalizada
│   ├── ai-service.js       # Orquestração multi-provedor, fallback, streaming e abort
│   ├── local-llm.js        # Normalização de URLs, probe /health + /v1/models + /api/tags
│   └── json-parser.js      # stripThinking, repairJson, extractFieldsFallback (testável!)
├── ui/
│   ├── library-view.js     # Filtros, chips, lista de prompts e atalhos de navegação
│   ├── workbench-view.js   # Edição de prompt, métricas CLIP/T5, cópia
│   ├── model-panel.js      # Perfis de modelo de imagem e parâmetros da sessão
│   ├── ai-modal.js         # Configuração multi-provedor e diagnóstico local
│   ├── history-modal.js    # Histórico e comparação de testes
│   └── modal-manager.js    # Focus trap, scroll lock, confirm acessível e toast
└── utils/
    ├── dom.js              # $, make, debounce, copyToClipboard
    └── metrics.js          # computePromptMetrics (consciente de CLIP vs T5/Qwen)
```

### 4.2 UX e Qualidade de Vida (QoL)
- **Alerta de tokens consciente do modelo de imagem:** Hoje o alerta `>77 CLIP` aparece mesmo quando o modelo selecionado é `Z-Image-Turbo` ou `FLUX.2 Klein` (que usam encoders T5/Qwen e aceitam 256–512+ tokens!). Adicionar metadado `encoder: "clip" | "t5" | "qwen"` e `maxRecommendedTokens` em `data/models.json` para adaptar o limiar de aviso.
- **Suporte a mais operações de IA no Assistente:**
  - **Traduzir EN → PT** (para o usuário entender rapidamente prompts em inglês da biblioteca).
  - **Gerar 3 variações** (ex.: Cinematográfica, Editorial, Minimalista) para teste A/B.
  - **Otimizar para o modelo ativo** (botão rápido que converte prompt estilo tag-spam SDXL para prosa natural FLUX/Z-Image e vice-versa).
  - **Gerar apenas Prompt Negativo** coerente com o prompt positivo atual.
- **Focus trap e scroll lock nos modais:** Impedir que `Tab` saia do modal aberto e travar `overflow: hidden` no `body` enquanto houver modal aberto.
- **Indicador de progresso e feedback de erros persistente:** Erros longos da IA (como instruções de CORS ou privacidade do OpenRouter) somem em 3 segundos no `#toast`. Criar um banner de erro dispensável dentro da `.ai-generator-box` (ou aumentar a duração do toast para erros + botão "Fechar").

### 4.3 Segurança e Privacidade
- **Opção de persistência efêmera de chaves (`sessionStorage`):** Permitir que o usuário escolha salvar API keys apenas na sessão atual do navegador (útil em PCs compartilhados/laboratórios educacionais).
- **Botão "Limpar todas as chaves" e mascaramento visual:** Adicionar botão de mostrar/ocultar senha (`👁`) no campo `#formAiKey` e opção de revogar todas as chaves salvas de uma vez.
- **Validação estrita na importação JSON:** Validar todos os campos de prompts e modelos, além de suportar um modo "Mesclar vs Substituir" e relatório detalhado (`X prompts adicionados, Y atualizados, Z ignorados`).

### 4.4 Qualidade e Testes Automatizados
Sem precisar de frameworks pesados, é possível usar o **Node.js test runner nativo (`node --test`)** para testar toda a camada pura (`json-parser.js`, `local-llm.js`, `metrics.js`, `data-service.js` e `AppStore` com mock de `localStorage`):
- Casos de teste para `parseLLMResponse` (JSON válido, JSON com `<think>`, quebras de linha literais, vírgula sobrando, Markdown, `reasoning_content` truncado).
- Casos de teste para `normalizeOpenAICompatibleUrls` (`:8081`, `:8081/`, `:8081/v1`, `:8081/v1/chat/completions`, IPv4/localhost).
- Casos de teste para `importBackupData` (payload válido, inválido, limites de tamanho, proteção contra sobrescrita de `built-*`).

---

## 5. Oportunidades Estratégicas de Produto

1. **Integração com Geradores de Imagem Locais (Evolução do `sd-cli` da v1.1):**
   - **Curto prazo:** Reintegrar como painel recolhível o **Gerador de Comando PowerShell (`sd-cli.exe`)** que existia em `Prompt_Lab_v1_1.html`, aproveitando `flashAttentionOptions` e `samplerMap` que já estão em `data/resolutions.json`!
   - **Médio prazo:** Integrar diretamente via HTTP local com **`sd-server` (`stable-diffusion.cpp`)**, **Automatic1111 / Forge (`/sdapi/v1/txt2img`)** ou **ComfyUI (`/prompt`)**, permitindo clicar em **"▶ Gerar imagem localmente"** e visualizar o resultado direto na bancada para comparação A/B!
2. **Avaliação Comparativa de Modelos (Benchmark Visual):**
   - No histórico de testes, permitir registrar nota (`1–5 ★`), tempo de geração (segundos), uso de VRAM e anotações qualitativas por modelo/seed — alinhado perfeitamente ao propósito educacional/científico dos prompts da biblioteca (ex.: Astronomia, Robótica, Tipografia em PT-BR).
3. **Templates Parametrizados (`{{variaveis}}`):**
   - Permitir criar prompts com placeholders como `{{assunto}}`, `{{iluminacao}}`, `{{lente}}`, renderizando inputs rápidos na bancada para gerar dezenas de testes controlados mudando apenas uma variável.
4. **Modo Visão (Image-to-Prompt) com Modelos Multimodais Locais (`llama.cpp` / `llamafile` com `mmproj`):**
   - Tanto `llama-server` quanto `llamafile` suportam modelos multimodais (ex.: Gemma 3 Vision, Qwen2.5-VL, LLaVA) via `/v1/chat/completions` com `image_url` base64! O usuário poderia arrastar uma imagem de referência para a bancada e pedir ao modelo local para fazer **engenharia reversa do prompt**!
5. **PWA Offline-First:**
   - Adicionar `manifest.json` e Service Worker simples para cachear os arquivos estáticos, permitindo instalar o Prompt Lab como aplicativo desktop no Windows/Linux/macOS funcionando 100% sem internet junto com `llama.cpp` / `llamafile`.

---

## 6. Roadmap Priorizado de Implementação

### Fase P0 — Correções Críticas e Base para LLM Local (Alto Impacto / Esforço Baixo-Médio) ✅ Concluída em 20/12/2026
- [x] Corrigir `z-index` do `#toast` acima dos modais (`css/styles.css`).
- [x] Corrigir bug de `clearDraft` ao criar novo prompt (`js/app.js`).
- [x] Corrigir loop de fallback em erros de rede/CORS e proteção contra `reasoning_content` truncado (`js/ai-service.js`).
- [x] Implementar `normalizeOpenAICompatibleUrls()` e `probeLocalServer()` suportando `/health`, `/v1/models`, `/props` e fallback `/api/tags`.
- [x] Adicionar provedor **`llamacpp` (`llama.cpp / llamafile`)** com presets rápidos (`:8081`, `:8080`, `:11434`, `:1234`), API Key opcional e persistência de modelos descobertos por provedor (`cachedModelsByProvider`).
- [x] Adicionar `AbortController`, timeout configurável e botão **`⏹ Cancelar`**.
- [x] Limpar textos legados (`NVIDIA`, `OpenRouter` hardcoded, versão `v1.2`) e criar `.gitignore` *(nota: remover `.lnk` do índice ao executar `git rm` no commit)*.

### Fase P1 — Experiência Premium com Modelos Locais & Qualidade (Esforço Médio)
- [ ] Suporte a `response_format` (`json_schema` / GBNF) com retry automático sem schema em servidores antigos.
- [ ] Suporte a Streaming SSE (`stream: true`) com feedback de progresso/tokens na UI.
- [ ] Opção para desativar raciocínio longo (`enable_thinking: false`) e configurar `max_tokens` / `temperature`.
- [ ] Diagnóstico inteligente de erros locais (CORS, Mixed Content, servidor offline, 503 loading) com banner dispensável na UI.
- [ ] Corrigir persistência excessiva em `renderPromptList()`, validação numérica de parâmetros, `defaultSeed` e sanitização completa de backup.
- [ ] Adicionar suíte de testes unitários com `node --test`.

### Fase P2 — Refatoração Modular & Expansão do Laboratório (Esforço Médio-Alto)
- [ ] Modularizar `js/app.js` em módulos ES (`services/`, `ui/`, `utils/`).
- [ ] Reintegrar painel recolhível de **Comando PowerShell (`sd-cli.exe`)** usando `data/resolutions.json` + resgatar perfil `FLUX.2 Klein 4B (Q8)`.
- [ ] Adaptar alerta de tokens (`CLIP` vs `T5/Qwen`) por perfil de modelo de imagem.
- [ ] Adicionar focus trap + scroll lock nos modais e novas ações de IA (EN→PT, Gerar 3 variações, Adaptar ao modelo ativo).
- [ ] Adicionar `README.md` + script `iniciar.ps1` para subir servidor HTTP local com 1 clique.

### Fase P3 — Diferenciais Avançados (Longo Prazo)
- [ ] Image-to-Prompt (engenharia reversa de imagem) via modelos multimodais locais no `llama-server` / `llamafile`.
- [ ] Integração direta via HTTP com `sd-server` / ComfyUI / Automatic1111 para geração e galeria comparativa local.
- [ ] Templates parametrizados com `{{variaveis}}` e sistema de avaliação/benchmark por modelo no histórico.
- [ ] Empacotamento PWA offline-first (`manifest.json` + Service Worker).
