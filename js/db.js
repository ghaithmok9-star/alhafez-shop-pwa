/**
 * js/db.js
 * الطبقة المحلية لقاعدة البيانات (IndexedDB - Offline First)
 * محل كهربائيات - وكيل الحافظ
 *
 * جميع الجداول السبعة (Object Stores):
 * 1. products        (الأصناف)
 * 2. parties         (العملاء والتجار)
 * 3. invoices        (رأس الفواتير - يمنع الحذف النهائي، متاح إلغاء/مرتجع أو تعديل فقط)
 * 4. invoice_items   (تفاصيل الفواتير)
 * 5. payments        (سندات القبض والدفع - يدعم تعدد العملات وسعر الصرف)
 * 6. expenses        (المصاريف اليومية)
 * 7. settings        (الإعدادات والتذكيرات)
 */

export const DB_NAME = 'AlHafezShopDB';
export const DB_VERSION = 1;

export const STORES = {
  PRODUCTS: 'products',
  PARTIES: 'parties',
  INVOICES: 'invoices',
  INVOICE_ITEMS: 'invoice_items',
  PAYMENTS: 'payments',
  EXPENSES: 'expenses',
  SETTINGS: 'settings'
};

export const DEFAULT_SETTINGS = {
  shop_name: 'محل كهربائيات - وكيل الحافظ',
  shop_phone: '',
  default_exchange_rate: 14500,
  low_stock_threshold: 2,
  last_daily_report_date: null,
  last_weekly_backup_date: null,
  last_monthly_report_date: null,
  notifications_enabled: false
};

let dbInstance = null;

/**
 * فتح قاعدة البيانات وإنشاء الجداول والفهارس عند أول تشغيل
 */
export function openDB() {
  if (dbInstance) return Promise.resolve(dbInstance);

  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);

    request.onupgradeneeded = (event) => {
      const db = event.target.result;

      if (!db.objectStoreNames.contains(STORES.PRODUCTS)) {
        const s = db.createObjectStore(STORES.PRODUCTS, { keyPath: 'id', autoIncrement: true });
        s.createIndex('category', 'category', { unique: false });
        s.createIndex('name', 'name', { unique: false });
      }

      if (!db.objectStoreNames.contains(STORES.PARTIES)) {
        const s = db.createObjectStore(STORES.PARTIES, { keyPath: 'id', autoIncrement: true });
        s.createIndex('type', 'type', { unique: false });
        s.createIndex('name', 'name', { unique: false });
      }

      if (!db.objectStoreNames.contains(STORES.INVOICES)) {
        const s = db.createObjectStore(STORES.INVOICES, { keyPath: 'id', autoIncrement: true });
        s.createIndex('invoice_number', 'invoice_number', { unique: false });
        s.createIndex('type', 'type', { unique: false });
        s.createIndex('party_id', 'party_id', { unique: false });
        s.createIndex('invoice_date', 'invoice_date', { unique: false });
        s.createIndex('status', 'status', { unique: false });
      }

      if (!db.objectStoreNames.contains(STORES.INVOICE_ITEMS)) {
        const s = db.createObjectStore(STORES.INVOICE_ITEMS, { keyPath: 'id', autoIncrement: true });
        s.createIndex('invoice_id', 'invoice_id', { unique: false });
        s.createIndex('product_id', 'product_id', { unique: false });
      }

      if (!db.objectStoreNames.contains(STORES.PAYMENTS)) {
        const s = db.createObjectStore(STORES.PAYMENTS, { keyPath: 'id', autoIncrement: true });
        s.createIndex('party_id', 'party_id', { unique: false });
        s.createIndex('direction', 'direction', { unique: false });
        s.createIndex('payment_date', 'payment_date', { unique: false });
      }

      if (!db.objectStoreNames.contains(STORES.EXPENSES)) {
        const s = db.createObjectStore(STORES.EXPENSES, { keyPath: 'id', autoIncrement: true });
        s.createIndex('expense_date', 'expense_date', { unique: false });
        s.createIndex('currency', 'currency', { unique: false });
      }

      if (!db.objectStoreNames.contains(STORES.SETTINGS)) {
        db.createObjectStore(STORES.SETTINGS, { keyPath: 'key' });
      }
    };

    request.onsuccess = async (event) => {
      dbInstance = event.target.result;
      dbInstance.onversionchange = () => {
        dbInstance.close();
        dbInstance = null;
      };
      try {
        await ensureDefaultSettings();
        resolve(dbInstance);
      } catch (err) {
        reject(err);
      }
    };

    request.onerror = (event) => {
      reject(event.target.error || new Error('فشل فتح قاعدة البيانات المحلية IndexedDB'));
    };
  });
}

