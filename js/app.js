/**
 * js/app.js
 * المتحكم الرئيسي للتطبيق - محل كهربائيات (وكيل الحافظ)
 * يدعم العمل المحلي (IndexedDB) + ربط الفرعين والمزامنة السحابية الفورية (Firebase Firestore Offline-First)
 */

import {
  openDB,
  getAllData,
  saveSettings,
  saveProduct,
  saveParty,
  createInvoice,
  updateInvoice,
  cancelInvoice,
  addPayment,
  saveExpense,
  deleteExpense,
  importAllData,
  roundByCurrency
} from './db.js';

import {
  formatMoney,
  formatDateAr,
  formatDateTimeAr,
  getLocalDateKey,
  getLocalMonthKey,
  getDateRange,
  filterDataByBranch,
  computePartyBalances,
  computeEconomicReport,
  computeProductMovement,
  getPartyStatement
} from './reports.js';

import {
  formatInvoiceShareText,
  shareTextViaNativeOrWhatsApp,
  shareOrDownloadInvoiceImage,
  exportBackupJSON,
  parseBackupFile,
  formatPaperLedgerText
} from './backup.js';

import {
  initCloudSync,
  getCloudStatus,
  getCloudDataset,
  signInWithGoogle,
  signOutCloud,
  createOwnerShop,
  updateShopSettingsCloud,
  cloudSaveProduct,
  cloudSaveParty,
  cloudCreateInvoice,
  cloudUpdateInvoice,
  cloudCancelInvoice,
  cloudAddPayment,
  cloudSaveExpense,
  cloudDeleteExpense,
  uploadLocalDataToCloud
} from './cloud.js';

const state = {
  rawData: null,        // كامل البيانات (محلي أو سحابي لكل الفروع المتاحة)
  data: null,           // البيانات المصفاة حسب الفرع المختار حالياً
  localSnapshot: null,  // لقطة محلية لمعرفة إن كان هناك بيانات محلية لرفعها للسحابة
  cloud: getCloudStatus(),
  branchFilter: 'all',  // 'all' | 'branch_1' | 'branch_2'
  activeTab: 'home',
  homePeriod: 'daily',
  customStart: '',
  customEnd: '',
  invoiceFilter: 'all',
  invoiceSearch: '',
  stockCategory: 'all',
  stockSearch: '',
  partiesSubtab: 'customers',
  partySearch: '',
  partyOnlyDebt: false,
  paperPeriod: 'daily',
  pendingRestore: null,
  inlinePartyCallback: null,
  deferredInstallPrompt: null,
  notifiedInSession: new Set(),
  activeReminders: [],
  authFallbackLink: false
};

const INVOICE_TYPE_LABEL = {
  sale: 'فاتورة بيع',
  purchase: 'فاتورة شراء',
  opening_balance: 'رصيد افتتاحي'
};

// ==================== أدوات مساعدة للواجهة ====================
function $(id) {
  return document.getElementById(id);
}

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function toDatetimeLocalValue(isoStr = null) {
  const d = isoStr ? new Date(isoStr) : new Date();
  if (Number.isNaN(d.getTime())) return toDatetimeLocalValue();
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function showToast(message, type = 'info', duration = 3400) {
  const container = $('toast-container');
  const el = document.createElement('div');
  el.className = `toast ${type}`;
  el.textContent = message;
  container.appendChild(el);
  setTimeout(() => {
    el.style.opacity = '0';
    el.style.transition = 'opacity 0.25s ease';
    setTimeout(() => el.remove(), 260);
  }, duration);
}

function openModal(id) {
  const el = $(id);
  if (el) {
    el.classList.remove('hidden');
    document.body.style.overflow = 'hidden';
  }
}

function closeModal(id) {
  const el = $(id);
  if (el) el.classList.add('hidden');
  const anyOpen = document.querySelector('.modal:not(.hidden)');
  if (!anyOpen) {
    document.body.style.overflow = '';
  }
}

function isCloudMode() {
  return Boolean(state.cloud && state.cloud.isActive);
}

function getBranchLabel(branchId) {
  const s = state.rawData?.settings || {};
  if (branchId === 'branch_2') return s.branch2_name || 'الفرع الثاني';
  return s.branch1_name || 'الفرع الرئيسي';
}

function getEffectiveWriteBranch(explicitSelectId = null) {
  if (!isCloudMode()) return 'branch_1';
  if (state.cloud.lockedBranchId) return state.cloud.lockedBranchId;
  if (state.branchFilter === 'branch_1' || state.branchFilter === 'branch_2') {
    return state.branchFilter;
  }
  if (explicitSelectId && $(explicitSelectId)) {
    return $(explicitSelectId).value === 'branch_2' ? 'branch_2' : 'branch_1';
  }
  return 'branch_1';
}

function shouldHideProfit() {
  if (!isCloudMode()) return false;
  if (state.cloud.isOwner) return false;
  return Boolean(state.rawData?.settings?.hide_profit_for_staff ?? true);
}

function populateBranchSelectElement(selectId, defaultBranch = 'branch_1') {
  const sel = $(selectId);
  if (!sel) return;
  const b1 = getBranchLabel('branch_1');
  const b2 = getBranchLabel('branch_2');
  sel.innerHTML = `
    <option value="branch_1" ${defaultBranch === 'branch_1' ? 'selected' : ''}>1️⃣ ${escapeHtml(b1)}</option>
    <option value="branch_2" ${defaultBranch === 'branch_2' ? 'selected' : ''}>2️⃣ ${escapeHtml(b2)}</option>
  `;
}

// ==================== تحديث البيانات وإعادة الرسم ====================
async function refreshData() {
  state.localSnapshot = await getAllData();
  state.cloud = getCloudStatus();

  if (isCloudMode()) {
    if (state.cloud.lockedBranchId) {
      state.branchFilter = state.cloud.lockedBranchId;
    }
    state.rawData = getCloudDataset(state.localSnapshot.settings);
    state.data = filterDataByBranch(state.rawData, state.branchFilter);
  } else {
    state.branchFilter = 'all';
    state.rawData = state.localSnapshot;
    state.data = state.localSnapshot;
  }

  updateHeaderInfo();
  renderBranchSwitcherBar();
  renderCurrentView();
  checkAndRenderReminders();
}

function updateHeaderInfo() {
  const s = state.data.settings;
  $('header-shop-name').textContent = s.shop_name || 'محل كهربائيات - وكيل الحافظ';
  $('header-rate-pill').textContent = `1$ = ${Number(s.default_exchange_rate || 14500).toLocaleString('en-US')} ل.س`;
  updateOnlineStatus();
}

function updateOnlineStatus() {
  const pill = $('offline-status-pill');
  if (!pill) return;
  if (isCloudMode()) {
    if (navigator.onLine) {
      pill.textContent = '☁️ متزامن سحابياً';
      pill.classList.remove('is-offline');
    } else {
      pill.textContent = '⚡ محفوظ محلياً (سيُزامن عند عودة النت)';
      pill.classList.add('is-offline');
    }
  } else if (navigator.onLine) {
    pill.textContent = '● محلي بدون إنترنت';
    pill.classList.remove('is-offline');
  } else {
    pill.textContent = '● وضع عدم الاتصال (Offline)';
    pill.classList.add('is-offline');
  }
}

function renderBranchSwitcherBar() {
  const bar = $('branch-switcher-bar');
  const content = $('branch-switcher-content');
  if (!bar || !content) return;

  if (!isCloudMode()) {
    bar.classList.add('hidden');
    content.innerHTML = '';
    return;
  }

  bar.classList.remove('hidden');
  const b1 = escapeHtml(getBranchLabel('branch_1'));
  const b2 = escapeHtml(getBranchLabel('branch_2'));

  if (state.cloud.isOwner) {
    content.innerHTML = `
      <div class="branch-pills" id="owner-branch-pills">
        <button type="button" class="branch-pill ${state.branchFilter === 'all' ? 'active' : ''}" data-branch-filter="all">
          🏢 الكل (الفرعين)
        </button>
        <button type="button" class="branch-pill ${state.branchFilter === 'branch_1' ? 'active' : ''}" data-branch-filter="branch_1">
          1️⃣ ${b1}
        </button>
        <button type="button" class="branch-pill ${state.branchFilter === 'branch_2' ? 'active' : ''}" data-branch-filter="branch_2">
          2️⃣ ${b2}
        </button>
      </div>
    `;
  } else {
    const myBranchName = escapeHtml(getBranchLabel(state.cloud.lockedBranchId));
    content.innerHTML = `
      <div class="staff-branch-banner">
        <span>📍 الفرع المتصل: ${myBranchName}</span>
        <span style="font-size:0.75rem; color:var(--green);">☁️ مرتبط بحساب المدير</span>
      </div>
    `;
  }
}

function switchTab(tabName) {
  state.activeTab = tabName;
  document.querySelectorAll('.tab-view').forEach((v) => v.classList.remove('active'));
  const target = $(`view-${tabName}`);
  if (target) target.classList.add('active');

  document.querySelectorAll('.bottom-nav .nav-item').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.tab === tabName);
  });

  window.scrollTo({ top: 0, behavior: 'instant' });
  renderCurrentView();
}

function renderCurrentView() {
  if (!state.data) return;
  if (state.activeTab === 'home') renderHome();
  else if (state.activeTab === 'invoices') renderInvoices();
  else if (state.activeTab === 'stock') renderStock();
  else if (state.activeTab === 'parties') renderParties();
}

// ==================== 1. الرئيسية (الجدول الاقتصادي) ====================
function renderHome() {
  const { start, end, label } = getDateRange(state.homePeriod, state.customStart, state.customEnd);
  const report = computeEconomicReport(state.data, start, end);
  const hideProfit = shouldHideProfit();

  const branchSuffix = isCloudMode()
    ? state.branchFilter === 'all'
      ? ' — جميع الفروع'
      : ` — ${getBranchLabel(state.branchFilter)}`
    : '';
  $('home-period-label').textContent = `${label}${branchSuffix}`;

  // مقارنة الفرعين للمدير عند عرض الكل
  const compareCard = $('home-branch-compare-card');
  const compareGrid = $('home-branch-compare-grid');
  if (isCloudMode() && state.cloud.isOwner && state.branchFilter === 'all') {
    const rep1 = computeEconomicReport(filterDataByBranch(state.rawData, 'branch_1'), start, end);
    const rep2 = computeEconomicReport(filterDataByBranch(state.rawData, 'branch_2'), start, end);
    compareCard.classList.remove('hidden');
    compareGrid.innerHTML = `
      <div class="branch-mini-card" data-branch-filter="branch_1">
        <h4>1️⃣ ${escapeHtml(getBranchLabel('branch_1'))}</h4>
        <div class="branch-mini-row"><span>المبيعات ($):</span><strong>${formatMoney(rep1.sales.USD, 'USD')}</strong></div>
        <div class="branch-mini-row"><span>المبيعات (ل.س):</span><strong>${formatMoney(rep1.sales.SYP, 'SYP')}</strong></div>
        <div class="branch-mini-row"><span>صافي الربح:</span><strong style="color:var(--green);">${formatMoney(rep1.netProfit.USD, 'USD')}</strong></div>
      </div>
      <div class="branch-mini-card" data-branch-filter="branch_2">
        <h4>2️⃣ ${escapeHtml(getBranchLabel('branch_2'))}</h4>
        <div class="branch-mini-row"><span>المبيعات ($):</span><strong>${formatMoney(rep2.sales.USD, 'USD')}</strong></div>
        <div class="branch-mini-row"><span>المبيعات (ل.س):</span><strong>${formatMoney(rep2.sales.SYP, 'SYP')}</strong></div>
        <div class="branch-mini-row"><span>صافي الربح:</span><strong style="color:var(--green);">${formatMoney(rep2.netProfit.USD, 'USD')}</strong></div>
      </div>
    `;
  } else {
    compareCard.classList.add('hidden');
  }

  // إخفاء صافي الربح عن الموظفين إن اختار المدير ذلك
  $('home-profit-hero-card').classList.toggle('hidden', hideProfit);
  if (!hideProfit) {
    $('stat-net-profit-usd').textContent = formatMoney(report.netProfit.USD, 'USD');
    $('stat-net-profit-syp').textContent = formatMoney(report.netProfit.SYP, 'SYP');
    $('home-gross-profit-note').textContent =
      `الربح الإجمالي قبل المصاريف: ${formatMoney(report.grossProfit.USD, 'USD')} | ${formatMoney(report.grossProfit.SYP, 'SYP')}`;
  }

  $('stat-sales-usd').textContent = formatMoney(report.sales.USD, 'USD');
  $('stat-sales-syp').textContent = formatMoney(report.sales.SYP, 'SYP');
  $('stat-sales-count').textContent = `${report.counts.sales} فاتورة مبيع`;

  $('stat-purchases-usd').textContent = formatMoney(report.purchases.USD, 'USD');
  $('stat-purchases-syp').textContent = formatMoney(report.purchases.SYP, 'SYP');
  $('stat-purchases-count').textContent = `${report.counts.purchases} فاتورة شراء`;

  $('stat-expenses-usd').textContent = formatMoney(report.expenses.USD, 'USD');
  $('stat-expenses-syp').textContent = formatMoney(report.expenses.SYP, 'SYP');
  $('stat-expenses-count').textContent = `${report.counts.expenses} مصروف`;

  $('stat-cashin-usd').textContent = formatMoney(report.cashIn.USD, 'USD');
  $('stat-cashin-syp').textContent = formatMoney(report.cashIn.SYP, 'SYP');

  $('stat-receivables-usd').textContent = formatMoney(report.totalReceivables.USD, 'USD');
  $('stat-receivables-syp').textContent = formatMoney(report.totalReceivables.SYP, 'SYP');

  $('stat-payables-usd').textContent = formatMoney(report.totalPayables.USD, 'USD');
  $('stat-payables-syp').textContent = formatMoney(report.totalPayables.SYP, 'SYP');

  // تنبيه نقص المخزون
  const lowCard = $('home-low-stock-card');
  const lowList = $('home-low-stock-list');
  if (report.lowStockProducts.length > 0) {
    lowCard.classList.remove('hidden');
    lowList.innerHTML = report.lowStockProducts
      .map(
        (p) =>
          `<button type="button" class="low-chip" data-open-ledger="${escapeHtml(p.id)}">
            ${escapeHtml(p.name)} (المتبقي: ${p.current_stock})
          </button>`
      )
      .join('');
  } else {
    lowCard.classList.add('hidden');
  }

  // قائمة مصاريف الفترة
  const expList = $('home-expenses-list');
  const sortedExp = [...report.periodExpenses].sort(
    (a, b) => new Date(b.expense_date) - new Date(a.expense_date)
  );
  const canDeleteExpense = !isCloudMode() || state.cloud.isOwner;
  if (sortedExp.length === 0) {
    expList.innerHTML = `<div class="muted" style="text-align:center; padding:8px 0;">لا توجد مصاريف مسجلة في هذه الفترة</div>`;
  } else {
    expList.innerHTML = sortedExp
      .map(
        (exp) => `
        <div class="simple-row">
          <div class="simple-row-info">
            <strong>${escapeHtml(exp.title)}</strong>
            <small>
              ${isCloudMode() && state.branchFilter === 'all' ? `[${escapeHtml(getBranchLabel(exp.branchId))}] • ` : ''}
              ${formatDateTimeAr(exp.expense_date)}${exp.notes ? ` • ${escapeHtml(exp.notes)}` : ''}
            </small>
          </div>
          <div class="simple-row-right">
            <span class="expense-amt">${formatMoney(exp.amount, exp.currency)}</span>
            ${canDeleteExpense ? `<button type="button" class="btn-remove-row" data-del-expense="${escapeHtml(exp.id)}" title="حذف المصروف">✕</button>` : ''}
          </div>
        </div>`
      )
      .join('');
  }

  // بطاقة الترحيب إذا كانت قاعدة البيانات فارغة تماماً
  const isEmpty =
    state.data.products.length === 0 &&
    state.data.invoices.length === 0 &&
    state.data.parties.length === 0;
  $('empty-welcome-card').classList.toggle('hidden', !isEmpty);
}

