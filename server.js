/**
 * Slowmail privado — backend
 * Express + PostgreSQL (Supabase) + Web Push. Feito para exatamente duas pessoas.
 *
 * REGRA DE OURO (anti-spoiler):
 * O texto e as fotos de uma carta só saem do banco quando deliver_at <= now().
 * O endpoint de status nem seleciona `content`.
 *
 * REINÍCIOS NÃO PERDEM NADA:
 * Tudo vive no Postgres. `deliver_at` é um horário absoluto gravado no banco,
 * então não importa se o servidor reiniciou, dormiu ou foi reimplantado.
 */
require('dotenv').config();
const express = require('express');
const crypto = require('crypto');
const path = require('path');
const { Pool } = require('pg');
const webpush = require('web-push');
const Q = require('./sql');

// ───────────────────────── Configuração ─────────────────────────
const PORT = process.env.PORT || 3000;
const SECRET = process.env.SESSION_SECRET || 'troque-este-segredo-em-producao';
const MIN_HOURS = parseFloat(process.env.MIN_HOURS ?? '24'); // espera mínima
const MAX_HOURS = parseFloat(process.env.MAX_HOURS ?? '72'); // espera máxima
const MAX_CHARS = 10000;
const MAX_IMAGES = 4;                       // fotos por carta
const MAX_IMAGE_BYTES = 3 * 1024 * 1024;    // por foto (o front já comprime para ~300 KB)

// Opções de personalização da carta. Mantenha em sincronia com public/app.js.
const PAPERS = ['creme', 'rosa', 'azul', 'menta', 'sepia', 'lilas'];
const INKS = ['caveat', 'dancing', 'indie', 'kalam', 'typewriter', 'classica'];
const STAMPS = ['coracao', 'passaro', 'flor', 'estrela', 'lua', 'xicara'];
const TOKEN_TTL_MS = 30 * 24 * 60 * 60 * 1000; // sessão de 30 dias
const CRON_SECRET = process.env.CRON_SECRET || '';

const USERS = {
  Carlos: process.env.PASSWORD_CARLOS || 'carta123',
  // PASSWORD_AMIGA é o nome antigo da variável: continua sendo aceito para não quebrar quem já publicou.
  Isabela: process.env.PASSWORD_ISABELA || process.env.PASSWORD_AMIGA || 'carta456',
};
const otherOf = (u) => (u === 'Carlos' ? 'Isabela' : 'Carlos');

if (!process.env.DATABASE_URL) {
  console.error('❌ Defina DATABASE_URL (string de conexão do Supabase). Veja o README.');
  process.exit(1);
}
if (process.env.NODE_ENV === 'production' && !process.env.SESSION_SECRET) {
  console.warn('⚠️  Defina SESSION_SECRET em produção!');
}

// ───────────────────────── Banco de dados ─────────────────────────
// Supabase exige SSL; localhost (para testes) não.
const noSsl = process.env.DATABASE_SSL === 'false' || /@(localhost|127\.0\.0\.1)[:/]/.test(process.env.DATABASE_URL);
const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: noSsl ? false : { rejectUnauthorized: false },
  max: 5,
  idleTimeoutMillis: 30000,
  connectionTimeoutMillis: 10000,
});
// Conexões ociosas podem ser derrubadas pelo pooler; isso não deve derrubar o app.
pool.on('error', (e) => console.error('Erro em conexão ociosa do banco:', e.message));

const q = (text, params) => pool.query(text, params);

// ───────────────────────── Web Push ─────────────────────────
const VAPID_PUBLIC = process.env.VAPID_PUBLIC_KEY || '';
const VAPID_PRIVATE = process.env.VAPID_PRIVATE_KEY || '';
const pushEnabled = Boolean(VAPID_PUBLIC && VAPID_PRIVATE);
if (pushEnabled) {
  webpush.setVapidDetails(process.env.VAPID_SUBJECT || 'mailto:slowmail@example.com', VAPID_PUBLIC, VAPID_PRIVATE);
} else {
  console.warn('ℹ️  Avisos push desativados (faltam VAPID_PUBLIC_KEY / VAPID_PRIVATE_KEY).');
}

