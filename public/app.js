/**
 * Slowmail — frontend (JS puro, PWA).
 * Todo texto vindo do servidor é inserido com textContent (sem risco de XSS).
 */
const $ = (s) => document.querySelector(s);
const MAX_IMAGES = 4;

// localStorage pode falhar (aba privada, bloqueio); nunca deixamos isso quebrar o app.
const store = {
  get: (k) => { try { return localStorage.getItem(k); } catch { return null; } },
  set: (k, v) => { try { localStorage.setItem(k, v); } catch { /* ignora */ } },
  del: (k) => { try { localStorage.removeItem(k); } catch { /* ignora */ } },
};

let token = store.get('slowmail_token');
let me = store.get('slowmail_user');
let tick = null;          // intervalo da contagem regressiva
let writeAnyway = false;  // deixa escrever mesmo com carta chegando
let view = '';            // 'transit' | 'ready' | 'compose' | 'letter' | 'sent'
let deferredInstall = null;

// ───────── Helpers ─────────
async function api(path, opts = {}) {
  const res = await fetch('/api' + path, {
    ...opts,
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) },
  });
  const data = await res.json().catch(() => ({}));
  if (res.status === 401 && path !== '/login') { clearSession(); throw new Error('Sessão expirada.'); }
  if (!res.ok) throw new Error(data.error || 'Algo deu errado.');
  return data;
}

// Cria elemento com texto seguro
function el(tag, { cls, text, attrs } = {}, ...children) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  if (attrs) Object.entries(attrs).forEach(([k, v]) => e.setAttribute(k, v));
  children.forEach((c) => c && e.append(c));
  return e;
}

const fmtDate = (iso, long = true) =>
  new Date(iso).toLocaleString('pt-BR', long
    ? { dateStyle: 'full', timeStyle: 'short' }
    : { dateStyle: 'medium', timeStyle: 'short' });

function fmtRemaining(ms) {
  const s = Math.max(0, Math.floor(ms / 1000));
  const d = Math.floor(s / 86400), h = Math.floor((s % 86400) / 3600);
  const m = Math.floor((s % 3600) / 60), sec = s % 60;
  const p = (n) => String(n).padStart(2, '0');
  return (d ? `${d}d ` : '') + `${p(h)}h ${p(m)}min ${p(sec)}s`;
}

// ───────── Fotos ─────────
// Reduz e converte para JPEG no próprio aparelho: foto de celular (5–10 MB) vira ~200–500 KB.
async function loadBitmap(file) {
  const viaImg = () => new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => { URL.revokeObjectURL(url); resolve(img); };
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('imagem ilegível')); };
    img.src = url;
  });
  if (window.createImageBitmap) {
    try { return await createImageBitmap(file, { imageOrientation: 'from-image' }); } catch { /* cai no fallback */ }
  }
  return viaImg();
}

async function compressImage(file, maxEdge = 1600) {
  const bmp = await loadBitmap(file);
  const w0 = bmp.width || bmp.naturalWidth, h0 = bmp.height || bmp.naturalHeight;
  const scale = Math.min(1, maxEdge / Math.max(w0, h0));
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(w0 * scale);
  canvas.height = Math.round(h0 * scale);
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#fff';                       // PNG transparente vira fundo branco
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(bmp, 0, 0, canvas.width, canvas.height);
  if (bmp.close) bmp.close();
  let q = 0.82, url = canvas.toDataURL('image/jpeg', q);
  while (url.length > 2.2e6 && q > 0.4) { q -= 0.1; url = canvas.toDataURL('image/jpeg', q); }
  return url;
}

// Fotos são privadas: buscamos com o token e exibimos via blob (nunca por URL pública).
const imageCache = new Map();
function imageUrl(letterId, imageId) {
  const key = `${letterId}/${imageId}`;
  if (!imageCache.has(key)) {
    imageCache.set(key, fetch(`/api/letters/${letterId}/images/${imageId}`, { headers: { Authorization: 'Bearer ' + token } })
      .then((r) => { if (!r.ok) throw new Error('falha'); return r.blob(); })
      .then((b) => URL.createObjectURL(b))
      .catch((e) => { imageCache.delete(key); throw e; }));
  }
  return imageCache.get(key);
}

