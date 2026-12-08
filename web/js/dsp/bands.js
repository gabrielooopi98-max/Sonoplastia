// Nível médio por região do espectro (graves, médios, agudos...).
//
// O AnalyserNode entrega o espectro em dB, um valor por "bin" (faixa estreita
// de frequência). Não dá para fazer média de dB diretamente: convertemos cada
// bin para potência, tiramos a média e (se quisermos) voltamos para dB.
//
// Usamos a MÉDIA, e não a soma, para que regiões de larguras diferentes
// possam ser comparadas de forma justa: o resultado corresponde à "altura"
// média da curva naquela região do gráfico.

const FLOOR_DB = -200; // bins em silêncio total chegam como -Infinity

/**
 * @param {Float32Array} db espectro em dB (saída de getFloatFrequencyData)
 * @param {number} binHz largura de cada bin em Hz (sampleRate / fftSize)
 * @param {Record<string, [number, number]>} ranges regiões {nome: [fIni, fFim]}
 * @returns {Record<string, number>} potência média (linear) por região
 */
export function bandLevels(db, binHz, ranges) {
  const out = {};
  for (const [name, [f0, f1]] of Object.entries(ranges)) {
    const k0 = Math.max(1, Math.ceil(f0 / binHz));
    const k1 = Math.min(db.length - 1, Math.floor(f1 / binHz));
    let sum = 0;
    for (let k = k0; k <= k1; k++) {
      const v = db[k];
      if (v > FLOOR_DB) sum += 10 ** (v / 10);
    }
    out[name] = k1 >= k0 ? sum / (k1 - k0 + 1) : 0;
  }
  return out;
}
