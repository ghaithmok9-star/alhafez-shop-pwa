/**
 * js/backup.js
 * نظام الحماية الثلاثي للبيانات:
 * 1. مشاركة الفاتورة كنص منسق أو صورة PNG (واتساب / تلغرام)
 * 2. النسخ الاحتياطي الكامل بصيغة JSON واستعادته
 * 3. ملخص الدفتر الورقي (أهم 5 أرقام)
 */

import { formatMoney, formatDateTimeAr, formatDateAr } from './reports.js';

const TYPE_LABELS = {
  sale: 'فاتورة مبيع',
  purchase: 'فاتورة شراء (دخول بضاعة)',
  opening_balance: 'جرد بداية (رصيد افتتاحي)'
};

/**
 * 1-أ: تنسيق نص الفاتورة للمشاركة الفورية عبر واتساب أو تلغرام
 */
export function formatInvoiceShareText(invoice, items, productsMap, party, settings) {
  const shopName = settings?.shop_name || 'محل كهربائيات - وكيل الحافظ';
  const typeLabel = TYPE_LABELS[invoice.type] || 'فاتورة';
  const statusTag = invoice.status === 'cancelled' ? ' ❌ [ملغاة / مرتجع]' : '';
  const partyLabel =
    invoice.type === 'purchase'
      ? `التاجر/المورد: ${party ? party.name : 'غير محدد'}`
      : invoice.type === 'sale'
        ? `الزبون: ${party ? party.name : 'زبون نقدي'}${party?.phone ? ` (${party.phone})` : ''}`
        : 'النوع: رصيد افتتاحي للمخزن';

  const lines = [
    `⚡ *${shopName}*`,
    `🧾 *${typeLabel} رقم #${invoice.invoice_number}*${statusTag}`,
    `📅 التاريخ: ${formatDateTimeAr(invoice.invoice_date)}`,
    `👤 ${partyLabel}`,
    `────────────────────`,
    `📦 *الأصناف:*`
  ];

  items.forEach((it, idx) => {
    const prod = productsMap.get(it.product_id);
    const name = prod ? `${prod.name}${prod.model ? ` (${prod.model})` : ''}` : 'صنف';
    const sub = (Number(it.quantity) || 0) * (Number(it.unit_price) || 0);
    lines.push(
      `${idx + 1}. ${name}`,
      `   الكمية: ${it.quantity} × ${formatMoney(it.unit_price, invoice.currency)} = ${formatMoney(sub, invoice.currency)}`
    );
    if (it.serial_numbers) {
      lines.push(`   🔢 الرقم التسلسلي (الكفالة): ${it.serial_numbers}`);
    }
  });

  lines.push(`────────────────────`);
  lines.push(`💰 *الإجمالي:* ${formatMoney(invoice.total_amount, invoice.currency)}`);

  if (invoice.type !== 'opening_balance') {
    lines.push(`✅ *المدفوع:* ${formatMoney(invoice.paid_amount, invoice.currency)}`);
    if (Number(invoice.remaining_amount) > 0) {
      lines.push(`📌 *المتبقي (دين):* ${formatMoney(invoice.remaining_amount, invoice.currency)}`);
    } else {
      lines.push(`✨ *الحالة:* خالصة (مدفوعة بالكامل)`);
    }
  }

  if (invoice.notes) {
    lines.push(`📝 ملاحظات: ${invoice.notes}`);
  }
  if (settings?.shop_phone) {
    lines.push(`📞 للتواصل والكفالة: ${settings.shop_phone}`);
  }

  return lines.join('\n');
}

/**
 * مشاركة نص عبر Web Share API أو فتح واتساب مباشرة أو النسخ للحافظة
 */
export async function shareTextViaNativeOrWhatsApp(text, title = 'فاتورة - وكيل الحافظ', forceWhatsApp = false) {
  // دعم المشاركة الأصلية عند التشغيل كتطبيق أندرويد APK
  if (window.AndroidBridge && typeof window.AndroidBridge.shareText === 'function') {
    try {
      window.AndroidBridge.shareText(title, text);
      return { method: 'share', ok: true };
    } catch {
      // المتابعة للخيار البديل
    }
  }

  if (!forceWhatsApp && navigator.share) {
    try {
      await navigator.share({ title, text });
      return { method: 'share', ok: true };
    } catch (err) {
      if (err && err.name === 'AbortError') {
        return { method: 'cancelled', ok: false };
      }
    }
  }

  if (forceWhatsApp) {
    const waUrl = `https://wa.me/?text=${encodeURIComponent(text)}`;
    window.open(waUrl, '_blank', 'noopener,noreferrer');
    return { method: 'whatsapp', ok: true };
  }

  // نسخ للحافظة كبديل مضمون بدون إنترنت
  try {
    await navigator.clipboard.writeText(text);
    return { method: 'clipboard', ok: true };
  } catch {
    return { method: 'fallback', ok: false };
  }
}