function gallery(letterId, ids) {
  const wrap = el('div', { cls: 'gallery' });
  ids.forEach((id) => {
    const img = el('img', { attrs: { alt: 'Foto anexada à carta' } });
    const fig = el('figure', { cls: 'polaroid' }, img);
    wrap.append(fig);
    imageUrl(letterId, id)
      .then((url) => { img.src = url; fig.onclick = () => openLightbox(url); })
      .catch(() => { fig.classList.add('broken'); fig.title = 'Não foi possível carregar a foto'; });
  });
  return wrap;
}

function openLightbox(url) { $('#lightbox-img').src = url; $('#lightbox').hidden = false; }
$('#lightbox').addEventListener('click', () => { $('#lightbox').hidden = true; });
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') $('#lightbox').hidden = true; });

// ───────── Login / Logout ─────────
function showLogin() {
  clearInterval(tick);
  $('#app-view').hidden = true;
  $('#login-view').hidden = false;
}

function clearSession() {
  token = me = null;
  store.del('slowmail_token');
  store.del('slowmail_user');
  imageCache.forEach((p) => p.then((u) => URL.revokeObjectURL(u)).catch(() => {}));
  imageCache.clear();
  showLogin();
}

// Ao sair, desligamos os avisos DESTE aparelho para não chegarem cartas de outra pessoa nele.
async function logoutClick() {
  try {
    const reg = await swReady();
    const sub = await reg.pushManager.getSubscription();
    if (sub) {
      await api('/push/unsubscribe', { method: 'POST', body: JSON.stringify({ endpoint: sub.endpoint }) });
      await sub.unsubscribe();
    }
  } catch { /* sem problema */ }
  clearSession();
}

$('#login-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  $('#login-error').textContent = '';
  const user = new FormData(e.target).get('user');
  try {
    const data = await api('/login', {
      method: 'POST',
      body: JSON.stringify({ user, password: $('#password').value }),
    });
    token = data.token; me = data.user;
    store.set('slowmail_token', token);
    store.set('slowmail_user', me);
    $('#password').value = '';
    startApp();
  } catch (err) {
    $('#login-error').textContent = err.message;
  }
});

$('#logout').addEventListener('click', logoutClick);

// ───────── App ─────────
function startApp() {
  $('#login-view').hidden = true;
  $('#app-view').hidden = false;
  $('#hello').textContent = `Olá, ${me} ✉️`;
  writeAnyway = false;
  refresh();
  renderPwaBox();
}

async function refresh() {
  clearInterval(tick);
  try {
    const status = await api('/status');
    renderStage(status);
    loadChest();
  } catch (err) {
    if (token) $('#stage').replaceChildren(el('p', { cls: 'error', text: err.message }));
  }
}

function renderStage(st) {
  const stage = $('#stage');
  stage.replaceChildren();

  if (st.state === 'ready' && !writeAnyway) return renderReady(stage, st);
  if (st.state === 'transit' && !writeAnyway) return renderTransit(stage, st);
  renderCompose(stage, st);
}

// Atualização "suave": chamada ao voltar para o app, ao tocar num aviso e a cada minuto.
// Nunca apaga o que a pessoa está escrevendo.
async function softRefresh() {
  if (!token || $('#app-view').hidden) return;
  let st;
  try { st = await api('/status'); } catch { return; }
  if (view === 'transit' && st.state !== 'transit') return renderStage(st);   // a carta chegou
  if (view === 'compose' && st.state === 'ready') showArrivalBanner(st);       // chegou enquanto escrevia
}

function showArrivalBanner(st) {
  if ($('#stage .banner')) return;
  const open = el('button', { cls: 'btn small', text: 'Abrir' });
  open.onclick = () => { writeAnyway = false; renderStage(st); };
  $('#stage').prepend(el('div', { cls: 'banner' }, el('span', { text: `💌 Chegou uma carta de ${st.ready.sender}!` }), open));
}

