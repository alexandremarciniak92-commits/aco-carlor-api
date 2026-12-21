// Patch Backend (server.js) — Mech-god, Leiloeiro-da-corte, bloqueios de nome & confirmação por e-mail
// 1) Tabelas / colunas sugeridas no PostgreSQL:
//    ALTER TABLE pilot_accounts ADD COLUMN IF NOT EXISTS status TEXT DEFAULT 'active';
//    ALTER TABLE pilot_accounts ADD COLUMN IF NOT EXISTS suspended_until TIMESTAMPTZ;
//    ALTER TABLE pilot_accounts ADD COLUMN IF NOT EXISTS ban_reversed BOOLEAN DEFAULT FALSE;
//    ALTER TABLE pilot_accounts ADD COLUMN IF NOT EXISTS last_reason TEXT;
//    ALTER TABLE pilot_accounts ADD COLUMN IF NOT EXISTS email_verified BOOLEAN DEFAULT FALSE;
//    CREATE TABLE IF NOT EXISTS used_usernames (username_norm TEXT PRIMARY KEY, released_at TIMESTAMPTZ DEFAULT NOW());
//    CREATE TABLE IF NOT EXISTS player_moderation_logs (id SERIAL PRIMARY KEY, username TEXT, action TEXT, reason TEXT, suspended_until TIMESTAMPTZ, actor TEXT, created_at TIMESTAMPTZ DEFAULT NOW());
//    CREATE TABLE IF NOT EXISTS court_custody_lots (id SERIAL PRIMARY KEY, owner_account TEXT DEFAULT 'Leiloeiro-da-corte', seized_from TEXT, kind TEXT, item_name TEXT, payload_json JSONB, reason TEXT, auction_only BOOLEAN DEFAULT TRUE, status TEXT DEFAULT 'custodia', created_at TIMESTAMPTZ DEFAULT NOW());

const RESERVED_COURT_NAMES = ["leiloeiro-da-corte", "leiloeirodacorte", "leiloeiro_da_corte", "corte-leiloeiro"];

function isReservedOrSimilarCourtName(username) {
  const norm = String(username || "").toLowerCase().replace(/[^a-z0-9]/g, "");
  return RESERVED_COURT_NAMES.some(r => norm.includes(r.replace(/[^a-z0-9]/g, "")) || norm.startsWith("leiloeirodacorte"));
}

// No cadastro (POST /api/auth/register):
// - Bloquear isReservedOrSimilarCourtName(username)
// - Bloquear username já existente em pilot_accounts OU em used_usernames (nunca reutilizável)
// - Exigir token de confirmação de e-mail (email_verified = false até clicar no link)
// - Validar captcha token no backend (hCaptcha/Turnstile) antes de criar a conta

// No login e sync:
// - Se status === 'banned' -> 403 Conta banida
// - Se status === 'suspended' e suspended_until > NOW() -> 403 Conta suspensa

// No anúncio do mercado (POST /api/market/listings):
// - Se o lote vier de court_custody_lots (auction_only === true), rejeitar listingType !== 'auction'

// GET /api/admin/players (ADMIN_SECRET)
app.get("/api/admin/players", requireAdmin, async (req, res) => {
  try {
    const { rows } = await pool.query(`SELECT username, email, created_at, status, suspended_until, ban_reversed, last_reason FROM pilot_accounts ORDER BY created_at DESC LIMIT 300`);
    res.json({ ok: true, players: rows, custodyLots: [] });
  } catch (err) {
    res.status(500).json({ error: "Erro ao listar pilotos." });
  }
});

// POST /api/admin/players/:username/moderate (ADMIN_SECRET)
app.post("/api/admin/players/:username/moderate", requireAdmin, async (req, res) => {
  const username = String(req.params.username || "").trim();
  const { action, reason, suspendHours } = req.body || {};
  if (!["active", "suspended", "banned"].includes(action)) return res.status(400).json({ error: "Ação inválida." });
  if (action !== "active" && !String(reason || "").trim()) return res.status(400).json({ error: "Motivo obrigatório." });
  const suspendedUntil = action === "suspended" && Number(suspendHours) > 0
    ? new Date(Date.now() + Number(suspendHours) * 3600000).toISOString()
    : null;
  const banReversed = action === "active" ? true : false;
  await pool.query(
    `UPDATE pilot_accounts SET status = $2, suspended_until = $3, ban_reversed = $4, last_reason = $5 WHERE LOWER(username) = LOWER($1)`,
    [username, action, suspendedUntil, banReversed, String(reason || "").trim()]
  );
  await pool.query(
    `INSERT INTO player_moderation_logs (username, action, reason, suspended_until, actor) VALUES ($1, $2, $3, $4, 'Mech-god')`,
    [username, action, String(reason || "").trim(), suspendedUntil]
  );
  res.json({ ok: true });
});

// DELETE /api/admin/players/:username (ADMIN_SECRET)
app.delete("/api/admin/players/:username", requireAdmin, async (req, res) => {
  const username = String(req.params.username || "").trim();
  const { seizureType, reason, confirmUsername } = req.body || {};
  if (confirmUsername !== username) return res.status(400).json({ error: "Confirmação de nome inválida." });

  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const acc = await client.query(`SELECT username, status, ban_reversed FROM pilot_accounts WHERE LOWER(username) = LOWER($1)`, [username]);
    if (!acc.rowCount) { await client.query("ROLLBACK"); return res.status(404).json({ error: "Conta não encontrada." }); }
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
    await client.query(`UPDATE transaction_ledger SET seller_username = '[conta_removida]' WHERE LOWER(seller_username) = LOWER($1)`, [username]);
    await client.query(`UPDATE transaction_ledger SET buyer_username = '[conta_removida]' WHERE LOWER(buyer_username) = LOWER($1)`, [username]);
    await client.query(`INSERT INTO used_usernames (username_norm) VALUES (LOWER($1)) ON CONFLICT DO NOTHING`, [username]);
    await client.query(`DELETE FROM player_audit_logs WHERE LOWER(username) = LOWER($1)`, [username]);
    await client.query(`DELETE FROM auth_sessions WHERE LOWER(username) = LOWER($1)`, [username]);
    await client.query(`DELETE FROM pilots WHERE LOWER(username) = LOWER($1)`, [username]);
    await client.query(`DELETE FROM pilot_accounts WHERE LOWER(username) = LOWER($1)`, [username]);
    await client.query("COMMIT");
    res.json({ ok: true, seized: seizureType === "cheat_or_bug" });
  } catch (err) {
    await client.query("ROLLBACK");
    res.status(500).json({ error: "Erro na exclusão definitiva." });
  } finally {
    client.release();
  }
});
