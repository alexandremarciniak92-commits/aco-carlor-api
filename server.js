require("dotenv").config();
const crypto = require("crypto");
const express = require("express");
const cors = require("cors");
const bcrypt = require("bcryptjs");
const jwt = require("jsonwebtoken");
const { Pool } = require("pg");

const app = express();
app.use(cors());
app.use(express.json({ limit: "2mb" }));

const JWT_SECRET = process.env.JWT_SECRET || "troque-este-segredo-no-railway";
const ADMIN_SECRET = process.env.ADMIN_SECRET || "troque-este-admin-secret-no-railway";
const MP_ACCESS_TOKEN = process.env.MP_ACCESS_TOKEN || "";
const RESEND_API_KEY = process.env.RESEND_API_KEY || "";
const RESEND_FROM = process.env.RESEND_FROM || "Aço & Calor <onboarding@resend.dev>";
const TURNSTILE_SECRET_KEY = process.env.TURNSTILE_SECRET_KEY || "";

function normalizeHttpsUrl(raw, fallback) {
  const candidate = String(raw || "").trim().replace(/^["']|["']$/g, "");
  try {
    const parsed = new URL(candidate || fallback);
    if (parsed.protocol === "https:" || parsed.protocol === "http:") {
      return parsed.toString();
    }
  } catch (_) {}
  return fallback;
}

const APP_RETURN_URL = normalizeHttpsUrl(
  process.env.APP_RETURN_URL,
  "https://alexandremarciniak92-commits.github.io/A-oecalor/"
);
const PUBLIC_API_URL = normalizeHttpsUrl(
  process.env.PUBLIC_API_URL,
  "https://aco-carlor-api-production.up.railway.app"
).replace(/\/$/, "");
const WEBHOOK_URL = normalizeHttpsUrl(
  process.env.MP_WEBHOOK_URL,
  "https://aco-carlor-api-production.up.railway.app/api/payments/mercadopago/webhook"
);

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

const RESERVED_COURT_NAMES = [
  "leiloeiro-da-corte",
  "leiloeirodacorte",
  "leiloeiro_da_corte",
  "corte-leiloeiro"
];

function isReservedOrSimilarCourtName(username) {
  const norm = String(username || "").toLowerCase().replace(/[^a-z0-9]/g, "");
  return RESERVED_COURT_NAMES.some(
    (r) => norm.includes(r.replace(/[^a-z0-9]/g, "")) || norm.startsWith("leiloeirodacorte")
  );
}

function isValidEmail(email) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(String(email || "").trim().toLowerCase());
}

async function verifyTurnstileToken(token, remoteIp) {
  if (!TURNSTILE_SECRET_KEY) return { ok: true, skipped: true };
  if (!token) return { ok: false, error: "Complete o captcha anti-robô." };

  const body = new URLSearchParams();
  body.set("secret", TURNSTILE_SECRET_KEY);
  body.set("response", String(token).trim());
  if (remoteIp) body.set("remoteip", remoteIp);

  const resp = await fetch("https://challenges.cloudflare.com/turnstile/v0/siteverify", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body
  });
  const data = await resp.json();
  return { ok: Boolean(data && data.success), error: "Falha na validação do captcha." };
}

