// Correção sugerida para cada achado, em termos de EQ/filtro da mesa.
//
// Formato de uma correção (fix):
//   { kind: 'hpf' | 'lpf' | 'cut' | 'boost' | 'notch' | 'hum',
//     freq?, q?, gainDb?, measured?, broad?, freqs? }
//
// De onde vem cada número:
//   - 'cut' (excesso): a FREQUÊNCIA e o Q são medidos no espectro médio do
//     canal (o ponto mais forte da região e a largura dele). A quantidade é o
//     quanto passou do limiar, mais 2 dB de margem, entre 2 e 6 dB.
//   - 'boost' (falta): a frequência é a de referência do perfil. Reforços
//     ficam entre 2 e 4 dB: reforçar demais aumenta o risco de microfonia.
//   - 'hpf' / 'lpf': frequência do perfil (depende do instrumento).
//   - 'notch' (microfonia): a frequência medida do tom; corte estreito.

import { locatePeak, nearestThirdOctave } from '../dsp/octave.js';
import { fmtEqHz, fmtNum } from '../dsp/units.js';

const clamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x));

/**
 * @param {object} rule regra de timbre do perfil
 * @param {object} profile
 * @param {object} st estado do canal (usa st.octPow)
 * @param {number} v valor medido da região, em dB relativos à referência
 */
export function toneFix(rule, profile, st, v) {
  const f = rule.fix;
  if (!f) return null;
  const band = profile.bands[rule.band];
  if (f.kind === 'hpf' || f.kind === 'lpf') return { kind: f.kind, freq: f.freq };
  if (f.kind === 'boost') {
    return { kind: 'boost', freq: f.freq, q: 1, gainDb: clamp(Math.round(rule.db - v) + 2, 2, 4) };
  }
  // 'cut': onde está o excesso dentro da região?
  const gainDb = -clamp(Math.round(v - rule.db) + 2, 2, 6);
  const loc = st.octPow ? locatePeak(st.octPow, band.range) : null;
  if (!loc) {
    const [a, b] = band.range;
    return { kind: 'cut', freq: Math.sqrt(a * b), q: 0.7, gainDb, broad: true, measured: false };
  }
  return { kind: 'cut', freq: loc.freq, q: loc.q, gainDb, broad: loc.broad, measured: true };
}

/** Correção para um tom de microfonia. */
export function feedbackFix(freq, growing) {
  return { kind: 'notch', freq, q: 8, gainDb: growing ? -6 : -3, geqBand: nearestThirdOctave(freq) };
}

/** Texto curto da correção, para a anotação do assistente. */
export function fixLabel(fix) {
  if (!fix) return '';
  const q = (x) => fmtNum(x, 1);
  switch (fix.kind) {
    case 'hpf':
      return `Passa-altas (HPF) em ${fmtEqHz(fix.freq)}`;
    case 'lpf':
      return `Passa-baixas (LPF) em ${fmtEqHz(fix.freq)}`;
    case 'cut':
      return fix.broad
        ? `Corte largo de ${-fix.gainDb} dB em ~${fmtEqHz(fix.freq)}, Q ${q(fix.q)}`
        : `Corte de ${-fix.gainDb} dB em ${fmtEqHz(fix.freq)}, Q ${q(fix.q)}`;
    case 'boost':
      return `Reforço de ${fix.gainDb} dB em ${fmtEqHz(fix.freq)}, Q ${q(fix.q)}`;
    case 'notch':
      return `Corte estreito de ${-fix.gainDb} dB em ${fmtEqHz(fix.freq)}, Q ${fix.q}`;
    case 'hum':
      return `Cortes estreitos em ${fix.freqs.map((f) => `${f}`).join(', ')} Hz (paliativo)`;
    default:
      return '';
  }
}

/** De onde veio a frequência: medida ou de referência. */
export function fixSource(fix) {
  if (!fix) return '';
  if (fix.kind === 'cut') return fix.measured ? (fix.broad ? 'excesso espalhado pela região' : 'frequência e Q medidos') : 'centro da região';
  if (fix.kind === 'notch') return 'frequência medida';
  if (fix.kind === 'hum') return 'múltiplos de 60 Hz medidos';
  return 'valor típico para este instrumento';
}

/** Frequências para marcar no espectro. */
export function fixMarkers(fix) {
  if (!fix) return [];
  const hz = fmtEqHz(fix.freq);
  switch (fix.kind) {
    case 'hum':
      return fix.freqs.map((f) => ({ freq: f, label: `${f} Hz` }));
    case 'cut':
      return [{ freq: fix.freq, label: `−${-fix.gainDb} dB · ${hz}` }];
    case 'boost':
      return [{ freq: fix.freq, label: `+${fix.gainDb} dB · ${hz}` }];
    case 'hpf':
      return [{ freq: fix.freq, label: `HPF ${hz}` }];
    case 'lpf':
      return [{ freq: fix.freq, label: `LPF ${hz}` }];
    default:
      return []; // microfonia já é marcada pelo detector
  }
}
