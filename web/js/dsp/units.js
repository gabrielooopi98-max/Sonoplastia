// Conversões de unidade e formatação de números.
//
// Áudio digital trabalha com amplitudes entre -1 e +1 ("full scale").
// O decibel é logarítmico porque o ouvido percebe volume de forma logarítmica:
//   - amplitude (tensão)  -> dB = 20 * log10(x)
//   - potência (energia)  -> dB = 10 * log10(p)
// dBFS = decibéis relativos ao fundo de escala: 0 dBFS é o máximo possível.

export const linToDb = (x) => (x > 0 ? 20 * Math.log10(x) : -Infinity);
export const powToDb = (p) => (p > 0 ? 10 * Math.log10(p) : -Infinity);
export const dbToPow = (db) => 10 ** (db / 10);

const minus = (s) => s.replace('-', '−'); // sinal de menos tipográfico

export function fmtNum(x, digits = 1) {
  if (!Number.isFinite(x)) return x < 0 ? '−∞' : '—';
  return minus(x.toFixed(digits).replace('.', ','));
}

export function fmtDb(x, digits = 1) {
  return `${fmtNum(x, digits)} dB`;
}

export function fmtSignedDb(x, digits = 1) {
  if (!Number.isFinite(x)) return fmtDb(x, digits);
  return `${x > 0 ? '+' : ''}${fmtDb(x, digits)}`;
}

/** Frequência arredondada como se ajusta num EQ: "185 Hz", "2,8 kHz", "11 kHz". */
export function fmtEqHz(f) {
  if (!Number.isFinite(f)) return '—';
  if (f < 100) return `${Math.round(f)} Hz`;
  if (f < 1000) return `${Math.round(f / 5) * 5} Hz`;
  if (f < 10000) return `${fmtNum(f / 1000, 1)} kHz`;
  return `${Math.round(f / 1000)} kHz`;
}

export function fmtHz(f) {
  if (!Number.isFinite(f)) return '—';
  if (f >= 1000) return `${fmtNum(f / 1000, f >= 10000 ? 1 : 2)} kHz`;
  return `${Math.round(f)} Hz`;
}
