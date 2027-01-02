import test from 'node:test';
import assert from 'node:assert/strict';

import {
  formatMoney,
  filterDataByBranch,
  computePartyBalances,
  computeEconomicReport,
  computeProductMovement,
  getPartyStatement,
  getDateRange
} from '../js/reports.js';

import {
  formatInvoiceShareText,
  formatPaperLedgerText
} from '../js/backup.js';

// مجموعة بيانات اختبارية شاملة تحاكي عمل محل كهربائيات - وكيل الحافظ
function buildSampleDataset() {
  return {
    settings: {
      shop_name: 'محل كهربائيات - وكيل الحافظ',
      shop_phone: '0944123456',
      default_exchange_rate: 14500,
      low_stock_threshold: 2
    },
    products: [
      { id: 1, name: 'براد الحافظ 22 قدم', model: 'HF-22', category: 'برادات', default_buy_price: 540, default_sell_price: 620, currency: 'USD', current_stock: 2 },
      { id: 2, name: 'مروحة شحن الحافظ', model: 'HF-FAN', category: 'مراوح', default_buy_price: 600000, default_sell_price: 750000, currency: 'SYP', current_stock: 6 }
    ],
    parties: [
      { id: 10, name: 'شركة الحافظ للأجهزة', phone: '011555', type: 'supplier', notes: '' },
      { id: 20, name: 'أحمد العلي', phone: '094477', type: 'customer', notes: '' }
    ],
    invoices: [
      // 1. رصيد افتتاحي: 2 براد
      {
        id: 1, invoice_number: 1001, type: 'opening_balance', party_id: null,
        invoice_date: '2026-12-01T09:00:00.000Z', currency: 'USD', exchange_rate: 14500,
        total_amount: 1080, paid_amount: 0, remaining_amount: 0, status: 'active', notes: 'جرد بداية'
      },
      // 2. شراء من شركة الحافظ: 2 براد بسعر 540$ (الإجمالي 1080$، مدفوع 500$، متبقي 580$)
      {
        id: 2, invoice_number: 1002, type: 'purchase', party_id: 10,
        invoice_date: '2026-12-10T10:00:00.000Z', currency: 'USD', exchange_rate: 14500,
        total_amount: 1080, paid_amount: 500, remaining_amount: 580, status: 'active', notes: ''
      },
      // 3. شراء مراوح بالليرة: 8 مراوح بسعر 600,000 ل.س (الإجمالي 4,800,000، مدفوع 4,800,000)
      {
        id: 3, invoice_number: 1003, type: 'purchase', party_id: 10,
        invoice_date: '2026-12-11T10:00:00.000Z', currency: 'SYP', exchange_rate: 14500,
        total_amount: 4800000, paid_amount: 4800000, remaining_amount: 0, status: 'active', notes: ''
      },
      // 4. بيع لأحمد العلي: 2 براد بسعر 620$ (الإجمالي 1240$، مدفوع 910$، متبقي 330$)
      {
        id: 4, invoice_number: 1004, type: 'sale', party_id: 20,
        invoice_date: '2026-12-20T14:00:00.000Z', currency: 'USD', exchange_rate: 14500,
        total_amount: 1240, paid_amount: 910, remaining_amount: 330, status: 'active', notes: 'كفالة سنتين'
      },
      // 5. بيع مراوح نقدي بالليرة: 2 مروحة بسعر 750,000 ل.س (الإجمالي 1,500,000 ل.س)
      {
        id: 5, invoice_number: 1005, type: 'sale', party_id: null,
        invoice_date: '2026-12-22T15:00:00.000Z', currency: 'SYP', exchange_rate: 14500,
        total_amount: 1500000, paid_amount: 1500000, remaining_amount: 0, status: 'active', notes: ''
      },
      // 6. فاتورة بيع ملغاة (مرتجع): يجب استبعادها من الأرباح والديون وحركة المخزون!
      {
        id: 6, invoice_number: 1006, type: 'sale', party_id: 20,
        invoice_date: '2026-12-23T11:00:00.000Z', currency: 'USD', exchange_rate: 14500,
        total_amount: 620, paid_amount: 0, remaining_amount: 620, status: 'cancelled', notes: 'مرتجع'
      }
    ],
    invoice_items: [
      { id: 1, invoice_id: 1, product_id: 1, quantity: 2, unit_price: 540, buy_price_at_moment: 540, serial_numbers: '' },
      { id: 2, invoice_id: 2, product_id: 1, quantity: 2, unit_price: 540, buy_price_at_moment: 540, serial_numbers: '' },
      { id: 3, invoice_id: 3, product_id: 2, quantity: 8, unit_price: 600000, buy_price_at_moment: 600000, serial_numbers: '' },
      { id: 4, invoice_id: 4, product_id: 1, quantity: 2, unit_price: 620, buy_price_at_moment: 540, serial_numbers: 'HF-22-9001, HF-22-9002' },
      { id: 5, invoice_id: 5, product_id: 2, quantity: 2, unit_price: 750000, buy_price_at_moment: 600000, serial_numbers: '' },
      { id: 6, invoice_id: 6, product_id: 1, quantity: 1, unit_price: 620, buy_price_at_moment: 540, serial_numbers: 'HF-CANCELLED' }
    ],
    payments: [
      // سند قبض بعملة مختلفة: أحمد عليه 330$، دفع 1,450,000 ل.س بسعر 14,500 = خصم 100$ من دين الدولار!
      {
        id: 1, party_id: 20, direction: 'in',
        amount: 1450000, currency: 'SYP',
        target_debt_currency: 'USD', exchange_rate: 14500, converted_amount: 100,
        payment_date: '2026-12-25T16:00:00.000Z', notes: 'دفع بالليرة عن دين الدولار'
      },
      // سند دفع لتاجر (شركة الحافظ): دفع 180$
      {
        id: 2, party_id: 10, direction: 'out',
        amount: 180, currency: 'USD',
        target_debt_currency: 'USD', exchange_rate: 1, converted_amount: 180,
        payment_date: '2026-12-26T12:00:00.000Z', notes: ''
      }
    ],
    expenses: [
      { id: 1, title: 'كهرباء وأمبيرات', amount: 100000, currency: 'SYP', expense_date: '2026-12-24T10:00:00.000Z', notes: '' },
      { id: 2, title: 'صيانة', amount: 20, currency: 'USD', expense_date: '2026-12-24T12:00:00.000Z', notes: '' }
    ]
  };
}

