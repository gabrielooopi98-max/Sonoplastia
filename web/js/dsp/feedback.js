// Detecção de POSSÍVEL microfonia (realimentação acústica).
//
// Como a microfonia aparece no espectro:
//   1. um pico muito estreito que se destaca bastante da vizinhança;
//   2. parado na mesma frequência (sem vibrato, sem mudar de nota);
//   3. sem harmônicos: uma nota cantada ou tocada tem 2f, 3f...; microfonia
//      costuma ser um tom quase puro;
//   4. que se mantém ou cresce com o tempo.
// Esses critérios seguem as ideias resumidas por van Waterschoot & Moonen
// (2011), "Fifty years of acoustic feedback control: state of the art and
// future challenges" (critérios como PNPR, PHPR e persistência temporal).
//
// Limitação honesta: uma nota longa e muito pura (ex.: flauta, synth) pode
// enganar o detector. Por isso ele só roda em canais de voz e de retorno, e
// o texto do alerta sempre diz "possível".

const FLOOR_DB = -200;

/** Soma acumulada: permite calcular a média de qualquer trecho em O(1). */
export function prefixSums(db) {
  const ps = new Float64Array(db.length + 1);
  for (let k = 0; k < db.length; k++) {
    const v = db[k];
    ps[k + 1] = ps[k] + (v > FLOOR_DB ? v : FLOOR_DB);
  }
  return ps;
}

/** Média (em dB) da vizinhança de um bin, excluindo o próprio pico. */
export function neighborhoodMean(ps, n, bin, opts) {
  const ratio = 2 ** (opts.neighborhoodOct / 2);
  const ex = opts.excludeBins;
  let lo = Math.min(Math.floor(bin / ratio), bin - ex - 4);
  let hi = Math.max(Math.ceil(bin * ratio), bin + ex + 4) + 1;
  lo = Math.max(1, lo);
  hi = Math.min(n, hi);
  const exLo = Math.max(lo, bin - ex);
  const exHi = Math.min(hi, bin + ex + 1);
  const count = hi - lo - (exHi - exLo);
  if (count <= 0) return FLOOR_DB;
  return (ps[hi] - ps[lo] - (ps[exHi] - ps[exLo])) / count;
}

/**
 * Interpolação parabólica: estima a frequência real do pico entre dois bins.
 * Com bins de ~5,9 Hz, isso melhora a precisão para ~1 Hz.
 */
function interpolatedFreq(db, k, binHz) {
  const a = db[k - 1];
  const b = db[k];
  const c = db[k + 1];
  const denom = a - 2 * b + c;
  const delta = denom !== 0 && Number.isFinite(denom) ? (0.5 * (a - c)) / denom : 0;
  return (k + Math.max(-0.5, Math.min(0.5, delta))) * binHz;
}

function hasHarmonicPartner(db, ps, peak, opts) {
  const n = db.length;
  const targets = [peak.bin * 2, peak.bin * 3, Math.round(peak.bin / 2)];
  for (const t of targets) {
    if (t < 4 || t >= n - 3) continue;
    let best = t;
    for (let k = t - 2; k <= t + 2; k++) if (db[k] > db[best]) best = k;
    if (db[best] < peak.db - opts.harmonicMarginDb) continue;
    const prominence = db[best] - neighborhoodMean(ps, n, best, opts);
    if (prominence >= opts.minProminenceDb * 0.6) return true;
  }
  return false;
}

/**
 * Encontra picos estreitos e proeminentes em um espectro.
 * @returns {{bin:number, freq:number, db:number, prominence:number, harmonic:boolean}[]}
 */
export function findNarrowPeaks(db, binHz, opts) {
  const n = db.length;
  const ps = prefixSums(db);
  const kMin = Math.max(2, Math.ceil(opts.fMin / binHz));
  const kMax = Math.min(n - 2, Math.floor(opts.fMax / binHz));
  const found = [];
  for (let k = kMin; k <= kMax; k++) {
    const v = db[k];
    if (v < opts.minLevelDb) continue;
    if (!(v > db[k - 1] && v >= db[k + 1])) continue; // não é máximo local
    const prominence = v - neighborhoodMean(ps, n, k, opts);
    if (prominence >= opts.minProminenceDb) found.push({ bin: k, db: v, prominence });
  }
  found.sort((a, b) => b.db - a.db);
  const peaks = found.slice(0, opts.maxPeaks);
  for (const p of peaks) {
    p.freq = interpolatedFreq(db, p.bin, binHz);
    p.harmonic = hasHarmonicPartner(db, ps, p, opts);
  }
  return peaks;
}

/**
 * Acompanha os picos ao longo do tempo. Um pico só vira "suspeito" se ficar
 * parado por tempo suficiente, sem harmônicos e sem diminuir.
 */
export class FeedbackTracker {
  constructor(opts) {
    this.opts = opts;
    this.tracks = [];
  }

  reset() {
    this.tracks = [];
  }

  /** @param {number} t tempo em segundos (relógio do áudio) */
  update(peaks, t) {
    const o = this.opts;
    for (const tr of this.tracks) tr.seen = false;

    for (const p of peaks) {
      const tr = this.tracks.find((x) => !x.seen && Math.abs(x.bin - p.bin) <= o.maxBinDrift);
      if (tr) {
        tr.bin = p.bin;
        tr.freq = p.freq;
        tr.lastDb = p.db;
        tr.lastT = t;
        tr.frames += 1;
        tr.prominence = p.prominence;
        if (p.harmonic) tr.harmonicFrames += 1;
        tr.maxDrift = Math.max(tr.maxDrift, Math.abs(p.bin - tr.originBin));
        tr.missed = 0;
        tr.seen = true;
      } else {
        this.tracks.push({
          originBin: p.bin,
          bin: p.bin,
          freq: p.freq,
          firstT: t,
          lastT: t,
          firstDb: p.db,
          lastDb: p.db,
          frames: 1,
          harmonicFrames: p.harmonic ? 1 : 0,
          prominence: p.prominence,
          maxDrift: 0,
          missed: 0,
          seen: true,
        });
      }
    }

    // Um pico pode "sumir" por um quadro (ruído); mais que isso, descartamos.
    this.tracks = this.tracks.filter((tr) => tr.seen || ++tr.missed <= o.maxMissedFrames);

    return this.tracks
      .filter(
        (tr) =>
          tr.lastT - tr.firstT >= o.minDurationSec &&
          tr.maxDrift <= o.maxBinDrift * 2 &&
          tr.harmonicFrames / tr.frames < 0.3 &&
          tr.lastDb - tr.firstDb >= -1,
      )
      .map((tr) => ({
        freq: tr.freq,
        durationSec: tr.lastT - tr.firstT,
        growthDb: tr.lastDb - tr.firstDb,
        prominence: tr.prominence,
        levelDb: tr.lastDb,
      }));
  }
}
