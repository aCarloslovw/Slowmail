/**
 * Todas as consultas SQL do Slowmail (PostgreSQL / Supabase).
 * Ficam num arquivo só para ficar fácil de ler e de testar.
 *
 * Regra: o relógio que vale é o do banco (now()). Assim `sent_at`,
 * `deliver_at` e as comparações "já chegou?" nunca divergem, mesmo se o
 * servidor web reiniciar ou tiver o relógio levemente diferente.
 */
module.exports = {
  // Criado automaticamente na primeira inicialização (idempotente).
  SCHEMA: `
    CREATE TABLE IF NOT EXISTS letters (
      id          INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
      sender      TEXT        NOT NULL CONSTRAINT letters_sender_check   CHECK (sender   IN ('Carlos','Isabela')),
      receiver    TEXT        NOT NULL CONSTRAINT letters_receiver_check CHECK (receiver IN ('Carlos','Isabela')),
      content     TEXT        NOT NULL DEFAULT '',
      sent_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
      deliver_at  TIMESTAMPTZ NOT NULL,
      is_read     BOOLEAN     NOT NULL DEFAULT false,
      notified    BOOLEAN     NOT NULL DEFAULT false   -- já mandamos o aviso push?
    );
    CREATE INDEX IF NOT EXISTS idx_letters_receiver ON letters (receiver, deliver_at);
    CREATE INDEX IF NOT EXISTS idx_letters_sender   ON letters (sender, deliver_at);
    CREATE INDEX IF NOT EXISTS idx_letters_pending  ON letters (deliver_at) WHERE notified = false;

    CREATE TABLE IF NOT EXISTS letter_images (
      id        INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
      letter_id INTEGER NOT NULL REFERENCES letters (id) ON DELETE CASCADE,
      position  INTEGER NOT NULL DEFAULT 0,
      mime      TEXT    NOT NULL,
      data      BYTEA   NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_images_letter ON letter_images (letter_id);

    CREATE TABLE IF NOT EXISTS push_subscriptions (
      id         INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
      username   TEXT        NOT NULL CONSTRAINT push_subscriptions_username_check CHECK (username IN ('Carlos','Isabela')),
      endpoint   TEXT        NOT NULL UNIQUE,
      p256dh     TEXT        NOT NULL,
      auth       TEXT        NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );

    -- v2.2: personalização da carta (papel, letra e selo). Seguro rodar sempre;
    -- cartas antigas recebem os valores padrão.
    ALTER TABLE letters ADD COLUMN IF NOT EXISTS paper TEXT NOT NULL DEFAULT 'creme';
    ALTER TABLE letters ADD COLUMN IF NOT EXISTS ink   TEXT NOT NULL DEFAULT 'caveat';
    ALTER TABLE letters ADD COLUMN IF NOT EXISTS stamp TEXT NOT NULL DEFAULT 'coracao';

    -- Migração v2.1: "Amiga" passou a se chamar "Isabela". Em bancos antigos, troca as regras e
    -- renomeia os dados (cartas e avisos); em bancos novos não muda nada. Seguro rodar sempre.
    ALTER TABLE letters            DROP CONSTRAINT IF EXISTS letters_sender_check;
    ALTER TABLE letters            DROP CONSTRAINT IF EXISTS letters_receiver_check;
    ALTER TABLE push_subscriptions DROP CONSTRAINT IF EXISTS push_subscriptions_username_check;
    UPDATE letters            SET sender   = 'Isabela' WHERE sender   = 'Amiga';
    UPDATE letters            SET receiver = 'Isabela' WHERE receiver = 'Amiga';
    UPDATE push_subscriptions SET username = 'Isabela' WHERE username = 'Amiga';
    ALTER TABLE letters            ADD CONSTRAINT letters_sender_check   CHECK (sender   IN ('Carlos','Isabela'));
    ALTER TABLE letters            ADD CONSTRAINT letters_receiver_check CHECK (receiver IN ('Carlos','Isabela'));
    ALTER TABLE push_subscriptions ADD CONSTRAINT push_subscriptions_username_check CHECK (username IN ('Carlos','Isabela'));

    -- Segurança no Supabase: liga o RLS sem criar políticas. Assim a API pública do
    -- Supabase (chave "anon") não enxerga estas tabelas. O servidor conecta como dono
    -- das tabelas e não é afetado.
    ALTER TABLE letters            ENABLE ROW LEVEL SECURITY;
    ALTER TABLE letter_images      ENABLE ROW LEVEL SECURITY;
    ALTER TABLE push_subscriptions ENABLE ROW LEVEL SECURITY;
  `,

  NOW: `SELECT now() AS now`,

  // ── Tela principal (NUNCA seleciona `content`) ──
  READY: `
    SELECT id, sender, sent_at, deliver_at, stamp, paper FROM letters
    WHERE receiver = $1 AND is_read = false AND deliver_at <= now()
    ORDER BY deliver_at ASC LIMIT 1`,
  TRANSIT: `
    SELECT sender, sent_at, deliver_at, stamp FROM letters
    WHERE receiver = $1 AND deliver_at > now()
    ORDER BY deliver_at ASC LIMIT 1`,
  OUTGOING: `
    SELECT receiver, sent_at, deliver_at FROM letters
    WHERE sender = $1 AND deliver_at > now()
    ORDER BY deliver_at ASC`,

  // ── Envio ($4 = espera em segundos, sorteada pelo servidor) ──
  INSERT_LETTER: `
    INSERT INTO letters (sender, receiver, content, sent_at, deliver_at, paper, ink, stamp)
    VALUES ($1, $2, $3, now(), now() + make_interval(secs => $4::double precision), $5, $6, $7)
    RETURNING id, sent_at, deliver_at, stamp`,
  INSERT_IMAGE: `
    INSERT INTO letter_images (letter_id, position, mime, data)
    VALUES ($1, $2, $3, $4)`,

  // ── Leitura (o servidor confere `delivered` antes de devolver o texto) ──
  GET_LETTER: `
    SELECT id, sender, receiver, content, sent_at, deliver_at, is_read, paper, ink, stamp,
           (deliver_at <= now()) AS delivered
    FROM letters WHERE id = $1`,
  MARK_READ: `UPDATE letters SET is_read = true WHERE id = $1`,
  LETTER_IMAGES: `SELECT id FROM letter_images WHERE letter_id = $1 ORDER BY position, id`,
  GET_IMAGE: `
    SELECT i.mime, i.data, l.sender, l.receiver, l.is_read,
           (l.deliver_at <= now()) AS delivered
    FROM letter_images i JOIN letters l ON l.id = i.letter_id
    WHERE i.id = $1 AND l.id = $2`,

  // ── Baú: entregues; as que EU enviei + as que recebi e já abri ──
  CHEST: `
    SELECT l.id, l.sender, l.receiver, l.content, l.sent_at, l.deliver_at, l.paper, l.ink, l.stamp,
           COALESCE((SELECT json_agg(i.id ORDER BY i.position, i.id)
                     FROM letter_images i WHERE i.letter_id = l.id), '[]'::json) AS images
    FROM letters l
    WHERE l.deliver_at <= now()
      AND (l.sender = $1 OR (l.receiver = $1 AND l.is_read = true))
    ORDER BY l.deliver_at DESC`,

  // ── Notificações push ──
  // "Reivindica" as cartas recém-entregues de forma atômica (evita aviso duplicado).
  CLAIM_UNNOTIFIED: `
    UPDATE letters SET notified = true
    WHERE notified = false AND deliver_at <= now()
    RETURNING id, sender, receiver`,
  SUBS_FOR: `SELECT endpoint, p256dh, auth FROM push_subscriptions WHERE username = $1`,
  UPSERT_SUB: `
    INSERT INTO push_subscriptions (username, endpoint, p256dh, auth)
    VALUES ($1, $2, $3, $4)
    ON CONFLICT (endpoint) DO UPDATE
      SET username = EXCLUDED.username, p256dh = EXCLUDED.p256dh, auth = EXCLUDED.auth`,
  DELETE_SUB_OWN: `DELETE FROM push_subscriptions WHERE endpoint = $1 AND username = $2`,
  DELETE_SUB: `DELETE FROM push_subscriptions WHERE endpoint = $1`,
};
