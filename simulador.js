/**
 * Simulador Determinístico de Combate — Aço & Calor 4.0 (DDG 4.0)
 * Suporta posturas (agressiva, precisao, defensiva, equilibrada), calor, energia,
 * bloqueio fixo (chapa/escudo), blindagem laser (60%) e limite de 20 rodadas.
 */

const POSTURA = {
  agressiva: { dano: 1.1, acerto: 0, defesa: 1.1 },
  equilibrada: { dano: 1.0, acerto: 0, defesa: 1.0 },
  defensiva: { dano: 0.9, acerto: 0, defesa: 0.9 },
  precisao: { dano: 0.96, acerto: 5, defesa: 1.0 }
};

const VENCE = {
  agressiva: "precisao",
  precisao: "defensiva",
  defensiva: "agressiva"
};

function mulberry32(seed) {
  let a = (Number(seed) >>> 0) || 12345;
  return function rand() {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function simulateDuel(mechA, mechB, seed = 12345) {
  const rand = mulberry32(seed);
  const turns = [];

  const mk = (m, id) => {
    const src = m || {};
    const postura = POSTURA[src.postura] ? src.postura : "equilibrada";
    const hp = Math.max(1, Number(src.hp || 300));
    const energia = Math.max(0, Number(src.energia || 100));
    return {
      id,
      postura,
      p: POSTURA[postura],
      hp,
      hpNow: hp,
      blindagem: Math.max(0, Number(src.blindagem || 0)),
      chapa: Math.max(0, Number(src.chapa || 0)),
      escudo: Math.max(0, Number(src.escudo || 0)),
      calorMax: Math.max(10, Number(src.calorMax || 100)),
      dissipacao: Math.max(0, Number(src.dissipacao || 20)),
      vel: Number(src.vel || 10),
      calor: 0,
      en: energia,
      energia,
      armas: Array.isArray(src.armas) && src.armas.length
        ? src.armas
        : [{ nome: "Canhão", tipo: "cinetico", dano: 25, energia: 10, calor: 15, precisao: 85 }]
    };
  };

  const a = mk(mechA, "a");
  const b = mk(mechB, "b");
  const order = (a.vel > b.vel || (a.vel === b.vel && rand() < 0.5)) ? [a, b] : [b, a];

  for (let rodada = 1; rodada <= 20; rodada++) {
    for (const [x, y] of [[order[0], order[1]], [order[1], order[0]]]) {
      if (x.hpNow <= 0 || y.hpNow <= 0) break;
      x.calor = Math.max(0, x.calor - x.dissipacao);
      x.en = Math.min(x.energia, x.en + Math.round(x.energia * 0.15));

      for (const w of x.armas) {
        if (y.hpNow <= 0) break;
        const tipo = w.tipo || "cinetico";
        const wCalor = Number(w.calor || 10);
        const wEnergia = Number(w.energia || 0);
        const t = { rodada, de: x.id, arma: w.nome || "Arma", tipo };

        if (x.calor + wCalor > x.calorMax) {
          turns.push({ ...t, res: "superaquecido" });
          continue;
        }
        if (x.en < wEnergia) {
          turns.push({ ...t, res: "sem_energia" });
          continue;
        }
        x.calor += wCalor;
        x.en -= wEnergia;

        const precisao = Number(w.precisao || 80);
        const chance = Math.min(95, Math.max(55, precisao + 1.5 * (x.vel - y.vel) + x.p.acerto));
        if (rand() * 100 >= chance) {
          turns.push({ ...t, res: "errou" });
          continue;
        }

        const isCrit = rand() < 0.08;
        const postureAdvantage = VENCE[x.postura] === y.postura ? 1.06 : 1.0;
        let dano = Number(w.dano || 20) * (0.9 + rand() * 0.2) * x.p.dano * y.p.defesa * postureAdvantage * (isCrit ? 1.5 : 1.0);
        const bloqueioBase = tipo === "laser" ? y.escudo : y.chapa;
        const bloqueado = Math.min(dano * 0.6, bloqueioBase);
        dano = Math.max(1, Math.round(((dano - bloqueado) * 300) / (300 + y.blindagem * (tipo === "laser" ? 0.6 : 1.0))));
        y.hpNow = Math.max(0, y.hpNow - dano);

        turns.push({
          ...t,
          res: isCrit ? "critico" : "acerto",
          dano,
          bloqueado: Math.round(bloqueado),
          hpAlvo: y.hpNow
        });
      }
      if (y.hpNow <= 0) {
        return { vencedor: x.id, rodadas: rodada, turns, log: turns };
      }
    }
  }

  const pa = a.hpNow / a.hp;
  const pb = b.hpNow / b.hp;
  const vencedor = Math.abs(pa - pb) < 1e-9 ? "empate" : (pa > pb ? "a" : "b");
  return { vencedor, rodadas: 20, turns, log: turns };
}

module.exports = { simulateDuel, POSTURA, VENCE };