/**
 * 1-ب: رسم الفاتورة كصورة PNG أنيقة عالية الدقة بدون أي مكتبات خارجية (Canvas API)
 */
export async function generateInvoiceImageBlob(invoice, items, productsMap, party, settings) {
  const shopName = settings?.shop_name || 'محل كهربائيات - وكيل الحافظ';
  const shopPhone = settings?.shop_phone || '';
  const typeLabel = TYPE_LABELS[invoice.type] || 'فاتورة';

  // حساب الارتفاع الديناميكي حسب عدد الأصناف
  const width = 800;
  const headerH = 170;
  const metaH = 135;
  const tableHeaderH = 54;
  let itemsH = 0;
  const preparedItems = items.map((it) => {
    const prod = productsMap.get(it.product_id);
    const title = prod ? prod.name : 'صنف';
    const model = prod?.model ? `موديل: ${prod.model}` : '';
    const serial = it.serial_numbers ? `سيريال الكفالة: ${it.serial_numbers}` : '';
    const rowH = 58 + (model ? 24 : 0) + (serial ? 26 : 0);
    itemsH += rowH;
    return {
      title,
      model,
      serial,
      qty: Number(it.quantity) || 0,
      unitPrice: formatMoney(it.unit_price, invoice.currency),
      subtotal: formatMoney((Number(it.quantity) || 0) * (Number(it.unit_price) || 0), invoice.currency),
      rowH
    };
  });

  const totalsH = invoice.type === 'opening_balance' ? 115 : 190;
  const notesH = invoice.notes ? 75 : 0;
  const footerH = 75;
  const height = headerH + metaH + tableHeaderH + Math.max(itemsH, 70) + totalsH + notesH + footerH + 40;

  const scale = 2;
  const canvas = document.createElement('canvas');
  canvas.width = width * scale;
  canvas.height = height * scale;
  const ctx = canvas.getContext('2d');
  ctx.scale(scale, scale);

  const fontFamily = '"Cairo", "Tajawal", "Segoe UI", Tahoma, Arial, sans-serif';

  // خلفية بيضاء نظيفة
  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(0, 0, width, height);

  // الترويسة الزرقاء الملكية
  const grad = ctx.createLinearGradient(0, 0, width, headerH);
  grad.addColorStop(0, '#0D47A1');
  grad.addColorStop(1, '#1565C0');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, width, headerH);

  // خط زخرفي سماوي أسفل الترويسة
  ctx.fillStyle = '#0288D1';
  ctx.fillRect(0, headerH - 8, width, 8);

  // عنوان المحل
  ctx.direction = 'rtl';
  ctx.textAlign = 'center';
  ctx.fillStyle = '#FFFFFF';
  ctx.font = `bold 34px ${fontFamily}`;
  ctx.fillText(shopName, width / 2, 62);

  // نوع الفاتورة ورقمها
  ctx.fillStyle = '#E3F2FD';
  ctx.font = `bold 24px ${fontFamily}`;
  ctx.fillText(`${typeLabel}  #${invoice.invoice_number}`, width / 2, 112);

  if (shopPhone) {
    ctx.fillStyle = '#BBDEFB';
    ctx.font = `18px ${fontFamily}`;
    ctx.fillText(`هاتف المحل: ${shopPhone}`, width / 2, 146);
  }

  // ختم الإلغاء إن كانت ملغاة
  if (invoice.status === 'cancelled') {
    ctx.save();
    ctx.fillStyle = 'rgba(198, 40, 40, 0.92)';
    ctx.fillRect(28, 22, 180, 42);
    ctx.fillStyle = '#FFFFFF';
    ctx.font = `bold 20px ${fontFamily}`;
    ctx.textAlign = 'center';
    ctx.fillText('ملغاة / مرتجع', 118, 50);
    ctx.restore();
  }

  // صندوق بيانات العميل والتاريخ
  let y = headerH + 22;
  ctx.fillStyle = '#F5F7FA';
  ctx.strokeStyle = '#DCE4EF';
  ctx.lineWidth = 1.5;
  ctx.fillRect(32, y, width - 64, 102);
  ctx.strokeRect(32, y, width - 64, 102);

  ctx.textAlign = 'right';
  ctx.fillStyle = '#0D47A1';
  ctx.font = `bold 20px ${fontFamily}`;
  const partyTitle =
    invoice.type === 'purchase'
      ? `التاجر / المورد: ${party ? party.name : 'غير محدد'}`
      : invoice.type === 'sale'
        ? `الزبون: ${party ? party.name : 'زبون نقدي'}`
        : 'جرد البداية (رصيد افتتاحي للمخزن)';
  ctx.fillText(partyTitle, width - 52, y + 38);

  ctx.fillStyle = '#455A64';
  ctx.font = `18px ${fontFamily}`;
  const dateText = `التاريخ: ${formatDateTimeAr(invoice.invoice_date)}`;
  ctx.fillText(dateText, width - 52, y + 76);

  ctx.textAlign = 'left';
  const currencyLabel = invoice.currency === 'USD' ? 'العملة: دولار أمريكي ($)' : 'العملة: ليرة سورية (ل.س)';
  ctx.fillText(currencyLabel, 52, y + 38);
  if (party?.phone) {
    ctx.fillText(`هاتف: ${party.phone}`, 52, y + 76);
  }

  // ترويسة جدول الأصناف
  y += 122;
  ctx.fillStyle = '#E3F2FD';
  ctx.fillRect(32, y, width - 64, tableHeaderH);
  ctx.fillStyle = '#0D47A1';
  ctx.font = `bold 19px ${fontFamily}`;

  ctx.textAlign = 'right';
  ctx.fillText('الصنف والوصف', width - 50, y + 34);
  ctx.textAlign = 'center';
  ctx.fillText('الكمية', 355, y + 34);
  ctx.fillText('السعر', 235, y + 34);
  ctx.textAlign = 'left';
  ctx.fillText('الإجمالي', 50, y + 34);

  y += tableHeaderH;

  // صفوف الأصناف
  preparedItems.forEach((it, idx) => {
    ctx.fillStyle = idx % 2 === 0 ? '#FFFFFF' : '#FAFCFF';
    ctx.fillRect(32, y, width - 64, it.rowH);

    ctx.strokeStyle = '#E8EEF5';
    ctx.beginPath();
    ctx.moveTo(32, y + it.rowH);
    ctx.lineTo(width - 32, y + it.rowH);
    ctx.stroke();

    ctx.textAlign = 'right';
    ctx.fillStyle = '#1E293B';
    ctx.font = `bold 19px ${fontFamily}`;
    ctx.fillText(it.title, width - 50, y + 32);

    let subY = y + 56;
    if (it.model) {
      ctx.fillStyle = '#64748B';
      ctx.font = `16px ${fontFamily}`;
      ctx.fillText(it.model, width - 50, subY);
      subY += 24;
    }
    if (it.serial) {
      ctx.fillStyle = '#0288D1';
      ctx.font = `bold 16px ${fontFamily}`;
      ctx.fillText(it.serial, width - 50, subY);
    }

    ctx.textAlign = 'center';
    ctx.fillStyle = '#1E293B';
    ctx.font = `bold 19px ${fontFamily}`;
    ctx.fillText(String(it.qty), 355, y + 34);
    ctx.font = `18px ${fontFamily}`;
    ctx.fillText(it.unitPrice, 235, y + 34);

    ctx.textAlign = 'left';
    ctx.font = `bold 19px ${fontFamily}`;
    ctx.fillStyle = '#0D47A1';
    ctx.fillText(it.subtotal, 50, y + 34);

    y += it.rowH;
  });

  // صندوق الملخص المالي
  y += 22;
  ctx.fillStyle = '#F0F7FF';
  ctx.strokeStyle = '#BBDEFB';
  ctx.lineWidth = 2;
  const boxH = invoice.type === 'opening_balance' ? 76 : 152;
  ctx.fillRect(32, y, width - 64, boxH);
  ctx.strokeRect(32, y, width - 64, boxH);

  ctx.textAlign = 'right';
  ctx.fillStyle = '#0D47A1';
  ctx.font = `bold 24px ${fontFamily}`;
  ctx.fillText('إجمالي الفاتورة:', width - 54, y + 46);
  ctx.textAlign = 'left';
  ctx.fillText(formatMoney(invoice.total_amount, invoice.currency), 54, y + 46);

  if (invoice.type !== 'opening_balance') {
    ctx.textAlign = 'right';
    ctx.fillStyle = '#1B8A5A';
    ctx.font = `bold 21px ${fontFamily}`;
    ctx.fillText('المبلغ المدفوع:', width - 54, y + 92);
    ctx.textAlign = 'left';
    ctx.fillText(formatMoney(invoice.paid_amount, invoice.currency), 54, y + 92);

    const hasDebt = Number(invoice.remaining_amount) > 0;
    ctx.textAlign = 'right';
    ctx.fillStyle = hasDebt ? '#C62828' : '#1B8A5A';
    ctx.font = `bold 21px ${fontFamily}`;
    ctx.fillText('المتبقي (دين):', width - 54, y + 132);
    ctx.textAlign = 'left';
    ctx.fillText(
      hasDebt ? formatMoney(invoice.remaining_amount, invoice.currency) : 'خالصة (0)',
      54,
      y + 132
    );
  }

  y += boxH + 18;

  // ملاحظات الفاتورة
  if (invoice.notes) {
    ctx.textAlign = 'right';
    ctx.fillStyle = '#475569';
    ctx.font = `18px ${fontFamily}`;
    ctx.fillText(`ملاحظات: ${invoice.notes}`, width - 40, y + 28);
    y += 58;
  }

  // تذييل الصورة
  ctx.strokeStyle = '#E2E8F0';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(32, height - 58);
  ctx.lineTo(width - 32, height - 58);
  ctx.stroke();

  ctx.textAlign = 'center';
  ctx.fillStyle = '#64748B';
  ctx.font = `16px ${fontFamily}`;
  ctx.fillText('شكراً لتعاملكم معنا • يرجى الاحتفاظ بهذه الفاتورة لخدمة الكفالة', width / 2, height - 24);

  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (blob) resolve(blob);
      else reject(new Error('تعذر توليد صورة الفاتورة'));
    }, 'image/png');
  });
}

