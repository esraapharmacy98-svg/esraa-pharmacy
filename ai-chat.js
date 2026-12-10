/* Dr. Esraa Saeed Pharmacy — 24/7 3-Mode AI Customer Assistant Widget (v2.20.0) */
(() => {
  'use strict';

  const WA_NUM = '201100958082';
  const DEFAULT_WORKER_URL = 'https://esraa-pharmacy-ai.esraa-pharmacy98.workers.dev';
  const SESSION_KEY = 'esraa_ai_session_v1';
  let workerUrl = DEFAULT_WORKER_URL;
  let activeMode = 'general'; // 'general' | 'triage' | 'cosmetics'
  const modeHistory = { general: [], triage: [], cosmetics: [] };
  let pendingImage = null; // { base64, mime, previewUrl }
  let busy = false;

  const MODE_META = {
    general: {
      disclaimer: 'ℹ️ الإجابات للاستعلام عن التوفر والأسعار وطريقة الاستخدام — للتشخيص النهائي والجرعات استشر د. إسراء على الواتساب.',
      placeholder: 'اسأل عن دواء، سعر، بديل، أو طريقة استخدام...',
      chips: [
        ['🕒 فاتحين دلوقتي؟', 'هل الصيدلية فاتحة دلوقتي وإيه العنوان؟'],
        ['⏰ نسيت جرعة دواء', 'نسيت جرعة دوائي، أتصرف إزاي؟'],
        ['👶 ألبان أطفال', 'عندكم لبن أطفال هيرو أو بيبيلاك وبكام؟'],
        ['💊 استعلام دواء', 'عندكم بانادول إكسترا أو بديله المتاح؟'],
      ],
    },
    triage: {
      disclaimer: '🩺 تقييم مبدئي استرشادي لفهم الأعراض وتحديد التخصص المناسب فقط — لا يغني عن كشف الطبيب ولا يصف أي دواء.',
      placeholder: 'اوصف أعراضك بالعامية ومن إمتى بدأت (مثلاً: حرقان معدة ودوخة من يومين)...',
      chips: [
        ['🤒 سخونية وتكسير جسم', 'عندي سخونية وتكسير جسم من أمس'],
        ['🔥 حرقان في المعدة', 'عندي حرقان في المعدة بعد الأكل وبيزيد لما أنام'],
        ['🤕 صداع ودوخة', 'عندي صداع متكرر ودوخة خفيفة من 3 أيام'],
        ['🤧 كحة وزكام', 'عندي كحة وزكام ووجع في الزور من يومين'],
      ],
    },
    cosmetics: {
      disclaimer: '✨ نرشّح لك روتيناً عملياً من المتوفر على رف الصيدلية أولاً + خيارات مميزة بالطلب + شرح طريقة الاستخدام.',
      placeholder: 'اسأل عن روتين أو طريقة استخدام كريم/سيرم (أو صوّر العبوة 📷)...',
      chips: [
        ['🧴 طريقة استخدام سيرم', 'أستخدم سيرم فيتامين سي والمرطب وواقي الشمس بانهي ترتيب؟'],
        ['☀️ واقي شمس مناسب', 'عايز واقي شمس مناسب للبشرة الدهنية غير لامع'],
        ['💆‍♀️ تساقط الشعر', 'عندي تساقط شعر وعايز روتين مناسب متوفر عندكم'],
        ['🧼 غسول تحت 200ج', 'عايز غسول للبشرة الدهنية في حدود 200 جنيه'],
      ],
    },
  };

  function getSessionId() {
    try {
      let sid = localStorage.getItem(SESSION_KEY);
      if (!sid) {
        sid = 's_' + Math.random().toString(36).slice(2) + Date.now().toString(36);
        localStorage.setItem(SESSION_KEY, sid);
      }
      return sid;
    } catch (_) {
      return 's_anon';
    }
  }

  function escHtml(s) {
    return String(s || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function formatReplyHtml(text) {
    let h = escHtml(text);
    h = h.replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>');
    h = h.replace(/\*([^*\n]+)\*/g, '<em>$1</em>');
    h = h.replace(/\n/g, '<br/>');
    return h;
  }

  function collectActiveProfile() {
    if (activeMode === 'triage') {
      const age = (document.getElementById('trAge')?.value || '').trim();
      const gender = (document.getElementById('trGender')?.value || '').trim();
      const chronic = (document.getElementById('trChronic')?.value || '').trim();
      const meds = (document.getElementById('trMeds')?.value || '').trim();
      const out = {};
      if (age) out.age = age;
      if (gender) out.gender = gender;
      if (chronic) out.chronic = chronic;
      if (meds) out.currentMeds = meds;
      return Object.keys(out).length ? out : null;
    }
    if (activeMode === 'cosmetics') {
      return {
        target: document.getElementById('cmTarget')?.value || '',
        skinHairType: document.getElementById('cmType')?.value || '',
        concern: document.getElementById('cmConcern')?.value || '',
        budget: document.getElementById('cmBudget')?.value || '',
      };
    }
    return null;
  }

  async function compressImageFile(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onerror = () => reject(new Error('تعذر قراءة الصورة'));
      reader.onload = () => {
        const img = new Image();
        img.onerror = () => reject(new Error('ملف الصورة غير صالح'));
        img.onload = () => {
          const maxDim = 880;
          let w = img.width;
          let h = img.height;
          if (w > maxDim || h > maxDim) {
            if (w >= h) {
              h = Math.round((h * maxDim) / w);
              w = maxDim;
            } else {
              w = Math.round((w * maxDim) / h);
              h = maxDim;
            }
          }
          const canvas = document.createElement('canvas');
          canvas.width = w;
          canvas.height = h;
          const ctx = canvas.getContext('2d');
          ctx.drawImage(img, 0, 0, w, h);
          const dataUrl = canvas.toDataURL('image/jpeg', 0.68);
          const base64 = dataUrl.split(',')[1] || '';
          // Build a shareable File object so mobile users can share BOTH photo + summary directly into WhatsApp!
          canvas.toBlob(
            (blob) => {
              const shareFile = blob ? new File([blob], 'esraa-pharmacy-rx.jpg', { type: 'image/jpeg' }) : file;
              resolve({ base64, mime: 'image/jpeg', previewUrl: dataUrl, file: shareFile });
            },
            'image/jpeg',
            0.72
          );
        };
        img.src = reader.result;
      };
      reader.readAsDataURL(file);
    });
  }

  function renderTriageCardEl(tc) {
    const card = document.createElement('div');
    const urg = tc.urgency === 'emergency' ? 'emergency' : tc.urgency === 'pharmacy' ? 'pharmacy' : 'doctor';
    const urgIcon = urg === 'emergency' ? '🔴' : urg === 'pharmacy' ? '🟢' : '🟠';
    card.className = `ai-triage-card urg-${urg}`;

    let html = `
      <div class="ai-tr-head">
        <span>${urgIcon} ${escHtml(tc.urgencyLabel || 'تقييم مبدئي')}</span>
      </div>`;

    if (tc.specialty) {
      html += `<div class="ai-tr-spec">🏥 <strong>التخصص الطبي المناسب:</strong> ${escHtml(tc.specialty)}</div>`;
    }

    if (Array.isArray(tc.possibilities) && tc.possibilities.length) {
      html += `<div class="ai-tr-sec"><strong>🔍 الاحتمالات المبدئية (استرشادية فقط):</strong><ul>`;
      for (const p of tc.possibilities) {
        html += `<li><strong>${escHtml(p.name)}</strong> <span class="ai-tr-lvl">${escHtml(p.level)}</span>${p.reason ? `<br/><small>${escHtml(p.reason)}</small>` : ''}</li>`;
      }
      html += `</ul></div>`;
    }

    if (Array.isArray(tc.homeCare) && tc.homeCare.length) {
      html += `<div class="ai-tr-sec"><strong>🏠 نصائح رعاية منزلية آمنة (بدون أدوية):</strong><ul>`;
      for (const h of tc.homeCare) html += `<li>${escHtml(h)}</li>`;
      html += `</ul></div>`;
    }

    if (Array.isArray(tc.redFlags) && tc.redFlags.length) {
      html += `<div class="ai-tr-sec ai-tr-red"><strong>🚨 توجه للطوارئ فوراً إذا ظهر:</strong><ul>`;
      for (const r of tc.redFlags) html += `<li>${escHtml(r)}</li>`;
      html += `</ul></div>`;
    }

    card.innerHTML = html;
    return card;
  }

  function renderSpecialOrdersEl(list) {
    const box = document.createElement('div');
    box.className = 'ai-so-box';
    let html = `<div class="ai-so-title">💎 خيارات مميزة أعلى متاحة بالطلب (غير متوفرة على الرف حالياً):</div>`;
    for (const so of list) {
      const waText = `السلام عليكم، حابب أطلب توفير منتج العناية ده من صيدلية د. إسراء: ${so.name}`;
      const waHref = `https://wa.me/${WA_NUM}?text=${encodeURIComponent(waText)}`;
      html += `
        <div class="ai-so-card">
          <div class="ai-so-info">
            <div class="ai-so-name">${escHtml(so.name)}</div>
            ${so.why ? `<div class="ai-so-why">${escHtml(so.why)}</div>` : ''}
            <div class="ai-so-price">السعر التقريبي: ${escHtml(so.approxPrice)}</div>
          </div>
          <a class="ai-so-btn" href="${waHref}" target="_blank" rel="noreferrer">📲 اطلب توفيره</a>
        </div>`;
    }
    box.innerHTML = html;
    return box;
  }

  function appendMessage(role, htmlBody, opts = {}) {
    const feed = document.getElementById('aiChatFeed');
    if (!feed) return null;

    const wrap = document.createElement('div');
    wrap.className = `ai-msg ai-msg-${role}`;

    const bubble = document.createElement('div');
    bubble.className = 'ai-bubble';
    if (opts.previewUrl) {
      const im = document.createElement('img');
      im.src = opts.previewUrl;
      im.className = 'ai-thumb';
      im.alt = 'صورة مرفقة';
      bubble.appendChild(im);
    }
    const textEl = document.createElement('div');
    textEl.className = 'ai-text';
    textEl.innerHTML = htmlBody;
    bubble.appendChild(textEl);

    // Structured Triage Card (CanCare 2026)
    if (opts.triageCard) {
      bubble.appendChild(renderTriageCardEl(opts.triageCard));
    }

    // Interactive Shelf Product Cards ("➕ أضف للسلة")
    if (Array.isArray(opts.products) && opts.products.length > 0) {
      const list = document.createElement('div');
      list.className = 'ai-prod-list';
      for (const p of opts.products.slice(0, 6)) {
        const card = document.createElement('div');
        card.className = 'ai-prod-card';
        const availBadge = p.available
          ? '<span class="ai-badge-ok">متوفر</span>'
          : '<span class="ai-badge-out">غير متوفر</span>';
        const stripHint =
          p.available && p.stripAvail && p.parts > 1
            ? `<small class="ai-strip-hint">أو ${escHtml(p.u2 || 'شريط')} ≈ ${(p.price / p.parts).toFixed(1)} ج</small>`
            : '';
        card.innerHTML = `
          <div class="ai-prod-info">
            <div class="ai-prod-name">${escHtml(p.ar)} ${availBadge}</div>
            <div class="ai-prod-meta"><strong>${Number(p.price || 0).toLocaleString('ar-EG')} ج</strong> ${stripHint}</div>
          </div>
          ${p.available ? `<button type="button" class="ai-add-btn" data-ai-add="${p.id}">➕ أضف للسلة</button>` : ''}
        `;
        list.appendChild(card);
      }
      bubble.appendChild(list);

      list.querySelectorAll('[data-ai-add]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const pid = Number(btn.dataset.aiAdd);
          if (window.__phBridge && typeof window.__phBridge.addById === 'function') {
            window.__phBridge.addById(pid);
            btn.textContent = '✅ تمت الإضافة';
            btn.classList.add('added');
          }
        });
      });
    }

    // Special-Order Cosmetics Upgrades ("💎 متاح بالطلب")
    if (Array.isArray(opts.specialOrders) && opts.specialOrders.length > 0) {
      bubble.appendChild(renderSpecialOrdersEl(opts.specialOrders));
    }

    // WhatsApp Pharmacist Handoff CTA (+ Native Mobile Photo+Text Share when user uploaded a prescription/box photo!)
    if (role === 'bot' && (opts.needsPharmacist || opts.suggestedWaText || opts.triageCard)) {
      const waMsg = opts.triageCard?.handoffSummary || opts.suggestedWaText || 'السلام عليكم، كنت بستفسر من موقع صيدلية د. إسراء سعيد.';
      if (opts.sharedImageFile && navigator.canShare) {
        try {
          if (navigator.canShare({ files: [opts.sharedImageFile] })) {
            const shBtn = document.createElement('button');
            shBtn.type = 'button';
            shBtn.className = 'ai-share-btn';
            shBtn.textContent = '📤 شارك صورة الروشتة + الملخص لواتساب د. إسراء';
            shBtn.addEventListener('click', async () => {
              try {
                await navigator.share({
                  title: 'روشتة — صيدلية د. إسراء سعيد',
                  text: `${waMsg}\n(رقم واتساب الصيدلية: 01100958082)`,
                  files: [opts.sharedImageFile],
                });
              } catch (_) {}
            });
            bubble.appendChild(shBtn);
          }
        } catch (_) {}
      }
      const waHref = `https://wa.me/${WA_NUM}?text=${encodeURIComponent(waMsg)}`;
      const cta = document.createElement('a');
      cta.className = opts.needsPharmacist || opts.triageCard ? 'ai-wa-cta urgent' : 'ai-wa-cta';
      cta.href = waHref;
      cta.target = '_blank';
      cta.rel = 'noreferrer';
      cta.textContent = opts.triageCard
        ? '📋 ابعت ملخص حالتك الجاهز لد. إسراء على الواتساب'
        : opts.sharedImageFile
          ? '📲 افتح واتساب د. إسراء (وأرفق صورة الروشتة للتأكيد)'
          : opts.needsPharmacist
            ? '👩‍⚕️ تواصل مع د. إسراء على الواتساب للتأكيد الطبي'
            : '📲 تأكيد وحجز الطلب على واتساب الصيدلية';
      bubble.appendChild(cta);
    }

    wrap.appendChild(bubble);
    feed.appendChild(wrap);
    feed.scrollTop = feed.scrollHeight;
    return wrap;
  }

  function localClientFallback(queryText) {
    const bridge = window.__phBridge;
    const status = bridge?.getStatus?.() || {};
    const nq = (queryText || '').trim();
    if (activeMode === 'triage') {
      return {
        reply: 'تعذر الاتصال بخدمة التقييم الذكي لحظياً — لو عندك أعراض مقلقة تواصل مباشرة مع د. إسراء على الواتساب أو توجه لأقرب طبيب.',
        products: [],
        needsPharmacist: true,
        suggestedWaText: `السلام عليكم، كنت محتاج استشارة د. إسراء بخصوص الأعراض دي: ${nq}`,
      };
    }
    if (/(فاتح|فاتحين|مقفول|مغلق|مواعيد|عنوان|مكانكم|رقم|واتساب)/.test(nq)) {
      const openTxt =
        status.mode === 'open'
          ? `✅ **الصيدلية مفتوحة حالياً**${status.until ? ` حتى الساعة ${status.until}` : ''}!`
          : '🌙 **الصيدلية مغلقة حالياً**، وتقدر تبعت طلبك على الواتساب وهننفذه فور الفتح!';
      return {
        reply: `${openTxt}\n📍 شعشاع — العزبة الحمراء، أمام مسجد الرحمن الرحيم — أشمون.\n📞 واتساب: 01100958082`,
        products: [],
        needsPharmacist: false,
        suggestedWaText: 'السلام عليكم، كنت بستفسر من صيدلية د. إسراء.',
      };
    }

    const hits = bridge?.searchLocal?.(nq, 6) || [];
    if (!hits.length) {
      return {
        reply: `لم أجد صنفاً مطابقاً لـ «${nq}» في البحث السريع حالياً.\nابعت الاسم أو صورة العلبة مباشرة لد. إسراء على الواتساب وهترد عليك فوراً!`,
        products: [],
        needsPharmacist: true,
        suggestedWaText: `السلام عليكم، كنت بسأل عن توفر: ${nq}`,
      };
    }
    const avail = hits.filter((x) => x.available).slice(0, 5);
    return {
      reply: avail.length
        ? 'دي الأصناف المتوفرة عندنا حالياً المطابقة لبحثك:'
        : `الصنف «${hits[0].ar}» غير متوفر حالياً — تواصل مع د. إسراء للبديل المتاح:`,
      products: avail.length ? avail : hits.slice(0, 3),
      needsPharmacist: avail.length === 0,
      suggestedWaText: `السلام عليكم، حابب أستفسر عن: ${nq}`,
    };
  }

  function clearPendingImage() {
    pendingImage = null;
    const bar = document.getElementById('aiImgPreviewBar');
    const cInp = document.getElementById('aiFileCamera');
    const gInp = document.getElementById('aiFileGallery');
    if (bar) {
      bar.classList.add('hidden');
      bar.innerHTML = '';
    }
    if (cInp) cInp.value = '';
    if (gInp) gInp.value = '';
  }

  function switchMode(newMode) {
    if (!MODE_META[newMode]) return;
    activeMode = newMode;
    document.querySelectorAll('#aiModeBar [data-ai-mode]').forEach((b) => {
      b.classList.toggle('active', b.dataset.aiMode === newMode);
    });
    const meta = MODE_META[newMode];
    const disc = document.getElementById('aiDisclaimerBar');
    if (disc) disc.textContent = meta.disclaimer;
    const inp = document.getElementById('aiChatInput');
    if (inp) inp.placeholder = meta.placeholder;

    document.getElementById('aiTriageFormBox')?.classList.toggle('hidden', newMode !== 'triage');
    document.getElementById('aiCosmFormBox')?.classList.toggle('hidden', newMode !== 'cosmetics');

    const quickRow = document.getElementById('aiQuickRow');
    if (quickRow) {
      quickRow.innerHTML = meta.chips
        .map(([lbl, q]) => `<button type="button" class="ai-qchip" data-ai-quick="${escHtml(q)}">${escHtml(lbl)}</button>`)
        .join('');
      quickRow.querySelectorAll('[data-ai-quick]').forEach((chip) => {
        chip.addEventListener('click', () => sendMessage(chip.dataset.aiQuick));
      });
    }
  }

  async function sendMessage(presetText) {
    if (busy) return;
    const inp = document.getElementById('aiChatInput');
    const text = (presetText !== undefined ? presetText : inp?.value || '').trim();
    const imgObj = pendingImage;

    if (!text && !imgObj) return;
    if (inp && presetText === undefined) inp.value = '';
    clearPendingImage();

    // Collapse intake box once conversation starts so chat feed has full vertical room
    if (activeMode === 'triage') {
      const tb = document.getElementById('aiTriageFormBox');
      if (tb) tb.open = false;
    } else if (activeMode === 'cosmetics') {
      const cb = document.getElementById('aiCosmFormBox');
      if (cb) cb.open = false;
    }

    appendMessage('user', escHtml(text || '📸 صورة علبة دواء / روشتة'), {
      previewUrl: imgObj ? imgObj.previewUrl : '',
    });

    const waitTxt = imgObj
      ? '📸 جاري قراءة الصورة وفحص التوفر في الكتالوج...'
      : activeMode === 'triage'
        ? '🩺 جاري مراجعة الأعراض والتقييم المبدئي...'
        : activeMode === 'cosmetics'
          ? '✨ جاري تجهيز روتين العناية من منتجات الصيدلية...'
          : '⏳ جاري الفحص في كتالوج الصيدلية...';
    const typingEl = appendMessage('bot', `<span class="ai-typing">${waitTxt}</span>`);

    busy = true;
    const sendBtn = document.getElementById('btnAiSend');
    if (sendBtn) sendBtn.disabled = true;

    const hist = modeHistory[activeMode] || [];
    const profile = collectActiveProfile();

    try {
      let data = null;
      if (workerUrl) {
        const ctrl = new AbortController();
        const tOut = setTimeout(() => ctrl.abort(), imgObj ? 30000 : 22000);
        try {
          const resp = await fetch(`${workerUrl}/api/chat`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              mode: activeMode,
              profile,
              message: text,
              history: hist.slice(-6),
              imageBase64: imgObj ? imgObj.base64 : '',
              imageMime: imgObj ? imgObj.mime : '',
              sessionId: getSessionId(),
            }),
            signal: ctrl.signal,
          });
          if (resp.ok) {
            data = await resp.json();
          }
        } finally {
          clearTimeout(tOut);
        }
      }

      if (!data || !data.ok) {
        data = localClientFallback(text || 'صورة دواء');
      }

      typingEl?.remove();
      appendMessage('bot', formatReplyHtml(data.reply || ''), {
        products: data.products || [],
        triageCard: data.triageCard || null,
        specialOrders: data.specialOrders || [],
        needsPharmacist: Boolean(data.needsPharmacist),
        suggestedWaText: data.suggestedWaText || '',
        sharedImageFile: imgObj ? imgObj.file : null,
      });

      hist.push({ role: 'user', text: text || '[صورة]' });
      hist.push({ role: 'model', text: String(data.reply || '').slice(0, 420) });
      if (hist.length > 10) hist.splice(0, hist.length - 10);
    } catch (_) {
      typingEl?.remove();
      const fb = localClientFallback(text || 'صورة دواء');
      appendMessage('bot', formatReplyHtml(fb.reply), fb);
    } finally {
      busy = false;
      if (sendBtn) sendBtn.disabled = false;
      inp?.focus();
    }
  }

  async function initAiChat() {
    try {
      const resp = await fetch('./ai-config.json?v=' + Math.floor(Date.now() / 60000), { cache: 'no-store' });
      if (resp.ok) {
        const cfg = await resp.json();
        if (cfg && cfg.workerUrl) workerUrl = String(cfg.workerUrl).replace(/\/+$/, '');
      }
    } catch (_) {}

    const fab = document.getElementById('btnOpenAiChat');
    const dlg = document.getElementById('aiChatDialog');
    const closeBtn = document.getElementById('btnCloseAiChat');
    const sendBtn = document.getElementById('btnAiSend');
    const inp = document.getElementById('aiChatInput');
    const camBtn = document.getElementById('btnAiCamera');
    const photoBar = document.getElementById('aiPhotoSourceBar');
    const camInp = document.getElementById('aiFileCamera');
    const galInp = document.getElementById('aiFileGallery');

    if (!fab || !dlg) return;

    async function handlePickedFile(file) {
      if (!file) return;
      photoBar?.classList.add('hidden');
      try {
        pendingImage = await compressImageFile(file);
        const bar = document.getElementById('aiImgPreviewBar');
        if (bar) {
          bar.innerHTML = `
            <img src="${pendingImage.previewUrl}" class="ai-prev-mini" alt="معاينة"/>
            <span>تم تجهيز الصورة — اضغط إرسال لفحصها</span>
            <button type="button" id="btnAiClearImg" class="ai-clear-img">✕</button>
          `;
          bar.classList.remove('hidden');
          document.getElementById('btnAiClearImg')?.addEventListener('click', clearPendingImage);
        }
      } catch (err) {
        alert(err.message || 'تعذر تجهيز الصورة');
      }
    }

    fab.addEventListener('click', () => {
      dlg.showModal();
      setTimeout(() => inp?.focus(), 80);
    });
    closeBtn?.addEventListener('click', () => dlg.close());
    dlg.addEventListener('click', (e) => {
      if (e.target === dlg) dlg.close();
    });

    document.querySelectorAll('#aiModeBar [data-ai-mode]').forEach((btn) => {
      btn.addEventListener('click', () => switchMode(btn.dataset.aiMode));
    });
    switchMode('general');

    document.getElementById('btnCosmBuildRoutine')?.addEventListener('click', () => {
      const p = collectActiveProfile() || {};
      const prompt = `رشّح لي روتين ${p.target || 'عناية'} مناسب لنوع (${p.skinHairType || 'عادي'}) للهدف: ${p.concern || 'روتين يومي'} في ميزانية (${p.budget || 'متوسطة'}) من المتوفر على الرف أولاً، ولو فيه بديل أعلى بالطلب اذكره.`;
      sendMessage(prompt);
    });

    sendBtn?.addEventListener('click', () => sendMessage());
    inp?.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault();
        sendMessage();
      }
    });

    camBtn?.addEventListener('click', () => {
      photoBar?.classList.toggle('hidden');
    });
    document.getElementById('btnClosePhotoBar')?.addEventListener('click', () => {
      photoBar?.classList.add('hidden');
    });
    document.getElementById('btnPickCamera')?.addEventListener('click', () => {
      photoBar?.classList.add('hidden');
      camInp?.click();
    });
    document.getElementById('btnPickGallery')?.addEventListener('click', () => {
      photoBar?.classList.add('hidden');
      galInp?.click();
    });
    camInp?.addEventListener('change', () => handlePickedFile(camInp.files && camInp.files[0]));
    galInp?.addEventListener('change', () => handlePickedFile(galInp.files && galInp.files[0]));
  }

  document.addEventListener('DOMContentLoaded', initAiChat);
})();
