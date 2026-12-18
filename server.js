require("dotenv").config();
const express = require("express");
const cors = require("cors");
const bcrypt = require("bcryptjs");
const jwt = require("jsonwebtoken");
const { Pool } = require("pg");

const app = express();
app.use(cors());
app.use(express.json({ limit: "2mb" }));

const JWT_SECRET = process.env.JWT_SECRET || "troque-este-segredo-no-railway";
const MP_ACCESS_TOKEN = process.env.MP_ACCESS_TOKEN || "";
const APP_RETURN_URL = process.env.APP_RETURN_URL || "https://alexandremarciniak92-commits.github.io/A-oecalor/";
const WEBHOOK_URL = process.env.MP_WEBHOOK_URL || "https://aco-carlor-api-production.up.railway.app/api/payments/mercadopago/webhook";

const CHEST_PRICE_MAP = {
  300: 9.9,
  500: 14.9,
  1000: 27.9,
  2000: 49.9,
  3000: 69.9,
  5000: 109.9,
  10000: 199.9,
  50000: 799.9
};

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: process.env.DATABASE_URL && process.env.DATABASE_URL.includes("localhost")
    ? false
    : { rejectUnauthorized: false }
});

function authMiddleware(req, res, next) {
  const header = req.headers.authorization || "";
  const token = header.startsWith("Bearer ") ? header.slice(7).trim() : "";
  if (!token) return res.status(401).json({ error: "Token de autenticação ausente." });
  try {
    req.auth = jwt.verify(token, JWT_SECRET);
    next();
  } catch (err) {
    return res.status(401).json({ error: "Token inválido ou expirado." });
  }
}

app.get("/api/health", async (req, res) => {
  try {
    await pool.query("SELECT 1");
    res.json({ ok: true, service: "aco-e-calor-api" });
  } catch (err) {
    console.error("[/api/health] Erro:", err);
    res.status(500).json({ error: "Falha ao conectar ao PostgreSQL." });
  }
});

// Cadastro de conta no servidor
app.post("/api/auth/register", async (req, res) => {
  const { username, email, password, initialState } = req.body || {};
  const cleanUser = String(username || "").trim();
  const cleanPass = String(password || "");
  if (cleanUser.length < 3 || cleanPass.length < 4) {
    return res.status(400).json({ error: "Codinome (mín. 3) e senha (mín. 4) são obrigatórios." });
  }
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const exists = await client.query("SELECT 1 FROM pilot_accounts WHERE LOWER(username) = LOWER($1)", [cleanUser]);
    if (exists.rows.length) {
      await client.query("ROLLBACK");
      return res.status(409).json({ error: "Codinome já registrado." });
    }
    const passwordHash = await bcrypt.hash(cleanPass, 10);
    await client.query(
      "INSERT INTO pilot_accounts (username, email, password_hash) VALUES ($1, $2, $3)",
      [cleanUser, email || null, passwordHash]
    );
    const baseState = initialState && typeof initialState === "object"
      ? Object.assign({}, initialState, { username: cleanUser })
      : { username: cleanUser, level: 1, xp: 0, credits: 1800, scrap: 450, pulsariumPurple: 120, pulsariumBlue: 0, pulsarium: 120 };
    await client.query(
      `INSERT INTO pilots (username, state_json, updated_at)
       VALUES ($1, $2::jsonb, NOW())
       ON CONFLICT (username) DO NOTHING`,
      [cleanUser, JSON.stringify(baseState)]
    );
    await client.query("COMMIT");

    const token = jwt.sign({ username: cleanUser }, JWT_SECRET, { expiresIn: "30d" });
    res.status(201).json({ ok: true, token, username: cleanUser, state: baseState });
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    console.error("[POST /api/auth/register] Erro:", err);
    res.status(500).json({ error: "Erro ao registrar conta." });
  } finally {
    client.release();
  }
});

