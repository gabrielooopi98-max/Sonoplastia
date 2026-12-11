// Retrato da mesa (snapshot): o que o ISA sabe sobre a mixagem, valor a valor,
// com DE ONDE veio cada valor e QUÃO certo ele é.
//
// O ISA usa dois retratos com esta mesma classe (main.js):
//   app.mixer  o que o OPERADOR digitou: nomes e tipos dos canais de áudio
//              (USB), "Minha mesa" e o ponto de captura;
//   app.mesa   o que foi LIDO da Axios 32 pela rede (canais 1 a 32 da mesa),
//              por uma fonte só de leitura (mixer/axios32/source.js).
// Este módulo não tem rede: ele não conecta na mesa e não envia nada.
//
// Cada valor guarda:
//   value     o valor (número, texto ou verdadeiro/falso)
//   source    'operador' (digitado no ISA) ou 'mesa' (lido da mesa)
//   certainty 'confirmado' : lido da mesa num formato que o operador conferiu
//                            com o AX Control (Mesa → Conferir a leitura)
//             'informado'  : digitado pelo operador
//             'hipotese'   : lido da mesa num formato ainda não conferido
//   at        quando chegou (ms desde 1970)
//
// Se duas fontes dão valores para o mesmo parâmetro, vale o mais certo
// (confirmado > informado > hipótese); empatados, o mais recente. As outras
// versões continuam guardadas, para mostrar a divergência e não escondê-la.

export const CERTAINTY = Object.freeze({ CONFIRMED: 'confirmado', INFORMED: 'informado', HYPOTHESIS: 'hipotese' });
const RANK = { confirmado: 3, informado: 2, hipotese: 1 };
const KINDS = ['operador', 'mesa'];

// Parâmetros que o retrato aceita. Nome desconhecido é recusado: um
// decodificador futuro não consegue "inventar" parâmetro por erro de digitação.
const CHANNEL_PARAMS = [
  ['name', 'texto'],
  ['type', 'texto'],
  ['fader', 'dB'],
  ['gain', 'dB'],
  ['mute', 'liga/desliga'],
  ['phantom', 'liga/desliga'],
  ['pan', '%'],
  ['hpf.on', 'liga/desliga'],
  ['hpf.freq', 'Hz'],
  ['eq.on', 'liga/desliga'],
  [/^eq\.\d{1,2}\.gain$/, 'dB'],
  [/^eq\.\d{1,2}\.freq$/, 'Hz'],
  [/^eq\.\d{1,2}\.q$/, 'Q'],
  [/^eq\.\d{1,2}\.on$/, 'liga/desliga'],
  [/^eq\.\d{1,2}\.type$/, 'texto'],
  ['comp.on', 'liga/desliga'],
  ['comp.threshold', 'dB'],
  ['comp.ratio', ':1'],
  ['gate.on', 'liga/desliga'],
  ['gate.threshold', 'dB'],
  [/^send\.(aux|fx)\d{1,2}$/, 'dB'],
];
const MIXER_PARAMS = [
  ['model', 'texto'],
  ['firmware', 'texto'],
  ['channels', 'quantidade'],
  ['caps.hpf', 'tem/não tem'],
  ['caps.peq', 'tem/não tem'],
  ['caps.geq', 'tem/não tem'],
  ['tapPoint', 'pre/pos'],
];

const matchParam = (list, p) => list.find(([k]) => (typeof k === 'string' ? k === p : k.test(p)));
const MAX_CHANNELS = 128;

/** Unidade do parâmetro, ou null se o retrato não conhece esse parâmetro. */
export function paramUnit(scope, param) {
  const hit = matchParam(scope === 'mesa' ? MIXER_PARAMS : CHANNEL_PARAMS, param);
  return hit ? hit[1] : null;
}

function checkOrigin(o) {
  if (!o || typeof o.id !== 'string' || !o.id) throw new Error('Fonte sem identificação (id).');
  if (!KINDS.includes(o.kind)) throw new Error(`Fonte "${o.id}": tipo deve ser ${KINDS.join(' ou ')}.`);
  if (!(o.certainty in RANK)) throw new Error(`Fonte "${o.id}": certeza deve ser confirmado, informado ou hipotese.`);
  // "confirmado" é reservado para leitura da mesa num formato já conferido.
  if (o.kind === 'operador' && o.certainty !== CERTAINTY.INFORMED) throw new Error(`Fonte "${o.id}": o que o operador digita é sempre "informado".`);
  if (o.kind === 'mesa' && o.certainty === CERTAINTY.INFORMED) throw new Error(`Fonte "${o.id}": leitura da mesa é "confirmado" ou "hipotese".`);
}

function checkUpdate(u) {
  const scope = u?.scope;
  if (scope !== 'mesa' && !(Number.isInteger(scope) && scope >= 0 && scope < MAX_CHANNELS)) {
    throw new Error(`Escopo inválido: ${JSON.stringify(scope)} (use 'mesa' ou o índice do canal, de 0 a ${MAX_CHANNELS - 1}).`);
  }
  if (!paramUnit(scope, u.param)) throw new Error(`Parâmetro desconhecido para ${scope === 'mesa' ? 'a mesa' : 'canal'}: "${u.param}".`);
  const t = typeof u.value;
  if (!(t === 'number' ? Number.isFinite(u.value) : t === 'string' || t === 'boolean')) throw new Error(`Valor inválido em "${u.param}".`);
}