function blobToBase64(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onloadend = () => {
      const res = String(reader.result || '');
      const idx = res.indexOf(',');
      resolve(idx >= 0 ? res.slice(idx + 1) : res);
    };
    reader.onerror = () => reject(new Error('تعذر تحويل الملف للمشاركة'));
    reader.readAsDataURL(blob);
  });
}

/**
 * مشاركة صورة الفاتورة أو تنزيلها مباشرة
 */
export async function shareOrDownloadInvoiceImage(invoice, items, productsMap, party, settings) {
  const blob = await generateInvoiceImageBlob(invoice, items, productsMap, party, settings);
  const filename = `invoice-${invoice.invoice_number}.png`;

  // دعم تطبيق أندرويد APK الأصلي
  if (window.AndroidBridge && typeof window.AndroidBridge.shareFile === 'function') {
    const b64 = await blobToBase64(blob);
    window.AndroidBridge.shareFile(
      b64,
      filename,
      'image/png',
      `فاتورة رقم #${invoice.invoice_number}`
    );
    return { method: 'share', filename };
  }

  const file = new File([blob], filename, { type: 'image/png' });

  if (navigator.canShare && navigator.canShare({ files: [file] }) && navigator.share) {
    try {
      await navigator.share({
        files: [file],
        title: `فاتورة رقم #${invoice.invoice_number}`,
        text: `${settings?.shop_name || 'محل كهربائيات - وكيل الحافظ'} - فاتورة #${invoice.invoice_number}`
      });
      return { method: 'share', filename };
    } catch (err) {
      if (err && err.name === 'AbortError') {
        return { method: 'cancelled', filename };
      }
    }
  }

  // تنزيل مباشر للصورة
  triggerBlobDownload(blob, filename);
  return { method: 'download', filename };
}

