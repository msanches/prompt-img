/**
 * @file ai-service.js
 * Serviço de geração, refinamento e tradução de prompts via OpenRouter (modelos :free compatíveis com CORS).
 */

/**
 * Extrai um objeto JSON válido da resposta de texto do LLM, mesmo se vier cercado por blocos Markdown.
 * @param {string} rawContent
 * @returns {Object}
 */
function parseJsonFromLLM(rawContent) {
  const cleaned = String(rawContent || '').trim();

  try {
    return JSON.parse(cleaned);
  } catch {
    // continua
  }

  const codeBlockMatch = cleaned.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (codeBlockMatch?.[1]) {
    try {
      return JSON.parse(codeBlockMatch[1].trim());
    } catch {
      // continua
    }
  }

  const firstBrace = cleaned.indexOf('{');
  const lastBrace = cleaned.lastIndexOf('}');
  if (firstBrace !== -1 && lastBrace > firstBrace) {
    try {
      return JSON.parse(cleaned.slice(firstBrace, lastBrace + 1));
    } catch {
      // continua
    }
  }

  throw new Error(
    'A IA retornou um formato inesperado. Tente novamente ou troque o modelo gratuito.'
  );
}

/**
 * Constrói o System Prompt otimizado de acordo com a operação ('create' | 'refine' | 'translate'),
 * o modelo de imagem ativo e a categoria.
 * @param {Object} params
 * @param {'create'|'refine'|'translate'} params.mode
 * @param {Object} params.imageModel
 * @param {string} params.targetCategory
 * @param {string} params.defaultNegative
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

  return `Você é um Engenheiro de Prompts Sênior especialista em síntese de imagens por IA (${modelName}).
Tarefa atual: ${modeInstructions[mode] || modeInstructions.create}

REGRAS OBRIGATÓRIAS:
1. Responda EXCLUSIVAMENTE com um objeto JSON válido (sem comentários, sem texto antes ou depois), seguindo exatamente esta estrutura:
{
  "title": "Título curto em português (máx 45 caracteres)",
  "category": "Categoria em português (ex.: Fotorealismo, Paisagens, Abstrato, Ilustração educacional, Cena complexa, Tipografia, Ilustração artística, 3D e design, Macro e natureza)",
  "description": "Resumo de 1 frase em português explicando o que este prompt testa/avalia (máx 110 caracteres)",
  "positive": "Detailed image generation prompt in English (unless exact Portuguese typography/text inside quotes is requested)",
  "negative": "Negative prompt in English (comma-separated defects to avoid)"
}

2. DIRETRIZES PARA O CAMPO "positive":
- Escreva em INGLÊS técnico, descritivo e preciso.
- Se a categoria for "Tipografia" ou houver texto exato entre aspas que deva aparecer impresso na imagem, mantenha esse texto entre aspas em PORTUGUÊS (preservando a acentuação), mas descreva o restante da cena em inglês.
- Adapte para o modelo alvo "${modelName}": ${
    supportsNegative
      ? 'combine descrição clara da cena com descritores de qualidade fotográfica/artística.'
      : 'privilegie frases descritivas em linguagem natural fluida (estilo FLUX / Z-Image), evitando spam de tags genéricas como "masterpiece, 8k, best quality".'
  }
- Categoria solicitada: "${targetCategory || 'Automática (escolha a mais adequada)'}".

3. DIRETRIZES PARA O CAMPO "negative":
- Gere uma lista concisa em inglês de artefatos a evitar adequados para a cena (ex.: "${defaultNegative}").`;
}

/**
 * Executa a chamada ao OpenRouter para criar, refinar ou traduzir um prompt.
 * Inclui fallback automático para `openrouter/free` caso um modelo específico esteja indisponível.
 *
 * @param {Object} params
 * @param {'create'|'refine'|'translate'} [params.mode='create']
 * @param {string} params.keywords Palavras-chave ou texto base
 * @param {string} [params.currentPositive] Prompt positivo atual (usado em refine/translate)
 * @param {string} [params.currentNegative] Prompt negativo atual
 * @param {string} params.category Categoria/estilo alvo
 * @param {Object} params.imageModel Perfil do modelo gerador de imagem ativo
 * @param {string} params.apiKey Chave de API do OpenRouter
 * @param {string} params.llmModel ID do modelo LLM no OpenRouter
 * @param {string} params.endpoint URL da API
 * @param {string} params.defaultNegative Prompt negativo padrão
 * @returns {Promise<{title: string, category: string, description: string, positive: string, negative: string, usedModel: string}>}
 */