// ── Carta em trânsito: contagem regressiva ──
function renderTransit(stage, st) {
  view = 'transit';
  const offset = new Date(st.serverNow) - Date.now(); // corrige relógio do aparelho
  const target = new Date(st.transit.deliver_at);
  const countdown = el('div', { cls: 'countdown' });

  const writeBtn = el('button', { cls: 'btn ghost', text: 'Escrever uma carta enquanto espero' });
  writeBtn.onclick = () => { writeAnyway = true; renderStage(st); };

  stage.append(el('div', { cls: 'wait' },
    el('div', { cls: 'flyer', text: '💌' }),
    el('h2', { text: `Sua carta de ${st.transit.sender} está a caminho!` }),
    el('p', { cls: 'note', text: 'Boas cartas atravessam o tempo devagar.' }),
    countdown,
    el('p', { cls: 'eta', text: `Chegada estimada: ${fmtDate(st.transit.deliver_at)}` }),
    writeBtn
  ));

  const update = () => {
    const left = target - (Date.now() + offset);
    if (left <= 0) { clearInterval(tick); refresh(); return; } // chegou!
    countdown.textContent = fmtRemaining(left);
  };
  update();
  tick = setInterval(update, 1000);
}

// ── Carta entregue: envelope fechado ──
function renderReady(stage, st) {
  view = 'ready';
  const envelope = el('div', { cls: 'envelope' },
    el('div', { cls: 'env-back' }),
    el('div', { cls: 'env-paper' }),
    el('div', { cls: 'env-front' }),
    el('div', { cls: 'env-flap' }),
    el('div', { cls: 'env-seal' })
  );
  const btn = el('button', { cls: 'btn', text: 'Abrir Envelope' });
  const wrap = el('div', { cls: 'envelope-wrap' },
    el('h2', { text: `Chegou uma carta de ${st.ready.sender}` }),
    el('p', { cls: 'note', text: `Entregue em ${fmtDate(st.ready.deliver_at)}` }),
    envelope, btn
  );
  stage.append(wrap);

  btn.onclick = async () => {
    btn.disabled = true;
    try {
      const letter = await api('/letters/' + st.ready.id); // só agora texto e fotos são liberados
      envelope.classList.add('open');                       // anima aba + papel
      setTimeout(() => envelope.classList.add('gone'), 1700);
      setTimeout(() => {
        stage.replaceChildren(buildLetter(letter));
        loadChest();
      }, 2200);
    } catch (err) {
      btn.disabled = false;
      alert(err.message);
    }
  };
}

function buildLetter(l) {
  view = 'letter';
  const back = el('button', { cls: 'btn ghost', text: 'Escrever resposta' });
  back.onclick = () => { writeAnyway = false; refresh(); };
  const paper = el('div', { cls: 'letter' },
    el('div', { cls: 'meta', text: `De ${l.sender} · ${fmtDate(l.sent_at, false)}` })
  );
  if (l.content) paper.append(el('p', { cls: 'body', text: l.content }));
  if (l.images && l.images.length) paper.append(gallery(l.id, l.images));
  return el('div', {}, paper, back);
}