// Login multi-dispositivo
app.post("/api/auth/login", async (req, res) => {
  const { username, password } = req.body || {};
  const cleanUser = String(username || "").trim();
  const cleanPass = String(password || "");
  if (!cleanUser || !cleanPass) {
    return res.status(400).json({ error: "Informe codinome e senha." });
  }
  try {
    const accRes = await pool.query(
      "SELECT username, password_hash FROM pilot_accounts WHERE LOWER(username) = LOWER($1)",
      [cleanUser]
    );
    if (!accRes.rows.length) {
      return res.status(404).json({ error: "Conta não encontrada no servidor." });
    }
    const account = accRes.rows[0];
    const valid = await bcrypt.compare(cleanPass, account.password_hash);
    if (!valid) {
      return res.status(401).json({ error: "Senha incorreta." });
    }
    const pilotRes = await pool.query("SELECT state_json, updated_at FROM pilots WHERE username = $1", [account.username]);
    const token = jwt.sign({ username: account.username }, JWT_SECRET, { expiresIn: "30d" });
    res.json({
      ok: true,
      token,
      username: account.username,
      state: pilotRes.rows.length ? pilotRes.rows[0].state_json : null,
      updatedAt: pilotRes.rows.length ? pilotRes.rows[0].updated_at : null
    });
  } catch (err) {
    console.error("[POST /api/auth/login] Erro:", err);
    res.status(500).json({ error: "Erro ao autenticar." });
  }
});

// Consulta pública/autenticada do estado do piloto
app.get("/api/pilot/:username", async (req, res) => {
  try {
    const r = await pool.query(
      "SELECT state_json, updated_at FROM pilots WHERE LOWER(username) = LOWER($1)",
      [req.params.username]
    );
    if (!r.rows.length) {
      return res.status(404).json({ error: "Piloto não encontrado." });
    }
    res.json({ ok: true, state: r.rows[0].state_json, updatedAt: r.rows[0].updated_at });
  } catch (err) {
    console.error("[GET /api/pilot/:username] Erro:", err);
    res.status(500).json({ error: "Erro ao buscar piloto." });
  }
});

// Sincronização do estado do piloto (exige JWT quando conta existe; aceita fallback se username bater)
app.post("/api/pilot/sync", async (req, res) => {
  const { username, state } = req.body || {};
  if (!username || !state || typeof state !== "object") {
    return res.status(400).json({ error: "Informe username e state." });
  }
  const header = req.headers.authorization || "";
  const token = header.startsWith("Bearer ") ? header.slice(7).trim() : "";
  if (token) {
    try {
      const decoded = jwt.verify(token, JWT_SECRET);
      if (decoded.username && decoded.username.toLowerCase() !== String(username).toLowerCase()) {
        return res.status(403).json({ error: "Token não pertence a este piloto." });
      }
    } catch (_) {
      return res.status(401).json({ error: "Token inválido." });
    }
  }
  try {
    const safeState = Object.assign({}, state, { username });
    await pool.query(
      `INSERT INTO pilots (username, state_json, updated_at)
       VALUES ($1, $2::jsonb, NOW())
       ON CONFLICT (username)
       DO UPDATE SET state_json = EXCLUDED.state_json, updated_at = NOW()`,
      [username, JSON.stringify(safeState)]
    );
    res.json({ ok: true, username });
  } catch (err) {
    console.error("[POST /api/pilot/sync] Erro:", err);
    res.status(500).json({ error: "Erro ao salvar estado do piloto." });
  }
});

// Criação de preferência real no Mercado Pago
app.post("/api/payments/mercadopago/checkout", async (req, res) => {
  const { username, amount, chestName, priceBrl } = req.body || {};
  const numericAmount = Number(amount);
  const unitPrice = CHEST_PRICE_MAP[numericAmount];
  if (!username || !unitPrice) {
    return res.status(400).json({ error: "Pacote de baú inválido." });
  }
  if (!MP_ACCESS_TOKEN) {
    return res.status(503).json({ error: "MP_ACCESS_TOKEN não configurado no servidor." });
  }

  try {
    const order = await pool.query(
      `INSERT INTO payment_orders (username, chest_name, amount_blue, price_brl, status)
       VALUES ($1, $2, $3, $4, 'pending')
       RETURNING id`,
      [username, chestName || "Baú Pulsarium Blue", numericAmount, priceBrl || `R$ ${unitPrice.toFixed(2).replace(".", ",")}`]
    );
    const orderId = order.rows[0].id;

    const mpResp = await fetch("https://api.mercadopago.com/checkout/preferences", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Authorization": `Bearer ${MP_ACCESS_TOKEN}`
      },
      body: JSON.stringify({
        items: [{
          title: `${chestName || "Baú Pulsarium Blue"} (+${numericAmount} Blue)`,
          quantity: 1,
          currency_id: "BRL",
          unit_price: unitPrice
        }],
        external_reference: `order_${orderId}`,
        metadata: { username, amount_blue: numericAmount, order_id: orderId },
        back_urls: {
          success: APP_RETURN_URL,
          failure: APP_RETURN_URL,
          pending: APP_RETURN_URL
        },
        auto_return: "approved",
        notification_url: WEBHOOK_URL
      })
    });

    const mpData = await mpResp.json();
    if (!mpResp.ok) {
      await pool.query("UPDATE payment_orders SET status = 'failed' WHERE id = $1", [orderId]);
      return res.status(502).json({ error: "Falha ao criar preferência no Mercado Pago.", details: mpData });
    }

    await pool.query(
      "UPDATE payment_orders SET mp_preference_id = $1 WHERE id = $2",
      [mpData.id || null, orderId]
    );

    res.json({ ok: true, orderId, init_point: mpData.init_point, sandbox_init_point: mpData.sandbox_init_point });
  } catch (err) {
    console.error("[POST /api/payments/mercadopago/checkout] Erro:", err);
    res.status(500).json({ error: "Erro ao criar checkout." });
  }
});