/**
 * 2. تصدير كامل قاعدة البيانات في ملف JSON مع دعم Web Share API (لواتساب/تلغرام) أو التنزيل المباشر
 */
export async function exportBackupJSON(allData, preferShare = true) {
  const now = new Date();
  const stamp = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}_${String(now.getHours()).padStart(2, '0')}-${String(now.getMinutes()).padStart(2, '0')}`;
  const filename = `alhafez-backup-${stamp}.json`;

  const payload = {
    app: 'alhafez-shop-pwa',
    schema_version: 1,
    exported_at: now.toISOString(),
    ...allData
  };

  const jsonStr = JSON.stringify(payload, null, 2);
  const blob = new Blob([jsonStr], { type: 'application/json' });

  // دعم تطبيق أندرويد APK الأصلي (مشاركة مباشرة أو حفظ في مجلد التنزيلات Downloads)
  if (window.AndroidBridge) {
    const b64 = await blobToBase64(blob);
    if (preferShare && typeof window.AndroidBridge.shareFile === 'function') {
      window.AndroidBridge.shareFile(
        b64,
        filename,
        'application/json',
        `نسخة احتياطية - محل كهربائيات وكيل الحافظ (${formatDateAr(now.toISOString())})`
      );
      return { method: 'share', filename, exportedAt: now.toISOString() };
    }
    if (typeof window.AndroidBridge.saveFileToDownloads === 'function') {
      const ok = window.AndroidBridge.saveFileToDownloads(b64, filename, 'application/json');
      if (ok) {
        return { method: 'download', filename, exportedAt: now.toISOString() };
      }
    }
  }

  const file = new File([blob], filename, { type: 'application/json' });

  if (preferShare && navigator.canShare && navigator.canShare({ files: [file] }) && navigator.share) {
    try {
      await navigator.share({
        files: [file],
        title: 'نسخة احتياطية - محل كهربائيات وكيل الحافظ',
        text: `نسخة احتياطية لبيانات المحل بتاريخ ${formatDateAr(now.toISOString())}`
      });
      return { method: 'share', filename, exportedAt: now.toISOString() };
    } catch (err) {
      if (err && err.name === 'AbortError') {
        return { method: 'cancelled', filename, exportedAt: now.toISOString() };
      }
    }
  }

  triggerBlobDownload(blob, filename);
  return { method: 'download', filename, exportedAt: now.toISOString() };
}

/**
 * قراءة وفحص ملف النسخة الاحتياطية قبل الاستعادة
 */
export function parseBackupFile(file) {
  return new Promise((resolve, reject) => {
    if (!file) {
      reject(new Error('لم يتم اختيار أي ملف'));
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const parsed = JSON.parse(String(reader.result || ''));
        const required = ['products', 'parties', 'invoices', 'invoice_items', 'payments', 'expenses'];
        for (const key of required) {
          if (!Array.isArray(parsed[key])) {
            throw new Error(`الملف لا يحتوي على جدول (${key}) صالح`);
          }
        }
        resolve({
          data: parsed,
          summary: {
            exportedAt: parsed.exported_at || null,
            products: parsed.products.length,
            parties: parsed.parties.length,
            invoices: parsed.invoices.length,
            payments: parsed.payments.length,
            expenses: parsed.expenses.length
          }
        });
      } catch (err) {
        reject(new Error(`فشل قراءة ملف النسخة الاحتياطية: ${err.message}`));
      }
    };
    reader.onerror = () => reject(new Error('حدث خطأ أثناء قراءة الملف'));
    reader.readAsText(file, 'utf-8');
  });
}

/**
 * 3. تنسيق ملخص الدفتر الورقي (أهم 5 أرقام فقط) للنسخ أو الإرسال
 */
export function formatPaperLedgerText(report, periodLabel, settings) {
  const shopName = settings?.shop_name || 'محل كهربائيات - وكيل الحافظ';
  return [
    `📓 *ملخص الدفتر الورقي - ${shopName}*`,
    `📅 الفترة: ${periodLabel}`,
    `════════════════════`,
    `1️⃣ *المبيعات:*`,
    `   • دولار: ${formatMoney(report.sales.USD, 'USD')}`,
    `   • ليرة: ${formatMoney(report.sales.SYP, 'SYP')}`,
    ``,
    `2️⃣ *المشتريات:*`,
    `   • دولار: ${formatMoney(report.purchases.USD, 'USD')}`,
    `   • ليرة: ${formatMoney(report.purchases.SYP, 'SYP')}`,
    ``,
    `3️⃣ *المصاريف:*`,
    `   • دولار: ${formatMoney(report.expenses.USD, 'USD')}`,
    `   • ليرة: ${formatMoney(report.expenses.SYP, 'SYP')}`,
    ``,
    `4️⃣ *الديون الحالية:*`,
    `   • لنا (عند الزبائن): ${formatMoney(report.totalReceivables.USD, 'USD')} | ${formatMoney(report.totalReceivables.SYP, 'SYP')}`,
    `   • علينا (للتجار): ${formatMoney(report.totalPayables.USD, 'USD')} | ${formatMoney(report.totalPayables.SYP, 'SYP')}`,
    ``,
    `5️⃣ *صافي الربح:*`,
    `   • دولار: ${formatMoney(report.netProfit.USD, 'USD')}`,
    `   • ليرة: ${formatMoney(report.netProfit.SYP, 'SYP')}`,
    `════════════════════`
  ].join('\n');
}

function triggerBlobDownload(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}
