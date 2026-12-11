// Estado de análise de cada canal: tudo o que o ISA "lembra" sobre ele.
//
// Duas velocidades de atualização:
//   - applyLevelReport(): ~40x/s, com os números exatos do AudioWorklet
//     (pico, RMS, clipping);
//   - analyzeChannel(): 10x/s, com o espectro (timbre e microfonia).

import { CONFIG } from '../config.js';
import { linToDb, powToDb } from '../dsp/units.js';
import { bandLevels } from '../dsp/bands.js';
import { findNarrowPeaks, FeedbackTracker } from '../dsp/feedback.js';
import { fractionalOctave } from '../dsp/octave.js';
import { humAnalysis, isHumFrame } from '../dsp/hum.js';

export function createChannelState(index) {
  return {
    index,
    pendingPeakDb: -Infinity, // maior pico ainda não desenhado no medidor
    lastPeakDb: -Infinity,
    msFast: 0, // média quadrática ~300 ms
    msSlow: 0, // média quadrática ~3 s
    rmsDb: -Infinity,
    rmsSlowDb: -Infinity,
    hasSignal: false,
    clipLatched: false, // LED de clip fica aceso até o operador apagar
    firstT: null,
    clipLog: [], // [t, eventos]
    hotLog: [], // [t]  momentos com pico acima de -3 dBFS
    levelLog: [], // [t, picoDb, segundosComSinal]
    profileId: null, // perfil (tipo de fonte) usado nas médias abaixo
    bandPow: null, // nível médio por região do espectro (timbre)
    octPow: null, // espectro médio em 1/6 de oitava (onde está o excesso)
    humLog: [], // [t, 1|0] análise com assinatura de zumbido de 60 Hz
    humLast: null, // última medição de zumbido (proeminência por múltiplo)
    signalSec: 0,
    feedback: new FeedbackTracker(CONFIG.feedback),
    feedbackSuspects: [],
    lastFeedback: null, // {freq, t} da última suspeita de microfonia
    lastT: null, // tempo da última análise espectral
  };
}

/** Média móvel exponencial: suaviza um valor com constante de tempo `tau`. */
function ema(prev, value, dt, tau) {
  return prev + (1 - Math.exp(-dt / tau)) * (value - prev);
}

function pruneBefore(log, tMin) {
  let i = 0;
  while (i < log.length && log[i][0] < tMin) i++;
  if (i) log.splice(0, i);
}

export function sumSince(log, tMin, idx) {
  let s = 0;
  for (const e of log) if (e[0] >= tMin) s += e[idx];
  return s;
}

export function countSince(log, tMin) {
  let n = 0;
  for (const e of log) if (e[0] >= tMin) n++;
  return n;
}

export function maxSince(log, tMin, idx) {
  let m = -Infinity;
  for (const e of log) if (e[0] >= tMin && e[idx] > m) m = e[idx];
  return m;
}

export function applyLevelReport(st, peakLin, sumSq, clips, frames, t, dt) {
  const peakDb = linToDb(peakLin);
  st.lastPeakDb = peakDb;
  st.pendingPeakDb = Math.max(st.pendingPeakDb, peakDb);

  const ms = frames > 0 ? sumSq / frames : 0;
  st.msFast = ema(st.msFast, ms, dt, CONFIG.meter.rmsTauSec);
  st.msSlow = ema(st.msSlow, ms, dt, CONFIG.balance.rmsSlowTauSec);
  st.rmsDb = powToDb(st.msFast);
  st.rmsSlowDb = powToDb(st.msSlow);
  st.hasSignal = st.rmsDb > CONFIG.signal.presenceDb;

  if (st.firstT === null) st.firstT = t;
  if (clips > 0) {
    st.clipLog.push([t, clips]);
    st.clipLatched = true;
  }
  if (peakDb >= CONFIG.headroom.peakDb) st.hotLog.push([t]);
  st.levelLog.push([t, peakDb, st.hasSignal ? dt : 0]);

  pruneBefore(st.clipLog, t - CONFIG.clip.windowSec);
  pruneBefore(st.hotLog, t - CONFIG.headroom.windowSec);
  pruneBefore(st.levelLog, t - CONFIG.lowLevel.windowSec);
}