export async function generatePromptFromKeywords({
  mode = 'create',
  keywords = '',
  currentPositive = '',
  currentNegative = '',
  category = 'Automática',
  imageModel,
  apiKey,
  llmModel = 'openrouter/free',
  endpoint = 'https://openrouter.ai/api/v1/chat/completions',
  defaultNegative = ''
}) {
  const cleanKey = String(apiKey || '').trim();
  if (!cleanKey) {
    throw new Error(
      'Configure sua API Key gratuita do OpenRouter antes de usar a IA.'
    );
  }

  const cleanKeywords = String(keywords || '').trim();
  const cleanCurrentPos = String(currentPositive || '').trim();

  if (mode === 'create' && !cleanKeywords) {
    throw new Error(
      'Digite algumas palavras-chave ou uma ideia para gerar o prompt.'
    );
  }
  if ((mode === 'refine' || mode === 'translate') && !cleanCurrentPos && !cleanKeywords) {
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

  const callOpenRouter = async (modelId) => {
    const response = await fetch(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${cleanKey}`,
        'HTTP-Referer': window.location.origin || 'http://localhost',
        'X-Title': 'Prompt Lab'
      },
      body: JSON.stringify({
        model: modelId,
        temperature: mode === 'translate' ? 0.3 : 0.7,
        max_tokens: 750,
        messages: [
          { role: 'system', content: systemPrompt },
          { role: 'user', content: userMessage }
        ]
      })
    });

    const data = await response.json().catch(() => ({}));

    if (!response.ok) {
      const errMsg =
        data?.error?.message ||
        `Erro HTTP ${response.status} ao comunicar com o OpenRouter.`;
      const err = new Error(errMsg);
      err.status = response.status;
      throw err;
    }

    const content = data?.choices?.[0]?.message?.content;
    if (!content) {
      throw new Error('Resposta vazia recebida do modelo no OpenRouter.');
    }

    const parsed = parseJsonFromLLM(content);
    if (!parsed.positive || typeof parsed.positive !== 'string') {
      throw new Error('O modelo não retornou o campo "positive".');
    }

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
          `Gerado via IA (${mode}) para ${imageModel?.name || 'teste'}`
      ).trim(),
      positive: parsed.positive.trim(),
      negative: String(parsed.negative || currentNegative || defaultNegative).trim(),
      usedModel: data?.model || modelId
    };
  };

  try {
    return await callOpenRouter(llmModel);
  } catch (err) {
    if (
      llmModel !== 'openrouter/free' &&
      (err.status === 429 ||
        err.status === 404 ||
        err.status === 502 ||
        err.status === 503)
    ) {
      return await callOpenRouter('openrouter/free');
    }
    throw err;
  }
}

/**
 * Busca a lista atualizada de modelos gratuitos (`:free`) diretamente da API pública do OpenRouter.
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
      name: `${m.name || m.id} (Free)`
    }))
    .sort((a, b) => a.name.localeCompare(b.name, 'pt-BR'));

  return [
    {
      id: 'openrouter/free',
      name: 'Auto Free Router (Recomendado · escolhe o modelo gratuito ativo)'
    },
    ...freeModels.filter((m) => m.id !== 'openrouter/free')
  ];
}
