// Liga a conexão da Axios 32 ao retrato da mesa (snapshot.js), respeitando a
// conferência feita pelo operador.
//
// Cada grupo de parâmetros tem um estado de conferência:
//   'pendente'    ainda não conferido → entra no retrato como "hipotese"
//   'confere'     o operador comparou com o AX Control e bateu → "confirmado"
//   'nao-confere' não bateu → NÃO entra no retrato
//
// Só o que é "confirmado" pode mudar uma recomendação (analysis/mixer-context.js
// e analysis/mixer-review.js). "Hipótese" só aparece como informação.

import { CERTAINTY } from '../snapshot.js';
import { INPUTS, AXIOS32 } from './map.js';

export const VERIFY_GROUPS = Object.freeze([
  { id: 'nomes', label: 'Nomes dos canais', how: 'Os nomes batem com os do AX Control?' },
  { id: 'basico', label: 'Mute, fader e ganho', how: 'Mute e ganho iguais aos do AX Control? Mexa no fader de um canal no AX Control e veja o valor mudar aqui.' },
  { id: 'hpf', label: 'Filtro passa-altas (HPF)', how: 'Ligado/desligado e frequência iguais aos do AX Control?' },
  { id: 'eq', label: 'EQ (liga/desliga e 4 bandas)', how: 'Tipo, frequência, ganho e Q de cada banda iguais aos do AX Control?' },
  { id: 'dinamica', label: 'Compressor e gate', how: 'Liga/desliga, limiar e razão iguais aos do AX Control?' },
  { id: 'outros', label: '+48 V e pan', how: 'Phantom e pan iguais aos do AX Control?' },
]);

/** Grupo de conferência de um parâmetro do canal. */
export function groupOf(param) {
  if (param === 'name') return 'nomes';
  if (param === 'mute' || param === 'fader' || param === 'gain') return 'basico';
  if (param.startsWith('hpf.')) return 'hpf';
  if (param.startsWith('eq.')) return 'eq';
  if (param.startsWith('comp.') || param.startsWith('gate.')) return 'dinamica';
  if (param === 'phantom' || param === 'pan') return 'outros';
  return null;
}

/**
 * Fonte só de leitura para o retrato. Use duas: uma 'confirmado' (grupos que
 * conferem) e uma 'hipotese' (grupos ainda pendentes).
 */
export class Axios32Source {
  /**
   * @param {import('./connection.js').Axios32Connection} conn
   * @param {() => object} getChecks estado de cada grupo: {nomes:'confere', ...}
   * @param {'confirmado'|'hipotese'} certainty
   */
  constructor(conn, getChecks, certainty) {
    if (certainty !== CERTAINTY.CONFIRMED && certainty !== CERTAINTY.HYPOTHESIS) throw new Error('Certeza da fonte da mesa: confirmado ou hipotese.');
    this.id = certainty === CERTAINTY.CONFIRMED ? 'axios32-conferido' : 'axios32-a-conferir';
    this.kind = 'mesa';
    this.certainty = certainty;
    this.conn = conn;
    this.getChecks = getChecks;
  }

  read() {
    // Valores velhos (conexão caída ou ainda carregando) não alimentam o retrato.
    if (!this.conn.ready) return [];
    const checks = this.getChecks() ?? {};
    const want = this.certainty === CERTAINTY.CONFIRMED ? 'confere' : 'pendente';
    const takes = (group) => (checks[group] ?? 'pendente') === want;
    const out = [];
    for (let ch = 0; ch < INPUTS; ch++) {
      const { name, values } = this.conn.channel(ch);
      if (name && takes('nomes')) out.push({ scope: ch, param: 'name', value: name });
      for (const [param, value] of Object.entries(values)) {
        if (takes(groupOf(param))) out.push({ scope: ch, param, value });
      }
    }
    if (takes('basico')) {
      out.push({ scope: 'mesa', param: 'model', value: AXIOS32.label }, { scope: 'mesa', param: 'channels', value: INPUTS });
    }
    return out;
  }
}