function reqToPromise(request) {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

function txDone(tx) {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error || new Error('تم إلغاء العملية في قاعدة البيانات'));
  });
}

/**
 * قراءة جميع السجلات من جدول محدد
 */
export async function getAll(storeName) {
  const db = await openDB();
  const tx = db.transaction(storeName, 'readonly');
  const store = tx.objectStore(storeName);
  return reqToPromise(store.getAll());
}

/**
 * قراءة سجل بالمعرف
 */
export async function getById(storeName, id) {
  const db = await openDB();
  const tx = db.transaction(storeName, 'readonly');
  return reqToPromise(tx.objectStore(storeName).get(id));
}

/**
 * ضمان وجود الإعدادات الافتراضية
 */
async function ensureDefaultSettings() {
  const db = dbInstance;
  const tx = db.transaction(STORES.SETTINGS, 'readwrite');
  const store = tx.objectStore(STORES.SETTINGS);
  const existing = await reqToPromise(store.getAll());
  const existingMap = new Map(existing.map((r) => [r.key, r.value]));

  for (const [key, value] of Object.entries(DEFAULT_SETTINGS)) {
    if (!existingMap.has(key)) {
      store.put({ key, value });
    }
  }
  await txDone(tx);
}

/**
 * جلب الإعدادات ككائن واحد
 */
export async function getSettings() {
  const rows = await getAll(STORES.SETTINGS);
  const result = { ...DEFAULT_SETTINGS };
  for (const row of rows) {
    result[row.key] = row.value;
  }
  return result;
}

/**
 * حفظ وتحديث الإعدادات
 */
export async function saveSettings(partial) {
  const db = await openDB();
  const tx = db.transaction(STORES.SETTINGS, 'readwrite');
  const store = tx.objectStore(STORES.SETTINGS);
  for (const [key, value] of Object.entries(partial)) {
    store.put({ key, value });
  }
  await txDone(tx);
  return getSettings();
}

/**
 * تقريب رقمي آمن حسب العملة
 */
export function roundByCurrency(amount, currency) {
  const num = Number(amount) || 0;
  if (currency === 'USD') {
    return Math.round(num * 100) / 100;
  }
  return Math.round(num);
}

/**
 * إعادة احتساب مخزون جميع الأصناف بدقة 100% من الفواتير الفعالة فقط
 * (الرصيد الافتتاحي + المشتريات - المبيعات)
 */
async function recalculateStocksInTx(tx) {
  const productsStore = tx.objectStore(STORES.PRODUCTS);
  const invoicesStore = tx.objectStore(STORES.INVOICES);
  const itemsStore = tx.objectStore(STORES.INVOICE_ITEMS);

  const [products, invoices, items] = await Promise.all([
    reqToPromise(productsStore.getAll()),
    reqToPromise(invoicesStore.getAll()),
    reqToPromise(itemsStore.getAll())
  ]);

  const activeInvoiceTypeMap = new Map();
  for (const inv of invoices) {
    if (inv.status === 'active') {
      activeInvoiceTypeMap.set(inv.id, inv.type);
    }
  }

  const stockMap = new Map();
  for (const p of products) {
    stockMap.set(p.id, 0);
  }

  for (const item of items) {
    const invType = activeInvoiceTypeMap.get(item.invoice_id);
    if (!invType) continue;
    const qty = Number(item.quantity) || 0;
    const current = stockMap.get(item.product_id) || 0;
    if (invType === 'purchase' || invType === 'opening_balance') {
      stockMap.set(item.product_id, current + qty);
    } else if (invType === 'sale') {
      stockMap.set(item.product_id, current - qty);
    }
  }

  for (const p of products) {
    const newStock = stockMap.get(p.id) || 0;
    if (p.current_stock !== newStock) {
      p.current_stock = newStock;
      productsStore.put(p);
    }
  }
}

/**
 * حفظ أو تعديل صنف
 * عند إضافة صنف جديد مع كمية ابتدائية > 0 يتم إنشاء حركة رصيد افتتاحي تلقائياً للحفاظ على تطابق الجرد
 */
