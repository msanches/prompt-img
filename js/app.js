/**
 * @file app.js
 * Controlador principal da interface do Prompt Lab.
 * Inclui renderização cirúrgica de DOM, delegação de eventos, debounce na busca,
 * persistência de sessão, alternância de tema, contadores de tokens com alerta CLIP (77),
 * histórico de testes copiados, modal de confirmação acessível, atalhos de teclado
 * e assistente completo de IA multi-provedor (nuvem e local via llama.cpp / llamafile / Ollama).
 */

import { loadStaticData, normalizeSearchText } from './data-service.js';
import { AppStore } from './storage.js';
import {
  generatePromptFromKeywords,
  fetchOpenRouterFreeModels,
  fetchFreeAiModels,
  probeLocalServer
} from './ai-service.js';

const $ = (id) => document.getElementById(id);

/**
 * Cria um elemento DOM com classe e texto opcional.
 * @param {string} tag
 * @param {string} [className]
 * @param {string} [textContent]
 */
function make(tag, className, textContent) {
  const el = document.createElement(tag);
  if (className) el.className = className;
  if (textContent !== undefined) el.textContent = textContent;
  return el;
}

/**
 * Utilitário de debounce para evitar execuções excessivas em eventos de digitação.
 * @param {Function} fn
 * @param {number} delayMs
 */
function debounce(fn, delayMs = 150) {
  let timer = null;
  return (...args) => {
    clearTimeout(timer);
    timer = setTimeout(() => fn(...args), delayMs);
  };
}

/**
 * Calcula palavras, caracteres e estimativa de tokens (CLIP/T5) e indica se ultrapassa 77 tokens (limite padrão de bloco CLIP/SDXL).
 * @param {string} text
 * @returns {{label: string, approxTokens: number, exceedsClipChunk: boolean}}
 */