async function sendPushTo(username, payload) {
  if (!pushEnabled) return 0;
  const { rows } = await q(Q.SUBS_FOR, [username]);
  let sent = 0;
  await Promise.all(
    rows.map(async (s) => {
      try {
        await webpush.sendNotification(
          { endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } },
          JSON.stringify(payload),
          { TTL: 60 * 60 * 24 } // se o aparelho estiver offline, tenta por 24h
        );
        sent += 1;
      } catch (e) {
        // 404/410 = inscrição expirada ou removida pelo aparelho → limpamos.
        if (e.statusCode === 404 || e.statusCode === 410) await q(Q.DELETE_SUB, [s.endpoint]).catch(() => {});
        else console.warn('Falha ao enviar push:', e.statusCode || e.message);
      }
    })
  );
  return sent;
}

/**
 * Procura cartas que acabaram de ser entregues e avisa o destinatário.
 * Roda a cada 30 s e também quando /api/tick é chamado por um "cron" externo.
 * A mensagem NUNCA inclui o texto da carta (sem spoiler na tela de bloqueio).
 */
let ticking = false;
async function deliverTick() {
  if (ticking || !pushEnabled) return;
  ticking = true;
  try {
    const { rows } = await q(Q.CLAIM_UNNOTIFIED);
    // Agrupa por destinatário: se várias cartas chegaram juntas, vai um aviso só.
    const byReceiver = new Map();
    for (const l of rows) byReceiver.set(l.receiver, [...(byReceiver.get(l.receiver) || []), l]);
    for (const [receiver, letters] of byReceiver) {
      const senders = [...new Set(letters.map((l) => l.sender))].join(' e ');
      await sendPushTo(receiver, letters.length === 1
        ? { title: '💌 Chegou uma carta!', body: `Uma carta de ${senders} acabou de chegar. Abra o envelope quando quiser.`, url: '/' }
        : { title: `💌 Chegaram ${letters.length} cartas!`, body: `Você recebeu ${letters.length} cartas de ${senders}. Abra os envelopes quando quiser.`, url: '/' });
    }
  } catch (e) {
    console.error('Erro no tick de entrega:', e.message);
  } finally {
    ticking = false;
  }
}

// ───────────────────────── Autenticação (token assinado) ─────────────────────────
const b64 = (s) => Buffer.from(s).toString('base64url');
const sign = (data) => crypto.createHmac('sha256', SECRET).update(data).digest('base64url');

function safeEqual(a, b) {
  const ha = crypto.createHash('sha256').update(String(a)).digest();
  const hb = crypto.createHash('sha256').update(String(b)).digest();
  return crypto.timingSafeEqual(ha, hb);
}

function createToken(user) {
  const payload = b64(JSON.stringify({ u: user, exp: Date.now() + TOKEN_TTL_MS }));
  return `${payload}.${sign(payload)}`;
}

function verifyToken(token) {
  if (!token || !token.includes('.')) return null;
  const [payload, sig] = token.split('.');
  if (!safeEqual(sig, sign(payload))) return null;
  try {
    const { u, exp } = JSON.parse(Buffer.from(payload, 'base64url').toString());
    if (!USERS[u] || exp < Date.now()) return null;
    return u;
  } catch {
    return null;
  }
}

function auth(req, res, next) {
  const user = verifyToken((req.headers.authorization || '').replace(/^Bearer\s+/i, ''));
  if (!user) return res.status(401).json({ error: 'Não autorizado' });
  req.user = user;
  next();
}

// Limite simples de tentativas de login (em memória)
const attempts = new Map();
function loginLimiter(req, res, next) {
  const rec = attempts.get(req.ip) || { count: 0, until: 0 };
  if (rec.until > Date.now()) {
    return res.status(429).json({ error: 'Muitas tentativas. Aguarde alguns minutos.' });
  }
  req.attemptKey = req.ip;
  next();
}
function registerFail(key) {
  const rec = attempts.get(key) || { count: 0, until: 0 };
  rec.count += 1;
  if (rec.count >= 5) {
    rec.until = Date.now() + 5 * 60 * 1000;
    rec.count = 0;
  }
  attempts.set(key, rec);
}