export async function saveProduct(productData, initialStock = 0) {
  const db = await openDB();
  const isNew = !productData.id;

  const clean = {
    name: String(productData.name || '').trim(),
    model: String(productData.model || '').trim(),
    category: String(productData.category || 'أخرى').trim(),
    default_buy_price: Number(productData.default_buy_price) || 0,
    default_sell_price: Number(productData.default_sell_price) || 0,
    currency: productData.currency === 'SYP' ? 'SYP' : 'USD',
    current_stock: Number(productData.current_stock) || 0,
    created_at: productData.created_at || new Date().toISOString()
  };

  if (!clean.name) throw new Error('يرجى إدخال اسم الصنف');

  let savedId;
  const tx = db.transaction(STORES.PRODUCTS, 'readwrite');
  const store = tx.objectStore(STORES.PRODUCTS);
  if (isNew) {
    clean.current_stock = 0;
    savedId = await reqToPromise(store.add(clean));
  } else {
    const existing = await reqToPromise(store.get(Number(productData.id)));
    clean.id = Number(productData.id);
    clean.current_stock = existing ? existing.current_stock : clean.current_stock;
    clean.created_at = existing?.created_at || clean.created_at;
    await reqToPromise(store.put(clean));
    savedId = clean.id;
  }
  await txDone(tx);

  // إذا أدخل المستخدم كمية ابتدائية عند إنشاء الصنف، ننشئ لها فاتورة رصيد افتتاحي لضمان دقة سجل حركة الصنف
  const qty = Number(initialStock) || 0;
  if (isNew && qty > 0) {
    const settings = await getSettings();
    await createInvoice({
      type: 'opening_balance',
      party_id: null,
      invoice_date: new Date().toISOString(),
      currency: clean.currency,
      exchange_rate: settings.default_exchange_rate,
      paid_amount: 0,
      notes: `رصيد افتتاحي عند تعريف الصنف: ${clean.name}`,
      items: [
        {
          product_id: savedId,
          quantity: qty,
          unit_price: clean.default_buy_price,
          buy_price_at_moment: clean.default_buy_price,
          serial_numbers: ''
        }
      ]
    });
  }

  return savedId;
}

/**
 * حفظ أو تعديل عميل أو تاجر (مورد)
 */
export async function saveParty(partyData) {
  const db = await openDB();
  const clean = {
    name: String(partyData.name || '').trim(),
    phone: String(partyData.phone || '').trim(),
    type: partyData.type === 'supplier' ? 'supplier' : 'customer',
    notes: String(partyData.notes || '').trim(),
    created_at: partyData.created_at || new Date().toISOString()
  };

  if (!clean.name) throw new Error('يرجى إدخال الاسم');

  const tx = db.transaction(STORES.PARTIES, 'readwrite');
  const store = tx.objectStore(STORES.PARTIES);
  let savedId;
  if (partyData.id) {
    const existing = await reqToPromise(store.get(Number(partyData.id)));
    clean.id = Number(partyData.id);
    clean.created_at = existing?.created_at || clean.created_at;
    await reqToPromise(store.put(clean));
    savedId = clean.id;
  } else {
    savedId = await reqToPromise(store.add(clean));
  }
  await txDone(tx);
  return savedId;
}

/**
 * توليد رقم الفاتورة التسلسلي التالي
 */
async function getNextInvoiceNumber(invoicesStore) {
  const all = await reqToPromise(invoicesStore.getAll());
  let maxNum = 1000;
  for (const inv of all) {
    const n = Number(inv.invoice_number);
    if (!Number.isNaN(n) && n > maxNum) {
      maxNum = n;
    }
  }
  return maxNum + 1;
}

/**
 * إنشاء فاتورة جديدة (بيع | شراء | رصيد افتتاحي) وتحديث المخزون تلقائياً في معاملة واحدة
 */