// ==================== 2. الفواتير ====================
function renderInvoices() {
  const prodMap = new Map(state.data.products.map((p) => [String(p.id), p]));
  const partyMap = new Map(state.data.parties.map((p) => [String(p.id), p]));
  const itemsByInv = new Map();
  for (const it of state.data.invoice_items) {
    const k = String(it.invoice_id);
    if (!itemsByInv.has(k)) itemsByInv.set(k, []);
    itemsByInv.get(k).push(it);
  }

  const q = state.invoiceSearch.trim().toLowerCase();
  const filtered = state.data.invoices
    .filter((inv) => {
      if (state.invoiceFilter === 'cancelled') {
        if (inv.status !== 'cancelled') return false;
      } else if (state.invoiceFilter === 'debt') {
        if (inv.status !== 'active' || Number(inv.remaining_amount) <= 0) return false;
      } else if (state.invoiceFilter !== 'all') {
        if (inv.type !== state.invoiceFilter) return false;
      }

      if (!q) return true;
      const party = inv.party_id ? partyMap.get(String(inv.party_id)) : null;
      const items = itemsByInv.get(String(inv.id)) || [];
      const hay = [
        String(inv.invoice_number),
        party?.name || '',
        party?.phone || '',
        inv.notes || '',
        ...items.map((it) => `${prodMap.get(String(it.product_id))?.name || ''} ${it.serial_numbers || ''}`)
      ]
        .join(' ')
        .toLowerCase();
      return hay.includes(q);
    })
    .sort((a, b) => new Date(b.invoice_date) - new Date(a.invoice_date) || String(b.id).localeCompare(String(a.id)));

  const listEl = $('invoices-list');
  if (filtered.length === 0) {
    listEl.innerHTML = `
      <div class="empty-state">
        <div class="empty-ico">🧾</div>
        <strong>لا توجد فواتير مطابقة</strong>
        <p class="muted">اضغط على "فاتورة بيع" أو "فاتورة شراء" أو "جرد بداية" لإضافة أول فاتورة.</p>
      </div>`;
    return;
  }

  const showBranchBadge = isCloudMode() && state.branchFilter === 'all';

  listEl.innerHTML = filtered
    .map((inv) => {
      const party = inv.party_id ? partyMap.get(String(inv.party_id)) : null;
      const items = itemsByInv.get(String(inv.id)) || [];
      const isCancelled = inv.status === 'cancelled';
      const typeBadgeClass =
        inv.type === 'sale'
          ? 'badge-sale'
          : inv.type === 'purchase'
            ? 'badge-purchase'
            : 'badge-opening';
      const partyLabel =
        inv.type === 'opening_balance'
          ? 'جرد بداية للمخزن'
          : party
            ? party.name
            : inv.type === 'sale'
              ? 'زبون نقدي عام'
              : 'مورد غير محدد';

      const itemsPreview = items
        .map((it) => {
          const p = prodMap.get(String(it.product_id));
          return `${p ? p.name : 'صنف'} (×${it.quantity})`;
        })
        .join(' • ');

      const hasSerials = items.some((it) => it.serial_numbers);

      return `
      <article class="entity-card ${isCancelled ? 'is-cancelled' : ''}">
        <div class="entity-top">
          <div>
            <h4 class="entity-title">${INVOICE_TYPE_LABEL[inv.type]} #${inv.invoice_number}</h4>
            <div class="entity-sub">👤 ${escapeHtml(partyLabel)} • ${formatDateTimeAr(inv.invoice_date)}</div>
          </div>
          <div class="badges-row">
            ${showBranchBadge ? `<span class="badge badge-branch">🏢 ${escapeHtml(getBranchLabel(inv.branchId))}</span>` : ''}
            <span class="badge ${typeBadgeClass}">${INVOICE_TYPE_LABEL[inv.type]}</span>
            ${isCancelled ? `<span class="badge badge-cancelled">ملغاة / مرتجع</span>` : ''}
            ${!isCancelled && inv.updated_at ? `<span class="badge badge-opening">معدّلة</span>` : ''}
            ${!isCancelled && inv.type !== 'opening_balance' && Number(inv.remaining_amount) > 0 ? `<span class="badge badge-debt">دين متبقي</span>` : ''}
          </div>
        </div>

        <div class="entity-sub" style="margin-top:7px;">
          📦 ${escapeHtml(itemsPreview)}${hasSerials ? ' • 🔢 يتضمن رقم تسلسلي للكفالة' : ''}
        </div>
        ${isCancelled && inv.cancel_reason ? `<div class="entity-sub" style="color:var(--red); font-weight:700;">سبب الإلغاء: ${escapeHtml(inv.cancel_reason)}</div>` : ''}

        <div class="entity-amounts">
          <div class="amt-cell">
            <span>الإجمالي</span>
            <strong>${formatMoney(inv.total_amount, inv.currency)}</strong>
          </div>
          <div class="amt-cell success">
            <span>المدفوع</span>
            <strong>${inv.type === 'opening_balance' ? '—' : formatMoney(inv.paid_amount, inv.currency)}</strong>
          </div>
          <div class="amt-cell ${Number(inv.remaining_amount) > 0 && !isCancelled ? 'danger' : ''}">
            <span>المتبقي</span>
            <strong>${inv.type === 'opening_balance' ? '—' : formatMoney(inv.remaining_amount, inv.currency)}</strong>
          </div>
        </div>

        <div class="entity-actions">
          <button type="button" class="btn btn-outline-primary" data-view-invoice="${escapeHtml(inv.id)}">👁️ عرض ومشاركة</button>
          ${!isCancelled ? `<button type="button" class="btn btn-outline-secondary" data-edit-invoice="${escapeHtml(inv.id)}">✏️ تعديل</button>` : ''}
          ${!isCancelled ? `<button type="button" class="btn btn-outline-danger" data-cancel-invoice="${escapeHtml(inv.id)}">↩️ إلغاء/مرتجع</button>` : ''}
        </div>
      </article>`;
    })
    .join('');
}

// ==================== 3. المخزن (الأصناف والجرد) ====================
function renderStock() {
  const products = state.data.products;
  const threshold = Number(state.data.settings?.low_stock_threshold ?? 2);

  let totalQty = 0;
  let lowCount = 0;
  const val = { USD: 0, SYP: 0 };

  for (const p of products) {
    const qty = Number(p.current_stock) || 0;
    totalQty += qty;
    if (qty <= threshold) lowCount += 1;
    const cur = p.currency === 'SYP' ? 'SYP' : 'USD';
    val[cur] += Math.max(0, qty) * (Number(p.default_buy_price) || 0);
  }

  $('stock-total-products').textContent = String(products.length);
  $('stock-total-qty').textContent = String(totalQty);
  $('stock-low-count').textContent = String(lowCount);
  $('stock-val-usd').textContent = formatMoney(val.USD, 'USD');
  $('stock-val-syp').textContent = formatMoney(val.SYP, 'SYP');

  const categories = Array.from(new Set(products.map((p) => p.category || 'أخرى')));
  const chipsEl = $('stock-category-chips');
  const chipList = [
    { key: 'all', label: 'الكل' },
    { key: 'low', label: `⚠️ نقص مخزون (${lowCount})` },
    ...categories.map((c) => ({ key: c, label: c }))
  ];
  chipsEl.innerHTML = chipList
    .map(
      (ch) =>
        `<button type="button" class="chip ${state.stockCategory === ch.key ? 'active' : ''}" data-stock-cat="${escapeHtml(ch.key)}">${escapeHtml(ch.label)}</button>`
    )
    .join('');

  const q = state.stockSearch.trim().toLowerCase();
  const filtered = products
    .filter((p) => {
      if (state.stockCategory === 'low' && Number(p.current_stock) > threshold) return false;
      if (state.stockCategory !== 'all' && state.stockCategory !== 'low' && p.category !== state.stockCategory) {
        return false;
      }
      if (!q) return true;
      return `${p.name} ${p.model || ''} ${p.category || ''}`.toLowerCase().includes(q);
    })
    .sort((a, b) => a.current_stock - b.current_stock || a.name.localeCompare(b.name, 'ar'));

  const listEl = $('stock-list');
  if (filtered.length === 0) {
    listEl.innerHTML = `
      <div class="empty-state">
        <div class="empty-ico">📦</div>
        <strong>لا توجد أصناف مطابقة في المخزن</strong>
        <p class="muted">ابدأ بإضافة أصناف المحل (برادات، غسالات، شاشات...) مع تحديد أسعار الشراء والبيع.</p>
      </div>`;
    return;
  }

  const showBranchBadge = isCloudMode() && state.branchFilter === 'all';

  listEl.innerHTML = filtered
    .map((p) => {
      const isLow = Number(p.current_stock) <= threshold;
      return `
      <article class="entity-card ${isLow ? 'is-low-stock' : ''}">
        <div class="entity-top">
          <div>
            <h4 class="entity-title">${escapeHtml(p.name)}</h4>
            <div class="entity-sub">
              🏷️ ${escapeHtml(p.category || 'أخرى')}${p.model ? ` • موديل: ${escapeHtml(p.model)}` : ''}
            </div>
            <div class="badges-row" style="margin-top:6px;">
              ${showBranchBadge ? `<span class="badge badge-branch">🏢 ${escapeHtml(getBranchLabel(p.branchId))}</span>` : ''}
              <span class="${p.currency === 'USD' ? 'badge-usd' : 'badge-syp'}">
                بيع: ${formatMoney(p.default_sell_price, p.currency)}
              </span>
              <span class="badge" style="background:#F1F5F9; color:#475569;">
                شراء: ${formatMoney(p.default_buy_price, p.currency)}
              </span>
            </div>
          </div>

          <div class="stock-qty-badge ${isLow ? 'low' : ''}">
            ${p.current_stock}
            <small>${isLow ? '⚠️ نقص' : 'متوفر'}</small>
          </div>
        </div>

        <div class="entity-actions">
          <button type="button" class="btn btn-outline-primary" data-open-ledger="${escapeHtml(p.id)}">📋 حركة الصنف بالتاريخ</button>
          <button type="button" class="btn btn-outline-secondary" data-edit-product="${escapeHtml(p.id)}">✏️ تعديل</button>
        </div>
      </article>`;
    })
    .join('');
}

