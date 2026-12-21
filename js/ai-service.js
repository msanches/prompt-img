/**
 * @file ai-service.js
 * Serviço multi-provedor de geração, refinamento e tradução de prompts via IA
 * (OpenRouter :free, Groq Cloud, Google Gemini AI Studio, Free.ai, Pollinations e
 * servidores locais OpenAI-compatible: llama.cpp / llamafile / Ollama / LM Studio).
 *
 * Recursos:
 * 1. Normalização automática de URLs locais (/v1, /v1/chat/completions, /v1/models, /health, /props).
 * 2. Descoberta universal de servidores locais (probeLocalServer) com suporte a API Key opcional.
 * 3. Cancelamento via AbortController e timeout configurável.
 * 4. Parser resiliente de JSON (<think>, reparo, extrator tolerante) com proteção contra reasoning_content truncado.
 * 5. Fila de fallback em cascata para nuvem, interrompendo imediatamente em erros de rede/CORS/autenticação/aborto.
 */

let liveOpenRouterFreeCache = null;

/**
 * Remove blocos de pensamento `<think>...</think>` e cercas markdown.
 * @param {string} raw
 * @returns {string}
 */
function stripThinkingAndFences(raw) {
  return String(raw || '')
    .replace(/<think>[\s\S]*?<\/think>/gi, '')
    .replace(/<thinking>[\s\S]*?<\/thinking>/gi, '')
    .trim();
}

/**
 * Tenta reparar erros comuns de JSON gerados por LLMs (quebras de linha literais dentro de strings, vírgulas finais).
 * @param {string} jsonCandidate
 * @returns {string}
 */
function repairJsonString(jsonCandidate) {
  let inString = false;
  let escaped = false;
  let out = '';

  for (let i = 0; i < jsonCandidate.length; i++) {
    const ch = jsonCandidate[i];
    if (escaped) {
      out += ch;
      escaped = false;
      continue;
    }
    if (ch === '\\') {
      out += ch;
      escaped = true;
      continue;
    }
    if (ch === '"') {
      inString = !inString;
      out += ch;
      continue;
    }
    if (inString && (ch === '\n' || ch === '\r')) {
      out += ch === '\n' ? '\\n' : '';
      continue;
    }
    out += ch;
  }

  // Remove vírgulas extras antes de } ou ]
  return out.replace(/,\s*([}\]])/g, '$1');
}

/**
 * Normaliza qualquer formato de Base URL ou endpoint completo OpenAI-compatible.
 * Aceita:
 * - http://127.0.0.1:8081
 * - http://127.0.0.1:8081/
 * - http://127.0.0.1:8081/v1
 * - http://127.0.0.1:8081/v1/
 * - http://127.0.0.1:8081/v1/chat/completions
 *
 * @param {string} rawUrl
 * @param {string} [fallback='http://127.0.0.1:8081/v1']
 * @returns {{origin: string, baseUrl: string, chatUrl: string, modelsUrl: string, healthUrl: string, propsUrl: string, ollamaTagsUrl: string}}
 */
export function normalizeOpenAICompatibleUrls(
  rawUrl,
  fallback = 'http://127.0.0.1:8081/v1'
) {
  let candidate = String(rawUrl || fallback).trim();
  if (!candidate) candidate = fallback;
  if (!/^https?:\/\//i.test(candidate)) {
    candidate = `http://${candidate}`;
  }

  const parsed = new URL(candidate);
  const origin = parsed.origin;
  const cleanPath = parsed.pathname
    .replace(/\/chat\/completions\/?$/i, '')
    .replace(/\/completions\/?$/i, '')
    .replace(/\/models\/?$/i, '')
    .replace(/\/api\/tags\/?$/i, '')
    .replace(/\/health\/?$/i, '')
    .replace(/\/props\/?$/i, '')
    .replace(/\/+$/, '');

  const baseUrl = cleanPath ? `${origin}${cleanPath}` : `${origin}/v1`;

  return {
    origin,
    baseUrl,
    chatUrl: `${baseUrl}/chat/completions`,
    modelsUrl: `${baseUrl}/models`,
    healthUrl: `${origin}/health`,
    propsUrl: `${origin}/props`,
    ollamaTagsUrl: `${origin}/api/tags`
  };
}

/**
 * Cria um AbortController combinado com timeout e um AbortSignal externo opcional.
 * @param {number} timeoutMs
 * @param {AbortSignal|null} [externalSignal]
 */
function createRequestController(timeoutMs = 60000, externalSignal = null) {
  const controller = new AbortController();
  let timedOut = false;
  let timer = null;

  const onExternalAbort = () => {
    controller.abort(externalSignal?.reason || new Error('Cancelled'));
  };

  if (externalSignal) {
    if (externalSignal.aborted) {
      onExternalAbort();
    } else {
      externalSignal.addEventListener('abort', onExternalAbort, { once: true });
    }
  }

  if (Number.isFinite(timeoutMs) && timeoutMs > 0) {
    timer = setTimeout(() => {
      timedOut = true;
      controller.abort(new Error('Timeout'));
    }, timeoutMs);
  }

  return {
    signal: controller.signal,
    didTimeout: () => timedOut,
    cleanup: () => {
      if (timer) clearTimeout(timer);
      if (externalSignal) {
        externalSignal.removeEventListener('abort', onExternalAbort);
      }
    }
  };
}

