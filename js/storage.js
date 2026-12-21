/**
 * @file storage.js
 * Gerencia o estado persistente no localStorage, cache em memória, sessão de trabalho,
 * histórico de testes copiados, configurações multi-provedor de IA
 * (OpenRouter, Groq, Gemini, Pollinations, llama.cpp/llamafile e Ollama/Custom)
 * e importação/exportação JSON.
 */

import { enrichPrompt } from './data-service.js';

const STORAGE_KEY = 'prompt-lab:v1';
const AI_STORAGE_KEY = 'prompt-lab:ai-v1';
const MAX_HISTORY_ITEMS = 15;

/**
 * Faz o parse seguro de uma string JSON.
 * @param {string|null} raw
 * @param {*} fallback
 */
function safeParse(raw, fallback) {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw);
  } catch {
    return fallback;
  }
}

export class AppStore {
  /**
   * @param {Object} staticData
   * @param {Array} staticData.builtinPrompts
   * @param {Array} staticData.defaultModels
   * @param {Object} staticData.config
   * @param {Object} staticData.aiConfig
   * @param {string} staticData.defaultNegative
   */
  constructor({
    builtinPrompts,
    defaultModels,
    config,
    aiConfig,
    defaultNegative
  }) {
    this.builtinPrompts = builtinPrompts;
    this.defaultModels = defaultModels;
    this.config = config;
    this.aiConfig = aiConfig;
    this.defaultNegative = defaultNegative || '';

    const saved = safeParse(localStorage.getItem(STORAGE_KEY), {});
    const validObj =
      saved && typeof saved === 'object' && !Array.isArray(saved) ? saved : {};

    const rawPrompts = Array.isArray(validObj.prompts) ? validObj.prompts : [];
    this.customPrompts = rawPrompts.map((p) => enrichPrompt(p, '', false));

    this.customModels = Array.isArray(validObj.models) ? validObj.models : [];

    const rawFavorites = Array.isArray(validObj.favorites)
      ? validObj.favorites.filter((x) => typeof x === 'string')
      : [];
    this.favoritesSet = new Set(rawFavorites);

    this.selectedPromptId =
      typeof validObj.selected === 'string'
        ? validObj.selected
        : config.defaultPromptId || 'built-20';

    this.selectedModelId =
      typeof validObj.modelId === 'string'
        ? validObj.modelId
        : config.defaultModelId || 'zimage';

    this.theme = validObj.theme === 'light' ? 'light' : 'dark';

    this.filters = {
      category:
        typeof validObj.filters?.category === 'string'
          ? validObj.filters.category
          : 'Todas',
      favoritesOnly: Boolean(validObj.filters?.favoritesOnly),
      sort: ['default', 'alpha', 'recent'].includes(validObj.filters?.sort)
        ? validObj.filters.sort
        : 'default'
    };

    this.sessionParams =
      validObj.sessionParams && typeof validObj.sessionParams === 'object'
        ? validObj.sessionParams
        : null;

    this.drafts =
      validObj.drafts &&
      typeof validObj.drafts === 'object' &&
      !Array.isArray(validObj.drafts)
        ? validObj.drafts
        : {};

    this.testHistory = Array.isArray(validObj.testHistory)
      ? validObj.testHistory.slice(0, MAX_HISTORY_ITEMS)
      : [];

    // Configurações Multi-Provedor de IA (OpenRouter, Groq, Gemini, Pollinations, llama.cpp/llamafile, Custom)
    const savedAi = safeParse(localStorage.getItem(AI_STORAGE_KEY), {});
    const validAi =
      savedAi && typeof savedAi === 'object' && !Array.isArray(savedAi)
        ? savedAi
        : {};

    const providersMap = aiConfig?.providers || {};
    const savedProviders =
      validAi.providers && typeof validAi.providers === 'object'
        ? validAi.providers
        : {};

    const savedCachedByProvider =
      validAi.cachedModelsByProvider &&
      typeof validAi.cachedModelsByProvider === 'object' &&
      !Array.isArray(validAi.cachedModelsByProvider)
        ? { ...validAi.cachedModelsByProvider }
        : {};

    // Migração retrocompatível do antigo campo único `cachedFreeModels` (OpenRouter)
    if (
      !Array.isArray(savedCachedByProvider.openrouter) &&
      Array.isArray(validAi.cachedFreeModels) &&
      validAi.cachedFreeModels.length > 0
    ) {
      savedCachedByProvider.openrouter = validAi.cachedFreeModels;
    }

    this.aiSettings = {
      activeProvider:
        typeof validAi.activeProvider === 'string' &&
        providersMap[validAi.activeProvider]
          ? validAi.activeProvider
          : aiConfig?.defaultProvider || 'openrouter',
      cachedFreeModels: Array.isArray(validAi.cachedFreeModels)
        ? validAi.cachedFreeModels
        : null,
      cachedModelsByProvider: savedCachedByProvider,
      providers: {}
    };

    for (const [provId, provDef] of Object.entries(providersMap)) {
      const existing = savedProviders[provId] || {};
      // Migração transparente da versão anterior onde apiKey e model ficavam na raiz de validAi
      const legacyKey =
        provId === 'openrouter' && typeof validAi.apiKey === 'string'
          ? validAi.apiKey
          : '';
      const legacyModel =
        provId === 'openrouter' && typeof validAi.model === 'string'
          ? validAi.model
          : '';

      const savedTimeout = Number(existing.timeoutSec);
      this.aiSettings.providers[provId] = {
        apiKey:
          typeof existing.apiKey === 'string' ? existing.apiKey : legacyKey,
        model:
          typeof existing.model === 'string' && existing.model
            ? existing.model
            : legacyModel || provDef.defaultModel || '',
        customEndpoint:
          typeof existing.customEndpoint === 'string'
            ? existing.customEndpoint
            : '',
        timeoutSec:
          Number.isFinite(savedTimeout) && savedTimeout >= 5
            ? savedTimeout
            : provDef.defaultTimeoutSec || (provDef.isLocal ? 120 : 45)
      };
    }

    this._cachedAllPrompts = null;
    this._cachedAllModels = null;
  }

