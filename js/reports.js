/**
 * js/reports.js
 * محرك الحسابات الاقتصادية، الأرباح، الديون المفصولة بالعملتين، وحركة المخزون
 */

import { roundByCurrency } from './db.js';

/**
 * تنسيق المبالغ بوضوح وفصل تام بين الدولار والليرة السورية
 */
export function formatMoney(amount, currency = 'USD') {
  const num = Number(amount) || 0;
  const sign = num < 0 ? '-' : '';
  const abs = Math.abs(num);
  if (currency === 'USD') {
    const formatted = abs.toLocaleString('en-US', {
      minimumFractionDigits: abs % 1 === 0 ? 0 : 2,
      maximumFractionDigits: 2
    });
    return `${sign}$${formatted}`;
  }
  const formatted = Math.round(abs).toLocaleString('en-US');
  return `${sign}${formatted} ل.س`;
}

/**
 * تنسيق التاريخ والوقت بشكل عربي واضح وسهل القراءة
 */
export function formatDateAr(isoString) {
  if (!isoString) return '—';
  const d = new Date(isoString);
  if (Number.isNaN(d.getTime())) return '—';
  const day = String(d.getDate()).padStart(2, '0');
  const month = String(d.getMonth() + 1).padStart(2, '0');
  const year = d.getFullYear();
  return `${year}/${month}/${day}`;
}

export function formatDateTimeAr(isoString) {
  if (!isoString) return '—';
  const d = new Date(isoString);
  if (Number.isNaN(d.getTime())) return '—';
  const datePart = formatDateAr(isoString);
  let hours = d.getHours();
  const minutes = String(d.getMinutes()).padStart(2, '0');
  const ampm = hours >= 12 ? 'م' : 'ص';
  hours = hours % 12 || 12;
  return `${datePart} • ${hours}:${minutes} ${ampm}`;
}

/**
 * إرجاع مفتاح اليوم المحلي بصيغة YYYY-MM-DD
 */