/**
 * Formata um nome amigável para IDs de modelos locais (ex.: remove caminhos de arquivo .gguf).
 * @param {string} id
 * @param {string} [suffix]
 * @returns {string}
 */
function formatLocalModelLabel(id, suffix = '') {
  const clean = String(id || '').trim();
  const baseName = clean.split(/[\\/]/).pop() || clean;
  return suffix ? `${baseName} (${suffix})` : baseName;
}

/**
 * Monta mensagem de diagnóstico útil para falhas de conexão com servidores locais ou remotos.
 * @param {Object} params
 */
function buildNetworkErrorMessage({ providerConfig, endpointUrl, networkErr }) {
  const isLocal = Boolean(providerConfig?.isLocal);
  const loc = typeof window !== 'undefined' ? window.location : null;
  const pageProtocol = loc?.protocol || '';
  const pageOrigin = loc?.origin || '';
  const pageHost = loc?.hostname || '';
  const pagePort = loc?.port ? `:${loc.port}` : '';

  if (isLocal) {
    if (pageProtocol === 'https:' && /^http:\/\//i.test(endpointUrl)) {
      return `Bloqueio de Mixed Content (${pageOrigin} → ${endpointUrl}). Abra o Prompt Lab via HTTP local (ex.: http://127.0.0.1:8000).`;
    }

    let targetHost = '';
    let targetOrigin = endpointUrl;
    try {
      const parsedTarget = new URL(endpointUrl);
      targetHost = parsedTarget.hostname;
      targetOrigin = parsedTarget.origin;
    } catch {
      // ignora
    }

    const isTargetLoopback =
      targetHost === '127.0.0.1' || targetHost === 'localhost';
    const isPageLoopback =
      pageHost === '127.0.0.1' || pageHost === 'localhost';

    if (pageHost && isTargetLoopback && !isPageLoopback) {
      return `Bloqueio de Private/Local Network Access do navegador (${pageOrigin} → ${targetOrigin}). Abra o Prompt Lab em http://${targetHost}${pagePort || ':8000'} (mesmo host loopback do servidor) e tente novamente.`;
    }

    if (
      pageHost &&
      targetHost &&
      isPageLoopback &&
      isTargetLoopback &&
      pageHost !== targetHost
    ) {
      return `Falha ao conectar de ${pageOrigin} para ${endpointUrl}. O Chrome (Local Network Access) pode bloquear requisições entre "localhost" e "127.0.0.1". Abra o Prompt Lab em http://${targetHost}${pagePort} (ou use http://${pageHost} na Base URL) e verifique a permissão "Acesso à rede local" / F12 → Console.`;
    }

    return `Não foi possível conectar em ${endpointUrl} (origem: ${pageOrigin || 'desconhecida'}). Verifique: 1) se o servidor local está rodando nessa porta; 2) permissão "Acesso à rede local" no ícone à esquerda da URL do Chrome; 3) extensões bloqueadoras ou detalhes em F12 → Console.`;
  }

  return `Falha de conexão com ${providerConfig?.name || endpointUrl}: ${networkErr?.message || 'erro de rede'}`;
}

/**
 * Extrai campos por Regex ou texto livre quando o modelo não retorna um JSON estrito.
 * @param {string} rawContent
 * @param {Object} [options]
 * @param {boolean} [options.allowPlainTextFallback=true]
 * @returns {Object|null}
 */