// ==================== 4. العملاء والتجار والفروع والنسخ الاحتياطي ====================
function renderParties() {
  document.querySelectorAll('#parties-subtabs .sub-tab').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.subtab === state.partiesSubtab);
  });

  const isBackup = state.partiesSubtab === 'backup';
  $('subview-directory').classList.toggle('hidden', isBackup);
  $('subview-backup').classList.toggle('hidden', !isBackup);

  if (isBackup) {
    renderBackupAndSettings();
    return;
  }

  const isSupplier = state.partiesSubtab === 'suppliers';
  $('btn-add-party-label').textContent = isSupplier ? 'إضافة تاجر / مورد' : 'إضافة زبون جديد';
  $('btn-new-payment-label').textContent = isSupplier ? 'سند دفع لتاجر' : 'سند قبض من زبون';

  const balances = computePartyBalances(state.data);
  const q = state.partySearch.trim().toLowerCase();

  const list = state.data.parties
    .filter((p) => (isSupplier ? p.type === 'supplier' : p.type === 'customer'))
    .map((p) => balances.get(p.id))
    .filter((entry) => {
      if (!entry) return false;
      const debt = isSupplier ? entry.payable : entry.receivable;
      if (state.partyOnlyDebt && debt.USD <= 0 && debt.SYP <= 0) return false;
      if (!q) return true;
      return `${entry.party.name} ${entry.party.phone || ''} ${entry.party.notes || ''}`
        .toLowerCase()
        .includes(q);
    })
    .sort((a, b) => {
      const debtA = isSupplier ? a.payable.USD * 100000 + a.payable.SYP : a.receivable.USD * 100000 + a.receivable.SYP;
      const debtB = isSupplier ? b.payable.USD * 100000 + b.payable.SYP : b.receivable.USD * 100000 + b.receivable.SYP;
      return debtB - debtA || a.party.name.localeCompare(b.party.name, 'ar');
    });

  const listEl = $('parties-list');
  if (list.length === 0) {
    listEl.innerHTML = `
      <div class="empty-state">
        <div class="empty-ico">${isSupplier ? '🏢' : '👥'}</div>
        <strong>${isSupplier ? 'لا يوجد تجار (موردين) مطابقين' : 'لا يوجد زبائن مطابقين'}</strong>
        <p class="muted">أضف ${isSupplier ? 'التجار والموردين مثل شركة الحافظ لمتابعة حسابهم' : 'بيانات الزبائن لتتبع الديون والكفالات بسهولة'}.</p>
      </div>`;
    return;
  }

  const showBranchBadge = isCloudMode() && state.branchFilter === 'all';

  listEl.innerHTML = list
    .map((entry) => {
      const p = entry.party;
      const total = isSupplier ? entry.totalPurchases : entry.totalSales;
      const paid = isSupplier ? entry.totalPaidToSupplier : entry.totalPaidByCustomer;
      const rem = isSupplier ? entry.payable : entry.receivable;
      const hasDebt = rem.USD > 0 || rem.SYP > 0;

      return `
      <article class="entity-card">
        <div class="entity-top">
          <div>
            <h4 class="entity-title">${isSupplier ? '🏢' : '👤'} ${escapeHtml(p.name)}</h4>
            <div class="entity-sub">
              ${p.phone ? `📞 <a href="tel:${escapeHtml(p.phone)}" style="color:var(--accent); font-weight:700; text-decoration:none;">${escapeHtml(p.phone)}</a>` : 'بدون رقم هاتف'}
              ${p.notes ? ` • ${escapeHtml(p.notes)}` : ''}
            </div>
          </div>
          <div class="badges-row">
            ${showBranchBadge ? `<span class="badge badge-branch">🏢 ${escapeHtml(getBranchLabel(p.branchId))}</span>` : ''}
            <span class="badge ${hasDebt ? 'badge-debt' : 'badge-paid'}">
              ${hasDebt ? (isSupplier ? 'له دين علينا' : 'عليه دين لنا') : 'الحساب خالص'}
            </span>
          </div>
        </div>

        <div class="entity-amounts">
          <div class="amt-cell">
            <span>${isSupplier ? 'إجمالي المشتريات' : 'إجمالي المبيعات'}</span>
            <strong>${formatMoney(total.USD, 'USD')}</strong>
            <strong>${formatMoney(total.SYP, 'SYP')}</strong>
          </div>
          <div class="amt-cell success">
            <span>${isSupplier ? 'المدفوع له' : 'المدفوع منه'}</span>
            <strong>${formatMoney(paid.USD, 'USD')}</strong>
            <strong>${formatMoney(paid.SYP, 'SYP')}</strong>
          </div>
          <div class="amt-cell ${hasDebt ? 'danger' : ''}">
            <span>${isSupplier ? 'المتبقي له' : 'المتبقي عليه'}</span>
            <strong>${formatMoney(rem.USD, 'USD')}</strong>
            <strong>${formatMoney(rem.SYP, 'SYP')}</strong>
          </div>
        </div>

        <div class="entity-actions">
          <button type="button" class="btn btn-success" data-quick-pay="${escapeHtml(p.id)}" data-pay-dir="${isSupplier ? 'out' : 'in'}">
            💵 ${isSupplier ? 'دفع دفعة' : 'قبض دفعة'}
          </button>
          <button type="button" class="btn btn-outline-primary" data-party-stmt="${escapeHtml(p.id)}">📋 كشف حساب</button>
          <button type="button" class="btn btn-outline-secondary" data-edit-party="${escapeHtml(p.id)}">✏️</button>
        </div>
      </article>`;
    })
    .join('');
}

function renderCloudSyncCard() {
  const box = $('cloud-sync-body');
  if (!box) return;
  const c = state.cloud;
  const inIframe = window.self !== window.top;
  const standaloneUrl = new URL(window.location.href);
  if (standaloneUrl.hostname === '127.0.0.1') standaloneUrl.hostname = 'localhost';

  if (!c.sdkLoaded) {
    box.innerHTML = `
      <div class="info-box">
        <strong>⚡ الوضع المحلي بدون إنترنت مفعّل</strong><br/>
        لتفعيل المزامنة السحابية وربط الفرعين، افتح التطبيق مرة واحدة بوجود إنترنت ثم سجّل الدخول بحساب Google.
      </div>
    `;
    return;
  }

  // 1. لم يسجل الدخول بعد
  if (!c.user) {
    box.innerHTML = `
      <p class="muted">
        اربط <strong>هاتف الفرع الأول</strong> و<strong>هاتف الفرع الثاني</strong> و<strong>هاتف المدير</strong> بحفظ سحابي مشفّر ومجاني — يبقى العمل أوفلاين بالكامل عند انقطاع الإنترنت ويتزامن تلقائياً فور عودته!
      </p>
      <div class="btn-stack">
        <button type="button" class="btn google-signin-btn btn-block" id="btn-google-signin">
          🔐 تسجيل الدخول بحساب Google لربط الفروع
        </button>
        ${
          window.AndroidBridge
            ? ''
            : `<p class="muted" style="margin:4px 0 0; font-size:0.8rem; text-align:center;">
                💡 نصيحة: بعد تسجيل الدخول اضغط زر <strong>«📲 تثبيت»</strong> في أعلى الشاشة لتثبيت التطبيق بأيقونته المستقلة.
              </p>`
        }
        ${
          inIframe || state.authFallbackLink
            ? `<a class="btn btn-outline-primary btn-block" href="${escapeHtml(standaloneUrl.toString())}" target="_blank" rel="noopener noreferrer">
                🌐 افتح التطبيق في المتصفح لتسجيل الدخول
              </a>`
            : ''
        }
      </div>
    `;
    $('btn-google-signin').onclick = handleGoogleSignIn;
    return;
  }

  // 2. مسجل دخول لكن لم يرتبط بمحل بعد
  if (!c.shopId || c.role === 'none') {
    box.innerHTML = `
      <div class="cloud-status-box">
        <div><strong>الحساب المتصل:</strong> ${escapeHtml(c.user.email)}</div>
        <div class="muted" style="margin:4px 0 0;">اختر دور هذا الهاتف لمرة واحدة فقط:</div>
      </div>
      <div class="btn-stack">
        <button type="button" class="btn btn-primary btn-lg-touch btn-block" id="btn-create-owner-shop">
          👑 أنا صاحب المحل (المدير) — تفعيل السحابة وربط الفرعين
        </button>
        <div class="info-box">
          <strong>👤 هل أنت موظف في الفرع الأول أو الثاني؟</strong><br/>
          أرسل هذا الإيميل إلى صاحب المحل (المدير) ليضيفه في إعدادات الفروع على هاتفه:<br/>
          <strong style="display:block; margin:6px 0; direction:ltr; text-align:center; background:#fff; padding:6px; border-radius:8px;">${escapeHtml(c.user.email)}</strong>
          <div class="btn-row">
            <button type="button" class="btn btn-sm btn-outline-primary" id="btn-copy-my-email">📋 نسخ إيميلي</button>
            <button type="button" class="btn btn-sm btn-success" id="btn-recheck-branch">🔄 تحديث الاتصال</button>
          </div>
        </div>
        <button type="button" class="btn btn-outline-secondary btn-block" id="btn-cloud-signout">تسجيل الخروج</button>
      </div>
    `;

    $('btn-create-owner-shop').onclick = async () => {
      try {
        const ls = state.localSnapshot?.settings || {};
        await createOwnerShop({
          shopName: ls.shop_name || 'محل كهربائيات - وكيل الحافظ',
          shopPhone: ls.shop_phone || '',
          defaultExchangeRate: ls.default_exchange_rate || 14500,
          lowStockThreshold: ls.low_stock_threshold ?? 2
        });
        showToast('تم تفعيل السحابة بنجاح! يمكنك الآن إضافة إيميل موظف الفرع 1 والفرع 2 ☁️', 'success', 4500);
      } catch (err) {
        showToast('تعذر إنشاء مساحة المحل — تأكد من الاتصال بالإنترنت', 'error', 4500);
        console.error(err);
      }
    };

    $('btn-copy-my-email').onclick = async () => {
      try {
        await navigator.clipboard.writeText(c.user.email);
        showToast('تم نسخ إيميلك — أرسله للمدير عبر واتساب', 'success');
      } catch {
        showToast(c.user.email, 'info', 5000);
      }
    };

    $('btn-recheck-branch').onclick = () => window.location.reload();
    $('btn-cloud-signout').onclick = handleGoogleSignOut;
    return;
  }

  // 3. المدير (Owner) متصل بمساحة المحل
  if (c.isOwner) {
    const s = c.shop || {};
    const hasLocalToUpload =
      (state.localSnapshot?.products?.length || 0) > 0 ||
      (state.localSnapshot?.invoices?.length || 0) > 0;

    box.innerHTML = `
      <div class="cloud-status-box">
        <span class="cloud-role-pill">👑 المدير (صاحب المحل) — متزامن سحابياً</span>
        <div><strong>الحساب:</strong> ${escapeHtml(c.user.email)}</div>
        <div class="muted" style="margin:3px 0 0;">يمكنك التبديل بين الفرع 1 والفرع 2 والكل من الشريط العلوي، ومتابعة العمل لحظياً.</div>
      </div>

      <form id="branches-config-form" class="form-stack">
        <div class="form-row-2">
          <div class="form-group">
            <label for="cfg-b1-name">اسم الفرع الأول</label>
            <input type="text" id="cfg-b1-name" value="${escapeHtml(s.branch1Name || 'الفرع الرئيسي')}" required />
          </div>
          <div class="form-group">
            <label for="cfg-b2-name">اسم الفرع الثاني</label>
            <input type="text" id="cfg-b2-name" value="${escapeHtml(s.branch2Name || 'الفرع الثاني')}" required />
          </div>
        </div>

        <div class="form-group">
          <label for="cfg-b1-email">إيميل Gmail موظف الفرع الأول (يرى ويسجل الفرع 1 فقط)</label>
          <input type="email" id="cfg-b1-email" dir="ltr" placeholder="branch1@gmail.com" value="${escapeHtml(s.branch1Email || '')}" />
        </div>

        <div class="form-group">
          <label for="cfg-b2-email">إيميل Gmail موظف الفرع الثاني (يرى ويسجل الفرع 2 فقط)</label>
          <input type="email" id="cfg-b2-email" dir="ltr" placeholder="branch2@gmail.com" value="${escapeHtml(s.branch2Email || '')}" />
        </div>

        <label class="toggle-inline">
          <input type="checkbox" id="cfg-hide-profit" ${s.hideProfitForStaff !== false ? 'checked' : ''} />
          <span>🔒 إخفاء «صافي الربح» عن موظفي الفرعين (يظهر للمدير فقط)</span>
        </label>

        <button type="submit" class="btn btn-primary btn-block">💾 حفظ إعدادات الفرعين والصلاحيات</button>
      </form>

      ${
        hasLocalToUpload
          ? `<div style="margin-top:10px; padding-top:10px; border-top:1px dashed var(--border);">
              <button type="button" class="btn btn-outline-primary btn-block" id="btn-upload-local-cloud">
                ☁️ رفع البيانات المحلية القديمة إلى السحابة (${escapeHtml(s.branch1Name || 'الفرع الرئيسي')})
              </button>
            </div>`
          : ''
      }

      <button type="button" class="btn btn-outline-secondary btn-block" id="btn-cloud-signout" style="margin-top:8px;">
        تسجيل الخروج من السحابة
      </button>
    `;

    $('branches-config-form').onsubmit = async (e) => {
      e.preventDefault();
      try {
        await updateShopSettingsCloud({
          branch1Name: $('cfg-b1-name').value.trim() || 'الفرع الرئيسي',
          branch2Name: $('cfg-b2-name').value.trim() || 'الفرع الثاني',
          branch1Email: $('cfg-b1-email').value.trim().toLowerCase(),
          branch2Email: $('cfg-b2-email').value.trim().toLowerCase(),
          hideProfitForStaff: $('cfg-hide-profit').checked
        });
        showToast('تم حفظ إعدادات الفرعين وصلاحيات الموظفين بنجاح ✅', 'success');
      } catch (err) {
        showToast('تعذر حفظ إعدادات الفروع — تأكد من صحة الإيميل والاتصال', 'error', 4200);
        console.error(err);
      }
    };

    const uploadBtn = $('btn-upload-local-cloud');
    if (uploadBtn) {
      uploadBtn.onclick = async () => {
        if (!confirm('سيتم نسخ الأصناف والزبائن والفواتير المحفوظة سابقاً على هذا الهاتف إلى السحابة (الفرع الرئيسي). هل تريد المتابعة؟')) {
          return;
        }
        try {
          uploadBtn.disabled = true;
          uploadBtn.textContent = 'جاري الرفع للسحابة...';
          await uploadLocalDataToCloud(state.localSnapshot, 'branch_1');
          showToast('تم رفع البيانات المحلية إلى السحابة بنجاح ☁️✅', 'success', 4500);
        } catch (err) {
          showToast('حدث خطأ أثناء الرفع للسحابة', 'error');
          console.error(err);
        } finally {
          uploadBtn.disabled = false;
        }
      };
    }

    $('btn-cloud-signout').onclick = handleGoogleSignOut;
    return;
  }

  // 4. موظف فرع متصل
  const branchName = getBranchLabel(c.lockedBranchId);
  box.innerHTML = `
    <div class="cloud-status-box">
      <span class="cloud-role-pill">📍 موظف فرع — ${escapeHtml(branchName)}</span>
      <div><strong>الحساب:</strong> ${escapeHtml(c.user.email)}</div>
      <div class="muted" style="margin:3px 0 0;">كل فاتورة تسجّلها تُحفظ في هاتفك فوراً وتظهر لحظياً على هاتف المدير.</div>
    </div>
    <button type="button" class="btn btn-outline-secondary btn-block" id="btn-cloud-signout">تسجيل الخروج</button>
  `;
  $('btn-cloud-signout').onclick = handleGoogleSignOut;
}

