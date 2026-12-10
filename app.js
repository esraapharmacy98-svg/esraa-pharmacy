/* Modern Pharmacy App Controller — صيدلية د. إسراء سعيد السيد (v2.12) */
(() => {
  'use strict';

  const WHATSAPP_ORDER = '201100958082';
  const SEARCH_PAGE_SIZE = 70;
  const CAT_BATCH_SIZE = 60;
  const CART_STORAGE_KEY = 'esraa_pharmacy_cart_v2';
  const ADDR_STORAGE_KEY = 'esraa_pharmacy_addr_v1';
  const AR_MONTHS = [
    'يناير', 'فبراير', 'مارس', 'أبريل', 'مايو', 'يونيو',
    'يوليو', 'أغسطس', 'سبتمبر', 'أكتوبر', 'نوفمبر', 'ديسمبر',
  ];
  const CAT_META = {
    med: { icon: '💊', title: 'الأدوية والعلاجات', grad: 'linear-gradient(135deg, #0f365c 0%, #1d6fa8 100%)' },
    care: { icon: '🧴', title: 'العناية بالبشرة والشعر', grad: 'linear-gradient(135deg, #0f5132 0%, #1f9d68 100%)' },
    baby: { icon: '👶', title: 'الأطفال والألبان', grad: 'linear-gradient(135deg, #92400e 0%, #d97706 100%)' },
    sup: { icon: '🩹', title: 'المستلزمات الطبية', grad: 'linear-gradient(135deg, #3730a3 0%, #6366f1 100%)' },
  };

  let catalogData = null;
  let statusData = null;
  let itemsById = new Map();
  let searchIndex = [];

  // View state
  let activeView = 'home'; // 'home' | 'category'
  let activeCat = 'med';
  let homeScrollY = 0;
  let homeQuery = '';
  let homeAvailOnly = false;
  let catQuery = '';
  let catSort = 'ar'; // 'ar' | 'price_asc' | 'price_desc'
  let catShowOut = false;
  let catVisibleLimit = CAT_BATCH_SIZE;

  // Cart & UI state
  let cart = []; // [{ key, id, unit, qty, altOf? }]
  let selectedMode = null;
  let savedAddress = '';
  let rowUnitChoice = new Map();
  let deferredInstallPrompt = null;

  // -------------------- Smart Normalization & Phonetics --------------------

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

  // -------------------- Helpers --------------------

  function unitPrice(it, unit) {
    if (unit === 'strip' && it.parts && it.parts > 1) return Math.ceil(it.price / it.parts);
    return it.price;
  }
  function subUnitLabel(it) { return it.u2 || 'شريط'; }
  function formatPrice(p) {
    return Number.isInteger(p) ? String(p) : Number(p).toFixed(2).replace(/0+$/, '').replace(/\.$/, '');
  }
  function formatDateAr(isoDate) {
    if (!isoDate) return '';
    const [y, m, d] = isoDate.slice(0, 10).split('-').map(Number);
    if (!y || !m || !d) return isoDate;
    return `${d} ${AR_MONTHS[m - 1]} ${y}`;
  }
  function waLink(text) { return `https://wa.me/${WHATSAPP_ORDER}?text=${encodeURIComponent(text)}`; }
  function escHtml(str) {
    return String(str ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }
  function makeCartKey(id, unit, altOf) { return `${id}:${unit}:${altOf ? normalize(altOf) : ''}`; }

  // -------------------- Smart Open/Closed Status (08:00->00:00 Auto + Bot Live Override!) --------------------

  function getCairoNowParts() {
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Africa/Cairo',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }).formatToParts(new Date());
    const get = (t) => parts.find((p) => p.type === t)?.value || '00';
    return {
      dateStr: `${get('year')}-${get('month')}-${get('day')}`,
      hour: Number(get('hour')),
      minute: Number(get('minute')),
    };
  }

  function updateLiveStatus() {
    const pill = document.getElementById('liveStatusPill');
    if (!pill) return;
    try {
      const { dateStr, hour } = getCairoNowParts();
      const nowMs = Date.now();
      const st = statusData || {};
      const stMode = st.mode || 'auto';
      const stUpdatedMs = st.updatedAt ? Date.parse(st.updatedAt) : 0;
      const stUntilMs = st.until ? Date.parse(st.until) : 0;
      const isTodayUpdate = st.date === dateStr;

      let isOpen = false;
      let label = '';

      if (hour >= 8 && hour <= 23) {
        // Automatic OPEN from 8:00 AM to 12:00 AM — unless owner explicitly told bot "قفلت" today after 8 AM
        const closedManuallyToday =
          stMode === 'closed' && isTodayUpdate && stUpdatedMs && new Date(stUpdatedMs).getHours() >= 8;
        if (closedManuallyToday) {
          isOpen = false;
          label = '🌙 مغلق الآن — نفتح 8 صباحاً (ابعت طلبك على واتساب وهنجهزه أول ما نفتح)';
        } else {
          isOpen = true;
          label = '🟢 مفتوح الآن — نعمل من 8 صباحاً حتى منتصف الليل (ومتاح السهر)';
        }
      } else {
        // After midnight (00:00 -> 07:59): driven live by Telegram Bot 30-min check-in & manual commands!
        if (stMode === 'open' && stUntilMs && nowMs <= stUntilMs) {
          isOpen = true;
          label = '🟢 مفتوح الآن (مؤكد من الصيدلية)';
        } else {
          isOpen = false;
          label = '🌙 مغلق الآن — نفتح 8 صباحاً (ابعت طلبك على واتساب وهنجهزه أول ما نفتح)';
        }
      }

      pill.className = `ph-live-status ${isOpen ? 'open' : 'closed'}`;
      pill.textContent = label;
    } catch (_) {
      pill.className = 'ph-live-status open';
      pill.textContent = '🟢 يومياً من 8 صباحاً';
    }
  }

  async function fetchLiveStatus() {
    const bust = Date.now();
    // 1. Instant GitHub raw API (updates within 1-2 seconds of Telegram bot reply, zero Pages build delay!)
    try {
      const resp = await fetch(
        `https://api.github.com/repos/esraapharmacy98-svg/esraa-pharmacy/contents/status.json?ref=main&_=${bust}`,
        {
          headers: { Accept: 'application/vnd.github.raw' },
          cache: 'no-store',
        }
      );
      if (resp.ok) {
        statusData = await resp.json();
        updateLiveStatus();
        return;
      }
    } catch (_) {}

    // 2. Fallback to local Pages status.json
    try {
      const resp = await fetch(`./status.json?t=${bust}`, { cache: 'no-store' });
      if (resp.ok) statusData = await resp.json();
    } catch (_) {}
    updateLiveStatus();
  }

  // -------------------- Freshness Banner --------------------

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
        try {
          timeText = new Intl.DateTimeFormat('ar-EG', {
            timeZone: 'Africa/Cairo',
            hour: 'numeric',
            minute: '2-digit',
          }).format(new Date(ts));
        } catch (_) {}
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
      banner.innerHTML = `🕒 آخر تحديث لقائمة الأصناف كان بتاريخ <strong>${escHtml(updatedDateStr)}</strong> — يُفضل تأكيد التوفر مع الصيدلي على واتساب عند الطلب.`;
    } else {
      banner.classList.add('hidden');
    }
  }

  // -------------------- Persistent Cart & Live Preview --------------------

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
        if (entry.lastPrice && Number(entry.lastPrice) !== currPrice) priceChanged = true;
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
        if (removedNames.length > 0) msgs.push(`تم إزالة (${removedNames.join('، ')}) من السلة لأنها أصبحت غير متوفرة حالياً.`);
        if (priceChanged) msgs.push('تم تحديث أسعار السلة بأحدث سعر من الصيدلية.');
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
    updateCartUI();
    renderCurrentViewItems();
  }

  function setCartQty(key, qty) {
    if (qty <= 0) cart = cart.filter((c) => c.key !== key);
    else {
      const found = cart.find((c) => c.key === key);
      if (found) found.qty = qty;
    }
    saveCartToStorage();
    updateCartUI();
    renderCartDialog();
    renderCurrentViewItems();
  }

  function clearCart() {
    cart = [];
    saveCartToStorage();
    updateCartUI();
    renderCartDialog();
    renderCurrentViewItems();
  }

  function getDirectCartEntry(id, unit) {
    return cart.find((c) => c.id === id && c.unit === unit && !c.altOf) || null;
  }

  function cartStats() {
    let count = 0;
    let total = 0;
    const names = [];
    for (const c of cart) {
      const it = itemsById.get(c.id);
      if (!it) continue;
      count += c.qty;
      total += unitPrice(it, c.unit) * c.qty;
      if (names.length < 2) names.push(it.ar);
    }
    return { count, total, names };
  }

  function updateCartUI() {
    const dock = document.getElementById('cartDock');
    const topBtn = document.getElementById('btnTopCart');
    const topBadge = document.getElementById('topCartBadge');
    const topLabel = document.getElementById('topCartLabel');
    const { count, total, names } = cartStats();

    if (count > 0) {
      dock.classList.remove('hidden');
      document.getElementById('cartBarBadge').textContent = String(count);
      document.getElementById('cartBarCount').textContent = `السلة (${count} ${count === 1 ? 'صنف' : 'أصناف'})`;
      const extra = cart.length > 2 ? ` +${cart.length - 2}` : '';
      document.getElementById('cartBarPreviewNames').textContent = names.join(' • ') + extra;
      document.getElementById('cartBarTotal').textContent = `${formatPrice(total)} ج`;

      topBtn.classList.add('has-items');
      topBadge.classList.remove('hidden');
      topBadge.textContent = String(count);
      topLabel.textContent = `${formatPrice(total)} ج`;
    } else {
      dock.classList.add('hidden');
      topBtn.classList.remove('has-items');
      topBadge.classList.add('hidden');
      topLabel.textContent = 'السلة';
    }
  }

  // -------------------- Search Index & Engine --------------------

  function buildSearchIndex(items) {
    itemsById = new Map();
    const counts = { med: 0, care: 0, baby: 0, sup: 0 };

    searchIndex = items.map((it) => {
      itemsById.set(it.id, it);
      if (it.available && counts[it.cat] !== undefined) counts[it.cat] += 1;
      const arN = normalize(it.ar);
      const enN = normalize(it.en || '');
      const sciN = normalize(it.sci || '');
      const hay = `${arN} ${enN}`.trim();
      const words = hay.split(' ').filter(Boolean);
      return {
        it,
        hay,
        words,
        sciN,
        arPh: arPhonetic(arN),
        enPh: enPhonetic(`${enN} ${sciN}`),
        arBridge: arToEnSkeleton(arN),
      };
    });

    document.getElementById('cntCatMed').textContent = `${counts.med.toLocaleString('ar-EG')} صنف متاح`;
    document.getElementById('cntCatCare').textContent = `${counts.care.toLocaleString('ar-EG')} صنف متاح`;
    document.getElementById('cntCatBaby').textContent = `${counts.baby.toLocaleString('ar-EG')} صنف متاح`;
    document.getElementById('cntCatSup').textContent = `${counts.sup.toLocaleString('ar-EG')} صنف متاح`;
    document.getElementById('homeSearchSubtitle').textContent =
      `أكثر من ${catalogData.availableCount.toLocaleString('ar-EG')} صنف متوفر بأسعار محدثة من الصيدلية`;
  }

  function searchPool(pool, rawQuery) {
    const qNorm = normalize(rawQuery);
    if (!qNorm) return pool;

    const qTokens = qNorm.split(' ').filter(Boolean);
    const qArPh = arPhonetic(qNorm);
    const qEnPh = enPhonetic(qNorm);
    const qBridge = arToEnSkeleton(qNorm);
    const isSingleToken = qTokens.length === 1;
    const firstTok = qTokens[0] || '';

    const scored = [];
    for (const e of pool) {
      let score = 0;
      const allInHay = qTokens.every((t) => e.hay.includes(t));
      if (allInHay) {
        score = e.hay.startsWith(qNorm) ? 120 : e.words.some((w) => w.startsWith(firstTok)) ? 100 : 80;
      } else if (e.sciN && qTokens.every((t) => e.sciN.includes(t) || e.hay.includes(t))) {
        score = 65;
      } else if (qArPh.length >= 3 && e.arPh && e.arPh.includes(qArPh)) {
        score = 55;
      } else if (qEnPh.length >= 3 && e.enPh && e.enPh.includes(qEnPh)) {
        score = 52;
      } else if (qBridge.length >= 3 && e.enPh && e.enPh.includes(qBridge)) {
        score = 48;
      } else if (qEnPh.length >= 3 && e.arBridge && e.arBridge.includes(qEnPh)) {
        score = 46;
      }

      if (score > 0) {
        const availBoost = e.it.available ? 12 : (e.it.alts && e.it.alts.length ? 4 : 0);
        scored.push({ e, score: score + availBoost });
      }
    }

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

  // -------------------- Product Card Component --------------------

  function buildProductCard(it) {
    const card = document.createElement('div');
    card.className = `ph-item-card${it.available ? '' : ' is-out'}`;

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

      const askAltWa = waLink(`السلام عليكم، كنت بسأل عن صنف "${it.ar}" (غير متوفر حالياً) — هل فيه بديل متاح بنفس المادة الفعالة بموافقة الصيدلي؟`);

      card.innerHTML = `
        <div class="ph-item-top">
          <div class="ph-item-info">
            <span class="ph-name">${escHtml(it.ar)}</span>
            ${showEn ? `<span class="ph-en" dir="ltr">${escHtml(it.en)}</span>` : ''}
            ${it.sci ? `<span class="ph-sci" dir="ltr">${escHtml(it.sci)}</span>` : ''}
            <div class="ph-badge-row">
              <span class="ph-avail-tag out">⛔ غير متوفر حالياً</span>
            </div>
          </div>
          <div class="ph-item-side">
            <button type="button" class="ph-btn ph-btn-ghost ph-btn-sm" data-req="1">اطلبه</button>
          </div>
        </div>
        ${!alts.length ? `
          <div class="ph-out-actions">
            <a class="ph-btn ph-btn-teal ph-btn-sm" href="${askAltWa}" target="_blank" rel="noreferrer">💬 اسأل الصيدلي عن بديل متاح</a>
          </div>` : ''}
        ${altsHtml}`;

      card.querySelector('[data-req]')?.addEventListener('click', () => openRequestDialog(it.ar));
      card.querySelectorAll('.ph-alt-choose').forEach((btn) => {
        btn.addEventListener('click', () => {
          const orig = itemsById.get(Number(btn.dataset.origId));
          const alt = itemsById.get(Number(btn.dataset.altId));
          if (orig && alt) openAltDialog(orig, alt);
        });
      });
      return card;
    }

    // Available product
    let unit = rowUnitChoice.get(it.id);
    if (!unit) {
      unit = it.boxAvail === false && it.stripAvail ? 'strip' : 'box';
      rowUnitChoice.set(it.id, unit);
    }
    const cartEntry = getDirectCartEntry(it.id, unit);
    const qty = cartEntry ? cartEntry.qty : 0;
    const priceVal = unitPrice(it, unit);

    let availBadge = '<span class="ph-avail-tag ok">✅ متوفر</span>';
    if (hasSub && it.boxAvail === false && it.stripAvail) {
      availBadge = `<span class="ph-avail-tag strip">⚠️ متوفر ${escHtml(subLbl)} فقط</span>`;
    } else if (hasSub && it.boxAvail && it.stripAvail) {
      availBadge = `<span class="ph-avail-tag ok">✅ متوفر علبة و${escHtml(subLbl)}</span>`;
    }

    let unitsHtml = '';
    if (hasSub) {
      unitsHtml = `
        <span class="ph-units" role="group" aria-label="اختار الوحدة">
          <button type="button" class="ph-unit ${unit === 'box' ? 'ph-unit-on' : ''}" data-u="box" ${it.boxAvail === false ? 'disabled' : ''}>
            علبة${it.boxAvail === false ? ' • غير متوفر' : ''}
          </button>
          <button type="button" class="ph-unit ${unit === 'strip' ? 'ph-unit-on' : ''}" data-u="strip" ${!it.stripAvail ? 'disabled' : ''}>
            ${escHtml(subLbl)}${!it.stripAvail ? ' • غير متوفر' : ''}
          </button>
        </span>`;
    }

    const actionControl =
      qty > 0
        ? `<div class="ph-inline-qty" dir="ltr">
            <button type="button" data-step="-1" aria-label="قلل">−</button>
            <span>${qty}</span>
            <button type="button" data-step="1" aria-label="زود">+</button>
          </div>`
        : `<button type="button" class="ph-btn ph-btn-sm" data-add="1">➕ أضف</button>`;

    card.innerHTML = `
      <div class="ph-item-top">
        <div class="ph-item-info">
          <span class="ph-name">${escHtml(it.ar)}</span>
          ${showEn ? `<span class="ph-en" dir="ltr">${escHtml(it.en)}</span>` : ''}
          <div class="ph-badge-row">${availBadge}</div>
          ${unitsHtml}
        </div>
        <div class="ph-item-side">
          <span class="ph-price">
            ${formatPrice(priceVal)} ج${hasSub ? `<span class="ph-unit-label">/${unit === 'strip' ? escHtml(subLbl) : 'علبة'}</span>` : ''}
          </span>
          ${actionControl}
        </div>
      </div>`;

    card.querySelectorAll('.ph-unit').forEach((uBtn) => {
      uBtn.addEventListener('click', () => {
        if (uBtn.disabled) return;
        rowUnitChoice.set(it.id, uBtn.dataset.u);
        renderCurrentViewItems();
      });
    });
    card.querySelector('[data-add]')?.addEventListener('click', () => {
      addToCart(it.id, rowUnitChoice.get(it.id) || 'box');
    });
    card.querySelectorAll('[data-step]').forEach((b) => {
      b.addEventListener('click', () => {
        const delta = Number(b.dataset.step);
        const entry = getDirectCartEntry(it.id, rowUnitChoice.get(it.id) || 'box');
        if (entry) setCartQty(entry.key, entry.qty + delta);
      });
    });

    return card;
  }

  // -------------------- Home Search & Category Page Views --------------------

  function renderHomeSearch() {
    const sec = document.getElementById('homeResultsSection');
    const metaEl = document.getElementById('resultsMeta');
    const container = document.getElementById('resultsContainer');
    if (!catalogData) return;

    const qNorm = normalize(homeQuery);
    if (!qNorm) {
      sec.classList.add('hidden');
      container.innerHTML = '';
      return;
    }

    sec.classList.remove('hidden');
    const pool = homeAvailOnly ? searchIndex.filter((e) => e.it.available) : searchIndex;
    const results = searchPool(pool, homeQuery);

    if (results.length === 0) {
      metaEl.textContent = 'مفيش نتائج مطابقة للبحث ده.';
      container.innerHTML = `
        <div class="ph-empty-box">
          <p class="ph-note" style="margin-bottom:10px;">جرب تكتب جزء أقصر من الاسم، أو اضغط هنا لطلب الصنف أو السؤال عن بديل متاح على واتساب.</p>
          <button type="button" class="ph-btn" id="btnEmptyReq">📝 اطلب "${escHtml(homeQuery.trim())}" أو ابحث عن بديل</button>
        </div>`;
      document.getElementById('btnEmptyReq')?.addEventListener('click', () => openRequestDialog(homeQuery.trim()));
      return;
    }

    const shown = results.slice(0, SEARCH_PAGE_SIZE);
    metaEl.textContent =
      results.length > SEARCH_PAGE_SIZE
        ? `${results.length.toLocaleString('ar-EG')} نتيجة — ظاهر أول ${SEARCH_PAGE_SIZE}. ضيّق البحث للوصول أسرع.`
        : `${results.length.toLocaleString('ar-EG')} نتيجة`;

    const frag = document.createDocumentFragment();
    for (const { it } of shown) frag.appendChild(buildProductCard(it));
    container.innerHTML = '';
    container.appendChild(frag);
  }

  function renderCategoryPage() {
    if (!catalogData) return;
    const meta = CAT_META[activeCat] || CAT_META.med;
    document.getElementById('catHeroBanner').style.background = meta.grad;
    document.getElementById('catHeroIcon').textContent = meta.icon;
    document.getElementById('catHeroTitle').textContent = meta.title;

    let pool = searchIndex.filter((e) => e.it.cat === activeCat && (catShowOut || e.it.available));
    const totalAvailInCat = searchIndex.filter((e) => e.it.cat === activeCat && e.it.available).length;
    document.getElementById('catHeroSub').textContent = `${totalAvailInCat.toLocaleString('ar-EG')} صنف متاح في هذا القسم`;

    const results = catQuery.trim() ? searchPool(pool, catQuery) : pool.slice();
    if (!catQuery.trim()) {
      if (catSort === 'price_asc') results.sort((a, b) => a.it.price - b.it.price);
      else if (catSort === 'price_desc') results.sort((a, b) => b.it.price - a.it.price);
      else results.sort((a, b) => Number(b.it.available) - Number(a.it.available) || a.it.ar.localeCompare(b.it.ar, 'ar'));
    }

    const metaEl = document.getElementById('catResultsMeta');
    const container = document.getElementById('catResultsContainer');
    const loadWrap = document.getElementById('catLoadMoreWrap');
    const loadBtn = document.getElementById('btnCatLoadMore');

    if (results.length === 0) {
      metaEl.textContent = 'مفيش أصناف مطابقة داخل هذا القسم.';
      container.innerHTML = `
        <div class="ph-empty-box">
          <p class="ph-note" style="margin-bottom:10px;">جرب البحث في كل الأقسام أو اطلب الصنف مباشرة من الصيدلي.</p>
          <button type="button" class="ph-btn" id="btnCatEmptyReq">📝 اطلب "${escHtml(catQuery.trim() || 'الصنف')}"</button>
        </div>`;
      loadWrap.classList.add('hidden');
      document.getElementById('btnCatEmptyReq')?.addEventListener('click', () => openRequestDialog(catQuery.trim()));
      return;
    }

    const shown = results.slice(0, catVisibleLimit);
    metaEl.textContent = `عرض ${shown.length.toLocaleString('ar-EG')} من ${results.length.toLocaleString('ar-EG')} صنف`;

    const frag = document.createDocumentFragment();
    for (const { it } of shown) frag.appendChild(buildProductCard(it));
    container.innerHTML = '';
    container.appendChild(frag);

    const remaining = results.length - shown.length;
    if (remaining > 0) {
      loadWrap.classList.remove('hidden');
      loadBtn.textContent = `عرض المزيد (متبقي ${remaining.toLocaleString('ar-EG')} صنف)`;
    } else {
      loadWrap.classList.add('hidden');
    }
  }

  function renderCurrentViewItems() {
    if (activeView === 'category') renderCategoryPage();
    else renderHomeSearch();
  }

  function openCategoryView(catKey, pushHistory = true) {
    if (!CAT_META[catKey]) return;
    homeScrollY = window.scrollY;
    activeView = 'category';
    activeCat = catKey;
    catQuery = '';
    catVisibleLimit = CAT_BATCH_SIZE;
    document.getElementById('catSearchInput').value = '';
    document.getElementById('btnClearCatSearch').classList.add('hidden');

    document.getElementById('viewHome').classList.add('hidden');
    document.getElementById('viewCategory').classList.remove('hidden');
    document.getElementById('btnTopBack').classList.remove('hidden');
    document.getElementById('topBarTitle').textContent = CAT_META[catKey].title;
    document.getElementById('topBarSub').textContent = 'صيدلية د. إسراء سعيد';

    if (pushHistory) {
      try { history.pushState({ view: 'category', cat: catKey }, '', `#cat=${catKey}`); } catch (_) {}
    }
    renderCategoryPage();
    window.scrollTo({ top: 0, behavior: 'instant' });
  }

  function openHomeView(pushHistory = true) {
    activeView = 'home';
    document.getElementById('viewCategory').classList.add('hidden');
    document.getElementById('viewHome').classList.remove('hidden');
    document.getElementById('btnTopBack').classList.add('hidden');
    document.getElementById('topBarTitle').textContent = 'صيدلية د. إسراء سعيد';
    document.getElementById('topBarSub').textContent = 'شعشاع — أشمون';

    if (pushHistory) {
      try { history.pushState({ view: 'home' }, '', '#home'); } catch (_) {}
    }
    renderHomeSearch();
    window.scrollTo({ top: homeScrollY || 0, behavior: 'instant' });
  }

  // -------------------- Live Alternatives Inside "Request Unavailable" Dialog --------------------

  function renderRequestLiveSuggestions(rawText) {
    const box = document.getElementById('requestLiveSuggestions');
    const q = normalize(rawText);
    if (!catalogData || q.length < 3) {
      box.classList.add('hidden');
      box.innerHTML = '';
      return;
    }

    const matches = searchPool(searchIndex, rawText).slice(0, 8);
    if (!matches.length) {
      box.classList.add('hidden');
      box.innerHTML = '';
      return;
    }

    const availDirect = matches.filter((m) => m.it.available).slice(0, 3);
    const unavailWithAlts = matches.filter((m) => !m.it.available && m.it.alts && m.it.alts.length > 0).slice(0, 2);

    // Also collect same-active-ingredient available items if user typed an unavailable drug with `sci`
    const extraAlts = [];
    const seenAltIds = new Set(availDirect.map((x) => x.it.id));
    for (const u of unavailWithAlts) {
      for (const aid of u.it.alts) {
        const a = itemsById.get(aid);
        if (a && a.available && !seenAltIds.has(a.id)) {
          seenAltIds.add(a.id);
          extraAlts.push({ orig: u.it, alt: a });
        }
      }
    }

    if (!availDirect.length && !extraAlts.length) {
      box.classList.add('hidden');
      box.innerHTML = '';
      return;
    }

    let htmlParts = [];
    if (availDirect.length > 0) {
      htmlParts.push(`
        <div style="margin-bottom:${extraAlts.length ? '10px' : '0'};">
          <div style="font-family:Cairo,sans-serif;font-weight:700;font-size:13px;color:#15803d;margin-bottom:6px;">
            ✅ أصناف متوفرة الآن مطابقة لما كتبت:
          </div>
          <div class="ph-alts-list">
            ${availDirect.map(({ it }) => `
              <div class="ph-alt-item">
                <div class="ph-alt-info">
                  <div class="ph-alt-name">${escHtml(it.ar)}</div>
                </div>
                <span class="ph-alt-price">${formatPrice(it.price)} ج</span>
                <button type="button" class="ph-alt-choose" style="background:#2081c3;" data-req-add="${it.id}">أضف للسلة</button>
              </div>`).join('')}
          </div>
        </div>`);
    }

    if (extraAlts.length > 0) {
      htmlParts.push(`
        <div>
          <div class="ph-alts-head">
            <span class="ph-alts-title">🧪 بدائل متاحة بنفس المادة الفعالة</span>
            <span class="ph-alts-guard">بموافقة الصيدلي فقط</span>
          </div>
          <div class="ph-alts-list">
            ${extraAlts.slice(0, 4).map(({ orig, alt }) => `
              <div class="ph-alt-item">
                <div class="ph-alt-info">
                  <div class="ph-alt-name">${escHtml(alt.ar)}</div>
                  <div class="ph-en">بديل لـ: ${escHtml(orig.ar)}</div>
                </div>
                <span class="ph-alt-price">${formatPrice(alt.price)} ج</span>
                <button type="button" class="ph-alt-choose" data-req-orig="${orig.id}" data-req-alt="${alt.id}">اختر البديل</button>
              </div>`).join('')}
          </div>
        </div>`);
    }

    box.innerHTML = htmlParts.join('');
    box.classList.remove('hidden');

    box.querySelectorAll('[data-req-add]').forEach((b) => {
      b.addEventListener('click', () => {
        const it = itemsById.get(Number(b.dataset.reqAdd));
        if (it) {
          addToCart(it.id, it.boxAvail === false && it.stripAvail ? 'strip' : 'box');
          document.getElementById('requestDialog').close();
        }
      });
    });
    box.querySelectorAll('[data-req-alt]').forEach((b) => {
      b.addEventListener('click', () => {
        const orig = itemsById.get(Number(b.dataset.reqOrig));
        const alt = itemsById.get(Number(b.dataset.reqAlt));
        if (orig && alt) {
          document.getElementById('requestDialog').close();
          openAltDialog(orig, alt);
        }
      });
    });
  }

  function openRequestDialog(initialName = '') {
    const dlg = document.getElementById('requestDialog');
    const inp = document.getElementById('requestInput');
    inp.value = initialName || '';
    updateRequestWaButtons();
    renderRequestLiveSuggestions(inp.value);
    dlg.showModal();
    setTimeout(() => inp.focus(), 50);
  }

  function updateRequestWaButtons() {
    const val = (document.getElementById('requestInput').value || '').trim();
    const btnOrig = document.getElementById('btnSendRequestWa');
    const btnAlt = document.getElementById('btnAskAltWa');
    if (val) {
      btnOrig.classList.remove('ph-btn-disabled');
      btnOrig.href = waLink(`طلب صنف مش متوفر حالياً: ${val}`);
      btnAlt.classList.remove('ph-btn-disabled');
      btnAlt.href = waLink(`السلام عليكم، كنت بسأل عن صنف "${val}" (غير متوفر) — هل يوجد بديل متاح بنفس المادة الفعالة بموافقة الصيدلي؟`);
    } else {
      btnOrig.classList.add('ph-btn-disabled');
      btnOrig.href = '#';
      btnAlt.classList.add('ph-btn-disabled');
      btnAlt.href = '#';
    }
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
        'استشارة وطلب بديل من صفحة صيدلية د. إسراء سعيد',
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
          <div style="margin-top:6px;"><strong>السعر:</strong> <span style="color:#15803d;font-weight:800;">${formatPrice(p)} ج</span> ${hasSub ? `/ ${chosenUnit === 'strip' ? escHtml(subLbl) : 'علبة'}` : ''}</div>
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

  // -------------------- Cart Dialog & Checkout --------------------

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
    if (hasAlt) lines.push('ملاحظة: الطلب يحتوي على بديل مقترح برجاء مراجعته وتأكيده من الصيدلي قبل الصرف.');
    lines.push(mode === 'delivery' ? 'طريقة الاستلام: توصيل للعنوان' : 'طريقة الاستلام: استلام من الصيدلية');
    if (mode === 'delivery') lines.push(`العنوان: ${address}`);
    return { text: lines.join('\n'), total };
  }

  function renderCartDialog(errorMsg = '') {
    const body = document.getElementById('cartDialogBody');
    const clearBtn = document.getElementById('btnClearCart');
    if (cart.length === 0) {
      clearBtn?.classList.add('hidden');
      body.innerHTML = '<div class="ph-empty-box"><p class="ph-note">السلة فاضية حالياً. ابحث عن أي دواء أو تصفح الأقسام وأضف اللي محتاجه.</p></div>';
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
            <div class="ph-item-info">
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
        <button type="button" class="ph-btn ${selectedMode === 'delivery' ? 'ph-btn-navy' : 'ph-btn-ghost'}" id="btnModeDelivery">🚚 توصيل للعنوان</button>
        <button type="button" class="ph-btn ${selectedMode === 'pickup' ? 'ph-btn-navy' : 'ph-btn-ghost'}" id="btnModePickup">🏥 استلام من الصيدلية</button>
      </div>
      ${selectedMode === 'delivery' ? `
        <textarea id="cartAddrInput" class="ph-address" rows="2" placeholder="اكتب العنوان بالتفصيل (الشارع / علامة مميزة)">${escHtml(savedAddress)}</textarea>
      ` : ''}
      ${errorMsg ? `<p class="ph-error">${escHtml(errorMsg)}</p>` : ''}
      <a id="btnSendCartWa" class="ph-btn ph-send ${canSend ? '' : 'ph-btn-disabled'}" href="${order ? waLink(order.text) : '#'}" target="_blank" rel="noreferrer">
        💬 ابعت الطلب على واتساب
      </a>
      <p class="ph-note">الطلب بيتبعت جاهز على واتساب الصيدلية لتأكيد التوفر والتجهيز.</p>`;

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
    body.querySelector('#btnModeDelivery')?.addEventListener('click', () => { selectedMode = 'delivery'; renderCartDialog(''); });
    body.querySelector('#btnModePickup')?.addEventListener('click', () => { selectedMode = 'pickup'; renderCartDialog(''); });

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
      if (!selectedMode) { e.preventDefault(); renderCartDialog('اختار طريقة الاستلام الأول.'); }
      else if (selectedMode === 'delivery' && savedAddress.trim().length < 5) { e.preventDefault(); renderCartDialog('اكتب العنوان بالتفصيل عشان التوصيل.'); }
    });
  }

  function openCartModal() {
    renderCartDialog('');
    document.getElementById('cartDialog').showModal();
  }

  // -------------------- Bootstrap & Events --------------------

  async function loadCatalog() {
    try {
      const resp = await fetch(`./catalog.json?t=${Math.floor(Date.now() / 60000)}`, { cache: 'no-store' });
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      catalogData = await resp.json();
      buildSearchIndex(catalogData.items || []);
      loadCartFromStorage();
      updateFreshnessUI();
      updateCartUI();

      // Respect direct hash URL like #cat=med
      const m = location.hash.match(/^#cat=(med|care|baby|sup)$/);
      if (m) openCategoryView(m[1], false);
      else renderHomeSearch();
    } catch (_) {
      document.getElementById('homeSearchSubtitle').textContent = 'تعذر تحميل القائمة — تأكد من الاتصال بالإنترنت أو تواصل على واتساب.';
    }
  }

  function bindEvents() {
    // Home Search
    const searchInput = document.getElementById('searchInput');
    const clearBtn = document.getElementById('btnClearSearch');
    let homeTimer = null;
    searchInput.addEventListener('input', () => {
      homeQuery = searchInput.value;
      clearBtn.classList.toggle('hidden', !homeQuery);
      clearTimeout(homeTimer);
      homeTimer = setTimeout(renderHomeSearch, 90);
    });
    clearBtn.addEventListener('click', () => {
      searchInput.value = '';
      homeQuery = '';
      clearBtn.classList.add('hidden');
      renderHomeSearch();
      searchInput.focus();
    });
    document.getElementById('chkHomeAvailOnly').addEventListener('change', (e) => {
      homeAvailOnly = e.target.checked;
      renderHomeSearch();
    });

    // Category Cards -> Dedicated Category Page
    document.querySelectorAll('[data-open-cat]').forEach((card) => {
      card.addEventListener('click', () => openCategoryView(card.dataset.openCat, true));
    });

    // Back Navigation (Top Bar + Category Hero + Browser/Mobile Back Button!)
    document.getElementById('btnTopBack').addEventListener('click', () => {
      if (history.state && history.state.view === 'category') history.back();
      else openHomeView(false);
    });
    document.getElementById('btnCatBack').addEventListener('click', () => {
      if (history.state && history.state.view === 'category') history.back();
      else openHomeView(false);
    });
    document.getElementById('btnTopHome').addEventListener('click', (e) => {
      e.preventDefault();
      if (activeView !== 'home') openHomeView(true);
      else window.scrollTo({ top: 0, behavior: 'smooth' });
    });
    window.addEventListener('popstate', () => {
      const m = location.hash.match(/^#cat=(med|care|baby|sup)$/);
      if (m) openCategoryView(m[1], false);
      else openHomeView(false);
    });

    // Category Page Search / Sort / Load More
    const catInp = document.getElementById('catSearchInput');
    const catClr = document.getElementById('btnClearCatSearch');
    let catTimer = null;
    catInp.addEventListener('input', () => {
      catQuery = catInp.value;
      catVisibleLimit = CAT_BATCH_SIZE;
      catClr.classList.toggle('hidden', !catQuery);
      clearTimeout(catTimer);
      catTimer = setTimeout(renderCategoryPage, 90);
    });
    catClr.addEventListener('click', () => {
      catInp.value = '';
      catQuery = '';
      catVisibleLimit = CAT_BATCH_SIZE;
      catClr.classList.add('hidden');
      renderCategoryPage();
      catInp.focus();
    });
    document.querySelectorAll('#catSortPills [data-sort]').forEach((btn) => {
      btn.addEventListener('click', () => {
        catSort = btn.dataset.sort;
        document.querySelectorAll('#catSortPills [data-sort]').forEach((b) => b.classList.toggle('active', b === btn));
        renderCategoryPage();
      });
    });
    document.getElementById('chkCatShowOut').addEventListener('change', (e) => {
      catShowOut = e.target.checked;
      catVisibleLimit = CAT_BATCH_SIZE;
      renderCategoryPage();
    });
    document.getElementById('btnCatLoadMore').addEventListener('click', () => {
      catVisibleLimit += CAT_BATCH_SIZE;
      renderCategoryPage();
    });

    // Cart Modal (from BOTH Top Header & Floating Bottom Bar!)
    document.getElementById('btnOpenCart').addEventListener('click', openCartModal);
    document.getElementById('btnTopCart').addEventListener('click', openCartModal);
    document.getElementById('btnCloseCart').addEventListener('click', () => document.getElementById('cartDialog').close());
    document.getElementById('btnClearCart').addEventListener('click', clearCart);

    // Request Modal (with Live Alternatives!)
    document.getElementById('btnOpenRequest').addEventListener('click', () => openRequestDialog(''));
    document.getElementById('btnCloseRequest').addEventListener('click', () => document.getElementById('requestDialog').close());
    let reqTimer = null;
    document.getElementById('requestInput').addEventListener('input', (e) => {
      updateRequestWaButtons();
      clearTimeout(reqTimer);
      reqTimer = setTimeout(() => renderRequestLiveSuggestions(e.target.value), 120);
    });

    document.getElementById('btnCloseAlt').addEventListener('click', () => document.getElementById('altDialog').close());

    for (const id of ['cartDialog', 'requestDialog', 'altDialog']) {
      const dlg = document.getElementById(id);
      dlg.addEventListener('click', (e) => { if (e.target === dlg) dlg.close(); });
    }

    // PWA Install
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

  window.__phBridge = {
    addById: (id) => {
      const it = itemsById.get(Number(id));
      if (!it || !it.available) return false;
      addToCart(it.id, it.boxAvail === false && it.stripAvail ? 'strip' : 'box');
      return true;
    },
    getStatus: () => statusData || {},
    searchLocal: (q, limit = 6) => {
      if (!catalogData || !String(q || '').trim()) return [];
      return searchPool(searchIndex, q).slice(0, limit).map((x) => x.it);
    },
  };

  document.addEventListener('DOMContentLoaded', () => {
    bindEvents();
    fetchLiveStatus();
    setInterval(fetchLiveStatus, 60000);
    loadCatalog();
  });
})();
