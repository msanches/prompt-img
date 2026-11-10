/**
 * @file data-service.js
 * Responsável pelo carregamento assíncrono e normalização dos dados fixos em JSON.
 */

/**
 * Normaliza texto para busca insensível a acentos (diacríticos) e caixa.
 * @param {string} text
 * @returns {string}
 */
export function normalizeSearchText(text) {
  return String(text || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLocaleLowerCase('pt-BR');
}

/**
 * Prepara um objeto de prompt com índice de busca pré-computado para alta performance.
 * @param {Object} prompt
 * @param {string} fallbackNegative
 * @param {boolean} isBuiltin
 * @returns {Object}
 */
export function enrichPrompt(prompt, fallbackNegative = '', isBuiltin = false) {
  const negative =
    typeof prompt.negative === 'string' ? prompt.negative : fallbackNegative;
  const enriched = {
    id: prompt.id,
    category: prompt.category,
    title: prompt.title,
    description: prompt.description || '',
    positive: prompt.positive,
    negative,
    created: prompt.created || 0,
    builtin: isBuiltin
  };

  enriched._searchIndex = normalizeSearchText(
    `${enriched.title} ${enriched.description} ${enriched.category} ${enriched.positive}`
  );

  return enriched;
}

/**
 * Carrega todos os arquivos JSON estáticos em paralelo.
 * @returns {Promise<{builtinPrompts: Array, defaultModels: Array, config: Object, aiConfig: Object, defaultNegative: string}>}
 */
export async function loadStaticData() {
  const [promptsRes, modelsRes, configRes, aiRes] = await Promise.all([
    fetch('./data/prompts.json'),
    fetch('./data/models.json'),
    fetch('./data/resolutions.json'),
    fetch('./data/ai-models.json')
  ]);

  if (!promptsRes.ok || !modelsRes.ok || !configRes.ok || !aiRes.ok) {
    throw new Error('Falha ao carregar arquivos de dados JSON do servidor.');
  }

  const [promptsData, defaultModels, config, aiConfig] = await Promise.all([
    promptsRes.json(),
    modelsRes.json(),
    configRes.json(),
    aiRes.json()
  ]);

  const defaultNegative = promptsData.defaultNegative || '';
  const builtinPrompts = (promptsData.prompts || []).map((p) =>
    enrichPrompt(p, defaultNegative, true)
  );

  return {
    builtinPrompts,
    defaultModels,
    config,
    aiConfig,
    defaultNegative
  };
}