test('1. تنسيق العملتين المفصولتين بدقة (USD & SYP)', () => {
  assert.equal(formatMoney(620, 'USD'), '$620');
  assert.equal(formatMoney(125.5, 'USD'), '$125.50');
  assert.equal(formatMoney(1450000, 'SYP'), '1,450,000 ل.س');
  assert.equal(formatMoney(-20, 'USD'), '-$20');
});

test('2. فصل العملتين + خصم دين الدولار عند الدفع بالليرة السورية (Cross-Currency)', () => {
  const data = buildSampleDataset();
  const balances = computePartyBalances(data);

  // الزبون أحمد العلي: اشترى بـ 1240$، دفع 910$ وقت الفاتورة + سدد 1,450,000 ل.س (معادل 100$)
  // الفاتورة الملغاة (#1006 بقيمة 620$) يجب ألا تُحتسب!
  const ahmad = balances.get(20);
  assert.equal(ahmad.totalSales.USD, 1240);
  assert.equal(ahmad.totalPaidByCustomer.USD, 1010); // 910 + 100
  assert.equal(ahmad.receivable.USD, 230);           // 1240 - 1010 = 230$
  assert.equal(ahmad.receivable.SYP, 0);

  // التاجر شركة الحافظ: اشترينا منه بـ 1080$، دفعنا 500$ بالفاتورة + 180$ سند دفع = 680$، المتبقي 400$
  const hafez = balances.get(10);
  assert.equal(hafez.totalPurchases.USD, 1080);
  assert.equal(hafez.totalPaidToSupplier.USD, 680);
  assert.equal(hafez.payable.USD, 400);
  assert.equal(hafez.totalPurchases.SYP, 4800000);
  assert.equal(hafez.payable.SYP, 0);
});