async function handleGoogleSignIn() {
  try {
    await signInWithGoogle();
    state.authFallbackLink = false;
    showToast('تم تسجيل الدخول بحساب Google بنجاح ✅', 'success');
  } catch (err) {
    const code = err?.code || '';
    if (
      code === 'auth/popup-blocked' ||
      code === 'auth/popup-closed-by-user' ||
      code === 'auth/cancelled-popup-request' ||
      code === 'auth/unauthorized-domain'
    ) {
      state.authFallbackLink = true;
      renderCloudSyncCard();
      showToast('إذا لم تفتح نافذة Google، اضغط زر «افتح التطبيق في المتصفح لتسجيل الدخول» أدناه', 'info', 5000);
    } else {
      showToast(err?.message || 'تعذر تسجيل الدخول بحساب Google', 'error', 4500);
    }
  }
}

async function handleGoogleSignOut() {
  if (!confirm('هل تريد تسجيل الخروج من المزامنة السحابية على هذا الهاتف؟')) return;
  await signOutCloud();
  showToast('تم تسجيل الخروج بنجاح', 'info');
}

function renderBackupAndSettings() {
  renderCloudSyncCard();

  const s = state.data.settings;
  $('set-shop-name').value = s.shop_name || 'محل كهربائيات - وكيل الحافظ';
  $('set-shop-phone').value = s.shop_phone || '';
  $('set-exchange-rate').value = s.default_exchange_rate || 14500;
  $('set-low-stock').value = s.low_stock_threshold ?? 2;

  // موظف الفرع لا يعدل إعدادات المحل العامة
  const lockSettings = isCloudMode() && !state.cloud.isOwner;
  $('settings-form').querySelectorAll('input, button').forEach((el) => {
    el.disabled = lockSettings;
  });

  $('settings-last-backup-label').textContent = state.localSnapshot?.settings?.last_weekly_backup_date
    ? formatDateTimeAr(state.localSnapshot.settings.last_weekly_backup_date)
    : 'لم يتم أخذ نسخة احتياطية بعد';

  updateNotificationButtonLabel();
}

function updateNotificationButtonLabel() {
  const span = $('notif-permission-state');
  if (!span) return;
  if (!('Notification' in window)) {
    span.textContent = 'غير مدعوم في هذا المتصفح';
  } else if (Notification.permission === 'granted') {
    span.textContent = 'مفعّل ✅';
  } else if (Notification.permission === 'denied') {
    span.textContent = 'محظور من إعدادات المتصفح';
  } else {
    span.textContent = 'اضغط للتفعيل';
  }
}

// ==================== نافذة الفاتورة (إنشاء / تعديل) ====================
function getProductsForBranch(branchId) {
  if (!isCloudMode()) return state.rawData.products;
  return state.rawData.products.filter((p) => (p.branchId || 'branch_1') === branchId);
}

function getPartiesForBranch(branchId) {
  if (!isCloudMode()) return state.rawData.parties;
  return state.rawData.parties.filter((p) => (p.branchId || 'branch_1') === branchId);
}

function openInvoiceModal(type = 'sale', editInvoiceId = null) {
  const s = state.data.settings;
  const isEdit = Boolean(editInvoiceId);
  let invoice = null;
  let existingItems = [];

  if (isEdit) {
    invoice = state.rawData.invoices.find((i) => String(i.id) === String(editInvoiceId));
    if (!invoice || invoice.status === 'cancelled') {
      showToast('لا يمكن تعديل هذه الفاتورة', 'error');
      return;
    }
    type = invoice.type;
    existingItems = state.rawData.invoice_items.filter((it) => String(it.invoice_id) === String(invoice.id));
  }

  const targetBranch = isEdit ? invoice.branchId || 'branch_1' : getEffectiveWriteBranch();
  const showBranchPicker = isCloudMode() && state.cloud.isOwner && state.branchFilter === 'all' && !isEdit;
  $('inv-branch-group').classList.toggle('hidden', !showBranchPicker);
  populateBranchSelectElement('inv-branch', targetBranch);

  const availProducts = getProductsForBranch(targetBranch);
  if (availProducts.length === 0 && !showBranchPicker) {
    showToast('يرجى إضافة صنف واحد على الأقل في مخزن هذا الفرع أولاً', 'error');
    switchTab('stock');
    openProductModal();
    return;
  }

  $('inv-id').value = isEdit ? String(invoice.id) : '';
  $('inv-type').value = type;
  $('inv-modal-title').textContent = isEdit
    ? `تعديل ${INVOICE_TYPE_LABEL[type]} #${invoice.invoice_number}`
    : `${INVOICE_TYPE_LABEL[type]} جديدة`;

  $('inv-currency').value = isEdit ? invoice.currency : 'USD';
  $('inv-exchange-rate').value = isEdit
    ? invoice.exchange_rate || s.default_exchange_rate
    : s.default_exchange_rate || 14500;
  $('inv-date').value = toDatetimeLocalValue(isEdit ? invoice.invoice_date : null);
  $('inv-notes').value = isEdit ? invoice.notes || '' : '';

  const partyGroup = $('inv-party-group');
  const payFields = $('inv-payment-fields');
  if (type === 'opening_balance') {
    partyGroup.classList.add('hidden');
    payFields.classList.add('hidden');
  } else {
    partyGroup.classList.remove('hidden');
    payFields.classList.remove('hidden');
    $('inv-party-label').textContent = type === 'purchase' ? 'التاجر / المورد *' : 'الزبون';
    populateInvoicePartySelect(type, isEdit ? invoice.party_id : null, targetBranch);
  }

  const container = $('inv-items-container');
  container.innerHTML = '';
  if (isEdit && existingItems.length > 0) {
    existingItems.forEach((it) => addInvoiceItemRow(it, targetBranch));
  } else {
    addInvoiceItemRow(null, targetBranch);
  }

  $('inv-paid').value = isEdit ? invoice.paid_amount : 0;
  recalcInvoiceFormTotals(!isEdit && type !== 'opening_balance');
  openModal('modal-invoice-form');
}

function populateInvoicePartySelect(type, selectedId = null, branchId = null) {
  const sel = $('inv-party');
  const targetType = type === 'purchase' ? 'supplier' : 'customer';
  const bId = branchId || getEffectiveWriteBranch('inv-branch');
  const parties = getPartiesForBranch(bId)
    .filter((p) => p.type === targetType)
    .sort((a, b) => a.name.localeCompare(b.name, 'ar'));

  const defaultOpt =
    type === 'sale'
      ? `<option value="">زبون نقدي عام (بدون دين)</option>`
      : `<option value="">-- اختر التاجر / المورد --</option>`;

  sel.innerHTML =
    defaultOpt +
    parties
      .map(
        (p) =>
          `<option value="${escapeHtml(p.id)}" ${String(selectedId || '') === String(p.id) ? 'selected' : ''}>${escapeHtml(p.name)}${p.phone ? ` (${escapeHtml(p.phone)})` : ''}</option>`
      )
      .join('');
}

function convertPrice(amount, fromCur, toCur, rate) {
  const val = Number(amount) || 0;
  if (fromCur === toCur || !rate) return val;
  if (fromCur === 'USD' && toCur === 'SYP') return roundByCurrency(val * rate, 'SYP');
  if (fromCur === 'SYP' && toCur === 'USD') return roundByCurrency(val / rate, 'USD');
  return val;
}

function addInvoiceItemRow(existing = null, branchId = null) {
  const container = $('inv-items-container');
  const rowIdx = container.children.length + 1;
  const invType = $('inv-type').value;
  const bId = branchId || getEffectiveWriteBranch('inv-branch');
  const products = [...getProductsForBranch(bId)].sort((a, b) => a.name.localeCompare(b.name, 'ar'));

  const row = document.createElement('div');
  row.className = 'inv-item-row';

  const optionsHtml =
    `<option value="">-- اختر الصنف --</option>` +
    products
      .map(
        (p) =>
          `<option value="${escapeHtml(p.id)}" ${existing && String(existing.product_id) === String(p.id) ? 'selected' : ''}>
            ${escapeHtml(p.name)}${p.model ? ` (${escapeHtml(p.model)})` : ''} — المتوفر: ${p.current_stock}
          </option>`
      )
      .join('');

  const priceLabel = invType === 'sale' ? 'سعر البيع' : 'سعر الشراء';
  const buyFieldHtml =
    invType === 'sale'
      ? `<div class="form-group">
          <label>تكلفة الشراء (للربح)</label>
          <input type="number" class="row-buy-cost" min="0" step="any" value="${existing ? existing.buy_price_at_moment : 0}" />
         </div>`
      : `<input type="hidden" class="row-buy-cost" value="${existing ? existing.buy_price_at_moment : 0}" />`;

  row.innerHTML = `
    <div class="inv-row-head">
      <span class="inv-row-num">صنف #${rowIdx}</span>
      <button type="button" class="btn-remove-row">حذف السطر</button>
    </div>
    <div class="form-group">
      <select class="row-product" required>${optionsHtml}</select>
    </div>
    <div class="${invType === 'sale' ? 'inv-row-nums' : 'form-row-2'}">
      <div class="form-group">
        <label>الكمية</label>
        <input type="number" class="row-qty" min="1" step="1" value="${existing ? existing.quantity : 1}" required />
      </div>
      <div class="form-group">
        <label>${priceLabel}</label>
        <input type="number" class="row-price" min="0" step="any" value="${existing ? existing.unit_price : 0}" required />
      </div>
      ${buyFieldHtml}
    </div>
    ${
      invType === 'sale' || invType === 'purchase'
        ? `<div class="form-group">
            <label>الرقم التسلسلي للجهاز (اختياري للكفالة)</label>
            <input type="text" class="row-serial" value="${escapeHtml(existing?.serial_numbers || '')}" placeholder="مثال: HF-2026-9981" />
          </div>`
        : `<input type="hidden" class="row-serial" value="" />`
    }
    <div class="inv-row-sub">
      <span class="row-stock-warn" style="color:var(--red); font-weight:700;"></span>
      <span>المجموع الفرعي: <strong class="row-subtotal">0</strong></span>
    </div>
  `;

  const selProd = row.querySelector('.row-product');
  const inpQty = row.querySelector('.row-qty');
  const inpPrice = row.querySelector('.row-price');
  const inpBuyCost = row.querySelector('.row-buy-cost');

  selProd.addEventListener('change', () => {
    const prod = state.rawData.products.find((p) => String(p.id) === String(selProd.value));
    if (!prod) return;
    const invCur = $('inv-currency').value;
    const rate = Number($('inv-exchange-rate').value) || 14500;
    const buyConverted = convertPrice(prod.default_buy_price, prod.currency, invCur, rate);
    const sellConverted = convertPrice(prod.default_sell_price, prod.currency, invCur, rate);
    inpPrice.value = invType === 'sale' ? sellConverted : buyConverted;
    inpBuyCost.value = buyConverted;
    recalcInvoiceFormTotals(false);
  });

  [inpQty, inpPrice, inpBuyCost].forEach((inp) => {
    inp.addEventListener('input', () => recalcInvoiceFormTotals(false));
  });

  row.querySelector('.btn-remove-row').addEventListener('click', () => {
    if (container.children.length <= 1) {
      showToast('يجب أن تحتوي الفاتورة على صنف واحد على الأقل', 'error');
      return;
    }
    row.remove();
    renumberInvoiceRows();
    recalcInvoiceFormTotals(false);
  });

  container.appendChild(row);
  recalcInvoiceFormTotals(false);
}

function renumberInvoiceRows() {
  const rows = $('inv-items-container').querySelectorAll('.inv-item-row');
  rows.forEach((r, idx) => {
    r.querySelector('.inv-row-num').textContent = `صنف #${idx + 1}`;
  });
}

function recalcInvoiceFormTotals(autoFillPaid = false) {
  const invType = $('inv-type').value;
  const invCur = $('inv-currency').value;
  const rows = $('inv-items-container').querySelectorAll('.inv-item-row');
  let total = 0;

  rows.forEach((row) => {
    const prodId = row.querySelector('.row-product').value;
    const qty = Number(row.querySelector('.row-qty').value) || 0;
    const price = Number(row.querySelector('.row-price').value) || 0;
    const sub = roundByCurrency(qty * price, invCur);
    total += sub;
    row.querySelector('.row-subtotal').textContent = formatMoney(sub, invCur);

    const warnEl = row.querySelector('.row-stock-warn');
    if (invType === 'sale' && prodId) {
      const prod = state.rawData.products.find((p) => String(p.id) === String(prodId));
      if (prod && qty > prod.current_stock && !$('inv-id').value) {
        warnEl.textContent = `⚠️ المتوفر بالمخزن: ${prod.current_stock}`;
      } else {
        warnEl.textContent = '';
      }
    } else {
      warnEl.textContent = '';
    }
  });

  total = roundByCurrency(total, invCur);
  $('inv-live-total').textContent = formatMoney(total, invCur);

  if (autoFillPaid) {
    $('inv-paid').value = total;
  }
  const paid = Math.max(0, Number($('inv-paid').value) || 0);
  const remaining = roundByCurrency(Math.max(0, total - paid), invCur);
  $('inv-live-remaining').textContent = formatMoney(remaining, invCur);
}