  /**
   * Retorna a definição estática do provedor de IA (de `data/ai-models.json`).
   * @param {string} [providerId]
   */
  getAiProviderDefinition(providerId = this.aiSettings.activeProvider) {
    const providers = this.aiConfig?.providers || {};
    return providers[providerId] || providers.openrouter;
  }

  /**
   * Retorna as configurações salvas pelo usuário para um provedor de IA específico.
   * @param {string} [providerId]
   */
  getAiProviderSettings(providerId = this.aiSettings.activeProvider) {
    const def = this.getAiProviderDefinition(providerId);
    const saved = this.aiSettings.providers?.[providerId] || {};
    const timeoutSec = Number(saved.timeoutSec);
    return {
      providerId: def?.id || providerId,
      apiKey: saved.apiKey || '',
      model: saved.model || def?.defaultModel || '',
      customEndpoint: saved.customEndpoint || '',
      timeoutSec:
        Number.isFinite(timeoutSec) && timeoutSec >= 5
          ? timeoutSec
          : def?.defaultTimeoutSec || (def?.isLocal ? 120 : 45)
    };
  }

  /**
   * Salva configurações de um provedor de IA específico e/ou define o provedor ativo.
   * @param {Object} params
   * @param {string} [params.activeProvider]
   * @param {string} [params.providerId]
   * @param {Object} [params.settings]
   * @param {Array} [params.cachedFreeModels]
   * @param {Array} [params.cachedModels]
   */
  saveAiProviderSettings({
    activeProvider,
    providerId,
    settings,
    cachedFreeModels,
    cachedModels
  }) {
    if (activeProvider && this.aiConfig?.providers?.[activeProvider]) {
      this.aiSettings.activeProvider = activeProvider;
    }
    if (providerId && settings) {
      this.aiSettings.providers[providerId] = {
        ...this.getAiProviderSettings(providerId),
        ...settings
      };
    }
    if (!this.aiSettings.cachedModelsByProvider) {
      this.aiSettings.cachedModelsByProvider = {};
    }
    if (Array.isArray(cachedFreeModels)) {
      this.aiSettings.cachedFreeModels = cachedFreeModels;
      this.aiSettings.cachedModelsByProvider.openrouter = cachedFreeModels;
    }
    if (providerId && Array.isArray(cachedModels)) {
      this.aiSettings.cachedModelsByProvider[providerId] = cachedModels;
    }
    try {
      localStorage.setItem(AI_STORAGE_KEY, JSON.stringify(this.aiSettings));
      return true;
    } catch {
      return false;
    }
  }

  /**
   * Retorna a lista de modelos disponíveis para um provedor de IA.
   * @param {string} [providerId]
   */
  getAvailableAiModels(providerId = this.aiSettings.activeProvider) {
    const cachedList = this.aiSettings.cachedModelsByProvider?.[providerId];
    if (Array.isArray(cachedList) && cachedList.length > 0) {
      return cachedList;
    }
    if (
      providerId === 'openrouter' &&
      Array.isArray(this.aiSettings.cachedFreeModels) &&
      this.aiSettings.cachedFreeModels.length > 0
    ) {
      return this.aiSettings.cachedFreeModels;
    }
    const def = this.getAiProviderDefinition(providerId);
    return def?.models || [];
  }