// ── Formulário de escrita (com fotos) ──
function renderCompose(stage, st) {
  view = 'compose';
  const draftKey = `slowmail_draft_${me}`;   // rascunho do texto sobrevive se o app fechar
  const photos = [];                          // data URLs já comprimidas

  const area = el('textarea', { attrs: { placeholder: `Quer${st.other === 'Isabela' ? 'ida' : 'ido'} ${st.other}...`, maxlength: 10000 } });
  area.value = store.get(draftKey) || '';
  area.addEventListener('input', () => store.set(draftKey, area.value));

  const err = el('p', { cls: 'error', attrs: { role: 'alert' } });
  const thumbs = el('div', { cls: 'thumbs' });
  const fileInput = el('input', { attrs: { type: 'file', accept: 'image/*', multiple: '', hidden: '' } });
  const attach = el('button', { cls: 'btn ghost small', attrs: { type: 'button' } });
  const send = el('button', { cls: 'btn', text: 'Selar e enviar', attrs: { type: 'submit' } });

  const redraw = () => {
    thumbs.replaceChildren(...photos.map((url, i) => {
      const rm = el('button', { cls: 'thumb-rm', text: '×', attrs: { type: 'button', 'aria-label': 'Remover foto' } });
      rm.onclick = () => { photos.splice(i, 1); redraw(); };
      return el('div', { cls: 'thumb' }, el('img', { attrs: { src: url, alt: 'Prévia da foto' } }), rm);
    }));
    attach.disabled = photos.length >= MAX_IMAGES;
    attach.textContent = photos.length ? `📎 Anexar mais (${photos.length}/${MAX_IMAGES})` : '📎 Anexar fotos';
  };
  redraw();

  attach.onclick = () => fileInput.click();
  fileInput.addEventListener('change', async () => {
    const files = [...fileInput.files].slice(0, MAX_IMAGES - photos.length);
    fileInput.value = '';
    err.textContent = '';
    attach.disabled = true; send.disabled = true;
    attach.textContent = 'Preparando fotos…';
    for (const f of files) {
      try { photos.push(await compressImage(f)); }
      catch { err.textContent = 'Não consegui ler uma das fotos (use JPG, PNG ou WebP).'; }
    }
    send.disabled = false;
    redraw();
  });

  const form = el('form', {}, area, el('div', { cls: 'attach-row' }, attach), thumbs, fileInput, send, err);
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    err.textContent = '';
    if (!area.value.trim() && !photos.length) { err.textContent = 'Escreva algo ou anexe uma foto.'; return; }
    send.disabled = true;
    send.textContent = 'Selando…';
    try {
      const res = await api('/letters', { method: 'POST', body: JSON.stringify({ content: area.value, images: photos }) });
      store.del(draftKey);
      writeAnyway = false;
      renderSent(stage, st.other, res);
    } catch (ex) {
      err.textContent = ex.message;
      send.disabled = false;
      send.textContent = 'Selar e enviar';
    }
  });

  stage.append(el('h2', { text: `Escrever carta para ${st.other}` }));
  if (st.outgoing.length) {
    stage.append(el('p', { cls: 'note', text: `📮 Sua última carta chega a ${st.other} em ${fmtDate(st.outgoing[st.outgoing.length - 1].deliver_at)}.` }));
  }
  stage.append(form);
}

// ── Confirmação depois de enviar ──
function renderSent(stage, other, res) {
  view = 'sent';
  const again = el('button', { cls: 'btn ghost', text: 'Escrever outra carta' });
  again.onclick = () => refresh();
  stage.replaceChildren(el('div', { cls: 'wait' },
    el('div', { cls: 'flyer', text: '📮' }),
    el('h2', { text: `Sua carta está a caminho de ${other}!` }),
    el('p', { cls: 'eta', text: `Chegada estimada: ${fmtDate(res.deliver_at)}` }),
    again
  ));
}

// ── Baú de cartas ──
async function loadChest() {
  const list = $('#chest-list');
  try {
    const letters = await api('/chest');
    list.replaceChildren();
    if (!letters.length) {
      list.append(el('p', { cls: 'note', text: 'Ainda não há cartas guardadas no baú.' }));
      return;
    }
    letters.forEach((l) => {
      const who = l.sender === me ? `Você → ${l.receiver}` : `${l.sender} → você`;
      const count = (l.images || []).length;
      const body = el('div', { cls: 'chest-content' });
      if (l.content) body.append(el('p', { cls: 'chest-body', text: l.content }));
      const item = el('details', { cls: 'chest-item' },
        el('summary', {},
          el('span', { cls: 'who-line', text: count ? `${who}  📷${count}` : who }),
          el('span', { cls: 'when', text: fmtDate(l.deliver_at, false) })
        ),
        body
      );
      if (count) {                       // fotos só são buscadas quando o item é aberto
        let loaded = false;
        item.addEventListener('toggle', () => {
          if (item.open && !loaded) { loaded = true; body.append(gallery(l.id, l.images)); }
        });
      }
      list.append(item);
    });
  } catch { /* ignora; o stage já mostra erros */ }
}

// ───────── PWA: instalar + avisos ─────────
const isIOS = /iphone|ipad|ipod/i.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const isStandalone = () => window.matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
const pushSupported = 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;

function swReady() {
  return Promise.race([
    navigator.serviceWorker.ready,
    new Promise((_, reject) => setTimeout(() => reject(new Error('service worker indisponível')), 4000)),
  ]);
}