async function handleInvoiceSubmit(e) {
  e.preventDefault();
  const editId = $('inv-id').value;
  const type = $('inv-type').value;
  const currency = $('inv-currency').value;
  const exchangeRate = Number($('inv-exchange-rate').value) || 14500;
  const partyId = type === 'opening_balance' ? null : ($('inv-party').value || null);
  const dateVal = $('inv-date').value;
  const paidAmount = type === 'opening_balance' ? 0 : Number($('inv-paid').value) || 0;
  const notes = $('inv-notes').value;
  const targetBranch = getEffectiveWriteBranch('inv-branch');

  const rows = $('inv-items-container').querySelectorAll('.inv-item-row');
  const items = [];
  let total = 0;

  for (const row of rows) {
    const product_id = row.querySelector('.row-product').value;
    const quantity = Number(row.querySelector('.row-qty').value) || 0;
    const unit_price = Number(row.querySelector('.row-price').value) || 0;
    const buy_price_at_moment =
      type === 'sale' ? Number(row.querySelector('.row-buy-cost').value) || 0 : unit_price;
    const serial_numbers = row.querySelector('.row-serial').value.trim();

    if (!product_id || quantity <= 0) {
      showToast('يرجى اختيار الصنف وإدخال كمية صحيحة في جميع الأسطر', 'error');
      return;
    }
    total += quantity * unit_price;
    items.push({
      product_id: isCloudMode() ? String(product_id) : Number(product_id),
      quantity,
      unit_price,
      buy_price_at_moment,
      serial_numbers
    });
  }

  total = roundByCurrency(total, currency);
  const remaining = roundByCurrency(Math.max(0, total - paidAmount), currency);

  if (type === 'purchase' && !partyId) {
    showToast('يرجى اختيار اسم التاجر / المورد لفاتورة الشراء (أو إضافته بالزر + إضافة جديد)', 'error', 4200);
    return;
  }
  if (type === 'sale' && remaining > 0 && !partyId) {
    showToast('لتسجيل فاتورة بيع بالدين، يرجى اختيار اسم الزبون أولاً لمتابعة دينه بدقة', 'error', 4200);
    return;
  }

  const payload = {
    type,
    party_id: partyId ? (isCloudMode() ? String(partyId) : Number(partyId)) : null,
    invoice_date: dateVal ? new Date(dateVal).toISOString() : new Date().toISOString(),
    currency,
    exchange_rate: exchangeRate,
    paid_amount: paidAmount,
    notes,
    items
  };

  try {
    let saved;
    if (isCloudMode()) {
      saved = editId
        ? await cloudUpdateInvoice(editId, payload)
        : await cloudCreateInvoice(payload, targetBranch);
    } else {
      saved = editId
        ? await updateInvoice(Number(editId), payload)
        : await createInvoice(payload);
    }
    showToast(editId ? 'تم تعديل الفاتورة وتحديث المخزون بنجاح' : 'تم حفظ الفاتورة وتحديث المخزون بنجاح', 'success');
    closeModal('modal-invoice-form');
    await refreshData();
    openInvoiceDetailModal(saved.id, true);
  } catch (err) {
    showToast(err.message || 'تعذر حفظ الفاتورة', 'error');
  }
}

// ==================== تفاصيل الفاتورة والمشاركة الفورية ====================
function openInvoiceDetailModal(invoiceId, justSaved = false) {
  const inv = state.rawData.invoices.find((i) => String(i.id) === String(invoiceId));
  if (!inv) return;

  const items = state.rawData.invoice_items.filter((it) => String(it.invoice_id) === String(inv.id));
  const prodMap = new Map(state.rawData.products.map((p) => [String(p.id), p]));
  const party = inv.party_id
    ? state.rawData.parties.find((p) => String(p.id) === String(inv.party_id))
    : null;
  const isCancelled = inv.status === 'cancelled';

  $('inv-detail-title').textContent = `${INVOICE_TYPE_LABEL[inv.type]} #${inv.invoice_number}`;

  const partyName =
    inv.type === 'opening_balance'
      ? 'جرد بداية للمخزن'
      : party
        ? `${party.name}${party.phone ? ` (${party.phone})` : ''}`
        : inv.type === 'sale'
          ? 'زبون نقدي عام'
          : 'مورد غير محدد';

  const itemsHtml = items
    .map((it) => {
      const p = prodMap.get(String(it.product_id));
      const sub = roundByCurrency((Number(it.quantity) || 0) * (Number(it.unit_price) || 0), inv.currency);
      return `
      <div class="simple-row">
        <div class="simple-row-info">
          <strong>${escapeHtml(p ? p.name : 'صنف')}</strong>
          <small>الكمية: ${it.quantity} × ${formatMoney(it.unit_price, inv.currency)}</small>
          ${it.serial_numbers ? `<small style="display:block; color:var(--accent); font-weight:700;">🔢 الرقم التسلسلي: ${escapeHtml(it.serial_numbers)}</small>` : ''}
        </div>
        <div class="simple-row-right">
          <strong>${formatMoney(sub, inv.currency)}</strong>
        </div>
      </div>`;
    })
    .join('');

  $('inv-detail-body').innerHTML = `
    ${justSaved ? `<div class="success-banner">✅ تم حفظ الفاتورة بنجاح! شاركها الآن عبر واتساب أو تلغرام كنسخة فورية:</div>` : ''}
    ${isCancelled ? `<div class="warning-box" style="margin-bottom:10px;">❌ هذه الفاتورة <strong>ملغاة / مرتجع</strong>${inv.cancel_reason ? ` — السبب: ${escapeHtml(inv.cancel_reason)}` : ''}</div>` : ''}

    <div class="info-box" style="margin-bottom:12px;">
      ${isCloudMode() ? `<div><strong>الفرع:</strong> 🏢 ${escapeHtml(getBranchLabel(inv.branchId))}</div>` : ''}
      <div><strong>الطرف:</strong> ${escapeHtml(partyName)}</div>
      <div><strong>التاريخ:</strong> ${formatDateTimeAr(inv.invoice_date)}</div>
      <div><strong>العملة:</strong> ${inv.currency === 'USD' ? 'دولار أمريكي ($)' : 'ليرة سورية (ل.س)'} (سعر الصرف المرجعي: ${Number(inv.exchange_rate || 0).toLocaleString('en-US')})</div>
      ${inv.notes ? `<div><strong>ملاحظات:</strong> ${escapeHtml(inv.notes)}</div>` : ''}
    </div>

    <div class="simple-list" style="margin-bottom:12px;">${itemsHtml}</div>

    <div class="invoice-totals-box" style="margin-bottom:14px;">
      <div class="total-line">
        <span>إجمالي الفاتورة:</span>
        <strong>${formatMoney(inv.total_amount, inv.currency)}</strong>
      </div>
      ${
        inv.type !== 'opening_balance'
          ? `<div class="total-line" style="color:var(--green); font-size:0.98rem;">
              <span>المدفوع:</span>
              <strong>${formatMoney(inv.paid_amount, inv.currency)}</strong>
            </div>
            <div class="total-line debt-line">
              <span>المتبقي (دين):</span>
              <strong>${formatMoney(inv.remaining_amount, inv.currency)}</strong>
            </div>`
          : ''
      }
    </div>

    <div class="btn-stack">
      <button type="button" class="btn btn-success btn-lg-touch btn-block" id="btn-share-inv-whatsapp">
        💬 مشاركة نص الفاتورة عبر واتساب / تلغرام
      </button>
      <button type="button" class="btn btn-primary btn-lg-touch btn-block" id="btn-share-inv-image">
        🖼️ مشاركة / حفظ الفاتورة كصورة (PNG)
      </button>
      <button type="button" class="btn btn-outline-secondary btn-block" id="btn-copy-inv-text">
        📋 نسخ نص الفاتورة
      </button>
      ${
        !isCancelled
          ? `<div class="btn-row" style="margin-top:4px;">
              <button type="button" class="btn btn-outline-primary" id="btn-detail-edit">✏️ تعديل الفاتورة</button>
              <button type="button" class="btn btn-outline-danger" id="btn-detail-cancel">↩️ إلغاء / مرتجع</button>
            </div>`
          : ''
      }
    </div>
  `;

  // map compatible with backup.js (both string and original id keys)
  const shareProdMap = new Map();
  for (const p of state.rawData.products) {
    shareProdMap.set(p.id, p);
    shareProdMap.set(String(p.id), p);
  }
  const shareText = formatInvoiceShareText(inv, items, shareProdMap, party, state.data.settings);

  $('btn-share-inv-whatsapp').onclick = async () => {
    const res = await shareTextViaNativeOrWhatsApp(shareText, `فاتورة #${inv.invoice_number}`, !navigator.share);
    if (res.method === 'clipboard') showToast('تم نسخ نص الفاتورة للصقها في واتساب أو تلغرام', 'success');
  };

  $('btn-share-inv-image').onclick = async () => {
    try {
      const res = await shareOrDownloadInvoiceImage(inv, items, shareProdMap, party, state.data.settings);
      if (res.method === 'download') {
        showToast('تم حفظ صورة الفاتورة بنجاح! يمكنك إرسالها الآن عبر واتساب أو تلغرام', 'success');
      } else if (res.method === 'share') {
        showToast('تم فتح نافذة مشاركة صورة الفاتورة', 'success');
      }
    } catch (err) {
      showToast(err.message || 'تعذر توليد صورة الفاتورة', 'error');
    }
  };

  $('btn-copy-inv-text').onclick = async () => {
    try {
      await navigator.clipboard.writeText(shareText);
      showToast('تم نسخ نص الفاتورة بنجاح', 'success');
    } catch {
      window.open(`https://wa.me/?text=${encodeURIComponent(shareText)}`, '_blank', 'noopener');
    }
  };

  if (!isCancelled) {
    $('btn-detail-edit').onclick = () => {
      closeModal('modal-invoice-detail');
      openInvoiceModal(inv.type, inv.id);
    };
    $('btn-detail-cancel').onclick = () => {
      closeModal('modal-invoice-detail');
      openCancelInvoiceModal(inv.id);
    };
  }

  openModal('modal-invoice-detail');
}

function openCancelInvoiceModal(invoiceId) {
  $('cancel-inv-id').value = String(invoiceId);
  $('cancel-reason').value = '';
  openModal('modal-cancel-invoice');
}

// ==================== الأصناف وحركة الصنف ====================
function openProductModal(productId = null) {
  const isEdit = Boolean(productId);
  const p = isEdit ? state.rawData.products.find((x) => String(x.id) === String(productId)) : null;

  const showBranchPicker = isCloudMode() && state.cloud.isOwner && state.branchFilter === 'all' && !isEdit;
  $('prod-branch-group').classList.toggle('hidden', !showBranchPicker);
  populateBranchSelectElement('prod-branch', p?.branchId || getEffectiveWriteBranch());

  $('prod-modal-title').textContent = isEdit ? 'تعديل بيانات الصنف' : 'إضافة صنف جديد للمخزن';
  $('prod-id').value = isEdit && p ? String(p.id) : '';
  $('prod-name').value = p ? p.name : '';
  $('prod-model').value = p ? p.model || '' : '';
  $('prod-category').value = p ? p.category || 'برادات' : 'برادات';
  $('prod-currency').value = p ? p.currency || 'USD' : 'USD';
  $('prod-buy-price').value = p ? p.default_buy_price : '';
  $('prod-sell-price').value = p ? p.default_sell_price : '';
  $('prod-initial-stock').value = 0;
  $('prod-initial-stock-group').classList.toggle('hidden', isEdit);

  openModal('modal-product-form');
}

function openProductLedgerModal(productId) {
  const prod = state.rawData.products.find((p) => String(p.id) === String(productId));
  if (!prod) return;

  $('ledger-prod-id').value = String(prod.id);
  $('ledger-prod-title').textContent = `حركة الصنف: ${prod.name}`;
  $('ledger-start').value = '';
  $('ledger-end').value = '';
  renderProductLedger();
  openModal('modal-product-ledger');
}

function renderProductLedger() {
  const prodId = $('ledger-prod-id').value;
  const start = $('ledger-start').value;
  const end = $('ledger-end').value;
  const ledger = computeProductMovement(state.rawData, prodId, start, end);

  $('ledger-prev').textContent = String(ledger.previousBalance);
  $('ledger-in').textContent = String(ledger.totalIn);
  $('ledger-out').textContent = String(ledger.totalOut);
  $('ledger-end-bal').textContent = String(ledger.endingBalance);

  const container = $('ledger-rows');
  if (ledger.rows.length === 0) {
    container.innerHTML = `<div class="empty-state">لا توجد حركات مسجلة لهذا الصنف ضمن الفترة المحددة</div>`;
    return;
  }

  container.innerHTML = ledger.rows
    .map((r) => {
      const isIn = r.qtyIn > 0;
      return `
      <div class="simple-row" style="cursor:pointer;" data-view-invoice="${escapeHtml(r.invoice_id)}">
        <div class="simple-row-info">
          <strong>${INVOICE_TYPE_LABEL[r.type]} #${r.invoice_number} — ${escapeHtml(r.partyName)}</strong>
          <small>${formatDateTimeAr(r.date)} • السعر: ${formatMoney(r.unitPrice, r.currency)}</small>
          ${r.serialNumbers ? `<small style="display:block; color:var(--accent);">🔢 ${escapeHtml(r.serialNumbers)}</small>` : ''}
        </div>
        <div class="simple-row-right" style="flex-direction:column; align-items:flex-end; gap:2px;">
          <span class="badge ${isIn ? 'badge-sale' : 'badge-cancelled'}">
            ${isIn ? `+${r.qtyIn} داخل` : `-${r.qtyOut} خارج`}
          </span>
          <small style="font-weight:800; color:var(--primary);">الرصيد: ${r.runningBalance}</small>
        </div>
      </div>`;
    })
    .join('');
}

// ==================== العملاء والتجار وكشف الحساب وسندات القبض/الدفع ====================
function openPartyModal(defaultType = 'customer', editPartyId = null, onSavedCallback = null, forcedBranch = null) {
  state.inlinePartyCallback = onSavedCallback;
  const isEdit = Boolean(editPartyId);
  const p = isEdit ? state.rawData.parties.find((x) => String(x.id) === String(editPartyId)) : null;

  const showBranchPicker =
    isCloudMode() && state.cloud.isOwner && state.branchFilter === 'all' && !isEdit && !forcedBranch;
  $('party-branch-group').classList.toggle('hidden', !showBranchPicker);
  populateBranchSelectElement('party-branch', forcedBranch || p?.branchId || getEffectiveWriteBranch());

  $('party-modal-title').textContent = isEdit
    ? 'تعديل البيانات'
    : defaultType === 'supplier'
      ? 'إضافة تاجر / مورد جديد'
      : 'إضافة زبون جديد';
  $('party-id').value = p ? String(p.id) : '';
  $('party-type').value = p ? p.type : defaultType;
  $('party-name').value = p ? p.name : '';
  $('party-phone').value = p ? p.phone || '' : '';
  $('party-notes').value = p ? p.notes || '' : '';

  openModal('modal-party-form');
}

