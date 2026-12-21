# AGENTS.md — Guia de Contexto para Agentes de IA e LLMs

Este arquivo fornece contexto imediato, regras de engenharia e mapa de evolução do projeto **Prompt Lab** (`prompt-img`) para qualquer agente de IA ou modelo de linguagem que trabalhe neste repositório.

> **Documentação complementar obrigatória:**
> - Contexto técnico completo (schemas, fluxos, IDs do DOM, APIs e changelog): [`docs/CONTEXTO_APLICACAO.md`](docs/CONTEXTO_APLICACAO.md)
> - Auditoria completa e plano de implementação (bugs, melhorias e integração `llama.cpp` / `llamafile`): [`docs/RELATORIO_ANALISE_MELHORIAS.md`](docs/RELATORIO_ANALISE_MELHORIAS.md)

---

## 1. Visão Geral Rápida

- **O que é:** Aplicação web cliente-side para gerenciar uma biblioteca de prompts de teste para geradores de imagem locais (Z-Image-Turbo, FLUX.2 Klein, FLUX.1 schnell, SDXL-Turbo, Juggernaut XL), configurar perfis de parâmetros (`CFG`, `Steps`, `Sampler`, `Resolução`, `Seed`), manter histórico de testes copiados e criar/refinar/traduzir prompts usando LLMs (nuvem ou locais).
- **Stack:** 100% estática, **zero-build** e **zero-dependencies** — HTML5, CSS3 (variáveis CSS + dark/light), JavaScript Vanilla com ES Modules nativos (`<script type="module" src="js/app.js">`) e arquivos de dados em JSON.
- **Idioma da UI e comentários:** Português do Brasil (`pt-BR`). Prompts de geração de imagem são produzidos em inglês técnico (exceto textos literais entre aspas em `"Tipografia"`, que preservam acentuação em português).

---

## 2. Como Executar Localmente

A aplicação **não funciona via `file://`** (navegadores bloqueiam ES Modules e `fetch('./data/*.json')` por CORS). Sirva a raiz do repositório por HTTP local:

```powershell
# Opção 1: Python
python -m http.server 8000

# Opção 2: Node.js
npx serve . -l 8000
```

Acesse: `http://127.0.0.1:8000` (ou `http://localhost:8000`).  
Usar `http://127.0.0.1` evita problemas de *Mixed Content* ao conectar com servidores LLM locais (`llama-server`, `llamafile`, Ollama, LM Studio).

---

## 3. Mapa de Arquivos do Repositório

```text
prompt-img/
├── index.html                          # Aplicação principal ativa (shell, bancada e 5 modais)
├── css/
│   └── styles.css                      # Design system completo (dark/light, responsivo)
├── js/
│   ├── app.js                          # Controlador principal monolítico (PromptLabApp, ~1811 linhas)
│   ├── storage.js                      # Estado persistente em localStorage (AppStore) e backup JSON
│   ├── ai-service.js                   # Cliente HTTP multi-provedor, fallback, parser resiliente de JSON
│   └── data-service.js                 # Carregamento paralelo dos JSONs + normalização de busca NFD
├── data/
│   ├── prompts.json                    # 37 prompts padrão (built-0..36) em 9 categorias + defaultNegative
│   ├── models.json                     # 6 perfis de modelos de geração de imagem
│   ├── resolutions.json                # 9 resoluções + defaults (+ chaves legadas sd-cli ainda não usadas)
│   └── ai-models.json                  # Definições dos provedores de IA (openrouter, groq, gemini, freeai, pollinations, llamacpp, custom)
├── img/
│   └── ia.png                          # Logo exibida no cabeçalho
├── favicon.ico                         # Ícone da página
├── .gitignore                          # Ignora *.lnk, temporários de SO e IDEs
├── README.md                           # Guia de uso, execução local e configuração de IA (nuvem e local)
├── Prompt_Lab_v1_1.html                # [LEGADO] Versão antiga single-file (continha gerador PowerShell sd-cli.exe)
├── AGENTS.md                           # Este guia de instruções rápidas para agentes de IA
└── docs/
    ├── CONTEXTO_APLICACAO.md           # Referência técnica completa da aplicação e histórico de alterações
    └── RELATORIO_ANALISE_MELHORIAS.md  # Relatório de auditoria, bugs e roadmap (inclui llama.cpp / llamafile)
```

> **Atenção:** `Prompt_Lab_v1_1.html` é um arquivo legado histórico. **Não o edite** ao implementar novas funcionalidades — trabalhe em `index.html`, `css/`, `js/` e `data/`.

---

## 4. Regras Obrigatórias de Desenvolvimento