// ───────────────────────── Utilidades ─────────────────────────
const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

function badRequest(msg, status = 400) {
  const e = new Error(msg);
  e.status = status;
  e.expose = true;
  return e;
}

// Aceita só JPEG/PNG/WebP e confere os "bytes mágicos" (não confia no que o cliente diz).
const MAGIC = {
  'image/jpeg': (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff,
  'image/png': (b) => b.subarray(0, 4).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47])),
  'image/webp': (b) => b.subarray(0, 4).toString('latin1') === 'RIFF' && b.subarray(8, 12).toString('latin1') === 'WEBP',
};

function parseImage(dataUrl) {
  if (typeof dataUrl !== 'string') throw badRequest('Imagem inválida.');
  const m = /^data:(image\/(?:jpeg|png|webp));base64,/.exec(dataUrl.slice(0, 40));
  if (!m) throw badRequest('Formato de imagem não suportado (use JPG, PNG ou WebP).');
  const data = Buffer.from(dataUrl.slice(m[0].length), 'base64');
  if (!data.length) throw badRequest('Imagem vazia.');
  if (data.length > MAX_IMAGE_BYTES) throw badRequest('Uma das fotos é grande demais (máx. 3 MB).', 413);
  if (!MAGIC[m[1]](data)) throw badRequest('Arquivo de imagem corrompido.');
  return { mime: m[1], data };
}

// Valida uma opção de personalização; se não veio, usa o padrão (nada de valores soltos no banco).
function pick(value, list, fallback, errorMsg) {
  if (value === undefined || value === null || value === '') return fallback;
  if (!list.includes(value)) throw badRequest(errorMsg);
  return value;
}

const parseId = (v) => {
  const n = Number(v);
  return Number.isInteger(n) && n > 0 && n < 2147483647 ? n : null;
};

// ───────────────────────── App ─────────────────────────
const app = express();
app.set('trust proxy', 1);

app.use((req, res, next) => {
  res.set('X-Content-Type-Options', 'nosniff');
  res.set('Referrer-Policy', 'no-referrer');
  next();
});

// Estáticos. O service worker e o manifest nunca ficam em cache velho.
app.use(
  express.static(path.join(__dirname, 'public'), {
    setHeaders(res, file) {
      const name = path.basename(file);
      if (name === 'sw.js' || name === 'manifest.webmanifest') res.set('Cache-Control', 'no-cache');
    },
  })
);

// Saúde (usado pelo Render e por serviços de "ping")
app.get('/api/health', wrap(async (req, res) => {
  await q('SELECT 1');
  res.json({ ok: true });
}));

// Chamado por um cron externo (ex.: cron-job.org) a cada 1–5 min. Mantém o
// servidor acordado e garante que os avisos saiam na hora certa.
app.get('/api/tick', wrap(async (req, res) => {
  if (!CRON_SECRET || !safeEqual(req.query.key || '', CRON_SECRET)) {
    return res.status(401).json({ error: 'Não autorizado' });
  }
  await deliverTick();
  res.json({ ok: true });
}));

