// Que ação o copiloto pode propor para cada tipo de alerta.
//
// Só existem ações para problemas de NÍVEL, porque é o que a mesa nos deixa
// controlar com segurança (ganho e fader). Problemas de timbre precisam de EQ,
// que ainda não está mapeado no protocolo da Axios: para esses o copiloto
// não faz nada e diz isso.
//
// Por que ganho e não fader? O ganho fica no começo do canal: reduzi-lo
// diminui o sinal para o PA e para os retornos ao mesmo tempo. Para clipping
// é a única correção real (o fader vem depois da distorção). Para microfonia,
// reduz o volume do canal em todos os caminhos e assim corta a realimentação.

export const ACTIONS = {
  clipping: {
    param: 'gain',
    deltaDb: -3,
    text: 'reduzir o ganho em 3 dB',
    // automático: só se o clipping estiver acontecendo há pelo menos 2 s
    auto: { minActiveMs: 2000 },
  },
  microfonia: {
    param: 'gain',
    deltaDb: -3,
    text: 'reduzir o ganho em 3 dB',
    // automático: só quando o tom está CRESCENDO (severidade crítica)
    auto: { minActiveMs: 0, severity: 'critico' },
  },
  headroom: {
    param: 'gain',
    deltaDb: -2,
    text: 'reduzir o ganho em 2 dB',
    auto: null, // ainda não distorceu: só com o clique do operador
  },
};

export const actionFor = (alert) => ACTIONS[alert.ruleId] ?? null;

export const isToneRule = (alert) => String(alert.ruleId).startsWith('timbre-');

/**
 * O automático pode agir neste alerta agora?
 * Uma ação automática por alerta: se o problema continuar depois dela,
 * o alerta fica aberto e o operador decide o próximo passo.
 */
export function autoEligible(alert, spec, nowMs, alreadyActed) {
  if (!spec?.auto || alreadyActed) return false;
  if (!alert.active || !alert.present) return false;
  if (spec.auto.severity && alert.severity !== spec.auto.severity) return false;
  return nowMs - alert.startedAt >= spec.auto.minActiveMs;
}
