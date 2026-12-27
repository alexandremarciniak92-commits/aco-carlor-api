require("dotenv").config();
const crypto = require("crypto");
const express = require("express");
const cors = require("cors");
const bcrypt = require("bcryptjs");
const jwt = require("jsonwebtoken");
const { Pool } = require("pg");
const { simulateDuel } = require("./simulador");

const app = express();
app.use(cors());
app.use(express.json({ limit: "2mb" }));

const JWT_SECRET = process.env.JWT_SECRET || "troque-este-segredo-no-railway";
const ADMIN_SECRET = process.env.ADMIN_SECRET || "troque-este-admin-secret-no-railway";
const MP_ACCESS_TOKEN = process.env.MP_ACCESS_TOKEN || "";
const APP_RETURN_URL = process.env.APP_RETURN_URL || "https://alexandremarciniak92-commits.github.io/A-oecalor/";
const PUBLIC_API_URL = (process.env.PUBLIC_API_URL || "https://aco-carlor-api-production.up.railway.app").replace(/\/$/, "");
const WEBHOOK_URL = process.env.MP_WEBHOOK_URL || `${PUBLIC_API_URL}/api/payments/mercadopago/webhook`;

const CHEST_PACKAGE_MAP = {
  300: { amountBlue: 300, unitPrice: 9.9, name: "Baú Faísca de Pulsarium" },
  500: { amountBlue: 500, unitPrice: 14.9, name: "Baú Núcleo Estabilizado" },
  1000: { amountBlue: 1000, unitPrice: 27.9, name: "Baú Fornalha Tática" },
  2000: { amountBlue: 2000, unitPrice: 49.9, name: "Baú Reator de Assalto" },
  3000: { amountBlue: 3000, unitPrice: 69.9, name: "Baú Dínamo de Cerco" },
  5000: { amountBlue: 5000, unitPrice: 109.9, name: "Baú Matriz Soberana" },
  10000: { amountBlue: 10000, unitPrice: 199.9, name: "Baú Colosso de Plasma" },
  50000: { amountBlue: 50000, unitPrice: 799.9, name: "Arca Titã do Setor Zero" }
};

const POSTURAS = ["equilibrada", "agressiva", "precisao", "defensiva"];

const mailRateBuckets = new Map();
function mailLimiter(req, res, next) {
  const actor = String(req.auth?.username || "anon").toLowerCase();
  const now = Date.now();
  const list = (mailRateBuckets.get(actor) || []).filter((ts) => now - ts < 60000);
  if (list.length >= 12) return res.status(429).json({ ok: false, error: "Limite de envio excedido." });
  list.push(now);
  mailRateBuckets.set(actor, list);
  next();
}

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: process.env.DATABASE_URL && process.env.DATABASE_URL.includes("localhost") ? false : { rejectUnauthorized: false }
});

function authMiddleware(req, res, next) {
  const header = req.headers.authorization || "";
  const token = header.startsWith("Bearer ") ? header.slice(7).trim() : "";
  if (!token) return res.status(401).json({ error: "Token de autenticação ausente." });
  try {
    req.auth = jwt.verify(token, JWT_SECRET);
    next();
  } catch (_) {
    return res.status(401).json({ error: "Token inválido ou expirado." });
  }
}

app.get("/api/health", async (req, res) => {
  try {
    await pool.query("SELECT 1");
    res.json({ ok: true, service: "aco-e-calor-api-v4" });
  } catch (_) {
    res.status(500).json({ error: "Falha ao conectar ao PostgreSQL." });
  }
});

app.post("/api/mail/send", authMiddleware, mailLimiter, async (req, res) => {
  const from = String(req.auth.username || "").trim();
  const broadcastMechGod = req.body?.broadcastMechGod === true;
  if (broadcastMechGod && req.auth.role !== "admin") {
    return res.status(403).json({ ok: false, error: "Apenas administradores podem emitir avisos MECH-GOD." });
  }
  const to = broadcastMechGod ? "TODOS" : String(req.body?.to || "").trim();
  const subject = String(req.body?.subject || "Sem assunto").trim().slice(0, 120);
  const body = String(req.body?.body || "").trim().slice(0, 1200);
  if (!to || !body) return res.status(400).json({ ok: false, error: "Destinatário e conteúdo são obrigatórios." });

  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const baseId = `mail_${Date.now()}_${crypto.randomBytes(3).toString("hex")}`;
    await client.query(
      `INSERT INTO player_mail (id, sender_username, recipient_username, folder, category, subject, body, is_read)
       VALUES ($1, $2, $3, 'sent', $4, $5, $6, TRUE)`,
      [baseId + "_s", from, to, broadcastMechGod ? "MECH-GOD" : "PILOTO", subject, body]
    );
    if (broadcastMechGod) {
      await client.query(
        `INSERT INTO player_mail (id, sender_username, recipient_username, folder, category, subject, body, is_read)
         VALUES ($1, 'MECH-GOD', 'TODOS', 'mechgod', 'MECH-GOD', $2, $3, FALSE)`,
        [baseId + "_all", subject, body]
      );
    } else {
      await client.query(
        `INSERT INTO player_mail (id, sender_username, recipient_username, folder, category, subject, body, is_read)
         VALUES ($1, $2, $3, 'inbox', 'PILOTO', $4, $5, FALSE)`,
        [baseId + "_r", from, to, subject, body]
      );
    }
    await client.query("COMMIT");
    res.json({ ok: true, id: baseId });
  } catch (_) {
    await client.query("ROLLBACK").catch(() => {});
    res.status(500).json({ ok: false, error: "Erro ao enviar mensagem." });
  } finally {
    client.release();
  }
});