async function sendVerificationEmail(toEmail, username, token) {
  if (!RESEND_API_KEY) {
    throw new Error("RESEND_API_KEY não configurado no servidor.");
  }
  const verifyUrl = `${PUBLIC_API_URL}/api/auth/verify-email?token=${encodeURIComponent(token)}`;
  const resp = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${RESEND_API_KEY}`
    },
    body: JSON.stringify({
      from: RESEND_FROM,
      to: [toEmail],
      subject: `Convocação Confirmada — Bem-vindo a Aço & Calor, ${username}`,
      text:
        `AÇO & CALOR — ATIVAÇÃO DE PILOTO\n\n` +
        `Bem-vindo, ${username}. Confirme seu e-mail para liberar seu hangar (válido por 24 horas):\n` +
        `${verifyUrl}\n\n` +
        `Lembrete: o codinome Leiloeiro-da-corte é reservado à custódia da Corte.`,
      html: `
        <div style="font-family:'Segoe UI',Arial,sans-serif;background:#0b0f17;padding:28px 16px;color:#e6edf3;">
          <div style="max-width:540px;margin:0 auto;background:#121826;border:1px solid #2e3744;border-top:4px solid #f59e0b;border-radius:12px;overflow:hidden;">
            <div style="padding:22px 24px;background:linear-gradient(135deg,#182133,#0f1522);border-bottom:1px solid #2a3752;">
              <div style="font-size:11px;letter-spacing:2.5px;text-transform:uppercase;color:#f59e0b;font-weight:700;">
                Terminal de Comando • Setor Devastado
              </div>
              <h1 style="margin:6px 0 0;font-size:24px;letter-spacing:2px;color:#fbbf24;">
                AÇO &amp; CALOR
              </h1>
            </div>
            <div style="padding:24px;font-size:14px;line-height:1.6;">
              <p style="margin:0 0 12px;color:#ffffff;">
                Bem-vindo ao cockpit, <strong style="color:#ffd166;">${username}</strong>.
              </p>
              <p style="margin:0 0 14px;color:#cbd5e1;">
                Seu dossiê de piloto foi reservado. Para ativar sua conta, sincronizar o hangar e entrar nas operações, confirme este e-mail nas próximas <strong>24 horas</strong>:
              </p>
              <div style="text-align:center;margin:24px 0;">
                <a href="${verifyUrl}" style="display:inline-block;background:linear-gradient(180deg,#f3be5b,#c98624);color:#0c0e11;font-weight:800;text-decoration:none;padding:13px 26px;border-radius:8px;letter-spacing:0.4px;">
                  ⚡ Ativar Conta de Piloto
                </a>
              </div>
              <div style="background:#0d1320;border:1px solid #26334a;border-radius:8px;padding:12px 14px;font-size:12px;color:#93a1b3;">
                <strong style="color:#e6edf3;">Regras rápidas da baia:</strong><br/>
- Se o botão não abrir, cole este link no navegador: <span style="color:#7dd3fc;word-break:break-all;">${verifyUrl}</span><br/>
- Não foi você? Ignore esta mensagem — nenhuma conta será ativada.
              </div>
            </div>
            <div style="padding:12px 24px;background:#0d111a;border-top:1px solid #222c3d;font-size:11px;color:#64748b;text-align:center;">
              Aço &amp; Calor • Mensagem automática de verificação
            </div>
          </div>
        </div>
      `
    })
  });
  if (!resp.ok) {
    const errText = await resp.text();
    throw new Error(`Falha ao enviar e-mail via Resend: ${errText}`);
  }
}

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl:
    process.env.DATABASE_URL && process.env.DATABASE_URL.includes("localhost")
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

function requireAdmin(req, res, next) {
  const suppliedKey = String(req.headers["x-admin-secret"] || req.query.secret || "").trim();
  if (!suppliedKey || suppliedKey !== String(ADMIN_SECRET).trim()) {
    return res.status(401).json({ error: "Acesso negado. Informe ADMIN_SECRET válido." });
  }
  next();
}

function getClientIp(req) {
  const fwd = req.headers["x-forwarded-for"];
  if (typeof fwd === "string" && fwd.trim()) return fwd.split(",")[0].trim();
  return (req.socket && req.socket.remoteAddress) || "unknown";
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

// Cadastro de conta com e-mail válido, captcha Turnstile e confirmação por link
app.post("/api/auth/register", async (req, res) => {
  const { username, email, password, captchaToken, initialState } = req.body || {};
  const cleanUser = String(username || "").trim();
  const cleanEmail = String(email || "").trim().toLowerCase();
  const cleanPass = String(password || "");

  if (cleanUser.length < 3 || cleanPass.length < 4) {
    return res.status(400).json({ error: "Codinome (mín. 3) e senha (mín. 4) são obrigatórios." });
  }
  if (!isValidEmail(cleanEmail)) {
    return res.status(400).json({ error: "Informe um e-mail válido para criar a conta." });
  }
  if (isReservedOrSimilarCourtName(cleanUser)) {
    return res.status(403).json({ error: "Codinome reservado à Corte." });
  }

  try {
    const captchaCheck = await verifyTurnstileToken(captchaToken, getClientIp(req));
    if (!captchaCheck.ok) {
      return res.status(400).json({ error: captchaCheck.error || "Captcha inválido." });
    }
  } catch (err) {
    console.error("[Turnstile] Erro:", err);
    return res.status(502).json({ error: "Falha ao verificar captcha." });
  }

  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const exists = await client.query(
      "SELECT 1 FROM pilot_accounts WHERE LOWER(username) = LOWER($1)",
      [cleanUser]
    );
    if (exists.rows.length) {
      await client.query("ROLLBACK");
      return res.status(409).json({ error: "Codinome já registrado." });
    }
    const emailExists = await client.query(
      "SELECT 1 FROM pilot_accounts WHERE LOWER(email) = LOWER($1)",
      [cleanEmail]
    );
    if (emailExists.rows.length) {
      await client.query("ROLLBACK");
      return res.status(409).json({ error: "Este e-mail já está vinculado a outra conta." });
    }
    const usedRes = await client.query(
      "SELECT 1 FROM used_usernames WHERE username_norm = LOWER($1)",
      [cleanUser]
    );
    if (usedRes.rows.length) {
      await client.query("ROLLBACK");
      return res.status(409).json({ error: "Codinome já foi utilizado anteriormente e está bloqueado." });
    }

    const passwordHash = await bcrypt.hash(cleanPass, 10);
    const verifyToken = crypto.randomBytes(32).toString("hex");
    const verifyExpires = new Date(Date.now() + 24 * 3600 * 1000).toISOString();

    await client.query(
      `INSERT INTO pilot_accounts
         (username, email, password_hash, status, ban_reversed, email_verified, email_verify_token, email_verify_expires)
       VALUES ($1, $2, $3, 'active', FALSE, FALSE, $4, $5)`,
      [cleanUser, cleanEmail, passwordHash, verifyToken, verifyExpires]
    );

    const baseState =
      initialState && typeof initialState === "object"
        ? Object.assign({}, initialState, { username: cleanUser })
        : {
            username: cleanUser,
            level: 1,
            xp: 0,
            credits: 1800,
            scrap: 450,
            pulsariumPurple: 120,
            pulsariumBlue: 0,
            pulsarium: 120
          };

    await client.query(
      `INSERT INTO pilots (username, state_json, updated_at)
       VALUES ($1, $2::jsonb, NOW())
       ON CONFLICT (username) DO NOTHING`,
      [cleanUser, JSON.stringify(baseState)]
    );

    await sendVerificationEmail(cleanEmail, cleanUser, verifyToken);
    await client.query("COMMIT");

    await logAuthEvent(cleanUser, "register_pending_email", req);
    await logAuditEvent({
      username: cleanUser,
      actionType: "register",
      balanceAfter: {
        credits: baseState.credits,
        purple: baseState.pulsariumPurple,
        blue: baseState.pulsariumBlue,
        scrap: baseState.scrap
      },
      details: { email: cleanEmail, emailVerified: false },
      req
    });

    res.status(201).json({
      ok: true,
      pendingVerification: true,
      username: cleanUser,
      message: "Conta criada! Enviamos um link de confirmação para o seu e-mail."
    });
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    console.error("[POST /api/auth/register] Erro:", err);
    res.status(500).json({ error: err.message || "Erro ao registrar conta." });
  } finally {
    client.release();
  }
});

// Confirmação de e-mail via link enviado por Resend
app.get("/api/auth/verify-email", async (req, res) => {
  const token = String(req.query.token || "").trim();
  if (!token) {
    return res.status(400).send("<h2>Link inválido.</h2>");
  }
  try {
    const r = await pool.query(
      `SELECT username, email_verify_expires
       FROM pilot_accounts
       WHERE email_verify_token = $1`,
      [token]
    );
    if (!r.rows.length) {
      return res.status(400).send("<h2>Link de confirmação inválido ou já utilizado.</h2>");
    }
    const row = r.rows[0];
    if (row.email_verify_expires && new Date(row.email_verify_expires) < new Date()) {
      return res.status(400).send("<h2>Este link de confirmação expirou. Solicite um novo cadastro ou reenvio.</h2>");
    }

    await pool.query(
      `UPDATE pilot_accounts
       SET email_verified = TRUE, email_verify_token = NULL, email_verify_expires = NULL
       WHERE email_verify_token = $1`,
      [token]
    );

    res.send(`
      <!DOCTYPE html>
      <html lang="pt-BR">
      <head><meta charset="UTF-8" /><title>E-mail Confirmado — Aço &amp; Calor</title></head>
      <body style="font-family:Arial,sans-serif;background:#0b0f17;color:#e6edf7;display:flex;align-items:center;justify-content:center;min-height:100vh;margin:0;">
        <div style="background:#121826;border:1px solid #2a3752;border-radius:12px;padding:32px;max-width:440px;text-align:center;">
          <h1 style="color:#fbbf24;margin-top:0;">E-mail Confirmado!</h1>
          <p>A conta do piloto <strong>${row.username}</strong> foi ativada com sucesso.</p>
          <a href="${APP_RETURN_URL}" style="display:inline-block;margin-top:16px;background:#f59e0b;color:#0b0f17;padding:12px 22px;border-radius:8px;text-decoration:none;font-weight:700;">Voltar ao Jogo</a>
        </div>
      </body>
      </html>
    `);
  } catch (err) {
    console.error("[GET /api/auth/verify-email] Erro:", err);
    res.status(500).send("<h2>Erro ao confirmar e-mail.</h2>");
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
      "SELECT username, password_hash, status, suspended_until, last_reason, email_verified FROM pilot_accounts WHERE LOWER(username) = LOWER($1)",
      [cleanUser]
    );
    if (!accRes.rows.length) {
      return res.status(404).json({ error: "Conta não encontrada no servidor." });
    }
    const account = accRes.rows[0];
    const valid = await bcrypt.compare(cleanPass, account.password_hash);
    if (!valid) {
      await logAuthEvent(account.username, "login_fail", req);
      return res.status(401).json({ error: "Senha incorreta." });
    }
    if (account.email_verified === false) {
      await logAuthEvent(account.username, "login_unverified_email", req);
      return res.status(403).json({
        error: "Confirme seu e-mail pelo link enviado antes de entrar."
      });
    }
    if (account.status === "banned") {
      await logAuthEvent(account.username, "login_blocked_ban", req);
      return res.status(403).json({
        error: `Conta banida. Motivo: ${account.last_reason || "Infração disciplinar."}`
      });
    }
    if (
      account.status === "suspended" &&
      account.suspended_until &&
      new Date(account.suspended_until) > new Date()
    ) {
      await logAuthEvent(account.username, "login_blocked_susp", req);
      return res.status(403).json({
        error: `Conta suspensa até ${new Date(account.suspended_until).toLocaleString("pt-BR")}. Motivo: ${account.last_reason || "Em análise."}`
      });
    }

    const pilotRes = await pool.query(
      "SELECT state_json, updated_at FROM pilots WHERE username = $1",
      [account.username]
    );
    await logAuthEvent(account.username, "login_ok", req);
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

// Sincronização do estado do piloto
app.post("/api/pilot/sync", async (req, res) => {
  const { username, state } = req.body || {};
  const cleanUser = String(username || "").trim();
  if (!cleanUser || !state || typeof state !== "object") {
    return res.status(400).json({ error: "Informe username e state." });
  }
  const header = req.headers.authorization || "";
  const token = header.startsWith("Bearer ") ? header.slice(7).trim() : "";
  try {
    let canonicalUser = cleanUser;
    if (token) {
      try {
        const decoded = jwt.verify(token, JWT_SECRET);
        if (decoded.username && decoded.username.toLowerCase() !== cleanUser.toLowerCase()) {
          return res.status(403).json({ error: "Token não pertence a este piloto." });
        }
        if (decoded.username) canonicalUser = decoded.username;
      } catch (_) {
        return res.status(401).json({ error: "Token inválido ou expirado." });
      }
    } else {
      const accCheck = await pool.query(
        "SELECT username FROM pilot_accounts WHERE LOWER(username) = LOWER($1)",
        [cleanUser]
      );
      if (accCheck.rows.length) {
        return res.status(401).json({ error: "Autenticação JWT obrigatória para sincronizar esta conta." });
      }
    }

    const modCheck = await pool.query(
      "SELECT status, suspended_until, last_reason FROM pilot_accounts WHERE LOWER(username) = LOWER($1)",
      [canonicalUser]
    );
    if (modCheck.rows.length) {
      const acc = modCheck.rows[0];
      if (acc.status === "banned") {
        return res.status(403).json({ error: "Conta banida. Sincronização bloqueada." });
      }
      if (
        acc.status === "suspended" &&
        acc.suspended_until &&
        new Date(acc.suspended_until) > new Date()
      ) {
        return res.status(403).json({ error: "Conta suspensa. Sincronização bloqueada." });
      }
    }

    const safeState = Object.assign({}, state, { username: canonicalUser });
    const syncRes = await pool.query(
      `INSERT INTO pilots (username, state_json, updated_at)
       VALUES ($1, $2::jsonb, NOW())
       ON CONFLICT (username)
       DO UPDATE SET state_json = EXCLUDED.state_json, updated_at = NOW()
       RETURNING updated_at`,
      [canonicalUser, JSON.stringify(safeState)]
    );
    res.json({
      ok: true,
      username: canonicalUser,
      updatedAt: syncRes.rows.length ? syncRes.rows[0].updated_at : new Date().toISOString()
    });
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
      [
        username,
        chestName || "Baú Pulsarium Blue",
        numericAmount,
        priceBrl || `R$ ${unitPrice.toFixed(2).replace(".", ",")}`
      ]
    );
    const orderId = order.rows[0].id;

    const mpResp = await fetch("https://api.mercadopago.com/checkout/preferences", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${MP_ACCESS_TOKEN}`
      },
      body: JSON.stringify({
        items: [
          {
            title: `${chestName || "Baú Pulsarium Blue"} (+${numericAmount} Blue)`,
            quantity: 1,
            currency_id: "BRL",
            unit_price: unitPrice
          }
        ],
        external_reference: `order_${orderId}`,
        metadata: { username, amount_blue: numericAmount, order_id: orderId },
        back_urls: {
          success: APP_RETURN_URL,
          failure: APP_RETURN_URL,
          pending: APP_RETURN_URL
        },
        ...(APP_RETURN_URL.startsWith("https://") ? { auto_return: "approved" } : {}),
        notification_url: WEBHOOK_URL
      })
    });

    const mpData = await mpResp.json();
    if (!mpResp.ok) {
      await pool.query("UPDATE payment_orders SET status = 'failed' WHERE id = $1", [orderId]);
      return res.status(502).json({ error: "Falha ao criar preferência no Mercado Pago.", details: mpData });
    }

    await pool.query("UPDATE payment_orders SET mp_preference_id = $1 WHERE id = $2", [
      mpData.id || null,
      orderId
    ]);

    res.json({
      ok: true,
      orderId,
      init_point: mpData.init_point,
      sandbox_init_point: mpData.sandbox_init_point
    });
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
    const topic = String(
      (req.query && (req.query.type || req.query.topic)) || (req.body && req.body.type) || ""
    );

    if (!paymentId || (topic && topic !== "payment")) {
      return res.status(200).json({ received: true, ignored: true });
    }
    if (!MP_ACCESS_TOKEN) {
      return res.status(503).json({ error: "MP_ACCESS_TOKEN ausente." });
    }

    const mpResp = await fetch(
      `https://api.mercadopago.com/v1/payments/${encodeURIComponent(paymentId)}`,
      {
        headers: { Authorization: `Bearer ${MP_ACCESS_TOKEN}` }
      }
    );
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