function b64ToUint8(b64url) {
  const pad = '='.repeat((4 - (b64url.length % 4)) % 4);
  const raw = atob((b64url + pad).replace(/-/g, '+').replace(/_/g, '/'));
  return Uint8Array.from(raw, (c) => c.charCodeAt(0));
}

async function renderPwaBox() {
  const box = $('#pwa-box');
  const items = [];
  const hint = (t) => el('span', { cls: 'hint', text: t });
  const small = (label, fn) => { const b = el('button', { cls: 'btn ghost small', text: label }); b.onclick = fn; return b; };
  const linkBtn = (label, fn) => { const b = el('button', { cls: 'link', text: label }); b.onclick = fn; return b; };

  if (deferredInstall && !isStandalone()) {
    items.push(small('📲 Instalar app', async () => {
      deferredInstall.prompt();
      await deferredInstall.userChoice.catch(() => {});
      deferredInstall = null;
      renderPwaBox();
    }));
  }

  if (isIOS && !isStandalone()) {
    items.push(hint('📲 No iPhone: toque em Compartilhar → “Adicionar à Tela de Início”, abra o app por lá e ative os avisos.'));
  } else if (!pushSupported) {
    items.push(hint('Este navegador não suporta avisos.'));
  } else if (Notification.permission === 'denied') {
    items.push(hint('🔕 Avisos bloqueados — libere nas configurações do navegador/aparelho.'));
  } else {
    let sub = null;
    try { sub = await (await swReady()).pushManager.getSubscription(); } catch { /* sem SW */ }
    if (sub && Notification.permission === 'granted') {
      // Reenvia a inscrição ao servidor (mantém tudo sincronizado, inclusive após trocar de usuário).
      api('/push/subscribe', { method: 'POST', body: JSON.stringify({ subscription: sub }) }).catch(() => {});
      items.push(hint('🔔 Avisos ativados'), linkBtn('testar', testPush), linkBtn('desativar', disablePush));
    } else {
      items.push(small('🔔 Ativar avisos de novas cartas', enablePush));
    }
  }
  box.replaceChildren(...items);
}

async function enablePush() {
  try {
    const perm = await Notification.requestPermission(); // precisa ser a 1ª coisa após o toque (iOS)
    if (perm !== 'granted') return renderPwaBox();
    const key = await api('/push/key');
    if (!key.enabled) throw new Error('O servidor ainda não tem as chaves de aviso (VAPID) configuradas.');
    const reg = await swReady();
    const old = await reg.pushManager.getSubscription();
    if (old) await old.unsubscribe();
    const sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64ToUint8(key.publicKey) });
    await api('/push/subscribe', { method: 'POST', body: JSON.stringify({ subscription: sub }) });
  } catch (e) {
    alert(e.message || 'Não foi possível ativar os avisos.');
  }
  renderPwaBox();
}

async function disablePush() {
  try {
    const sub = await (await swReady()).pushManager.getSubscription();
    if (sub) {
      await api('/push/unsubscribe', { method: 'POST', body: JSON.stringify({ endpoint: sub.endpoint }) });
      await sub.unsubscribe();
    }
  } catch { /* ignora */ }
  renderPwaBox();
}

async function testPush() {
  try {
    await api('/push/test', { method: 'POST', body: '{}' });
    alert('Aviso de teste enviado! Se não aparecer em alguns segundos, confira as permissões de notificação do aparelho.');
  } catch (e) {
    alert(e.message);
  }
}

window.addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); deferredInstall = e; if (token) renderPwaBox(); });
window.addEventListener('appinstalled', () => { deferredInstall = null; if (token) renderPwaBox(); });

if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => navigator.serviceWorker.register('/sw.js').catch(() => {}));
  // O service worker avisa quando o toque numa notificação focou o app já aberto.
  navigator.serviceWorker.addEventListener('message', (e) => { if (e.data && e.data.type === 'refresh') softRefresh(); });
}
document.addEventListener('visibilitychange', () => { if (!document.hidden) softRefresh(); });
setInterval(() => { if (!document.hidden) softRefresh(); }, 60 * 1000);

// ───────── Boot ─────────
token && me ? startApp() : showLogin();
