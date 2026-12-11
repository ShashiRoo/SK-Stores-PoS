(function () {
  'use strict';

  const UNITS = ['pcs', 'pack', 'box', 'kg', 'g', 'bottle', 'bag'];

  const state = {
    activeTab: 'sell',
    products: [],
    brands: [],
    shops: [],
    sales: [],
    payments: [],
    settings: {},
    selectedShopId: null, // null = Walk-in / Cash Sale
    cart: {}, // productId -> qty
    sellSearch: '',
    sellCategory: 'all',
    sellBrand: '',
    stockSearch: '',
    stockFilter: 'all',
    stockCategory: 'all',
    stockBrand: '',
    shopsSearch: '',
    shopsFilter: 'all',
    billRange: 'today',
    billDate: getLocalDateString(new Date()),
    toastTimer: null,
    tabHistory: [],
    lastExitAttempt: 0,
    allowExitNow: false,
    needsGuardPush: true,
    cloudBackupTimer: null,
    cloudSyncInFlight: false
  };

  function $(id) {
    return document.getElementById(id);
  }

  function esc(str) {
    return String(str === null || str === undefined ? '' : str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function formatRs(amount) {
    const num = Number(amount) || 0;
    return 'Rs. ' + num.toLocaleString('en-US', {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2
    });
  }

  function formatQty(qty) {
    const n = POSDB.roundQty(Number(qty) || 0);
    return Number.isInteger(n) ? String(n) : String(n);
  }

  function getLocalDateString(d) {
    const yr = d.getFullYear();
    const mo = String(d.getMonth() + 1).padStart(2, '0');
    const dy = String(d.getDate()).padStart(2, '0');
    return `${yr}-${mo}-${dy}`;
  }

  function formatDateTime(ts) {
    const d = new Date(ts);
    return d.toLocaleDateString('en-GB', {
      day: '2-digit',
      month: 'short',
      year: 'numeric'
    }) + ' ' + d.toLocaleTimeString('en-US', {
      hour: '2-digit',
      minute: '2-digit'
    });
  }

  function showToast(msg) {
    const el = $('toast');
    el.textContent = msg;
    el.classList.remove('hidden');
    if (state.toastTimer) clearTimeout(state.toastTimer);
    state.toastTimer = setTimeout(() => {
      el.classList.add('hidden');
    }, 2600);
  }

  function pushUserHistoryState(tag) {
    try {
      const hash = tag ? '#' + tag : '#pos';
      history.pushState({ posGuard: true, tag: tag || 'pos', ts: Date.now() }, '', hash);
      state.needsGuardPush = false;
    } catch (_) {}
  }

  function ensureBackGuard() {
    try {
      if (!history.state || !history.state.posGuard) {
        history.pushState({ posGuard: true, ts: Date.now() }, '', '#pos');
        state.needsGuardPush = false;
      }
    } catch (_) {}
  }

  function initBackNavigationGuard() {
    try {
      history.replaceState({ posBase: true }, '', '#sell');
    } catch (_) {}

    const armOnGesture = () => {
      if (state.needsGuardPush) {
        pushUserHistoryState(state.activeTab || 'pos');
      }
    };
    window.addEventListener('pointerdown', armOnGesture, { passive: true });
    window.addEventListener('keydown', armOnGesture, { passive: true });

    window.addEventListener('popstate', () => {
      if (state.allowExitNow) {
        state.allowExitNow = false;
        return;
      }

      state.needsGuardPush = true;

      // 1. If a modal/bottom-sheet is open, close it instead of exiting
      const backdrop = $('modal-backdrop');
      if (backdrop && !backdrop.classList.contains('hidden')) {
        closeModal();
        state.lastExitAttempt = 0;
        ensureBackGuard();
        return;
      }

      // 2. If on Stock, Shops, Bills, or Data tab, go back to previous tab / Sell tab
      if (state.activeTab !== 'sell') {
        const prevTab = state.tabHistory.pop() || 'sell';
        switchTab(prevTab, true);
        state.lastExitAttempt = 0;
        ensureBackGuard();
        return;
      }

      // 3. On Sell tab: require double-back within 2.2s to exit the app
      const now = Date.now();
      if (now - state.lastExitAttempt < 2200) {
        state.allowExitNow = true;
        setTimeout(() => { state.allowExitNow = false; }, 500);
        history.back();
        return;
      }

      state.lastExitAttempt = now;
      ensureBackGuard();
      showToast('Press back again to exit');
    });
  }

  function openModal(title, html) {
    pushUserHistoryState('modal');
    $('modal-title').textContent = title;
    $('modal-body').innerHTML = html;
    $('modal-backdrop').classList.remove('hidden');
  }

  function closeModal() {
    $('modal-backdrop').classList.add('hidden');
    $('modal-body').innerHTML = '';
  }

  function downloadFile(filename, content, mimeType) {
    const blob = new Blob([content], { type: mimeType });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  async function refreshData() {
    const [products, brands, shops, sales, payments, settings] = await Promise.all([
      POSDB.getAll('products'),
      POSDB.getBrands(),
      POSDB.getAll('shops'),
      POSDB.getAll('sales'),
      POSDB.getAll('payments'),
      POSDB.getSettings()
    ]);

    state.products = products.sort((a, b) => a.name.localeCompare(b.name));
    state.brands = (brands || []).slice().sort((a, b) => a.localeCompare(b));
    state.shops = shops.sort((a, b) => a.name.localeCompare(b.name));
    state.sales = sales.sort((a, b) => b.createdAt - a.createdAt);
    state.payments = payments.sort((a, b) => b.createdAt - a.createdAt);
    state.settings = settings;

    if (state.selectedShopId && !state.shops.some((s) => s.id === state.selectedShopId)) {
      state.selectedShopId = null;
    }

    // Prune deleted products or cap cart qty to current stock
    Object.keys(state.cart).forEach((pid) => {
      const prod = state.products.find((p) => p.id === pid);
      if (!prod || prod.stock <= 0) {
        delete state.cart[pid];
      } else if (state.cart[pid] > prod.stock) {
        state.cart[pid] = prod.stock;
      }
    });

    renderAll();
  }

  function renderHeader() {
    const s = state.settings;
    $('header-title').textContent = s.businessName || 'SK Stores';
  }

  function renderAll() {
    renderHeader();
    renderSell();
    renderStock();
    renderShops();
    renderBills();
    renderSettingsForm();
  }

  function switchTab(tab, fromBack) {
    if (!fromBack && tab !== state.activeTab) {
      if (tab === 'sell') {
        state.tabHistory = [];
      } else {
        state.tabHistory = state.tabHistory.filter((t) => t !== state.activeTab && t !== tab);
        state.tabHistory.push(state.activeTab);
      }
      pushUserHistoryState(tab);
    } else if (tab === 'sell') {
      state.tabHistory = [];
    }
    state.lastExitAttempt = 0;
    state.activeTab = tab;
    document.querySelectorAll('.tab-view').forEach((v) => {
      v.classList.toggle('active', v.id === 'view-' + tab);
    });
    document.querySelectorAll('.nav-btn').forEach((b) => {
      b.classList.toggle('active', b.dataset.tab === tab);
    });
    updateFloatingCartBar();
  }

  /* ===================== TAB 1: SELL ===================== */
  function getCartSummary() {
    let count = 0;
    let total = 0;
    const items = [];
    for (const pid of Object.keys(state.cart)) {
      const qty = POSDB.roundQty(state.cart[pid]);
      if (qty <= 0) continue;
      const prod = state.products.find((p) => p.id === pid);
      if (!prod) continue;
      const lineTotal = POSDB.roundMoney(prod.price * qty);
      count += 1;
      total = POSDB.roundMoney(total + lineTotal);
      items.push({
        productId: prod.id,
        name: prod.name,
        unit: prod.unit,
        price: prod.price,
        qty,
        stock: prod.stock,
        lineTotal
      });
    }
    return { count, total, items };
  }

  function updateFloatingCartBar() {
    const bar = $('floating-cart-bar');
    if (state.activeTab !== 'sell') {
      bar.classList.add('hidden');
      return;
    }
    const { count, total } = getCartSummary();
    if (count === 0) {
      bar.classList.add('hidden');
      return;
    }
    $('cart-bar-count').textContent = count === 1 ? '1 item in bill' : `${count} items in bill`;
    $('cart-bar-total').textContent = formatRs(total);
    bar.classList.remove('hidden');
  }

  function getUniqueCategories() {
    const set = new Set();
    state.products.forEach((p) => {
      if (p.category && p.category.trim()) set.add(p.category.trim());
    });
    return Array.from(set).sort((a, b) => a.localeCompare(b));
  }

  function getUniqueBrands(categoryFilter) {
    const set = new Set();
    if (!categoryFilter || categoryFilter === 'all') {
      state.brands.forEach((b) => {
        if (b && b.trim()) set.add(b.trim());
      });
    }
    state.products.forEach((p) => {
      if (categoryFilter && categoryFilter !== 'all' && (p.category || '').trim() !== categoryFilter) {
        return;
      }
      if (p.brand && p.brand.trim()) set.add(p.brand.trim());
    });
    return Array.from(set).sort((a, b) => a.localeCompare(b));
  }

  function renderCategoryAndBrandControls(pillsId, selectId, activeCat, activeBrand) {
    const categories = getUniqueCategories();
    const resolvedCat = activeCat !== 'all' && !categories.includes(activeCat) ? 'all' : activeCat;
    const brands = getUniqueBrands(resolvedCat);
    const resolvedBrand = activeBrand && !brands.includes(activeBrand) ? '' : activeBrand;

    const pillsEl = $(pillsId);
    if (pillsEl) {
      const catHtml = [`<button type="button" class="cat-pill ${resolvedCat === 'all' ? 'active' : ''}" data-cat="all">All</button>`];
      categories.forEach((cat) => {
        catHtml.push(`<button type="button" class="cat-pill ${resolvedCat === cat ? 'active' : ''}" data-cat="${esc(cat)}">${esc(cat)}</button>`);
      });
      pillsEl.innerHTML = catHtml.join('');
    }

    const selectEl = $(selectId);
    if (selectEl) {
      selectEl.innerHTML = [
        '<option value="">All Brands</option>',
        ...brands.map((b) => `<option value="${esc(b)}" ${resolvedBrand === b ? 'selected' : ''}>${esc(b)}</option>`)
      ].join('');
    }

    return { category: resolvedCat, brand: resolvedBrand };
  }

  function renderItemTags(p) {
    if (!p.brand && !p.category) return '';
    return `
      <div class="item-tags">
        ${p.brand ? `<span class="tag-pill tag-brand">${esc(p.brand)}</span>` : ''}
        ${p.category ? `<span class="tag-pill">${esc(p.category)}</span>` : ''}
      </div>
    `;
  }

  function renderSell() {
    const selectedShop = state.shops.find((s) => s.id === state.selectedShopId);
    $('selected-shop-name').textContent = selectedShop ? selectedShop.name : 'Walk-in / Cash Sale';
    const dueEl = $('selected-shop-due');
    if (selectedShop && selectedShop.dueBalance > 0) {
      dueEl.textContent = 'Due ' + formatRs(selectedShop.dueBalance);
      dueEl.className = 'badge badge-danger';
    } else if (selectedShop) {
      dueEl.textContent = selectedShop.area || 'Settled';
      dueEl.className = 'badge badge-success';
    } else {
      dueEl.className = 'badge badge-neutral hidden';
    }

    const resolved = renderCategoryAndBrandControls(
      'sell-category-pills',
      'sell-brand-filter',
      state.sellCategory,
      state.sellBrand
    );
    state.sellCategory = resolved.category;
    state.sellBrand = resolved.brand;

    const q = state.sellSearch.trim().toLowerCase();
    const list = state.products.filter((p) => {
      if (state.sellCategory !== 'all' && (p.category || '').trim() !== state.sellCategory) return false;
      if (state.sellBrand && (p.brand || '').trim() !== state.sellBrand) return false;
      if (!q) return true;
      return (
        p.name.toLowerCase().includes(q) ||
        (p.sku && p.sku.toLowerCase().includes(q)) ||
        (p.category && p.category.toLowerCase().includes(q)) ||
        (p.brand && p.brand.toLowerCase().includes(q))
      );
    });

    const container = $('sell-product-list');
    if (list.length === 0) {
      container.innerHTML = `
        <div class="empty-state">
          <p>${state.products.length === 0 ? 'No items in inventory yet. Add items in the Stock tab.' : 'No matching items found.'}</p>
        </div>`;
      updateFloatingCartBar();
      return;
    }

    container.innerHTML = list.map((p) => {
      const qty = state.cart[p.id] || 0;
      const out = p.stock <= 0;
      const low = !out && p.stock <= p.lowStock;
      const stockBadgeClass = out ? 'badge-danger' : low ? 'badge-warning' : 'badge-success';
      const stockLabel = out ? 'Out of stock' : `${formatQty(p.stock)} ${esc(p.unit)}`;

      return `
        <div class="sell-item-card ${qty > 0 ? 'in-cart' : ''} ${out ? 'out-of-stock' : ''}">
          ${p.image ? `<button type="button" class="item-thumb-btn" data-zoom-img="${esc(p.id)}" aria-label="Zoom ${esc(p.name)}"><img src="${p.image}" alt="${esc(p.name)}"></button>` : ''}
          <div class="sell-item-info" data-sell-tap="${esc(p.id)}">
            ${renderItemTags(p)}
            <div class="item-name">${esc(p.name)}</div>
            <div class="item-meta">
              <span class="price-text">${formatRs(p.price)}</span>
              <span class="text-muted">/ ${esc(p.unit)}</span>
              <span class="badge ${stockBadgeClass}">${stockLabel}</span>
            </div>
          </div>
          <div class="stepper">
            ${qty > 0 ? `
              <button type="button" class="step-btn" data-qty-dec="${esc(p.id)}" aria-label="Decrease quantity">&minus;</button>
              <button type="button" class="qty-badge" data-qty-edit="${esc(p.id)}" aria-label="Edit quantity">${formatQty(qty)}</button>
            ` : ''}
            <button type="button" class="step-btn add-btn" data-qty-inc="${esc(p.id)}" ${out ? 'disabled' : ''} aria-label="Add quantity">+</button>
          </div>
        </div>
      `;
    }).join('');

    updateFloatingCartBar();
  }

  function setCartQty(productId, nextQty) {
    const prod = state.products.find((p) => p.id === productId);
    if (!prod) return;
    const qty = POSDB.roundQty(nextQty);
    if (qty <= 0) {
      delete state.cart[productId];
    } else if (qty > prod.stock) {
      state.cart[productId] = prod.stock;
      showToast(`Only ${formatQty(prod.stock)} ${prod.unit} in stock`);
    } else {
      state.cart[productId] = qty;
    }
    renderSell();
  }

  function openShopPickerModal(onPicked) {
    const renderList = (query) => {
      const q = (query || '').trim().toLowerCase();
      const filtered = state.shops.filter((s) =>
        !q ||
        s.name.toLowerCase().includes(q) ||
        (s.area && s.area.toLowerCase().includes(q)) ||
        (s.phone && s.phone.toLowerCase().includes(q))
      );
      return `
        <button type="button" class="entity-card clickable btn-full" style="text-align:left;margin-bottom:8px" data-pick-shop-id="">
          <div class="entity-top">
            <div>
              <div class="entity-title">Walk-in / Cash Sale</div>
              <div class="entity-sub">No shop account (full payment only)</div>
            </div>
            ${!state.selectedShopId ? '<span class="badge badge-primary">Selected</span>' : ''}
          </div>
        </button>
        ${filtered.map((s) => `
          <button type="button" class="entity-card clickable btn-full" style="text-align:left;margin-bottom:8px" data-pick-shop-id="${esc(s.id)}">
            <div class="entity-top">
              <div>
                <div class="entity-title">${esc(s.name)}</div>
                <div class="entity-sub">${esc([s.area, s.phone].filter(Boolean).join(' • ') || 'No area/phone')}</div>
              </div>
              <span class="badge ${s.dueBalance > 0 ? 'badge-danger' : 'badge-success'}">
                ${s.dueBalance > 0 ? 'Due ' + formatRs(s.dueBalance) : 'Settled'}
              </span>
            </div>
          </button>
        `).join('')}
        ${filtered.length === 0 ? '<p class="text-muted" style="text-align:center">No matching shops.</p>' : ''}
      `;
    };

    openModal('Select Shop', `
      <div class="toolbar-row">
        <div class="search-box">
          <span class="search-icon" aria-hidden="true"><svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/></svg></span>
          <input type="search" id="picker-shop-search" placeholder="Search shop..." autocomplete="off">
        </div>
        <button type="button" id="picker-new-shop" class="btn btn-primary btn-compact">+ New Shop</button>
      </div>
      <div id="picker-shop-results">${renderList('')}</div>
    `);

    const bindClicks = () => {
      document.querySelectorAll('[data-pick-shop-id]').forEach((btn) => {
        btn.addEventListener('click', () => {
          state.selectedShopId = btn.dataset.pickShopId || null;
          closeModal();
          renderSell();
          if (typeof onPicked === 'function') onPicked();
        });
      });
    };
    bindClicks();

    $('picker-shop-search').addEventListener('input', (e) => {
      $('picker-shop-results').innerHTML = renderList(e.target.value);
      bindClicks();
    });

    $('picker-new-shop').addEventListener('click', () => {
      openShopFormModal(null, (createdShop) => {
        state.selectedShopId = createdShop.id;
        renderSell();
        if (typeof onPicked === 'function') onPicked();
      });
    });
  }

  function openCheckoutModal() {
    const summary = getCartSummary();
    if (summary.count === 0) return;

    let payMode = 'Cash';
    let discount = 0;
    let customPaid = summary.total;

    const renderBody = () => {
      const shop = state.shops.find((s) => s.id === state.selectedShopId);
      const cartNow = getCartSummary();
      const validDiscount = POSDB.roundMoney(Math.max(0, Math.min(cartNow.total, discount)));
      const grandTotal = POSDB.roundMoney(Math.max(0, cartNow.total - validDiscount));

      let paidAmount = grandTotal;
      if (payMode === 'Credit') paidAmount = 0;
      else if (payMode === 'Partial') paidAmount = POSDB.roundMoney(Math.max(0, Math.min(grandTotal, customPaid)));

      const dueAmount = POSDB.roundMoney(Math.max(0, grandTotal - paidAmount));

      openModal('Checkout', `
        <div class="form-stack">
          <button type="button" id="chk-change-shop" class="shop-selector-pill">
            <div class="shop-pill-left">
              <span class="shop-pill-label">Shop / Customer</span>
              <span class="shop-pill-value">${esc(shop ? shop.name : 'Walk-in / Cash Sale')}</span>
            </div>
            <div class="shop-pill-right">
              ${shop && shop.dueBalance > 0 ? `<span class="badge badge-danger">Old Due ${formatRs(shop.dueBalance)}</span>` : ''}
              <span class="link-btn">Change</span>
            </div>
          </button>

          <div class="checkout-items">
            ${cartNow.items.map((item) => `
              <div class="checkout-item-row">
                <div style="min-width:0;flex:1">
                  <div style="font-weight:700">${esc(item.name)}</div>
                  <div class="text-muted" style="font-size:12px">${formatQty(item.qty)} ${esc(item.unit)} &times; ${formatRs(item.price)}</div>
                </div>
                <div style="display:flex;align-items:center;gap:8px">
                  <strong class="tabular">${formatRs(item.lineTotal)}</strong>
                  <button type="button" class="icon-btn-sm text-danger" data-chk-remove="${esc(item.productId)}" aria-label="Remove">&times;</button>
                </div>
              </div>
            `).join('')}
          </div>

          <label class="field">
            <span>Discount (Rs.)</span>
            <input type="number" id="chk-discount" min="0" step="any" value="${validDiscount || ''}" placeholder="0">
          </label>

          <div class="field">
            <span>Payment Method</span>
            <div class="pay-mode-grid">
              <button type="button" class="pay-mode-btn ${payMode === 'Cash' ? 'active' : ''}" data-pay-mode="Cash">Cash</button>
              <button type="button" class="pay-mode-btn ${payMode === 'Bank' ? 'active' : ''}" data-pay-mode="Bank">Bank</button>
              <button type="button" class="pay-mode-btn ${payMode === 'Credit' ? 'active' : ''}" data-pay-mode="Credit">Credit</button>
              <button type="button" class="pay-mode-btn ${payMode === 'Partial' ? 'active' : ''}" data-pay-mode="Partial">Partial</button>
            </div>
          </div>

          ${payMode === 'Partial' ? `
            <label class="field">
              <span>Paid Now (Rs.)</span>
              <input type="number" id="chk-paid-now" min="0" max="${grandTotal}" step="any" value="${paidAmount}" placeholder="Enter paid amount">
            </label>
          ` : ''}

          <label class="field">
            <span>Delivery Note (optional)</span>
            <input type="text" id="chk-note" placeholder="e.g. Delivered to counter">
          </label>

          <div class="summary-box">
            <div class="summary-line"><span>Subtotal</span><span class="tabular">${formatRs(cartNow.total)}</span></div>
            ${validDiscount > 0 ? `<div class="summary-line text-success"><span>Discount</span><span class="tabular">- ${formatRs(validDiscount)}</span></div>` : ''}
            <div class="summary-line total"><span>Total Bill</span><span class="tabular">${formatRs(grandTotal)}</span></div>
            <div class="summary-line"><span>Paid Now</span><span class="tabular text-success">${formatRs(paidAmount)}</span></div>
            <div class="summary-line ${dueAmount > 0 ? 'text-danger' : ''}">
              <span>Balance Due (Credit)</span>
              <strong id="chk-due-display" class="tabular">${formatRs(dueAmount)}</strong>
            </div>
          </div>

          ${dueAmount > 0 && !shop ? `
            <div class="demo-banner" style="margin:0">
              <span>Select a Shop above to save Credit / Due balance.</span>
              <button type="button" id="chk-pick-shop-inline" class="link-btn">Pick Shop</button>
            </div>
          ` : ''}

          <button type="button" id="btn-complete-sale" class="btn btn-primary btn-full">
            Complete Sale &amp; View Receipt
          </button>
        </div>
      `);

      $('chk-change-shop').addEventListener('click', () => {
        openShopPickerModal(() => openCheckoutModalWithState());
      });

      const inlinePick = $('chk-pick-shop-inline');
      if (inlinePick) {
        inlinePick.addEventListener('click', () => {
          openShopPickerModal(() => openCheckoutModalWithState());
        });
      }

      document.querySelectorAll('[data-chk-remove]').forEach((btn) => {
        btn.addEventListener('click', () => {
          delete state.cart[btn.dataset.chkRemove];
          renderSell();
          if (getCartSummary().count === 0) {
            closeModal();
          } else {
            renderBody();
          }
        });
      });

      const recalcSummary = () => {
        const currentCart = getCartSummary();
        const d = POSDB.roundMoney(Math.max(0, Math.min(currentCart.total, discount)));
        const t = POSDB.roundMoney(Math.max(0, currentCart.total - d));
        let p = t;
        if (payMode === 'Credit') p = 0;
        else if (payMode === 'Partial') p = POSDB.roundMoney(Math.max(0, Math.min(t, customPaid)));
        const due = POSDB.roundMoney(Math.max(0, t - p));
        return { total: t, discount: d, paid: p, due };
      };

      $('chk-discount').addEventListener('input', (e) => {
        discount = Number(e.target.value) || 0;
        const r = recalcSummary();
        const boxes = document.querySelectorAll('.summary-box .summary-line');
        if (boxes.length) renderBodyKeepFocus('chk-discount', e.target.value);
      });

      const paidInput = $('chk-paid-now');
      if (paidInput) {
        paidInput.addEventListener('input', (e) => {
          customPaid = Number(e.target.value) || 0;
          const r = recalcSummary();
          $('chk-due-display').textContent = formatRs(r.due);
        });
      }

      document.querySelectorAll('[data-pay-mode]').forEach((btn) => {
        btn.addEventListener('click', () => {
          payMode = btn.dataset.payMode;
          if (payMode === 'Partial') {
            const currentCart = getCartSummary();
            const d = POSDB.roundMoney(Math.max(0, Math.min(currentCart.total, discount)));
            customPaid = POSDB.roundMoney(Math.max(0, (currentCart.total - d) / 2));
          }
          renderBody();
        });
      });

      $('btn-complete-sale').addEventListener('click', async () => {
        const currentCart = getCartSummary();
        if (currentCart.count === 0) return;

        const r = recalcSummary();
        if (r.due > 0 && !state.selectedShopId) {
          showToast('Please select a Shop for Credit / Due sales');
          return;
        }

        try {
          const sale = await POSDB.createSale({
            shopId: state.selectedShopId,
            items: currentCart.items,
            discount: r.discount,
            paidAmount: r.paid,
            paymentMethod: payMode,
            note: $('chk-note').value
          });
          state.cart = {};
          await refreshData();
          scheduleAutoCloudBackup();
          showToast(`Saved ${sale.receiptNo}`);
          openReceiptModal('sale', sale.id);
        } catch (err) {
          showToast(err.message || 'Could not complete sale');
        }
      });
    };

    const renderBodyKeepFocus = (inputId, rawVal) => {
      renderBody();
      const el = $(inputId);
      if (el) {
        el.value = rawVal;
        el.focus();
      }
    };

    const openCheckoutModalWithState = () => renderBody();

    renderBody();
  }

  /* ===================== TAB 2: STOCK ===================== */
  function renderStock() {
    const total = state.products.length;
    const outCount = state.products.filter((p) => p.stock <= 0).length;
    const lowCount = state.products.filter((p) => p.stock > 0 && p.stock <= p.lowStock).length;

    $('kpi-total-items').textContent = String(total);
    $('kpi-low-stock').textContent = String(lowCount);
    $('kpi-out-stock').textContent = String(outCount);

    document.querySelectorAll('[data-stock-filter]').forEach((chip) => {
      chip.classList.toggle('active', chip.dataset.stockFilter === state.stockFilter);
    });

    const resolved = renderCategoryAndBrandControls(
      'stock-category-pills',
      'stock-brand-filter',
      state.stockCategory,
      state.stockBrand
    );
    state.stockCategory = resolved.category;
    state.stockBrand = resolved.brand;

    const q = state.stockSearch.trim().toLowerCase();
    const filtered = state.products.filter((p) => {
      if (state.stockFilter === 'low' && !(p.stock > 0 && p.stock <= p.lowStock)) return false;
      if (state.stockFilter === 'out' && p.stock > 0) return false;
      if (state.stockCategory !== 'all' && (p.category || '').trim() !== state.stockCategory) return false;
      if (state.stockBrand && (p.brand || '').trim() !== state.stockBrand) return false;
      if (!q) return true;
      return (
        p.name.toLowerCase().includes(q) ||
        (p.sku && p.sku.toLowerCase().includes(q)) ||
        (p.category && p.category.toLowerCase().includes(q)) ||
        (p.brand && p.brand.toLowerCase().includes(q))
      );
    });

    const container = $('stock-list');
    if (filtered.length === 0) {
      container.innerHTML = `<div class="empty-state"><p>No items match this filter.</p></div>`;
      return;
    }

    container.innerHTML = filtered.map((p) => {
      const out = p.stock <= 0;
      const low = !out && p.stock <= p.lowStock;
      const badgeClass = out ? 'badge-danger' : low ? 'badge-warning' : 'badge-success';
      const statusText = out ? 'Out of Stock' : low ? 'Low Stock' : 'In Stock';

      return `
        <div class="entity-card">
          <div class="entity-top">
            <div class="stock-info-row">
              ${p.image ? `<button type="button" class="item-thumb-btn" data-zoom-img="${esc(p.id)}" aria-label="Zoom ${esc(p.name)}"><img src="${p.image}" alt="${esc(p.name)}"></button>` : ''}
              <div style="min-width:0">
                ${renderItemTags(p)}
                <h3 class="entity-title">${esc(p.name)}</h3>
                <div class="entity-sub">
                  <strong class="price-text">${formatRs(p.price)}</strong> / ${esc(p.unit)}
                  ${p.sku ? ` &bull; SKU: ${esc(p.sku)}` : ''}
                </div>
              </div>
            </div>
            <span class="badge ${badgeClass}">${formatQty(p.stock)} ${esc(p.unit)} (${statusText})</span>
          </div>
          <div class="entity-actions">
            <span class="text-muted" style="font-size:12px">Alert at &le; ${formatQty(p.lowStock)} ${esc(p.unit)}</span>
            <div class="action-group">
              <button type="button" class="btn btn-outline btn-sm" data-restock-id="${esc(p.id)}">+ Restock</button>
              <button type="button" class="btn btn-outline btn-sm" data-edit-product-id="${esc(p.id)}">Edit</button>
            </div>
          </div>
        </div>
      `;
    }).join('');
  }

  function openBrandsModal() {
    const renderChips = () => {
      if (state.brands.length === 0) {
        return '<span class="text-muted" style="font-size:12.5px">No brands added yet.</span>';
      }
      return state.brands.map((b) => {
        const count = state.products.filter((p) => (p.brand || '').trim().toLowerCase() === b.toLowerCase()).length;
        return `
          <span class="brand-manage-chip">
            <span>${esc(b)}</span>
            <span class="brand-chip-count">${count}</span>
            <button type="button" class="brand-remove-btn" data-remove-brand="${esc(b)}" aria-label="Remove brand ${esc(b)}">&times;</button>
          </span>
        `;
      }).join('');
    };

    openModal('Brands', `
      <div class="form-stack">
        <form id="modal-brand-form" class="brand-add-row">
          <input type="text" id="modal-new-brand" placeholder="Brand name" autocomplete="off">
          <button type="submit" class="btn btn-primary btn-compact">+ Add</button>
        </form>
        <div id="modal-brands-list" class="brands-chip-list">${renderChips()}</div>
      </div>
    `);

    $('modal-brand-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const input = $('modal-new-brand');
      const val = input.value.trim();
      if (!val) {
        showToast('Enter a brand name');
        return;
      }
      try {
        await POSDB.addBrand(val);
        await refreshData();
        scheduleAutoCloudBackup();
        showToast(`Brand "${val}" added`);
        openBrandsModal();
      } catch (err) {
        showToast(err.message || 'Could not add brand');
      }
    });

    $('modal-brands-list').addEventListener('click', async (e) => {
      const btn = e.target.closest('[data-remove-brand]');
      if (!btn) return;
      const brandName = btn.dataset.removeBrand;
      const usedCount = state.products.filter((p) => (p.brand || '').trim().toLowerCase() === brandName.toLowerCase()).length;
      const msg = usedCount > 0
        ? `Remove brand "${brandName}"? It will also be cleared from ${usedCount} item${usedCount === 1 ? '' : 's'}.`
        : `Remove brand "${brandName}"?`;
      if (!confirm(msg)) return;
      await POSDB.removeBrand(brandName);
      await refreshData();
      scheduleAutoCloudBackup();
      showToast(`Brand "${brandName}" removed`);
      openBrandsModal();
    });
  }

  function compressImageFile(file, maxSize = 480, quality = 0.82) {
    return new Promise((resolve, reject) => {
      const url = URL.createObjectURL(file);
      const img = new Image();
      img.onload = () => {
        try {
          const scale = Math.min(maxSize / img.width, maxSize / img.height, 1);
          const w = Math.max(1, Math.round(img.width * scale));
          const h = Math.max(1, Math.round(img.height * scale));
          const canvas = document.createElement('canvas');
          canvas.width = w;
          canvas.height = h;
          const ctx = canvas.getContext('2d');
          ctx.fillStyle = '#FFFFFF';
          ctx.fillRect(0, 0, w, h);
          ctx.drawImage(img, 0, 0, w, h);
          const dataUrl = canvas.toDataURL('image/jpeg', quality);
          URL.revokeObjectURL(url);
          resolve(dataUrl);
        } catch (err) {
          URL.revokeObjectURL(url);
          reject(err);
        }
      };
      img.onerror = () => {
        URL.revokeObjectURL(url);
        reject(new Error('Could not read selected image.'));
      };
      img.src = url;
    });
  }

  function openImageZoomModal(productId) {
    const prod = state.products.find((p) => p.id === productId);
    if (!prod || !prod.image) return;
    openModal(prod.name, `
      <div class="form-stack">
        <div class="zoom-image-wrap">
          <img src="${prod.image}" alt="${esc(prod.name)}">
        </div>
        <div class="summary-box">
          <div class="summary-line">
            <span>${esc([prod.brand, prod.category].filter(Boolean).join(' • ') || 'Item')}</span>
            <strong>${formatRs(prod.price)} / ${esc(prod.unit)}</strong>
          </div>
          <div class="summary-line">
            <span>Stock Available</span>
            <strong>${formatQty(prod.stock)} ${esc(prod.unit)}</strong>
          </div>
        </div>
      </div>
    `);
  }

  function openProductFormModal(productId) {
    const prod = productId ? state.products.find((p) => p.id === productId) : null;
    const categories = getUniqueCategories();
    const brandSet = new Set(state.brands);
    if (prod && prod.brand && prod.brand.trim()) brandSet.add(prod.brand.trim());
    const brands = Array.from(brandSet).sort((a, b) => a.localeCompare(b));
    let currentImage = prod && prod.image ? prod.image : '';

    openModal(prod ? 'Edit Item' : 'Add New Item', `
      <form id="product-form" class="form-stack">
        <div class="prd-photo-row">
          <div id="prd-image-preview" class="prd-photo-preview">
            ${currentImage ? `<img src="${currentImage}" alt="Item photo">` : 'No Photo'}
          </div>
          <div style="display:flex;flex-direction:column;gap:6px;flex:1">
            <span style="font-size:13px;font-weight:600">Item Photo (optional)</span>
            <div class="action-group">
              <label class="btn btn-outline btn-sm file-btn">
                Choose / Take Photo
                <input type="file" id="prd-image-input" accept="image/*" hidden>
              </label>
              <button type="button" id="btn-remove-image" class="btn btn-danger-outline btn-sm ${currentImage ? '' : 'hidden'}">Remove</button>
            </div>
          </div>
        </div>
        <label class="field">
          <span>Item Name *</span>
          <input type="text" id="prd-name" required value="${esc(prod ? prod.name : '')}" placeholder="e.g. Cream Cracker 190g">
        </label>
        <div class="form-row-2">
          <label class="field">
            <span>Category</span>
            <input type="text" id="prd-category" list="dl-categories" value="${esc(prod ? prod.category : '')}" placeholder="e.g. Biscuits">
            <datalist id="dl-categories">
              ${categories.map((c) => `<option value="${esc(c)}">`).join('')}
            </datalist>
          </label>
          <div class="field">
            <div class="field-label-row">
              <label for="prd-brand">Brand</label>
              <button type="button" id="btn-quick-brand" class="link-btn" style="padding:2px 8px;font-size:11px">+ New</button>
            </div>
            <select id="prd-brand">
              <option value="">&mdash; Select Brand &mdash;</option>
              ${brands.map((b) => `<option value="${esc(b)}" ${prod && prod.brand === b ? 'selected' : ''}>${esc(b)}</option>`).join('')}
            </select>
          </div>
        </div>
        <div class="form-row-2">
          <label class="field">
            <span>Selling Price (Rs.) *</span>
            <input type="number" id="prd-price" required min="0" step="any" value="${prod ? prod.price : ''}" placeholder="0.00">
          </label>
          <label class="field">
            <span>Unit</span>
            <select id="prd-unit">
              ${UNITS.map((u) => `<option value="${u}" ${(prod ? prod.unit : 'pcs') === u ? 'selected' : ''}>${u}</option>`).join('')}
            </select>
          </label>
        </div>
        <div class="form-row-2">
          <label class="field">
            <span>Current Stock *</span>
            <input type="number" id="prd-stock" required min="0" step="any" value="${prod ? prod.stock : 0}">
          </label>
          <label class="field">
            <span>Low Stock Alert</span>
            <input type="number" id="prd-low" min="0" step="any" value="${prod ? prod.lowStock : 5}">
          </label>
        </div>
        <label class="field">
          <span>Code / SKU (optional)</span>
          <input type="text" id="prd-sku" value="${esc(prod ? prod.sku : '')}" placeholder="e.g. CC-190">
        </label>
        <button type="submit" class="btn btn-primary btn-full">${prod ? 'Save Changes' : 'Add Item'}</button>
        ${prod ? `<button type="button" id="btn-delete-product" class="btn btn-danger-outline btn-full">Delete Item</button>` : ''}
      </form>
    `);

    $('btn-quick-brand').addEventListener('click', async () => {
      const entered = prompt('Enter new brand name:');
      if (!entered || !entered.trim()) return;
      try {
        const clean = entered.trim();
        const updatedBrands = await POSDB.addBrand(clean);
        state.brands = updatedBrands;
        const select = $('prd-brand');
        const matched = updatedBrands.find((b) => b.toLowerCase() === clean.toLowerCase()) || clean;
        select.innerHTML = [
          '<option value="">&mdash; Select Brand &mdash;</option>',
          ...updatedBrands.map((b) => `<option value="${esc(b)}" ${b === matched ? 'selected' : ''}>${esc(b)}</option>`)
        ].join('');
        select.value = matched;
        renderStock();
        renderSell();
        showToast(`Brand "${matched}" added`);
      } catch (err) {
        showToast(err.message || 'Could not add brand');
      }
    });

    $('prd-image-input').addEventListener('change', async (e) => {
      const file = e.target.files[0];
      e.target.value = '';
      if (!file) return;
      try {
        currentImage = await compressImageFile(file);
        $('prd-image-preview').innerHTML = `<img src="${currentImage}" alt="Item photo">`;
        $('btn-remove-image').classList.remove('hidden');
      } catch (err) {
        showToast(err.message || 'Could not load photo');
      }
    });

    $('btn-remove-image').addEventListener('click', () => {
      currentImage = '';
      $('prd-image-preview').textContent = 'No Photo';
      $('btn-remove-image').classList.add('hidden');
    });

    $('product-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      await POSDB.saveProduct({
        id: prod ? prod.id : undefined,
        name: $('prd-name').value,
        category: $('prd-category').value,
        brand: $('prd-brand').value,
        price: $('prd-price').value,
        unit: $('prd-unit').value,
        stock: $('prd-stock').value,
        lowStock: $('prd-low').value,
        sku: $('prd-sku').value,
        image: currentImage
      });
      closeModal();
      await refreshData();
      scheduleAutoCloudBackup();
      showToast(prod ? 'Item updated' : 'Item added');
    });

    if (prod) {
      $('btn-delete-product').addEventListener('click', async () => {
        if (!confirm(`Delete "${prod.name}" from inventory?`)) return;
        await POSDB.deleteProduct(prod.id);
        closeModal();
        await refreshData();
        showToast('Item deleted');
      });
    }
  }

  function openRestockModal(productId) {
    const prod = state.products.find((p) => p.id === productId);
    if (!prod) return;
    let mode = 'add';

    openModal(`Update Stock — ${prod.name}`, `
      <form id="restock-form" class="form-stack">
        <div class="summary-box">
          <div class="summary-line">
            <span>Current Stock</span>
            <strong>${formatQty(prod.stock)} ${esc(prod.unit)}</strong>
          </div>
        </div>
        <div class="segmented-control" style="width:100%">
          <button type="button" class="seg-btn active" style="flex:1" data-restock-mode="add">Add Stock (+)</button>
          <button type="button" class="seg-btn" style="flex:1" data-restock-mode="set">Set Exact Count</button>
        </div>
        <label class="field">
          <span id="restock-label">Quantity to Add (${esc(prod.unit)})</span>
          <input type="number" id="restock-val" required min="0" step="any" placeholder="Enter quantity" autofocus>
        </label>
        <button type="submit" class="btn btn-primary btn-full">Update Stock</button>
      </form>
    `);

    document.querySelectorAll('[data-restock-mode]').forEach((btn) => {
      btn.addEventListener('click', () => {
        mode = btn.dataset.restockMode;
        document.querySelectorAll('[data-restock-mode]').forEach((b) =>
          b.classList.toggle('active', b === btn)
        );
        $('restock-label').textContent =
          mode === 'add' ? `Quantity to Add (${prod.unit})` : `New Total Stock (${prod.unit})`;
      });
    });

    $('restock-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      await POSDB.adjustStock(prod.id, $('restock-val').value, mode);
      closeModal();
      await refreshData();
      scheduleAutoCloudBackup();
      showToast('Stock updated');
    });
  }

  /* ===================== TAB 3: SHOPS ===================== */
  function renderShops() {
    const totalDue = state.shops.reduce((acc, s) => POSDB.roundMoney(acc + (s.dueBalance || 0)), 0);
    $('total-receivable').textContent = formatRs(totalDue);

    document.querySelectorAll('[data-shop-filter]').forEach((b) => {
      b.classList.toggle('active', b.dataset.shopFilter === state.shopsFilter);
    });

    const q = state.shopsSearch.trim().toLowerCase();
    const filtered = state.shops.filter((s) => {
      if (state.shopsFilter === 'due' && !(s.dueBalance > 0)) return false;
      if (!q) return true;
      return (
        s.name.toLowerCase().includes(q) ||
        (s.area && s.area.toLowerCase().includes(q)) ||
        (s.phone && s.phone.toLowerCase().includes(q))
      );
    });

    const container = $('shops-list');
    if (filtered.length === 0) {
      container.innerHTML = `<div class="empty-state"><p>No shops found.</p></div>`;
      return;
    }

    container.innerHTML = filtered.map((s) => `
      <div class="entity-card clickable" data-open-shop-id="${esc(s.id)}">
        <div class="entity-top">
          <div>
            <h3 class="entity-title">${esc(s.name)}</h3>
            <div class="entity-sub">${esc([s.area, s.phone].filter(Boolean).join(' • ') || 'No contact info')}</div>
          </div>
          <span class="badge ${s.dueBalance > 0 ? 'badge-danger' : 'badge-success'}">
            ${s.dueBalance > 0 ? 'Due ' + formatRs(s.dueBalance) : 'Settled'}
          </span>
        </div>
        <div class="entity-actions">
          <button type="button" class="btn btn-outline btn-sm" data-sell-for-shop="${esc(s.id)}">New Bill</button>
          <div class="action-group">
            ${s.dueBalance > 0 ? `<button type="button" class="btn btn-primary btn-sm" data-collect-shop="${esc(s.id)}">Collect Due</button>` : ''}
            <button type="button" class="btn btn-outline btn-sm" data-edit-shop="${esc(s.id)}">Edit</button>
          </div>
        </div>
      </div>
    `).join('');
  }

  function openShopFormModal(shopId, onSaved) {
    const shop = shopId ? state.shops.find((s) => s.id === shopId) : null;
    openModal(shop ? 'Edit Shop' : 'Add New Shop', `
      <form id="shop-form" class="form-stack">
        <label class="field">
          <span>Shop Name *</span>
          <input type="text" id="shp-name" required value="${esc(shop ? shop.name : '')}" placeholder="e.g. Lanka Super Mart">
        </label>
        <div class="form-row-2">
          <label class="field">
            <span>Phone</span>
            <input type="tel" id="shp-phone" value="${esc(shop ? shop.phone : '')}" placeholder="077 000 0000">
          </label>
          <label class="field">
            <span>Area / Route</span>
            <input type="text" id="shp-area" value="${esc(shop ? shop.area : '')}" placeholder="e.g. Maharagama">
          </label>
        </div>
        ${!shop ? `
          <label class="field">
            <span>Opening Credit Due (Rs.)</span>
            <input type="number" id="shp-due" min="0" step="any" value="0">
          </label>
        ` : ''}
        <button type="submit" class="btn btn-primary btn-full">${shop ? 'Save Shop' : 'Add Shop'}</button>
        ${shop ? `<button type="button" id="btn-delete-shop" class="btn btn-danger-outline btn-full">Delete Shop</button>` : ''}
      </form>
    `);

    $('shop-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const saved = await POSDB.saveShop({
        id: shop ? shop.id : undefined,
        name: $('shp-name').value,
        phone: $('shp-phone').value,
        area: $('shp-area').value,
        dueBalance: shop ? shop.dueBalance : $('shp-due').value
      });
      closeModal();
      await refreshData();
      scheduleAutoCloudBackup();
      showToast(shop ? 'Shop updated' : 'Shop added');
      if (typeof onSaved === 'function') onSaved(saved);
    });

    if (shop) {
      $('btn-delete-shop').addEventListener('click', async () => {
        if (!confirm(`Delete shop "${shop.name}"? Past bills will keep the shop name.`)) return;
        await POSDB.deleteShop(shop.id);
        closeModal();
        await refreshData();
        showToast('Shop deleted');
      });
    }
  }

  function openShopLedgerModal(shopId) {
    const shop = state.shops.find((s) => s.id === shopId);
    if (!shop) return;

    const shopSales = state.sales
      .filter((s) => s.shopId === shop.id)
      .map((s) => ({ kind: 'sale', ts: s.createdAt, data: s }));
    const shopPays = state.payments
      .filter((p) => p.shopId === shop.id)
      .map((p) => ({ kind: 'payment', ts: p.createdAt, data: p }));
    const timeline = shopSales.concat(shopPays).sort((a, b) => b.ts - a.ts);

    openModal(shop.name, `
      <div class="form-stack">
        <div class="receivable-card" style="margin-bottom:0">
          <div>
            <span class="receivable-label">${esc([shop.area, shop.phone].filter(Boolean).join(' • ') || 'Shop Account')}</span>
            <div class="receivable-amount ${shop.dueBalance > 0 ? '' : 'text-success'}">${formatRs(shop.dueBalance)}</div>
          </div>
          ${shop.phone ? `<a href="tel:${esc(shop.phone)}" class="btn btn-outline btn-sm">Call</a>` : ''}
        </div>

        <div class="btn-grid-2">
          <button type="button" id="ledger-new-sale" class="btn btn-outline">New Bill</button>
          <button type="button" id="ledger-collect" class="btn btn-primary" ${shop.dueBalance <= 0 ? 'disabled' : ''}>Collect Payment</button>
        </div>

        <h3 style="margin:6px 0 0;font-size:14px">History (${timeline.length})</h3>
        ${timeline.length === 0 ? '<div class="empty-state">No bills or payments recorded yet.</div>' : `
          <div class="card-stack">
            ${timeline.map((entry) => {
              if (entry.kind === 'sale') {
                const b = entry.data;
                return `
                  <div class="entity-card clickable" data-view-receipt="sale:${esc(b.id)}">
                    <div class="entity-top">
                      <div>
                        <div class="entity-title">${esc(b.receiptNo)} ${b.status === 'voided' ? '<span class="badge badge-danger">VOIDED</span>' : ''}</div>
                        <div class="entity-sub">${esc(formatDateTime(b.createdAt))} &bull; ${esc(b.paymentMethod)}</div>
                      </div>
                      <div style="text-align:right">
                        <strong class="tabular">${formatRs(b.total)}</strong>
                        ${b.dueAmount > 0 ? `<div class="text-danger" style="font-size:12px">Due ${formatRs(b.dueAmount)}</div>` : ''}
                      </div>
                    </div>
                  </div>
                `;
              }
              const p = entry.data;
              return `
                <div class="entity-card clickable" data-view-receipt="payment:${esc(p.id)}">
                  <div class="entity-top">
                    <div>
                      <div class="entity-title">${esc(p.receiptNo)} (Due Payment)</div>
                      <div class="entity-sub">${esc(formatDateTime(p.createdAt))} &bull; ${esc(p.method)}</div>
                    </div>
                    <strong class="tabular text-success">- ${formatRs(p.amount)}</strong>
                  </div>
                </div>
              `;
            }).join('')}
          </div>
        `}
      </div>
    `);

    $('ledger-new-sale').addEventListener('click', () => {
      state.selectedShopId = shop.id;
      closeModal();
      switchTab('sell');
      renderSell();
    });

    $('ledger-collect').addEventListener('click', () => {
      openCollectPaymentModal(shop.id);
    });

    document.querySelectorAll('[data-view-receipt]').forEach((el) => {
      el.addEventListener('click', () => {
        const [kind, id] = el.dataset.viewReceipt.split(':');
        openReceiptModal(kind, id);
      });
    });
  }

  function openCollectPaymentModal(shopId) {
    const shop = state.shops.find((s) => s.id === shopId);
    if (!shop) return;

    openModal(`Collect Due — ${shop.name}`, `
      <form id="collect-form" class="form-stack">
        <div class="summary-box">
          <div class="summary-line">
            <span>Current Due Balance</span>
            <strong class="text-danger tabular">${formatRs(shop.dueBalance)}</strong>
          </div>
        </div>
        <label class="field">
          <span>Amount Received (Rs.) *</span>
          <input type="number" id="col-amount" required min="0.01" max="${shop.dueBalance}" step="any" value="${shop.dueBalance}">
        </label>
        <label class="field">
          <span>Method</span>
          <select id="col-method">
            <option value="Cash">Cash</option>
            <option value="Bank">Bank Transfer</option>
          </select>
        </label>
        <label class="field">
          <span>Note (optional)</span>
          <input type="text" id="col-note" placeholder="e.g. Paid at shop">
        </label>
        <button type="submit" class="btn btn-primary btn-full">Save Payment &amp; View Receipt</button>
      </form>
    `);

    $('collect-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      try {
        const payment = await POSDB.recordShopPayment({
          shopId: shop.id,
          amount: $('col-amount').value,
          method: $('col-method').value,
          note: $('col-note').value
        });
        await refreshData();
        scheduleAutoCloudBackup();
        showToast(`Payment ${payment.receiptNo} saved`);
        openReceiptModal('payment', payment.id);
      } catch (err) {
        showToast(err.message || 'Could not save payment');
      }
    });
  }

  /* ===================== TAB 4: BILLS & RECEIPTS ===================== */
  function renderBills() {
    document.querySelectorAll('[data-bill-range]').forEach((b) => {
      b.classList.toggle('active', b.dataset.billRange === state.billRange);
    });
    $('bills-date-input').classList.toggle('hidden', state.billRange !== 'date');
    $('bills-date-input').value = state.billDate;

    const targetDate = state.billRange === 'today' ? getLocalDateString(new Date()) : state.billDate;
    const matchDate = (ts) => {
      if (state.billRange === 'all') return true;
      return getLocalDateString(new Date(ts)) === targetDate;
    };

    const sales = state.sales.filter((s) => matchDate(s.createdAt));
    const payments = state.payments.filter((p) => matchDate(p.createdAt));

    const completedSales = sales.filter((s) => s.status !== 'voided');
    const totalSalesAmt = completedSales.reduce((acc, s) => POSDB.roundMoney(acc + s.total), 0);
    const salesPaidAmt = completedSales.reduce((acc, s) => POSDB.roundMoney(acc + s.paidAmount), 0);
    const dueCollectedAmt = payments.reduce((acc, p) => POSDB.roundMoney(acc + p.amount), 0);
    const newDueAmt = completedSales.reduce((acc, s) => POSDB.roundMoney(acc + s.dueAmount), 0);

    $('bills-kpi-sales').textContent = formatRs(totalSalesAmt);
    $('bills-kpi-collected').textContent = formatRs(POSDB.roundMoney(salesPaidAmt + dueCollectedAmt));
    $('bills-kpi-due').textContent = formatRs(newDueAmt);

    const combined = sales
      .map((s) => ({ kind: 'sale', ts: s.createdAt, data: s }))
      .concat(payments.map((p) => ({ kind: 'payment', ts: p.createdAt, data: p })))
      .sort((a, b) => b.ts - a.ts);

    const container = $('bills-list');
    if (combined.length === 0) {
      container.innerHTML = `<div class="empty-state"><p>No bills or payments for this period.</p></div>`;
      return;
    }

    container.innerHTML = combined.map((entry) => {
      if (entry.kind === 'sale') {
        const b = entry.data;
        const itemCount = (b.items || []).length;
        return `
          <div class="entity-card clickable" data-open-receipt="sale:${esc(b.id)}">
            <div class="entity-top">
              <div>
                <div class="entity-title">
                  ${esc(b.receiptNo)} &bull; ${esc(b.shopName)}
                  ${b.status === 'voided' ? '<span class="badge badge-danger">VOIDED</span>' : ''}
                </div>
                <div class="entity-sub">${esc(formatDateTime(b.createdAt))} &bull; ${itemCount} item${itemCount === 1 ? '' : 's'} &bull; ${esc(b.paymentMethod)}</div>
              </div>
              <div style="text-align:right">
                <strong class="tabular">${formatRs(b.total)}</strong>
                ${b.dueAmount > 0 && b.status !== 'voided' ? `<div class="text-danger" style="font-size:12px">Due ${formatRs(b.dueAmount)}</div>` : ''}
              </div>
            </div>
          </div>
        `;
      }
      const p = entry.data;
      return `
        <div class="entity-card clickable" data-open-receipt="payment:${esc(p.id)}">
          <div class="entity-top">
            <div>
              <div class="entity-title">${esc(p.receiptNo)} &bull; ${esc(p.shopName)}</div>
              <div class="entity-sub">${esc(formatDateTime(p.createdAt))} &bull; Credit Collection (${esc(p.method)})</div>
            </div>
            <strong class="tabular text-success">${formatRs(p.amount)}</strong>
          </div>
        </div>
      `;
    }).join('');
  }

  function buildReceiptHTML(kind, record) {
    const s = state.settings;
    const widthClass = s.receiptWidth === '58mm' ? 'width-58mm' : 'width-80mm';
    const bizName = (s.businessName || 'SK Stores').trim();
    const showTextTitle = bizName.toLowerCase() !== 'sk stores';

    if (kind === 'payment') {
      return `
        <div class="receipt-paper ${widthClass} receipt-doc">
          <div class="receipt-center">
            <div class="receipt-logo-wrap">
              <img src="./logo.png" alt="${esc(bizName)}" class="receipt-logo">
            </div>
            ${showTextTitle ? `<div class="receipt-title">${esc(bizName)}</div>` : ''}
            ${s.businessAddress ? `<div>${esc(s.businessAddress)}</div>` : ''}
            ${s.businessPhone ? `<div>Tel: ${esc(s.businessPhone)}</div>` : ''}
            <div><strong>PAYMENT RECEIPT</strong></div>
          </div>
          <hr class="receipt-hr">
          <div class="receipt-row"><span>Receipt:</span><span>${esc(record.receiptNo)}</span></div>
          <div class="receipt-row"><span>Date:</span><span>${esc(formatDateTime(record.createdAt))}</span></div>
          <div class="receipt-row"><span>Shop:</span><span>${esc(record.shopName)}</span></div>
          <div class="receipt-row"><span>Method:</span><span>${esc(record.method)}</span></div>
          <hr class="receipt-hr">
          <div class="receipt-row"><span>Previous Due:</span><span>${formatRs(record.previousDue)}</span></div>
          <div class="receipt-row"><strong>Paid Amount:</strong><strong>${formatRs(record.amount)}</strong></div>
          <div class="receipt-row"><strong>Remaining Due:</strong><strong>${formatRs(record.newDue)}</strong></div>
          ${record.note ? `<hr class="receipt-hr"><div>Note: ${esc(record.note)}</div>` : ''}
          <hr class="receipt-hr">
          <div class="receipt-center">${esc(s.receiptFooter || 'Thank you!')}</div>
        </div>
      `;
    }

    return `
      <div class="receipt-paper ${widthClass} receipt-doc">
        <div class="receipt-center">
          <div class="receipt-logo-wrap">
            <img src="./logo.png" alt="${esc(bizName)}" class="receipt-logo">
          </div>
          ${showTextTitle ? `<div class="receipt-title">${esc(bizName)}</div>` : ''}
          ${s.businessAddress ? `<div>${esc(s.businessAddress)}</div>` : ''}
          ${s.businessPhone ? `<div>Tel: ${esc(s.businessPhone)}</div>` : ''}
          <div><strong>SALES RECEIPT</strong></div>
        </div>
        ${record.status === 'voided' ? '<div class="receipt-void-stamp">VOIDED BILL</div>' : ''}
        <hr class="receipt-hr">
        <div class="receipt-row"><span>Bill No:</span><span>${esc(record.receiptNo)}</span></div>
        <div class="receipt-row"><span>Date:</span><span>${esc(formatDateTime(record.createdAt))}</span></div>
        <div class="receipt-row"><span>Shop:</span><span>${esc(record.shopName)}</span></div>
        <hr class="receipt-hr">
        ${(record.items || []).map((item) => `
          <div style="margin-bottom:4px">
            <div class="receipt-item-name">${esc(item.name)}</div>
            <div class="receipt-row">
              <span>${formatQty(item.qty)} ${esc(item.unit)} x ${formatRs(item.price)}</span>
              <span>${formatRs(item.lineTotal)}</span>
            </div>
          </div>
        `).join('')}
        <hr class="receipt-hr">
        <div class="receipt-row"><span>Subtotal:</span><span>${formatRs(record.subtotal)}</span></div>
        ${record.discount > 0 ? `<div class="receipt-row"><span>Discount:</span><span>-${formatRs(record.discount)}</span></div>` : ''}
        <div class="receipt-row"><strong>TOTAL:</strong><strong>${formatRs(record.total)}</strong></div>
        <div class="receipt-row"><span>Paid (${esc(record.paymentMethod)}):</span><span>${formatRs(record.paidAmount)}</span></div>
        ${record.dueAmount > 0 ? `<div class="receipt-row"><strong>Bill Due:</strong><strong>${formatRs(record.dueAmount)}</strong></div>` : ''}
        ${record.shopId ? `<div class="receipt-row"><span>Shop Total Due:</span><span>${formatRs(record.newShopDue)}</span></div>` : ''}
        ${record.note ? `<hr class="receipt-hr"><div>Note: ${esc(record.note)}</div>` : ''}
        <hr class="receipt-hr">
        <div class="receipt-center">${esc(s.receiptFooter || 'Thank you!')}</div>
      </div>
    `;
  }

  function buildReceiptText(kind, record) {
    const s = state.settings;
    const lines = [
      `*${s.businessName || 'SK Stores'}*`,
      s.businessPhone ? `Tel: ${s.businessPhone}` : '',
      '------------------------'
    ].filter(Boolean);

    if (kind === 'payment') {
      lines.push(
        `Payment Receipt: ${record.receiptNo}`,
        `Date: ${formatDateTime(record.createdAt)}`,
        `Shop: ${record.shopName}`,
        `Method: ${record.method}`,
        `Previous Due: ${formatRs(record.previousDue)}`,
        `*Paid: ${formatRs(record.amount)}*`,
        `*Remaining Due: ${formatRs(record.newDue)}*`,
        s.receiptFooter || ''
      );
      return lines.filter(Boolean).join('\n');
    }

    lines.push(
      `Bill: ${record.receiptNo}${record.status === 'voided' ? ' (VOIDED)' : ''}`,
      `Date: ${formatDateTime(record.createdAt)}`,
      `Shop: ${record.shopName}`,
      '------------------------'
    );
    (record.items || []).forEach((it) => {
      lines.push(`${it.name}: ${formatQty(it.qty)} ${it.unit} x ${formatRs(it.price)} = ${formatRs(it.lineTotal)}`);
    });
    lines.push(
      '------------------------',
      `Subtotal: ${formatRs(record.subtotal)}`,
      record.discount > 0 ? `Discount: -${formatRs(record.discount)}` : '',
      `*TOTAL: ${formatRs(record.total)}*`,
      `Paid (${record.paymentMethod}): ${formatRs(record.paidAmount)}`,
      record.dueAmount > 0 ? `*Due: ${formatRs(record.dueAmount)}*` : '',
      record.shopId ? `Shop Balance Due: ${formatRs(record.newShopDue)}` : '',
      s.receiptFooter || ''
    );
    return lines.filter(Boolean).join('\n');
  }

  function openReceiptModal(kind, id) {
    const record = kind === 'payment'
      ? state.payments.find((p) => p.id === id)
      : state.sales.find((s) => s.id === id);
    if (!record) return;

    const receiptHtml = buildReceiptHTML(kind, record);
    openModal(record.receiptNo, `
      <div class="form-stack">
        ${receiptHtml}
        <div class="btn-grid-2">
          <button type="button" id="btn-print-receipt" class="btn btn-primary">Print / PDF</button>
          <button type="button" id="btn-share-receipt" class="btn btn-outline">Share / Copy</button>
        </div>
        ${kind === 'sale' && record.status !== 'voided' ? `
          <button type="button" id="btn-void-sale" class="btn btn-danger-outline btn-full">Void Bill &amp; Restore Stock</button>
        ` : ''}
      </div>
    `);

    $('btn-print-receipt').addEventListener('click', async () => {
      const printEl = $('print-receipt');
      printEl.innerHTML = receiptHtml;
      const imgs = Array.from(printEl.querySelectorAll('img'));
      await Promise.all(imgs.map((img) => (
        img.complete ? Promise.resolve() : img.decode().catch(() => {})
      )));
      window.print();
    });

    $('btn-share-receipt').addEventListener('click', async () => {
      const text = buildReceiptText(kind, record);
      if (navigator.share) {
        try {
          await navigator.share({ title: record.receiptNo, text });
          return;
        } catch (err) {
          if (err && err.name === 'AbortError') return;
        }
      }
      if (navigator.clipboard && navigator.clipboard.writeText) {
        await navigator.clipboard.writeText(text);
        showToast('Receipt text copied — paste into WhatsApp');
      } else {
        showToast('Copy not supported in this browser');
      }
    });

    const voidBtn = $('btn-void-sale');
    if (voidBtn) {
      voidBtn.addEventListener('click', async () => {
        if (!confirm(`Void bill ${record.receiptNo}? Stock quantities and shop due will be restored.`)) return;
        await POSDB.voidSale(record.id);
        await refreshData();
        scheduleAutoCloudBackup();
        showToast(`${record.receiptNo} voided`);
        openReceiptModal('sale', record.id);
      });
    }
  }

  /* ===================== TAB 5: DATA & SETTINGS ===================== */
  function renderCloudStatus() {
    const s = state.settings;
    const el = $('cloud-backup-status');
    if (!el) return;
    if (!s.cloudBackupUrl) {
      el.textContent = 'Not connected yet — paste your Google Apps Script URL & PIN above.';
    } else if (s.lastCloudBackupAt) {
      el.textContent = 'Last cloud backup: ' + formatDateTime(s.lastCloudBackupAt);
    } else {
      el.textContent = 'Connected — ready to backup.';
    }
  }

  function renderSettingsForm() {
    const s = state.settings;
    $('set-business-name').value = s.businessName || '';
    $('set-business-phone').value = s.businessPhone || '';
    $('set-business-address').value = s.businessAddress || '';
    $('set-receipt-width').value = s.receiptWidth || '80mm';
    $('set-receipt-footer').value = s.receiptFooter || '';

    $('set-cloud-url').value = s.cloudBackupUrl || '';
    $('set-cloud-pin').value = s.cloudBackupPin || '';
    $('set-cloud-auto').checked = s.autoCloudBackup !== false;
    renderCloudStatus();
  }

  async function saveCloudInputsToSettings() {
    const url = $('set-cloud-url').value.trim();
    const pin = $('set-cloud-pin').value.trim();
    const auto = $('set-cloud-auto').checked;
    state.settings = await POSDB.saveSettings({
      cloudBackupUrl: url,
      cloudBackupPin: pin,
      autoCloudBackup: auto
    });
    return state.settings;
  }

  async function backupToCloud(silent) {
    if (state.cloudSyncInFlight) return false;
    const s = state.settings;
    const url = (s.cloudBackupUrl || '').trim();
    const pin = (s.cloudBackupPin || '').trim();
    if (!url || !pin) {
      if (!silent) showToast('Enter Web App URL and Secret PIN first');
      return false;
    }
    if (!navigator.onLine) {
      try { localStorage.setItem('sk_pending_cloud_backup', '1'); } catch (_) {}
      if (!silent) showToast('You are offline — will sync when online');
      return false;
    }

    state.cloudSyncInFlight = true;
    const btn = $('btn-cloud-backup');
    if (!silent && btn) {
      btn.disabled = true;
      btn.textContent = 'Backing up...';
    }
    try {
      const backup = await POSDB.exportFullJSON();
      const resp = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'text/plain;charset=utf-8' },
        body: JSON.stringify({ pin, backup })
      });
      const result = await resp.json();
      if (!result || !result.ok) {
        throw new Error((result && result.error) || 'Cloud backup failed');
      }
      const now = Date.now();
      state.settings = await POSDB.saveSettings({ lastCloudBackupAt: now });
      try { localStorage.removeItem('sk_pending_cloud_backup'); } catch (_) {}
      renderCloudStatus();
      if (!silent) showToast('Backed up to Google Drive');
      return true;
    } catch (err) {
      if (!silent) showToast(err.message || 'Cloud backup failed');
      return false;
    } finally {
      state.cloudSyncInFlight = false;
      if (!silent && btn) {
        btn.disabled = false;
        btn.textContent = 'Backup to Cloud';
      }
    }
  }

  async function restoreFromCloud() {
    const s = await saveCloudInputsToSettings();
    const url = (s.cloudBackupUrl || '').trim();
    const pin = (s.cloudBackupPin || '').trim();
    if (!url || !pin) {
      showToast('Enter Web App URL and Secret PIN first');
      return;
    }
    if (!navigator.onLine) {
      showToast('Internet connection required to restore');
      return;
    }
    if (!confirm('Restore all items, shops, bills & dues from Google Drive? Current device data will be replaced.')) {
      return;
    }

    const btn = $('btn-cloud-restore');
    if (btn) {
      btn.disabled = true;
      btn.textContent = 'Restoring...';
    }
    try {
      const sep = url.includes('?') ? '&' : '?';
      const resp = await fetch(url + sep + 'pin=' + encodeURIComponent(pin));
      const result = await resp.json();
      if (!result || !result.ok || !result.backup) {
        throw new Error((result && result.error) || 'No backup found or invalid PIN');
      }
      await POSDB.importFullJSON(result.backup);
      // Keep current cloud connection settings after restoring
      await POSDB.saveSettings({
        cloudBackupUrl: url,
        cloudBackupPin: pin,
        autoCloudBackup: s.autoCloudBackup
      });
      state.cart = {};
      await refreshData();
      showToast('Restored from Google Drive!');
    } catch (err) {
      showToast(err.message || 'Restore failed');
    } finally {
      if (btn) {
        btn.disabled = false;
        btn.textContent = 'Restore from Cloud';
      }
    }
  }

  function scheduleAutoCloudBackup() {
    const s = state.settings;
    if (!s.autoCloudBackup || !s.cloudBackupUrl || !s.cloudBackupPin) return;
    if (!navigator.onLine) {
      try { localStorage.setItem('sk_pending_cloud_backup', '1'); } catch (_) {}
      return;
    }
    if (state.cloudBackupTimer) clearTimeout(state.cloudBackupTimer);
    state.cloudBackupTimer = setTimeout(() => {
      backupToCloud(true);
    }, 2500);
  }

  /* ===================== EVENT BINDING ===================== */
  function bindEvents() {
    document.querySelectorAll('.nav-btn').forEach((btn) => {
      btn.addEventListener('click', () => switchTab(btn.dataset.tab));
    });

    $('modal-close-btn').addEventListener('click', closeModal);
    $('modal-backdrop').addEventListener('click', (e) => {
      if (e.target === $('modal-backdrop')) closeModal();
    });

    // Sell Tab events
    $('btn-pick-shop').addEventListener('click', () => openShopPickerModal());

    $('sell-search').addEventListener('input', (e) => {
      state.sellSearch = e.target.value;
      $('sell-search-clear').classList.toggle('hidden', !state.sellSearch);
      renderSell();
    });
    $('sell-search-clear').addEventListener('click', () => {
      state.sellSearch = '';
      $('sell-search').value = '';
      $('sell-search-clear').classList.add('hidden');
      renderSell();
    });

    $('sell-category-pills').addEventListener('click', (e) => {
      const btn = e.target.closest('[data-cat]');
      if (!btn) return;
      state.sellCategory = btn.dataset.cat;
      renderSell();
    });

    $('sell-brand-filter').addEventListener('change', (e) => {
      state.sellBrand = e.target.value;
      renderSell();
    });

    $('sell-product-list').addEventListener('click', (e) => {
      const zoom = e.target.closest('[data-zoom-img]');
      const inc = e.target.closest('[data-qty-inc]');
      const dec = e.target.closest('[data-qty-dec]');
      const edit = e.target.closest('[data-qty-edit]');
      const tap = e.target.closest('[data-sell-tap]');

      if (zoom) {
        openImageZoomModal(zoom.dataset.zoomImg);
      } else if (inc) {
        const id = inc.dataset.qtyInc;
        setCartQty(id, (state.cart[id] || 0) + 1);
      } else if (dec) {
        const id = dec.dataset.qtyDec;
        setCartQty(id, (state.cart[id] || 0) - 1);
      } else if (edit) {
        const id = edit.dataset.qtyEdit;
        const prod = state.products.find((p) => p.id === id);
        if (!prod) return;
        const input = prompt(`Enter quantity for ${prod.name} (${prod.unit}, max ${prod.stock}):`, String(state.cart[id] || 1));
        if (input !== null) setCartQty(id, Number(input) || 0);
      } else if (tap) {
        const id = tap.dataset.sellTap;
        const prod = state.products.find((p) => p.id === id);
        if (prod && prod.stock > 0) {
          setCartQty(id, (state.cart[id] || 0) + 1);
        } else {
          showToast('Item is out of stock');
        }
      }
    });

    $('btn-clear-cart').addEventListener('click', () => {
      state.cart = {};
      renderSell();
    });
    $('btn-open-checkout').addEventListener('click', openCheckoutModal);

    // Stock Tab events
    $('btn-manage-brands').addEventListener('click', openBrandsModal);

    document.querySelectorAll('[data-stock-filter]').forEach((chip) => {
      chip.addEventListener('click', () => {
        state.stockFilter = chip.dataset.stockFilter;
        renderStock();
      });
    });

    $('stock-search').addEventListener('input', (e) => {
      state.stockSearch = e.target.value;
      $('stock-search-clear').classList.toggle('hidden', !state.stockSearch);
      renderStock();
    });
    $('stock-search-clear').addEventListener('click', () => {
      state.stockSearch = '';
      $('stock-search').value = '';
      $('stock-search-clear').classList.add('hidden');
      renderStock();
    });

    $('stock-category-pills').addEventListener('click', (e) => {
      const btn = e.target.closest('[data-cat]');
      if (!btn) return;
      state.stockCategory = btn.dataset.cat;
      renderStock();
    });

    $('stock-brand-filter').addEventListener('change', (e) => {
      state.stockBrand = e.target.value;
      renderStock();
    });

    $('btn-add-product').addEventListener('click', () => openProductFormModal(null));
    $('stock-list').addEventListener('click', (e) => {
      const zoom = e.target.closest('[data-zoom-img]');
      const restockBtn = e.target.closest('[data-restock-id]');
      const editBtn = e.target.closest('[data-edit-product-id]');
      if (zoom) openImageZoomModal(zoom.dataset.zoomImg);
      else if (restockBtn) openRestockModal(restockBtn.dataset.restockId);
      else if (editBtn) openProductFormModal(editBtn.dataset.editProductId);
    });

    // Shops Tab events
    $('btn-add-shop').addEventListener('click', () => openShopFormModal(null));
    document.querySelectorAll('[data-shop-filter]').forEach((b) => {
      b.addEventListener('click', () => {
        state.shopsFilter = b.dataset.shopFilter;
        renderShops();
      });
    });
    $('shops-search').addEventListener('input', (e) => {
      state.shopsSearch = e.target.value;
      $('shops-search-clear').classList.toggle('hidden', !state.shopsSearch);
      renderShops();
    });
    $('shops-search-clear').addEventListener('click', () => {
      state.shopsSearch = '';
      $('shops-search').value = '';
      $('shops-search-clear').classList.add('hidden');
      renderShops();
    });

    $('shops-list').addEventListener('click', (e) => {
      const sellBtn = e.target.closest('[data-sell-for-shop]');
      const collectBtn = e.target.closest('[data-collect-shop]');
      const editBtn = e.target.closest('[data-edit-shop]');
      const card = e.target.closest('[data-open-shop-id]');

      if (sellBtn) {
        state.selectedShopId = sellBtn.dataset.sellForShop;
        switchTab('sell');
        renderSell();
      } else if (collectBtn) {
        openCollectPaymentModal(collectBtn.dataset.collectShop);
      } else if (editBtn) {
        openShopFormModal(editBtn.dataset.editShop);
      } else if (card) {
        openShopLedgerModal(card.dataset.openShopId);
      }
    });

    // Bills Tab events
    document.querySelectorAll('[data-bill-range]').forEach((b) => {
      b.addEventListener('click', () => {
        state.billRange = b.dataset.billRange;
        renderBills();
      });
    });
    $('bills-date-input').addEventListener('change', (e) => {
      state.billDate = e.target.value || getLocalDateString(new Date());
      renderBills();
    });
    $('bills-list').addEventListener('click', (e) => {
      const card = e.target.closest('[data-open-receipt]');
      if (!card) return;
      const [kind, id] = card.dataset.openReceipt.split(':');
      openReceiptModal(kind, id);
    });

    // Data & Settings events
    $('btn-export-json').addEventListener('click', async () => {
      const data = await POSDB.exportFullJSON();
      const dateStr = getLocalDateString(new Date());
      downloadFile(`pos-backup-${dateStr}.json`, JSON.stringify(data, null, 2), 'application/json');
      showToast('JSON backup exported');
    });

    $('input-import-json').addEventListener('change', async (e) => {
      const file = e.target.files[0];
      e.target.value = '';
      if (!file) return;
      try {
        const text = await file.text();
        const parsed = JSON.parse(text);
        if (!confirm('Restore from this JSON backup? Current device data will be replaced.')) return;
        await POSDB.importFullJSON(parsed);
        state.cart = {};
        await refreshData();
        showToast('Backup restored successfully');
      } catch (err) {
        showToast(err.message || 'Invalid JSON backup file');
      }
    });

    $('btn-export-products-csv').addEventListener('click', () => {
      const csv = POSDB.toCSV(
        ['name', 'category', 'brand', 'unit', 'price', 'stock', 'lowStock', 'sku'],
        state.products.map((p) => [p.name, p.category || '', p.brand || '', p.unit, p.price, p.stock, p.lowStock, p.sku || ''])
      );
      downloadFile(`products-${getLocalDateString(new Date())}.csv`, csv, 'text/csv;charset=utf-8');
      showToast('Products CSV exported');
    });

    $('btn-sample-products-csv').addEventListener('click', () => {
      const csv = POSDB.toCSV(
        ['name', 'category', 'brand', 'unit', 'price', 'stock', 'lowStock', 'sku'],
        [
          ['Cream Cracker 190g', 'Biscuits', 'Maliban', 'pack', 240, 30, 5, 'CC-190'],
          ['Milk Powder 400g', 'Dairy', 'Anchor', 'pack', 1120, 18, 5, 'MP-400']
        ]
      );
      downloadFile('sample-products.csv', csv, 'text/csv;charset=utf-8');
    });

    $('input-import-products-csv').addEventListener('change', async (e) => {
      const file = e.target.files[0];
      e.target.value = '';
      if (!file) return;
      try {
        const count = await POSDB.importProductsFromCSV(await file.text());
        await refreshData();
        showToast(`Imported ${count} products`);
      } catch (err) {
        showToast(err.message || 'Failed to import Products CSV');
      }
    });

    $('btn-export-shops-csv').addEventListener('click', () => {
      const csv = POSDB.toCSV(
        ['name', 'phone', 'area', 'dueBalance'],
        state.shops.map((s) => [s.name, s.phone || '', s.area || '', s.dueBalance || 0])
      );
      downloadFile(`shops-${getLocalDateString(new Date())}.csv`, csv, 'text/csv;charset=utf-8');
      showToast('Shops CSV exported');
    });

    $('btn-sample-shops-csv').addEventListener('click', () => {
      const csv = POSDB.toCSV(
        ['name', 'phone', 'area', 'dueBalance'],
        [
          ['City Mini Mart', '0771112233', 'Nugegoda', 0],
          ['Jayasiri Stores', '0714445566', 'Kottawa', 1500]
        ]
      );
      downloadFile('sample-shops.csv', csv, 'text/csv;charset=utf-8');
    });

    $('input-import-shops-csv').addEventListener('change', async (e) => {
      const file = e.target.files[0];
      e.target.value = '';
      if (!file) return;
      try {
        const count = await POSDB.importShopsFromCSV(await file.text());
        await refreshData();
        showToast(`Imported ${count} shops`);
      } catch (err) {
        showToast(err.message || 'Failed to import Shops CSV');
      }
    });

    $('btn-export-sales-csv').addEventListener('click', () => {
      const csv = POSDB.toCSV(
        ['receiptNo', 'date', 'shopName', 'items', 'subtotal', 'discount', 'total', 'paidAmount', 'dueAmount', 'paymentMethod', 'status'],
        state.sales.map((s) => [
          s.receiptNo,
          new Date(s.createdAt).toISOString(),
          s.shopName,
          (s.items || []).map((i) => `${i.name} (${i.qty} ${i.unit})`).join('; '),
          s.subtotal,
          s.discount,
          s.total,
          s.paidAmount,
          s.dueAmount,
          s.paymentMethod,
          s.status
        ])
      );
      downloadFile(`sales-${getLocalDateString(new Date())}.csv`, csv, 'text/csv;charset=utf-8');
      showToast('Sales CSV exported');
    });

    $('cloud-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      await saveCloudInputsToSettings();
      renderCloudStatus();
      showToast('Cloud backup settings saved');
    });

    $('btn-cloud-backup').addEventListener('click', async () => {
      await saveCloudInputsToSettings();
      await backupToCloud(false);
    });

    $('btn-cloud-restore').addEventListener('click', restoreFromCloud);

    window.addEventListener('online', () => {
      try {
        if (localStorage.getItem('sk_pending_cloud_backup') === '1') {
          backupToCloud(true);
        }
      } catch (_) {}
    });

    $('settings-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      await POSDB.saveSettings({
        businessName: $('set-business-name').value.trim() || 'SK Stores',
        businessPhone: $('set-business-phone').value.trim(),
        businessAddress: $('set-business-address').value.trim(),
        receiptWidth: $('set-receipt-width').value,
        receiptFooter: $('set-receipt-footer').value.trim()
      });
      await refreshData();
      scheduleAutoCloudBackup();
      showToast('Business settings saved');
    });

    $('btn-wipe-all').addEventListener('click', async () => {
      if (!confirm('WARNING: This permanently deletes ALL products, shops, bills, and payments on this phone. Continue?')) return;
      await POSDB.wipeAllData();
      state.cart = {};
      state.selectedShopId = null;
      await refreshData();
      showToast('All data wiped');
    });
  }

  async function init() {
    if ('serviceWorker' in navigator && (location.protocol === 'http:' || location.protocol === 'https:')) {
      navigator.serviceWorker.register('./sw.js').catch(() => {});
    }
    initBackNavigationGuard();
    bindEvents();
    await POSDB.openDB();
    await POSDB.ensureSeeded();
    await refreshData();
    try {
      if (navigator.onLine && localStorage.getItem('sk_pending_cloud_backup') === '1') {
        backupToCloud(true);
      }
    } catch (_) {}
  }

  document.addEventListener('DOMContentLoaded', init);
})();