1. **Manter Zero-Build / Zero-Dependencies:** Não introduza bundlers (Webpack/Vite) nem frameworks pesados sem solicitação explícita do usuário. Use ES Modules nativos.
2. **Segurança contra XSS:** Nunca use `innerHTML` ou `outerHTML` com dados de usuário, JSON importado ou respostas de LLMs. Use `document.createElement`, `textContent`, `replaceChildren` e `CSS.escape()` para seletores dinâmicos.
3. **Privacidade de Chaves de API:** Chaves de API ficam exclusivamente na chave `prompt-lab:ai-v1` do `localStorage`. **Nunca** inclua chaves de API em `createBackupPayload()` (exportação JSON) nem em logs/toasts.
4. **Compatibilidade de Persistência:** Ao evoluir o formato de `prompt-lab:v1` ou `prompt-lab:ai-v1`, garanta migração retrocompatível (como já feito no construtor de `AppStore` para chaves legadas do OpenRouter).
5. **Preservação de Prompts/Modelos de Fábrica:** IDs `built-*` (prompts) e IDs sem prefixo `custom-*` (modelos de imagem) são imutáveis; edições devem duplicar para `mine-*` ou `custom-*`.
6. **Resiliência com LLMs:** Toda chamada de IA deve tolerar respostas com tags `<think>...</think>`, cercas Markdown e JSON imperfeito, nunca expondo exceções não tratadas na interface.
7. **Suporte a LLMs Locais (`llama.cpp` / `llamafile`):**
   - Sempre normalize Base URLs aceitando `http://127.0.0.1:8081`, `http://127.0.0.1:8081/v1` e `http://127.0.0.1:8081/v1/chat/completions`.
   - Use descoberta OpenAI-compatible (`GET /v1/models`) como padrão, com fallback para `/api/tags` (Ollama) e `/props` (`llama.cpp`), e suporte a `GET /health`.
   - Permita API Key **opcional** (para servidores com `--api-key`), timeout configurável com `AbortController` e fallback seguro se `response_format` (`json_schema`) for rejeitado com `HTTP 400/422`.

---

## 5. Estado Atual dos Bugs Conhecidos e Alterações Planejadas

Antes de iniciar qualquer tarefa, consulte os itens detalhados em [`docs/RELATORIO_ANALISE_MELHORIAS.md`](docs/RELATORIO_ANALISE_MELHORIAS.md):

- **P0 (Concluída em v1.2 — 20/12/2026):**
  - ✅ `BUG-01` (`.toast` elevado para `z-index: 50`), `BUG-02` (`clearDraft` preserva rascunho ao criar novo prompt), `BUG-03` (interrompe fallback em erro de rede/CORS/aborto), `BUG-04` (não promove `reasoning_content` truncado para `positive`).
  - ✅ Integração completa **`llama.cpp` (`llama-server`) / `llamafile`** (`http://127.0.0.1:8081/v1`, normalização de URL, `probeLocalServer`, presets locais, API Key opcional, persistência `cachedModelsByProvider`, `AbortController` + timeout + botão Cancelar).
  - ✅ Limpeza de textos legados (`NVIDIA`, `OpenRouter` hardcoded, versão `v1.2`) e criação de `.gitignore`.
- **P1 (Qualidade e Experiência Local):** `response_format` (GBNF/JSON Schema) com fallback, Streaming SSE, toggle `enable_thinking: false`, diagnóstico de CORS/Mixed Content, correção de `persist()` em `renderPromptList()`, validação numérica de parâmetros, `node --test`.
- **P2 (Arquitetura e Expansão):** Modularização de `js/app.js`, reintegração opcional de gerador `sd-cli.exe` (`Prompt_Lab_v1_1.html`), alerta de tokens consciente de `CLIP` vs `T5/Qwen`, focus trap em modais, novas ações de IA (EN→PT, variações).
- **P3 (Oportunidades Futuras):** Image-to-Prompt (modelos multimodais locais), integração HTTP direta com `sd-server`/ComfyUI/A1111, templates `{{variaveis}}`, PWA offline-first.

---

## 6. Protocolo para Agentes de IA após Alterações

Sempre que um agente implementar correções ou novas funcionalidades neste repositório, ele **DEVE**:
1. Atualizar a seção **Changelog / Registro de Alterações** em [`docs/CONTEXTO_APLICACAO.md`](docs/CONTEXTO_APLICACAO.md) descrevendo arquivos alterados, novos campos de JSON/`localStorage` e novos comportamentos.
2. Marcar os itens concluídos no roadmap em [`docs/RELATORIO_ANALISE_MELHORIAS.md`](docs/RELATORIO_ANALISE_MELHORIAS.md).
3. Atualizar este `AGENTS.md` se a estrutura de diretórios, endpoints, comandos ou regras de arquitetura mudarem.