export async function createInvoice(payload) {
  const items = Array.isArray(payload.items) ? payload.items : [];
  if (items.length === 0) {
    throw new Error('يجب إضافة صنف واحد على الأقل للفاتورة');
  }

  const type = ['sale', 'purchase', 'opening_balance'].includes(payload.type)
    ? payload.type
    : 'sale';
  const currency = payload.currency === 'SYP' ? 'SYP' : 'USD';
  const exchangeRate = Number(payload.exchange_rate) || 14500;

  let totalAmount = 0;
  const cleanItems = items.map((it) => {
    const quantity = Number(it.quantity) || 0;
    const unitPrice = Number(it.unit_price) || 0;
    const buyPriceAtMoment = Number(it.buy_price_at_moment) || 0;
    if (!it.product_id || quantity <= 0) {
      throw new Error('تأكد من اختيار الصنف وإدخال كمية أكبر من صفر');
    }
    totalAmount += quantity * unitPrice;
    return {
      product_id: Number(it.product_id),
      quantity,
      unit_price: roundByCurrency(unitPrice, currency),
      buy_price_at_moment: roundByCurrency(buyPriceAtMoment, currency),
      serial_numbers: String(it.serial_numbers || '').trim()
    };
  });

  totalAmount = roundByCurrency(totalAmount, currency);
  const paidAmount =
    type === 'opening_balance'
      ? 0
      : roundByCurrency(Math.max(0, Number(payload.paid_amount) || 0), currency);
  const remainingAmount =
    type === 'opening_balance'
      ? 0
      : roundByCurrency(Math.max(0, totalAmount - paidAmount), currency);

  const db = await openDB();
  const tx = db.transaction(
    [STORES.INVOICES, STORES.INVOICE_ITEMS, STORES.PRODUCTS],
    'readwrite'
  );
  const invoicesStore = tx.objectStore(STORES.INVOICES);
  const itemsStore = tx.objectStore(STORES.INVOICE_ITEMS);

  const invoiceNumber = await getNextInvoiceNumber(invoicesStore);
  const invoiceRecord = {
    invoice_number: invoiceNumber,
    type,
    party_id: payload.party_id ? Number(payload.party_id) : null,
    invoice_date: payload.invoice_date || new Date().toISOString(),
    currency,
    exchange_rate: exchangeRate,
    total_amount: totalAmount,
    paid_amount: paidAmount,
    remaining_amount: remainingAmount,
    status: 'active',
    notes: String(payload.notes || '').trim(),
    updated_at: null,
    cancelled_at: null,
    cancel_reason: ''
  };

  const invoiceId = await reqToPromise(invoicesStore.add(invoiceRecord));

  for (const item of cleanItems) {
    itemsStore.add({
      invoice_id: invoiceId,
      ...item
    });
  }

  await recalculateStocksInTx(tx);
  await txDone(tx);

  return { id: invoiceId, ...invoiceRecord, items: cleanItems };
}

/**
 * تعديل فاتورة فعالة مع إعادة احتساب المخزون بدقة (بدون حذف السجل الأصلي)
 */
export async function updateInvoice(invoiceId, payload) {
  const id = Number(invoiceId);
  const items = Array.isArray(payload.items) ? payload.items : [];
  if (items.length === 0) {
    throw new Error('يجب أن تحتوي الفاتورة على صنف واحد على الأقل');
  }

  const db = await openDB();
  const tx = db.transaction(
    [STORES.INVOICES, STORES.INVOICE_ITEMS, STORES.PRODUCTS],
    'readwrite'
  );
  const invoicesStore = tx.objectStore(STORES.INVOICES);
  const itemsStore = tx.objectStore(STORES.INVOICE_ITEMS);

  const existing = await reqToPromise(invoicesStore.get(id));
  if (!existing) throw new Error('الفاتورة غير موجودة');
  if (existing.status === 'cancelled') {
    throw new Error('لا يمكن تعديل فاتورة ملغاة');
  }

  const type = existing.type;
  const currency = payload.currency === 'SYP' ? 'SYP' : 'USD';
  const exchangeRate = Number(payload.exchange_rate) || existing.exchange_rate || 14500;

  let totalAmount = 0;
  const cleanItems = items.map((it) => {
    const quantity = Number(it.quantity) || 0;
    const unitPrice = Number(it.unit_price) || 0;
    const buyPriceAtMoment = Number(it.buy_price_at_moment) || 0;
    if (!it.product_id || quantity <= 0) {
      throw new Error('تأكد من اختيار الصنف وإدخال كمية أكبر من صفر');
    }
    totalAmount += quantity * unitPrice;
    return {
      product_id: Number(it.product_id),
      quantity,
      unit_price: roundByCurrency(unitPrice, currency),
      buy_price_at_moment: roundByCurrency(buyPriceAtMoment, currency),
      serial_numbers: String(it.serial_numbers || '').trim()
    };
  });

  totalAmount = roundByCurrency(totalAmount, currency);
  const paidAmount =
    type === 'opening_balance'
      ? 0
      : roundByCurrency(Math.max(0, Number(payload.paid_amount) || 0), currency);
  const remainingAmount =
    type === 'opening_balance'
      ? 0
      : roundByCurrency(Math.max(0, totalAmount - paidAmount), currency);

  const updated = {
    ...existing,
    party_id: payload.party_id ? Number(payload.party_id) : null,
    invoice_date: payload.invoice_date || existing.invoice_date,
    currency,
    exchange_rate: exchangeRate,
    total_amount: totalAmount,
    paid_amount: paidAmount,
    remaining_amount: remainingAmount,
    notes: String(payload.notes || '').trim(),
    updated_at: new Date().toISOString()
  };

  invoicesStore.put(updated);

  // استبدال تفاصيل الفاتورة القديمة بالجديدة
  const idx = itemsStore.index('invoice_id');
  const oldItems = await reqToPromise(idx.getAll(id));
  for (const old of oldItems) {
    itemsStore.delete(old.id);
  }
  for (const item of cleanItems) {
    itemsStore.add({
      invoice_id: id,
      ...item
    });
  }

  await recalculateStocksInTx(tx);
  await txDone(tx);

  return { ...updated, items: cleanItems };
}

