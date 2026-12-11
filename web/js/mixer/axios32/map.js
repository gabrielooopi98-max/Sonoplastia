// Mapa de parâmetros da Duonn Axios 32: em que ID fica cada ajuste de cada
// canal de entrada e como converter o número cru da mesa no valor real.
//
// De onde veio:
//   - IDs: tabela do programa oficial da Axios 32. Canal de entrada n (0 a 31;
//     a tabela tem 34, os 2 últimos não são lidos): ID = 0x3F + 72 × n + deslocamento.
//   - Deslocamentos e conversões: os mesmos da Axios 24 (código público derivado
//     do programa oficial da 24). Na 32 tudo o que vem depois dos envios anda
//     0x0A para a frente, porque ela tem 10 envios a mais. As faixas batem com
//     a tabela de limites do programa oficial da 32.
//
// NADA disso foi conferido numa Axios 32 de verdade ainda. Por isso:
//   1. a mesa precisa se identificar como Axios 32 (família 0xE001, modelo 0x27);
//   2. todo valor lido passa por uma faixa plausível; fora dela, não entra;
//   3. se muitos valores saem da faixa, o mapa não serve e a leitura para;
//   4. o operador confere uma vez com o AX Control (Mesa → Conferir a leitura).

export const AXIOS32 = Object.freeze({ family: 0xe001, model: 0x27, label: 'Duonn Axios 32' });
const OTHER_MODELS = { 0x3a: 'Axios 16E' }; // visto numa gravação real da 16E
export const INPUTS = 32;
const CH_BASE = 0x3f;
const CH_STRIDE = 72;

/** ID do parâmetro `p` (deslocamento) do canal de entrada `ch` (0 a 31). */
export const channelId = (ch, p) => CH_BASE + CH_STRIDE * ch + p;

/** A resposta do INFO é de uma Axios 32? */
export function identify(info) {
  if (!info) return { ok: false, label: 'sem identificação' };
  const hex = `0x${info.model.toString(16).toUpperCase().padStart(2, '0')}`;
  if (info.family !== AXIOS32.family) return { ok: false, label: `aparelho desconhecido (família 0x${info.family.toString(16).toUpperCase()})` };
  if (info.model !== AXIOS32.model) return { ok: false, label: OTHER_MODELS[info.model] ? `Duonn ${OTHER_MODELS[info.model]} (modelo ${hex})` : `Duonn, modelo ${hex}` };
  return { ok: true, label: AXIOS32.label };
}

// ---------- conversões (valor cru de 16 bits → valor real) ----------
// Cada uma devolve undefined se o resultado não é plausível.
const clean = (v) => (v === 0 ? 0 : v); // sem "−0"
const inRange = (v, lo, hi) => (Number.isFinite(v) && v >= lo && v <= hi ? clean(v) : undefined);
const round1 = (x) => Math.round(x * 10) / 10;
const bool = (r) => (r === 0 ? false : r === 1 ? true : undefined);

/**
 * Frequência: com o bit 15 ligado, décimos de Hz (a mesa só usa assim até
 * 100 Hz; acima disso é sinal de leitura errada → NaN); senão, Hz.
 */
export const decodeFreq = (r) => (r & 0x8000 ? ((r & 0x7fff) <= 1000 ? (r & 0x7fff) / 10 : NaN) : r);
/** Fader: 0 = −∞ (guardado como −120); senão (cru − 1200) / 10 dB, de −120 a +10. */
export const decodeFader = (r) => {
  const m = r & 0x3fff;
  return m === 0 ? -120 : inRange(round1((m - 1200) / 10), -120, 10);
};
const EQ_TYPES = { 7: 'peak', 0: 'peak', 6: 'low-shelf', 1: 'low-shelf', 5: 'high-shelf', 2: 'high-shelf' };

/**
 * Parâmetros lidos de cada canal de entrada.
 *   key   nome no retrato da mesa (snapshot.js)
 *   p     deslocamento dentro do bloco do canal
 *   tier  'fast' = lido a cada segundo; 'slow' = em rodízio (~8 s por volta)
 */
