# Prompt Lab

> **Versão atual:** `v1.2`  
> Aplicação web local, **zero-build** e **zero-dependencies** para organizar, refinar, traduzir e comparar prompts e parâmetros de geração de imagens em modelos locais (como **Z-Image-Turbo**, **FLUX.2 Klein**, **FLUX.1 schnell**, **SDXL-Turbo** e **Juggernaut XL**).

Funciona 100% no navegador (HTML5, CSS3, JavaScript ES Modules e JSONs estáticos), com assistente de IA integrado compatível tanto com provedores em nuvem quanto com **LLMs 100% locais** via **`llama.cpp` (`llama-server`)**, **`llamafile`**, **LM Studio** e **Ollama**.

---

## Principais Recursos

- **Biblioteca de Prompts Curada:** 37 prompts de fábrica organizados em 9 categorias (`Fotorealismo`, `Paisagens`, `Abstrato`, `Ilustração educacional`, `Cena complexa`, `Tipografia`, `Ilustração artística`, `3D e design` e `Macro e natureza`), prontos para testar e duplicar.
- **Busca Instantânea e Organização:** Pesquisa sem acentos (normalização `NFD`), filtro por categoria, filtro de favoritos (`★`), ordenação (`Padrão`, `A–Z`, `Mais recentes`) e sorteio aleatório (`⤨`).
- **Bancada com Rascunhos e Métricas:** Edição livre de prompt positivo/negativo com salvamento automático de rascunhos na sessão, contador de palavras/caracteres/tokens e alerta visual acima de **77 tokens** (limite padrão de 1 bloco CLIP).
- **Assistente de Prompt por IA Multi-Provedor:**
  - **Criar das palavras-chave:** transforma ideias em português em prompts estruturados em inglês técnico.
  - **Refinar / Expandir atual:** enriquece iluminação, óptica, composição e texturas do prompt em edição.
  - **Traduzir PT → EN:** traduz preservando textos literais entre aspas em português (ideal para testes de `Tipografia`).
  - **Preenchimento automático no modal:** gere título, categoria, objetivo, positivo e negativo ao criar um novo prompt.
  - **Cancelamento e Timeout:** controle via `AbortController` com botão **`⏹ Cancelar`** e timeout configurável.
- **Perfis de Modelos de Imagem:** Carrega automaticamente `CFG Scale`, `Steps`, `Sampler`, `Resolução`, `Seed` (sorteio `🎲` ou aleatória `-1`) e notas sobre suporte a prompt negativo. Permite criar e editar perfis próprios.
- **Histórico de Testes Comparativos:** Ao copiar um teste completo (`Ctrl+Enter`), o Prompt Lab salva os últimos **15 testes** com restauração de 1 clique na bancada.
- **Backup Portátil e Temas:** Exportação/Importação em JSON (prompts personalizados, modelos personalizados e favoritos — **nunca** inclui chaves de API) e alternância entre tema escuro e claro.

---

## Como Executar Localmente

> **Importante:** Não abra `index.html` diretamente com duplo clique (`file://`). Os navegadores bloqueiam ES Modules (`<script type="module">`) e `fetch('./data/*.json')` nesse protocolo por segurança (CORS).

Sirva a pasta raiz do projeto usando um servidor HTTP local simples:

### Opção 1 — Python (recomendado)
```powershell
python -m http.server 8000 --bind 127.0.0.1
```

### Opção 2 — Node.js
```powershell
npx serve . -l 8000
```

Depois, abra no navegador:

```text
http://127.0.0.1:8000
```

> **Dica:** Prefira acessar sempre por `http://127.0.0.1:8000` (em vez de `localhost` ou IP da rede `192.168.x.x`) para manter o mesmo host loopback dos servidores locais (`llama-server` / `llamafile`) e evitar bloqueios de *Local / Private Network Access* no Chrome/Edge.

---

## Como Usar o Assistente de IA

Clique em **✨ Configurar IA** no topo (ou **⚙ Configurar IA / modelo** na bancada) e escolha um dos provedores:

### 1. Modelos 100% Locais (`llama.cpp` / `llamafile` / LM Studio / Ollama)

Ideal para privacidade total, custo zero e uso offline.

#### Subindo o `llama-server` (`llama.cpp`)
```powershell
.\llama-server.exe -m ..\model\seu-modelo.gguf --host 127.0.0.1 --port 8081 -c 8192
```

#### Subindo um `llamafile`
```powershell
.\seu-modelo.llamafile --server --nobrowser --host 127.0.0.1 --port 8081
```

#### Configurando no Prompt Lab
1. Em **Provedor de IA**, selecione **`Local: llama.cpp / llamafile (http://127.0.0.1:8081/v1)`** (ou **`Local: Ollama / Outro OpenAI-Compatible`**).
2. Use um dos presets de 1 clique (`llama.cpp :8081`, `llamafile :8080`, `LM Studio :1234`, `Ollama :11434`) ou informe a Base URL desejada (aceita `http://127.0.0.1:8081`, `.../v1` ou `.../v1/chat/completions`).
3. *(Opcional)* Se o servidor foi iniciado com `--api-key`, informe a chave no campo **API Key (Opcional)**.
4. Ajuste o **timeout em segundos** se estiver rodando modelos grandes ou em CPU (padrão: `120s`).
5. Clique em **⚡ Testar conexão & detectar modelos** — a aplicação verifica `/health`, descobre os modelos via `/v1/models` (com fallback para `/api/tags` e `/props`) e salva a lista automaticamente.
6. Clique em **Salvar configuração IA**.

### 2. Provedores em Nuvem (Gratuitos / OpenAI-Compatible)