function computePromptMetrics(text) {
  const trimmed = String(text || '').trim();
  if (!trimmed) {
    return {
      label: '0 palavras · 0 carac. · ~0 tokens',
      approxTokens: 0,
      exceedsClipChunk: false
    };
  }
  const chars = trimmed.length;
  const words = trimmed.split(/\s+/).length;
  const punctuationCount = (trimmed.match(/[,.;:!?()"']/g) || []).length;
  const approxTokens = Math.max(
    words + punctuationCount,
    Math.ceil(chars / 4.2)
  );
  const exceedsClipChunk = approxTokens > 77;
  const clipBadge = exceedsClipChunk ? ' (>77 CLIP)' : '';

  return {
    label: `${words} ${words === 1 ? 'palavra' : 'palavras'} · ${chars} carac. · ~${approxTokens} tokens${clipBadge}`,
    approxTokens,
    exceedsClipChunk
  };
}

class PromptLabApp {
  constructor(store) {
    this.store = store;
    this.activeCategory = store.filters.category || 'Todas';
    this.editingPromptId = null;
    this.openedPromptFromCurrent = false;
    this.editingModelId = null;
    this.lastFocusedElement = null;
    this.filteredPromptIds = [];
    this.toastTimer = null;
    this.isGeneratingAi = false;
    this.aiAbortController = null;
    this.confirmResolver = null;
  }

  init() {
    this.applyTheme(this.store.theme);
    this.restoreFilterControls();
    this.populateResolutionSelects();
    this.renderCategories();
    this.renderModels({ restoreSession: true });
    this.selectPrompt(this.store.selectedPromptId, { initialRender: true });
    this.renderPromptList();
    this.updateAiStatusUI();
    this.updateHistoryButtonCount();
    this.bindEvents();
  }

  /**
   * Exibe mensagem temporária no canto inferior direito.
   * @param {string} message
   */
  toast(message) {
    const toastEl = $('toast');
    toastEl.textContent = message;
    toastEl.classList.add('show');
    clearTimeout(this.toastTimer);
    this.toastTimer = setTimeout(() => {
      toastEl.classList.remove('show');
    }, 3000);
  }

  /**
   * Abre um modal de confirmação acessível (substituindo `window.confirm`).
   * @param {string} message
   * @param {string} [title='Confirmar ação']
   * @returns {Promise<boolean>}
   */
  askConfirm(message, title = 'Confirmar ação') {
    $('confirmModalTitle').textContent = title;
    $('confirmModalMessage').textContent = message;
    this.openModal('confirmModal');
    $('confirmOkBtn').focus();

    return new Promise((resolve) => {
      this.confirmResolver = resolve;
    });
  }

  /**
   * Resolve e fecha o modal de confirmação.
   * @param {boolean} confirmed
   */
  resolveConfirm(confirmed) {
    if (this.confirmResolver) {
      const resolve = this.confirmResolver;
      this.confirmResolver = null;
      this.closeModal('confirmModal');
      resolve(confirmed);
    } else {
      this.closeModal('confirmModal');
    }
  }

  /**
   * Aplica o tema visual (dark / light) e atualiza o botão no topo.
   * @param {'dark'|'light'} theme
   */
  applyTheme(theme) {
    this.store.theme = theme === 'light' ? 'light' : 'dark';
    document.documentElement.setAttribute('data-theme', this.store.theme);
    const btn = $('themeBtn');
    if (btn) {
      btn.textContent = this.store.theme === 'light' ? '☾ Escuro' : '☀ Claro';
    }
  }

  /**
   * Restaura o estado salvo dos controles de filtro da biblioteca.
   */
  restoreFilterControls() {
    $('favoritesOnly').checked = Boolean(this.store.filters.favoritesOnly);
    $('sort').value = this.store.filters.sort || 'default';
  }

  /**
   * Popula os seletores de resolução (painel principal e modal de modelos)
   * a partir da mesma fonte de verdade (`data/resolutions.json`).
   */
  populateResolutionSelects() {
    const resolutions = this.store.config.resolutions || [];
    const mainSelect = $('resolution');
    const modalSelect = $('formModelRes');

    mainSelect.replaceChildren();
    modalSelect.replaceChildren();

    for (const res of resolutions) {
      mainSelect.append(new Option(res, res));
      modalSelect.append(new Option(res, res));
    }
  }

  /**
   * Renderiza os chips de categorias, o seletor de categorias do modal e o seletor de estilo da IA.
   */
  renderCategories() {
    const categories = this.store.getCategories();
    if (!categories.includes(this.activeCategory)) {
      this.activeCategory = 'Todas';
      this.store.filters.category = 'Todas';
    }

    const chipsFragment = document.createDocumentFragment();
    const formCatSelect = $('formCategory');
    const prevFormCat = formCatSelect?.value || '';
    const aiCatSelect = $('aiCategory');
    const prevAiCat = aiCatSelect?.value || 'Automática';

    if (formCatSelect) {
      formCatSelect.replaceChildren();
    }

    if (aiCatSelect) {
      aiCatSelect.replaceChildren(
        new Option('Estilo: Automático', 'Automática')
      );
    }

    for (const cat of categories) {
      if (cat !== 'Todas') {
        formCatSelect?.append(new Option(cat, cat));
        aiCatSelect?.append(new Option(cat, cat));
      }

      const isActive = this.activeCategory === cat;
      const btn = make('button', `chip${isActive ? ' active' : ''}`, cat);
      btn.type = 'button';
      btn.dataset.category = cat;
      btn.setAttribute('aria-pressed', String(isActive));
      chipsFragment.append(btn);
    }

    formCatSelect?.append(new Option('＋ Nova categoria…', '__new__'));

    if (
      formCatSelect &&
      prevFormCat &&
      [...formCatSelect.options].some((o) => o.value === prevFormCat)
    ) {
      formCatSelect.value = prevFormCat;
    }

    if (
      aiCatSelect &&
      [...aiCatSelect.options].some((o) => o.value === prevAiCat)
    ) {
      aiCatSelect.value = prevAiCat;
    }

    $('chips').replaceChildren(chipsFragment);
  }

  /**
   * Define o valor do seletor de categoria no modal, ativando o campo livre se for uma categoria nova.
   * @param {string} categoryName
   */
  setFormCategoryValue(categoryName) {
    const select = $('formCategory');
    const customInput = $('formCategoryCustom');
    const clean = String(categoryName || '').trim();
    const options = [...select.options];

    const matched = options.find(
      (o) =>
        o.value !== '__new__' &&
        o.value.toLocaleLowerCase('pt-BR') === clean.toLocaleLowerCase('pt-BR')
    );

    if (matched) {
      select.value = matched.value;
      customInput.hidden = true;
      customInput.required = false;
      customInput.value = '';
    } else if (clean) {
      select.value = '__new__';
      customInput.hidden = false;
      customInput.required = true;
      customInput.value = clean;
    } else {
      select.selectedIndex = 0;
      customInput.hidden = true;
      customInput.required = false;
      customInput.value = '';
    }
  }

  /**
   * Retorna a categoria selecionada ou digitada no modal de prompt.
   * @returns {string}
   */
  getFormCategoryValue() {
    const select = $('formCategory');
    if (select.value === '__new__') {
      return $('formCategoryCustom').value.trim();
    }
    return select.value.trim();
  }

  /**
   * Atualiza apenas o estado ativo dos botões de categoria sem recriá-los.
   */
  updateActiveCategoryChip() {
    const buttons = $('chips').querySelectorAll('.chip');
    buttons.forEach((btn) => {
      const isMatch = btn.dataset.category === this.activeCategory;
      btn.classList.toggle('active', isMatch);
      btn.setAttribute('aria-pressed', String(isMatch));
    });
  }

  /**
   * Filtra, ordena e renderiza apenas a lista de prompts usando DocumentFragment.
   */
  renderPromptList() {
    const allPrompts = this.store.getAllPrompts();
    const searchTerm = normalizeSearchText($('search').value.trim());
    const favoritesOnly = $('favoritesOnly').checked;
    const sortMode = $('sort').value;

    this.store.filters = {
      category: this.activeCategory,
      favoritesOnly,
      sort: sortMode
    };
    this.store.persist();

    const hasActiveFilter =
      this.activeCategory !== 'Todas' ||
      favoritesOnly ||
      Boolean(searchTerm);
    const clearBtn = $('clearFiltersBtn');
    if (clearBtn) {
      clearBtn.hidden = !hasActiveFilter;
    }

    const filtered = allPrompts.filter((p) => {
      if (this.activeCategory !== 'Todas' && p.category !== this.activeCategory) {
        return false;
      }
      if (favoritesOnly && !this.store.isFavorite(p.id)) {
        return false;
      }
      if (searchTerm && !p._searchIndex.includes(searchTerm)) {
        return false;
      }
      return true;
    });

    if (sortMode === 'alpha') {
      filtered.sort((a, b) => a.title.localeCompare(b.title, 'pt-BR'));
    } else if (sortMode === 'recent') {
      filtered.sort((a, b) => (b.created || 0) - (a.created || 0));
    }

    this.filteredPromptIds = filtered.map((p) => p.id);

    $('count').textContent = `${filtered.length} de ${allPrompts.length} prompts`;
    $('customCount').textContent = `${this.store.customPrompts.length} personalizados`;

    const listEl = $('promptList');
    if (!filtered.length) {
      listEl.replaceChildren(
        make('div', 'empty', 'Nenhum prompt encontrado. Ajuste os filtros.')
      );
      return;
    }

    const fragment = document.createDocumentFragment();
    const selectedId = this.store.selectedPromptId;

    for (const p of filtered) {
      const itemBtn = make(
        'button',
        `prompt-item${p.id === selectedId ? ' active' : ''}`
      );
      itemBtn.type = 'button';
      itemBtn.dataset.id = p.id;

      const topRow = make('div', 'prompt-item-top');
      const titleEl = make('strong', '', p.title);
      const tagsContainer = make('div', 'row');
      tagsContainer.append(make('span', 'tag', p.category));

      if (this.store.isFavorite(p.id)) {
        const star = make('span', 'star', '★');
        star.setAttribute('aria-label', 'Favorito');
        tagsContainer.append(star);
      }

      topRow.append(titleEl, tagsContainer);
      itemBtn.append(topRow, make('p', '', p.description || p.positive));
      fragment.append(itemBtn);
    }

    listEl.replaceChildren(fragment);
  }

  /**
   * Limpa rapidamente todos os filtros ativos da biblioteca.
   */
  clearAllFilters() {
    $('search').value = '';
    $('favoritesOnly').checked = false;
    this.activeCategory = 'Todas';
    this.updateActiveCategoryChip();
    this.renderPromptList();
    this.toast('Filtros limpos');
  }

  /**
   * Seleciona um prompt e atualiza a bancada principal sem reconstruir toda a lista lateral.
   * Restaura rascunhos temporários caso o usuário tenha editado anteriormente na sessão.
   * @param {string} id
   * @param {Object} [options]
   * @param {boolean} [options.initialRender=false]
   * @param {boolean} [options.ignoreDraft=false]
   */
  selectPrompt(id, { initialRender = false, ignoreDraft = false } = {}) {
    const prevId = this.store.selectedPromptId;
    const prompt = this.store.getPromptById(id);
    this.store.selectedPromptId = prompt.id;

    const draft = !ignoreDraft ? this.store.getDraft(prompt.id) : null;

    $('categoryLabel').textContent = draft?.category || prompt.category;
    $('originLabel').textContent = prompt.builtin
      ? 'Biblioteca padrão'
      : 'Meu prompt';
    $('promptTitle').textContent = draft?.title || prompt.title;
    $('promptDescription').textContent =
      draft?.description ||
      prompt.description ||
      'Prompt personalizado para seus testes.';

    $('positive').value = draft ? draft.positive : prompt.positive;
    $('negative').value = draft ? draft.negative : prompt.negative || '';

    const isFav = this.store.isFavorite(prompt.id);
    const favBtn = $('favoriteBtn');
    favBtn.textContent = isFav ? '★ Favorito' : '☆ Favoritar';
    favBtn.setAttribute('aria-pressed', String(isFav));

    $('deleteBtn').hidden = Boolean(prompt.builtin);
    this.updateDirtyIndicator();
    this.updatePromptMetrics();

    if (!initialRender) {
      if (!this.store.persist()) {
        this.toast('Falha ao salvar: limite ou bloqueio do armazenamento local');
      }
      this.updateActivePromptInList(prevId, prompt.id);
    }
  }

  /**
   * Alterna cirurgicamente a classe `.active` na lista de prompts em O(1).
   * @param {string} prevId
   * @param {string} nextId
   */
  updateActivePromptInList(prevId, nextId) {
    const listEl = $('promptList');
    if (prevId && prevId !== nextId) {
      const prevBtn = listEl.querySelector(
        `.prompt-item[data-id="${CSS.escape(prevId)}"]`
      );
      if (prevBtn) prevBtn.classList.remove('active');
    }
    const nextBtn = listEl.querySelector(
      `.prompt-item[data-id="${CSS.escape(nextId)}"]`
    );
    if (nextBtn) {
      nextBtn.classList.add('active');
    }
  }

  /**
   * Atualiza o ícone de estrela de um item específico na lista sem recriar o DOM.
   * @param {string} id
   * @param {boolean} isFav
   */
  updateFavoriteStarInList(id, isFav) {
    if ($('favoritesOnly').checked && !isFav) {
      this.renderPromptList();
      return;
    }
    const itemBtn = $('promptList').querySelector(
      `.prompt-item[data-id="${CSS.escape(id)}"]`
    );
    if (!itemBtn) return;

    const tagsRow = itemBtn.querySelector('.prompt-item-top .row');
    const existingStar = tagsRow?.querySelector('.star');
    if (isFav && !existingStar && tagsRow) {
      const star = make('span', 'star', '★');
      star.setAttribute('aria-label', 'Favorito');
      tagsRow.append(star);
    } else if (!isFav && existingStar) {
      existingStar.remove();
    }
  }

  /**
   * Atualiza os contadores de palavras, caracteres e tokens estimados com alerta visual para >77 tokens (CLIP).
   */
  updatePromptMetrics() {
    const pos = computePromptMetrics($('positive').value);
    const neg = computePromptMetrics($('negative').value);

    const posEl = $('positiveMetrics');
    posEl.textContent = pos.label;
    posEl.classList.toggle('warn', pos.exceedsClipChunk);
    posEl.title = pos.exceedsClipChunk
      ? 'Ultrapassa 77 tokens (limite de 1 bloco CLIP no SDXL/SD1.5). Modelos baseados em T5/Qwen (FLUX/Z-Image) aceitam prompts mais longos.'
      : 'Estimativa de palavras, caracteres e tokens';

    const negEl = $('negativeMetrics');
    negEl.textContent = neg.label;
    negEl.classList.toggle('warn', neg.exceedsClipChunk);
    negEl.title = neg.exceedsClipChunk
      ? 'Prompt negativo acima de 77 tokens (limite de 1 bloco CLIP).'
      : 'Estimativa de palavras, caracteres e tokens';
  }

  /**
   * Verifica se o texto positivo ou negativo foi editado em relação ao prompt original
   * e exibe/oculta o indicador visual de edição temporária.
   */
  updateDirtyIndicator() {
    const current = this.store.getPromptById();
    const draft = this.store.getDraft(current.id);
    const isDirty =
      $('positive').value !== current.positive ||
      $('negative').value !== (current.negative || '') ||
      Boolean(draft?.title);

    const badge = $('dirtyBadge');
    if (badge) {
      badge.hidden = !isDirty;
      badge.textContent = draft?.title
        ? '● Gerado por IA (não salvo)'
        : '● Editado';
    }
    $('resetText').disabled = !isDirty;
  }

  /**
   * Popula o seletor de modelos e carrega o modelo selecionado.
   * @param {Object} [options]
   * @param {boolean} [options.restoreSession=false]
   */
  renderModels({ restoreSession = false } = {}) {
    const allModels = this.store.getAllModels();
    const selectEl = $('modelSelect');
    const desiredId =
      selectEl.value ||
      this.store.selectedModelId ||
      this.store.config.defaultModelId ||
      'zimage';

    selectEl.replaceChildren();
    for (const model of allModels) {
      selectEl.append(new Option(model.name, model.id));
    }

    const validId = allModels.some((m) => m.id === desiredId)
      ? desiredId
      : allModels[0].id;
    selectEl.value = validId;
    this.loadActiveModel({ restoreSession });
  }

  /**
   * Carrega os parâmetros do perfil de modelo ativo nos campos da bancada.
   * @param {Object} [options]
   * @param {boolean} [options.restoreSession=false]
   */
  loadActiveModel({ restoreSession = false } = {}) {
    const model = this.store.getModelById($('modelSelect').value);
    this.store.selectedModelId = model.id;

    const session =
      restoreSession &&
      this.store.sessionParams &&
      this.store.sessionParams.modelId === model.id
        ? this.store.sessionParams
        : null;

    $('cfg').value = session?.cfg ?? model.cfg;
    $('steps').value = session?.steps ?? model.steps;
    $('sampler').value = session?.sampler ?? model.sampler;
    if (session?.seed !== undefined) {
      $('seed').value = session.seed;
    }

    const targetRes = session?.resolution || model.res;
    const resSelect = $('resolution');
    if (![...resSelect.options].some((o) => o.value === targetRes)) {
      resSelect.append(new Option(targetRes, targetRes));
    }
    resSelect.value = targetRes;

    $('modelNote').textContent = model.note;
    $('modelInfo').textContent = model.negative
      ? 'Prompt negativo: pode ser utilizado neste perfil.'
      : 'Prompt negativo: normalmente ignorado neste perfil. Mantido na biblioteca para comparação entre modelos.';

    if (!restoreSession) {
      this.saveSessionParams();
    } else {
      this.updateModelDirtyBadge();
    }
  }

  /**
   * Salva na sessão os parâmetros atuais da bancada (Seed, CFG, Steps, Sampler, Resolução).
   */
  saveSessionParams() {
    const model = this.store.getModelById($('modelSelect').value);
    this.store.sessionParams = {
      modelId: model.id,
      seed: Number($('seed').value),
      cfg: Number($('cfg').value),
      steps: Number($('steps').value),
      sampler: $('sampler').value,
      resolution: $('resolution').value
    };
    this.updateModelDirtyBadge();
    this.store.persist();
  }

  /**
   * Exibe ou oculta a badge `● Parâmetros ajustados` caso os valores atuais difiram do perfil padrão.
   */
  updateModelDirtyBadge() {
    const model = this.store.getModelById($('modelSelect').value);
    const isModified =
      Number($('cfg').value) !== Number(model.cfg) ||
      Number($('steps').value) !== Number(model.steps) ||
      $('sampler').value.trim() !== model.sampler.trim() ||
      $('resolution').value !== model.res;

    const badge = $('modelDirtyBadge');
    if (badge) {
      badge.hidden = !isModified;
    }
  }

  /**
   * Coleta os parâmetros de geração atuais da bancada.
   */
  getCurrentSettings() {
    const activeModel = this.store.getModelById($('modelSelect').value);
    return {
      modelId: activeModel.id,
      model: activeModel.name,
      cfg: Number($('cfg').value),
      steps: Number($('steps').value),
      sampler: $('sampler').value,
      resolution: $('resolution').value,
      seed: Number($('seed').value),
      negative_supported: activeModel.negative
    };
  }

  /**
   * Formata o texto completo do teste para cópia.
   * @param {Object} [customData]
   */
  buildFullTestText(customData = null) {
    const s = customData ? customData.settings : this.getCurrentSettings();
    const negLabel = s.negative_supported
      ? ''
      : ' (pode não ser utilizado pelo modelo)';
    const posText = (customData ? customData.positive : $('positive').value).trim();
    const negText =
      (customData ? customData.negative : $('negative').value).trim() || '(vazio)';

    return [
      `MODELO: ${s.model}`,
      `CFG Scale: ${s.cfg}`,
      `Steps: ${s.steps}`,
      `Sampler: ${s.sampler}`,
      `Resolução: ${s.resolution}`,
      `Seed: ${s.seed}`,
      '',
      'PROMPT POSITIVO:',
      posText,
      '',
      `PROMPT NEGATIVO${negLabel}:`,
      negText
    ].join('\n');
  }

  /**
   * Copia o teste completo atual e registra no histórico comparativo.
   */
  async copyFullTestAndRecord() {
    const settings = this.getCurrentSettings();
    const positive = $('positive').value.trim();
    const negative = $('negative').value.trim();
    const fullText = this.buildFullTestText({ settings, positive, negative });

    await this.copyText(fullText);

    this.store.addHistoryEntry({
      promptId: this.store.selectedPromptId,
      promptTitle: $('promptTitle').textContent || 'Teste',
      positive,
      negative,
      settings
    });
    this.updateHistoryButtonCount();
  }

  /**
   * Atualiza o contador exibido no botão `🕘 Histórico`.
   */
  updateHistoryButtonCount() {
    const btn = $('historyBtn');
    if (!btn) return;
    const count = this.store.testHistory.length;
    btn.textContent = count > 0 ? `🕘 Histórico (${count})` : '🕘 Histórico';
  }

  /**
   * Renderiza e abre o modal de Histórico de Testes Copiados.
   */
  openHistoryModal() {
    this.renderHistoryList();
    this.openModal('historyModal');
  }

  /**
   * Renderiza os itens do histórico dentro de `#historyList`.
   */
  renderHistoryList() {
    const container = $('historyList');
    const history = this.store.testHistory;
    $('clearHistoryBtn').hidden = history.length === 0;

    if (!history.length) {
      container.replaceChildren(
        make(
          'div',
          'empty',
          'Nenhum teste copiado ainda. Use "⧉ Copiar teste completo" ou Ctrl+Enter para registrar seus testes.'
        )
      );
      return;
    }

    const fragment = document.createDocumentFragment();
    for (const item of history) {
      const card = make('div', 'history-item');
      const head = make('div', 'history-item-head');

      const timeStr = new Date(item.timestamp).toLocaleTimeString('pt-BR', {
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit'
      });

      const titleGroup = make('div', 'row');
      titleGroup.append(
        make('strong', '', item.promptTitle),
        make('span', 'tag', `${item.settings.model} · ${item.settings.resolution}`),
        make(
          'span',
          'tag',
          `CFG ${item.settings.cfg} · Steps ${item.settings.steps} · Seed ${item.settings.seed}`
        )
      );

      const timeBadge = make('span', 'muted text-xs', timeStr);
      head.append(titleGroup, timeBadge);

      const preview = make('p', '', item.positive);

      const actions = make('div', 'actions');
      const restoreBtn = make('button', 'btn small', '↺ Carregar na bancada');
      restoreBtn.type = 'button';
      restoreBtn.dataset.action = 'restore';
      restoreBtn.dataset.id = item.id;

      const copyBtn = make('button', 'btn small primary', '⧉ Copiar novamente');
      copyBtn.type = 'button';
      copyBtn.dataset.action = 'copy';
      copyBtn.dataset.id = item.id;

      actions.append(restoreBtn, copyBtn);
      card.append(head, preview, actions);
      fragment.append(card);
    }

    container.replaceChildren(fragment);
  }

  /**
   * Copia um texto para a área de transferência com fallback compatível.
   * @param {string} value
   */
  async copyText(value) {
    try {
      await navigator.clipboard.writeText(value);
      this.toast('Copiado para a área de transferência');
    } catch {
      const textarea = document.createElement('textarea');
      textarea.value = value;
      textarea.style.position = 'fixed';
      textarea.style.opacity = '0';
      document.body.append(textarea);
      textarea.select();
      try {
        document.execCommand('copy');
        this.toast('Copiado para a área de transferência');
      } catch {
        this.toast('Seu navegador bloqueou a cópia automática');
      } finally {
        textarea.remove();
      }
    }
  }

  /**
   * Abre um modal e gerencia o foco de acessibilidade.
   * @param {string} modalId
   */
  openModal(modalId) {
    if (!document.querySelector('.modal-backdrop.open')) {
      this.lastFocusedElement = document.activeElement;
    }
    const modal = $(modalId);
    modal.classList.add('open');
    modal.querySelector('input, select, textarea, button')?.focus();
  }

  /**
   * Fecha um modal e devolve o foco ao elemento acionador.
   * @param {string} modalId
   */
  closeModal(modalId) {
    const modal = $(modalId);
    if (!modal || !modal.classList.contains('open')) return;
    modal.classList.remove('open');
    if (
      !document.querySelector('.modal-backdrop.open') &&
      this.lastFocusedElement &&
      typeof this.lastFocusedElement.focus === 'function'
    ) {
      this.lastFocusedElement.focus();
    }
  }

  /**
   * Abre o modal de criação, edição ou duplicação de prompt.
   * @param {Object|null} source
   * @param {boolean} isEdit
   * @param {Object} [options]
   * @param {boolean} [options.fromCurrentWorkbench=false]
   */
  openPromptEditor(
    source = null,
    isEdit = false,
    { fromCurrentWorkbench = false } = {}
  ) {
    this.editingPromptId =
      isEdit && source && !source.builtin ? source.id : null;
    this.openedPromptFromCurrent = Boolean(fromCurrentWorkbench);

    $('promptModalTitle').textContent = this.editingPromptId
      ? 'Editar meu prompt'
      : source
        ? 'Duplicar / salvar prompt'
        : 'Novo prompt';

    const hasAiTitle = Boolean(source?._fromAi);
    $('formTitle').value = source
      ? source.title + (source.builtin && !hasAiTitle ? ' (cópia)' : '')
      : '';
    this.setFormCategoryValue(source?.category || 'Fotorealismo');
    $('formDescription').value = source?.description || '';
    $('formPositive').value = source?.positive || '';
    $('formNegative').value = source?.negative || '';
    $('modalAiKeywords').value = '';

    this.openModal('promptModal');
  }

  /**
   * Abre o modal de criação/edição de perfil de modelo.
   */
  openModelEditor() {
    const model = this.store.getModelById($('modelSelect').value);
    this.editingModelId = model.id.startsWith('custom-') ? model.id : null;

    $('modelsModalTitle').textContent = this.editingModelId
      ? 'Editar perfil personalizado'
      : 'Duplicar perfil do modelo';

    $('formModelName').value = this.editingModelId
      ? model.name
      : `${model.name} (personalizado)`;
    $('formModelSampler').value = $('sampler').value;
    $('formModelCfg').value = $('cfg').value;
    $('formModelSteps').value = $('steps').value;

    const currentRes = $('resolution').value;
    const modalResSelect = $('formModelRes');
    if (![...modalResSelect.options].some((o) => o.value === currentRes)) {
      modalResSelect.append(new Option(currentRes, currentRes));
    }
    modalResSelect.value = currentRes;

    $('formModelNegative').value = String(model.negative);
    $('formModelNote').value = model.note;
    $('deleteModelBtn').hidden = !this.editingModelId;

    this.openModal('modelsModal');
  }

  /**
   * Atualiza o indicador visual de status da IA na bancada.
   */
  updateAiStatusUI() {
    const provDef = this.store.getAiProviderDefinition();
    const provSettings = this.store.getAiProviderSettings();
    const requiresKey = provDef?.requiresKey !== false;
    const isLocal = Boolean(provDef?.isLocal);
    const isReady = !requiresKey || Boolean(provSettings.apiKey?.trim());

    const dot = $('aiStatusDot');
    const label = $('aiActiveModelLabel');
    const modelId = provSettings.model || provDef?.defaultModel || 'openrouter/free';
    const shortModel =
      modelId === 'openrouter/free'
        ? 'Auto Free Router'
        : modelId.split(/[\\/]/).pop();
    const providerShortName = (provDef?.name || 'IA').split('(')[0].trim();

    let localHostSuffix = '';
    if (isLocal) {
      const ep = provSettings.customEndpoint || provDef?.endpoint || '';
      try {
        localHostSuffix = ` · ${new URL(ep).host}`;
      } catch {
        // ignora URL parcial
      }
    }

    if (dot) {
      dot.classList.toggle('ready', isReady);
      dot.title = isReady
        ? `${providerShortName} pronto (${modelId}${localHostSuffix})`
        : `Chave ${providerShortName} não configurada — clique em Configurar`;
    }
    if (label) {
      label.textContent = isReady
        ? `· ${providerShortName}${localHostSuffix} · ${shortModel}`
        : `· ${providerShortName} (Configure sua chave)`;
    }
  }

  /**
   * Exibe status inline do teste de conexão local no modal de IA.
   * @param {'ok'|'warn'|'err'|''} type
   * @param {string} message
   */
  setLocalProbeStatus(type = '', message = '') {
    const el = $('localProbeStatus');
    if (!el) return;
    el.className = 'probe-status';
    if (!message) {
      el.hidden = true;
      el.textContent = '';
      return;
    }
    if (type) el.classList.add(type);
    el.textContent = message;
    el.hidden = false;
  }

  /**
   * Popula o modal de configuração da IA de acordo com o provedor selecionado.
   * @param {string} [providerId]
   */
  populateAiConfigModal(providerId = this.store.aiSettings.activeProvider) {
    const providersMap = this.store.aiConfig?.providers || {};
    const provSelect = $('formAiProvider');

    if (!provSelect.options.length) {
      for (const [id, def] of Object.entries(providersMap)) {
        provSelect.append(new Option(def.name, id));
      }
    }
    provSelect.value = providersMap[providerId] ? providerId : 'openrouter';

    const provDef = this.store.getAiProviderDefinition(provSelect.value);
    const provSettings = this.store.getAiProviderSettings(provSelect.value);
    const requiresKey = provDef.requiresKey !== false;
    const allowOptionalKey = Boolean(provDef.allowOptionalKey);
    const isLocal = Boolean(provDef.isLocal);
    const keyEditable = requiresKey || allowOptionalKey;

    $('formAiKeyLabel').textContent = requiresKey
      ? `API Key — ${provDef.name.split('(')[0].trim()} *`
      : allowOptionalKey
        ? isLocal
          ? 'API Key (Opcional — use apenas se o servidor tiver --api-key)'
          : 'API Key (Opcional — funciona sem chave)'
        : 'API Key (Não necessária para este provedor)';
    $('formAiKey').placeholder = provDef.keyPlaceholder || 'sk-...';
    $('formAiKey').value = provSettings.apiKey || '';
    $('formAiKey').disabled = !keyEditable;
    $('clearAiKeyBtn').hidden = !keyEditable;
    $('formAiKeyHelp').textContent = provDef.keyHelp || '';

    $('refreshFreeModelsBtn').hidden =
      provDef.id !== 'openrouter' && provDef.id !== 'freeai' && !isLocal;
    $('refreshFreeModelsBtn').textContent = isLocal
      ? '⚡ Testar conexão & detectar modelos'
      : provDef.id === 'freeai'
        ? '↻ Atualizar modelos gratuitos (Free.ai)'
        : '↻ Atualizar lista :free da API';
    $('aiAdvancedRow').hidden = !isLocal;
    this.setLocalProbeStatus('', '');

    // Presets rápidos de servidores locais (llama.cpp, llamafile, LM Studio, Ollama)
    const presetsEl = $('aiLocalPresets');
    if (presetsEl) {
      presetsEl.replaceChildren();
      if (isLocal && Array.isArray(provDef.presets)) {
        for (const preset of provDef.presets) {
          const btn = make('button', 'btn small', preset.label);
          btn.type = 'button';
          btn.dataset.endpoint = preset.endpoint;
          presetsEl.append(btn);
        }
      }
    }

    const modelSelect = $('formAiModelSelect');
    const models = this.store.getAvailableAiModels(provDef.id);
    const savedModel = provSettings.model || provDef.defaultModel || '';

    modelSelect.replaceChildren();
    for (const m of models) {
      modelSelect.append(new Option(m.name, m.id));
    }

    if ([...modelSelect.options].some((o) => o.value === savedModel)) {
      modelSelect.value = savedModel;
      $('formAiCustomModel').value = '';
    } else if (savedModel) {
      if (modelSelect.options.length > 0) {
        modelSelect.selectedIndex = 0;
      }
      $('formAiCustomModel').value = savedModel;
    } else {
      $('formAiCustomModel').value = '';
    }

    $('formAiEndpoint').placeholder =
      provDef.endpoint || 'http://127.0.0.1:8081/v1';
    $('formAiEndpoint').value = provSettings.customEndpoint || '';
    if ($('formAiTimeout')) {
      $('formAiTimeout').value = String(
        provSettings.timeoutSec || provDef.defaultTimeoutSec || 120
      );
    }
  }

  /**
   * Cancela a requisição de IA em andamento via AbortController.
   */
  cancelActiveAiRequest() {
    if (this.aiAbortController) {
      this.aiAbortController.abort();
    }
  }

  /**
   * Abre o modal de configuração multi-provedor de IA.
   */
  openAiConfigModal() {
    this.populateAiConfigModal(this.store.aiSettings.activeProvider);
    this.openModal('aiModal');
  }

  /**
   * Executa o assistente de IA na bancada principal nos modos:
   * - `create`: cria do zero a partir das palavras-chave
   * - `refine`: enriquece o prompt positivo atual
   * - `translate`: traduz o prompt positivo atual de PT para EN
   * @param {'create'|'refine'|'translate'} mode
   */
  async handleAiWorkbenchAction(mode = 'create') {
    if (this.isGeneratingAi) return;

    const provDef = this.store.getAiProviderDefinition();
    const provSettings = this.store.getAiProviderSettings();
    const requiresKey = provDef?.requiresKey !== false;
    const apiKey = provSettings.apiKey?.trim();

    if (requiresKey && !apiKey) {
      this.toast(`Configure sua API Key para ${provDef?.name || 'IA'} primeiro`);
      this.openAiConfigModal();
      return;
    }

    const keywords = $('aiKeywords').value.trim();
    const currentPositive = $('positive').value.trim();
    const currentNegative = $('negative').value.trim();

    if (mode === 'create' && !keywords) {
      this.toast('Digite algumas palavras-chave para criar o prompt');
      $('aiKeywords').focus();
      return;
    }

    if ((mode === 'refine' || mode === 'translate') && !currentPositive && !keywords) {
      this.toast('Não há texto no prompt positivo para processar');
      $('positive').focus();
      return;
    }

    const btnMap = {
      create: $('aiGenerateBtn'),
      refine: $('aiRefineBtn'),
      translate: $('aiTranslateBtn')
    };
    const activeBtn = btnMap[mode] || $('aiGenerateBtn');
    const originalBtnText = activeBtn.textContent;

    this.isGeneratingAi = true;
    this.aiAbortController = new AbortController();
    $('aiGenerateBtn').disabled = true;
    $('aiRefineBtn').disabled = true;
    $('aiTranslateBtn').disabled = true;
    if ($('aiCancelBtn')) $('aiCancelBtn').hidden = false;
    activeBtn.textContent = '⏳ Processando…';

    try {
      const imageModel = this.store.getModelById($('modelSelect').value);
      const targetCategory =
        $('aiCategory').value !== 'Automática'
          ? $('aiCategory').value
          : mode !== 'create'
            ? $('categoryLabel').textContent
            : 'Automática';

      const result = await generatePromptFromKeywords({
        mode,
        keywords,
        currentPositive,
        currentNegative,
        category: targetCategory,
        imageModel,
        providerConfig: provDef,
        apiKey,
        llmModel: provSettings.model || provDef?.defaultModel,
        customEndpoint: provSettings.customEndpoint,
        timeoutSec: provSettings.timeoutSec,
        signal: this.aiAbortController.signal,
        defaultNegative: this.store.defaultNegative,
        onStatusUpdate: (statusMsg) => {
          this.toast(statusMsg);
        }
      });

      $('categoryLabel').textContent = result.category;
      $('promptTitle').textContent = result.title;
      $('promptDescription').textContent = result.description;
      $('positive').value = result.positive;
      $('negative').value = result.negative;

      this.store.setDraft(
        this.store.selectedPromptId,
        result.positive,
        result.negative,
        result.title,
        result.category,
        result.description
      );

      this.updateDirtyIndicator();
      this.updatePromptMetrics();
      const actionLabel =
        mode === 'refine'
          ? 'Prompt refinado'
          : mode === 'translate'
            ? 'Prompt traduzido'
            : 'Prompt criado';
      this.toast(
        `${actionLabel} com sucesso (${result.usedModel.split(/[\\/]/).pop()})`
      );
    } catch (err) {
      if (err?.isAborted) {
        this.toast('Geração cancelada');
      } else {
        this.toast(`Erro IA: ${err.message}`);
      }
    } finally {
      this.isGeneratingAi = false;
      this.aiAbortController = null;
      $('aiGenerateBtn').disabled = false;
      $('aiRefineBtn').disabled = false;
      $('aiTranslateBtn').disabled = false;
      if ($('aiCancelBtn')) $('aiCancelBtn').hidden = true;
      activeBtn.textContent = originalBtnText;
    }
  }

  /**
   * Gera os campos diretamente dentro do modal `Novo / Editar Prompt` (`#promptModal`).
   */
  async handleModalAiGenerate() {
    if (this.isGeneratingAi) return;

    const provDef = this.store.getAiProviderDefinition();
    const provSettings = this.store.getAiProviderSettings();
    const requiresKey = provDef?.requiresKey !== false;
    const apiKey = provSettings.apiKey?.trim();

    if (requiresKey && !apiKey) {
      this.toast(`Configure sua API Key para ${provDef?.name || 'IA'} primeiro`);
      this.openAiConfigModal();
      return;
    }

    const keywords = $('modalAiKeywords').value.trim();
    if (!keywords) {
      this.toast('Descreva a ideia ou digite palavras-chave no campo da IA');
      $('modalAiKeywords').focus();
      return;
    }

    const btn = $('modalAiGenerateBtn');
    const prevText = btn.textContent;
    this.isGeneratingAi = true;
    this.aiAbortController = new AbortController();
    btn.disabled = true;
    btn.textContent = '⏳ Gerando…';
    if ($('modalAiCancelBtn')) $('modalAiCancelBtn').hidden = false;

    try {
      const imageModel = this.store.getModelById($('modelSelect').value);
      const preferredCat = this.getFormCategoryValue() || 'Automática';

      const result = await generatePromptFromKeywords({
        mode: 'create',
        keywords,
        category: preferredCat,
        imageModel,
        providerConfig: provDef,
        apiKey,
        llmModel: provSettings.model || provDef?.defaultModel,
        customEndpoint: provSettings.customEndpoint,
        timeoutSec: provSettings.timeoutSec,
        signal: this.aiAbortController.signal,
        defaultNegative: this.store.defaultNegative,
        onStatusUpdate: (statusMsg) => {
          this.toast(statusMsg);
        }
      });

      $('formTitle').value = result.title;
      this.setFormCategoryValue(result.category);
      $('formDescription').value = result.description;
      $('formPositive').value = result.positive;
      $('formNegative').value = result.negative;

      this.toast(
        `Campos preenchidos (${result.usedModel.split(/[\\/]/).pop()})!`
      );
    } catch (err) {
      if (err?.isAborted) {
        this.toast('Geração cancelada');
      } else {
        this.toast(`Erro IA: ${err.message}`);
      }
    } finally {
      this.isGeneratingAi = false;
      this.aiAbortController = null;
      btn.disabled = false;
      btn.textContent = prevText;
      if ($('modalAiCancelBtn')) $('modalAiCancelBtn').hidden = true;
    }
  }

  /**
   * Sorteia um prompt aleatório diferente do atual (respeitando filtros ativos quando possível).
   */
  selectRandomPrompt() {
    const pool =
      this.filteredPromptIds.length > 1
        ? this.filteredPromptIds
        : this.store.getAllPrompts().map((p) => p.id);

    if (!pool.length) return;

    const candidates =
      pool.length > 1
        ? pool.filter((id) => id !== this.store.selectedPromptId)
        : pool;

    const randomId = candidates[Math.floor(Math.random() * candidates.length)];
    this.selectPrompt(randomId);

    const activeEl = $('promptList').querySelector(
      `.prompt-item[data-id="${CSS.escape(randomId)}"]`
    );
    activeEl?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }

  /**
   * Navega para o prompt anterior ou seguinte na lista filtrada (`Alt + ↑/↓`).
   * @param {number} direction -1 para anterior, +1 para próximo
   */
  navigateAdjacentPrompt(direction) {
    if (!this.filteredPromptIds.length) return;
    const currentIndex = this.filteredPromptIds.indexOf(
      this.store.selectedPromptId
    );
    const nextIndex =
      currentIndex === -1
        ? 0
        : (currentIndex + direction + this.filteredPromptIds.length) %
          this.filteredPromptIds.length;
    const targetId = this.filteredPromptIds[nextIndex];
    this.selectPrompt(targetId);

    const activeEl = $('promptList').querySelector(
      `.prompt-item[data-id="${CSS.escape(targetId)}"]`
    );
    activeEl?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }

  /**
   * Exporta os prompts, modelos e favoritos personalizados em arquivo JSON.
   */
  exportBackup() {
    const data = this.store.createBackupPayload();
    const blob = new Blob([JSON.stringify(data, null, 2)], {
      type: 'application/json'
    });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    const dateStamp = new Date().toISOString().slice(0, 10);

    link.href = url;
    link.download = `prompt-lab-backup-${dateStamp}.json`;
    document.body.append(link);
    link.click();
    link.remove();

    setTimeout(() => URL.revokeObjectURL(url), 500);
    this.toast('Backup JSON exportado');
  }

  /**
   * Importa um arquivo JSON de backup.
   * @param {File} file
   */
  async importBackup(file) {
    if (!file) return;
    try {
      if (file.size > 2 * 1024 * 1024) {
        throw new Error('Arquivo muito grande (limite 2 MB)');
      }
      const rawText = await file.text();
      const data = JSON.parse(rawText);
      const { addedPrompts } = this.store.importBackupData(data);

      this.renderCategories();
      this.renderModels();
      this.renderPromptList();
      this.selectPrompt(this.store.selectedPromptId);
      this.toast(`Importação concluída: ${addedPrompts} prompts`);
    } catch (err) {
      this.toast(`Erro na importação: ${err.message}`);
    }
  }

  /**
   * Registra todos os listeners da aplicação usando delegação de eventos e debounce.
   */
  bindEvents() {
    // Alternância de tema Claro / Escuro
    $('themeBtn').addEventListener('click', () => {
      const nextTheme = this.store.theme === 'dark' ? 'light' : 'dark';
      this.applyTheme(nextTheme);
      this.store.persist();
    });

    // Histórico de Testes Copiados
    $('historyBtn').addEventListener('click', () => this.openHistoryModal());
    $('clearHistoryBtn').addEventListener('click', async () => {
      const ok = await this.askConfirm(
        'Deseja limpar todo o histórico recente de testes copiados?',
        'Limpar histórico'
      );
      if (!ok) return;
      this.store.clearHistory();
      this.renderHistoryList();
      this.updateHistoryButtonCount();
      this.toast('Histórico limpo');
    });

    $('historyList').addEventListener('click', (e) => {
      const btn = e.target.closest('button[data-action]');
      if (!btn) return;
      const entry = this.store.testHistory.find((h) => h.id === btn.dataset.id);
      if (!entry) return;

      if (btn.dataset.action === 'copy') {
        this.copyText(this.buildFullTestText(entry));
      } else if (btn.dataset.action === 'restore') {
        if (entry.settings?.modelId) {
          const allModels = this.store.getAllModels();
          if (allModels.some((m) => m.id === entry.settings.modelId)) {
            $('modelSelect').value = entry.settings.modelId;
            this.loadActiveModel();
          }
        }
        if (entry.settings) {
          $('cfg').value = entry.settings.cfg;
          $('steps').value = entry.settings.steps;
          $('sampler').value = entry.settings.sampler;
          $('resolution').value = entry.settings.resolution;
          $('seed').value = entry.settings.seed;
          this.saveSessionParams();
        }
        if (entry.promptId) {
          this.selectPrompt(entry.promptId, { ignoreDraft: true });
        }
        $('positive').value = entry.positive;
        $('negative').value = entry.negative;
        this.store.setDraft(
          this.store.selectedPromptId,
          entry.positive,
          entry.negative
        );
        this.updateDirtyIndicator();
        this.updatePromptMetrics();
        this.closeModal('historyModal');
        this.toast('Teste restaurado na bancada');
      }
    });

    // Modal de confirmação customizado
    $('confirmOkBtn').addEventListener('click', () => this.resolveConfirm(true));
    $('confirmCancelBtn').addEventListener('click', () =>
      this.resolveConfirm(false)
    );

    // Delegação de eventos para os chips de categoria
    $('chips').addEventListener('click', (e) => {
      const chip = e.target.closest('.chip');
      if (!chip) return;
      const newCategory = chip.dataset.category;
      if (newCategory && newCategory !== this.activeCategory) {
        this.activeCategory = newCategory;
        this.updateActiveCategoryChip();
        this.renderPromptList();
      }
    });

    // Delegação de eventos para a lista de prompts
    $('promptList').addEventListener('click', (e) => {
      const item = e.target.closest('.prompt-item');
      if (!item || !item.dataset.id) return;
      this.selectPrompt(item.dataset.id);
    });

    // Busca com debounce (150ms) e filtros
    const debouncedSearch = debounce(() => this.renderPromptList(), 150);
    $('search').addEventListener('input', debouncedSearch);
    $('favoritesOnly').addEventListener('change', () => this.renderPromptList());
    $('sort').addEventListener('change', () => this.renderPromptList());
    $('clearFiltersBtn').addEventListener('click', () => this.clearAllFilters());

    // Monitoramento de edições temporárias nos campos de texto do prompt (com debounce para salvar rascunho)
    const debouncedDraftSave = debounce(() => {
      const currentDraft = this.store.getDraft(this.store.selectedPromptId);
      this.store.setDraft(
        this.store.selectedPromptId,
        $('positive').value,
        $('negative').value,
        currentDraft?.title,
        currentDraft?.category,
        currentDraft?.description
      );
    }, 250);

    const handlePromptTextChange = () => {
      this.updateDirtyIndicator();
      this.updatePromptMetrics();
      debouncedDraftSave();
    };

    $('positive').addEventListener('input', handlePromptTextChange);
    $('negative').addEventListener('input', handlePromptTextChange);

    // Assistente de IA na bancada (Criar, Refinar, Traduzir) e no Modal
    $('aiGenerateBtn').addEventListener('click', () =>
      this.handleAiWorkbenchAction('create')
    );
    $('aiRefineBtn').addEventListener('click', () =>
      this.handleAiWorkbenchAction('refine')
    );
    $('aiTranslateBtn').addEventListener('click', () =>
      this.handleAiWorkbenchAction('translate')
    );
    $('aiCancelBtn')?.addEventListener('click', () =>
      this.cancelActiveAiRequest()
    );
    $('aiKeywords').addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        this.handleAiWorkbenchAction('create');
      }
    });

    $('modalAiGenerateBtn').addEventListener('click', () =>
      this.handleModalAiGenerate()
    );
    $('modalAiCancelBtn')?.addEventListener('click', () =>
      this.cancelActiveAiRequest()
    );
    $('modalAiKeywords').addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        this.handleModalAiGenerate();
      }
    });

    $('aiConfigBtn').addEventListener('click', () => this.openAiConfigModal());
    $('aiInlineConfigBtn').addEventListener('click', () =>
      this.openAiConfigModal()
    );

    // Troca de provedor no modal (OpenRouter, Groq, Gemini, Pollinations, llama.cpp / llamafile, Ollama)
    $('formAiProvider').addEventListener('change', (e) => {
      this.populateAiConfigModal(e.target.value);
    });

    // Presets rápidos de Base URL local (llama.cpp :8081, llamafile :8080, LM Studio :1234, Ollama :11434)
    $('aiLocalPresets')?.addEventListener('click', (e) => {
      const btn = e.target.closest('button[data-endpoint]');
      if (!btn) return;
      $('formAiEndpoint').value = btn.dataset.endpoint;
      this.setLocalProbeStatus('', '');
      $('formAiEndpoint').focus();
    });

    // Quando o usuário seleciona um modelo na lista, limpa o campo manual
    $('formAiModelSelect').addEventListener('change', () => {
      $('formAiCustomModel').value = '';
    });

    $('refreshFreeModelsBtn').addEventListener('click', async () => {
      const btn = $('refreshFreeModelsBtn');
      const currentProv = $('formAiProvider').value || 'openrouter';
      const provDef = this.store.getAiProviderDefinition(currentProv);
      const isLocal = Boolean(provDef?.isLocal);
      const prevText = btn.textContent;
      btn.disabled = true;
      btn.textContent = isLocal ? '⏳ Testando…' : '⏳ Buscando…';

      try {
        if (isLocal) {
          const endpoint =
            $('formAiEndpoint').value.trim() ||
            provDef?.endpoint ||
            'http://127.0.0.1:8081/v1';
          const apiKey = $('formAiKey').value.trim();
          const probe = await probeLocalServer(endpoint, { apiKey });

          if (!probe.ok) {
            this.setLocalProbeStatus(
              probe.status === 'loading' ? 'warn' : 'err',
              probe.message
            );
            this.toast(probe.message);
            return;
          }

          // Persiste modelos descobertos por provedor (BUG-05)
          const currentSelectedModel =
            $('formAiCustomModel').value.trim() || $('formAiModelSelect').value;
          const nextModel = probe.models.some((m) => m.id === currentSelectedModel)
            ? currentSelectedModel
            : probe.models[0].id;

          this.store.saveAiProviderSettings({
            providerId: currentProv,
            cachedModels: probe.models,
            settings: {
              customEndpoint: probe.endpoints.baseUrl,
              model: nextModel
            }
          });

          const modelSelect = $('formAiModelSelect');
          modelSelect.replaceChildren();
          for (const m of probe.models) {
            modelSelect.append(new Option(m.name, m.id));
          }
          modelSelect.value = nextModel;
          $('formAiCustomModel').value = '';
          $('formAiEndpoint').value = probe.endpoints.baseUrl;

          this.setLocalProbeStatus(
            'ok',
            `✓ ${probe.message} · Endpoint: ${probe.endpoints.chatUrl}`
          );
          this.toast(probe.message);
        } else if (currentProv === 'freeai') {
          const apiKey = $('formAiKey').value.trim();
          const models = await fetchFreeAiModels(
            provDef?.modelsEndpoint,
            apiKey
          );
          this.store.saveAiProviderSettings({
            providerId: 'freeai',
            cachedModels: models
          });
          this.populateAiConfigModal('freeai');
          this.toast(`${models.length} modelos gratuitos carregados do Free.ai`);
        } else {
          const models = await fetchOpenRouterFreeModels(
            provDef?.modelsEndpoint
          );
          this.store.saveAiProviderSettings({ cachedFreeModels: models });
          this.populateAiConfigModal('openrouter');
          this.toast(
            `${models.length} modelos gratuitos carregados do OpenRouter`
          );
        }
      } catch (err) {
        if (isLocal) {
          this.setLocalProbeStatus('err', `✕ ${err.message}`);
        }
        this.toast(`Erro ao buscar modelos: ${err.message}`);
      } finally {
        btn.disabled = false;
        btn.textContent = prevText;
      }
    });

    $('aiForm').addEventListener('submit', (e) => {
      e.preventDefault();
      const providerId = $('formAiProvider').value || 'openrouter';
      const provDef = this.store.getAiProviderDefinition(providerId);
      const apiKey = $('formAiKey').value.trim();
      const customModel = $('formAiCustomModel').value.trim();
      const selectedModel =
        customModel ||
        $('formAiModelSelect').value ||
        provDef?.defaultModel ||
        'openrouter/free';
      const customEndpoint = $('formAiEndpoint').value.trim();
      const rawTimeout = Number($('formAiTimeout')?.value);
      const timeoutSec =
        Number.isFinite(rawTimeout) && rawTimeout >= 5
          ? Math.min(600, Math.round(rawTimeout))
          : provDef?.defaultTimeoutSec || (provDef?.isLocal ? 120 : 45);

      this.store.saveAiProviderSettings({
        activeProvider: providerId,
        providerId,
        settings: {
          apiKey,
          model: selectedModel,
          customEndpoint,
          timeoutSec
        }
      });
      this.updateAiStatusUI();
      this.closeModal('aiModal');
      this.toast(`Configuração de ${provDef?.name.split('(')[0].trim()} salva!`);
    });

    $('clearAiKeyBtn').addEventListener('click', () => {
      const providerId = $('formAiProvider').value || 'openrouter';
      const provDef = this.store.getAiProviderDefinition(providerId);
      $('formAiKey').value = '';
      this.store.saveAiProviderSettings({
        providerId,
        settings: { apiKey: '' }
      });
      this.updateAiStatusUI();
      this.toast(`Chave de ${provDef?.name.split('(')[0].trim()} removida`);
    });

    // Ações do prompt selecionado
    $('newBtn').addEventListener('click', () =>
      this.openPromptEditor(null, false, { fromCurrentWorkbench: false })
    );

    const openEditorWithCurrentState = () => {
      const current = this.store.getPromptById();
      const draft = this.store.getDraft(current.id);
      this.openPromptEditor(
        {
          ...current,
          title: draft?.title || current.title,
          category: draft?.category || current.category,
          description: draft?.description || current.description,
          positive: $('positive').value,
          negative: $('negative').value,
          _fromAi: Boolean(draft?.title)
        },
        !current.builtin && !draft?.title,
        { fromCurrentWorkbench: true }
      );
    };

    $('editBtn').addEventListener('click', openEditorWithCurrentState);
    $('saveText').addEventListener('click', openEditorWithCurrentState);

    $('favoriteBtn').addEventListener('click', () => {
      const current = this.store.getPromptById();
      const isFav = this.store.toggleFavorite(current.id);
      $('favoriteBtn').textContent = isFav ? '★ Favorito' : '☆ Favoritar';
      $('favoriteBtn').setAttribute('aria-pressed', String(isFav));
      this.updateFavoriteStarInList(current.id, isFav);
    });

    $('deleteBtn').addEventListener('click', async () => {
      const current = this.store.getPromptById();
      if (current.builtin) return;
      const ok = await this.askConfirm(
        `Deseja realmente excluir o prompt personalizado “${current.title}”?`,
        'Excluir prompt'
      );
      if (!ok) return;

      this.store.deleteCustomPrompt(current.id);
      this.renderCategories();
      this.renderPromptList();
      this.selectPrompt(this.store.selectedPromptId);
      this.toast('Prompt excluído');
    });

    $('randomBtn').addEventListener('click', () => this.selectRandomPrompt());
    $('resetText').addEventListener('click', () => {
      // BUG-02: só limpa o rascunho do prompt atual quando o modal foi aberto a partir da bancada atual
      if (
        this.openedPromptFromCurrent ||
        this.editingPromptId === this.store.selectedPromptId
      ) {
        this.store.clearDraft(this.store.selectedPromptId);
      }
      this.openedPromptFromCurrent = false;
      this.selectPrompt(this.store.selectedPromptId, { ignoreDraft: true });
      this.toast('Texto original restaurado');
    });

    // Botões de cópia
    $('copyPositive').addEventListener('click', () =>
      this.copyText($('positive').value)
    );
    $('copyNegative').addEventListener('click', () =>
      this.copyText($('negative').value)
    );
    $('copyAll').addEventListener('click', () => this.copyFullTestAndRecord());
    $('copyParams').addEventListener('click', () =>
      this.copyText(JSON.stringify(this.getCurrentSettings(), null, 2))
    );

    // Ações de Modelos e Parâmetros da Sessão
    $('modelSelect').addEventListener('change', () => this.loadActiveModel());
    $('resetParams').addEventListener('click', () => {
      this.loadActiveModel({ restoreSession: false });
      this.toast('Parâmetros do perfil restaurados');
    });
    $('modelsBtn').addEventListener('click', () => this.openModelEditor());

    const debouncedParamSave = debounce(() => this.saveSessionParams(), 200);
    ['seed', 'cfg', 'steps', 'sampler', 'resolution'].forEach((fieldId) => {
      $(fieldId).addEventListener('input', debouncedParamSave);
      $(fieldId).addEventListener('change', debouncedParamSave);
    });

    // Botões rápidos de Seed
    $('randomSeedBtn').addEventListener('click', () => {
      $('seed').value = Math.floor(100000 + Math.random() * 899999999);
      this.saveSessionParams();
      this.toast(`Nova Seed sorteada: ${$('seed').value}`);
    });
    $('resetSeedBtn').addEventListener('click', () => {
      $('seed').value = -1;
      this.saveSessionParams();
      this.toast('Seed definida para aleatória (−1)');
    });

    // Alterna campo livre de nova categoria no modal de Prompt
    $('formCategory').addEventListener('change', () => {
      const customInput = $('formCategoryCustom');
      const isNew = $('formCategory').value === '__new__';
      customInput.hidden = !isNew;
      customInput.required = isNew;
      if (isNew) {
        customInput.value = '';
        customInput.focus();
      }
    });

    // Submissão do formulário de Prompt
    $('promptForm').addEventListener('submit', (e) => {
      e.preventDefault();
      const id =
        this.editingPromptId ||
        `mine-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;

      const title = $('formTitle').value.trim();
      const category = this.getFormCategoryValue();
      const description = $('formDescription').value.trim();
      const positive = $('formPositive').value.trim();
      const negative = $('formNegative').value.trim();

      if (!title || !category || !positive) {
        this.toast('Preencha título, categoria e prompt positivo');
        if (!category && $('formCategory').value === '__new__') {
          $('formCategoryCustom').focus();
        }
        return;
      }

      // BUG-02: só limpa o rascunho do prompt atual quando o modal foi aberto a partir da bancada atual
      if (
        this.openedPromptFromCurrent ||
        this.editingPromptId === this.store.selectedPromptId
      ) {
        this.store.clearDraft(this.store.selectedPromptId);
      }
      this.openedPromptFromCurrent = false;

      this.store.saveCustomPrompt({
        id,
        title,
        category,
        description,
        positive,
        negative
      });

      this.closeModal('promptModal');
      this.renderCategories();
      this.renderPromptList();
      this.selectPrompt(id);
      this.toast('Prompt salvo no navegador');
    });

    // Submissão do formulário de Modelo
    $('modelForm').addEventListener('submit', (e) => {
      e.preventDefault();
      const id =
        this.editingModelId ||
        `custom-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`;

      const name = $('formModelName').value.trim();
      if (!name) {
        this.toast('Informe o nome do modelo');
        return;
      }

      const modelData = {
        id,
        name,
        cfg: Number($('formModelCfg').value),
        steps: Number($('formModelSteps').value),
        sampler: $('formModelSampler').value.trim() || 'Euler',
        res: $('formModelRes').value,
        negative: $('formModelNegative').value === 'true',
        note: $('formModelNote').value.trim()
      };

      this.store.saveCustomModel(modelData);
      this.closeModal('modelsModal');
      this.renderModels();
      this.toast('Perfil salvo no navegador');
    });

    $('deleteModelBtn').addEventListener('click', async () => {
      if (!this.editingModelId) return;
      const ok = await this.askConfirm(
        'Deseja excluir este perfil de modelo personalizado?',
        'Excluir perfil de modelo'
      );
      if (!ok) return;

      this.store.deleteCustomModel(this.editingModelId);
      this.editingModelId = null;
      this.closeModal('modelsModal');
      this.renderModels();
      this.toast('Perfil excluído');
    });

    // Fechamento de modais e atalhos globais de teclado
    document.querySelectorAll('[data-close]').forEach((btn) => {
      btn.addEventListener('click', () => this.closeModal(btn.dataset.close));
    });

    document.querySelectorAll('.modal-backdrop').forEach((backdrop) => {
      backdrop.addEventListener('click', (e) => {
        if (e.target === backdrop) {
          if (backdrop.id === 'confirmModal') {
            this.resolveConfirm(false);
          } else {
            this.closeModal(backdrop.id);
          }
        }
      });
    });

    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        if ($('confirmModal').classList.contains('open')) {
          this.resolveConfirm(false);
          return;
        }
        this.closeModal('promptModal');
        this.closeModal('modelsModal');
        this.closeModal('aiModal');
        this.closeModal('historyModal');
        return;
      }

      const isModalOpen = Boolean(
        document.querySelector('.modal-backdrop.open')
      );
      if (isModalOpen) return;

      // Ctrl + Enter -> Copia teste completo e registra no histórico
      if (e.ctrlKey && !e.shiftKey && e.key === 'Enter') {
        e.preventDefault();
        this.copyFullTestAndRecord();
        return;
      }

      // Ctrl + Shift + C -> Copia apenas prompt positivo
      if (e.ctrlKey && e.shiftKey && e.key.toLowerCase() === 'c') {
        e.preventDefault();
        this.copyText($('positive').value);
        return;
      }

      // Ctrl + K ou '/' (fora de campos de texto) -> Foca no campo de busca
      const isTypingField = ['INPUT', 'TEXTAREA', 'SELECT'].includes(
        document.activeElement?.tagName
      );
      if (
        (e.ctrlKey && !e.shiftKey && e.key.toLowerCase() === 'k') ||
        (!isTypingField && !e.ctrlKey && !e.altKey && !e.metaKey && e.key === '/')
      ) {
        e.preventDefault();
        $('search').focus();
        $('search').select();
        return;
      }

      // Alt + Seta Cima / Baixo -> Navega entre prompts filtrados
      if (e.altKey && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
        e.preventDefault();
        this.navigateAdjacentPrompt(e.key === 'ArrowDown' ? 1 : -1);
      }
    });

    // Exportação e Importação JSON
    $('exportBtn').addEventListener('click', () => this.exportBackup());
    $('importBtn').addEventListener('click', () => $('fileInput').click());
    $('fileInput').addEventListener('change', async (e) => {
      const file = e.target.files?.[0];
      if (!file) return;
      await this.importBackup(file);
      e.target.value = '';
    });
  }
}

/**
 * Inicialização da aplicação ao carregar o DOM.
 */
async function bootstrap() {
  try {
    const staticData = await loadStaticData();
    const store = new AppStore(staticData);
    const app = new PromptLabApp(store);
    app.init();
  } catch (err) {
    console.error(err);
    const toastEl = document.getElementById('toast');
    if (toastEl) {
      toastEl.textContent =
        'Erro ao carregar dados iniciais. Certifique-se de abrir via servidor HTTP.';
      toastEl.classList.add('show');
    }
  }
}

bootstrap();