const FIELDS = [
  // mute: 0 = canal desligado (mutado), 1 = ligado. Mesma lógica em duas fontes testadas em mesas Duonn.
  { key: 'mute', p: 0x0a, tier: 'fast', decode: (r) => (r === 0 ? true : r === 1 ? false : undefined) },
  { key: 'fader', p: 0x0c, tier: 'fast', decode: decodeFader },
  { key: 'gain', p: 0x08, tier: 'fast', decode: (r) => inRange(r & 0xff, 0, 60) },
  { key: 'phantom', p: 0x01, tier: 'slow', decode: bool },
  { key: 'pan', p: 0x0b, tier: 'slow', decode: (r) => inRange(r - 100, -100, 100) },
  { key: 'gate.on', p: 0x02, tier: 'slow', decode: bool },
  // limiar do gate em dB inteiros, guardado como módulo ou como número negativo
  {
    key: 'gate.threshold', p: 0x03, tier: 'slow',
    decode: (r) => {
      const s = (r << 16) >> 16;
      return inRange(s <= 0 ? s : -s, -80, 0);
    },
  },
  { key: 'comp.on', p: 0x27, tier: 'slow', decode: bool },
  { key: 'comp.ratio', p: 0x28, tier: 'slow', decode: (r) => inRange(r / 100, 1, 41) },
  { key: 'comp.threshold', p: 0x2b, tier: 'slow', decode: (r) => inRange(-(r & 0x7fff) / 10, -80, 0) },
  { key: 'eq.on', p: 0x2e, tier: 'slow', decode: bool },
  { key: 'hpf.on', p: 0x2f, tier: 'slow', decode: bool },
  { key: 'hpf.freq', p: 0x31, tier: 'slow', decode: (r) => inRange(decodeFreq(r), 19.6, 20600) },
  // EQ paramétrico de 4 bandas: tipo, frequência, ganho (cru − 500, em décimos de dB) e Q (centésimos)
  ...[1, 2, 3, 4].flatMap((k) => {
    const p = 0x34 + (k - 1) * 4;
    return [
      { key: `eq.${k}.type`, p, tier: 'slow', decode: (r) => EQ_TYPES[r & 0xff] },
      { key: `eq.${k}.freq`, p: p + 1, tier: 'slow', decode: (r) => inRange(decodeFreq(r), 19.6, 20600) },
      { key: `eq.${k}.gain`, p: p + 2, tier: 'slow', decode: (r) => inRange(round1((r - 500) / 10), -12, 12) },
      { key: `eq.${k}.q`, p: p + 3, tier: 'slow', decode: (r) => inRange(r / 100, 0.6, 28.08) },
    ];
  }),
];
export const CHANNEL_FIELDS = Object.freeze(FIELDS.map((f) => Object.freeze(f)));

// Índice reverso: ID → {ch, field}
const BY_ID = new Map();
for (let ch = 0; ch < INPUTS; ch++) for (const field of CHANNEL_FIELDS) BY_ID.set(channelId(ch, field.p), { ch, field });

/** Que canal e parâmetro um ID representa (ou undefined se o ISA não lê esse ID). */
export const lookupId = (id) => BY_ID.get(id);

/** IDs a ler, separados por frequência de leitura. */
export function idPlan() {
  const fast = [];
  const slow = [];
  for (let ch = 0; ch < INPUTS; ch++) {
    for (const f of CHANNEL_FIELDS) (f.tier === 'fast' ? fast : slow).push(channelId(ch, f.p));
  }
  return { fast, slow };
}

/** Divide uma lista em pedaços de até n itens. */
export function chunk(list, n) {
  const out = [];
  for (let i = 0; i < list.length; i += n) out.push(list.slice(i, i + n));
  return out;
}

/**
 * Converte os valores crus de um canal.
 * @param {Map<number,number>} raw ID → valor cru
 * @returns {{values: object, invalid: string[]}} valores plausíveis e os que vieram fora da faixa
 */
export function decodeChannel(raw, ch) {
  const values = {};
  const invalid = [];
  for (const f of CHANNEL_FIELDS) {
    const r = raw.get(channelId(ch, f.p));
    if (r === undefined) continue;
    const v = f.decode(r);
    if (v === undefined) invalid.push(f.key);
    else values[f.key] = v;
  }
  return { values, invalid };
}

/** Quantos valores lidos estão dentro das faixas plausíveis. */
export function plausibility(raw) {
  let valid = 0;
  let invalid = 0;
  for (const [id, r] of raw) {
    const hit = BY_ID.get(id);
    if (!hit) continue;
    if (hit.field.decode(r) === undefined) invalid++;
    else valid++;
  }
  return { valid, invalid, ratio: valid + invalid ? valid / (valid + invalid) : 0 };
}
