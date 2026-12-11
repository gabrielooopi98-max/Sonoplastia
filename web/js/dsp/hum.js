// Detecção de zumbido elétrico da rede (60 Hz no Brasil).
//
// Laço de terra, cabo com malha rompida ou cabo de áudio junto de cabo de
// força injetam no som a frequência da rede e seus múltiplos: 60, 120, 180,
// 240 Hz. No espectro isso aparece como picos estreitos EXATAMENTE nessas
// frequências, parados no tempo.
//
// Como não confundir com uma nota cantada ou tocada:
//   - exigimos picos em pelo menos 2 dos 4 primeiros múltiplos de 60 Hz;
//   - e pelo menos um deles ÍMPAR (60 ou 180 Hz). Uma voz com nota em 120 Hz
//     tem harmônicos em 120, 240, 360… (todos pares de 60): não passa;
//   - o padrão precisa se repetir em 80% das análises de 5 s (a nota de uma
//     voz muda; o zumbido não). Isso fica a cargo da regra (rules.js).
// Bumbo, baixo e teclado ficam de fora: têm notas legítimas perto de 60 Hz.

import { prefixSums, neighborhoodMean } from './feedback.js';

/**
 * Proeminência (dB acima da vizinhança) em cada múltiplo da rede.
 * @returns {{freq:number, prominence:number}[]}
 */
export function humAnalysis(db, binHz, opts) {
  const n = db.length;
  const ps = prefixSums(db);
  const out = [];
  for (let h = 1; h <= opts.harmonics; h++) {
    const f = opts.mainsHz * h;
    const k = Math.round(f / binHz);
    if (k < 3 || k >= n - 3) continue;
    let best = k;
    for (let j = k - 1; j <= k + 1; j++) if (db[j] > db[best]) best = j;
    const prominence = db[best] - neighborhoodMean(ps, n, best, opts);
    out.push({ freq: f, prominence: Number.isFinite(prominence) ? prominence : 0 });
  }
  return out;
}

/** Este quadro tem a "assinatura" do zumbido? */
export function isHumFrame(res, opts) {
  const hits = res.filter((r) => r.prominence >= opts.minProminenceDb);
  const odd = hits.some((r) => Math.round(r.freq / opts.mainsHz) % 2 === 1);
  return hits.length >= 2 && odd;
}