// =========================================================================
// INICIALIZAÇÃO AUTOMÁTICA DAS TABELAS
// =========================================================================
async function ensureExtraTables() {
  try {
    await pool.query(`
      ALTER TABLE pilot_accounts ADD COLUMN IF NOT EXISTS status TEXT DEFAULT 'active';
      ALTER TABLE pilot_accounts ADD COLUMN IF NOT EXISTS suspended_until TIMESTAMPTZ;
      ALTER TABLE pilot_accounts ADD COLUMN IF NOT EXISTS ban_reversed BOOLEAN DEFAULT FALSE;
      ALTER TABLE pilot_accounts ADD COLUMN IF NOT EXISTS last_reason TEXT;
      ALTER TABLE pilot_accounts ADD COLUMN IF NOT EXISTS email_verified BOOLEAN DEFAULT FALSE;
      ALTER TABLE pilot_accounts ADD COLUMN IF NOT EXISTS email_verify_token TEXT;
      ALTER TABLE pilot_accounts ADD COLUMN IF NOT EXISTS email_verify_expires TIMESTAMPTZ;
      ALTER TABLE pilot_accounts ADD COLUMN IF NOT EXISTS recovery_serial_hash TEXT;
      ALTER TABLE pilot_accounts ADD COLUMN IF NOT EXISTS recovery_serial_enc TEXT;
      ALTER TABLE pilot_accounts ADD COLUMN IF NOT EXISTS recovery_serial_created_at TIMESTAMPTZ;
      ALTER TABLE pilot_accounts ADD COLUMN IF NOT EXISTS password_reset_token_hash TEXT;
      ALTER TABLE pilot_accounts ADD COLUMN IF NOT EXISTS password_reset_expires TIMESTAMPTZ;

      CREATE TABLE IF NOT EXISTS used_usernames (
        username_norm TEXT PRIMARY KEY,
        released_at TIMESTAMPTZ DEFAULT NOW()
      );
      CREATE TABLE IF NOT EXISTS player_moderation_logs (
        id SERIAL PRIMARY KEY,
        username TEXT,
        action TEXT,
        reason TEXT,
        suspended_until TIMESTAMPTZ,
        actor TEXT,
        created_at TIMESTAMPTZ DEFAULT NOW()
      );
      CREATE TABLE IF NOT EXISTS court_custody_lots (
        id SERIAL PRIMARY KEY,
        owner_account TEXT DEFAULT 'Leiloeiro-da-corte',
        seized_from TEXT,
        kind TEXT,
        item_name TEXT,
        payload_json JSONB,
        reason TEXT,
        auction_only BOOLEAN DEFAULT TRUE,
        status TEXT DEFAULT 'custodia',
        created_at TIMESTAMPTZ DEFAULT NOW()
      );
      CREATE TABLE IF NOT EXISTS inventory_instances (
        item_uid TEXT PRIMARY KEY,
        owner_username VARCHAR(80) NOT NULL,
        item_type VARCHAR(30) NOT NULL,
        template_id VARCHAR(80) NOT NULL,
        display_name VARCHAR(120) NOT NULL,
        modifications_json JSONB NOT NULL DEFAULT '{}'::jsonb,
        status VARCHAR(20) NOT NULL DEFAULT 'hangar',
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      CREATE TABLE IF NOT EXISTS transaction_ledger (
        id BIGSERIAL PRIMARY KEY,
        tx_type VARCHAR(30) NOT NULL DEFAULT 'market_sale',
        item_uid TEXT,
        seller_username VARCHAR(80) NOT NULL,
        buyer_username VARCHAR(80) NOT NULL,
        currency VARCHAR(20) NOT NULL DEFAULT 'credits',
        amount NUMERIC(18,2) NOT NULL DEFAULT 0,
        snapshot_json JSONB NOT NULL DEFAULT '{}'::jsonb,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      CREATE TABLE IF NOT EXISTS market_listings (
        id TEXT PRIMARY KEY,
        item_uid TEXT,
        seller_username VARCHAR(80) NOT NULL,
        kind VARCHAR(20) NOT NULL,
        template_id VARCHAR(80) NOT NULL,
        name VARCHAR(120) NOT NULL,
        mods_json JSONB NOT NULL DEFAULT '{}'::jsonb,
        listing_type VARCHAR(15) NOT NULL DEFAULT 'fixed',
        price NUMERIC(18,2) NOT NULL,
        highest_bid NUMERIC(18,2) NOT NULL DEFAULT 0,
        highest_bidder VARCHAR(80),
        status VARCHAR(20) NOT NULL DEFAULT 'active',
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      CREATE TABLE IF NOT EXISTS auth_sessions (
        id BIGSERIAL PRIMARY KEY,
        username VARCHAR(80) NOT NULL,
        event_type VARCHAR(20) NOT NULL,
        ip_address VARCHAR(64),
        user_agent TEXT,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      CREATE TABLE IF NOT EXISTS player_audit_logs (
        id BIGSERIAL PRIMARY KEY,
        username VARCHAR(80) NOT NULL,
        action_type VARCHAR(40) NOT NULL,
        delta_credits NUMERIC(18,2) NOT NULL DEFAULT 0,
        delta_purple NUMERIC(18,2) NOT NULL DEFAULT 0,
        delta_blue NUMERIC(18,2) NOT NULL DEFAULT 0,
        delta_scrap NUMERIC(18,2) NOT NULL DEFAULT 0,
        balance_after_json JSONB NOT NULL DEFAULT '{}'::jsonb,
        details_json JSONB NOT NULL DEFAULT '{}'::jsonb,
        ip_address VARCHAR(64),
        user_agent TEXT,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      CREATE TABLE IF NOT EXISTS clans (
        id TEXT PRIMARY KEY,
        name VARCHAR(100) UNIQUE NOT NULL,
        faction VARCHAR(20) NOT NULL,
        level INT NOT NULL DEFAULT 1,
        vault_credits NUMERIC(18,2) NOT NULL DEFAULT 0,
        vault_purple NUMERIC(18,2) NOT NULL DEFAULT 0,
        vault_blue NUMERIC(18,2) NOT NULL DEFAULT 0,
        join_fee NUMERIC(18,2) NOT NULL DEFAULT 0,
        min_level INT NOT NULL DEFAULT 10,
        min_power INT NOT NULL DEFAULT 0,
        leader VARCHAR(80) NOT NULL,
        members_json JSONB NOT NULL DEFAULT '[]'::jsonb,
        war_enabled_json JSONB NOT NULL DEFAULT '[]'::jsonb,
        active_war_json JSONB,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      CREATE TABLE IF NOT EXISTS arena_duels (
        id BIGSERIAL PRIMARY KEY,
        attacker_username VARCHAR(80) NOT NULL,
        defender_username VARCHAR(80) NOT NULL,
        outcome VARCHAR(20) NOT NULL DEFAULT 'loss',
        dmg_dealt INT NOT NULL DEFAULT 0,
        dmg_taken INT NOT NULL DEFAULT 0,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      CREATE INDEX IF NOT EXISTS idx_arena_duels_defender_ts
        ON arena_duels (LOWER(defender_username), created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_arena_duels_pair_ts
        ON arena_duels (LOWER(attacker_username), LOWER(defender_username), created_at DESC);
      CREATE TABLE IF NOT EXISTS player_mail (
        id TEXT PRIMARY KEY,
        sender_username VARCHAR(80) NOT NULL,
        recipient_username VARCHAR(80) NOT NULL,
        folder VARCHAR(20) NOT NULL DEFAULT 'inbox',
        category VARCHAR(20) NOT NULL DEFAULT 'PILOTO',
        subject VARCHAR(120) NOT NULL,
        body TEXT NOT NULL,
        is_read BOOLEAN NOT NULL DEFAULT FALSE,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      CREATE INDEX IF NOT EXISTS idx_player_mail_recipient
        ON player_mail (LOWER(recipient_username), created_at DESC);
    `);
    console.log("[DB] Tabelas e colunas do Mech-god verificadas/criadas com sucesso.");
  } catch (err) {
    console.error("[DB] Erro ao criar tabelas extras:", err.message);
  }
}