app.get("/api/mail/inbox", authMiddleware, async (req, res) => {
  const username = String(req.auth.username || "").trim();
  const after = req.query?.after ? String(req.query.after) : null;
  const limit = Math.max(1, Math.min(100, Number(req.query?.limit || 50)));
  try {
    const params = [username, limit];
    const afterClause = after ? " AND m.created_at > $3::timestamptz" : "";
    if (after) params.push(after);
    const { rows } = await pool.query(
      `SELECT m.id, m.sender_username AS "from", m.recipient_username AS "to",
              m.folder, m.category, m.subject, m.body,
              COALESCE(mr.is_read, m.is_read) AS read,
              COALESCE(mr.is_archived, FALSE) AS archived,
              m.created_at AS "createdAt"
         FROM player_mail m
         LEFT JOIN mail_reads mr ON mr.mail_id = m.id AND LOWER(mr.username) = LOWER($1)
        WHERE (LOWER(m.recipient_username) = LOWER($1)
           OR m.recipient_username = 'TODOS'
           OR (LOWER(m.sender_username) = LOWER($1) AND m.folder = 'sent'))
          AND COALESCE(mr.is_deleted, FALSE) = FALSE
          ${afterClause}
        ORDER BY m.created_at DESC
        LIMIT $2`,
      params
    );
    res.json({ ok: true, messages: rows });
  } catch (_) {
    res.status(500).json({ ok: false, error: "Erro ao carregar mensagens." });
  }
});

app.post("/api/arena/duel", authMiddleware, async (req, res) => {
  const me = String(req.auth.username || "").toLowerCase();
  const foe = String(req.body?.defender || "").trim().toLowerCase();
  const postura = POSTURAS.includes(req.body?.postura) ? req.body.postura : "equilibrada";
  if (!foe || foe === me) return res.status(400).json({ ok: false, error: "Alvo inválido." });

  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    for (const k of [me, foe].sort()) {
      await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [k]);
    }
    const cd = await client.query(
      `SELECT 1 FROM arena_duels
        WHERE LOWER(defender_username) = $2
          AND ((LOWER(attacker_username) = $1 AND created_at > NOW() - INTERVAL '24 hours')
               OR created_at > NOW() - INTERVAL '1 hour')
        LIMIT 1`,
      [me, foe]
    );
    if (cd.rowCount) {
      await client.query("ROLLBACK");
      return res.status(409).json({ ok: false, error: "cooldown" });
    }
    const pMe = await client.query("SELECT username, state_json FROM pilots WHERE LOWER(username) = $1 FOR UPDATE", [me]);
    const pFoe = await client.query("SELECT username, state_json FROM pilots WHERE LOWER(username) = $1 FOR UPDATE", [foe]);
    if (!pMe.rowCount || !pFoe.rowCount) {
      await client.query("ROLLBACK");
      return res.status(404).json({ ok: false, error: "Piloto não encontrado." });
    }
    const stMe = pMe.rows[0].state_json || {};
    const stFoe = pFoe.rows[0].state_json || {};
    if (stMe.faction && stMe.faction !== "neutral" && stMe.faction === stFoe.faction) {
      await client.query("ROLLBACK");
      return res.status(400).json({ ok: false, error: "alvo_invalido" });
    }
    const curAp = Number(stMe.arenaAp || 0);
    if (curAp <= 0) {
      await client.query("ROLLBACK");
      return res.status(409).json({ ok: false, error: "sem_pa" });
    }

    const mechA = { hp: 300 + (stMe.level || 1) * 20, blindagem: 180, calorMax: 100, dissipacao: 30, vel: 12, postura, armas: [{ nome: "Canhão", tipo: "cinetico", dano: 40, energia: 10, calor: 20, precisao: 85 }] };
    const mechB = { hp: 300 + (stFoe.level || 1) * 20, blindagem: 180, calorMax: 100, dissipacao: 30, vel: 12, postura: "equilibrada", armas: [{ nome: "Canhão", tipo: "cinetico", dano: 40, energia: 10, calor: 20, precisao: 85 }] };
    const seed = crypto.randomInt(1, 2 ** 31);
    const sim = simulateDuel(mechA, mechB, seed);

    stMe.arenaAp = curAp - 1;
    await client.query("UPDATE pilots SET state_json = $2::jsonb, updated_at = NOW() WHERE LOWER(username) = $1", [me, JSON.stringify(stMe)]);
    await client.query(
      `INSERT INTO arena_duels (attacker_username, defender_username, outcome, seed, replay)
       VALUES ($1, $2, $3, $4, $5::jsonb)`,
      [pMe.rows[0].username, pFoe.rows[0].username, sim.vencedor, seed, JSON.stringify(sim.turns || sim.log || [])]
    );
    await client.query("COMMIT");
    res.json({ ok: true, seed, ...sim });
  } catch (_) {
    await client.query("ROLLBACK").catch(() => {});
    res.status(500).json({ ok: false, error: "Erro ao processar duelo." });
  } finally {
    client.release();
  }
});

