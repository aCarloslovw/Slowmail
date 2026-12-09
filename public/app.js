/**
 * Slowmail — frontend (JS puro, PWA).
 * Todo texto vindo do servidor é inserido com textContent (sem risco de XSS).
 * Os únicos innerHTML do app montam SVGs a partir de constantes e números (selo e carimbo).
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

// ───────── Opções de personalização (mantenha em sincronia com server.js) ─────────
const PAPERS = [
  { id: 'creme', name: 'Creme' }, { id: 'rosa', name: 'Rosé' }, { id: 'azul', name: 'Azul' },
  { id: 'menta', name: 'Menta' }, { id: 'sepia', name: 'Pergaminho' }, { id: 'lilas', name: 'Lilás' },
];
const INKS = [
  { id: 'caveat', name: 'Manuscrita' }, { id: 'dancing', name: 'Cursiva' }, { id: 'indie', name: 'Caderno' },
  { id: 'kalam', name: 'Caneta' }, { id: 'typewriter', name: 'Máquina' }, { id: 'classica', name: 'Clássica' },
];
const STAMPS = [
  { id: 'coracao', emoji: '❤️', color: '#c75b7a', name: 'Coração' },
  { id: 'passaro', emoji: '🕊️', color: '#4f8fb5', name: 'Pássaro' },
  { id: 'flor', emoji: '🌸', color: '#7fa06b', name: 'Flor' },
  { id: 'estrela', emoji: '⭐', color: '#c99a2e', name: 'Estrela' },
  { id: 'lua', emoji: '🌙', color: '#5b5f9e', name: 'Lua' },
  { id: 'xicara', emoji: '☕', color: '#8a5a3c', name: 'Café' },
];
// Só aceitamos ids conhecidos (nunca viram classe CSS "crua" vinda do servidor).
const safe = (list, id, fallback) => (list.some((x) => x.id === id) ? id : fallback);
const stampOf = (id) => STAMPS.find((s) => s.id === id) || STAMPS[0];
const MONTHS = ['JAN', 'FEV', 'MAR', 'ABR', 'MAI', 'JUN', 'JUL', 'AGO', 'SET', 'OUT', 'NOV', 'DEZ'];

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

// ───────── Selo, carimbo postal e envelope ─────────
let svgUid = 0;

// Selo com borda serrilhada (furinhos feitos com máscara) e um desenho por tipo.
function stampEl(id, { size = 56 } = {}) {
  const s = stampOf(id);
  const uid = `stm${++svgUid}`;
  const holes = [];
  for (let x = 4; x < 56; x += 6) holes.push([x, 0], [x, 68]);
  for (let y = 4; y < 68; y += 6) holes.push([0, y], [56, y]);
  const wrap = el('span', { cls: 'stamp-svg', attrs: { 'aria-hidden': 'true' } });
  wrap.innerHTML =
    `<svg viewBox="0 0 56 68" width="${size}" height="${Math.round((size * 68) / 56)}">` +
    `<defs><mask id="${uid}"><rect width="56" height="68" fill="#fff"/>` +
    holes.map(([x, y]) => `<circle cx="${x}" cy="${y}" r="2.2" fill="#000"/>`).join('') +
    `</mask></defs><g mask="url(#${uid})">` +
    `<rect width="56" height="68" fill="#fffdf6"/>` +
    `<rect x="5" y="5" width="46" height="58" fill="${s.color}"/>` +
    `<rect x="7.5" y="7.5" width="41" height="53" fill="none" stroke="#fff" stroke-opacity=".55" stroke-width=".8"/>` +
    `<text x="28" y="40" text-anchor="middle" font-size="24">${s.emoji}</text>` +
    `<text x="28" y="55" text-anchor="middle" font-size="5.2" fill="#fff" letter-spacing=".8" font-family="Georgia,serif">SLOWMAIL</text>` +
    `</g></svg>`;
  return wrap;
}

// Carimbo postal: círculo com a data do envio + linhas onduladas (cancelamento).
function postmarkSvg(sentAtIso) {
  const d = new Date(sentAtIso);
  const day = String(d.getDate()).padStart(2, '0');
  const mon = MONTHS[d.getMonth()] || '';
  const year = d.getFullYear();
  const uid = `pm${++svgUid}`;
  const waves = [20, 30, 40, 50].map((y) => `<path d="M6 ${y} q6 -5 12 0 t12 0 t12 0 t12 0 t12 0"/>`).join('');
  return (
    `<svg viewBox="0 0 150 70" width="150" height="70" aria-hidden="true">` +
    `<defs><path id="${uid}" d="M110 35 m-26.5 0 a26.5 26.5 0 1 1 53 0 a26.5 26.5 0 1 1 -53 0"/></defs>` +
    `<g fill="none" stroke="#5a3d2b" stroke-width="1.5" opacity=".75">${waves}` +
    `<circle cx="110" cy="35" r="31"/><circle cx="110" cy="35" r="22" stroke-width=".8"/></g>` +
    `<text font-size="6.2" fill="#5a3d2b" opacity=".8" font-family="Georgia,serif">` +
    `<textPath href="#${uid}" textLength="164" lengthAdjust="spacing">SLOWMAIL • CORREIO LENTO • </textPath></text>` +
    `<g fill="#5a3d2b" opacity=".85" font-family="Georgia,serif" text-anchor="middle">` +
    `<text x="110" y="34" font-size="8.5" font-weight="700">${day} ${mon}</text>` +
    `<text x="110" y="44" font-size="8">${year}</text></g></svg>`
  );
}

// Lado do endereço: "De", "Para", selo e carimbo postal.
function addressSide({ from, to, stamp, sentAt, animate = false }) {
  const mark = el('div', { cls: 'env-mark' + (animate ? ' stamping' : '') });
  mark.innerHTML = postmarkSvg(sentAt);
  return el('div', { cls: 'env-side env-address' },
    el('div', { cls: 'addr-from', text: `De ${from}` }),
    el('div', { cls: 'env-stamp' }, stampEl(stamp, { size: 56 })),
    mark,
    el('div', { cls: 'addr-to' }, el('small', { text: 'Para' }), el('strong', { text: to }))
  );
}

// Envelope parado (só o lado do endereço): tela de espera e de "enviada".
function staticEnvelope(opts) {
  return el('div', { cls: 'envelope static' }, addressSide(opts));
}

// Envelope que vira: endereço na frente, lacre de cera + aba nas costas.
function flipEnvelope({ from, to, stamp, sentAt, paper }) {
  const seal = el('div', { cls: 'env-seal' },
    el('span', { cls: 'seal-l' }), el('span', { cls: 'seal-r' }), el('span', { cls: 'seal-mark', text: '♥' }));
  const rear = el('div', { cls: 'env-side env-rear' },
    el('div', { cls: 'env-back' }),
    el('div', { cls: `env-paper sheet paper-${safe(PAPERS, paper, 'creme')}` }),
    el('div', { cls: 'env-front' }),
    el('div', { cls: 'env-flap' }),
    seal);
  return el('div', { cls: 'envelope' },
    el('div', { cls: 'env-flipper' }, addressSide({ from, to, stamp, sentAt }), rear));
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

// ── Carta em trânsito: envelope carimbado + contagem regressiva ──
function renderTransit(stage, st) {
  view = 'transit';
  const offset = new Date(st.serverNow) - Date.now(); // corrige relógio do aparelho
  const target = new Date(st.transit.deliver_at);
  const countdown = el('div', { cls: 'countdown' });

  const writeBtn = el('button', { cls: 'btn ghost', text: 'Escrever uma carta enquanto espero' });
  writeBtn.onclick = () => { writeAnyway = true; renderStage(st); };

  const envelope = staticEnvelope({ from: st.transit.sender, to: me, stamp: st.transit.stamp, sentAt: st.transit.sent_at });
  stage.append(el('div', { cls: 'wait' },
    el('div', { cls: 'floaty' }, envelope),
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

// ── Carta entregue: envelope fechado → vira → lacre quebra → aba abre → carta sai ──
function renderReady(stage, st) {
  view = 'ready';
  const r = st.ready;
  const envelope = flipEnvelope({ from: r.sender, to: me, stamp: r.stamp, sentAt: r.sent_at, paper: r.paper });
  const btn = el('button', { cls: 'btn', text: 'Abrir Envelope' });
  stage.append(el('div', { cls: 'envelope-wrap' },
    el('h2', { text: `Chegou uma carta de ${r.sender}` }),
    el('p', { cls: 'note', text: `Entregue em ${fmtDate(r.deliver_at)}` }),
    envelope, btn
  ));

  btn.onclick = async () => {
    btn.disabled = true;
    try {
      const letter = await api('/letters/' + r.id);          // só agora texto e fotos são liberados
      envelope.classList.add('flipped');                      // 1. vira o envelope
      setTimeout(() => envelope.classList.add('crack'), 800);  // 2. o lacre de cera se parte
      setTimeout(() => envelope.classList.add('open'), 1350);  // 3. a aba abre e a carta sai
      setTimeout(() => envelope.classList.add('gone'), 2700);
      setTimeout(() => {
        stage.replaceChildren(buildLetter(letter));
        loadChest();
      }, 3300);
    } catch (err) {
      btn.disabled = false;
      alert(err.message);
    }
  };
}

// Classes de papel + letra (só ids conhecidos)
const sheetClasses = (o) => `sheet paper-${safe(PAPERS, o.paper, 'creme')} ink-${safe(INKS, o.ink, 'caveat')}`;

function buildLetter(l) {
  view = 'letter';
  const back = el('button', { cls: 'btn ghost', text: 'Escrever resposta' });
  back.onclick = () => { writeAnyway = false; refresh(); };
  const paper = el('div', { cls: `letter ${sheetClasses(l)}` },
    el('div', { cls: 'letter-stamp' }, stampEl(l.stamp, { size: 44 })),
    el('div', { cls: 'meta', text: `De ${l.sender} · ${fmtDate(l.sent_at, false)}` })
  );
  if (l.content) paper.append(el('p', { cls: 'body', text: l.content }));
  if (l.images && l.images.length) paper.append(gallery(l.id, l.images));
  return el('div', {}, paper, back);
}

// ── Formulário de escrita (fotos + papel, letra e selo) ──
function loadPrefs() {
  try { return JSON.parse(store.get(`slowmail_prefs_${me}`)) || null; } catch { return null; }
}

// Uma fileira de escolhas (papel, letra ou selo). `draw` monta o botão de cada opção.
function chooserRow(items, current, onPick, draw) {
  const row = el('div', { cls: 'pick-row' });
  const buttons = items.map((it) => {
    const b = draw(it);
    b.type = 'button';
    b.title = it.name;
    b.setAttribute('aria-label', it.name);
    b.onclick = () => { onPick(it.id); sync(it.id); };
    row.append(b);
    return [it.id, b];
  });
  const sync = (id) => buttons.forEach(([bid, b]) => b.setAttribute('aria-pressed', String(bid === id)));
  sync(current);
  return row;
}

function renderCompose(stage, st) {
  view = 'compose';
  const draftKey = `slowmail_draft_${me}`;   // rascunho do texto sobrevive se o app fechar
  const photos = [];                          // data URLs já comprimidas
  const prefs = loadPrefs();
  const choice = {
    paper: safe(PAPERS, prefs && prefs.paper, 'creme'),
    ink: safe(INKS, prefs && prefs.ink, 'caveat'),
    stamp: STAMPS[Math.floor(Math.random() * STAMPS.length)].id,   // um selo diferente a cada carta
  };

  const feminine = st.other === 'Isabela';
  const area = el('textarea', { attrs: { placeholder: `Quer${feminine ? 'ida' : 'ido'} ${st.other}...`, maxlength: 10000 } });
  area.value = store.get(draftKey) || '';
  area.addEventListener('input', () => store.set(draftKey, area.value));
  const applyChoice = () => { area.className = sheetClasses(choice); };   // pré-visualização ao vivo
  applyChoice();

  // Personalização
  const paperRow = chooserRow(PAPERS, choice.paper, (id) => { choice.paper = id; applyChoice(); },
    (p) => el('button', { cls: `swatch paper-${p.id}` }));
  const inkRow = chooserRow(INKS, choice.ink, (id) => { choice.ink = id; applyChoice(); },
    (i) => el('button', { cls: `ink-btn ink-${i.id}` }, el('span', { cls: 'aa', text: 'Aa' }), el('small', { text: i.name })));
  const stampRow = chooserRow(STAMPS, choice.stamp, (id) => { choice.stamp = id; },
    (s) => el('button', { cls: 'stamp-btn' }, stampEl(s.id, { size: 34 })));
  const custom = el('details', { cls: 'custom' },
    el('summary', { text: '🎨 Personalizar papel, letra e selo' }),
    el('p', { cls: 'custom-label', text: 'Papel' }), paperRow,
    el('p', { cls: 'custom-label', text: 'Letra' }), inkRow,
    el('p', { cls: 'custom-label', text: 'Selo' }), stampRow
  );
  if (!prefs) custom.open = true;     // na primeira vez, já aberto para chamar atenção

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

  const form = el('form', {}, area, custom, el('div', { cls: 'attach-row' }, attach), thumbs, fileInput, send, err);
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    err.textContent = '';
    if (!area.value.trim() && !photos.length) { err.textContent = 'Escreva algo ou anexe uma foto.'; return; }
    send.disabled = true;
    send.textContent = 'Selando…';
    try {
      const res = await api('/letters', {
        method: 'POST',
        body: JSON.stringify({ content: area.value, images: photos, paper: choice.paper, ink: choice.ink, stamp: choice.stamp }),
      });
      store.del(draftKey);
      store.set(`slowmail_prefs_${me}`, JSON.stringify({ paper: choice.paper, ink: choice.ink }));
      writeAnyway = false;
      renderSent(stage, st.other, res, choice.stamp);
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

// ── Depois de enviar: o envelope recebe o carimbo postal ──
function renderSent(stage, other, res, fallbackStamp) {
  view = 'sent';
  const again = el('button', { cls: 'btn ghost', text: 'Escrever outra carta' });
  again.onclick = () => refresh();
  const envelope = staticEnvelope({ from: me, to: other, stamp: res.stamp || fallbackStamp, sentAt: res.sent_at, animate: true });
  stage.replaceChildren(el('div', { cls: 'wait' },
    el('div', { cls: 'floaty' }, envelope),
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
      const sheet = el('div', { cls: `chest-sheet ${sheetClasses(l)}` });
      if (l.content) sheet.append(el('p', { cls: 'chest-body', text: l.content }));
      const body = el('div', { cls: 'chest-content' }, sheet);
      const item = el('details', { cls: 'chest-item' },
        el('summary', {},
          el('span', { cls: 'who-line', text: `${stampOf(l.stamp).emoji} ${who}${count ? `  📷${count}` : ''}` }),
          el('span', { cls: 'when', text: fmtDate(l.deliver_at, false) })
        ),
        body
      );
      if (count) {                       // fotos só são buscadas quando o item é aberto
        let loaded = false;
        item.addEventListener('toggle', () => {
          if (item.open && !loaded) { loaded = true; sheet.append(gallery(l.id, l.images)); }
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