/**
 * إلغاء / مرتجع فاتورة (القاعدة المحاسبية الصارمة: لا حذف نهائي إطلاقاً)
 * تبقى الفاتورة مسجلة في السجل بحالة cancelled ويُعاد ضبط المخزون تلقائياً
 */
export async function cancelInvoice(invoiceId, reason = '') {
  const id = Number(invoiceId);
  const db = await openDB();
  const tx = db.transaction(
    [STORES.INVOICES, STORES.INVOICE_ITEMS, STORES.PRODUCTS],
    'readwrite'
  );
  const invoicesStore = tx.objectStore(STORES.INVOICES);
  const existing = await reqToPromise(invoicesStore.get(id));

  if (!existing) throw new Error('الفاتورة غير موجودة');
  if (existing.status === 'cancelled') return existing;

  existing.status = 'cancelled';
  existing.cancelled_at = new Date().toISOString();
  existing.cancel_reason = String(reason || '').trim() || 'إلغاء / مرتجع';
  invoicesStore.put(existing);

  await recalculateStocksInTx(tx);
  await txDone(tx);
  return existing;
}

/**
 * تسجيل سند قبض (من زبون) أو سند دفع (لتاجر)
 * يدعم الدفع بنفس عملة الدين أو بعملة مختلفة مع تحويل دقيق بسعر الصرف
 */
export async function addPayment(payload) {
  const partyId = Number(payload.party_id);
  if (!partyId) throw new Error('يرجى اختيار الزبون أو التاجر');

  const direction = payload.direction === 'out' ? 'out' : 'in';
  const currency = payload.currency === 'SYP' ? 'SYP' : 'USD';
  const targetDebtCurrency = payload.target_debt_currency === 'SYP' ? 'SYP' : 'USD';
  const amount = roundByCurrency(Number(payload.amount) || 0, currency);
  if (amount <= 0) throw new Error('يرجى إدخال مبلغ أكبر من صفر');

  const exchangeRate = Number(payload.exchange_rate) || 14500;
  let convertedAmount = amount;

  if (currency !== targetDebtCurrency) {
    if (exchangeRate <= 0) throw new Error('يرجى إدخال سعر صرف صحيح');
    if (currency === 'SYP' && targetDebtCurrency === 'USD') {
      // الدين بالدولار والدفع بالليرة السورية
      convertedAmount = roundByCurrency(amount / exchangeRate, 'USD');
    } else if (currency === 'USD' && targetDebtCurrency === 'SYP') {
      // الدين بالليرة السورية والدفع بالدولار
      convertedAmount = roundByCurrency(amount * exchangeRate, 'SYP');
    }
  }

  const record = {
    party_id: partyId,
    direction,
    amount,
    currency,
    target_debt_currency: targetDebtCurrency,
    exchange_rate: currency === targetDebtCurrency ? 1 : exchangeRate,
    converted_amount: convertedAmount,
    payment_date: payload.payment_date || new Date().toISOString(),
    notes: String(payload.notes || '').trim()
  };

  const db = await openDB();
  const tx = db.transaction(STORES.PAYMENTS, 'readwrite');
  const id = await reqToPromise(tx.objectStore(STORES.PAYMENTS).add(record));
  await txDone(tx);
  return { id, ...record };
}

/**
 * حفظ أو تعديل مصروف يومي
 */