// =========================================================================
// ARENA — ELEGIBILIDADE (24H PAR / 1H PASSIVA) & REGISTRO DE DUELOS
// =========================================================================
app.get("/api/arena/eligibility/:username", authMiddleware, async (req, res) => {
  try {
    const target = String(req.params.username || "").trim();
    const attacker = String(req.auth?.username || req.query.attacker || "").trim();
    if (!target) {
      return res.status(400).json({ eligible: false, reason: "Alvo inválido." });
    }

    if (attacker) {
      const pairRes = await pool.query(
        `SELECT created_at
           FROM arena_duels
          WHERE LOWER(attacker_username) = LOWER($1)
            AND LOWER(defender_username) = LOWER($2)
            AND created_at > NOW() - INTERVAL '24 hours'
          ORDER BY created_at DESC
          LIMIT 1`,
        [attacker, target]
      );
      if (pairRes.rows.length > 0) {
        const lastMs = new Date(pairRes.rows[0].created_at).getTime();
        const remMin = Math.max(1, Math.ceil((24 * 3600 * 1000 - (Date.now() - lastMs)) / 60000));
        return res.json({
          eligible: false,
          code: "PAIR_COOLDOWN_24H",
          reason: `Limite de 24h atingido contra ${target}. Restam ~${remMin} min.`
        });
      }
    }

    const passiveRes = await pool.query(
      `SELECT created_at
         FROM arena_duels
        WHERE (LOWER(defender_username) = LOWER($1) OR LOWER(attacker_username) = LOWER($1))
          AND created_at > NOW() - INTERVAL '1 hour'
        ORDER BY created_at DESC
        LIMIT 1`,
      [target]
    );
    if (passiveRes.rows.length > 0) {
      return res.json({
        eligible: false,
        code: "PASSIVE_COOLDOWN_1H",
        reason: "Esse jogador já sofreu ataque na última hora e não pode ser atacado por enquanto."
      });
    }

    return res.json({ eligible: true });
  } catch (err) {
    console.error("[GET /api/arena/eligibility]", err);
    return res.status(500).json({ eligible: false, reason: "Erro interno ao verificar elegibilidade." });
  }
});

app.post("/api/arena/record-duel", authMiddleware, async (req, res) => {
  try {
    const attacker = String(req.auth?.username || req.body?.attacker || "").trim();
    const defender = String(req.body?.defender || "").trim();
    const outcome = String(req.body?.outcome || "loss").slice(0, 20);
    const dmgDealt = Number(req.body?.dmgDealt || 0);
    const dmgTaken = Number(req.body?.dmgTaken || 0);
    if (!attacker || !defender) {
      return res.status(400).json({ ok: false, error: "Atacante e defensor são obrigatórios." });
    }

    await pool.query(
      `INSERT INTO arena_duels (attacker_username, defender_username, outcome, dmg_dealt, dmg_taken)
       VALUES ($1, $2, $3, $4, $5)`,
      [attacker, defender, outcome, dmgDealt, dmgTaken]
    );

    const mailId = `def_${Date.now()}_${crypto.randomBytes(3).toString("hex")}`;
    const subject = `Defesa na Arena vs ${attacker}`;
    const body = `Você foi atacado por **${attacker}**.\nResultado para o atacante: ${outcome.toUpperCase()} | Dano causado: ${dmgDealt} | Dano sofrido: ${dmgTaken}.`;

    await pool.query(
      `INSERT INTO player_mail (id, sender_username, recipient_username, folder, category, subject, body, is_read)
       VALUES ($1, 'ARENA', $2, 'combat', 'DEFESA', $3, $4, FALSE)`,
      [mailId, defender, subject, body]
    );

    return res.json({ ok: true });
  } catch (err) {
    console.error("[POST /api/arena/record-duel]", err);
    return res.status(500).json({ ok: false, error: "Falha ao registrar duelo." });
  }
});