| Provedor | API Key | Observações |
| :--- | :---: | :--- |
| **OpenRouter (`:free`)** | Gratuita | Crie em [openrouter.ai/keys](https://openrouter.ai/keys). Ative *"Enable free endpoints"* em `openrouter.ai/settings/privacy` para evitar erro `404`. Inclui botão para atualizar modelos `:free` ao vivo e fallback automático. |
| **Groq Cloud** | Gratuita | Inferência ultrarrápida (Llama 3.3 70B / 3.1 8B). Crie em [console.groq.com/keys](https://console.groq.com/keys). |
| **Google Gemini** | Gratuita | Gemini 2.5 Flash / 2.0 Flash via endpoint OpenAI-compatible do [Google AI Studio](https://aistudio.google.com/apikey). |
| **Free.ai** | Opcional (funciona sem chave) | Motor próprio gratuito (`https://api.free.ai/v1`, padrão `auto` com CORS liberado) e atualização dinâmica de modelos gratuitos via `/v1/models`. |
| **Pollinations AI** | Não requer | Zero configuração; funciona direto no navegador sem cadastro. |

> **Uso Online vs Local:** Se você hospedar o Prompt Lab online em `https://...`, navegadores modernos (especialmente Chrome/Edge) bloqueiam chamadas diretas para `http://127.0.0.1:8081` por *Local / Private Network Access*. Para usar modelos locais, execute o Prompt Lab localmente em `http://127.0.0.1:8000` (ou exponha seu servidor local via túnel HTTPS autenticado com `--api-key`, como Tailscale Serve ou Cloudflare Tunnel).

---

## Atalhos de Teclado

Quando nenhum modal estiver aberto:

| Atalho | Ação |
| :--- | :--- |
| `Ctrl` + `Enter` | Copia o teste completo (modelo + parâmetros + prompts) e registra no Histórico |
| `Ctrl` + `Shift` + `C` | Copia apenas o prompt positivo |
| `Ctrl` + `K` ou `/` | Foca o campo de busca da biblioteca |
| `Alt` + `↑` / `↓` | Navega para o prompt anterior / próximo da lista filtrada |
| `Esc` | Fecha o modal aberto |

---

## Privacidade, Armazenamento e Backup

Todos os dados ficam salvos exclusivamente no `localStorage` do seu navegador, separados em duas chaves:

- **`prompt-lab:v1`** — prompts personalizados, perfis de modelos personalizados, favoritos, tema, filtros, rascunhos temporários (`drafts`), parâmetros da sessão e histórico dos últimos 15 testes.
- **`prompt-lab:ai-v1`** — provedor de IA ativo, chaves de API, endpoints locais, timeouts e cache de modelos detectados.

Ao clicar em **↓ Exportar JSON**, apenas seus prompts personalizados, perfis de modelos personalizados e favoritos são exportados — **nenhuma chave de API é incluída no arquivo de backup**.

---

## Estrutura do Projeto

```text
prompt-img/
├── index.html                          # Interface principal (biblioteca, bancada e 5 modais)
├── css/
│   └── styles.css                      # Design system completo (dark/light e responsivo)
├── js/
│   ├── app.js                          # Controlador principal da UI e eventos
│   ├── storage.js                      # Estado persistente (localStorage) e backup JSON
│   ├── ai-service.js                   # Cliente IA multi-provedor, probe local e parser JSON
│   └── data-service.js                 # Carregamento paralelo dos JSONs e busca sem acentos
├── data/
│   ├── prompts.json                    # 37 prompts padrão de fábrica + prompt negativo padrão
│   ├── models.json                     # Perfis padrão de modelos de imagem
│   ├── resolutions.json                # Resoluções e configurações padrão
│   └── ai-models.json                  # Catálogo de provedores de IA (nuvem e locais)
├── img/
│   └── ia.png                          # Logo da aplicação
├── favicon.ico                         # Ícone da aba
├── Prompt_Lab_v1_1.html                # [Legado] Versão antiga single-file (referência histórica)
├── AGENTS.md                           # Guia rápido de contexto para agentes de IA
└── docs/
    ├── CONTEXTO_APLICACAO.md           # Documentação técnica completa (schemas, DOM, changelog)
    └── RELATORIO_ANALISE_MELHORIAS.md  # Auditoria técnica e roadmap de evolução (P0–P3)
```

### Personalizando a Biblioteca Padrão
Você pode customizar diretamente os arquivos em `data/` sem precisar compilar nada:
- **`data/prompts.json`** — adicione ou ajuste prompts de fábrica e o `defaultNegative`.
- **`data/models.json`** — adicione novos perfis de geradores de imagem (`cfg`, `steps`, `sampler`, `res`, `negative`, `note`).
- **`data/resolutions.json`** — adicione novas resoluções ao seletor.
- **`data/ai-models.json`** — ajuste presets, endpoints padrão ou modelos sugeridos por provedor de IA.

---

## Documentação Complementar

- **[AGENTS.md](AGENTS.md):** Regras de engenharia, arquitetura e protocolo para agentes de IA / LLMs.
- **[docs/CONTEXTO_APLICACAO.md](docs/CONTEXTO_APLICACAO.md):** Referência técnica detalhada (fluxo de dados, módulos, schemas JSON/`localStorage`, IDs do DOM e Changelog Vivo).
- **[docs/RELATORIO_ANALISE_MELHORIAS.md](docs/RELATORIO_ANALISE_MELHORIAS.md):** Relatório de auditoria, especificação da integração local e roadmap de melhorias (`P0` concluída; `P1`–`P3` planejadas).