export async function saveExpense(payload) {
  const title = String(payload.title || '').trim();
  if (!title) throw new Error('يرجى إدخال بيان المصروف');

  const currency = payload.currency === 'SYP' ? 'SYP' : 'USD';
  const amount = roundByCurrency(Number(payload.amount) || 0, currency);
  if (amount <= 0) throw new Error('يرجى إدخال قيمة مصروف أكبر من صفر');

  const record = {
    title,
    amount,
    currency,
    expense_date: payload.expense_date || new Date().toISOString(),
    notes: String(payload.notes || '').trim()
  };

  const db = await openDB();
  const tx = db.transaction(STORES.EXPENSES, 'readwrite');
  const store = tx.objectStore(STORES.EXPENSES);
  let id;
  if (payload.id) {
    record.id = Number(payload.id);
    await reqToPromise(store.put(record));
    id = record.id;
  } else {
    id = await reqToPromise(store.add(record));
  }
  await txDone(tx);
  return { ...record, id };
}

/**
 * حذف مصروف (المصاريف ليست فواتير مخزنية، يمكن حذفها عند الخطأ)
 */
export async function deleteExpense(id) {
  const db = await openDB();
  const tx = db.transaction(STORES.EXPENSES, 'readwrite');
  tx.objectStore(STORES.EXPENSES).delete(Number(id));
  await txDone(tx);
}

/**
 * جلب لقطة كاملة لجميع الجداول (للتحليل والتقارير السريعة والنسخ الاحتياطي)
 */
export async function getAllData() {
  const [products, parties, invoices, invoice_items, payments, expenses, settings] =
    await Promise.all([
      getAll(STORES.PRODUCTS),
      getAll(STORES.PARTIES),
      getAll(STORES.INVOICES),
      getAll(STORES.INVOICE_ITEMS),
      getAll(STORES.PAYMENTS),
      getAll(STORES.EXPENSES),
      getSettings()
    ]);

  return {
    products,
    parties,
    invoices,
    invoice_items,
    payments,
    expenses,
    settings
  };
}

/**
 * استعادة نسخة احتياطية كاملة بأمان في معاملة واحدة وإعادة احتساب المخزون
 */
export async function importAllData(snapshot) {
  if (!snapshot || typeof snapshot !== 'object') {
    throw new Error('ملف النسخة الاحتياطية غير صالح');
  }

  const requiredArrays = ['products', 'parties', 'invoices', 'invoice_items', 'payments', 'expenses'];
  for (const key of requiredArrays) {
    if (!Array.isArray(snapshot[key])) {
      throw new Error(`الملف ناقص أو تالف (الجدول ${key} غير موجود)`);
    }
  }

  const db = await openDB();
  const allStoreNames = Object.values(STORES);
  const tx = db.transaction(allStoreNames, 'readwrite');

  // تفريغ الجداول
  for (const name of allStoreNames) {
    tx.objectStore(name).clear();
  }

  // تعبئة البيانات المستعادة مع الحفاظ على المعرفات الأصلية
  for (const key of requiredArrays) {
    const store = tx.objectStore(key);
    for (const item of snapshot[key]) {
      store.put(item);
    }
  }

  // استعادة الإعدادات
  const settingsStore = tx.objectStore(STORES.SETTINGS);
  const mergedSettings = { ...DEFAULT_SETTINGS, ...(snapshot.settings || {}) };
  for (const [k, v] of Object.entries(mergedSettings)) {
    settingsStore.put({ key: k, value: v });
  }

  await recalculateStocksInTx(tx);
  await txDone(tx);
}

/**
 * مسح جميع البيانات (تصفير التطبيق قبل التسليم)
 */
export async function clearAllData() {
  const db = await openDB();
  const allStoreNames = Object.values(STORES);
  const tx = db.transaction(allStoreNames, 'readwrite');
  for (const name of allStoreNames) {
    tx.objectStore(name).clear();
  }
  const settingsStore = tx.objectStore(STORES.SETTINGS);
  for (const [k, v] of Object.entries(DEFAULT_SETTINGS)) {
    settingsStore.put({ key: k, value: v });
  }
  await txDone(tx);
}

/**
 * تحميل بيانات تجريبية واقعية لمحل كهربائيات (وكيل الحافظ) لتجربة كافة الميزات
 */