function extractFieldsFallback(
  rawContent,
  { allowPlainTextFallback = true } = {}
) {
  const cleaned = stripThinkingAndFences(rawContent);
  if (!cleaned) return null;

  const extractJsonField = (field) => {
    const regex = new RegExp(
      `["']?${field}["']?\\s*:\\s*["']([\\s\\S]*?)["'](?=\\s*(?:,\\s*["']?[a-zA-Z_]+["']?\\s*:|\\s*}|$))`,
      'i'
    );
    const m = cleaned.match(regex);
    return m?.[1] ? m[1].replace(/\\"/g, '"').replace(/\\n/g, '\n').trim() : '';
  };

  const posFromField =
    extractJsonField('positive') ||
    extractJsonField('prompt') ||
    extractJsonField('positive_prompt');

  if (posFromField) {
    return {
      title: extractJsonField('title'),
      category: extractJsonField('category'),
      description: extractJsonField('description'),
      positive: posFromField,
      negative:
        extractJsonField('negative') || extractJsonField('negative_prompt')
    };
  }

  // Se o modelo respondeu em Markdown ou texto corrido (ex: "**Positive Prompt:** ...")
  const mdPosMatch = cleaned.match(
    /(?:positive(?:\s+prompt)?|prompt\s+positivo)\s*[:\-*]+\s*([\s\S]*?)(?=(?:negative(?:\s+prompt)?|prompt\s+negativo)\s*[:\-*]+|$)/i
  );
  const mdNegMatch = cleaned.match(
    /(?:negative(?:\s+prompt)?|prompt\s+negativo)\s*[:\-*]+\s*([\s\S]*?)$/i
  );

  if (mdPosMatch?.[1]?.trim()) {
    return {
      title: '',
      category: '',
      description: '',
      positive: mdPosMatch[1].replace(/^[\s*"'`]+|[\s*"'`]+$/g, '').trim(),
      negative: mdNegMatch?.[1]
        ? mdNegMatch[1].replace(/^[\s*"'`]+|[\s*"'`]+$/g, '').trim()
        : ''
    };
  }

  if (!allowPlainTextFallback) {
    return null;
  }

  // Último recurso: usa o próprio texto limpo se parecer um prompt descritivo (> 15 caracteres)
  const plainText = cleaned
    .replace(/^```[a-z]*\s*/i, '')
    .replace(/```$/i, '')
    .replace(/^[{\[\s]+|[}\]\s]+$/g, '')
    .trim();

  if (plainText.length >= 15) {
    return {
      title: '',
      category: '',
      description: '',
      positive: plainText,
      negative: ''
    };
  }

  return null;
}

/**
 * Faz o parse resiliente da resposta do LLM (JSON direto -> Bloco Markdown -> JSON reparado -> Extração Tolerante).
 * @param {string} rawContent
 * @param {Object} [options]
 * @param {boolean} [options.allowPlainTextFallback=true]
 * @returns {Object}
 */
export function parseLLMResponse(
  rawContent,
  { allowPlainTextFallback = true } = {}
) {
  const cleaned = stripThinkingAndFences(rawContent);

  const candidates = [cleaned];

  const codeBlockMatch = cleaned.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (codeBlockMatch?.[1]) {
    candidates.push(codeBlockMatch[1].trim());
  }

  const firstBrace = cleaned.indexOf('{');
  const lastBrace = cleaned.lastIndexOf('}');
  if (firstBrace !== -1 && lastBrace > firstBrace) {
    candidates.push(cleaned.slice(firstBrace, lastBrace + 1));
  }

  for (const candidate of candidates) {
    try {
      const parsed = JSON.parse(candidate);
      if (parsed && typeof parsed === 'object') return parsed;
    } catch {
      try {
        const repaired = JSON.parse(repairJsonString(candidate));
        if (repaired && typeof repaired === 'object') return repaired;
      } catch {
        // tenta próximo
      }
    }
  }

  const fallback = extractFieldsFallback(cleaned, { allowPlainTextFallback });
  if (fallback && fallback.positive) {
    return fallback;
  }

  throw new Error(
    'Não foi possível extrair o prompt da resposta do modelo. Tente novamente.'
  );
}

/**
 * Constrói o System Prompt otimizado de acordo com a operação ('create' | 'refine' | 'translate'),
 * o modelo de imagem ativo e a categoria.
 */
function buildSystemPrompt({
  mode = 'create',
  imageModel,
  targetCategory,
  defaultNegative
}) {
  const supportsNegative = Boolean(imageModel?.negative);
  const modelName = imageModel?.name || 'FLUX / SDXL';

  const modeInstructions = {
    create:
      'Transforme as palavras-chave ou ideia curta do usuário em um prompt completo, rico e tecnicamente preciso.',
    refine:
      'Aperfeiçoe e enriqueça o prompt atual do usuário, melhorando iluminação, composição, texturas, óptica e clareza sem alterar o tema central.',
    translate:
      'Traduza fielmente o prompt do usuário do português para o inglês técnico de geração de imagens (preservando em português apenas textos exatos entre aspas que devam ser escritos na imagem).'
  };

  return `You are a Senior Image Prompt Engineer specialized in ${modelName}.
Task: ${modeInstructions[mode] || modeInstructions.create}

MANDATORY OUTPUT FORMAT:
Respond ONLY with a valid raw JSON object (no markdown fences, no <think> tags, no extra text before or after):
{"title":"Título curto em PT-BR (máx 45 chars)","category":"Categoria em PT-BR","description":"Objetivo do teste em PT-BR (máx 110 chars)","positive":"Detailed image generation prompt in English","negative":"Comma-separated negative prompt in English"}

RULES FOR "positive":
- Write in rich, descriptive technical ENGLISH.
- If category is "Tipografia" or exact text inside quotes must appear in the image, keep the quoted text in PORTUGUESE with proper accents, and write the rest of the scene in English.
- Target image model "${modelName}": ${
    supportsNegative
      ? 'combine clear scene description with photographic/artistic quality descriptors.'
      : 'use natural, fluid descriptive sentences (FLUX / Z-Image style); avoid tag spam like "masterpiece, 8k".'
  }
- Preferred category: "${targetCategory || 'Automática'}".

RULES FOR "negative":
- Provide a concise English negative prompt (e.g., "${defaultNegative}").`;
}

/**
 * Busca a lista atualizada de modelos gratuitos (`:free`) diretamente da API pública do OpenRouter.
 * Prioriza modelos instruct rápidos que não travam em raciocínio longo.
 * @param {string} [modelsEndpoint]
 * @returns {Promise<Array<{id: string, name: string}>>}
 */
export async function fetchOpenRouterFreeModels(
  modelsEndpoint = 'https://openrouter.ai/api/v1/models'
) {
  const res = await fetch(modelsEndpoint);
  if (!res.ok) {
    throw new Error(
      `Falha ao consultar catálogo do OpenRouter (${res.status})`
    );
  }
  const json = await res.json();
  const list = Array.isArray(json?.data) ? json.data : [];

  const freeModels = list
    .filter(
      (m) =>
        m &&
        typeof m.id === 'string' &&
        (m.id.endsWith(':free') ||
          (m.pricing &&
            Number(m.pricing.prompt) === 0 &&
            Number(m.pricing.completion) === 0))
    )
    .map((m) => ({
      id: m.id,
      name: `${m.name || m.id}`
    }))
    .sort((a, b) => a.name.localeCompare(b.name, 'pt-BR'));

  liveOpenRouterFreeCache = freeModels.map((m) => m.id);

  return [
    {
      id: 'openrouter/free',
      name: '⚡ Auto Free Router (Troca automática entre modelos gratuitos ativos)'
    },
    ...freeModels.filter((m) => m.id !== 'openrouter/free')
  ];
}

/**
 * Busca os modelos de chat gratuitos disponíveis no Free.ai (`https://api.free.ai/v1/models`).
 * Prioriza os aliases próprios (`auto`, `auto-fast`, `auto-chat`, etc.) com preço zero.
 * @param {string} [modelsEndpoint='https://api.free.ai/v1/models']
 * @param {string} [apiKey='']
 * @returns {Promise<Array<{id: string, name: string}>>}
 */
export async function fetchFreeAiModels(
  modelsEndpoint = 'https://api.free.ai/v1/models',
  apiKey = ''
) {
  const cleanKey = String(apiKey || '').trim();
  const headers = cleanKey ? { Authorization: `Bearer ${cleanKey}` } : {};
  const res = await fetch(modelsEndpoint, { method: 'GET', headers });
  if (!res.ok) {
    throw new Error(`Falha ao consultar catálogo do Free.ai (${res.status})`);
  }
  const json = await res.json();
  const dataList = Array.isArray(json?.data) ? json.data : [];
  const extraList = Array.isArray(json?.models) ? json.models : [];

  const isFreePricing = (m) =>
    m?.pricing &&
    Number(m.pricing.prompt) === 0 &&
    Number(m.pricing.completion) === 0;

  const seen = new Set();
  const ordered = [];

  const pushModel = (m) => {
    const id = String(m?.id || '').trim();
    if (!id || seen.has(id)) return;
    seen.add(id);
    const displayName = m?.name && m.name !== id ? `${id} · ${m.name}` : id;
    const tag = m?.thinking ? ' (thinking)' : '';
    ordered.push({
      id,
      name: id === 'auto' ? `⚡ ${displayName}${tag}` : `${displayName}${tag}`
    });
  };

  // 1. Aliases e modelos próprios de `data` (gratuitos)
  for (const m of dataList) {
    if (!m?.pricing || isFreePricing(m)) {
      pushModel(m);
    }
  }

  // 2. Modelos de chat gratuitos adicionais em `models`
  for (const m of extraList) {
    if (m?.type === 'chat' && isFreePricing(m)) {
      pushModel(m);
    }
  }

  if (!ordered.length) {
    throw new Error('Nenhum modelo gratuito encontrado no catálogo do Free.ai.');
  }

  return ordered;
}

/**
 * Sonda um servidor LLM local OpenAI-compatible (llama.cpp / llamafile / LM Studio / Ollama).
 * Verifica /health (para detectar 503 Loading model), consulta GET /v1/models (padrão OpenAI),
 * e aplica fallback automático para /api/tags (Ollama) e /props (llama.cpp).
 *
 * @param {string} rawEndpoint
 * @param {Object} [options]
 * @param {string} [options.apiKey='']
 * @param {number} [options.timeoutMs=6000]
 * @param {AbortSignal|null} [options.signal=null]
 * @returns {Promise<{ok: boolean, status: 'ready'|'loading', latencyMs: number, serverType: string, models: Array<{id: string, name: string}>, endpoints: Object, message: string}>}
 */
export async function probeLocalServer(
  rawEndpoint = 'http://127.0.0.1:8081/v1',
  { apiKey = '', timeoutMs = 6000, signal = null } = {}
) {
  let urls;
  try {
    urls = normalizeOpenAICompatibleUrls(rawEndpoint);
  } catch {
    throw new Error(
      'URL do servidor local inválida. Exemplo esperado: http://127.0.0.1:8081/v1'
    );
  }

  const cleanKey = String(apiKey || '').trim();
  const headers = cleanKey ? { Authorization: `Bearer ${cleanKey}` } : {};
  const startTime = Date.now();
  const reqCtrl = createRequestController(timeoutMs, signal);

  try {
    // 1. Checagem rápida de /health (llama.cpp / llamafile)
    try {
      const healthRes = await fetch(urls.healthUrl, {
        method: 'GET',
        headers,
        signal: reqCtrl.signal
      });
      if (healthRes.status === 503) {
        return {
          ok: false,
          status: 'loading',
          latencyMs: Date.now() - startTime,
          serverType: 'llama.cpp',
          models: [],
          endpoints: urls,
          message:
            'Servidor encontrado, mas ainda carregando o modelo na memória (HTTP 503). Aguarde alguns segundos e teste novamente.'
        };
      }
    } catch (healthErr) {
      if (healthErr?.name === 'AbortError') {
        throw healthErr;
      }
      // Alguns servidores (Ollama / LM Studio) podem não expor /health; prossegue para /v1/models
    }

    // 2. Descoberta padrão OpenAI-compatible: GET /v1/models
    let modelsRes;
    try {
      modelsRes = await fetch(urls.modelsUrl, {
        method: 'GET',
        headers,
        signal: reqCtrl.signal
      });
    } catch (netErr) {
      if (netErr?.name === 'AbortError') {
        throw netErr;
      }
      const err = new Error(
        buildNetworkErrorMessage({
          providerConfig: { isLocal: true, name: 'Servidor Local' },
          endpointUrl: urls.modelsUrl,
          networkErr: netErr
        })
      );
      err.isNetworkError = true;
      throw err;
    }

    if (modelsRes.status === 401 || modelsRes.status === 403) {
      const authErr = new Error(
        `Servidor local exigiu autenticação (HTTP ${modelsRes.status}). Informe a API Key opcional (--api-key).`
      );
      authErr.status = modelsRes.status;
      throw authErr;
    }

    if (modelsRes.status === 503) {
      return {
        ok: false,
        status: 'loading',
        latencyMs: Date.now() - startTime,
        serverType: 'llama.cpp',
        models: [],
        endpoints: urls,
        message:
          'Servidor local respondendo HTTP 503 (carregando modelo). Aguarde alguns segundos.'
      };
    }

    if (modelsRes.ok) {
      const json = await modelsRes.json().catch(() => ({}));
      const list = Array.isArray(json?.data)
        ? json.data
        : Array.isArray(json?.models)
          ? json.models
          : [];

      const parsedModels = list
        .map((m) => {
          const id = String(m?.id || m?.model || m?.name || '').trim();
          if (!id) return null;
          return {
            id,
            name: formatLocalModelLabel(id)
          };
        })
        .filter(Boolean);

      if (parsedModels.length > 0) {
        const latencyMs = Date.now() - startTime;
        return {
          ok: true,
          status: 'ready',
          latencyMs,
          serverType: 'openai-compatible',
          models: parsedModels,
          endpoints: urls,
          message: `Online (${latencyMs}ms) · ${parsedModels.length} ${
            parsedModels.length === 1 ? 'modelo detectado' : 'modelos detectados'
          }`
        };
      }
    }

    // 3. Fallback: GET /api/tags (Ollama)
    try {
      const tagsRes = await fetch(urls.ollamaTagsUrl, {
        method: 'GET',
        headers,
        signal: reqCtrl.signal
      });
      if (tagsRes.ok) {
        const json = await tagsRes.json().catch(() => ({}));
        const list = Array.isArray(json?.models) ? json.models : [];
        const ollamaModels = list
          .map((m) => {
            const id = String(m?.name || m?.model || '').trim();
            if (!id) return null;
            return { id, name: formatLocalModelLabel(id, 'Ollama') };
          })
          .filter(Boolean);

        if (ollamaModels.length > 0) {
          const latencyMs = Date.now() - startTime;
          return {
            ok: true,
            status: 'ready',
            latencyMs,
            serverType: 'ollama',
            models: ollamaModels,
            endpoints: urls,
            message: `Ollama online (${latencyMs}ms) · ${ollamaModels.length} modelos`
          };
        }
      }
    } catch (tagsErr) {
      if (tagsErr?.name === 'AbortError') throw tagsErr;
    }

    // 4. Fallback: GET /props (llama.cpp server)
    try {
      const propsRes = await fetch(urls.propsUrl, {
        method: 'GET',
        headers,
        signal: reqCtrl.signal
      });
      if (propsRes.ok) {
        const props = await propsRes.json().catch(() => ({}));
        const modelId =
          props?.model_alias ||
          props?.default_generation_settings?.model ||
          props?.model_path ||
          'local-model';
        const latencyMs = Date.now() - startTime;
        return {
          ok: true,
          status: 'ready',
          latencyMs,
          serverType: 'llama.cpp',
          models: [{ id: String(modelId), name: formatLocalModelLabel(modelId, 'llama.cpp') }],
          endpoints: urls,
          message: `llama.cpp online (${latencyMs}ms) · ${formatLocalModelLabel(modelId)}`
        };
      }
    } catch (propsErr) {
      if (propsErr?.name === 'AbortError') throw propsErr;
    }

    throw new Error(
      `Servidor respondeu em ${urls.origin}, mas nenhum modelo foi encontrado em /v1/models, /api/tags ou /props (HTTP ${modelsRes.status}).`
    );
  } catch (err) {
    if (err?.name === 'AbortError') {
      const abortErr = new Error(
        reqCtrl.didTimeout()
          ? `Tempo esgotado (${Math.round(timeoutMs / 1000)}s) ao conectar em ${urls.origin}.`
          : 'Teste de conexão cancelado.'
      );
      abortErr.isAborted = !reqCtrl.didTimeout();
      abortErr.isTimeout = reqCtrl.didTimeout();
      throw abortErr;
    }
    throw err;
  } finally {
    reqCtrl.cleanup();
  }
}

/**
 * Alias retrocompatível para descoberta de modelos locais via probeLocalServer.
 * @param {string} [chatEndpoint]
 * @param {string} [apiKey]
 * @returns {Promise<Array<{id: string, name: string}>>}
 */
export async function fetchOllamaLocalModels(
  chatEndpoint = 'http://127.0.0.1:11434/v1',
  apiKey = ''
) {
  const probe = await probeLocalServer(chatEndpoint, { apiKey });
  if (!probe.ok) {
    throw new Error(probe.message);
  }
  return probe.models;
}

/**
 * Monta a fila ordenada de modelos candidatos para tentativa automática (fallback em cascata).
 * @param {string} selectedModel
 * @param {Object} providerConfig
 * @returns {Promise<Array<string>>}
 */
async function buildModelFallbackQueue(selectedModel, providerConfig) {
  const queue = [];
  const addUnique = (id) => {
    if (id && typeof id === 'string' && !queue.includes(id)) {
      queue.push(id);
    }
  };

  const isOpenRouter = providerConfig?.id === 'openrouter';
  const isAutoRouter =
    selectedModel === 'openrouter/free' || !selectedModel;

  // Se não for Auto Router, tenta primeiro o modelo exato que o usuário escolheu
  if (!isAutoRouter) {
    addUnique(selectedModel);
  }

  // No OpenRouter, busca os modelos :free ativos em tempo real para garantir que não dará 404
  if (isOpenRouter) {
    if (!liveOpenRouterFreeCache) {
      try {
        await fetchOpenRouterFreeModels(providerConfig.modelsEndpoint);
      } catch {
        // segue com a lista estática se falhar
      }
    }

    // Prioriza modelos instruct rápidos que estejam ativos no catálogo :free ao vivo
    const preferredInstructPatterns = [
      'llama-3.3-70b-instruct:free',
      'gemma-3-27b-it:free',
      'mistral-small-3.1-24b-instruct:free',
      'qwen-2.5-72b-instruct:free',
      'deepseek-chat-v3',
      'gemma-3-12b-it:free',
      'llama-3.1-8b-instruct:free'
    ];

    if (Array.isArray(liveOpenRouterFreeCache) && liveOpenRouterFreeCache.length > 0) {
      for (const pattern of preferredInstructPatterns) {
        const match = liveOpenRouterFreeCache.find((id) =>
          id.toLowerCase().includes(pattern)
        );
        if (match) addUnique(match);
      }
      // Adiciona mais alguns modelos :free não-reasoning da lista ao vivo
      for (const id of liveOpenRouterFreeCache) {
        if (!/r1|thinking|qwq/i.test(id)) {
          addUnique(id);
        }
        if (queue.length >= 6) break;
      }
    }

    // Inclui também o roteador nativo openrouter/free
    addUnique('openrouter/free');
  }

  // Adiciona fallbacks configurados no provedor
  if (Array.isArray(providerConfig?.fallbackModels)) {
    for (const fb of providerConfig.fallbackModels) {
      addUnique(fb);
    }
  }

  if (queue.length === 0) {
    addUnique(selectedModel || providerConfig?.defaultModel || 'openrouter/free');
  }

  return queue.slice(0, 5);
}

/**
 * Executa uma chamada HTTP direta do navegador para o provedor de IA compatível com CORS.
 */
async function executeChatCompletion({
  providerConfig,
  endpointUrl,
  apiKey,
  modelId,
  messages,
  temperature,
  timeoutMs = 60000,
  signal = null
}) {
  const headers = {
    'Content-Type': 'application/json'
  };

  if (apiKey) {
    headers.Authorization = `Bearer ${apiKey}`;
  }

  if (providerConfig?.id === 'openrouter') {
    headers['HTTP-Referer'] =
      (typeof window !== 'undefined' && window.location?.origin) ||
      'http://localhost';
    headers['X-Title'] = 'Prompt Lab';
  }

  const bodyPayload = {
    model: modelId,
    temperature,
    messages
  };

  if (providerConfig?.id !== 'pollinations') {
    bodyPayload.max_tokens = 1800;
  }

  // No OpenRouter, reduz esforço de pensamento de modelos reasoning para evitar resposta vazia
  if (providerConfig?.id === 'openrouter') {
    bodyPayload.reasoning = { effort: 'low' };
  }

  const reqCtrl = createRequestController(timeoutMs, signal);
  let response;
  try {
    response = await fetch(endpointUrl, {
      method: 'POST',
      headers,
      body: JSON.stringify(bodyPayload),
      signal: reqCtrl.signal
    });
  } catch (networkErr) {
    reqCtrl.cleanup();
    if (networkErr?.name === 'AbortError') {
      const abortErr = new Error(
        reqCtrl.didTimeout()
          ? `Tempo esgotado (${Math.round(timeoutMs / 1000)}s) aguardando resposta de ${providerConfig?.name || endpointUrl}.`
          : 'Geração cancelada pelo usuário.'
      );
      abortErr.isAborted = !reqCtrl.didTimeout();
      abortErr.isTimeout = reqCtrl.didTimeout();
      throw abortErr;
    }
    const err = new Error(
      buildNetworkErrorMessage({ providerConfig, endpointUrl, networkErr })
    );
    err.isNetworkError = true;
    throw err;
  }

  let data = {};
  try {
    data = await response.json().catch(() => ({}));
  } finally {
    reqCtrl.cleanup();
  }

  if (!response.ok) {
    let rawMsg =
      data?.error?.message ||
      data?.message ||
      `Erro HTTP ${response.status} (${modelId})`;
    if (response.status === 503 && providerConfig?.isLocal) {
      rawMsg =
        'O servidor local ainda está carregando o modelo (HTTP 503). Aguarde alguns segundos e tente novamente.';
    } else if (
      (response.status === 401 || response.status === 403) &&
      providerConfig?.isLocal
    ) {
      rawMsg = `Servidor local recusou autenticação (HTTP ${response.status}). Verifique a API Key opcional (--api-key).`;
    }
    const err = new Error(rawMsg);
    err.status = response.status;
    throw err;
  }

  const choice = data?.choices?.[0];
  const msg = choice?.message || {};
  const hasMainContent = Boolean(String(msg.content || '').trim());
  const rawText = hasMainContent
    ? msg.content
    : msg.reasoning_content || msg.reasoning || '';

  if (!String(rawText).trim()) {
    const emptyErr = new Error(`Resposta vazia do modelo ${modelId}`);
    emptyErr.isEmptyResponse = true;
    throw emptyErr;
  }

  // BUG-04: quando o conteúdo veio apenas de reasoning_content/reasoning (ex.: truncado por max_tokens),
  // nunca promover texto livre de raciocínio como prompt positivo — exigir JSON ou campos estruturados.
  const parsed = parseLLMResponse(rawText, {
    allowPlainTextFallback: hasMainContent
  });
  if (!parsed.positive || typeof parsed.positive !== 'string') {
    const formatErr = new Error(`Formato incompleto retornado por ${modelId}`);
    formatErr.isFormatError = true;
    throw formatErr;
  }

  return {
    parsed,
    usedModel: data?.model || modelId
  };
}

/**
 * Gera, refina ou traduz um prompt usando o provedor ativo e fila inteligente de fallback.
 */
export async function generatePromptFromKeywords({
  mode = 'create',
  keywords = '',
  currentPositive = '',
  currentNegative = '',
  category = 'Automática',
  imageModel,
  providerConfig,
  apiKey,
  llmModel = 'openrouter/free',
  customEndpoint = '',
  timeoutSec = null,
  signal = null,
  defaultNegative = '',
  onStatusUpdate = null
}) {
  const providerId = providerConfig?.id || 'openrouter';
  const isLocal = Boolean(providerConfig?.isLocal);
  const requiresKey = providerConfig?.requiresKey !== false;
  const cleanKey = String(apiKey || '').trim();

  if (requiresKey && !cleanKey) {
    throw new Error(
      `Configure sua API Key para ${providerConfig?.name || 'o provedor de IA'} antes de gerar.`
    );
  }

  const cleanKeywords = String(keywords || '').trim();
  const cleanCurrentPos = String(currentPositive || '').trim();

  if (mode === 'create' && !cleanKeywords) {
    throw new Error(
      'Digite algumas palavras-chave ou uma ideia para gerar o prompt.'
    );
  }
  if (
    (mode === 'refine' || mode === 'translate') &&
    !cleanCurrentPos &&
    !cleanKeywords
  ) {
    throw new Error(
      'Preencha o prompt positivo ou o campo de palavras-chave primeiro.'
    );
  }

  const systemPrompt = buildSystemPrompt({
    mode,
    imageModel,
    targetCategory: category,
    defaultNegative
  });

  let userMessage = '';
  if (mode === 'create') {
    userMessage = `Palavras-chave / ideia do usuário: "${cleanKeywords}"\nCategoria preferida: ${category || 'Automática'}\nModelo de imagem alvo: ${imageModel?.name || 'Padrão'} (Resolução: ${imageModel?.res || '1024 × 1024'})`;
  } else if (mode === 'refine') {
    userMessage = `Prompt positivo atual para aperfeiçoar: "${cleanCurrentPos || cleanKeywords}"\nInstruções extras / palavras-chave adicionais: "${cleanKeywords || 'Enriquecer detalhes visuais, iluminação e composição'}"\nPrompt negativo atual: "${currentNegative || defaultNegative}"\nCategoria: ${category || 'Automática'}\nModelo de imagem alvo: ${imageModel?.name || 'Padrão'}`;
  } else {
    userMessage = `Texto/prompt para traduzir para inglês técnico de imagem: "${cleanCurrentPos || cleanKeywords}"\nInstruções adicionais: "${cleanKeywords}"\nCategoria: ${category || 'Automática'}\nModelo de imagem alvo: ${imageModel?.name || 'Padrão'}`;
  }

  const rawEndpoint =
    customEndpoint?.trim() ||
    providerConfig?.endpoint ||
    'https://openrouter.ai/api/v1/chat/completions';

  let endpointUrl = rawEndpoint;
  if (isLocal) {
    try {
      endpointUrl = normalizeOpenAICompatibleUrls(
        rawEndpoint,
        providerConfig?.endpoint || 'http://127.0.0.1:8081/v1'
      ).chatUrl;
    } catch {
      throw new Error(
        `URL do servidor local inválida: "${rawEndpoint}". Use o formato http://127.0.0.1:8081/v1`
      );
    }
  }

  const effectiveTimeoutSec =
    Number.isFinite(Number(timeoutSec)) && Number(timeoutSec) >= 5
      ? Number(timeoutSec)
      : providerConfig?.defaultTimeoutSec || (isLocal ? 120 : 45);
  const timeoutMs = effectiveTimeoutSec * 1000;

  const candidateModels = await buildModelFallbackQueue(
    llmModel,
    providerConfig
  );

  const messages = [
    { role: 'system', content: systemPrompt },
    { role: 'user', content: userMessage }
  ];
  const temperature = mode === 'translate' ? 0.3 : 0.7;

  let lastError = null;

  for (let i = 0; i < candidateModels.length; i++) {
    const candidateModel = candidateModels[i];
    if (i > 0 && typeof onStatusUpdate === 'function') {
      onStatusUpdate(
        `Tentando alternativo (${i + 1}/${candidateModels.length}): ${candidateModel.split('/').pop()}…`
      );
    }

    try {
      const { parsed, usedModel } = await executeChatCompletion({
        providerConfig,
        endpointUrl,
        apiKey: cleanKey,
        modelId: candidateModel,
        messages,
        temperature,
        timeoutMs,
        signal
      });

      return {
        title: String(
          parsed.title || (cleanKeywords || cleanCurrentPos).slice(0, 45)
        ).trim(),
        category: String(
          parsed.category ||
            (category && category !== 'Automática' ? category : 'Fotorealismo')
        ).trim(),
        description: String(
          parsed.description ||
            `Gerado via IA (${usedModel.split(/[\\/]/).pop()})`
        ).trim(),
        positive: parsed.positive.trim(),
        negative: String(
          parsed.negative || currentNegative || defaultNegative
        ).trim(),
        usedModel
      };
    } catch (err) {
      lastError = err;
      // BUG-03: interrompe imediatamente em cancelamento, erro de rede/CORS, autenticação (401/403)
      // ou servidor local ainda carregando (503) — não faz sentido repetir no mesmo endpoint!
      if (
        err.isAborted ||
        err.isNetworkError ||
        err.status === 401 ||
        err.status === 403 ||
        (isLocal && (err.status === 503 || err.isTimeout)) ||
        String(err.message || '').includes('CORS')
      ) {
        throw err;
      }
      // Para 404 (modelo indisponível/aposentado), 429 (rate limit), 5xx de nuvem, resposta vazia ou formato inválido:
      // continua automaticamente para o próximo modelo da fila!
    }
  }

  if (lastError?.status === 404 && providerId === 'openrouter') {
    throw new Error(
      'OpenRouter retornou 404 para os modelos gratuitos. Verifique em openrouter.ai/settings/privacy se a opção "Enable free endpoints" está ativada na sua conta.'
    );
  }

  throw (
    lastError ||
    new Error('Não foi possível gerar o prompt nos modelos disponíveis.')
  );
}