function openPartyStatementModal(partyId) {
  const balances = computePartyBalances(state.rawData);
  const entry =
    balances.get(partyId) ||
    balances.get(Number(partyId)) ||
    Array.from(balances.values()).find((e) => String(e.party.id) === String(partyId));
  if (!entry) return;

  const p = entry.party;
  const isSupplier = p.type === 'supplier';
  const total = isSupplier ? entry.totalPurchases : entry.totalSales;
  const paid = isSupplier ? entry.totalPaidToSupplier : entry.totalPaidByCustomer;
  const rem = isSupplier ? entry.payable : entry.receivable;
  const statement = getPartyStatement(state.rawData, p.id);

  $('stmt-party-title').textContent = `كشف حساب: ${p.name}`;

  const rowsHtml =
    statement.length === 0
      ? `<div class="empty-state">لا توجد حركات مسجلة لهذا الحساب بعد</div>`
      : statement
          .map((item) => {
            if (item.kind === 'invoice') {
              const inv = item.invoice;
              const cancelled = inv.status === 'cancelled';
              const serials = item.items
                .map((x) => x.serial_numbers)
                .filter(Boolean)
                .join(' | ');
              return `
              <div class="entity-card ${cancelled ? 'is-cancelled' : ''}" style="cursor:pointer;" data-view-invoice="${escapeHtml(inv.id)}">
                <div class="entity-top">
                  <div>
                    <strong class="entity-title">${INVOICE_TYPE_LABEL[inv.type]} #${inv.invoice_number}</strong>
                    <div class="entity-sub">${formatDateTimeAr(inv.invoice_date)}</div>
                  </div>
                  <span class="badge ${cancelled ? 'badge-cancelled' : 'badge-purchase'}">
                    ${cancelled ? 'ملغاة / مرتجع' : formatMoney(inv.total_amount, inv.currency)}
                  </span>
                </div>
                <div class="entity-sub" style="margin-top:5px;">
                  المدفوع: ${formatMoney(inv.paid_amount, inv.currency)} • المتبقي: <strong>${formatMoney(inv.remaining_amount, inv.currency)}</strong>
                </div>
                ${serials ? `<div class="entity-sub" style="color:var(--accent); font-weight:700;">🔢 سيريال الكفالة: ${escapeHtml(serials)}</div>` : ''}
              </div>`;
            }

            const pay = item.payment;
            const cross = pay.currency !== pay.target_debt_currency;
            return `
            <div class="entity-card" style="border-right:4px solid var(--green);">
              <div class="entity-top">
                <div>
                  <strong class="entity-title">💵 ${pay.direction === 'in' ? 'سند قبض دفعة' : 'سند دفع لتاجر'}</strong>
                  <div class="entity-sub">${formatDateTimeAr(pay.payment_date)}</div>
                </div>
                <span class="badge badge-sale">${formatMoney(pay.amount, pay.currency)}</span>
              </div>
              ${
                cross
                  ? `<div class="entity-sub" style="color:var(--primary); font-weight:700; margin-top:5px;">
                      🔄 دفع بعملة مختلفة (سعر الصرف ${Number(pay.exchange_rate).toLocaleString('en-US')}) ← خُصم ${formatMoney(pay.converted_amount, pay.target_debt_currency)} من دين ${pay.target_debt_currency === 'USD' ? 'الدولار' : 'الليرة'}
                    </div>`
                  : ''
              }
              ${pay.notes ? `<div class="entity-sub">📝 ${escapeHtml(pay.notes)}</div>` : ''}
            </div>`;
          })
          .join('');

  $('stmt-party-body').innerHTML = `
    <div class="entity-amounts" style="margin-top:0; margin-bottom:12px;">
      <div class="amt-cell">
        <span>${isSupplier ? 'إجمالي المشتريات' : 'إجمالي المبيعات'}</span>
        <strong>${formatMoney(total.USD, 'USD')}</strong>
        <strong>${formatMoney(total.SYP, 'SYP')}</strong>
      </div>
      <div class="amt-cell success">
        <span>${isSupplier ? 'المدفوع له' : 'المدفوع منه'}</span>
        <strong>${formatMoney(paid.USD, 'USD')}</strong>
        <strong>${formatMoney(paid.SYP, 'SYP')}</strong>
      </div>
      <div class="amt-cell danger">
        <span>${isSupplier ? 'المتبقي له' : 'المتبقي عليه'}</span>
        <strong>${formatMoney(rem.USD, 'USD')}</strong>
        <strong>${formatMoney(rem.SYP, 'SYP')}</strong>
      </div>
    </div>

    <div class="btn-row" style="margin-bottom:14px;">
      <button type="button" class="btn btn-success" id="stmt-quick-pay">💵 ${isSupplier ? 'تسجيل دفعة للتاجر' : 'قبض دفعة من الزبون'}</button>
      ${p.phone ? `<a class="btn btn-outline-primary" href="tel:${escapeHtml(p.phone)}">📞 اتصال</a>` : ''}
    </div>

    <div class="cards-stack">${rowsHtml}</div>
  `;

  $('stmt-quick-pay').onclick = () => {
    closeModal('modal-party-statement');
    openPaymentModal(isSupplier ? 'out' : 'in', p.id);
  };

  openModal('modal-party-statement');
}

function openPaymentModal(direction = 'in', partyId = null) {
  $('pay-direction').value = direction;
  $('pay-modal-title').textContent = direction === 'out' ? '💵 سند دفع لتاجر / مورد' : '💵 سند قبض من زبون';
  $('pay-date').value = toDatetimeLocalValue();
  $('pay-amount').value = '';
  $('pay-notes').value = '';
  $('pay-exchange-rate').value = state.data.settings.default_exchange_rate || 14500;

  populatePaymentParties(direction, partyId);
  updatePaymentDebtPreview();
  updatePaymentConversionPreview();
  openModal('modal-payment-form');
}

function populatePaymentParties(direction, selectedId = null) {
  const targetType = direction === 'out' ? 'supplier' : 'customer';
  const parties = state.data.parties
    .filter((p) => p.type === targetType)
    .sort((a, b) => a.name.localeCompare(b.name, 'ar'));

  const sel = $('pay-party');
  sel.innerHTML =
    `<option value="">-- اختر ${targetType === 'supplier' ? 'التاجر' : 'الزبون'} --</option>` +
    parties
      .map(
        (p) =>
          `<option value="${escapeHtml(p.id)}" ${String(selectedId || '') === String(p.id) ? 'selected' : ''}>${escapeHtml(p.name)}${isCloudMode() && state.branchFilter === 'all' ? ` (${escapeHtml(getBranchLabel(p.branchId))})` : ''}</option>`
      )
      .join('');
}

function updatePaymentDebtPreview() {
  const partyId = $('pay-party').value;
  const direction = $('pay-direction').value;
  const preview = $('pay-party-debt-preview');

  if (!partyId) {
    preview.classList.add('hidden');
    return;
  }

  const balances = computePartyBalances(state.rawData);
  const entry = Array.from(balances.values()).find((e) => String(e.party.id) === String(partyId));
  if (!entry) {
    preview.classList.add('hidden');
    return;
  }

  const debt = direction === 'out' ? entry.payable : entry.receivable;
  preview.classList.remove('hidden');
  preview.innerHTML = `
    <strong>الرصيد المتبقي الحالي ${direction === 'out' ? 'للتاجر' : 'على الزبون'}:</strong><br/>
    <span class="badge-usd" style="margin-top:5px;">${formatMoney(debt.USD, 'USD')}</span>
    <span class="badge-syp" style="margin-top:5px;">${formatMoney(debt.SYP, 'SYP')}</span>
  `;

  if (debt.USD > 0 && debt.SYP <= 0) {
    $('pay-target-currency').value = 'USD';
  } else if (debt.SYP > 0 && debt.USD <= 0) {
    $('pay-target-currency').value = 'SYP';
  }
  updatePaymentConversionPreview();
}

function updatePaymentConversionPreview() {
  const targetCur = $('pay-target-currency').value;
  const actualCur = $('pay-actual-currency').value;
  const amount = Number($('pay-amount').value) || 0;
  const rate = Number($('pay-exchange-rate').value) || 14500;
  const box = $('pay-conversion-box');

  if (targetCur === actualCur) {
    box.classList.add('hidden');
    return;
  }

  box.classList.remove('hidden');
  let converted = 0;
  if (actualCur === 'SYP' && targetCur === 'USD') {
    converted = rate > 0 ? roundByCurrency(amount / rate, 'USD') : 0;
    $('pay-conversion-result').textContent =
      `المبلغ ${formatMoney(amount, 'SYP')} ÷ ${rate.toLocaleString('en-US')} = يُخصم ${formatMoney(converted, 'USD')} من دين الدولار`;
  } else {
    converted = roundByCurrency(amount * rate, 'SYP');
    $('pay-conversion-result').textContent =
      `المبلغ ${formatMoney(amount, 'USD')} × ${rate.toLocaleString('en-US')} = يُخصم ${formatMoney(converted, 'SYP')} من دين الليرة`;
  }
}

// ==================== ملخص الدفتر الورقي (5 أرقام) ====================
function openPaperLedgerModal(period = 'daily') {
  state.paperPeriod = period;
  document.querySelectorAll('#paper-period-pills .pill').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.paperPeriod === period);
  });
  renderPaperLedgerContent();
  openModal('modal-paper-ledger');
}

function renderPaperLedgerContent() {
  const { start, end, label } = getDateRange(state.paperPeriod);
  const report = computeEconomicReport(state.data, start, end);
  const hideProfit = shouldHideProfit();
  const branchTag = isCloudMode()
    ? state.branchFilter === 'all'
      ? ' (جميع الفروع)'
      : ` (${getBranchLabel(state.branchFilter)})`
    : '';

  $('paper-ledger-content').innerHTML = `
    <div style="text-align:center; font-weight:800; color:var(--primary); font-size:0.9rem; margin-bottom:4px;">
      📅 ${escapeHtml(label)}${escapeHtml(branchTag)}
    </div>
    <div class="paper-row">
      <span class="paper-num-title">1. المبيعات</span>
      <div class="paper-vals">
        <strong style="color:var(--green);">${formatMoney(report.sales.USD, 'USD')}</strong>
        <strong style="color:var(--green);">${formatMoney(report.sales.SYP, 'SYP')}</strong>
      </div>
    </div>
    <div class="paper-row">
      <span class="paper-num-title">2. المشتريات</span>
      <div class="paper-vals">
        <strong style="color:var(--primary);">${formatMoney(report.purchases.USD, 'USD')}</strong>
        <strong style="color:var(--primary);">${formatMoney(report.purchases.SYP, 'SYP')}</strong>
      </div>
    </div>
    <div class="paper-row">
      <span class="paper-num-title">3. المصاريف</span>
      <div class="paper-vals">
        <strong style="color:var(--red);">${formatMoney(report.expenses.USD, 'USD')}</strong>
        <strong style="color:var(--red);">${formatMoney(report.expenses.SYP, 'SYP')}</strong>
      </div>
    </div>
    <div class="paper-row">
      <span class="paper-num-title">4. الديون (لنا / علينا)</span>
      <div class="paper-vals" style="font-size:0.88rem;">
        <span>لنا: <strong style="color:var(--orange);">${formatMoney(report.totalReceivables.USD, 'USD')} | ${formatMoney(report.totalReceivables.SYP, 'SYP')}</strong></span>
        <span>علينا: <strong style="color:var(--red);">${formatMoney(report.totalPayables.USD, 'USD')} | ${formatMoney(report.totalPayables.SYP, 'SYP')}</strong></span>
      </div>
    </div>
    ${
      !hideProfit
        ? `<div class="paper-row">
            <span class="paper-num-title">5. صافي الربح</span>
            <div class="paper-vals">
              <strong style="color:var(--primary); font-size:1.18rem;">${formatMoney(report.netProfit.USD, 'USD')}</strong>
              <strong style="color:var(--primary); font-size:1.05rem;">${formatMoney(report.netProfit.SYP, 'SYP')}</strong>
            </div>
          </div>`
        : ''
    }
  `;

  $('btn-share-paper-ledger').onclick = async () => {
    const text = formatPaperLedgerText(report, `${label}${branchTag}`, state.data.settings);
    const res = await shareTextViaNativeOrWhatsApp(text, 'ملخص الدفتر الورقي');
    if (res.method === 'clipboard') showToast('تم نسخ ملخص الدفتر الورقي بنجاح', 'success');
  };
}