// =========================================================================
// CAIXA DE MENSAGENS (PRIVADAS & AVISOS MECH-GOD)
// =========================================================================
app.post("/api/mail/send", authMiddleware, async (req, res) => {
  try {
    const from = String(req.auth?.username || req.body?.from || "").trim();
    const to = String(req.body?.to || "").trim();
    const subject = String(req.body?.subject || "Sem assunto").trim().slice(0, 120);
    const body = String(req.body?.body || "").trim().slice(0, 1200);
    const broadcastMechGod = Boolean(req.body?.broadcastMechGod);

    if (!from || !to || !body) {
      return res.status(400).json({ ok: false, error: "Campos obrigatórios ausentes." });
    }

    const baseId = `mail_${Date.now()}_${crypto.randomBytes(3).toString("hex")}`;
    await pool.query(
      `INSERT INTO player_mail (id, sender_username, recipient_username, folder, category, subject, body, is_read)
       VALUES ($1, $2, $3, 'sent', $4, $5, $6, TRUE)`,
      [baseId + "_s", from, to, broadcastMechGod ? "MECH-GOD" : "PILOTO", subject, body]
    );

    if (broadcastMechGod) {
      await pool.query(
        `INSERT INTO player_mail (id, sender_username, recipient_username, folder, category, subject, body, is_read)
         VALUES ($1, 'MECH-GOD', 'TODOS', 'mechgod', 'MECH-GOD', $2, $3, FALSE)`,
        [baseId + "_all", subject, body]
      );
    } else {
      await pool.query(
        `INSERT INTO player_mail (id, sender_username, recipient_username, folder, category, subject, body, is_read)
         VALUES ($1, $2, $3, 'inbox', 'PILOTO', $4, $5, FALSE)`,
        [baseId + "_r", from, to, subject, body]
      );
    }

    return res.json({ ok: true, id: baseId });
  } catch (err) {
    console.error("[POST /api/mail/send]", err);
    return res.status(500).json({ ok: false, error: "Erro ao enviar mensagem." });
  }
});

app.get("/api/mail/inbox", authMiddleware, async (req, res) => {
  try {
    const username = String(req.auth?.username || req.query?.username || "").trim();
    if (!username) return res.status(400).json({ ok: false, error: "Usuário inválido." });

    const { rows } = await pool.query(
      `SELECT id, sender_username AS "from", recipient_username AS "to",
              folder, category, subject, body, is_read AS read, created_at AS "createdAt"
         FROM player_mail
        WHERE LOWER(recipient_username) = LOWER($1)
           OR recipient_username = 'TODOS'
           OR (LOWER(sender_username) = LOWER($1) AND folder = 'sent')
        ORDER BY created_at DESC
        LIMIT 100`,
      [username]
    );

    return res.json({ ok: true, messages: rows });
  } catch (err) {
    console.error("[GET /api/mail/inbox]", err);
    return res.status(500).json({ ok: false, error: "Erro ao carregar mensagens." });
  }
});

// =========================================================================
// LIVRO PÚBLICO DE TRANSAÇÕES (AUDITORIA)
// =========================================================================
app.get("/api/ledger", async (req, res) => {
  try {
    const r = await pool.query("SELECT * FROM transaction_ledger ORDER BY id DESC LIMIT 100");
    res.json({ ok: true, ledger: r.rows });
  } catch (err) {
    res.status(500).json({ error: "Erro ao consultar livro de transações." });
  }
});

// =========================================================================
// MERCADO MUNDIAL & LEILÃO
// =========================================================================
app.get("/api/market/listings", async (req, res) => {
  try {
    const r = await pool.query(
      "SELECT * FROM market_listings WHERE status = 'active' ORDER BY created_at DESC LIMIT 200"
    );
    res.json({ ok: true, listings: r.rows });
  } catch (err) {
    res.status(500).json({ error: "Erro ao listar anúncios." });
  }
});

app.post("/api/market/listings", async (req, res) => {
  const { id, itemUid, seller, kind, templateId, name, mods, listingType, price } = req.body || {};
  if (!seller || !kind || !templateId || !name || !Number(price)) {
    return res.status(400).json({ error: "Dados do anúncio incompletos." });
  }
  const safeType = listingType || "fixed";
  if (isReservedOrSimilarCourtName(seller) && safeType !== "auction") {
    return res.status(400).json({ error: "Lotes da Corte (Leiloeiro-da-corte) só podem ser anunciados em leilão." });
  }
  try {
    const listingId = id || "lst_" + Date.now();
    await pool.query(
      `INSERT INTO market_listings (id, item_uid, seller_username, kind, template_id, name, mods_json, listing_type, price, status)
       VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8, $9, 'active')`,
      [listingId, itemUid || null, seller, kind, templateId, name, JSON.stringify(mods || {}), safeType, Number(price)]
    );
    res.status(201).json({ ok: true, id: listingId });
  } catch (err) {
    console.error("[POST /api/market/listings] Erro:", err);
    res.status(500).json({ error: "Erro ao criar anúncio." });
  }
});

app.post("/api/market/listings/:id/bid", async (req, res) => {
  const { bidder, amount } = req.body || {};
  const bidVal = Number(amount);
  if (!bidder || !bidVal) return res.status(400).json({ error: "Informe licitante e valor." });
  try {
    const r = await pool.query(
      "SELECT * FROM market_listings WHERE id = $1 AND status = 'active'",
      [req.params.id]
    );
    if (!r.rows.length) return res.status(404).json({ error: "Anúncio não encontrado." });
    const lst = r.rows[0];
    const minBid = Math.max(Number(lst.price), Number(lst.highest_bid || 0) + 1);
    if (bidVal < minBid) return res.status(400).json({ error: `Lance mínimo: ${minBid}` });
    await pool.query(
      "UPDATE market_listings SET highest_bid = $1, highest_bidder = $2 WHERE id = $3",
      [bidVal, bidder, lst.id]
    );
    res.json({ ok: true, highestBid: bidVal, highestBidder: bidder });
  } catch (err) {
    res.status(500).json({ error: "Erro ao registrar lance." });
  }
});

app.post("/api/market/listings/:id/buy", async (req, res) => {
  const { buyer } = req.body || {};
  if (!buyer) return res.status(400).json({ error: "Informe o comprador." });
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const r = await client.query("SELECT * FROM market_listings WHERE id = $1 FOR UPDATE", [req.params.id]);
    if (!r.rows.length || r.rows[0].status !== "active") {
      await client.query("ROLLBACK");
      return res.status(404).json({ error: "Anúncio indisponível." });
    }
    const lst = r.rows[0];
    await client.query("UPDATE market_listings SET status = 'sold' WHERE id = $1", [lst.id]);
    await client.query(
      `INSERT INTO transaction_ledger (tx_type, item_uid, seller_username, buyer_username, currency, amount, snapshot_json)
       VALUES ('market_sale', $1, $2, $3, 'credits', $4, $5::jsonb)`,
      [
        lst.item_uid || lst.template_id,
        lst.seller_username,
        buyer,
        Number(lst.price),
        JSON.stringify({ name: lst.name, kind: lst.kind, mods: lst.mods_json })
      ]
    );
    await client.query("COMMIT");
    res.json({ ok: true, listing: lst });
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    res.status(500).json({ error: "Erro ao finalizar compra." });
  } finally {
    client.release();
  }
});

// =========================================================================
// CLÃS, COFRE, EVOLUÇÃO & GUERRA ENTRE FACÇÕES
// =========================================================================
app.get("/api/clans", async (req, res) => {
  try {
    const r = await pool.query("SELECT * FROM clans ORDER BY level DESC, name ASC");
    res.json({ ok: true, clans: r.rows });
  } catch (err) {
    res.status(500).json({ error: "Erro ao listar clãs." });
  }
});