  /**
   * Retorna todos os prompts (fábrica + personalizados) usando cache em memória.
   * @returns {Array}
   */
  getAllPrompts() {
    if (!this._cachedAllPrompts) {
      this._cachedAllPrompts = [...this.builtinPrompts, ...this.customPrompts];
    }
    return this._cachedAllPrompts;
  }

  /**
   * Retorna todos os modelos (fábrica + personalizados) usando cache em memória.
   * @returns {Array}
   */
  getAllModels() {
    if (!this._cachedAllModels) {
      this._cachedAllModels = [...this.defaultModels, ...this.customModels];
    }
    return this._cachedAllModels;
  }

  /**
   * Retorna a lista única de categorias disponíveis.
   * @returns {Array<string>}
   */
  getCategories() {
    const categories = new Set();
    for (const p of this.getAllPrompts()) {
      if (p.category) categories.add(p.category);
    }
    return ['Todas', ...categories];
  }

  /**
   * Busca um prompt pelo ID (ou retorna o primeiro disponível como fallback).
   * @param {string} [id]
   */
  getPromptById(id = this.selectedPromptId) {
    const all = this.getAllPrompts();
    return all.find((p) => p.id === id) || all[0];
  }

  /**
   * Busca um modelo pelo ID (ou retorna o primeiro disponível como fallback).
   * @param {string} [id]
   */
  getModelById(id = this.selectedModelId) {
    const all = this.getAllModels();
    return all.find((m) => m.id === id) || all[0];
  }

  /**
   * Retorna rascunho temporário de um prompt, se houver.
   * @param {string} id
   */
  getDraft(id) {
    return this.drafts[id] || null;
  }

  /**
   * Salva ou limpa o rascunho temporário de um prompt.
   */
  setDraft(id, positive, negative, aiTitle, aiCategory, aiDescription) {
    const orig = this.getPromptById(id);
    const isSameText =
      positive === orig.positive && negative === (orig.negative || '');

    if (isSameText && !aiTitle) {
      delete this.drafts[id];
    } else {
      this.drafts[id] = {
        positive,
        negative,
        ...(aiTitle ? { title: aiTitle } : {}),
        ...(aiCategory ? { category: aiCategory } : {}),
        ...(aiDescription ? { description: aiDescription } : {})
      };
    }
    this.persist();
  }

  /**
   * Remove o rascunho de um prompt específico.
   * @param {string} id
   */
  clearDraft(id) {
    if (this.drafts[id]) {
      delete this.drafts[id];
      this.persist();
    }
  }