// Enviar carta: { content, images: ["data:image/jpeg;base64,...", ...] }
// Declarada ANTES do parser pequeno e só depois de autenticar (limite maior por causa das fotos).
app.post('/api/letters', auth, express.json({ limit: '15mb' }), wrap(async (req, res) => {
  const content = typeof req.body?.content === 'string' ? req.body.content.trim() : '';
  const rawImages = Array.isArray(req.body?.images) ? req.body.images : [];

  if (!content && rawImages.length === 0) throw badRequest('A carta está vazia.');
  if (content.length > MAX_CHARS) throw badRequest(`Máximo de ${MAX_CHARS} caracteres.`);
  if (rawImages.length > MAX_IMAGES) throw badRequest(`Máximo de ${MAX_IMAGES} fotos por carta.`);
  const images = rawImages.map(parseImage);
  const paper = pick(req.body?.paper, PAPERS, PAPERS[0], 'Papel inválido.');
  const ink = pick(req.body?.ink, INKS, INKS[0], 'Letra inválida.');
  const stamp = pick(req.body?.stamp, STAMPS, STAMPS[Math.floor(Math.random() * STAMPS.length)], 'Selo inválido.');

  // Espera aleatória entre MIN_HOURS e MAX_HOURS
  const hours = MIN_HOURS + Math.random() * Math.max(0, MAX_HOURS - MIN_HOURS);

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const { rows: [letter] } = await client.query(Q.INSERT_LETTER, [req.user, otherOf(req.user), content, hours * 3600, paper, ink, stamp]);
    for (let i = 0; i < images.length; i++) {
      await client.query(Q.INSERT_IMAGE, [letter.id, i, images[i].mime, images[i].data]);
    }
    await client.query('COMMIT');
    // Não devolvemos o conteúdo
    res.status(201).json({ id: letter.id, sent_at: letter.sent_at, deliver_at: letter.deliver_at, stamp: letter.stamp });
  } catch (e) {
    await client.query('ROLLBACK').catch(() => {});
    throw e;
  } finally {
    client.release();
  }
}));

app.use(express.json({ limit: '50kb' }));

// Login: { user: "Carlos" | "Isabela", password }
app.post('/api/login', loginLimiter, (req, res) => {
  const { user, password } = req.body || {};
  if (!USERS[user] || typeof password !== 'string' || !safeEqual(password, USERS[user])) {
    registerFail(req.attemptKey);
    return res.status(401).json({ error: 'Nome ou senha incorretos.' });
  }
  attempts.delete(req.attemptKey);
  res.json({ token: createToken(user), user });
});

/**
 * Estado da tela principal. NUNCA seleciona `content`.
 *  - ready:   carta já entregue e ainda fechada (mostra "Abrir Envelope")
 *  - transit: carta a caminho (mostra contagem regressiva)
 *  - compose: nada pendente (mostra o formulário)
 */
app.get('/api/status', auth, wrap(async (req, res) => {
  const me = req.user;
  const [ready, transit, outgoing, now] = await Promise.all([
    q(Q.READY, [me]),
    q(Q.TRANSIT, [me]),
    q(Q.OUTGOING, [me]),
    q(Q.NOW),
  ]);
  res.json({
    me,
    other: otherOf(me),
    state: ready.rows[0] ? 'ready' : transit.rows[0] ? 'transit' : 'compose',
    ready: ready.rows[0] || null,
    transit: transit.rows[0] || null,
    outgoing: outgoing.rows,
    serverNow: now.rows[0].now, // o front usa para corrigir diferença de relógio
  });
}));

// Abrir uma carta. Só devolve texto/fotos se já foi entregue e eu sou remetente ou destinatário.
app.get('/api/letters/:id', auth, wrap(async (req, res) => {
  const id = parseId(req.params.id);
  const { rows: [letter] } = id ? await q(Q.GET_LETTER, [id]) : { rows: [] };
  if (!letter || (letter.sender !== req.user && letter.receiver !== req.user)) {
    return res.status(404).json({ error: 'Carta não encontrada.' });
  }

  // 🔒 Verificação anti-spoiler (relógio do banco)
  if (!letter.delivered) return res.status(403).json({ error: 'Esta carta ainda está a caminho.' });

  // Ao abrir pela primeira vez, o destinatário marca como lida
  if (letter.receiver === req.user && !letter.is_read) {
    await q(Q.MARK_READ, [letter.id]);
    letter.is_read = true;
  }
  const { rows: imgs } = await q(Q.LETTER_IMAGES, [letter.id]);
  delete letter.delivered;
  res.json({ ...letter, images: imgs.map((i) => i.id) });
}));