app.post("/api/clans", async (req, res) => {
  const { name, faction, leader, joinFee, minLevel, minPower } = req.body || {};
  if (!name || !faction || !leader) return res.status(400).json({ error: "Informe name, faction e leader." });
  try {
    const id = "clan_" + Date.now();
    await pool.query(
      `INSERT INTO clans (id, name, faction, leader, join_fee, min_level, min_power, members_json, war_enabled_json)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, $8::jsonb)`,
      [id, name.trim(), faction, leader, Number(joinFee || 0), Number(minLevel || 10), Number(minPower || 0), JSON.stringify([leader])]
    );
    res.status(201).json({ ok: true, id, name: name.trim() });
  } catch (err) {
    res.status(500).json({ error: "Erro ao criar clã (nome pode já existir)." });
  }
});

app.post("/api/clans/:id/donate", async (req, res) => {
  const { currency, amount } = req.body || {};
  const val = Math.max(0, Number(amount || 0));
  if (!val) return res.status(400).json({ error: "Valor inválido." });
  const col = currency === "purple" ? "vault_purple" : currency === "blue" ? "vault_blue" : "vault_credits";
  try {
    await pool.query(`UPDATE clans SET ${col} = ${col} + $1 WHERE id = $2`, [val, req.params.id]);
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ error: "Erro ao registrar doação." });
  }
});

app.post("/api/clans/:id/evolve", async (req, res) => {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const r = await client.query("SELECT * FROM clans WHERE id = $1 FOR UPDATE", [req.params.id]);
    if (!r.rows.length) {
      await client.query("ROLLBACK");
      return res.status(404).json({ error: "Clã não encontrado." });
    }
    const clan = r.rows[0];
    const cost = Number(clan.level) * 5000;
    if (Number(clan.vault_credits) < cost) {
      await client.query("ROLLBACK");
      return res.status(400).json({ error: `Cofre precisa de ${cost} créditos.` });
    }
    const nextLvl = Number(clan.level) + 1;
    await client.query(
      "UPDATE clans SET level = $1, vault_credits = vault_credits - $2 WHERE id = $3",
      [nextLvl, cost, clan.id]
    );
    await client.query("COMMIT");
    res.json({ ok: true, level: nextLvl, maxMembers: 10 + (nextLvl - 1) * 5 });
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    res.status(500).json({ error: "Erro ao evoluir clã." });
  } finally {
    client.release();
  }
});

app.post("/api/clans/:id/war/declare", async (req, res) => {
  const { targetClanId, mode, limit, betCredits } = req.body || {};
  const bet = Math.max(0, Number(betCredits || 0));
  const safeLimit =
    mode === "days"
      ? Math.max(2, Math.min(7, Number(limit || 2)))
      : Math.max(100, Math.min(1000, Number(limit || 100)));

  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const myRes = await client.query("SELECT * FROM clans WHERE id = $1 FOR UPDATE", [req.params.id]);
    const tgRes = await client.query("SELECT * FROM clans WHERE id = $1 FOR UPDATE", [targetClanId]);
    if (!myRes.rows.length || !tgRes.rows.length) {
      await client.query("ROLLBACK");
      return res.status(404).json({ error: "Clã não encontrado." });
    }
    const myClan = myRes.rows[0];
    const tgClan = tgRes.rows[0];
    if (myClan.faction === tgClan.faction) {
      await client.query("ROLLBACK");
      return res.status(400).json({ error: "Só é possível declarar guerra contra facções contrárias." });
    }
    if (myClan.active_war_json || tgClan.active_war_json) {
      await client.query("ROLLBACK");
      return res.status(400).json({ error: "Um dos clãs já está em guerra." });
    }
    if (Number(myClan.vault_credits) < bet) {
      await client.query("ROLLBACK");
      return res.status(400).json({ error: "Créditos insuficientes no cofre do clã para o escrow." });
    }
    const warBase = {
      mode: mode || "days",
      limit: safeLimit,
      betCredits: bet,
      wins: 0,
      dmg: 0,
      opponentWins: 0,
      opponentDmg: 0,
      startedAt: Date.now()
    };
    await client.query(
      "UPDATE clans SET vault_credits = vault_credits - $1, active_war_json = $2::jsonb WHERE id = $3",
      [bet, JSON.stringify({ ...warBase, opponent: tgClan.name }), myClan.id]
    );
    await client.query(
      "UPDATE clans SET active_war_json = $1::jsonb WHERE id = $2",
      [JSON.stringify({ ...warBase, opponent: myClan.name }), tgClan.id]
    );
    await client.query("COMMIT");
    res.json({ ok: true, war: warBase });
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    res.status(500).json({ error: "Erro ao declarar guerra." });
  } finally {
    client.release();
  }
});

// =========================================================================
// AUDITORIA, SESSÕES DE LOGIN E ANTI-ABUSO
// =========================================================================
async function logAuthEvent(username, eventType, req) {
  try {
    await pool.query(
      `INSERT INTO auth_sessions (username, event_type, ip_address, user_agent)
       VALUES ($1, $2, $3, $4)`,
      [
        String(username || "unknown").slice(0, 80),
        String(eventType || "unknown").slice(0, 20),
        getClientIp(req),
        String(req.headers["user-agent"] || "").slice(0, 500)
      ]
    );
  } catch (err) {
    console.error("[Audit] Erro em logAuthEvent:", err.message);
  }
}

async function logAuditEvent({
  username,
  actionType,
  deltaCredits = 0,
  deltaPurple = 0,
  deltaBlue = 0,
  deltaScrap = 0,
  balanceAfter = {},
  details = {},
  req
}) {
  try {
    await pool.query(
      `INSERT INTO player_audit_logs
         (username, action_type, delta_credits, delta_purple, delta_blue, delta_scrap, balance_after_json, details_json, ip_address, user_agent)
       VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8::jsonb, $9, $10)`,
      [
        String(username || "unknown").slice(0, 80),
        String(actionType || "unknown").slice(0, 40),
        Number(deltaCredits || 0),
        Number(deltaPurple || 0),
        Number(deltaBlue || 0),
        Number(deltaScrap || 0),
        JSON.stringify(balanceAfter || {}),
        JSON.stringify(details || {}),
        req ? getClientIp(req) : "system",
        req ? String(req.headers["user-agent"] || "").slice(0, 500) : "system"
      ]
    );
  } catch (err) {
    console.error("[Audit] Erro em logAuditEvent:", err.message);
  }
}

app.post("/api/audit/log", async (req, res) => {
  const { username, actionType, deltaCredits, deltaPurple, deltaBlue, deltaScrap, balanceAfter, details } = req.body || {};
  const cleanUser = String(username || "").trim();
  if (!cleanUser || !actionType) {
    return res.status(400).json({ error: "Informe username e actionType." });
  }
  const header = req.headers.authorization || "";
  const token = header.startsWith("Bearer ") ? header.slice(7).trim() : "";
  if (token) {
    try {
      const decoded = jwt.verify(token, JWT_SECRET);
      if (decoded.username && decoded.username.toLowerCase() !== cleanUser.toLowerCase()) {
        return res.status(403).json({ error: "Token não pertence a este piloto." });
      }
    } catch (_) {
      return res.status(401).json({ error: "Token inválido." });
    }
  }
  await logAuditEvent({
    username: cleanUser,
    actionType,
    deltaCredits,
    deltaPurple,
    deltaBlue,
    deltaScrap,
    balanceAfter,
    details,
    req
  });
  res.json({ ok: true });
});

app.get("/api/admin/audit", requireAdmin, async (req, res) => {
  const { username, action, limit } = req.query || {};
  const maxRows = Math.max(1, Math.min(500, Number(limit || 100)));
  try {
    const conds = [];
    const params = [];
    if (username) {
      params.push(String(username).trim());
      conds.push(`LOWER(username) = LOWER($${params.length})`);
    }
    if (action) {
      params.push(String(action).trim());
      conds.push(`action_type = $${params.length}`);
    }
    const whereClause = conds.length ? "WHERE " + conds.join(" AND ") : "";
    params.push(maxRows);
    const logsRes = await pool.query(
      `SELECT * FROM player_audit_logs ${whereClause} ORDER BY id DESC LIMIT $${params.length}`,
      params
    );
    const sessionsRes = await pool.query(
      `SELECT * FROM auth_sessions ${username ? "WHERE LOWER(username) = LOWER($1)" : ""} ORDER BY id DESC LIMIT 50`,
      username ? [String(username).trim()] : []
    );
    res.json({ ok: true, auditLogs: logsRes.rows, authSessions: sessionsRes.rows });
  } catch (err) {
    console.error("[GET /api/admin/audit] Erro:", err);
    res.status(500).json({ error: "Erro ao consultar auditoria." });
  }
});