/**
 * @param {object} st estado do canal
 * @param {object} profile perfil do tipo de fonte (analysis/profiles.js)
 * @param {(ch:number) => Float32Array} getSpectrum
 * @param {number} binHz
 * @param {number} t tempo do áudio (s)
 * @param {number} dt segundos desde a última análise
 */
export function analyzeChannel(st, profile, getSpectrum, binHz, t, dt) {
  // Mudou o tipo do canal? As médias antigas não valem mais: recomeça.
  if (st.profileId !== profile.id) {
    st.profileId = profile.id;
    st.bandPow = null;
    st.octPow = null;
    st.humLog = [];
    st.humLast = null;
    st.signalSec = 0;
    st.feedback.reset();
    st.feedbackSuspects = [];
    st.lastFeedback = null;
  }
  st.lastT = t;

  // Zumbido: analisado também com o canal "quieto" (abaixo do limiar de
  // sinal), porque é nas pausas que ele mais aparece. Silêncio digital
  // total (−∞) não entra na conta.
  let db = null;
  if (profile.hum) {
    if (st.rmsDb > CONFIG.hum.minRmsDb) {
      db = getSpectrum(st.index);
      st.humLast = humAnalysis(db, binHz, CONFIG.hum);
      st.humLog.push([t, isHumFrame(st.humLast, CONFIG.hum) ? 1 : 0]);
    }
    pruneBefore(st.humLog, t - CONFIG.hum.windowSec);
  }

  if (!st.hasSignal) {
    // Sem sinal não existe microfonia nem timbre para avaliar.
    st.feedback.reset();
    st.feedbackSuspects = [];
    return;
  }
  if (!profile.ranges && !profile.feedback) return; // nada espectral a avaliar

  db ??= getSpectrum(st.index);

  if (profile.ranges) {
    const p = bandLevels(db, binHz, profile.ranges);
    const o = fractionalOctave(db, binHz);
    if (!st.bandPow) {
      st.bandPow = { ...p };
      st.octPow = o;
    } else {
      for (const k of Object.keys(p)) st.bandPow[k] = ema(st.bandPow[k], p[k], dt, CONFIG.bands.tauSec);
      for (let i = 0; i < o.length; i++) st.octPow[i] = ema(st.octPow[i], o[i], dt, CONFIG.bands.tauSec);
    }
    st.signalSec += dt;
  }

  if (profile.feedback) {
    const peaks = findNarrowPeaks(db, binHz, CONFIG.feedback);
    st.feedbackSuspects = st.feedback.update(peaks, t);
    if (st.feedbackSuspects.length) {
      const s = st.feedbackSuspects.reduce((a, b) => (b.levelDb > a.levelDb ? b : a));
      st.lastFeedback = { freq: s.freq, t };
    }
  } else {
    st.feedbackSuspects = [];
  }
}

/**
 * Nível médio de cada região em dB relativos à região de referência do
 * perfil (ex.: graves −3 dB em relação aos médios). null se ainda não há
 * sinal suficiente para opinar.
 */
export function relativeBands(st, profile) {
  if (!profile.bands || st.profileId !== profile.id) return null;
  if (!st.bandPow || st.signalSec < CONFIG.bands.minSignalSec) return null;
  const refPow = st.bandPow[profile.ref];
  if (!(refPow > 0)) return null;
  const refDb = powToDb(refPow);
  const out = {};
  for (const b of profile.bandList) {
    if (b.key !== profile.ref) out[b.key] = powToDb(st.bandPow[b.key]) - refDb;
  }
  return out;
}