// Foto de uma carta (mesmas regras de segurança do texto).
app.get('/api/letters/:id/images/:imageId', auth, wrap(async (req, res) => {
  const letterId = parseId(req.params.id);
  const imageId = parseId(req.params.imageId);
  const { rows: [img] } = letterId && imageId ? await q(Q.GET_IMAGE, [imageId, letterId]) : { rows: [] };
  if (!img || (img.sender !== req.user && img.receiver !== req.user)) {
    return res.status(404).json({ error: 'Imagem não encontrada.' });
  }
  if (!img.delivered) return res.status(403).json({ error: 'Esta carta ainda está a caminho.' });
  // Destinatário só vê as fotos depois de abrir o envelope (is_read é marcado ao abrir).
  if (img.receiver === req.user && !img.is_read) return res.status(403).json({ error: 'Abra o envelope primeiro.' });

  res.set({
    'Content-Type': img.mime,
    'Cache-Control': 'private, max-age=31536000, immutable',
  });
  res.send(img.data);
}));

/**
 * Baú de cartas: entregues e "abertas" para mim (as que enviei + as que recebi e já li).
 * Cartas recebidas e ainda fechadas ficam de fora para preservar o ritual do envelope.
 */
app.get('/api/chest', auth, wrap(async (req, res) => {
  const { rows } = await q(Q.CHEST, [req.user]);
  res.json(rows);
}));

// ───────────────────────── Push: inscrição ─────────────────────────
app.get('/api/push/key', auth, (req, res) => {
  res.json({ enabled: pushEnabled, publicKey: VAPID_PUBLIC });
});

// { subscription: { endpoint, keys: { p256dh, auth } } }  (objeto do PushManager)
app.post('/api/push/subscribe', auth, wrap(async (req, res) => {
  const s = req.body?.subscription;
  const ok =
    s && typeof s.endpoint === 'string' && /^https:\/\//.test(s.endpoint) && s.endpoint.length < 2048 &&
    typeof s.keys?.p256dh === 'string' && typeof s.keys?.auth === 'string';
  if (!ok) throw badRequest('Inscrição de aviso inválida.');
  await q(Q.UPSERT_SUB, [req.user, s.endpoint, s.keys.p256dh, s.keys.auth]);
  res.json({ ok: true });
}));

app.post('/api/push/unsubscribe', auth, wrap(async (req, res) => {
  if (typeof req.body?.endpoint === 'string') await q(Q.DELETE_SUB_OWN, [req.body.endpoint, req.user]);
  res.json({ ok: true });
}));

// Manda um aviso de teste para os aparelhos de quem está logado.
app.post('/api/push/test', auth, wrap(async (req, res) => {
  if (!pushEnabled) throw badRequest('Avisos não estão configurados no servidor.', 503);
  const sent = await sendPushTo(req.user, {
    title: '🔔 Teste do Slowmail',
    body: 'Os avisos estão funcionando! Quando uma carta chegar, você será avisado(a) assim.',
    url: '/',
  });
  res.json({ ok: true, sent });
}));

// ───────────────────────── Erros ─────────────────────────
app.use('/api', (req, res) => res.status(404).json({ error: 'Rota não encontrada.' }));
app.use((err, req, res, next) => { // eslint-disable-line no-unused-vars
  if (err.type === 'entity.too.large') return res.status(413).json({ error: 'Fotos grandes demais. Tente menos fotos.' });
  if (err.expose) return res.status(err.status || 400).json({ error: err.message });
  console.error(err);
  res.status(500).json({ error: 'Erro interno. Tente novamente.' });
});

// ───────────────────────── Inicialização ─────────────────────────
(async () => {
  try {
    await q(Q.SCHEMA); // cria as tabelas se ainda não existirem
  } catch (e) {
    console.error('❌ Não consegui conectar/preparar o banco:', e.message);
    process.exit(1); // o Render reinicia sozinho
  }
  app.listen(PORT, () => {
    console.log(`💌 Slowmail rodando na porta ${PORT} | entrega entre ${MIN_HOURS}h e ${MAX_HOURS}h | push: ${pushEnabled ? 'ligado' : 'desligado'}`);
  });
  deliverTick(); // recupera avisos atrasados caso o servidor estivesse dormindo
  setInterval(deliverTick, 30 * 1000);
})();

process.on('unhandledRejection', (e) => console.error('unhandledRejection:', e));