// =========================================================================
// MECH-GOD (RH, MODERAÇÃO, EXCLUSÃO DEFINITIVA E CUSTÓDIA DA CORTE)
// =========================================================================
app.get("/api/admin/players", requireAdmin, async (req, res) => {
  try {
    const { rows } = await pool.query(
      `SELECT username, email, created_at, status, suspended_until, ban_reversed, last_reason, email_verified
       FROM pilot_accounts
       ORDER BY created_at DESC
       LIMIT 300`
    );
    const custodyRes = await pool.query(
      `SELECT id, owner_account, seized_from, kind, item_name AS name, reason, auction_only, status, created_at
       FROM court_custody_lots
       ORDER BY created_at DESC
       LIMIT 200`
    );
    res.json({ ok: true, players: rows, custodyLots: custodyRes.rows });
  } catch (err) {
    console.error("[GET /api/admin/players] Erro:", err);
    res.status(500).json({ error: "Erro ao listar pilotos." });
  }
});

app.post("/api/admin/players/:username/moderate", requireAdmin, async (req, res) => {
  const username = String(req.params.username || "").trim();
  const { action, reason, suspendHours } = req.body || {};
  if (!["active", "suspended", "banned"].includes(action)) {
    return res.status(400).json({ error: "Ação inválida." });
  }
  if (action !== "active" && !String(reason || "").trim()) {
    return res.status(400).json({ error: "Motivo obrigatório." });
  }
  const suspendedUntil =
    action === "suspended" && Number(suspendHours) > 0
      ? new Date(Date.now() + Number(suspendHours) * 3600000).toISOString()
      : null;
  const banReversed = action === "active";
  try {
    await pool.query(
      `UPDATE pilot_accounts
       SET status = $2, suspended_until = $3, ban_reversed = $4, last_reason = $5
       WHERE LOWER(username) = LOWER($1)`,
      [username, action, suspendedUntil, banReversed, String(reason || "").trim()]
    );
    await pool.query(
      `INSERT INTO player_moderation_logs (username, action, reason, suspended_until, actor)
       VALUES ($1, $2, $3, $4, 'Mech-god')`,
      [username, action, String(reason || "").trim(), suspendedUntil]
    );
    res.json({ ok: true });
  } catch (err) {
    console.error("[POST /api/admin/players/:username/moderate] Erro:", err);
    res.status(500).json({ error: "Erro ao aplicar moderação." });
  }
});

app.delete("/api/admin/players/:username", requireAdmin, async (req, res) => {
  const username = String(req.params.username || "").trim();
  const { seizureType, reason, confirmUsername } = req.body || {};
  if (confirmUsername !== username) {
    return res.status(400).json({ error: "Confirmação de nome inválida." });
  }

  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const acc = await client.query(
      `SELECT username, status, ban_reversed FROM pilot_accounts WHERE LOWER(username) = LOWER($1)`,
      [username]
    );
    if (!acc.rowCount) {
      await client.query("ROLLBACK");
      return res.status(404).json({ error: "Conta não encontrada." });
    }
    const row = acc.rows[0];
    if (row.status !== "banned" || row.ban_reversed) {
      await client.query("ROLLBACK");
      return res.status(409).json({ error: "Exclusão definitiva exige banimento ativo sem reversão." });
    }
    if (seizureType === "cheat_or_bug") {
      await client.query(
        `INSERT INTO court_custody_lots (owner_account, seized_from, kind, item_name, reason, auction_only, status)
         SELECT 'Leiloeiro-da-corte', $1, 'pilot_state', 'Espólio Confiscado', $2, TRUE, 'custodia'`,
        [username, String(reason || "Infração disciplinar")]
      );
    }
    await client.query(
      `UPDATE transaction_ledger SET seller_username = '[conta_removida]' WHERE LOWER(seller_username) = LOWER($1)`,
      [username]
    );
    await client.query(
      `UPDATE transaction_ledger SET buyer_username = '[conta_removida]' WHERE LOWER(buyer_username) = LOWER($1)`,
      [username]
    );
    await client.query(
      `INSERT INTO used_usernames (username_norm) VALUES (LOWER($1)) ON CONFLICT DO NOTHING`,
      [username]
    );
    await client.query(`DELETE FROM player_audit_logs WHERE LOWER(username) = LOWER($1)`, [username]);
    await client.query(`DELETE FROM auth_sessions WHERE LOWER(username) = LOWER($1)`, [username]);
    await client.query(`DELETE FROM pilots WHERE LOWER(username) = LOWER($1)`, [username]);
    await client.query(`DELETE FROM pilot_accounts WHERE LOWER(username) = LOWER($1)`, [username]);
    await client.query("COMMIT");
    res.json({ ok: true, seized: seizureType === "cheat_or_bug" });
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    console.error("[DELETE /api/admin/players/:username] Erro:", err);
    res.status(500).json({ error: "Erro na exclusão definitiva." });
  } finally {
    client.release();
  }
});

// =========================================================================
// SERIAL KEY DE RECUPERAÇÃO (CRIPTOGRAFADA EM AES-256-GCM + HASH BCRYPT)
// =========================================================================
function getSerialCipherKey() {
  return crypto.createHash("sha256").update(String(JWT_SECRET)).digest();
}

