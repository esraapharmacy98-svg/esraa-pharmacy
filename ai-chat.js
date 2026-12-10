/* Dr. Esraa Saeed Pharmacy — 24/7 AI Customer Assistant Widget (v2.18.0) */
(() => {
  'use strict';

  const WA_NUM = '201100958082';
  const DEFAULT_WORKER_URL = 'https://esraa-pharmacy-ai.esraa-pharmacy98.workers.dev';
  const SESSION_KEY = 'esraa_ai_session_v1';
  let workerUrl = DEFAULT_WORKER_URL;
  let history = []; // [{ role: 'user'|'model', text }]
  let pendingImage = null; // { base64, mime, previewUrl }
  let busy = false;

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
    // Lightweight safe **bold** & line breaks
    h = h.replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>');
    h = h.replace(/\n/g, '<br/>');
    return h;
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
          resolve({ base64, mime: 'image/jpeg', previewUrl: dataUrl });
        };
        img.src = reader.result;
      };
      reader.readAsDataURL(file);
    });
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

    // Interactive product cards returned by AI / RAG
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

    // WhatsApp Pharmacist CTA (always shown when pharmacist review needed or products suggested)
    if (role === 'bot' && (opts.needsPharmacist || opts.suggestedWaText)) {
      const waMsg = opts.suggestedWaText || 'السلام عليكم، كنت بستفسر من موقع صيدلية د. إسراء سعيد.';
      const waHref = `https://wa.me/${WA_NUM}?text=${encodeURIComponent(waMsg)}`;
      const cta = document.createElement('a');
      cta.className = opts.needsPharmacist ? 'ai-wa-cta urgent' : 'ai-wa-cta';
      cta.href = waHref;
      cta.target = '_blank';
      cta.rel = 'noreferrer';
      cta.textContent = opts.needsPharmacist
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
        reply: `لم أجد صنفاً مطابقاً لـ «${nq}» في البحث السريع حالياً.\nابعت الاسم أو صورة العلبة مباشرة لد. إسراء على الواتساب وهترد عليك بالبديل فوراً!`,
        products: [],
        needsPharmacist: true,
        suggestedWaText: `السلام عليكم، كنت بسأل عن توفر: ${nq}`,
      };
    }
    const avail = hits.filter((x) => x.available).slice(0, 5);
    const lines = avail.length
      ? ['دي الأصناف المتوفرة عندنا حالياً المطابقة لبحثك:']
      : [`الصنف «${hits[0].ar}» غير متوفر حالياً — تواصل مع د. إسراء للبديل المتاح:`];
    return {
      reply: lines.join('\n'),
      products: avail.length ? avail : hits.slice(0, 3),
      needsPharmacist: avail.length === 0,
      suggestedWaText: `السلام عليكم، حابب أستفسر عن: ${nq}`,
    };
  }

  function clearPendingImage() {
    pendingImage = null;
    const bar = document.getElementById('aiImgPreviewBar');
    const inp = document.getElementById('aiFileInput');
    if (bar) {
      bar.classList.add('hidden');
      bar.innerHTML = '';
    }
    if (inp) inp.value = '';
  }

  async function sendMessage(presetText) {
    if (busy) return;
    const inp = document.getElementById('aiChatInput');
    const text = (presetText !== undefined ? presetText : inp?.value || '').trim();
    const imgObj = pendingImage;

    if (!text && !imgObj) return;
    if (inp && presetText === undefined) inp.value = '';
    clearPendingImage();

    appendMessage('user', escHtml(text || '📸 صورة علبة دواء / روشتة'), {
      previewUrl: imgObj ? imgObj.previewUrl : '',
    });

    const typingEl = appendMessage(
      'bot',
      imgObj
        ? '<span class="ai-typing">📸 جاري قراءة الصورة وفحص التوفر في الكتالوج...</span>'
        : '<span class="ai-typing">⏳ جاري الفحص في كتالوج الصيدلية...</span>'
    );
    busy = true;
    const sendBtn = document.getElementById('btnAiSend');
    if (sendBtn) sendBtn.disabled = true;

    try {
      let data = null;
      if (workerUrl) {
        const ctrl = new AbortController();
        const tOut = setTimeout(() => ctrl.abort(), 22000);
        try {
          const resp = await fetch(`${workerUrl}/api/chat`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              message: text,
              history: history.slice(-4),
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
        // Zero-downtime fallback to client-side local search if Worker not deployed yet or offline
        data = localClientFallback(text || 'صورة دواء');
      }

      typingEl?.remove();
      appendMessage('bot', formatReplyHtml(data.reply || ''), {
        products: data.products || [],
        needsPharmacist: Boolean(data.needsPharmacist),
        suggestedWaText: data.suggestedWaText || '',
      });

      history.push({ role: 'user', text: text || '[صورة دواء]' });
      history.push({ role: 'model', text: String(data.reply || '').slice(0, 400) });
      if (history.length > 10) history = history.slice(-10);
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
    const fileInp = document.getElementById('aiFileInput');

    if (!fab || !dlg) return;

    fab.addEventListener('click', () => {
      dlg.showModal();
      setTimeout(() => inp?.focus(), 80);
    });
    closeBtn?.addEventListener('click', () => dlg.close());
    dlg.addEventListener('click', (e) => {
      if (e.target === dlg) dlg.close();
    });

    sendBtn?.addEventListener('click', () => sendMessage());
    inp?.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault();
        sendMessage();
      }
    });

    document.querySelectorAll('[data-ai-quick]').forEach((chip) => {
      chip.addEventListener('click', () => sendMessage(chip.dataset.aiQuick));
    });

    camBtn?.addEventListener('click', () => fileInp?.click());
    fileInp?.addEventListener('change', async () => {
      const file = fileInp.files && fileInp.files[0];
      if (!file) return;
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
    });
  }

  document.addEventListener('DOMContentLoaded', initAiChat);
})();