test('3. الجدول الاقتصادي وصافي الربح والتدفق النقدي المفصول بالعملتين', () => {
  const data = buildSampleDataset();
  const start = new Date('2026-12-01T00:00:00.000Z');
  const end = new Date('2026-12-31T23:59:59.999Z');
  const report = computeEconomicReport(data, start, end);

  // المبيعات الفعالة فقط (استبعاد الملغاة #1006)
  assert.equal(report.sales.USD, 1240);
  assert.equal(report.sales.SYP, 1500000);

  // المشتريات (بدون الرصيد الافتتاحي)
  assert.equal(report.purchases.USD, 1080);
  assert.equal(report.purchases.SYP, 4800000);

  // المصاريف
  assert.equal(report.expenses.USD, 20);
  assert.equal(report.expenses.SYP, 100000);

  // الربح الإجمالي:
  // USD: 2 براد × (620 - 540) = 160$  -> صافي الربح = 160 - 20 = 140$
  // SYP: 2 مروحة × (750,000 - 600,000) = 300,000 ل.س -> صافي الربح = 300,000 - 100,000 = 200,000 ل.س
  assert.equal(report.grossProfit.USD, 160);
  assert.equal(report.netProfit.USD, 140);
  assert.equal(report.grossProfit.SYP, 300000);
  assert.equal(report.netProfit.SYP, 200000);

  // المقبوض النقدي الفعلي (الصندوق):
  // USD: 910$ (من فاتورة البيع)
  // SYP: 1,500,000 (مبيع نقدي) + 1,450,000 (سند قبض بالليرة عن دين الدولار!) = 2,950,000 ل.س
  assert.equal(report.cashIn.USD, 910);
  assert.equal(report.cashIn.SYP, 2950000);

  // الديون الإجمالية
  assert.equal(report.totalReceivables.USD, 230);
  assert.equal(report.totalPayables.USD, 400);

  // عدد الفواتير الملغاة ونقص المخزون (البراد متبقي 2 <= 2)
  assert.equal(report.counts.cancelled, 1);
  assert.equal(report.lowStockProducts.length, 1);
  assert.equal(report.lowStockProducts[0].id, 1);
});

test('4. معادلة حركة الصنف بالتاريخ (الرصيد السابق + الداخل - الخارج = المتبقي)', () => {
  const data = buildSampleDataset();

  // كامل الفترة لبراد الحافظ (id=1): افتتاحي +2، شراء +2، بيع -2 (الملغاة مستبعدة!) = متبقي 2
  const full = computeProductMovement(data, 1);
  assert.equal(full.previousBalance, 0);
  assert.equal(full.totalIn, 4);
  assert.equal(full.totalOut, 2);
  assert.equal(full.endingBalance, 2);
  assert.equal(full.rows.length, 3); // افتتاحي + شراء + بيع فعال فقط

  // فترة مخصصة من 2026-12-15 إلى 2026-12-31: الرصيد السابق = 4، الداخل = 0، الخارج = 2، المتبقي = 2
  const ranged = computeProductMovement(data, 1, '2026-12-15', '2026-12-31');
  assert.equal(ranged.previousBalance, 4);
  assert.equal(ranged.totalIn, 0);
  assert.equal(ranged.totalOut, 2);
  assert.equal(ranged.endingBalance, 2);
});