app.post("/api/pilot/sync", authMiddleware, async (req, res) => {
  const canonicalUser = String(req.auth.username || "").trim();
  const incoming = req.body?.state;
  if (!incoming || typeof incoming !== "object") return res.status(400).json({ error: "Estado inválido." });
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const curRes = await client.query("SELECT state_json FROM pilots WHERE LOWER(username) = LOWER($1) FOR UPDATE", [canonicalUser]);
    const current = (curRes.rows[0] && curRes.rows[0].state_json) || {};
    const safeState = Object.assign({}, current, incoming, {
      username: canonicalUser,
      pulsariumBlue: Number(current.pulsariumBlue || 0)
    });
    safeState.pulsarium = Number(safeState.pulsariumPurple || 0) + Number(safeState.pulsariumBlue || 0);
    const up = await client.query(
      `INSERT INTO pilots (username, state_json, updated_at)
       VALUES ($1, $2::jsonb, NOW())
       ON CONFLICT (username) DO UPDATE SET state_json = EXCLUDED.state_json, updated_at = NOW()
       RETURNING updated_at`,
      [canonicalUser, JSON.stringify(safeState)]
    );
    await client.query("COMMIT");
    res.json({ ok: true, username: canonicalUser, updatedAt: up.rows[0].updated_at });
  } catch (_) {
    await client.query("ROLLBACK").catch(() => {});
    res.status(500).json({ error: "Erro ao salvar estado do piloto." });
  } finally {
    client.release();
  }
});

app.post("/api/payments/mercadopago/checkout", authMiddleware, async (req, res) => {
  const username = req.auth.username;
  const numericAmount = Number(req.body?.amount);
  const pkg = CHEST_PACKAGE_MAP[numericAmount];
  if (!pkg) return res.status(400).json({ error: "Pacote de baú inválido." });
  if (!MP_ACCESS_TOKEN) return res.status(503).json({ error: "MP_ACCESS_TOKEN não configurado." });

  const order = await pool.query(
    `INSERT INTO payment_orders (username, chest_name, amount_blue, price_brl, status)
     VALUES ($1, $2, $3, $4, 'pending') RETURNING id`,
    [username, pkg.name, pkg.amountBlue, `R$ ${pkg.unitPrice.toFixed(2).replace(".", ",")}`]
  );
  const orderId = order.rows[0].id;
  const mpResp = await fetch("https://api.mercadopago.com/checkout/preferences", {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${MP_ACCESS_TOKEN}` },
    body: JSON.stringify({
      items: [{ title: `${pkg.name} (+${pkg.amountBlue} Blue)`, quantity: 1, currency_id: "BRL", unit_price: pkg.unitPrice }],
      external_reference: `order_${orderId}`,
      back_urls: { success: APP_RETURN_URL, failure: APP_RETURN_URL, pending: APP_RETURN_URL },
      notification_url: WEBHOOK_URL
    })
  });
  const mpData = await mpResp.json();
  if (!mpResp.ok) return res.status(502).json({ error: "Falha no Mercado Pago." });
  await pool.query("UPDATE payment_orders SET mp_preference_id = $1 WHERE id = $2", [mpData.id || null, orderId]);
  res.json({ ok: true, orderId, init_point: mpData.init_point });
});

async function ensureExtraTables() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS wallet_ledger (
      id BIGSERIAL PRIMARY KEY,
      username VARCHAR(80) NOT NULL,
      currency VARCHAR(20) NOT NULL,
      delta NUMERIC(18,2) NOT NULL,
      reason VARCHAR(80) NOT NULL,
      ref_id TEXT UNIQUE,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE TABLE IF NOT EXISTS mail_reads (
      mail_id TEXT NOT NULL,
      username VARCHAR(80) NOT NULL,
      is_read BOOLEAN NOT NULL DEFAULT FALSE,
      is_archived BOOLEAN NOT NULL DEFAULT FALSE,
      is_deleted BOOLEAN NOT NULL DEFAULT FALSE,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      PRIMARY KEY (mail_id, username)
    );
    ALTER TABLE arena_duels ADD COLUMN IF NOT EXISTS seed BIGINT;
    ALTER TABLE arena_duels ADD COLUMN IF NOT EXISTS replay JSONB;
  `);
}

const port = process.env.PORT || 3001;
app.listen(port, () => {
  console.log(`[Servidor Aço & Calor v4] Rodando na porta ${port}`);
  ensureExtraTables().catch(() => {});
});