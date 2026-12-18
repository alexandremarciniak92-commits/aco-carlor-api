require("dotenv").config();
const express = require("express");
const cors = require("cors");
const { Pool } = require("pg");

const app = express();
app.use(cors());
app.use(express.json({ limit: "2mb" }));

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: process.env.DATABASE_URL && process.env.DATABASE_URL.includes("localhost")
    ? false
    : { rejectUnauthorized: false }
});

app.get("/api/health", async (req, res) => {
  try {
    await pool.query("SELECT 1");
    res.json({ ok: true, service: "aco-e-calor-api" });
  } catch (err) {
    console.error("[/api/health] Erro:", err);
    res.status(500).json({ error: "Falha ao conectar ao PostgreSQL." });
  }
});

app.get("/api/pilot/:username", async (req, res) => {
  try {
    const r = await pool.query(
      "SELECT state_json, updated_at FROM pilots WHERE username = $1",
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

app.post("/api/pilot/sync", async (req, res) => {
  const { username, state } = req.body || {};
  if (!username || !state) {
    return res.status(400).json({ error: "Informe username e state." });
  }
  try {
    await pool.query(
      `INSERT INTO pilots (username, state_json, updated_at)
       VALUES ($1, $2::jsonb, NOW())
       ON CONFLICT (username)
       DO UPDATE SET state_json = EXCLUDED.state_json, updated_at = NOW()`,
      [username, JSON.stringify(state)]
    );
    res.json({ ok: true, username });
  } catch (err) {
    console.error("[POST /api/pilot/sync] Erro:", err);
    res.status(500).json({ error: "Erro ao salvar estado do piloto." });
  }
});

app.post("/api/payments/mercadopago/checkout", async (req, res) => {
  const { username, amount, chestName, priceBrl } = req.body || {};
  if (!username || !amount) {
    return res.status(400).json({ error: "Dados de pedido incompletos." });
  }
  try {
    const order = await pool.query(
      `INSERT INTO payment_orders (username, chest_name, amount_blue, price_brl, status)
       VALUES ($1, $2, $3, $4, 'created')
       RETURNING id`,
      [username, chestName || "Baú Pulsarium Blue", Number(amount), priceBrl || "R$ 0,00"]
    );
    res.json({ ok: true, orderId: order.rows[0].id, init_point: null });
  } catch (err) {
    console.error("[POST /api/payments/mercadopago/checkout] Erro:", err);
    res.status(500).json({ error: "Erro ao criar pedido." });
  }
});

const port = process.env.PORT || 3001;
app.listen(port, () => {
  console.log(`[Servidor Aço & Calor] Rodando na porta ${port}`);
});
