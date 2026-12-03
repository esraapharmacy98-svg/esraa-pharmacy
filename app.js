/* Smart Pharmacy Catalog & WhatsApp Order App — صيدلية د. إسراء سعيد السيد */
(() => {
  'use strict';

  const WHATSAPP_ORDER = '201100958082';
  const PAGE_SIZE = 70;
  const CART_STORAGE_KEY = 'esraa_pharmacy_cart_v2';
  const ADDR_STORAGE_KEY = 'esraa_pharmacy_addr_v1';
  const AR_MONTHS = [
    'يناير', 'فبراير', 'مارس', 'أبريل', 'مايو', 'يونيو',
    'يوليو', 'أغسطس', 'سبتمبر', 'أكتوبر', 'نوفمبر', 'ديسمبر',
  ];

  let catalogData = null;
  let itemsById = new Map();
  let searchIndex = [];
  let currentCat = 'all';
  let availOnly = false;
  let currentQuery = '';
  let cart = []; // [{ key, id, unit, qty, altOf? }]
  let selectedMode = null; // 'delivery' | 'pickup'
  let savedAddress = '';
  let rowUnitChoice = new Map(); // id -> 'box' | 'strip'
  let deferredInstallPrompt = null;

  // -------------------- Arabic / English Smart Normalization & Phonetics --------------------

  function toWesternDigits(s) {
    return s.replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660))
            .replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 0x06f0));
  }

  function normalize(s) {
    if (!s) return '';
    return toWesternDigits(String(s).toLowerCase())
      .replace(/[\u064B-\u065F\u0670\u0640]/g, '')
      .replace(/[أإآٱ]/g, 'ا')
      .replace(/ى/g, 'ي')
      .replace(/ة/g, 'ه')
      .replace(/[پ]/g, 'ب')
      .replace(/[ڤ]/g, 'ف')
      .replace(/[گ]/g, 'ج')
      .replace(/[^\u0600-\u06FFa-z0-9./+% ]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  }

  // Egyptian Arabic phonetic skeleton: catches common vowel & similar-letter spelling differences
  // e.g. بانادول / بنادول / بندول -> بندل ; اوجمنتين / اجمنتين -> جمنتن ; كتافلام / كاتافلام -> كتفلم
  function arPhonetic(s) {
    const n = normalize(s);
    if (!n) return '';
    return n
      .replace(/ط/g, 'ت')
      .replace(/ظ|ذ/g, 'ز')
      .replace(/ص|ث/g, 'س')
      .replace(/ق/g, 'ك')
      .replace(/ض/g, 'د')
      .replace(/[اوي]/g, '')
      .replace(/(.)\1+/g, '$1')
      .replace(/\s+/g, ' ')
      .trim();
  }

  // English phonetic skeleton: catches panadol/panadl, augmentin/ogmentin, cataflam/kataflam, voltaren/voltarin
  function enPhonetic(s) {
    const n = normalize(s).replace(/[^a-z0-9 ]+/g, ' ');
    if (!n.trim()) return '';
    return n
      .replace(/ph/g, 'f')
      .replace(/c(?=[eiy])/g, 's')
      .replace(/c|q/g, 'k')
      .replace(/v/g, 'f')
      .replace(/z/g, 's')
      .replace(/[aeiouy]/g, '')
      .replace(/(.)\1+/g, '$1')
      .replace(/\s+/g, ' ')
      .trim();
  }

  // Lightweight Arabic -> English rough phonetic bridge (so searching 'بانادول' can even match 'PANADOL')
  const AR_TO_EN = {
    ا: 'a', ب: 'b', ت: 't', ث: 's', ج: 'g', ح: 'h', خ: 'k', د: 'd', ذ: 'z',
    ر: 'r', ز: 'z', س: 's', ش: 'sh', ص: 's', ض: 'd', ط: 't', ظ: 'z', ع: 'a',
    غ: 'g', ف: 'f', ق: 'k', ك: 'k', ل: 'l', م: 'm', ن: 'n', ه: 'h', و: 'o', ي: 'i',
  };
  function arToEnSkeleton(s) {
    const n = normalize(s);
    if (!/[\u0600-\u06FF]/.test(n)) return '';
    let out = '';
    for (const ch of n) {
      if (AR_TO_EN[ch]) out += AR_TO_EN[ch];
      else if (/[a-z0-9 ]/.test(ch)) out += ch;
    }
    return enPhonetic(out);
  }

  // Fast bounded Levenshtein distance (<= maxDist) for typo fallback
  function withinEditDist(a, b, maxDist) {
    if (Math.abs(a.length - b.length) > maxDist) return false;
    const prev = new Array(b.length + 1);
    const curr = new Array(b.length + 1);
    for (let j = 0; j <= b.length; j++) prev[j] = j;
    for (let i = 1; i <= a.length; i++) {
      curr[0] = i;
      let rowMin = i;
      for (let j = 1; j <= b.length; j++) {
        const cost = a[i - 1] === b[j - 1] ? 0 : 1;
        const val = Math.min(prev[j] + 1, curr[j - 1] + 1, prev[j - 1] + cost);
        curr[j] = val;
        if (val < rowMin) rowMin = val;
      }
      if (rowMin > maxDist) return false;
      for (let j = 0; j <= b.length; j++) prev[j] = curr[j];
    }
    return prev[b.length] <= maxDist;
  }

  // -------------------- Pricing & Helpers --------------------

  function unitPrice(it, unit) {
    // Strip / sub-unit price = box price / parts, rounded UP to the next whole pound
    if (unit === 'strip' && it.parts && it.parts > 1) {
      return Math.ceil(it.price / it.parts);
    }
    return it.price;
  }

  function subUnitLabel(it) {
    return it.u2 || 'شريط';
  }

  function formatPrice(p) {
    return Number.isInteger(p) ? String(p) : Number(p).toFixed(2).replace(/0+$/, '').replace(/\.$/, '');
  }

  function formatDateAr(isoDate) {
    if (!isoDate) return '';
    const [y, m, d] = isoDate.slice(0, 10).split('-').map(Number);
    if (!y || !m || !d) return isoDate;
    return `${d} ${AR_MONTHS[m - 1]} ${y}`;
  }

  function waLink(text) {
    return `https://wa.me/${WHATSAPP_ORDER}?text=${encodeURIComponent(text)}`;
  }

  function escHtml(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function makeCartKey(id, unit, altOf) {
    return `${id}:${unit}:${altOf ? normalize(altOf) : ''}`;
  }

  // -------------------- Live Cairo Open/Closed Status --------------------

  function updateLiveStatus() {
    const pill = document.getElementById('liveStatusPill');
    if (!pill) return;
    try {
      const parts = new Intl.DateTimeFormat('en-GB', {
        timeZone: 'Africa/Cairo',
        hour: '2-digit',
        minute: '2-digit',
        hour12: false,
      }).formatToParts(new Date());
      const hour = Number(parts.find((p) => p.type === 'hour')?.value ?? 12);
      // Open 09:00 -> 03:00 next day (i.e. closed 03:00 -> 08:59)
      const isOpen = hour >= 9 || hour < 3;
      if (isOpen) {
        pill.className = 'ph-live-status open';
        pill.textContent = '🟢 مفتوح الآن — نعمل حتى 3 الفجر';
      } else {
        pill.className = 'ph-live-status closed';
        pill.textContent = '🌙 مغلق الآن — نفتح 9 صباحاً (ابعت طلبك على واتساب وهنجهزه أول ما نفتح)';
      }
    } catch (_) {
      pill.className = 'ph-live-status open';
      pill.textContent = 'يومياً من 9 صباحاً لـ 3 الفجر';
    }
  }

  // -------------------- Stale Catalog Detection (Offline Protection) --------------------

  function updateFreshnessUI() {
    const banner = document.getElementById('staleBanner');
    const footer = document.getElementById('catalogFooter');
    if (!catalogData) return;

    const updatedDateStr = formatDateAr(catalogData.updated);
    let timeText = '';
    let ageHours = 0;

    if (catalogData.updatedAt) {
      const ts = Date.parse(catalogData.updatedAt);
      if (!Number.isNaN(ts)) {
        ageHours = Math.max(0, (Date.now() - ts) / 3600000);
        const dt = new Date(ts);
        try {
          timeText = new Intl.DateTimeFormat('ar-EG', {
            timeZone: 'Africa/Cairo',
            hour: 'numeric',
            minute: '2-digit',
          }).format(dt);
        } catch (_) {
          timeText = '';
        }
      }
    }

    if (footer) {
      const availTxt = catalogData.availableCount ? ` (${catalogData.availableCount.toLocaleString('ar-EG')} صنف متاح)` : '';
      footer.textContent = `قايمة الأصناف والأسعار محدثة بتاريخ ${updatedDateStr}${timeText ? ` الساعة ${timeText}` : ''}${availTxt}. الأسعار بالجنيه المصري.`;
    }

    if (!banner) return;
    if (ageHours >= 48) {
      const days = Math.floor(ageHours / 24);
      banner.classList.remove('hidden');
      banner.innerHTML = `<strong>ℹ️ تنبيه:</strong> آخر تحديث لقائمة الأصناف كان منذ <strong>${days} ${days === 2 ? 'يومين' : 'أيام'}</strong> (${escHtml(updatedDateStr)}). يُرجى تأكيد التوفر والسعر مع الصيدلي على واتساب عند إرسال الطلب.`;
    } else if (ageHours >= 24) {
      banner.classList.remove('hidden');
      banner.innerHTML = `🕒 آخر تحديث لقائمة الأصناف كان بتاريخ <strong>${escHtml(updatedDateStr)}</strong> — يُفضل تأكيد التوفر مع الصيدلي عند الطلب على واتساب.`;
    } else {
      banner.classList.add('hidden');
    }
  }

  // -------------------- Persistent Cart & Revalidation --------------------

  function loadCartFromStorage() {
    try {
      savedAddress = localStorage.getItem(ADDR_STORAGE_KEY) || '';
      const raw = localStorage.getItem(CART_STORAGE_KEY);
      if (!raw) return;
      const parsed = JSON.parse(raw);
      if (!Array.isArray(parsed)) return;

      const kept = [];
      const removedNames = [];
      let priceChanged = false;

      for (const entry of parsed) {
        const it = itemsById.get(Number(entry.id));
        if (!it || !it.available) {
          if (entry.ar) removedNames.push(entry.ar);
          continue;
        }
        let unit = entry.unit === 'strip' && it.parts > 1 && it.stripAvail ? 'strip' : 'box';
        if (unit === 'box' && it.boxAvail === false && it.stripAvail) unit = 'strip';
        if (unit === 'box' && it.boxAvail === false) {
          removedNames.push(it.ar);
          continue;
        }
        const currPrice = unitPrice(it, unit);
        if (entry.lastPrice && Number(entry.lastPrice) !== currPrice) {
          priceChanged = true;
        }
        kept.push({
          key: makeCartKey(it.id, unit, entry.altOf || ''),
          id: it.id,
          unit,
          qty: Math.max(1, Number(entry.qty) || 1),
          altOf: entry.altOf || '',
        });
      }

      cart = kept;
      saveCartToStorage();

      const notice = document.getElementById('cartNoticeBanner');
      if (notice && (removedNames.length > 0 || priceChanged)) {
        const msgs = [];
        if (removedNames.length > 0) {
          msgs.push(`تم إزالة (${removedNames.join('، ')}) من السلة المحفوظة لأنها أصبحت غير متوفرة حالياً.`);
        }
        if (priceChanged) {
          msgs.push('تم تحديث أسعار الأصناف في السلة بأحدث سعر من الصيدلية.');
        }
        notice.textContent = '🔔 ' + msgs.join(' ');
        notice.classList.remove('hidden');
      }
    } catch (_) {
      cart = [];
    }
  }

  function saveCartToStorage() {
    try {
      const compact = cart.map((c) => {
        const it = itemsById.get(c.id);
        return {
          id: c.id,
          unit: c.unit,
          qty: c.qty,
          altOf: c.altOf || '',
          ar: it ? it.ar : '',
          lastPrice: it ? unitPrice(it, c.unit) : 0,
        };
      });
      localStorage.setItem(CART_STORAGE_KEY, JSON.stringify(compact));
    } catch (_) {}
  }

  function addToCart(id, unit, altOf = '') {
    const key = makeCartKey(id, unit, altOf);
    const existing = cart.find((c) => c.key === key);
    if (existing) existing.qty += 1;
    else cart.push({ key, id, unit, qty: 1, altOf: altOf || '' });
    saveCartToStorage();
    updateCartBar();
    renderResults();
  }

  function setCartQty(key, qty) {
    if (qty <= 0) {
      cart = cart.filter((c) => c.key !== key);
    } else {
      const found = cart.find((c) => c.key === key);
      if (found) found.qty = qty;
    }
    saveCartToStorage();
    updateCartBar();
    renderCartDialog();
    renderResults();
  }

  function clearCart() {
    cart = [];
    saveCartToStorage();
    updateCartBar();
    renderCartDialog();
    renderResults();
  }

  function getQtyInCart(id, unit) {
    return cart
      .filter((c) => c.id === id && c.unit === unit && !c.altOf)
      .reduce((acc, c) => acc + c.qty, 0);
  }

  function cartStats() {
    let count = 0;
    let total = 0;
    for (const c of cart) {
      const it = itemsById.get(c.id);
      if (!it) continue;
      count += c.qty;
      total += unitPrice(it, c.unit) * c.qty;
    }
    return { count, total };
  }

  function updateCartBar() {
    const dock = document.getElementById('cartDock');
    const countEl = document.getElementById('cartBarCount');
    const totalEl = document.getElementById('cartBarTotal');
    const { count, total } = cartStats();
    if (count > 0) {
      dock.classList.remove('hidden');
      countEl.textContent = `السلة: ${count} ${count === 1 ? 'صنف' : 'أصناف'}`;
      totalEl.textContent = `${formatPrice(total)} ج`;
    } else {
      dock.classList.add('hidden');
    }
  }

  // -------------------- Smart Search Engine --------------------

  function buildSearchIndex(items) {
    itemsById = new Map();
    searchIndex = items.map((it) => {
      itemsById.set(it.id, it);
      const arN = normalize(it.ar);
      const enN = normalize(it.en || '');
      const sciN = normalize(it.sci || '');
      const hay = `${arN} ${enN}`.trim();
      const words = hay.split(' ').filter(Boolean);
      const arPh = arPhonetic(arN);
      const enPh = enPhonetic(`${enN} ${sciN}`);
      const arBridge = arToEnSkeleton(arN);
      return { it, hay, words, sciN, arPh, enPh, arBridge };
    });
  }

  function runSearch() {
    if (!catalogData) return [];
    const qNorm = normalize(currentQuery);

    // Filter pool by category & availability toggle
    const pool = searchIndex.filter((e) => {
      if (currentCat !== 'all' && e.it.cat !== currentCat) return false;
      if (availOnly && !e.it.available) return false;
      return true;
    });

    if (!qNorm) {
      // Browse mode when user picks a specific category chip (or availOnly)
      if (currentCat !== 'all' || availOnly) {
        return pool
          .slice()
          .sort((a, b) => Number(b.it.available) - Number(a.it.available));
      }
      return [];
    }

    const qTokens = qNorm.split(' ').filter(Boolean);
    const qArPh = arPhonetic(qNorm);
    const qEnPh = enPhonetic(qNorm);
    const qBridge = arToEnSkeleton(qNorm);
    const isSingleToken = qTokens.length === 1;
    const firstTok = qTokens[0] || '';

    const scored = [];
    for (const e of pool) {
      let score = 0;

      // 1. Exact phrase / all-token match in Arabic + English name
      const allInHay = qTokens.every((t) => e.hay.includes(t));
      if (allInHay) {
        const startsWord = e.words.some((w) => w.startsWith(firstTok));
        score = startsWord ? 100 : 80;
        if (e.hay.startsWith(qNorm)) score = 120;
      } else if (e.sciN && qTokens.every((t) => e.sciN.includes(t) || e.hay.includes(t))) {
        // 2. Active ingredient match
        score = 65;
      } else if (qArPh.length >= 3 && e.arPh && e.arPh.includes(qArPh)) {
        // 3. Egyptian Arabic phonetic match (بندول -> بانادول)
        score = 55;
      } else if (qEnPh.length >= 3 && e.enPh && e.enPh.includes(qEnPh)) {
        // 4. English phonetic match (ogmentin -> augmentin)
        score = 52;
      } else if (qBridge.length >= 3 && e.enPh && e.enPh.includes(qBridge)) {
        // 5. Arabic query matching English name (بانادول -> PANADOL)
        score = 48;
      } else if (qEnPh.length >= 3 && e.arBridge && e.arBridge.includes(qEnPh)) {
        // 6. English query matching Arabic name (panadol -> بانادول)
        score = 46;
      }

      if (score > 0) {
        // Slight boost for available items (unless unavailable has strong exact start match)
        const availBoost = e.it.available ? 12 : (e.it.alts && e.it.alts.length ? 3 : 0);
        scored.push({ e, score: score + availBoost });
      }
    }

    // 7. Lightweight typo fuzzy fallback ONLY when few results found & query >= 4 chars
    if (scored.length < 6 && isSingleToken && firstTok.length >= 4) {
      const seenIds = new Set(scored.map((s) => s.e.it.id));
      const maxDist = firstTok.length >= 7 ? 2 : 1;
      for (const e of pool) {
        if (seenIds.has(e.it.id)) continue;
        for (const w of e.words) {
          if (w.length < 3) continue;
          const prefix = w.slice(0, Math.min(w.length, firstTok.length + 1));
          if (withinEditDist(firstTok, prefix, maxDist)) {
            scored.push({ e, score: 30 + (e.it.available ? 8 : 0) });
            break;
          }
        }
      }
    }

    scored.sort((a, b) => b.score - a.score || a.e.it.ar.localeCompare(b.e.it.ar, 'ar'));
    return scored.map((s) => s.e);
  }

  // -------------------- Rendering Results --------------------

  function renderResults() {
    const metaEl = document.getElementById('resultsMeta');
    const container = document.getElementById('resultsContainer');
    if (!catalogData) return;

    const qNorm = normalize(currentQuery);
    const results = runSearch();

    if (!qNorm && currentCat === 'all' && !availOnly) {
      metaEl.textContent = `جاهز للبحث في ${catalogData.availableCount.toLocaleString('ar-EG')} صنف متوفر (اكتب اسم الدواء أو اختر قسماً للتصفح).`;
      container.innerHTML = '';
      return;
    }

    if (results.length === 0) {
      metaEl.textContent = 'مفيش نتائج مطابقة للبحث ده.';
      container.innerHTML = `
        <div class="ph-empty-box">
          <p class="ph-note" style="margin-bottom:10px;">جرب تكتب جزء أقصر من الاسم، أو ابعت لنا اسم الصنف أو صورة الروشتة على واتساب وهنرد عليك فوراً.</p>
          <button type="button" class="ph-btn" id="btnEmptyRequest">اطلب "${escHtml(currentQuery.trim() || 'الصنف')}" على واتساب</button>
        </div>`;
      const btn = document.getElementById('btnEmptyRequest');
      if (btn) btn.addEventListener('click', () => openRequestDialog(currentQuery.trim()));
      return;
    }

    const shown = results.slice(0, PAGE_SIZE);
    metaEl.textContent =
      results.length > PAGE_SIZE
        ? `${results.length.toLocaleString('ar-EG')} نتيجة — ظاهر أول ${PAGE_SIZE}. ضيّق البحث أكتر للوصول أسرع.`
        : `${results.length.toLocaleString('ar-EG')} نتيجة`;

    const frag = document.createDocumentFragment();
    for (const { it } of shown) {
      frag.appendChild(buildResultRow(it));
    }
    container.innerHTML = '';
    container.appendChild(frag);
  }

  function buildResultRow(it) {
    const wrap = document.createElement('div');
    wrap.className = 'ph-row-wrap';

    const showEn = it.en && normalize(it.en) !== normalize(it.ar);
    const hasSub = Boolean(it.parts && it.parts > 1);
    const subLbl = subUnitLabel(it);

    if (!it.available) {
      const alts = (it.alts || []).map((aid) => itemsById.get(aid)).filter((a) => a && a.available);
      let altsHtml = '';
      if (alts.length > 0) {
        const altCards = alts
          .map(
            (a) => `
            <div class="ph-alt-item">
              <div class="ph-alt-info">
                <div class="ph-alt-name">${escHtml(a.ar)}</div>
                ${a.en ? `<div class="ph-en" dir="ltr">${escHtml(a.en)}</div>` : ''}
              </div>
              <span class="ph-alt-price">${formatPrice(a.price)} ج</span>
              <button type="button" class="ph-alt-choose" data-orig-id="${it.id}" data-alt-id="${a.id}">
                اختر البديل لاستشارة الصيدلي
              </button>
            </div>`
          )
          .join('');
        altsHtml = `
          <div class="ph-alts-box">
            <div class="ph-alts-head">
              <span class="ph-alts-title">🧪 بدائل متاحة بنفس المادة الفعالة (${alts.length})</span>
              <span class="ph-alts-guard">يُصرف بموافقة الصيدلي فقط</span>
            </div>
            <div class="ph-alts-list">${altCards}</div>
          </div>`;
      }

      wrap.innerHTML = `
        <div class="ph-row">
          <div class="ph-row-text">
            <span class="ph-name">${escHtml(it.ar)}</span>
            ${showEn ? `<span class="ph-en" dir="ltr">${escHtml(it.en)}</span>` : ''}
            ${it.sci ? `<span class="ph-sci" dir="ltr">${escHtml(it.sci)}</span>` : ''}
          </div>
          <div class="ph-row-side">
            <span class="ph-out">مش متوفر</span>
            <button type="button" class="ph-btn ph-btn-ghost" data-req="${escHtml(it.ar)}">اطلبه</button>
          </div>
        </div>
        ${altsHtml}`;

      wrap.querySelector('[data-req]')?.addEventListener('click', () => openRequestDialog(it.ar));
      wrap.querySelectorAll('.ph-alt-choose').forEach((btn) => {
        btn.addEventListener('click', () => {
          const orig = itemsById.get(Number(btn.dataset.origId));
          const alt = itemsById.get(Number(btn.dataset.altId));
          if (orig && alt) openAltDialog(orig, alt);
        });
      });
      return wrap;
    }

    // Available item
    let unit = rowUnitChoice.get(it.id);
    if (!unit) {
      unit = it.boxAvail === false && it.stripAvail ? 'strip' : 'box';
      rowUnitChoice.set(it.id, unit);
    }
    const qty = getQtyInCart(it.id, unit);
    const priceVal = unitPrice(it, unit);

    let unitsHtml = '';
    if (hasSub) {
      unitsHtml = `
        <span class="ph-units" role="group" aria-label="اختار الوحدة">
          <button type="button" class="ph-unit ${unit === 'box' ? 'ph-unit-on' : ''}" data-u="box" ${it.boxAvail === false ? 'disabled' : ''}>
            علبة${it.boxAvail === false ? ' • مش متوفر' : ''}
          </button>
          <button type="button" class="ph-unit ${unit === 'strip' ? 'ph-unit-on' : ''}" data-u="strip" ${!it.stripAvail ? 'disabled' : ''}>
            ${escHtml(subLbl)}${!it.stripAvail ? ' • مش متوفر' : ''}
          </button>
        </span>`;
    }

    wrap.innerHTML = `
      <div class="ph-row">
        <div class="ph-row-text">
          <span class="ph-name">${escHtml(it.ar)}</span>
          ${showEn ? `<span class="ph-en" dir="ltr">${escHtml(it.en)}</span>` : ''}
          ${unitsHtml}
        </div>
        <div class="ph-row-side">
          <span class="ph-price">
            ${formatPrice(priceVal)} ج${hasSub ? `<span class="ph-unit-label">/${unit === 'strip' ? escHtml(subLbl) : 'علبة'}</span>` : ''}
          </span>
          <button type="button" class="ph-btn ${qty > 0 ? 'ph-btn-added' : ''}" data-add="1">
            ${qty > 0 ? `في السلة (${qty})` : 'أضف'}
          </button>
        </div>
      </div>`;

    wrap.querySelectorAll('.ph-unit').forEach((uBtn) => {
      uBtn.addEventListener('click', () => {
        if (uBtn.disabled) return;
        rowUnitChoice.set(it.id, uBtn.dataset.u);
        renderResults();
      });
    });
    wrap.querySelector('[data-add]')?.addEventListener('click', () => {
      addToCart(it.id, rowUnitChoice.get(it.id) || 'box');
    });

    return wrap;
  }

  // -------------------- Alternative Consultation Dialog --------------------

  function openAltDialog(orig, alt) {
    const dlg = document.getElementById('altDialog');
    const body = document.getElementById('altDialogBody');
    const hasSub = Boolean(alt.parts && alt.parts > 1);
    const subLbl = subUnitLabel(alt);
    let chosenUnit = alt.boxAvail === false && alt.stripAvail ? 'strip' : 'box';

    function renderBody() {
      const p = unitPrice(alt, chosenUnit);
      const unitTxt = chosenUnit === 'strip' ? ` (${subLbl})` : '';
      const directWaMsg = [
        'استشارة وطلب بديل من صفحة الصيدلية',
        '',
        `• الصنف المطلوب أصلاً: ${orig.ar} (غير متوفر حالياً)`,
        `• البديل المتاح الذي اخترته: ${alt.ar}${unitTxt} — ${formatPrice(p)} ج`,
        '',
        'برجاء تأكيد الصيدلي إن كان هذا البديل مناسب قبل تجهيز الطلب.',
      ].join('\n');

      body.innerHTML = `
        <div class="ph-alt-summary">
          <div><strong>الصنف المطلوب أصلاً:</strong> ${escHtml(orig.ar)} <span style="color:#b45309">(غير متوفر)</span></div>
          <div style="margin-top:6px;"><strong>البديل المتاح المقترح:</strong> ${escHtml(alt.ar)}</div>
          ${alt.sci ? `<div style="font-size:12.5px;color:#0f766e;margin-top:2px;">المادة الفعالة: <span dir="ltr">${escHtml(alt.sci)}</span></div>` : ''}
          <div style="margin-top:6px;"><strong>السعر:</strong> <span style="color:#15803d;font-weight:700;">${formatPrice(p)} ج</span> ${hasSub ? `/ ${chosenUnit === 'strip' ? escHtml(subLbl) : 'علبة'}` : ''}</div>
          ${hasSub ? `
            <div class="ph-units" style="margin-top:8px;">
              <button type="button" class="ph-unit ${chosenUnit === 'box' ? 'ph-unit-on' : ''}" data-au="box" ${alt.boxAvail === false ? 'disabled' : ''}>علبة</button>
              <button type="button" class="ph-unit ${chosenUnit === 'strip' ? 'ph-unit-on' : ''}" data-au="strip" ${!alt.stripAvail ? 'disabled' : ''}>${escHtml(subLbl)}</button>
            </div>` : ''}
        </div>
        <p class="ph-note">🔒 <strong>للأمان الطبي:</strong> لن يتم صرف أي بديل إلا بعد مراجعة وموافقة الصيدلي على واتساب.</p>
        <div class="ph-alt-actions">
          <a class="ph-btn ph-send" style="margin:0;" href="${waLink(directWaMsg)}" target="_blank" rel="noreferrer">
            💬 استشر الصيدلي واطلب البديل على واتساب
          </a>
          <button type="button" class="ph-btn ph-btn-teal" id="btnAddAltToCart">
            ➕ أضفه لسلة الطلب (كمقترح بموافقة الصيدلي)
          </button>
        </div>`;

      body.querySelectorAll('[data-au]').forEach((b) => {
        b.addEventListener('click', () => {
          if (b.disabled) return;
          chosenUnit = b.dataset.au;
          renderBody();
        });
      });
      body.querySelector('#btnAddAltToCart')?.addEventListener('click', () => {
        addToCart(alt.id, chosenUnit, orig.ar);
        dlg.close();
      });
    }

    renderBody();
    dlg.showModal();
  }

  // -------------------- Cart Dialog & WhatsApp Message --------------------

  function buildOrderMessage(mode, address) {
    const lines = ['طلب جديد من صفحة صيدلية د. إسراء سعيد', ''];
    let total = 0;
    let hasAlt = false;

    for (const c of cart) {
      const it = itemsById.get(c.id);
      if (!it) continue;
      const lineTotal = unitPrice(it, c.unit) * c.qty;
      total += lineTotal;
      const unitTxt = c.unit === 'strip' ? ` (${subUnitLabel(it)})` : '';
      if (c.altOf) {
        hasAlt = true;
        lines.push(`- [بديل يحتاج موافقة الصيدلي] مطلوب أصلاً: ${c.altOf} (غير متوفر) ← البديل المتاح المختار: ${it.ar}${unitTxt} × ${c.qty} = ${formatPrice(lineTotal)} ج`);
      } else {
        lines.push(`- ${it.ar}${unitTxt} × ${c.qty} = ${formatPrice(lineTotal)} ج`);
      }
    }

    lines.push('', `الإجمالي التقديري: ${formatPrice(total)} جنيه`);
    if (hasAlt) {
      lines.push('ملاحظة: الطلب يحتوي على بديل مقترح برجاء مراجعته وتأكيده من الصيدلي قبل الصرف.');
    }
    lines.push(mode === 'delivery' ? 'طريقة الاستلام: توصيل للعنوان' : 'طريقة الاستلام: استلام من الصيدلية');
    if (mode === 'delivery') lines.push(`العنوان: ${address}`);
    return { text: lines.join('\n'), total };
  }

  function renderCartDialog(errorMsg = '') {
    const body = document.getElementById('cartDialogBody');
    const clearBtn = document.getElementById('btnClearCart');
    if (cart.length === 0) {
      clearBtn?.classList.add('hidden');
      body.innerHTML = '<p class="ph-note">السلة فاضية. ابحث وأضف الأصناف اللي محتاجها.</p>';
      return;
    }
    clearBtn?.classList.remove('hidden');

    const { total } = cartStats();
    const rowsHtml = cart
      .map((c) => {
        const it = itemsById.get(c.id);
        if (!it) return '';
        const p = unitPrice(it, c.unit);
        const subLbl = subUnitLabel(it);
        const unitLabel = c.unit === 'strip' ? ` (${subLbl})` : '';
        return `
          <div class="ph-cartrow">
            <div class="ph-row-text">
              <span class="ph-name">${escHtml(it.ar)}${escHtml(unitLabel)}</span>
              <span class="ph-en">${formatPrice(p)} ج لـ${c.unit === 'strip' ? escHtml(subLbl) : 'لعلبة'}</span>
              ${c.altOf ? `<span class="ph-cart-alt-tag">🔄 بديل لـ: ${escHtml(c.altOf)} (بموافقة الصيدلي)</span>` : ''}
            </div>
            <div class="ph-qty" dir="ltr">
              <button type="button" data-dec="${escHtml(c.key)}" aria-label="قلل">−</button>
              <span>${c.qty}</span>
              <button type="button" data-inc="${escHtml(c.key)}" aria-label="زود">+</button>
            </div>
            <span class="ph-price">${formatPrice(p * c.qty)} ج</span>
          </div>`;
      })
      .join('');

    const order = selectedMode ? buildOrderMessage(selectedMode, savedAddress.trim()) : null;
    const canSend = selectedMode === 'pickup' || (selectedMode === 'delivery' && savedAddress.trim().length >= 5);

    body.innerHTML = `
      <div class="ph-cartitems">${rowsHtml}</div>
      <p class="ph-total">الإجمالي: ${formatPrice(total)} جنيه</p>
      <p class="ph-label">طريقة الاستلام</p>
      <div class="ph-mode">
        <button type="button" class="ph-btn ${selectedMode === 'delivery' ? '' : 'ph-btn-ghost'}" id="btnModeDelivery">توصيل للعنوان</button>
        <button type="button" class="ph-btn ${selectedMode === 'pickup' ? '' : 'ph-btn-ghost'}" id="btnModePickup">استلام من الصيدلية</button>
      </div>
      ${selectedMode === 'delivery' ? `
        <textarea id="cartAddrInput" class="ph-address" rows="2" placeholder="اكتب العنوان بالتفصيل (الشارع / علامة مميزة)">${escHtml(savedAddress)}</textarea>
      ` : ''}
      ${errorMsg ? `<p class="ph-error">${escHtml(errorMsg)}</p>` : ''}
      <a id="btnSendCartWa" class="ph-btn ph-send ${canSend ? '' : 'ph-btn-disabled'}" href="${order ? waLink(order.text) : '#'}" target="_blank" rel="noreferrer">
        💬 ابعت الطلب على واتساب
      </a>
      <p class="ph-note">الطلب بيتبعت جاهز على واتساب الصيدلية وتأكيد التوفر من الصيدلي.</p>`;

    body.querySelectorAll('[data-dec]').forEach((b) => {
      b.addEventListener('click', () => {
        const item = cart.find((x) => x.key === b.dataset.dec);
        if (item) setCartQty(item.key, item.qty - 1);
      });
    });
    body.querySelectorAll('[data-inc]').forEach((b) => {
      b.addEventListener('click', () => {
        const item = cart.find((x) => x.key === b.dataset.inc);
        if (item) setCartQty(item.key, item.qty + 1);
      });
    });
    body.querySelector('#btnModeDelivery')?.addEventListener('click', () => {
      selectedMode = 'delivery';
      renderCartDialog('');
    });
    body.querySelector('#btnModePickup')?.addEventListener('click', () => {
      selectedMode = 'pickup';
      renderCartDialog('');
    });

    const addrInput = body.querySelector('#cartAddrInput');
    if (addrInput) {
      addrInput.addEventListener('input', (e) => {
        savedAddress = e.target.value;
        try { localStorage.setItem(ADDR_STORAGE_KEY, savedAddress); } catch (_) {}
        const sendBtn = document.getElementById('btnSendCartWa');
        if (sendBtn) {
          const ok = savedAddress.trim().length >= 5;
          sendBtn.classList.toggle('ph-btn-disabled', !ok);
          if (ok) sendBtn.href = waLink(buildOrderMessage('delivery', savedAddress.trim()).text);
        }
      });
    }

    body.querySelector('#btnSendCartWa')?.addEventListener('click', (e) => {
      if (!selectedMode) {
        e.preventDefault();
        renderCartDialog('اختار طريقة الاستلام الأول.');
      } else if (selectedMode === 'delivery' && savedAddress.trim().length < 5) {
        e.preventDefault();
        renderCartDialog('اكتب العنوان بالتفصيل عشان التوصيل.');
      }
    });
  }

  // -------------------- Request Dialog --------------------

  function openRequestDialog(initialName = '') {
    const dlg = document.getElementById('requestDialog');
    const inp = document.getElementById('requestInput');
    inp.value = initialName || '';
    updateRequestWaBtn();
    dlg.showModal();
    setTimeout(() => inp.focus(), 50);
  }

  function updateRequestWaBtn() {
    const inp = document.getElementById('requestInput');
    const btn = document.getElementById('btnSendRequestWa');
    const val = (inp.value || '').trim();
    if (val) {
      btn.classList.remove('ph-btn-disabled');
      btn.href = waLink(`طلب صنف مش متوفر حالياً: ${val}`);
    } else {
      btn.classList.add('ph-btn-disabled');
      btn.href = '#';
    }
  }

  // -------------------- Bootstrap & Events --------------------

  async function loadCatalog() {
    const metaEl = document.getElementById('resultsMeta');
    try {
      const resp = await fetch(`./catalog.json?t=${Math.floor(Date.now() / 60000)}`, { cache: 'no-store' });
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      catalogData = await resp.json();
      buildSearchIndex(catalogData.items || []);
      loadCartFromStorage();
      updateFreshnessUI();
      updateCartBar();
      renderResults();
    } catch (err) {
      metaEl.textContent = 'تعذر تحميل قائمة الأصناف حالياً — تأكد من الاتصال بالإنترنت وأعد تحميل الصفحة، أو تواصل معنا مباشرة على واتساب.';
    }
  }

  function bindEvents() {
    const searchInput = document.getElementById('searchInput');
    const clearBtn = document.getElementById('btnClearSearch');

    let debounceTimer = null;
    searchInput.addEventListener('input', () => {
      currentQuery = searchInput.value;
      clearBtn.classList.toggle('hidden', !currentQuery);
      clearTimeout(debounceTimer);
      debounceTimer = setTimeout(renderResults, 90);
    });

    clearBtn.addEventListener('click', () => {
      searchInput.value = '';
      currentQuery = '';
      clearBtn.classList.add('hidden');
      renderResults();
      searchInput.focus();
    });

    document.querySelectorAll('#categoryChips [data-cat]').forEach((chip) => {
      chip.addEventListener('click', () => {
        currentCat = chip.dataset.cat;
        document.querySelectorAll('#categoryChips [data-cat]').forEach((c) => c.classList.toggle('active', c === chip));
        renderResults();
      });
    });

    const availBtn = document.getElementById('btnAvailOnly');
    availBtn.addEventListener('click', () => {
      availOnly = !availOnly;
      availBtn.classList.toggle('active', availOnly);
      availBtn.setAttribute('aria-pressed', String(availOnly));
      renderResults();
    });

    document.getElementById('btnOpenCart').addEventListener('click', () => {
      renderCartDialog('');
      document.getElementById('cartDialog').showModal();
    });
    document.getElementById('btnCloseCart').addEventListener('click', () => document.getElementById('cartDialog').close());
    document.getElementById('btnClearCart').addEventListener('click', clearCart);

    document.getElementById('btnOpenRequest').addEventListener('click', () => openRequestDialog(''));
    document.getElementById('btnCloseRequest').addEventListener('click', () => document.getElementById('requestDialog').close());
    document.getElementById('requestInput').addEventListener('input', updateRequestWaBtn);

    document.getElementById('btnCloseAlt').addEventListener('click', () => document.getElementById('altDialog').close());

    // Close dialogs when clicking backdrop
    for (const id of ['cartDialog', 'requestDialog', 'altDialog']) {
      const dlg = document.getElementById(id);
      dlg.addEventListener('click', (e) => {
        if (e.target === dlg) dlg.close();
      });
    }

    // PWA install button
    const installBtn = document.getElementById('btnInstallPwa');
    window.addEventListener('beforeinstallprompt', (e) => {
      e.preventDefault();
      deferredInstallPrompt = e;
      installBtn?.classList.remove('hidden');
    });
    installBtn?.addEventListener('click', async () => {
      if (!deferredInstallPrompt) return;
      deferredInstallPrompt.prompt();
      await deferredInstallPrompt.userChoice;
      deferredInstallPrompt = null;
      installBtn.classList.add('hidden');
    });

    if ('serviceWorker' in navigator && location.protocol.startsWith('http')) {
      navigator.serviceWorker.register('./sw.js').catch(() => {});
    }
  }

  document.addEventListener('DOMContentLoaded', () => {
    updateLiveStatus();
    setInterval(updateLiveStatus, 60000);
    bindEvents();
    loadCatalog();
  });
})();