test('5. كشف حساب الزبون وتنسيق مشاركة واتساب وملخص الدفتر الورقي', () => {
  const data = buildSampleDataset();
  const stmt = getPartyStatement(data, 20);
  // 2 فواتير (فعالة + ملغاة موثقة) + 1 سند قبض = 3 حركات
  assert.equal(stmt.length, 3);

  const inv = data.invoices[3];
  const items = data.invoice_items.filter((i) => i.invoice_id === inv.id);
  const prodMap = new Map(data.products.map((p) => [p.id, p]));
  const party = data.parties.find((p) => p.id === inv.party_id);

  const waText = formatInvoiceShareText(inv, items, prodMap, party, data.settings);
  assert.match(waText, /وكيل الحافظ/);
  assert.match(waText, /#1004/);
  assert.match(waText, /HF-22-9001/);
  assert.match(waText, /\$1,240/);

  const range = getDateRange('monthly');
  const rep = computeEconomicReport(data, new Date('2026-12-01T00:00:00Z'), new Date('2026-12-31T23:59:59Z'));
  const ledgerText = formatPaperLedgerText(rep, range.label, data.settings);
  assert.match(ledgerText, /ملخص الدفتر الورقي/);
  assert.match(ledgerText, /\$140/);
  assert.match(ledgerText, /200,000 ل\.س/);
});

test('6. عزل بيانات الفرع الأول عن الفرع الثاني وحساب الإجمالي للمدير', () => {
  const multi = {
    settings: { low_stock_threshold: 2 },
    products: [
      { id: 'p1', branchId: 'branch_1', name: 'براد 1', currency: 'USD', default_buy_price: 500, default_sell_price: 600, current_stock: 3 },
      { id: 'p2', branchId: 'branch_2', name: 'غسالة 2', currency: 'USD', default_buy_price: 300, default_sell_price: 400, current_stock: 1 }
    ],
    parties: [
      { id: 'c1', branchId: 'branch_1', name: 'زبون فرع 1', type: 'customer' },
      { id: 'c2', branchId: 'branch_2', name: 'زبون فرع 2', type: 'customer' }
    ],
    invoices: [
      { id: 'i1', branchId: 'branch_1', invoice_number: 1001, type: 'sale', party_id: 'c1', invoice_date: '2026-12-15T10:00:00Z', currency: 'USD', exchange_rate: 14500, total_amount: 600, paid_amount: 400, remaining_amount: 200, status: 'active' },
      { id: 'i2', branchId: 'branch_2', invoice_number: 2001, type: 'sale', party_id: 'c2', invoice_date: '2026-12-15T12:00:00Z', currency: 'USD', exchange_rate: 14500, total_amount: 400, paid_amount: 400, remaining_amount: 0, status: 'active' }
    ],
    invoice_items: [
      { id: 'it1', invoice_id: 'i1', product_id: 'p1', quantity: 1, unit_price: 600, buy_price_at_moment: 500 },
      { id: 'it2', invoice_id: 'i2', product_id: 'p2', quantity: 1, unit_price: 400, buy_price_at_moment: 300 }
    ],
    payments: [],
    expenses: [
      { id: 'e1', branchId: 'branch_1', title: 'مصروف فرع 1', amount: 25, currency: 'USD', expense_date: '2026-12-15T11:00:00Z' }
    ]
  };

  const start = new Date('2026-12-01T00:00:00Z');
  const end = new Date('2026-12-31T23:59:59Z');

  const r1 = computeEconomicReport(filterDataByBranch(multi, 'branch_1'), start, end);
  const r2 = computeEconomicReport(filterDataByBranch(multi, 'branch_2'), start, end);
  const rAll = computeEconomicReport(filterDataByBranch(multi, 'all'), start, end);

  assert.equal(r1.sales.USD, 600);
  assert.equal(r1.netProfit.USD, 75); // 100 - 25
  assert.equal(r1.totalReceivables.USD, 200);

  assert.equal(r2.sales.USD, 400);
  assert.equal(r2.netProfit.USD, 100);
  assert.equal(r2.totalReceivables.USD, 0);

  assert.equal(rAll.sales.USD, 1000);
  assert.equal(rAll.netProfit.USD, 175);
  assert.equal(rAll.totalReceivables.USD, 200);
});
