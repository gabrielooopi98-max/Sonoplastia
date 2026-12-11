// Fontes que alimentam o retrato da mesa (snapshot.js).
//
// REGRA: toda fonte é SÓ DE LEITURA. Ela só diz ao ISA o que está na mesa;
// nunca muda nada na mesa. assertReadOnly() recusa qualquer fonte que tenha
// um método com cara de escrita (send, write, set..., apply, recall...).
//
// Contrato de uma fonte:
//   id         texto único ('operador', 'axios32-rede', ...)
//   kind       'operador' | 'mesa'
//   certainty  'informado' (operador) | 'confirmado' | 'hipotese' (mesa)
//   read()     devolve a lista de valores atuais [{scope, param, value}]
//   watch(cb)  (opcional) chama cb(lista) quando algo muda; devolve a função que para
//
// Hoje só existe a fonte do operador. A fonte de rede da Axios 32 só será
// escrita depois que a Fase 0 confirmar, com gravações reais, como a mesa
// transmite cada parâmetro (investigacao/axios32-fase0/INTEGRACAO.md).

import { CERTAINTY } from './snapshot.js';

const WRITE_LIKE = /^(write|send|set|put|post|patch|command|cmd|exec|apply|push|recall|store|save|delete|remove|reset|reboot|transmit)/i;

/** Lança erro se a fonte não cumpre o contrato ou se parece capaz de escrever. */
export function assertReadOnly(source) {
  if (!source || typeof source.read !== 'function') throw new Error('Fonte sem read().');
  const methods = new Set();
  for (let o = source; o && o !== Object.prototype; o = Object.getPrototypeOf(o)) {
    for (const k of Object.getOwnPropertyNames(o)) {
      if (k !== 'constructor' && typeof source[k] === 'function') methods.add(k);
    }
  }
  const bad = [...methods].filter((m) => WRITE_LIKE.test(m));
  if (bad.length) throw new Error(`Fonte "${source.id}" recusada: tem método de escrita (${bad.join(', ')}). Fontes da mesa são só de leitura.`);
  return source;
}

/** Puxa os valores de uma fonte para o retrato (substitui o que ela tinha dito antes). */
export function pull(snapshot, source, at = Date.now()) {
  assertReadOnly(source);
  return snapshot.sync(source, source.read(), at);
}

const CAP_VALUES = { sim: true, nao: false }; // 'naosei' = não informado

/**
 * O que o operador digitou no ISA: nomes e tipos dos canais, "Minha mesa" e o
 * ponto de captura. Valores padrão ("Canal 3", tipo "outro", "não sei") NÃO
 * entram: não foram informados por ninguém.
 */
export class OperatorSource {
  constructor(getConfigs, getSettings) {
    this.id = 'operador';
    this.kind = 'operador';
    this.certainty = CERTAINTY.INFORMED;
    this.getConfigs = getConfigs;
    this.getSettings = getSettings;
  }

  read() {
    const out = [];
    (this.getConfigs() ?? []).forEach((c, i) => {
      const name = typeof c?.name === 'string' ? c.name.trim() : '';
      if (name && name !== `Canal ${i + 1}`) out.push({ scope: i, param: 'name', value: name });
      if (typeof c?.type === 'string' && c.type !== 'outro') out.push({ scope: i, param: 'type', value: c.type });
    });
    const s = this.getSettings() ?? {};
    for (const cap of ['hpf', 'peq', 'geq']) {
      const v = CAP_VALUES[s.mixer?.[cap]];
      if (v !== undefined) out.push({ scope: 'mesa', param: `caps.${cap}`, value: v });
    }
    // "pré" é o padrão do ISA: só conta como informado se o operador escolheu.
    // "pós" nunca é padrão, então só pode ter sido escolhido.
    if (s.tapPoint === 'pos' || (s.tapPoint === 'pre' && s.tapPointChosen)) out.push({ scope: 'mesa', param: 'tapPoint', value: s.tapPoint });
    return out;
  }
}