function encryptSerialKey(plain) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", getSerialCipherKey(), iv);
  const encrypted = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${iv.toString("hex")}:${tag.toString("hex")}:${encrypted.toString("hex")}`;
}

function decryptSerialKey(payload) {
  const [ivHex, tagHex, encHex] = String(payload || "").split(":");
  if (!ivHex || !tagHex || !encHex) return null;
  const decipher = crypto.createDecipheriv(
    "aes-256-gcm",
    getSerialCipherKey(),
    Buffer.from(ivHex, "hex")
  );
  decipher.setAuthTag(Buffer.from(tagHex, "hex"));
  const decrypted = Buffer.concat([
    decipher.update(Buffer.from(encHex, "hex")),
    decipher.final()
  ]);
  return decrypted.toString("utf8");
}

function makeFormattedSerialKey() {
  const chunk = () => crypto.randomBytes(2).toString("hex").toUpperCase();
  return `ACO-${chunk()}-${chunk()}-${chunk()}-${chunk()}`;
}

app.get("/api/auth/serial-key/status", authMiddleware, async (req, res) => {
  try {
    const r = await pool.query(
      "SELECT recovery_serial_created_at, (recovery_serial_enc IS NOT NULL) AS has_key FROM pilot_accounts WHERE username = $1",
      [req.auth.username]
    );
    if (!r.rows.length) return res.status(404).json({ error: "Conta não encontrada." });
    res.json({
      ok: true,
      hasKey: Boolean(r.rows[0].has_key),
      createdAt: r.rows[0].recovery_serial_created_at || null
    });
  } catch (err) {
    res.status(500).json({ error: "Erro ao consultar status da Serial Key." });
  }
});

app.post("/api/auth/serial-key/generate", authMiddleware, async (req, res) => {
  try {
    const plainKey = makeFormattedSerialKey();
    const hash = await bcrypt.hash(plainKey, 10);
    const enc = encryptSerialKey(plainKey);
    const r = await pool.query(
      `UPDATE pilot_accounts
       SET recovery_serial_hash = $1,
           recovery_serial_enc = $2,
           recovery_serial_created_at = NOW()
       WHERE username = $3
       RETURNING recovery_serial_created_at`,
      [hash, enc, req.auth.username]
    );
    if (!r.rows.length) return res.status(404).json({ error: "Conta não encontrada." });
    res.json({
      ok: true,
      serialKey: plainKey,
      createdAt: r.rows[0].recovery_serial_created_at
    });
  } catch (err) {
    res.status(500).json({ error: "Erro ao gerar Serial Key." });
  }
});

app.post("/api/auth/serial-key/reveal", authMiddleware, async (req, res) => {
  try {
    const r = await pool.query(
      "SELECT recovery_serial_enc, recovery_serial_created_at FROM pilot_accounts WHERE username = $1",
      [req.auth.username]
    );
    if (!r.rows.length || !r.rows[0].recovery_serial_enc) {
      return res.status(404).json({ error: "Nenhuma Serial Key gerada ainda." });
    }
    const plainKey = decryptSerialKey(r.rows[0].recovery_serial_enc);
    if (!plainKey) {
      return res.status(500).json({ error: "Falha ao descriptografar Serial Key." });
    }
    res.json({
      ok: true,
      serialKey: plainKey,
      createdAt: r.rows[0].recovery_serial_created_at
    });
  } catch (err) {
    res.status(500).json({ error: "Erro ao revelar Serial Key." });
  }
});

// =========================================================================
// RECUPERAÇÃO DE CONTA (E-MAIL / SERIAL KEY)
// =========================================================================
async function sendPasswordResetEmail(toEmail, username, resetToken) {
  if (!RESEND_API_KEY) throw new Error("RESEND_API_KEY não configurado.");
  const gameUrl = process.env.PUBLIC_GAME_URL || "https://alexandremarciniak92-commits.github.io/A-oecalor";
  const resetUrl = `${gameUrl.replace(/\/$/, "")}/?resetToken=${encodeURIComponent(resetToken)}`;

  const resp = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${RESEND_API_KEY}`
    },
    body: JSON.stringify({
      from: RESEND_FROM,
      to: [toEmail],
      subject: `Redefinição de Senha — Aço & Calor`,
      html: `
        <div style="font-family:'Segoe UI',Arial,sans-serif;background:#0b0f17;padding:28px 16px;color:#e6edf3;">
          <div style="max-width:520px;margin:0 auto;background:#121826;border:1px solid #2e3744;border-top:4px solid #f59e0b;border-radius:12px;padding:24px;">
            <h2 style="margin:0 0 12px;color:#fbbf24;">AÇO &amp; CALOR — Redefinição de Senha</h2>
            <p style="margin:0 0 14px;color:#cbd5e1;">Olá, <strong>${username}</strong>. Recebemos um pedido para redefinir a senha da sua conta.</p>
            <p style="margin:20px 0;text-align:center;">
              <a href="${resetUrl}" style="display:inline-block;background:linear-gradient(180deg,#f3be5b,#c98624);color:#0c0e11;font-weight:800;text-decoration:none;padding:12px 24px;border-radius:8px;">
                Redefinir Minha Senha
              </a>
            </p>
            <p style="font-size:12px;color:#94a3b8;">Este link expira em <strong>1 hora</strong>. Se não foi você, ignore este e-mail.</p>
          </div>
        </div>
      `
    })
  });
  if (!resp.ok) {
    const errText = await resp.text();
    throw new Error(`Falha ao enviar e-mail de redefinição: ${errText}`);
  }
}

app.post("/api/auth/forgot-password", async (req, res) => {
  try {
    const identifier = String(req.body?.identifier || "").trim().toLowerCase();
    const captchaToken = String(req.body?.captchaToken || "").trim();
    if (!identifier) return res.status(400).json({ error: "Informe seu codinome ou e-mail." });

    const captchaCheck = await verifyTurnstileToken(captchaToken, getClientIp(req));
    if (!captchaCheck.ok) return res.status(400).json({ error: "Verificação anti-robô inválida." });

    const r = await pool.query(
      "SELECT username, email FROM pilot_accounts WHERE LOWER(username) = $1 OR LOWER(email) = $1 LIMIT 1",
      [identifier]
    );
    if (!r.rows.length || !r.rows[0].email) {
      return res.json({ ok: true, message: "Se a conta existir e tiver e-mail cadastrado, enviaremos um link de redefinição." });
    }

    const row = r.rows[0];
    const rawToken = crypto.randomBytes(24).toString("hex");
    const tokenHash = crypto.createHash("sha256").update(rawToken).digest("hex");
    await pool.query(
      "UPDATE pilot_accounts SET password_reset_token_hash = $1, password_reset_expires = NOW() + INTERVAL '1 hour' WHERE username = $2",
      [tokenHash, row.username]
    );
    await sendPasswordResetEmail(row.email, row.username, rawToken);
    res.json({ ok: true, message: "Link de redefinição enviado! Verifique sua caixa de entrada (e spam)." });
  } catch (err) {
    console.error("[forgot-password]", err);
    res.status(500).json({ error: "Erro ao solicitar redefinição de senha." });
  }
});

app.post("/api/auth/reset-password", async (req, res) => {
  try {
    const token = String(req.body?.token || "").trim();
    const newPassword = String(req.body?.newPassword || "").trim();
    if (!token || newPassword.length < 4) {
      return res.status(400).json({ error: "Token inválido ou senha com menos de 4 caracteres." });
    }
    const tokenHash = crypto.createHash("sha256").update(token).digest("hex");
    const r = await pool.query(
      `SELECT username FROM pilot_accounts
       WHERE password_reset_token_hash = $1
         AND password_reset_expires > NOW()
       LIMIT 1`,
      [tokenHash]
    );
    if (!r.rows.length) {
      return res.status(400).json({ error: "Link expirado ou inválido. Solicite um novo." });
    }
    const passHash = await bcrypt.hash(newPassword, 10);
    await pool.query(
      `UPDATE pilot_accounts
       SET password_hash = $1,
           password_reset_token_hash = NULL,
           password_reset_expires = NULL
       WHERE username = $2`,
      [passHash, r.rows[0].username]
    );
    res.json({ ok: true, message: "Senha redefinida com sucesso! Já pode entrar na conta." });
  } catch (err) {
    console.error("[reset-password]", err);
    res.status(500).json({ error: "Erro ao redefinir senha." });
  }
});

app.post("/api/auth/recover-with-serial", async (req, res) => {
  try {
    const username = String(req.body?.username || "").trim();
    const serialKey = String(req.body?.serialKey || "").trim().toUpperCase();
    const newPassword = String(req.body?.newPassword || "").trim();
    const captchaToken = String(req.body?.captchaToken || "").trim();

    if (!username || !serialKey || newPassword.length < 4) {
      return res.status(400).json({ error: "Preencha codinome, Serial Key e nova senha (mín. 4 caracteres)." });
    }
    const captchaCheck = await verifyTurnstileToken(captchaToken, getClientIp(req));
    if (!captchaCheck.ok) return res.status(400).json({ error: "Verificação anti-robô inválida." });

    const r = await pool.query(
      "SELECT username, recovery_serial_hash FROM pilot_accounts WHERE LOWER(username) = LOWER($1) LIMIT 1",
      [username]
    );
    if (!r.rows.length || !r.rows[0].recovery_serial_hash) {
      return res.status(400).json({ error: "Codinome ou Serial Key inválidos." });
    }
    const match = await bcrypt.compare(serialKey, r.rows[0].recovery_serial_hash);
    if (!match) {
      return res.status(400).json({ error: "Codinome ou Serial Key inválidos." });
    }

    const passHash = await bcrypt.hash(newPassword, 10);
    await pool.query(
      "UPDATE pilot_accounts SET password_hash = $1 WHERE username = $2",
      [passHash, r.rows[0].username]
    );
    res.json({ ok: true, message: "Conta recuperada! Sua nova senha já está ativa." });
  } catch (err) {
    console.error("[recover-with-serial]", err);
    res.status(500).json({ error: "Erro ao recuperar conta com Serial Key." });
  }
});

const port = process.env.PORT || 3001;
app.listen(port, () => {
  console.log(`[Servidor Aço & Calor] Rodando na porta ${port}`);
  ensureExtraTables();
});