// ==================== نظام التذكيرات الذكي (يومي / أسبوعي / شهري) ====================
function evaluateReminders() {
  const now = new Date();
  const s = state.localSnapshot?.settings || state.data.settings;
  const todayKey = getLocalDateKey(now);
  const currentMonthKey = getLocalMonthKey(now);
  const hour = now.getHours();
  const dayOfWeek = now.getDay();
  const tomorrow = new Date(now);
  tomorrow.setDate(now.getDate() + 1);
  const isLastDayOfMonth = tomorrow.getDate() === 1;

  const reminders = [];

  if (hour >= 21 && s.last_daily_report_date !== todayKey) {
    reminders.push({
      id: `daily-${todayKey}`,
      kind: 'daily',
      title: '🕘 حان وقت الجدول الاقتصادي اليومي',
      body: 'الساعة تجاوزت 9:00 مساءً — راجع مبيعات وأرباح اليوم وانقل ملخصك السريع.'
    });
  }

  const lastBackupDate = s.last_weekly_backup_date ? new Date(s.last_weekly_backup_date) : null;
  const lastBackupKey = lastBackupDate ? getLocalDateKey(lastBackupDate) : null;
  const daysSinceBackup = lastBackupDate
    ? Math.floor((now.getTime() - lastBackupDate.getTime()) / 86400000)
    : null;

  const isThursdayEveningDue = dayOfWeek === 4 && hour >= 21 && lastBackupKey !== todayKey;
  const isSevenDaysOverdue =
    (daysSinceBackup !== null && daysSinceBackup >= 7) ||
    (lastBackupDate === null && state.data.invoices.length > 0 && hasDataOlderThanDays(7));

  if (isThursdayEveningDue || isSevenDaysOverdue) {
    reminders.push({
      id: `weekly-${todayKey}`,
      kind: 'weekly',
      title: '🗓️ تذكير الجرد والنسخ الاحتياطي الأسبوعي',
      body: isThursdayEveningDue
        ? 'مساء الخميس: خذ 3 خطوات سريعة للجرد الورقي وحفظ نسخة احتياطية على واتساب/تلغرام.'
        : 'مضى أكثر من 7 أيام منذ آخر نسخة احتياطية — احمِ حسابات محلك الآن في دقيقة واحدة.'
    });
  }

  const isMonthlyDue =
    (isLastDayOfMonth && s.last_monthly_report_date !== currentMonthKey) ||
    (s.last_monthly_report_date && s.last_monthly_report_date !== currentMonthKey);

  if (isMonthlyDue) {
    reminders.push({
      id: `monthly-${currentMonthKey}`,
      kind: 'monthly',
      title: '📆 تذكير الجرد الاقتصادي الشهري',
      body: 'نهاية/بداية شهر جديد — اعرض ملخص أرباح ومصاريف الشهر واحفظ نسخة احتياطية شهرية.'
    });
  }

  return reminders;
}

function hasDataOlderThanDays(days) {
  const cutoff = Date.now() - days * 86400000;
  return state.data.invoices.some((inv) => new Date(inv.invoice_date).getTime() <= cutoff);
}

function checkAndRenderReminders() {
  if (!state.data) return;
  const reminders = evaluateReminders();
  state.activeReminders = reminders;

  const dot = $('reminder-bell-dot');
  const container = $('reminder-banners');
  dot.classList.toggle('hidden', reminders.length === 0);

  if (reminders.length === 0) {
    container.classList.add('hidden');
    container.innerHTML = '';
    return;
  }

  container.classList.remove('hidden');
  container.innerHTML = reminders
    .map((rem) => {
      let actionsHtml = '';
      if (rem.kind === 'daily') {
        actionsHtml = `
          <button type="button" class="btn btn-sm btn-primary" data-rem-action="daily-view">📊 عرض التقرير اليومي</button>
          <button type="button" class="btn btn-sm btn-outline-secondary" data-rem-action="daily-dismiss">تم الاطلاع</button>`;
      } else if (rem.kind === 'weekly') {
        actionsHtml = `
          <button type="button" class="btn btn-sm btn-primary" data-rem-action="weekly-guide">🛡️ فتح خطوات الجرد الأسبوعي (3 خطوات)</button>`;
      } else if (rem.kind === 'monthly') {
        actionsHtml = `
          <button type="button" class="btn btn-sm btn-primary" data-rem-action="monthly-view">📆 عرض ملخص الشهر</button>
          <button type="button" class="btn btn-sm btn-outline-secondary" data-rem-action="monthly-dismiss">تم الاطلاع</button>`;
      }

      return `
      <div class="reminder-banner ${rem.kind}">
        <div class="reminder-banner-head">
          <div>
            <h4>${rem.title}</h4>
            <p>${rem.body}</p>
          </div>
        </div>
        <div class="reminder-actions">${actionsHtml}</div>
      </div>`;
    })
    .join('');

  if (
    'Notification' in window &&
    Notification.permission === 'granted' &&
    state.localSnapshot?.settings?.notifications_enabled
  ) {
    for (const rem of reminders) {
      if (!state.notifiedInSession.has(rem.id)) {
        state.notifiedInSession.add(rem.id);
        try {
          new Notification(rem.title, {
            body: rem.body,
            icon: './icons/icon-192.png',
            dir: 'rtl',
            lang: 'ar'
          });
        } catch {
          // تجاهل
        }
      }
    }
  }
}

function openWeeklyGuideModal() {
  const { start, end, label } = getDateRange('weekly');
  const report = computeEconomicReport(state.data, start, end);
  const hideProfit = shouldHideProfit();

  $('weekly-guide-summary').innerHTML = `
    <div style="font-weight:800; color:var(--primary); margin-bottom:5px;">${escapeHtml(label)}</div>
    <div>1. المبيعات: <strong>${formatMoney(report.sales.USD, 'USD')}</strong> | <strong>${formatMoney(report.sales.SYP, 'SYP')}</strong></div>
    <div>2. المشتريات: <strong>${formatMoney(report.purchases.USD, 'USD')}</strong> | <strong>${formatMoney(report.purchases.SYP, 'SYP')}</strong></div>
    <div>3. المصاريف: <strong>${formatMoney(report.expenses.USD, 'USD')}</strong> | <strong>${formatMoney(report.expenses.SYP, 'SYP')}</strong></div>
    <div>4. الديون لنا: <strong>${formatMoney(report.totalReceivables.USD, 'USD')}</strong> | <strong>${formatMoney(report.totalReceivables.SYP, 'SYP')}</strong></div>
    <div>   الديون علينا: <strong>${formatMoney(report.totalPayables.USD, 'USD')}</strong> | <strong>${formatMoney(report.totalPayables.SYP, 'SYP')}</strong></div>
    ${
      !hideProfit
        ? `<div>5. صافي الربح: <strong style="color:var(--green);">${formatMoney(report.netProfit.USD, 'USD')}</strong> | <strong style="color:var(--green);">${formatMoney(report.netProfit.SYP, 'SYP')}</strong></div>`
        : ''
    }
  `;

  openModal('modal-weekly-guide');
}

// ==================== النسخ الاحتياطي والاستعادة ====================
async function handleExportBackup(preferShare = true) {
  try {
    const res = await exportBackupJSON(state.rawData, preferShare);
    if (res.method === 'cancelled') return;

    await saveSettings({ last_weekly_backup_date: res.exportedAt });
    await refreshData();
    showToast(
      res.method === 'share'
        ? 'تم تجهيز ومشاركة النسخة الاحتياطية بنجاح 🛡️'
        : `تم تنزيل ملف النسخة الاحتياطية (${res.filename}) بنجاح 🛡️`,
      'success',
      4000
    );
  } catch (err) {
    showToast(err.message || 'فشل تصدير النسخة الاحتياطية', 'error');
  }
}

async function handleRestoreFileSelected(e) {
  const file = e.target.files?.[0];
  e.target.value = '';
  if (!file) return;

  try {
    const parsed = await parseBackupFile(file);
    state.pendingRestore = parsed.data;
    const sum = parsed.summary;
    $('restore-preview-details').innerHTML = `
      <div><strong>تاريخ النسخة:</strong> ${sum.exportedAt ? formatDateTimeAr(sum.exportedAt) : 'غير محدد'}</div>
      <div>• عدد الأصناف: <strong>${sum.products}</strong></div>
      <div>• عدد الزبائن والتجار: <strong>${sum.parties}</strong></div>
      <div>• عدد الفواتير: <strong>${sum.invoices}</strong></div>
      <div>• عدد سندات القبض والدفع: <strong>${sum.payments}</strong></div>
      <div>• عدد المصاريف: <strong>${sum.expenses}</strong></div>
    `;
    openModal('modal-restore-preview');
  } catch (err) {
    showToast(err.message, 'error', 4500);
  }
}

