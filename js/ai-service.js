/**
 * @file ai-service.js
 * Serviço multi-provedor de geração, refinamento e tradução de prompts via IA
 * (OpenRouter :free, NVIDIA NIM, Groq Cloud, Google Gemini AI Studio e Custom/Ollama).
 *
 * Corrige:
 * 1. Erro 404 em modelos :free desativados (descoberta automática + fila de fallback em cascata).
 * 2. Erro de "Resposta vazia" em modelos de raciocínio (aumento de max_tokens, reasoning effort low e leitura de fallback).
 * 3. Erro de "Formato inesperado" (limpeza de <think>, reparo de JSON malformado e extrator tolerante de texto/regex).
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
 * Extrai campos por Regex ou texto livre quando o modelo gratuito não retorna um JSON estrito.
 * Garante que o usuário nunca receba erro de "formato inesperado" se houver conteúdo útil.
 * @param {string} rawContent
 * @returns {Object|null}
 */
function extractFieldsFallback(rawContent) {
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

  // Último recurso: usa o próprio texto limpo se parecer um prompt descritivo (> 20 caracteres)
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
 * @returns {Object}
 */
function parseLLMResponse(rawContent) {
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

  const fallback = extractFieldsFallback(cleaned);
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
 * Busca os modelos instalados localmente no Ollama (`http://localhost:11434/api/tags`).
 * @param {string} [chatEndpoint]
 * @returns {Promise<Array<{id: string, name: string}>>}
 */
export async function fetchOllamaLocalModels(
  chatEndpoint = 'http://localhost:11434/v1/chat/completions'
) {
  let baseOrigin = 'http://localhost:11434';
  try {
    baseOrigin = new URL(chatEndpoint).origin;
  } catch {
    // mantém padrão
  }

  const res = await fetch(`${baseOrigin}/api/tags`);
  if (!res.ok) {
    throw new Error(`Ollama local não respondeu (${res.status})`);
  }
  const json = await res.json();
  const models = Array.isArray(json?.models) ? json.models : [];

  if (!models.length) {
    throw new Error('Nenhum modelo encontrado no Ollama local (`ollama list`).');
  }

  return models.map((m) => ({
    id: m.name || m.model,
    name: `${m.name || m.model} (Ollama Local)`
  }));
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
  temperature
}) {
  const headers = {
    'Content-Type': 'application/json'
  };

  if (apiKey) {
    headers.Authorization = `Bearer ${apiKey}`;
  }

  if (providerConfig?.id === 'openrouter') {
    headers['HTTP-Referer'] = window.location.origin || 'http://localhost';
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

  let response;
  try {
    response = await fetch(endpointUrl, {
      method: 'POST',
      headers,
      body: JSON.stringify(bodyPayload)
    });
  } catch (networkErr) {
    throw new Error(
      `Falha de conexão com ${providerConfig?.name || endpointUrl}: ${networkErr.message}`
    );
  }

  const data = await response.json().catch(() => ({}));

  if (!response.ok) {
    const rawMsg =
      data?.error?.message ||
      data?.message ||
      `Erro HTTP ${response.status} (${modelId})`;
    const err = new Error(rawMsg);
    err.status = response.status;
    throw err;
  }

  const choice = data?.choices?.[0];
  const msg = choice?.message || {};
  const rawText =
    msg.content || msg.reasoning_content || msg.reasoning || '';

  if (!String(rawText).trim()) {
    const emptyErr = new Error(`Resposta vazia do modelo ${modelId}`);
    emptyErr.isEmptyResponse = true;
    throw emptyErr;
  }

  const parsed = parseLLMResponse(rawText);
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
  defaultNegative = '',
  onStatusUpdate = null
}) {
  const providerId = providerConfig?.id || 'openrouter';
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

  const endpointUrl =
    customEndpoint?.trim() ||
    providerConfig?.endpoint ||
    'https://openrouter.ai/api/v1/chat/completions';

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
        temperature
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
            `Gerado via IA (${usedModel.split('/').pop()})`
        ).trim(),
        positive: parsed.positive.trim(),
        negative: String(
          parsed.negative || currentNegative || defaultNegative
        ).trim(),
        usedModel
      };
    } catch (err) {
      lastError = err;
      // Se for erro de chave inválida (401/403) ou erro de CORS na NVIDIA, não adianta tentar outro modelo do mesmo provedor
      if (err.status === 401 || err.status === 403 || err.message.includes('CORS')) {
        throw err;
      }
      // Para 404 (modelo indisponível/aposentado), 429 (rate limit), 5xx, resposta vazia ou formato inválido:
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