const keyOf = (scope, param) => `${scope}|${param}`;
const better = (a, b) => RANK[a.certainty] - RANK[b.certainty] || a.at - b.at; // > 0: a vence

export class MixerSnapshot {
  #entries = new Map(); // chave -> Map(id da fonte -> registro)
  #listeners = new Set();

  /**
   * Junta valores de uma fonte ao retrato.
   * @param origin  {id, kind:'operador'|'mesa', certainty}
   * @param updates [{scope:'mesa'|índice do canal, param, value}]
   * @returns mudanças no valor EFETIVO [{scope, param, before, after}]
   */
  apply(origin, updates, at = Date.now()) {
    return this.#commit(origin, updates, at, false);
  }

  /** Como apply, mas o que esta fonte deixou de informar sai do retrato. */
  sync(origin, updates, at = Date.now()) {
    return this.#commit(origin, updates, at, true);
  }

  #commit(origin, updates, at, replace) {
    checkOrigin(origin);
    if (!Array.isArray(updates)) throw new Error('Atualizações devem vir numa lista.');
    updates.forEach(checkUpdate); // tudo ou nada: valida antes de mexer
    const touched = new Map();
    const before = (k) => {
      if (!touched.has(k)) touched.set(k, this.#effective(k));
    };
    if (replace) {
      const keep = new Set(updates.map((u) => keyOf(u.scope, u.param)));
      for (const [k, bySource] of this.#entries) {
        if (bySource.has(origin.id) && !keep.has(k)) {
          before(k);
          bySource.delete(origin.id);
          if (!bySource.size) this.#entries.delete(k);
        }
      }
    }
    for (const u of updates) {
      const k = keyOf(u.scope, u.param);
      before(k);
      if (!this.#entries.has(k)) this.#entries.set(k, new Map());
      this.#entries.get(k).set(origin.id, Object.freeze({ scope: u.scope, param: u.param, value: u.value, source: origin.kind, sourceId: origin.id, certainty: origin.certainty, at }));
    }
    const changes = [];
    for (const [k, prev] of touched) {
      const next = this.#effective(k);
      if (prev?.value === next?.value && prev?.certainty === next?.certainty && prev?.source === next?.source) continue;
      const [scope, param] = k.split('|');
      changes.push({ scope: scope === 'mesa' ? 'mesa' : Number(scope), param, before: prev ?? null, after: next ?? null });
    }
    if (changes.length) for (const fn of this.#listeners) fn(changes);
    return changes;
  }

  #effective(k) {
    const bySource = this.#entries.get(k);
    if (!bySource) return undefined;
    let best;
    for (const r of bySource.values()) if (!best || better(r, best) > 0) best = r;
    return best;
  }

  /** Registro efetivo de um parâmetro (ou undefined = desconhecido). */
  get(scope, param) {
    return this.#effective(keyOf(scope, param));
  }

  /** Só o valor efetivo (ou undefined). */
  value(scope, param) {
    return this.get(scope, param)?.value;
  }

  /** Todas as versões de um parâmetro, da mais certa para a menos. */
  versions(scope, param) {
    const bySource = this.#entries.get(keyOf(scope, param));
    return bySource ? [...bySource.values()].sort((a, b) => better(b, a)) : [];
  }

  /** As fontes discordam deste parâmetro? */
  conflict(scope, param) {
    return new Set(this.versions(scope, param).map((r) => JSON.stringify(r.value))).size > 1;
  }

  /** Quantos canais a mesa tem: só se alguma fonte informou (undefined = desconhecido). */
  channelCount() {
    return this.value('mesa', 'channels');
  }

  /** Parâmetros conhecidos de um canal: {param: registro efetivo}. */
  channel(index) {
    const out = {};
    for (const k of this.#entries.keys()) {
      const [scope, param] = k.split('|');
      if (scope === String(index)) out[param] = this.#effective(k);
    }
    return out;
  }

  /** Que parâmetros têm algum valor, e de que certeza é o mais certo. */
  available() {
    const mesa = {};
    const canal = {};
    for (const k of this.#entries.keys()) {
      const e = this.#effective(k);
      if (e.scope === 'mesa') mesa[e.param] = e.certainty;
      else if (!canal[e.param] || RANK[e.certainty] > RANK[canal[e.param]]) canal[e.param] = e.certainty;
    }
    return { mesa, canal };
  }

  /** Avisa a cada mudança do valor efetivo. Devolve a função que cancela. */
  subscribe(fn) {
    this.#listeners.add(fn);
    return () => this.#listeners.delete(fn);
  }

  /** Retrato completo, para guardar ou entregar à análise. */
  toJSON() {
    const mesa = {};
    const canais = new Map();
    for (const k of [...this.#entries.keys()].sort()) {
      const e = this.#effective(k);
      const v = { value: e.value, source: e.source, certainty: e.certainty, at: e.at, conflict: this.conflict(e.scope, e.param) };
      if (e.scope === 'mesa') mesa[e.param] = v;
      else {
        if (!canais.has(e.scope)) canais.set(e.scope, { index: e.scope });
        canais.get(e.scope)[e.param] = v;
      }
    }
    return { version: 1, mesa, canais: [...canais.values()].sort((a, b) => a.index - b.index) };
  }
}