export async function loadDemoData() {
  await clearAllData();
  await saveSettings({
    shop_name: 'محل كهربائيات - وكيل الحافظ',
    shop_phone: '0944123456',
    default_exchange_rate: 14500,
    low_stock_threshold: 2
  });

  // 1. الأصناف
  const pFridge = await saveProduct({
    name: 'براد الحافظ نوفروست 22 قدم',
    model: 'HF-NF22-SL',
    category: 'برادات',
    default_buy_price: 540,
    default_sell_price: 620,
    currency: 'USD'
  });
  const pWasher = await saveProduct({
    name: 'غسالة الحافظ أوتوماتيك 8 كيلو إنفرتر',
    model: 'HF-WM8-INV',
    category: 'غسالات',
    default_buy_price: 360,
    default_sell_price: 425,
    currency: 'USD'
  });
  const pScreen = await saveProduct({
    name: 'شاشة الحافظ سمارت 50 بوصة 4K',
    model: 'HF-TV50-4K',
    category: 'شاشات',
    default_buy_price: 270,
    default_sell_price: 330,
    currency: 'USD'
  });
  const pAC = await saveProduct({
    name: 'مكيف الحافظ إنفرتر 1.5 طن',
    model: 'HF-AC15-INV',
    category: 'مكيفات',
    default_buy_price: 410,
    default_sell_price: 485,
    currency: 'USD'
  });
  const pFan = await saveProduct({
    name: 'مروحة عمودية الحافظ مع بطارية شحن',
    model: 'HF-FAN16-BAT',
    category: 'مراوح',
    default_buy_price: 620000,
    default_sell_price: 780000,
    currency: 'SYP'
  });
  const pMicrowave = await saveProduct({
    name: 'ميكروويف الحافظ ديجيتال 25 لتر',
    model: 'HF-MW25-DG',
    category: 'أجهزة صغيرة',
    default_buy_price: 85,
    default_sell_price: 110,
    currency: 'USD'
  });

  // 2. التجار والزبائن
  const supHafez = await saveParty({
    name: 'شركة الحافظ للأجهزة الكهربائية (الموزع الرئيسي)',
    phone: '0115551000',
    type: 'supplier',
    notes: 'الوكيل والمورد الأساسي - حساب بالدولار'
  });
  const supNour = await saveParty({
    name: 'مؤسسة النور للتجارة الكهربائية',
    phone: '0933221144',
    type: 'supplier',
    notes: 'مورد مراوح وأجهزة صغيرة بالليرة السورية'
  });
  const custAhmad = await saveParty({
    name: 'أحمد العلي',
    phone: '0944778899',
    type: 'customer',
    notes: 'زبون دائم - دفع على دفعات'
  });
  const custSamer = await saveParty({
    name: 'سامر الخالد',
    phone: '0955112233',
    type: 'customer',
    notes: 'اشترى تجهيز منزل كامل'
  });
  const custHuda = await saveParty({
    name: 'أم كريم (هدى السالم)',
    phone: '0966889900',
    type: 'customer',
    notes: ''
  });

  const now = Date.now();
  const daysAgo = (d, hour = 11) => {
    const dt = new Date(now - d * 86400000);
    dt.setHours(hour, 15, 0, 0);
    return dt.toISOString();
  };

  // 3. فاتورة رصيد افتتاحي (جرد البداية قبل 12 يوم)
  await createInvoice({
    type: 'opening_balance',
    party_id: null,
    invoice_date: daysAgo(12, 9),
    currency: 'USD',
    exchange_rate: 14500,
    paid_amount: 0,
    notes: 'جرد البداية - بضاعة موجودة في المحل عند بدء الاستخدام',
    items: [
      { product_id: pFridge, quantity: 3, unit_price: 540, buy_price_at_moment: 540, serial_numbers: '' },
      { product_id: pWasher, quantity: 4, unit_price: 360, buy_price_at_moment: 360, serial_numbers: '' },
      { product_id: pMicrowave, quantity: 2, unit_price: 85, buy_price_at_moment: 85, serial_numbers: '' }
    ]
  });

  // 4. فواتير شراء من التجار
  await createInvoice({
    type: 'purchase',
    party_id: supHafez,
    invoice_date: daysAgo(8, 10),
    currency: 'USD',
    exchange_rate: 14500,
    paid_amount: 2000,
    notes: 'تنزيل دفعة بضاعة من شركة الحافظ',
    items: [
      { product_id: pScreen, quantity: 5, unit_price: 270, buy_price_at_moment: 270, serial_numbers: '' },
      { product_id: pAC, quantity: 4, unit_price: 410, buy_price_at_moment: 410, serial_numbers: '' }
    ]
  });

  await createInvoice({
    type: 'purchase',
    party_id: supNour,
    invoice_date: daysAgo(6, 12),
    currency: 'SYP',
    exchange_rate: 14500,
    paid_amount: 3000000,
    notes: 'دفعة مراوح شحن بالليرة السورية',
    items: [
      { product_id: pFan, quantity: 8, unit_price: 620000, buy_price_at_moment: 620000, serial_numbers: '' }
    ]
  });

  // 5. فواتير مبيعات (بعضها نقدي وبعضها بالدين مع أرقام تسلسلية للكفالة)
  await createInvoice({
    type: 'sale',
    party_id: custAhmad,
    invoice_date: daysAgo(5, 14),
    currency: 'USD',
    exchange_rate: 14500,
    paid_amount: 400,
    notes: 'كفالة شركة الحافظ لمدة سنتين',
    items: [
      { product_id: pFridge, quantity: 1, unit_price: 620, buy_price_at_moment: 540, serial_numbers: 'HF-NF22-88412' },
      { product_id: pMicrowave, quantity: 1, unit_price: 110, buy_price_at_moment: 85, serial_numbers: 'HF-MW25-33091' }
    ]
  });

  await createInvoice({
    type: 'sale',
    party_id: custSamer,
    invoice_date: daysAgo(2, 16),
    currency: 'USD',
    exchange_rate: 14500,
    paid_amount: 700,
    notes: 'متبقي عليه دفعة آخر الشهر',
    items: [
      { product_id: pWasher, quantity: 1, unit_price: 425, buy_price_at_moment: 360, serial_numbers: 'HF-WM8-55102' },
      { product_id: pScreen, quantity: 1, unit_price: 330, buy_price_at_moment: 270, serial_numbers: 'HF-TV50-90124' },
      { product_id: pAC, quantity: 1, unit_price: 485, buy_price_at_moment: 410, serial_numbers: 'HF-AC15-77401' }
    ]
  });

  await createInvoice({
    type: 'sale',
    party_id: custHuda,
    invoice_date: daysAgo(0, 11),
    currency: 'SYP',
    exchange_rate: 14500,
    paid_amount: 1560000,
    notes: 'مبيع نقدي اليوم',
    items: [
      { product_id: pFan, quantity: 2, unit_price: 780000, buy_price_at_moment: 620000, serial_numbers: 'HF-FAN-1021, HF-FAN-1022' }
    ]
  });

  // فاتورة مبيع اليوم بالدولار (تظهر في التقرير اليومي وتجعل الميكروويف بنقص مخزون)
  await createInvoice({
    type: 'sale',
    party_id: null,
    invoice_date: daysAgo(0, 13),
    currency: 'USD',
    exchange_rate: 14500,
    paid_amount: 440,
    notes: 'زبون نقدي عام',
    items: [
      { product_id: pScreen, quantity: 1, unit_price: 330, buy_price_at_moment: 270, serial_numbers: 'HF-TV50-90188' },
      { product_id: pMicrowave, quantity: 1, unit_price: 110, buy_price_at_moment: 85, serial_numbers: 'HF-MW25-33099' }
    ]
  });

  // 6. سند قبض بعملة مختلفة (أحمد عليه دين بالدولار وسدد بالليرة السورية!)
  await addPayment({
    party_id: custAhmad,
    direction: 'in',
    amount: 1450000,
    currency: 'SYP',
    target_debt_currency: 'USD',
    exchange_rate: 14500,
    payment_date: daysAgo(1, 17),
    notes: 'دفعة بالليرة السورية على حساب دين الدولار (معادل 100$)'
  });

  // سند دفع لتاجر (شركة الحافظ)
  await addPayment({
    party_id: supHafez,
    direction: 'out',
    amount: 500,
    currency: 'USD',
    target_debt_currency: 'USD',
    exchange_rate: 14500,
    payment_date: daysAgo(3, 12),
    notes: 'دفعة على الحساب للمندوب'
  });

  // 7. مصاريف يومية
  await saveExpense({
    title: 'أجرة نقل وتنزيل بضاعة',
    amount: 250000,
    currency: 'SYP',
    expense_date: daysAgo(2, 10),
    notes: 'سيارة نقل برادات'
  });
  await saveExpense({
    title: 'فاتورة كهرباء وأمبيرات',
    amount: 350000,
    currency: 'SYP',
    expense_date: daysAgo(0, 10),
    notes: 'اشتراك أمبيرات أسبوعي'
  });
  await saveExpense({
    title: 'صيانة بسيطة وضيافة زبائن',
    amount: 15,
    currency: 'USD',
    expense_date: daysAgo(0, 12),
    notes: ''
  });
}
