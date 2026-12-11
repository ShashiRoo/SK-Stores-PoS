(function (global) {
  'use strict';

  const DB_NAME = 'DeliveryPOS_DB';
  const DB_VERSION = 1;
  const STORES = ['products', 'shops', 'sales', 'payments', 'meta'];

  const DEFAULT_SETTINGS = {
    businessName: 'SK Stores',
    businessPhone: '0723201860',
    businessAddress: '',
    receiptFooter: 'Thank you for your business!',
    receiptWidth: '80mm',
    nextInvoiceSeq: 1,
    nextPaymentSeq: 1,
    cloudBackupUrl: '',
    cloudBackupPin: '',
    autoCloudBackup: true,
    lastCloudBackupAt: 0
  };

  let dbInstance = null;

  function roundMoney(val) {
    return Math.round((Number(val) + Number.EPSILON) * 100) / 100;
  }

  function roundQty(val) {
    return Math.round((Number(val) + Number.EPSILON) * 1000) / 1000;
  }

  function uid(prefix) {
    if (global.crypto && typeof global.crypto.randomUUID === 'function') {
      return prefix + '_' + global.crypto.randomUUID().slice(0, 8);
    }
    return prefix + '_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 7);
  }

  function formatReceiptNo(prefix, num) {
    return prefix + '-' + String(num).padStart(4, '0');
  }

  function openDB() {
    if (dbInstance) return Promise.resolve(dbInstance);
    return new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = (event) => {
        const db = event.target.result;
        if (!db.objectStoreNames.contains('products')) {
          db.createObjectStore('products', { keyPath: 'id' });
        }
        if (!db.objectStoreNames.contains('shops')) {
          db.createObjectStore('shops', { keyPath: 'id' });
        }
        if (!db.objectStoreNames.contains('sales')) {
          db.createObjectStore('sales', { keyPath: 'id' });
        }
        if (!db.objectStoreNames.contains('payments')) {
          db.createObjectStore('payments', { keyPath: 'id' });
        }
        if (!db.objectStoreNames.contains('meta')) {
          db.createObjectStore('meta', { keyPath: 'key' });
        }
      };
      req.onsuccess = () => {
        dbInstance = req.result;
        dbInstance.onversionchange = () => {
          dbInstance.close();
          dbInstance = null;
        };
        resolve(dbInstance);
      };
      req.onerror = () => reject(req.error || new Error('Failed to open IndexedDB'));
    });
  }

  function reqToPromise(req) {
    return new Promise((resolve, reject) => {
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }

  function txDone(tx) {
    return new Promise((resolve, reject) => {
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error || new Error('Transaction failed'));
      tx.onabort = () => reject(tx.error || new Error('Transaction aborted'));
    });
  }

  async function getAll(storeName) {
    const db = await openDB();
    const tx = db.transaction(storeName, 'readonly');
    const items = await reqToPromise(tx.objectStore(storeName).getAll());
    await txDone(tx);
    return items || [];
  }

  async function getById(storeName, key) {
    const db = await openDB();
    const tx = db.transaction(storeName, 'readonly');
    const item = await reqToPromise(tx.objectStore(storeName).get(key));
    await txDone(tx);
    return item || null;
  }

  async function putItem(storeName, item) {
    const db = await openDB();
    const tx = db.transaction(storeName, 'readwrite');
    tx.objectStore(storeName).put(item);
    await txDone(tx);
    return item;
  }

  async function deleteItem(storeName, key) {
    const db = await openDB();
    const tx = db.transaction(storeName, 'readwrite');
    tx.objectStore(storeName).delete(key);
    await txDone(tx);
  }

  async function getSettings() {
    const row = await getById('meta', 'settings');
    return Object.assign({}, DEFAULT_SETTINGS, row ? row.value : {});
  }

  async function saveSettings(partial) {
    const current = await getSettings();
    const updated = Object.assign({}, current, partial);
    await putItem('meta', { key: 'settings', value: updated });
    return updated;
  }

  async function getBrands() {
    const row = await getById('meta', 'brands');
    if (row && Array.isArray(row.value)) {
      return row.value.slice().sort((a, b) => a.localeCompare(b));
    }
    const products = await getAll('products');
    const set = new Set();
    products.forEach((p) => {
      if (p.brand && String(p.brand).trim()) {
        set.add(String(p.brand).trim());
      }
    });
    const list = Array.from(set).sort((a, b) => a.localeCompare(b));
    await putItem('meta', { key: 'brands', value: list });
    return list;
  }

  async function addBrand(name) {
    const clean = String(name || '').trim();
    if (!clean) throw new Error('Brand name cannot be empty.');
    const brands = await getBrands();
    if (brands.some((b) => b.toLowerCase() === clean.toLowerCase())) {
      return brands;
    }
    const updated = brands.concat([clean]).sort((a, b) => a.localeCompare(b));
    await putItem('meta', { key: 'brands', value: updated });
    return updated;
  }

  async function removeBrand(name) {
    const target = String(name || '').trim().toLowerCase();
    if (!target) return await getBrands();

    const db = await openDB();
    const tx = db.transaction(['products', 'meta'], 'readwrite');
    const prodStore = tx.objectStore('products');
    const metaStore = tx.objectStore('meta');

    const products = await reqToPromise(prodStore.getAll());
    for (const p of products) {
      if (p.brand && String(p.brand).trim().toLowerCase() === target) {
        p.brand = '';
        p.updatedAt = Date.now();
        prodStore.put(p);
      }
    }

    const row = await reqToPromise(metaStore.get('brands'));
    const current = row && Array.isArray(row.value) ? row.value : [];
    const updated = current.filter((b) => String(b).trim().toLowerCase() !== target);
    metaStore.put({ key: 'brands', value: updated });
    await txDone(tx);
    return updated;
  }

  async function ensureSeeded() {
    const settingsRow = await getById('meta', 'settings');
    if (!settingsRow || !settingsRow.value) {
      await putItem('meta', { key: 'settings', value: Object.assign({}, DEFAULT_SETTINGS) });
    } else if (settingsRow.value.businessName === 'Chalitha Fresh Delivery') {
      await saveSettings({
        businessName: 'SK Stores',
        businessPhone: '0723201860',
        businessAddress: ''
      });
    }
    await getBrands();
  }

  async function saveProduct(input) {
    const now = Date.now();
    const product = {
      id: input.id || uid('prd'),
      name: String(input.name || '').trim(),
      category: String(input.category || '').trim(),
      brand: String(input.brand || '').trim(),
      sku: String(input.sku || '').trim(),
      unit: String(input.unit || 'pcs').trim() || 'pcs',
      price: roundMoney(Math.max(0, Number(input.price) || 0)),
      stock: roundQty(Math.max(0, Number(input.stock) || 0)),
      lowStock: roundQty(Math.max(0, Number(input.lowStock) || 0)),
      image: String(input.image || '').trim(),
      updatedAt: now
    };
    await putItem('products', product);
    if (product.brand) {
      await addBrand(product.brand);
    }
    return product;
  }

  async function adjustStock(productId, value, mode) {
    const db = await openDB();
    const tx = db.transaction('products', 'readwrite');
    const store = tx.objectStore('products');
    const product = await reqToPromise(store.get(productId));
    if (!product) throw new Error('Product not found');

    const num = Number(value) || 0;
    const nextStock = mode === 'set' ? num : product.stock + num;
    product.stock = roundQty(Math.max(0, nextStock));
    product.updatedAt = Date.now();
    store.put(product);
    await txDone(tx);
    return product;
  }

  async function deleteProduct(productId) {
    await deleteItem('products', productId);
  }

  async function saveShop(input) {
    const existing = input.id ? await getById('shops', input.id) : null;
    const shop = {
      id: input.id || uid('shp'),
      name: String(input.name || '').trim(),
      phone: String(input.phone || '').trim(),
      area: String(input.area || '').trim(),
      dueBalance: existing
        ? roundMoney(existing.dueBalance)
        : roundMoney(Math.max(0, Number(input.dueBalance) || 0)),
      updatedAt: Date.now()
    };
    await putItem('shops', shop);
    return shop;
  }

  async function deleteShop(shopId) {
    await deleteItem('shops', shopId);
  }

  async function createSale(saleInput) {
    const db = await openDB();
    const tx = db.transaction(['products', 'shops', 'sales', 'meta'], 'readwrite');
    const prodStore = tx.objectStore('products');
    const shopStore = tx.objectStore('shops');
    const saleStore = tx.objectStore('sales');
    const metaStore = tx.objectStore('meta');

    const settingsRow = await reqToPromise(metaStore.get('settings'));
    const settings = Object.assign({}, DEFAULT_SETTINGS, settingsRow ? settingsRow.value : {});

    // Validate & deduct product stocks
    const items = [];
    let subtotal = 0;
    for (const line of saleInput.items) {
      const product = await reqToPromise(prodStore.get(line.productId));
      if (!product) {
        throw new Error(`Item "${line.name}" no longer exists.`);
      }
      const qty = roundQty(Number(line.qty) || 0);
      if (qty <= 0) continue;
      if (qty > product.stock + 1e-9) {
        throw new Error(`Insufficient stock for ${product.name} (${product.stock} ${product.unit} left).`);
      }
      product.stock = roundQty(Math.max(0, product.stock - qty));
      product.updatedAt = Date.now();
      prodStore.put(product);

      const price = roundMoney(line.price !== undefined ? line.price : product.price);
      const lineTotal = roundMoney(price * qty);
      subtotal = roundMoney(subtotal + lineTotal);
      items.push({
        productId: product.id,
        name: product.name,
        category: product.category || '',
        brand: product.brand || '',
        unit: product.unit,
        price,
        qty,
        lineTotal
      });
    }

    if (items.length === 0) {
      throw new Error('Cannot complete an empty sale.');
    }

    const discount = roundMoney(Math.max(0, Math.min(subtotal, Number(saleInput.discount) || 0)));
    const total = roundMoney(Math.max(0, subtotal - discount));
    const paidAmount = roundMoney(Math.max(0, Math.min(total, Number(saleInput.paidAmount) || 0)));
    const dueAmount = roundMoney(Math.max(0, total - paidAmount));

    let shop = null;
    let previousShopDue = 0;
    let newShopDue = 0;

    if (saleInput.shopId) {
      shop = await reqToPromise(shopStore.get(saleInput.shopId));
      if (!shop) throw new Error('Selected shop not found.');
      previousShopDue = roundMoney(shop.dueBalance || 0);
      newShopDue = roundMoney(previousShopDue + dueAmount);
      if (dueAmount > 0) {
        shop.dueBalance = newShopDue;
        shop.updatedAt = Date.now();
        shopStore.put(shop);
      }
    } else if (dueAmount > 0) {
      throw new Error('Please select a Shop to record a Credit / Due balance.');
    }

    const seq = Number(settings.nextInvoiceSeq) || 1;
    const receiptNo = formatReceiptNo('INV', seq);
    settings.nextInvoiceSeq = seq + 1;
    metaStore.put({ key: 'settings', value: settings });

    const sale = {
      id: uid('sal'),
      receiptNo,
      createdAt: Date.now(),
      shopId: shop ? shop.id : null,
      shopName: shop ? shop.name : 'Walk-in / Cash Sale',
      items,
      subtotal,
      discount,
      total,
      paymentMethod: saleInput.paymentMethod || 'Cash',
      paidAmount,
      dueAmount,
      previousShopDue,
      newShopDue,
      note: String(saleInput.note || '').trim(),
      status: 'completed'
    };

    saleStore.put(sale);
    await txDone(tx);
    return sale;
  }

  async function voidSale(saleId) {
    const db = await openDB();
    const tx = db.transaction(['products', 'shops', 'sales'], 'readwrite');
    const prodStore = tx.objectStore('products');
    const shopStore = tx.objectStore('shops');
    const saleStore = tx.objectStore('sales');

    const sale = await reqToPromise(saleStore.get(saleId));
    if (!sale) throw new Error('Bill not found.');
    if (sale.status === 'voided') return sale;

    for (const line of sale.items || []) {
      const product = await reqToPromise(prodStore.get(line.productId));
      if (product) {
        product.stock = roundQty(product.stock + (Number(line.qty) || 0));
        product.updatedAt = Date.now();
        prodStore.put(product);
      }
    }

    if (sale.shopId && sale.dueAmount > 0) {
      const shop = await reqToPromise(shopStore.get(sale.shopId));
      if (shop) {
        shop.dueBalance = roundMoney(Math.max(0, (shop.dueBalance || 0) - sale.dueAmount));
        shop.updatedAt = Date.now();
        shopStore.put(shop);
      }
    }

    sale.status = 'voided';
    sale.voidedAt = Date.now();
    saleStore.put(sale);
    await txDone(tx);
    return sale;
  }

  async function recordShopPayment({ shopId, amount, method, note }) {
    const payAmt = roundMoney(Number(amount) || 0);
    if (payAmt <= 0) throw new Error('Payment amount must be greater than 0.');

    const db = await openDB();
    const tx = db.transaction(['shops', 'payments', 'meta'], 'readwrite');
    const shopStore = tx.objectStore('shops');
    const payStore = tx.objectStore('payments');
    const metaStore = tx.objectStore('meta');

    const shop = await reqToPromise(shopStore.get(shopId));
    if (!shop) throw new Error('Shop not found.');

    const previousDue = roundMoney(shop.dueBalance || 0);
    const appliedAmount = Math.min(payAmt, previousDue > 0 ? previousDue : payAmt);
    const newDue = roundMoney(Math.max(0, previousDue - payAmt));

    shop.dueBalance = newDue;
    shop.updatedAt = Date.now();
    shopStore.put(shop);

    const settingsRow = await reqToPromise(metaStore.get('settings'));
    const settings = Object.assign({}, DEFAULT_SETTINGS, settingsRow ? settingsRow.value : {});
    const seq = Number(settings.nextPaymentSeq) || 1;
    const receiptNo = formatReceiptNo('PAY', seq);
    settings.nextPaymentSeq = seq + 1;
    metaStore.put({ key: 'settings', value: settings });

    const payment = {
      id: uid('pay'),
      receiptNo,
      createdAt: Date.now(),
      shopId: shop.id,
      shopName: shop.name,
      amount: appliedAmount,
      enteredAmount: payAmt,
      method: method || 'Cash',
      previousDue,
      newDue,
      note: String(note || '').trim()
    };

    payStore.put(payment);
    await txDone(tx);
    return payment;
  }

  async function wipeAllData() {
    const db = await openDB();
    const tx = db.transaction(STORES, 'readwrite');
    STORES.forEach((s) => tx.objectStore(s).clear());
    tx.objectStore('meta').put({
      key: 'settings',
      value: Object.assign({}, DEFAULT_SETTINGS)
    });
    tx.objectStore('meta').put({
      key: 'brands',
      value: []
    });
    await txDone(tx);
  }

  async function exportFullJSON() {
    const [products, shops, sales, payments, settings, brands] = await Promise.all([
      getAll('products'),
      getAll('shops'),
      getAll('sales'),
      getAll('payments'),
      getSettings(),
      getBrands()
    ]);
    return {
      app: 'SK Stores PoS',
      version: 2,
      exportedAt: new Date().toISOString(),
      settings,
      brands,
      products,
      shops,
      sales,
      payments
    };
  }

  async function importFullJSON(data) {
    if (!data || typeof data !== 'object' || !Array.isArray(data.products) || !Array.isArray(data.shops)) {
      throw new Error('Invalid JSON backup file.');
    }
    const db = await openDB();
    const tx = db.transaction(STORES, 'readwrite');
    STORES.forEach((s) => tx.objectStore(s).clear());

    data.products.forEach((p) => tx.objectStore('products').put(p));
    data.shops.forEach((s) => tx.objectStore('shops').put(s));
    (data.sales || []).forEach((s) => tx.objectStore('sales').put(s));
    (data.payments || []).forEach((p) => tx.objectStore('payments').put(p));

    const brandMap = new Map();
    (Array.isArray(data.brands) ? data.brands : []).forEach((b) => {
      const clean = String(b || '').trim();
      if (clean && !brandMap.has(clean.toLowerCase())) brandMap.set(clean.toLowerCase(), clean);
    });
    data.products.forEach((p) => {
      const clean = String((p && p.brand) || '').trim();
      if (clean && !brandMap.has(clean.toLowerCase())) brandMap.set(clean.toLowerCase(), clean);
    });
    const mergedBrands = Array.from(brandMap.values()).sort((a, b) => a.localeCompare(b));

    const settings = Object.assign({}, DEFAULT_SETTINGS, data.settings || {});
    tx.objectStore('meta').put({ key: 'settings', value: settings });
    tx.objectStore('meta').put({ key: 'brands', value: mergedBrands });
    await txDone(tx);
  }

  // RFC-4180 CSV parser & serializer
  function escapeCSVCell(val) {
    const str = val === null || val === undefined ? '' : String(val);
    if (/[",\r\n]/.test(str)) {
      return '"' + str.replace(/"/g, '""') + '"';
    }
    return str;
  }

  function toCSV(headers, rows) {
    const lines = [headers.map(escapeCSVCell).join(',')];
    for (const row of rows) {
      lines.push(row.map(escapeCSVCell).join(','));
    }
    return '\uFEFF' + lines.join('\r\n');
  }

  function parseCSV(text) {
    const clean = String(text || '').replace(/^\uFEFF/, '');
    const rows = [];
    let row = [];
    let cell = '';
    let inQuotes = false;

    for (let i = 0; i < clean.length; i++) {
      const ch = clean[i];
      if (inQuotes) {
        if (ch === '"') {
          if (clean[i + 1] === '"') {
            cell += '"';
            i++;
          } else {
            inQuotes = false;
          }
        } else {
          cell += ch;
        }
      } else if (ch === '"') {
        inQuotes = true;
      } else if (ch === ',') {
        row.push(cell);
        cell = '';
      } else if (ch === '\r') {
        if (clean[i + 1] === '\n') i++;
        row.push(cell);
        rows.push(row);
        row = [];
        cell = '';
      } else if (ch === '\n') {
        row.push(cell);
        rows.push(row);
        row = [];
        cell = '';
      } else {
        cell += ch;
      }
    }
    if (cell.length > 0 || row.length > 0) {
      row.push(cell);
      rows.push(row);
    }

    if (rows.length < 2) return [];
    const headers = rows[0].map((h) => h.trim().toLowerCase());
    const result = [];
    for (let r = 1; r < rows.length; r++) {
      const vals = rows[r];
      if (vals.every((v) => !v || !v.trim())) continue;
      const obj = {};
      headers.forEach((h, idx) => {
        obj[h] = vals[idx] !== undefined ? vals[idx].trim() : '';
      });
      result.push(obj);
    }
    return result;
  }

  async function importProductsFromCSV(csvText) {
    const parsed = parseCSV(csvText);
    if (!parsed.length) throw new Error('No product rows found in CSV.');

    const existing = await getAll('products');
    const byNameAndBrand = new Map(
      existing.map((p) => [p.name.toLowerCase() + '||' + (p.brand || '').toLowerCase(), p])
    );
    const byNameList = new Map();
    existing.forEach((p) => {
      const k = p.name.toLowerCase();
      if (!byNameList.has(k)) byNameList.set(k, []);
      byNameList.get(k).push(p);
    });
    let imported = 0;

    for (const row of parsed) {
      const name = row.name || row.item || row.product;
      if (!name) continue;
      const brand = (row.brand || '').trim();
      let match = byNameAndBrand.get(name.toLowerCase() + '||' + brand.toLowerCase());
      if (!match && !brand) {
        const nameMatches = byNameList.get(name.toLowerCase()) || [];
        if (nameMatches.length === 1) match = nameMatches[0];
      }
      const saved = await saveProduct({
        id: match ? match.id : undefined,
        name,
        category: row.category !== undefined && row.category !== '' ? row.category : (match ? match.category : ''),
        brand: brand !== '' ? brand : (match ? match.brand : ''),
        unit: row.unit || (match ? match.unit : 'pcs'),
        price: row.price !== undefined && row.price !== '' ? Number(row.price) : (match ? match.price : 0),
        stock: row.stock !== undefined && row.stock !== '' ? Number(row.stock) : (match ? match.stock : 0),
        lowStock: row.lowstock !== undefined && row.lowstock !== '' ? Number(row.lowstock) : (match ? match.lowStock : 5),
        sku: row.sku || (match ? match.sku : '')
      });
      byNameAndBrand.set(saved.name.toLowerCase() + '||' + (saved.brand || '').toLowerCase(), saved);
      imported++;
    }
    return imported;
  }

  async function importShopsFromCSV(csvText) {
    const parsed = parseCSV(csvText);
    if (!parsed.length) throw new Error('No shop rows found in CSV.');

    const existing = await getAll('shops');
    const byName = new Map(existing.map((s) => [s.name.toLowerCase(), s]));
    let imported = 0;

    for (const row of parsed) {
      const name = row.name || row.shop || row.shopname;
      if (!name) continue;
      const match = byName.get(name.toLowerCase());
      const shop = {
        id: match ? match.id : uid('shp'),
        name,
        phone: row.phone || (match ? match.phone : ''),
        area: row.area || row.route || (match ? match.area : ''),
        dueBalance: row.duebalance !== undefined && row.duebalance !== ''
          ? roundMoney(Math.max(0, Number(row.duebalance) || 0))
          : (match ? match.dueBalance : 0),
        updatedAt: Date.now()
      };
      await putItem('shops', shop);
      imported++;
    }
    return imported;
  }

  global.POSDB = {
    openDB,
    ensureSeeded,
    getAll,
    getById,
    getSettings,
    saveSettings,
    getBrands,
    addBrand,
    removeBrand,
    saveProduct,
    adjustStock,
    deleteProduct,
    saveShop,
    deleteShop,
    createSale,
    voidSale,
    recordShopPayment,
    wipeAllData,
    exportFullJSON,
    importFullJSON,
    toCSV,
    parseCSV,
    importProductsFromCSV,
    importShopsFromCSV,
    roundMoney,
    roundQty
  };
})(window);