// ==================== ربط جميع الأحداث ====================
function bindEvents() {
  document.querySelectorAll('.bottom-nav .nav-item').forEach((btn) => {
    btn.addEventListener('click', () => switchTab(btn.dataset.tab));
  });

  document.addEventListener('click', (e) => {
    const closeBtn = e.target.closest('[data-close-modal]');
    if (closeBtn) {
      closeModal(closeBtn.dataset.closeModal);
      return;
    }

    // تبديل الفرع للمدير (من الشريط العلوي أو من بطاقة المقارنة)
    const branchBtn = e.target.closest('[data-branch-filter]');
    if (branchBtn && isCloudMode() && state.cloud.isOwner) {
      state.branchFilter = branchBtn.dataset.branchFilter;
      refreshData();
      return;
    }

    const actionBtn = e.target.closest('[data-action]');
    if (actionBtn) {
      const act = actionBtn.dataset.action;
      if (act === 'new-sale') openInvoiceModal('sale');
      else if (act === 'new-purchase') openInvoiceModal('purchase');
      else if (act === 'new-opening') openInvoiceModal('opening_balance');
      else if (act === 'new-expense') {
        const showExpBranch = isCloudMode() && state.cloud.isOwner && state.branchFilter === 'all';
        $('exp-branch-group').classList.toggle('hidden', !showExpBranch);
        populateBranchSelectElement('exp-branch', getEffectiveWriteBranch());
        $('exp-title').value = '';
        $('exp-amount').value = '';
        $('exp-currency').value = 'SYP';
        $('exp-date').value = toDatetimeLocalValue();
        $('exp-notes').value = '';
        openModal('modal-expense-form');
      }
      return;
    }

    const jumpEl = e.target.closest('[data-jump]');
    if (jumpEl) {
      const [tab, sub] = jumpEl.dataset.jump.split(':');
      if (tab === 'invoices') {
        state.invoiceFilter = sub || 'all';
        document.querySelectorAll('#invoice-filter-chips .chip').forEach((c) => {
          c.classList.toggle('active', c.dataset.filter === state.invoiceFilter);
        });
        switchTab('invoices');
      } else if (tab === 'parties') {
        state.partiesSubtab = sub || 'customers';
        switchTab('parties');
      } else if (tab === 'stock') {
        state.stockCategory = sub || 'all';
        switchTab('stock');
      }
      return;
    }

    const viewInv = e.target.closest('[data-view-invoice]');
    if (viewInv) {
      openInvoiceDetailModal(viewInv.dataset.viewInvoice);
      return;
    }
    const editInv = e.target.closest('[data-edit-invoice]');
    if (editInv) {
      openInvoiceModal('sale', editInv.dataset.editInvoice);
      return;
    }
    const cancelInv = e.target.closest('[data-cancel-invoice]');
    if (cancelInv) {
      openCancelInvoiceModal(cancelInv.dataset.cancelInvoice);
      return;
    }

    const ledgerBtn = e.target.closest('[data-open-ledger]');
    if (ledgerBtn) {
      openProductLedgerModal(ledgerBtn.dataset.openLedger);
      return;
    }
    const editProd = e.target.closest('[data-edit-product]');
    if (editProd) {
      openProductModal(editProd.dataset.editProduct);
      return;
    }
    const stockCatBtn = e.target.closest('[data-stock-cat]');
    if (stockCatBtn) {
      state.stockCategory = stockCatBtn.dataset.stockCat;
      renderStock();
      return;
    }

    const quickPay = e.target.closest('[data-quick-pay]');
    if (quickPay) {
      openPaymentModal(quickPay.dataset.payDir, quickPay.dataset.quickPay);
      return;
    }
    const partyStmt = e.target.closest('[data-party-stmt]');
    if (partyStmt) {
      openPartyStatementModal(partyStmt.dataset.partyStmt);
      return;
    }
    const editParty = e.target.closest('[data-edit-party]');
    if (editParty) {
      openPartyModal('customer', editParty.dataset.editParty);
      return;
    }

    const delExp = e.target.closest('[data-del-expense]');
    if (delExp) {
      if (confirm('هل تريد حذف هذا المصروف؟')) {
        const op = isCloudMode()
          ? cloudDeleteExpense(delExp.dataset.delExpense)
          : deleteExpense(delExp.dataset.delExpense);
        op.then(() => {
          showToast('تم حذف المصروف', 'info');
          refreshData();
        }).catch((err) => showToast(err.message || 'تعذر حذف المصروف', 'error'));
      }
      return;
    }

    const remBtn = e.target.closest('[data-rem-action]');
    if (remBtn) {
      const act = remBtn.dataset.remAction;
      if (act === 'daily-view') {
        state.homePeriod = 'daily';
        syncHomePeriodPills();
        switchTab('home');
        saveSettings({ last_daily_report_date: getLocalDateKey() }).then(refreshData);
        openPaperLedgerModal('daily');
      } else if (act === 'daily-dismiss') {
        saveSettings({ last_daily_report_date: getLocalDateKey() }).then(refreshData);
      } else if (act === 'weekly-guide') {
        openWeeklyGuideModal();
      } else if (act === 'monthly-view') {
        state.homePeriod = 'monthly';
        syncHomePeriodPills();
        switchTab('home');
        saveSettings({ last_monthly_report_date: getLocalMonthKey() }).then(refreshData);
        openPaperLedgerModal('monthly');
      } else if (act === 'monthly-dismiss') {
        saveSettings({ last_monthly_report_date: getLocalMonthKey() }).then(refreshData);
      }
    }
  });

  // الترويسة العلوية
  $('btn-open-paper-ledger').addEventListener('click', () => openPaperLedgerModal(state.homePeriod === 'monthly' ? 'monthly' : state.homePeriod === 'weekly' ? 'weekly' : 'daily'));
  $('btn-home-paper-ledger').addEventListener('click', () => openPaperLedgerModal(state.homePeriod === 'monthly' ? 'monthly' : state.homePeriod === 'weekly' ? 'weekly' : 'daily'));
  $('btn-settings-paper-ledger').addEventListener('click', () => openPaperLedgerModal('daily'));
  $('btn-open-weekly-guide').addEventListener('click', openWeeklyGuideModal);
  $('btn-open-reminders').addEventListener('click', () => {
    if (state.activeReminders.length > 0) {
      window.scrollTo({ top: 0, behavior: 'smooth' });
      showToast(`لديك ${state.activeReminders.length} تذكير نشط في الأعلى`, 'info');
    } else {
      openWeeklyGuideModal();
    }
  });

  // فلاتر الرئيسية
  $('home-period-pills').addEventListener('click', (e) => {
    const btn = e.target.closest('.pill');
    if (!btn) return;
    state.homePeriod = btn.dataset.period;
    syncHomePeriodPills();
    renderHome();
  });

  $('btn-apply-custom-date').addEventListener('click', () => {
    state.customStart = $('custom-start-date').value;
    state.customEnd = $('custom-end-date').value;
    renderHome();
  });

  // فلاتر وبحث الفواتير
  $('invoice-search').addEventListener('input', (e) => {
    state.invoiceSearch = e.target.value;
    renderInvoices();
  });
  $('invoice-filter-chips').addEventListener('click', (e) => {
    const chip = e.target.closest('.chip');
    if (!chip) return;
    state.invoiceFilter = chip.dataset.filter;
    document.querySelectorAll('#invoice-filter-chips .chip').forEach((c) => {
      c.classList.toggle('active', c === chip);
    });
    renderInvoices();
  });

  // بحث وأزرار المخزن
  $('stock-search').addEventListener('input', (e) => {
    state.stockSearch = e.target.value;
    renderStock();
  });
  $('btn-add-product').addEventListener('click', () => openProductModal());
  $('btn-ledger-filter').addEventListener('click', renderProductLedger);

  // تبويبات العملاء والتجار والنسخ
  $('parties-subtabs').addEventListener('click', (e) => {
    const btn = e.target.closest('.sub-tab');
    if (!btn) return;
    state.partiesSubtab = btn.dataset.subtab;
    renderParties();
  });
  $('party-search').addEventListener('input', (e) => {
    state.partySearch = e.target.value;
    renderParties();
  });
  $('party-only-debt').addEventListener('change', (e) => {
    state.partyOnlyDebt = e.target.checked;
    renderParties();
  });
  $('btn-add-party').addEventListener('click', () => {
    openPartyModal(state.partiesSubtab === 'suppliers' ? 'supplier' : 'customer');
  });
  $('btn-new-payment').addEventListener('click', () => {
    openPaymentModal(state.partiesSubtab === 'suppliers' ? 'out' : 'in');
  });

  // نموذج الفاتورة (تحديث القوائم عند تبديل الفرع للمدير)
  $('inv-branch').addEventListener('change', () => {
    const bId = $('inv-branch').value;
    const type = $('inv-type').value;
    if (type !== 'opening_balance') {
      populateInvoicePartySelect(type, null, bId);
    }
    $('inv-items-container').innerHTML = '';
    addInvoiceItemRow(null, bId);
  });

  $('btn-add-inv-row').addEventListener('click', () => addInvoiceItemRow());
  $('inv-currency').addEventListener('change', () => recalcInvoiceFormTotals(false));
  $('inv-paid').addEventListener('input', () => recalcInvoiceFormTotals(false));
  $('btn-pay-full').addEventListener('click', () => recalcInvoiceFormTotals(true));
  $('btn-pay-zero').addEventListener('click', () => {
    $('inv-paid').value = 0;
    recalcInvoiceFormTotals(false);
  });
  $('btn-inline-add-party').addEventListener('click', () => {
    const type = $('inv-type').value === 'purchase' ? 'supplier' : 'customer';
    const bId = getEffectiveWriteBranch('inv-branch');
    openPartyModal(
      type,
      null,
      (newId) => {
        populateInvoicePartySelect($('inv-type').value, newId, bId);
      },
      bId
    );
  });
  $('invoice-form').addEventListener('submit', handleInvoiceSubmit);

  // نموذج إلغاء / مرتجع فاتورة
  $('cancel-invoice-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      const id = $('cancel-inv-id').value;
      const reason = $('cancel-reason').value;
      if (isCloudMode()) await cloudCancelInvoice(id, reason);
      else await cancelInvoice(id, reason);
      closeModal('modal-cancel-invoice');
      showToast('تم إلغاء الفاتورة وإعادة ضبط المخزون والرصيد بنجاح', 'success');
      await refreshData();
    } catch (err) {
      showToast(err.message || 'تعذر إلغاء الفاتورة', 'error');
    }
  });

  // نموذج الصنف
  $('product-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      const id = $('prod-id').value || null;
      const initialStock = id ? 0 : Number($('prod-initial-stock').value) || 0;
      const prodPayload = {
        id: id ? (isCloudMode() ? id : Number(id)) : null,
        name: $('prod-name').value,
        model: $('prod-model').value,
        category: $('prod-category').value,
        currency: $('prod-currency').value,
        default_buy_price: $('prod-buy-price').value,
        default_sell_price: $('prod-sell-price').value
      };
      if (isCloudMode()) {
        await cloudSaveProduct(prodPayload, getEffectiveWriteBranch('prod-branch'), initialStock);
      } else {
        await saveProduct(prodPayload, initialStock);
      }
      closeModal('modal-product-form');
      showToast(id ? 'تم تعديل الصنف بنجاح' : 'تمت إضافة الصنف للمخزن بنجاح', 'success');
      await refreshData();
    } catch (err) {
      showToast(err.message || 'تعذر حفظ الصنف', 'error');
    }
  });

  // نموذج الزبون / التاجر
  $('party-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      const id = $('party-id').value || null;
      const partyPayload = {
        id: id ? (isCloudMode() ? id : Number(id)) : null,
        type: $('party-type').value,
        name: $('party-name').value,
        phone: $('party-phone').value,
        notes: $('party-notes').value
      };
      const savedId = isCloudMode()
        ? await cloudSaveParty(partyPayload, getEffectiveWriteBranch('party-branch'))
        : await saveParty(partyPayload);
      const cb = state.inlinePartyCallback;
      state.inlinePartyCallback = null;
      closeModal('modal-party-form');
      await refreshData();
      if (typeof cb === 'function') cb(savedId);
      showToast('تم حفظ البيانات بنجاح', 'success');
    } catch (err) {
      showToast(err.message || 'تعذر الحفظ', 'error');
    }
  });

  // نموذج سند القبض / الدفع
  $('pay-direction').addEventListener('change', (e) => {
    const dir = e.target.value;
    $('pay-modal-title').textContent = dir === 'out' ? '💵 سند دفع لتاجر / مورد' : '💵 سند قبض من زبون';
    populatePaymentParties(dir);
    updatePaymentDebtPreview();
  });
  $('pay-party').addEventListener('change', updatePaymentDebtPreview);
  $('pay-target-currency').addEventListener('change', updatePaymentConversionPreview);
  $('pay-actual-currency').addEventListener('change', updatePaymentConversionPreview);
  $('pay-amount').addEventListener('input', updatePaymentConversionPreview);
  $('pay-exchange-rate').addEventListener('input', updatePaymentConversionPreview);

  $('payment-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      const rawPartyId = $('pay-party').value;
      const partyObj = state.rawData.parties.find((p) => String(p.id) === String(rawPartyId));
      const payPayload = {
        party_id: isCloudMode() ? String(rawPartyId) : Number(rawPartyId),
        direction: $('pay-direction').value,
        target_debt_currency: $('pay-target-currency').value,
        currency: $('pay-actual-currency').value,
        amount: Number($('pay-amount').value),
        exchange_rate: Number($('pay-exchange-rate').value) || state.data.settings.default_exchange_rate,
        payment_date: $('pay-date').value ? new Date($('pay-date').value).toISOString() : new Date().toISOString(),
        notes: $('pay-notes').value
      };
      if (isCloudMode()) {
        await cloudAddPayment(payPayload, partyObj?.branchId || getEffectiveWriteBranch());
      } else {
        await addPayment(payPayload);
      }
      closeModal('modal-payment-form');
      showToast('تم تسجيل السند وتحديث الرصيد بنجاح ✅', 'success');
      await refreshData();
    } catch (err) {
      showToast(err.message || 'تعذر حفظ السند', 'error');
    }
  });

  // نموذج المصروف
  $('expense-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      const expPayload = {
        title: $('exp-title').value,
        amount: Number($('exp-amount').value),
        currency: $('exp-currency').value,
        expense_date: $('exp-date').value ? new Date($('exp-date').value).toISOString() : new Date().toISOString(),
        notes: $('exp-notes').value
      };
      if (isCloudMode()) {
        await cloudSaveExpense(expPayload, getEffectiveWriteBranch('exp-branch'));
      } else {
        await saveExpense(expPayload);
      }
      closeModal('modal-expense-form');
      showToast('تم تسجيل المصروف بنجاح', 'success');
      await refreshData();
    } catch (err) {
      showToast(err.message || 'تعذر حفظ المصروف', 'error');
    }
  });

  // ملخص الدفتر الورقي
  $('paper-period-pills').addEventListener('click', (e) => {
    const btn = e.target.closest('.pill');
    if (!btn) return;
    state.paperPeriod = btn.dataset.paperPeriod;
    document.querySelectorAll('#paper-period-pills .pill').forEach((p) => p.classList.toggle('active', p === btn));
    renderPaperLedgerContent();
  });

  // خطوات التذكير الأسبوعي
  $('btn-weekly-backup-now').addEventListener('click', () => handleExportBackup(true));
  $('btn-weekly-mark-done').addEventListener('click', async () => {
    await saveSettings({ last_weekly_backup_date: new Date().toISOString() });
    closeModal('modal-weekly-guide');
    await refreshData();
    showToast('ممتاز! تم تأكيد الجرد الأسبوعي وتصفير العداد ✅', 'success');
  });

  // النسخ الاحتياطي والاستعادة والإعدادات
  $('btn-backup-share').addEventListener('click', () => handleExportBackup(true));
  $('btn-backup-download').addEventListener('click', () => handleExportBackup(false));
  $('btn-restore-trigger').addEventListener('click', () => $('restore-file-input').click());
  $('restore-file-input').addEventListener('change', handleRestoreFileSelected);
  $('btn-confirm-restore').addEventListener('click', async () => {
    if (!state.pendingRestore) return;
    try {
      await importAllData(state.pendingRestore);
      state.pendingRestore = null;
      closeModal('modal-restore-preview');
      await refreshData();
      showToast('تمت استعادة النسخة الاحتياطية محلياً بنجاح ✅', 'success', 4000);
    } catch (err) {
      showToast(err.message || 'فشل استعادة البيانات', 'error');
    }
  });

  $('settings-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const newSettings = {
      shop_name: $('set-shop-name').value.trim() || 'محل كهربائيات - وكيل الحافظ',
      shop_phone: $('set-shop-phone').value.trim(),
      default_exchange_rate: Number($('set-exchange-rate').value) || 14500,
      low_stock_threshold: Math.max(0, Number($('set-low-stock').value) || 0)
    };
    await saveSettings(newSettings);
    if (isCloudMode() && state.cloud.isOwner) {
      await updateShopSettingsCloud({
        shopName: newSettings.shop_name,
        shopPhone: newSettings.shop_phone,
        defaultExchangeRate: newSettings.default_exchange_rate,
        lowStockThreshold: newSettings.low_stock_threshold
      });
    }
    await refreshData();
    showToast('تم حفظ إعدادات المحل بنجاح', 'success');
  });

  // تفعيل إشعارات المتصفح
  $('btn-enable-notifications').addEventListener('click', async () => {
    if (!('Notification' in window)) {
      showToast('متصفحك لا يدعم إشعارات النظام — ستعمل التذكيرات داخل التطبيق تلقائياً', 'info');
      return;
    }
    try {
      const perm = await Notification.requestPermission();
      await saveSettings({ notifications_enabled: perm === 'granted' });
      await refreshData();
      showToast(
        perm === 'granted' ? 'تم تفعيل الإشعارات بنجاح 🔔' : 'لم يتم منح إذن الإشعارات (التذكيرات داخل التطبيق ستبقى فعالة)',
        perm === 'granted' ? 'success' : 'info'
      );
    } catch {
      showToast('تعذر طلب إذن الإشعارات', 'error');
    }
  });

  // زر تثبيت PWA
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    state.deferredInstallPrompt = e;
    $('btn-install-pwa').classList.remove('hidden');
  });

  $('btn-install-pwa').addEventListener('click', async () => {
    if (!state.deferredInstallPrompt) return;
    state.deferredInstallPrompt.prompt();
    const { outcome } = await state.deferredInstallPrompt.userChoice;
    if (outcome === 'accepted') {
      $('btn-install-pwa').classList.add('hidden');
      showToast('جاري تثبيت التطبيق على الشاشة الرئيسية 📲', 'success');
    }
    state.deferredInstallPrompt = null;
  });

  window.addEventListener('appinstalled', () => {
    $('btn-install-pwa').classList.add('hidden');
    showToast('تم تثبيت التطبيق بنجاح على هاتفك! 🎉', 'success');
  });

  window.addEventListener('online', updateOnlineStatus);
  window.addEventListener('offline', updateOnlineStatus);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') {
      checkAndRenderReminders();
    }
  });
}

function syncHomePeriodPills() {
  document.querySelectorAll('#home-period-pills .pill').forEach((p) => {
    p.classList.toggle('active', p.dataset.period === state.homePeriod);
  });
  $('custom-date-box').classList.toggle('hidden', state.homePeriod !== 'custom');
}

// ==================== تسجيل Service Worker وتشغيل التطبيق ====================
async function registerServiceWorker() {
  if ('serviceWorker' in navigator) {
    try {
      await navigator.serviceWorker.register('./service-worker.js');
    } catch (err) {
      console.warn('Service Worker registration skipped:', err);
    }
  }
}

async function init() {
  try {
    await openDB();
    bindEvents();

    const today = getLocalDateKey();
    const firstOfMonth = `${today.slice(0, 8)}01`;
    state.customStart = firstOfMonth;
    state.customEnd = today;
    $('custom-start-date').value = firstOfMonth;
    $('custom-end-date').value = today;

    await refreshData();
    registerServiceWorker();

    // تهيئة المزامنة السحابية في الخلفية بدون تعطيل العمل الأوفلاين
    initCloudSync(() => {
      refreshData();
    });

    setInterval(checkAndRenderReminders, 5 * 60 * 1000);
  } catch (err) {
    console.error(err);
    showToast('حدث خطأ عند تشغيل قاعدة البيانات المحلية', 'error', 6000);
  }
}

document.addEventListener('DOMContentLoaded', init);