  /**
   * Adiciona um registro ao histórico de testes copiados (máx 15 itens).
   * @param {Object} entry
   */
  addHistoryEntry(entry) {
    const item = {
      id: `hist-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
      timestamp: new Date().toISOString(),
      ...entry
    };
    this.testHistory = [item, ...this.testHistory].slice(0, MAX_HISTORY_ITEMS);
    this.persist();
    return item;
  }

  /**
   * Limpa o histórico de testes copiados.
   */
  clearHistory() {
    this.testHistory = [];
    this.persist();
  }

  /**
   * Verifica em O(1) se um prompt é favorito.
   * @param {string} id
   */
  isFavorite(id) {
    return this.favoritesSet.has(id);
  }

  /**
   * Alterna o status de favorito de um prompt.
   * @param {string} id
   * @returns {boolean} Novo estado de favorito
   */
  toggleFavorite(id) {
    if (this.favoritesSet.has(id)) {
      this.favoritesSet.delete(id);
    } else {
      this.favoritesSet.add(id);
    }
    this.persist();
    return this.favoritesSet.has(id);
  }

  /**
   * Salva ou atualiza um prompt personalizado.
   * @param {Object} promptData
   */
  saveCustomPrompt(promptData) {
    const existing = this.customPrompts.find((p) => p.id === promptData.id);
    const enriched = enrichPrompt(
      {
        ...promptData,
        created: existing?.created || Date.now()
      },
      '',
      false
    );

    this.customPrompts = this.customPrompts.filter((p) => p.id !== enriched.id);
    this.customPrompts.push(enriched);
    delete this.drafts[enriched.id];
    this._cachedAllPrompts = null;
    this.selectedPromptId = enriched.id;
    this.persist();
    return enriched;
  }

  /**
   * Remove um prompt personalizado.
   * @param {string} id
   */
  deleteCustomPrompt(id) {
    this.customPrompts = this.customPrompts.filter((p) => p.id !== id);
    this.favoritesSet.delete(id);
    delete this.drafts[id];
    this._cachedAllPrompts = null;
    if (this.selectedPromptId === id) {
      this.selectedPromptId = this.config.defaultPromptId || 'built-20';
    }
    this.persist();
  }

  /**
   * Salva ou atualiza um perfil de modelo personalizado.
   * @param {Object} modelData
   */
  saveCustomModel(modelData) {
    this.customModels = this.customModels.filter((m) => m.id !== modelData.id);
    this.customModels.push(modelData);
    this._cachedAllModels = null;
    this.selectedModelId = modelData.id;
    this.sessionParams = null;
    this.persist();
    return modelData;
  }

  /**
   * Remove um perfil de modelo personalizado.
   * @param {string} id
   */
  deleteCustomModel(id) {
    this.customModels = this.customModels.filter((m) => m.id !== id);
    this._cachedAllModels = null;
    this.selectedModelId = this.config.defaultModelId || 'zimage';
    this.sessionParams = null;
    this.persist();
  }

  /**
   * Persiste o estado atual no localStorage.
   * @returns {boolean}
   */
  persist() {
    try {
      const serializablePrompts = this.customPrompts.map(
        ({ _searchIndex, ...rest }) => rest
      );
      const payload = {
        selected: this.selectedPromptId,
        modelId: this.selectedModelId,
        theme: this.theme,
        filters: this.filters,
        sessionParams: this.sessionParams,
        drafts: this.drafts,
        testHistory: this.testHistory,
        prompts: serializablePrompts,
        models: this.customModels,
        favorites: Array.from(this.favoritesSet)
      };
      localStorage.setItem(STORAGE_KEY, JSON.stringify(payload));
      return true;
    } catch {
      return false;
    }
  }

  /**
   * Gera o objeto de backup para exportação JSON (sem incluir chaves de API privadas).
   */
  createBackupPayload() {
    const serializablePrompts = this.customPrompts.map(
      ({ _searchIndex, ...rest }) => rest
    );
    return {
      app: 'Prompt Lab',
      version: 1,
      exportedAt: new Date().toISOString(),
      prompts: serializablePrompts,
      models: this.customModels,
      favorites: Array.from(this.favoritesSet)
    };
  }

  /**
   * Valida e importa dados de um objeto de backup JSON.
   * @param {Object} data
   * @returns {{addedPrompts: number, addedModels: number}}
   */
  importBackupData(data) {
    if (
      !data ||
      data.app !== 'Prompt Lab' ||
      !Array.isArray(data.prompts) ||
      !Array.isArray(data.models)
    ) {
      throw new Error('Formato de backup inválido');
    }

    const isValidPrompt = (p) =>
      p &&
      typeof p.id === 'string' &&
      typeof p.title === 'string' &&
      typeof p.category === 'string' &&
      typeof p.positive === 'string' &&
      p.title.trim().length > 0 &&
      p.title.length <= 200 &&
      p.positive.length <= 15000 &&
      (p.negative === undefined ||
        p.negative === null ||
        (typeof p.negative === 'string' && p.negative.length <= 15000));

    const isValidModel = (m) =>
      m &&
      typeof m.id === 'string' &&
      typeof m.name === 'string' &&
      m.name.trim().length > 0 &&
      Number.isFinite(Number(m.cfg)) &&
      Number.isFinite(Number(m.steps)) &&
      Number(m.steps) > 0;

    let addedPrompts = 0;
    for (const p of data.prompts.filter(isValidPrompt).slice(0, 1000)) {
      if (p.id.startsWith('built-')) continue;
      this.customPrompts = this.customPrompts.filter((x) => x.id !== p.id);
      this.customPrompts.push(
        enrichPrompt(
          {
            ...p,
            negative: typeof p.negative === 'string' ? p.negative : '',
            builtin: false
          },
          '',
          false
        )
      );
      addedPrompts++;
    }

    let addedModels = 0;
    for (const m of data.models.filter(isValidModel).slice(0, 100)) {
      if (!m.id.startsWith('custom-')) continue;
      this.customModels = this.customModels.filter((x) => x.id !== m.id);
      this.customModels.push({
        ...m,
        cfg: Number(m.cfg),
        steps: Number(m.steps),
        negative: Boolean(m.negative)
      });
      addedModels++;
    }

    if (Array.isArray(data.favorites)) {
      for (const fav of data.favorites) {
        if (typeof fav === 'string') {
          this.favoritesSet.add(fav);
        }
      }
    }

    this._cachedAllPrompts = null;
    this._cachedAllModels = null;
    this.persist();

    return { addedPrompts, addedModels };
  }
}
