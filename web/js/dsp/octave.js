// Espectro em frações de oitava: a "forma" do som, como o ouvido percebe.
//
// A FFT tem ~5 Hz de resolução em TODA a faixa: nos graves isso é pouco
// detalhe, nos agudos é detalhe demais (milhares de pontos). Agrupar em 1/6
// de oitava dá ~60 pontos de 20 Hz a 16 kHz, com o mesmo "peso" visual que
// cada região tem no ouvido e nos EQs das mesas.
//
// Usado para achar ONDE está um excesso dentro de uma região (ex.: o grave
// da voz está sobrando em 185 Hz) e quão largo ele é (o Q do filtro).

import { powToDb } from './units.js';

export const FRACTION = 6; // 1/6 de oitava

/** Centros de 1/6 de oitava entre 20 Hz e 16 kHz (base 1 kHz, como na norma). */
export const GRID = (() => {
  const out = [];
  for (let k = Math.ceil(FRACTION * Math.log2(20 / 1000)); 1000 * 2 ** (k / FRACTION) <= 16000.5; k++) {
    out.push(1000 * 2 ** (k / FRACTION));
  }
  return out;
})();

const FLOOR_DB = -200;

/**
 * Potência média (linear) de cada faixa de 1/6 de oitava.
 * @param {Float32Array} db espectro em dB (getFloatFrequencyData)
 * @param {number} binHz
 * @returns {Float64Array} um valor por centro de GRID
 */
export function fractionalOctave(db, binHz) {
  const out = new Float64Array(GRID.length);
  const half = 2 ** (1 / (2 * FRACTION));
  GRID.forEach((fc, i) => {
    const k0 = Math.max(1, Math.ceil(fc / half / binHz));
    const k1 = Math.min(db.length - 1, Math.floor((fc * half) / binHz));
    let sum = 0;
    let n = 0;
    for (let k = k0; k <= k1; k++) {
      if (db[k] > FLOOR_DB) sum += 10 ** (db[k] / 10);
      n++;
    }
    if (!n) {
      // Faixa mais estreita que um bin (graves): usa o bin mais próximo.
      const k = Math.min(db.length - 1, Math.max(1, Math.round(fc / binHz)));
      sum = db[k] > FLOOR_DB ? 10 ** (db[k] / 10) : 0;
      n = 1;
    }
    out[i] = sum / n;
  });
  return out;
}

/**
 * Onde está o ponto mais forte de uma região, e quão largo ele é.
 *
 * Largura: medida na METADE do excesso, como as mesas definem o Q de um EQ
 * paramétrico. A "base" é uma reta entre o nível duas oitavas abaixo e duas
 * acima do pico: ela desconta a inclinação natural do espectro (a voz e os
 * instrumentos têm mais energia no grave). Ex.: uma ressonância de +12 dB é
 * medida onde ela cai para +6 dB acima dessa reta.
 * Testado contra a resposta exata de um EQ paramétrico: Q 0,7 a 2 medidos
 * com erro de até ~15%; Q 4 sai ~3,3 (limite da resolução de 1/6 de oitava).
 * Q = frequência / largura, o número que se ajusta no EQ.
 *
 * Sem ressonância clara (menos de 3 dB acima da base) ou com o máximo fora
 * da região, o excesso é "largo": sugere filtro largo (Q 0,7).
 *
 * @param {Float64Array} pow saída de fractionalOctave (ou a média dela)
 * @param {[number, number]} range região [fIni, fFim] em Hz
 * @returns {{freq:number, q:number, broad:boolean, prominenceDb:number}|null}
 */
export function locatePeak(pow, [f0, f1]) {
  // Procura até 1/6 de oitava além de cada borda: uma ressonância logo na
  // fronteira (ex.: 250 Hz) também é um pico de verdade.
  const step = 2 ** (1 / FRACTION) * 1.001;
  const idx = [];
  GRID.forEach((f, i) => {
    if (f >= f0 / step && f <= f1 * step) idx.push(i);
  });
  if (!idx.length || !idx.some((i) => pow[i] > 0)) return null;
  const broad = { freq: Math.sqrt(f0 * f1), q: 0.7, broad: true, prominenceDb: 0 };

  // Base: reta entre o nível 2 oitavas abaixo e 2 acima de um centro.
  const baseline = (c) => {
    const iL = Math.max(0, c - 2 * FRACTION);
    const iR = Math.min(GRID.length - 1, c + 2 * FRACTION);
    const bL = powToDb(pow[iL]);
    const bR = powToDb(pow[iR]);
    return { iL, iR, above: (i) => powToDb(pow[i]) - (bL + ((bR - bL) * (i - iL)) / (iR - iL)) };
  };
  const argmax = (f) => idx.reduce((best, i) => (f(i) > f(best) ? i : best), idx[0]);
  // Duas passadas: o ponto mais alto "cru" e, descontada a inclinação, o
  // pico de verdade (a inclinação desloca o máximo aparente para o grave).
  let center = argmax((i) => powToDb(pow[i]));
  let b = baseline(center);
  center = argmax(b.above);
  b = baseline(center);
  const { iL, iR, above } = b;
  // Máximo na BORDA da região: é uma inclinação, não um pico.
  if (center === idx[0] || center === idx[idx.length - 1]) return broad;
  const prominenceDb = above(center);
  if (!(prominenceDb >= 3)) return { ...broad, prominenceDb: Number.isFinite(prominenceDb) ? prominenceDb : 0 };

  // Caminha até cair para a metade do excesso.
  const target = prominenceDb / 2;
  const edge = (step) => {
    for (let i = center + step; i > iL && i < iR; i += step) {
      const v = above(i);
      if (v <= target) {
        // Interpola entre o ponto anterior e este, em escala logarítmica.
        const prev = above(i - step);
        const t = prev - v > 0 ? (prev - target) / (prev - v) : 0;
        return GRID[i - step] * (GRID[i] / GRID[i - step]) ** t;
      }
    }
    return null; // não caiu: lado aberto
  };
  const fLo = edge(-1);
  const fHi = edge(+1);
  const freq = GRID[center];
  if (fLo === null || fHi === null) return { ...broad, prominenceDb };
  const q = Math.min(4, Math.max(0.5, freq / (fHi - fLo)));
  return { freq, q, broad: false, prominenceDb };
}

/** Bandas de 1/3 de oitava dos EQs gráficos de 31 bandas (norma ISO 266). */
export const THIRD_OCTAVE = [
  20, 25, 31.5, 40, 50, 63, 80, 100, 125, 160, 200, 250, 315, 400, 500, 630, 800, 1000, 1250, 1600, 2000,
  2500, 3150, 4000, 5000, 6300, 8000, 10000, 12500, 16000, 20000,
];

/** Banda do EQ gráfico mais próxima de uma frequência (em escala de oitavas). */
export function nearestThirdOctave(f) {
  return THIRD_OCTAVE.reduce((best, b) => (Math.abs(Math.log2(b / f)) < Math.abs(Math.log2(best / f)) ? b : best));
}