export function getLocalDateKey(date = new Date()) {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function getLocalMonthKey(date = new Date()) {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  return `${y}-${m}`;
}

/**
 * حساب بداية ونهاية الفترة الزمنية للفلاتر السريعة
 */
export function getDateRange(period, customStart = '', customEnd = '') {
  const now = new Date();
  let start = new Date(now);
  let end = new Date(now);
  let label = '';

  if (period === 'daily') {
    start.setHours(0, 0, 0, 0);
    end.setHours(23, 59, 59, 999);
    label = `اليوم (${formatDateAr(start.toISOString())})`;
  } else if (period === 'weekly') {
    start.setDate(now.getDate() - 6);
    start.setHours(0, 0, 0, 0);
    end.setHours(23, 59, 59, 999);
    label = `آخر 7 أيام (${formatDateAr(start.toISOString())} - ${formatDateAr(end.toISOString())})`;
  } else if (period === 'monthly') {
    start = new Date(now.getFullYear(), now.getMonth(), 1, 0, 0, 0, 0);
    end = new Date(now.getFullYear(), now.getMonth() + 1, 0, 23, 59, 59, 999);
    label = `هذا الشهر (${now.getFullYear()}/${String(now.getMonth() + 1).padStart(2, '0')})`;
  } else if (period === 'yearly') {
    start = new Date(now.getFullYear(), 0, 1, 0, 0, 0, 0);
    end = new Date(now.getFullYear(), 11, 31, 23, 59, 59, 999);
    label = `سنة ${now.getFullYear()}`;
  } else if (period === 'custom') {
    start = customStart ? new Date(`${customStart}T00:00:00`) : new Date(now.getFullYear(), now.getMonth(), 1, 0, 0, 0, 0);
    end = customEnd ? new Date(`${customEnd}T23:59:59.999`) : new Date(now.getFullYear(), now.getMonth(), now.getDate(), 23, 59, 59, 999);
    if (start > end) {
      const tmp = start;
      start = end;
      end = tmp;
    }
    label = `فترة مخصصة (${formatDateAr(start.toISOString())} - ${formatDateAr(end.toISOString())})`;
  } else {
    // كل الفترات
    start = new Date(2000, 0, 1, 0, 0, 0, 0);
    end = new Date(2100, 11, 31, 23, 59, 59, 999);
    label = 'كامل السجل';
  }

  return { start, end, label };
}

function isWithinRange(isoDate, start, end) {
  if (!isoDate) return false;
  const t = new Date(isoDate).getTime();
  if (Number.isNaN(t)) return false;
  return t >= start.getTime() && t <= end.getTime();
}

/**
 * تصفية كامل بيانات المحل حسب الفرع (all | branch_1 | branch_2)
 */
export function filterDataByBranch(data, branchFilter = 'all') {
  if (!data || !branchFilter || branchFilter === 'all') return data;
  const matches = (rec) => (rec.branchId || 'branch_1') === branchFilter;

  const invoices = (data.invoices || []).filter(matches);
  const invIds = new Set(invoices.map((i) => String(i.id)));

  return {
    products: (data.products || []).filter(matches),
    parties: (data.parties || []).filter(matches),
    invoices,
    invoice_items: (data.invoice_items || []).filter((it) => invIds.has(String(it.invoice_id))),
    payments: (data.payments || []).filter(matches),
    expenses: (data.expenses || []).filter(matches),
    settings: data.settings
  };
}

/**
 * حساب أرصدة وديون جميع العملاء والتجار مفصولة بدقة بين USD و SYP
 */
export function computePartyBalances(data) {
  const map = new Map();
  const byStrId = new Map();

  for (const party of data.parties) {
    const entry = {
      party,
      totalSales: { USD: 0, SYP: 0 },
      totalPurchases: { USD: 0, SYP: 0 },
      paidOnSales: { USD: 0, SYP: 0 },
      paidOnPurchases: { USD: 0, SYP: 0 },
      paymentsInTarget: { USD: 0, SYP: 0 },
      paymentsOutTarget: { USD: 0, SYP: 0 },
      paymentsInActual: { USD: 0, SYP: 0 },
      paymentsOutActual: { USD: 0, SYP: 0 },
      receivable: { USD: 0, SYP: 0 }, // الدين الذي لنا عند الزبون
      payable: { USD: 0, SYP: 0 },    // الدين الذي علينا للتاجر
      totalPaidToSupplier: { USD: 0, SYP: 0 },
      totalPaidByCustomer: { USD: 0, SYP: 0 },
      invoiceCount: 0
    };
    map.set(party.id, entry);
    byStrId.set(String(party.id), entry);
  }

  for (const inv of data.invoices) {
    if (inv.status !== 'active' || !inv.party_id) continue;
    const entry = map.get(inv.party_id) || byStrId.get(String(inv.party_id));
    if (!entry) continue;
    const cur = inv.currency === 'SYP' ? 'SYP' : 'USD';
    entry.invoiceCount += 1;

    if (inv.type === 'sale') {
      entry.totalSales[cur] += Number(inv.total_amount) || 0;
      entry.paidOnSales[cur] += Number(inv.paid_amount) || 0;
    } else if (inv.type === 'purchase') {
      entry.totalPurchases[cur] += Number(inv.total_amount) || 0;
      entry.paidOnPurchases[cur] += Number(inv.paid_amount) || 0;
    }
  }

  for (const pay of data.payments) {
    const entry = map.get(pay.party_id) || byStrId.get(String(pay.party_id));
    if (!entry) continue;
    const actualCur = pay.currency === 'SYP' ? 'SYP' : 'USD';
    const targetCur = pay.target_debt_currency === 'SYP' ? 'SYP' : 'USD';
    const actualAmt = Number(pay.amount) || 0;
    const convertedAmt = Number(pay.converted_amount) || 0;

    if (pay.direction === 'in') {
      entry.paymentsInActual[actualCur] += actualAmt;
      entry.paymentsInTarget[targetCur] += convertedAmt;
    } else {
      entry.paymentsOutActual[actualCur] += actualAmt;
      entry.paymentsOutTarget[targetCur] += convertedAmt;
    }
  }

  for (const entry of map.values()) {
    for (const cur of ['USD', 'SYP']) {
      entry.totalPaidByCustomer[cur] = roundByCurrency(
        entry.paidOnSales[cur] + entry.paymentsInTarget[cur],
        cur
      );
      entry.totalPaidToSupplier[cur] = roundByCurrency(
        entry.paidOnPurchases[cur] + entry.paymentsOutTarget[cur],
        cur
      );

      const rawReceivable = entry.totalSales[cur] - entry.totalPaidByCustomer[cur];
      const rawPayable = entry.totalPurchases[cur] - entry.totalPaidToSupplier[cur];

      entry.receivable[cur] = roundByCurrency(Math.max(0, rawReceivable), cur);
      entry.payable[cur] = roundByCurrency(Math.max(0, rawPayable), cur);

      entry.totalSales[cur] = roundByCurrency(entry.totalSales[cur], cur);
      entry.totalPurchases[cur] = roundByCurrency(entry.totalPurchases[cur], cur);
    }
  }

  return map;
}

/**
 * حساب الجدول الاقتصادي الشامل لفترة زمنية محددة (مفصول USD & SYP)
 */
export function computeEconomicReport(data, start, end) {
  const sales = { USD: 0, SYP: 0 };
  const purchases = { USD: 0, SYP: 0 };
  const expenses = { USD: 0, SYP: 0 };
  const grossProfit = { USD: 0, SYP: 0 };
  const netProfit = { USD: 0, SYP: 0 };
  const cashIn = { USD: 0, SYP: 0 };
  const cashOut = { USD: 0, SYP: 0 };

  const counts = {
    sales: 0,
    purchases: 0,
    opening: 0,
    cancelled: 0,
    expenses: 0,
    payments: 0
  };

  // فهرسة عناصر الفواتير بسرعة
  const itemsByInvoice = new Map();
  for (const item of data.invoice_items) {
    if (!itemsByInvoice.has(item.invoice_id)) {
      itemsByInvoice.set(item.invoice_id, []);
    }
    itemsByInvoice.get(item.invoice_id).push(item);
  }

  // معالجة الفواتير ضمن الفترة
  for (const inv of data.invoices) {
    if (!isWithinRange(inv.invoice_date, start, end)) continue;

    if (inv.status === 'cancelled') {
      counts.cancelled += 1;
      continue;
    }

    const cur = inv.currency === 'SYP' ? 'SYP' : 'USD';
    const total = Number(inv.total_amount) || 0;
    const paid = Number(inv.paid_amount) || 0;

    if (inv.type === 'sale') {
      counts.sales += 1;
      sales[cur] += total;
      cashIn[cur] += paid;

      // الربح الإجمالي الحقيقي من تكلفة الشراء لحظة البيع
      const invItems = itemsByInvoice.get(inv.id) || [];
      for (const it of invItems) {
        const qty = Number(it.quantity) || 0;
        const unitSell = Number(it.unit_price) || 0;
        const unitBuy = Number(it.buy_price_at_moment) || 0;
        grossProfit[cur] += (unitSell - unitBuy) * qty;
      }
    } else if (inv.type === 'purchase') {
      counts.purchases += 1;
      purchases[cur] += total;
      cashOut[cur] += paid;
    } else if (inv.type === 'opening_balance') {
      counts.opening += 1;
    }
  }

  // سندات القبض والدفع ضمن الفترة (للتدفق النقدي الفعلي بالعملة المقبوضة/المدفوعة)
  for (const pay of data.payments) {
    if (!isWithinRange(pay.payment_date, start, end)) continue;
    counts.payments += 1;
    const cur = pay.currency === 'SYP' ? 'SYP' : 'USD';
    const amt = Number(pay.amount) || 0;
    if (pay.direction === 'in') {
      cashIn[cur] += amt;
    } else {
      cashOut[cur] += amt;
    }
  }

  // المصاريف ضمن الفترة
  const periodExpenses = [];
  for (const exp of data.expenses) {
    if (!isWithinRange(exp.expense_date, start, end)) continue;
    counts.expenses += 1;
    periodExpenses.push(exp);
    const cur = exp.currency === 'SYP' ? 'SYP' : 'USD';
    const amt = Number(exp.amount) || 0;
    expenses[cur] += amt;
    cashOut[cur] += amt;
  }

  // حساب صافي الربح (الربح الإجمالي من المبيعات - المصاريف)
  for (const cur of ['USD', 'SYP']) {
    sales[cur] = roundByCurrency(sales[cur], cur);
    purchases[cur] = roundByCurrency(purchases[cur], cur);
    expenses[cur] = roundByCurrency(expenses[cur], cur);
    grossProfit[cur] = roundByCurrency(grossProfit[cur], cur);
    netProfit[cur] = roundByCurrency(grossProfit[cur] - expenses[cur], cur);
    cashIn[cur] = roundByCurrency(cashIn[cur], cur);
    cashOut[cur] = roundByCurrency(cashOut[cur], cur);
  }

  // الديون الحالية الإجمالية (تراكمية) لنا وعلينا
  const partyBalances = computePartyBalances(data);
  const totalReceivables = { USD: 0, SYP: 0 };
  const totalPayables = { USD: 0, SYP: 0 };

  for (const entry of partyBalances.values()) {
    totalReceivables.USD += entry.receivable.USD;
    totalReceivables.SYP += entry.receivable.SYP;
    totalPayables.USD += entry.payable.USD;
    totalPayables.SYP += entry.payable.SYP;
  }

  // فواتير بيع نقدية غير مرتبطة بزبون مع بقاء دين (احتياطياً)
  for (const inv of data.invoices) {
    if (inv.status === 'active' && !inv.party_id && Number(inv.remaining_amount) > 0) {
      const cur = inv.currency === 'SYP' ? 'SYP' : 'USD';
      if (inv.type === 'sale') totalReceivables[cur] += Number(inv.remaining_amount);
      if (inv.type === 'purchase') totalPayables[cur] += Number(inv.remaining_amount);
    }
  }

  for (const cur of ['USD', 'SYP']) {
    totalReceivables[cur] = roundByCurrency(totalReceivables[cur], cur);
    totalPayables[cur] = roundByCurrency(totalPayables[cur], cur);
  }

  // تنبيهات نقص المخزون
  const threshold = Number(data.settings?.low_stock_threshold ?? 2);
  const lowStockProducts = data.products.filter((p) => Number(p.current_stock) <= threshold);

  // إجمالي قيمة المخزون الحالي بسعر التكلفة
  const inventoryValue = { USD: 0, SYP: 0 };
  for (const p of data.products) {
    const cur = p.currency === 'SYP' ? 'SYP' : 'USD';
    const stock = Math.max(0, Number(p.current_stock) || 0);
    inventoryValue[cur] += stock * (Number(p.default_buy_price) || 0);
  }
  inventoryValue.USD = roundByCurrency(inventoryValue.USD, 'USD');
  inventoryValue.SYP = roundByCurrency(inventoryValue.SYP, 'SYP');

  return {
    sales,
    purchases,
    expenses,
    grossProfit,
    netProfit,
    cashIn,
    cashOut,
    totalReceivables,
    totalPayables,
    inventoryValue,
    counts,
    periodExpenses,
    lowStockProducts,
    partyBalances
  };
}

/**
 * كشف حركة صنف بالتاريخ:
 * الرصيد السابق + الداخل - الخارج = المتبقي الحالي
 */
export function computeProductMovement(data, productId, startDateStr = '', endDateStr = '') {
  const pid = String(productId);
  const invoiceMap = new Map(data.invoices.map((inv) => [String(inv.id), inv]));
  const partyMap = new Map(data.parties.map((p) => [String(p.id), p]));

  const startTs = startDateStr ? new Date(`${startDateStr}T00:00:00`).getTime() : null;
  const endTs = endDateStr ? new Date(`${endDateStr}T23:59:59.999`).getTime() : null;

  // جمع جميع الحركات الفعالة لهذا الصنف ومرتبة زمنياً من الأقدم للأحدث
  const allMovements = [];
  for (const item of data.invoice_items) {
    if (String(item.product_id) !== pid) continue;
    const inv = invoiceMap.get(String(item.invoice_id));
    if (!inv || inv.status !== 'active') continue;

    const qty = Number(item.quantity) || 0;
    const isIn = inv.type === 'purchase' || inv.type === 'opening_balance';
    const party = inv.party_id ? partyMap.get(String(inv.party_id)) : null;

    allMovements.push({
      date: inv.invoice_date,
      ts: new Date(inv.invoice_date).getTime(),
      invoice_id: inv.id,
      invoice_number: inv.invoice_number,
      type: inv.type,
      partyName:
        inv.type === 'opening_balance'
          ? 'رصيد افتتاحي'
          : party
            ? party.name
            : inv.type === 'sale'
              ? 'زبون نقدي'
              : 'مورد غير محدد',
      qtyIn: isIn ? qty : 0,
      qtyOut: isIn ? 0 : qty,
      unitPrice: Number(item.unit_price) || 0,
      currency: inv.currency,
      serialNumbers: item.serial_numbers || ''
    });
  }

  allMovements.sort((a, b) => a.ts - b.ts || String(a.invoice_id).localeCompare(String(b.invoice_id)));

  let previousBalance = 0;
  let totalIn = 0;
  let totalOut = 0;
  let running = 0;
  const rows = [];

  for (const mv of allMovements) {
    if (startTs !== null && mv.ts < startTs) {
      previousBalance += mv.qtyIn - mv.qtyOut;
      running = previousBalance;
      continue;
    }
    if (endTs !== null && mv.ts > endTs) {
      continue;
    }
    totalIn += mv.qtyIn;
    totalOut += mv.qtyOut;
    running += mv.qtyIn - mv.qtyOut;
    rows.push({
      ...mv,
      runningBalance: running
    });
  }

  const endingBalance = previousBalance + totalIn - totalOut;

  return {
    previousBalance,
    totalIn,
    totalOut,
    endingBalance,
    rows: rows.reverse() // عرض الأحدث أولاً في الواجهة مع بقاء الرصيد التراكمي دقيقاً
  };
}

/**
 * كشف حساب مفصل لزبون أو تاجر (الفواتير + سندات القبض/الدفع)
 */
export function getPartyStatement(data, partyId) {
  const pid = String(partyId);
  const itemsByInv = new Map();
  for (const it of data.invoice_items) {
    const k = String(it.invoice_id);
    if (!itemsByInv.has(k)) itemsByInv.set(k, []);
    itemsByInv.get(k).push(it);
  }
  const prodMap = new Map(data.products.map((p) => [String(p.id), p]));

  const entries = [];

  for (const inv of data.invoices) {
    if (String(inv.party_id || '') !== pid) continue;
    const invItems = (itemsByInv.get(String(inv.id)) || []).map((it) => ({
      ...it,
      productName: prodMap.get(String(it.product_id))?.name || 'صنف محذوف'
    }));
    entries.push({
      kind: 'invoice',
      date: inv.invoice_date,
      ts: new Date(inv.invoice_date).getTime(),
      invoice: inv,
      items: invItems
    });
  }

  for (const pay of data.payments) {
    if (String(pay.party_id || '') !== pid) continue;
    entries.push({
      kind: 'payment',
      date: pay.payment_date,
      ts: new Date(pay.payment_date).getTime(),
      payment: pay
    });
  }

  entries.sort((a, b) => b.ts - a.ts);
  return entries;
}