// Webhook idempotente do Mercado Pago
app.post("/api/payments/mercadopago/webhook", async (req, res) => {
  try {
    const queryPaymentId = req.query && (req.query["data.id"] || req.query.id);
    const bodyDataId = req.body && req.body.data && req.body.data.id;
    const paymentId = String(queryPaymentId || bodyDataId || "").trim();
    const topic = String((req.query && (req.query.type || req.query.topic)) || (req.body && req.body.type) || "");

    if (!paymentId || (topic && topic !== "payment")) {
      return res.status(200).json({ received: true, ignored: true });
    }
    if (!MP_ACCESS_TOKEN) {
      return res.status(503).json({ error: "MP_ACCESS_TOKEN ausente." });
    }

    const mpResp = await fetch(`https://api.mercadopago.com/v1/payments/${encodeURIComponent(paymentId)}`, {
      headers: { "Authorization": `Bearer ${MP_ACCESS_TOKEN}` }
    });
    if (!mpResp.ok) {
      return res.status(502).json({ error: "Falha ao consultar pagamento no Mercado Pago." });
    }

    const payment = await mpResp.json();
    if (payment.status !== "approved") {
      return res.status(200).json({ received: true, status: payment.status });
    }

    const extRef = String(payment.external_reference || "");
    const match = extRef.match(/^order_(\d+)$/);
    if (!match) {
      return res.status(200).json({ received: true, reason: "external_reference sem pedido" });
    }
    const orderId = Number(match[1]);

    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const ordRes = await client.query(
        "SELECT id, username, amount_blue, status FROM payment_orders WHERE id = $1 FOR UPDATE",
        [orderId]
      );
      if (!ordRes.rows.length) {
        await client.query("ROLLBACK");
        return res.status(404).json({ error: "Pedido não encontrado." });
      }
      const order = ordRes.rows[0];
      if (order.status === "approved") {
        await client.query("COMMIT");
        return res.status(200).json({ ok: true, idempotent: true });
      }

      const pilotRes = await client.query(
        "SELECT state_json FROM pilots WHERE LOWER(username) = LOWER($1) FOR UPDATE",
        [order.username]
      );
      const currentState = pilotRes.rows.length ? pilotRes.rows[0].state_json : { username: order.username };
      const curPurple = Math.max(0, Number(currentState.pulsariumPurple || 0));
      const curBlue = Math.max(0, Number(currentState.pulsariumBlue || 0)) + Number(order.amount_blue || 0);
      const updatedState = Object.assign({}, currentState, {
        pulsariumPurple: curPurple,
        pulsariumBlue: curBlue,
        pulsarium: curPurple + curBlue
      });

      await client.query(
        `INSERT INTO pilots (username, state_json, updated_at)
         VALUES ($1, $2::jsonb, NOW())
         ON CONFLICT (username)
         DO UPDATE SET state_json = EXCLUDED.state_json, updated_at = NOW()`,
        [order.username, JSON.stringify(updatedState)]
      );
      await client.query(
        "UPDATE payment_orders SET status = 'approved', mp_payment_id = $1, paid_at = NOW() WHERE id = $2",
        [paymentId, orderId]
      );
      await client.query("COMMIT");
      res.status(200).json({ ok: true, orderId, creditedBlue: order.amount_blue });
    } catch (txErr) {
      await client.query("ROLLBACK").catch(() => {});
      throw txErr;
    } finally {
      client.release();
    }
  } catch (err) {
    console.error("[POST /api/payments/mercadopago/webhook] Erro:", err);
    res.status(500).json({ error: "Erro no processamento do webhook." });
  }
});

const port = process.env.PORT || 3001;
app.listen(port, () => {
  console.log(`[Servidor Aço & Calor] Rodando na porta ${port}`);
});
