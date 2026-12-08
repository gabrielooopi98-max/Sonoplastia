// Política de segurança do copiloto: TODA ação passa por aqui antes de
// chegar à mesa. É uma função pura (sem rede, sem tela), fácil de testar.
//
// Princípios:
//   - só reduz, nunca aumenta (a exceção é "desfazer", que volta ao valor
//     exato anterior e é tratado à parte);
//   - passos pequenos e limite total por canal;
//   - só mexe no que foi verificado nesta mesa;
//   - o automático respeita o operador e se desliga sozinho em caso de dúvida.

export const LIMITS = Object.freeze({
  params: Object.freeze(['gain', 'fader']), // nada além disso (nada de mute, master, EQ)
  maxStepDb: 3, // por ação
  maxTotalReductionDb: 6, // por canal, em relação ao valor antes da 1ª ação
  minIntervalPerChannelMs: 5000,
  autoRepeatPerChannelMs: 30_000, // depois de uma ação automática, o automático espera para mexer de novo no canal
  autoMaxActions: 6, // ações automáticas…
  autoWindowMs: 5 * 60_000, // …em 5 minutos; passou disso, o automático desliga
  operatorLockMs: 30_000, // operador mexeu no canal: automático fica longe dele
  heartbeatTimeoutMs: 3000, // análise de áudio parou de responder: automático desliga
  faderFloorDb: -40,
  maxChannels: 32,
});

/**
 * @param {{ch:number, param:string, deltaDb:number, origin:'operador'|'auto'}} a
 * @param {object} c contexto: mode, verified, now, channel {lastActionAt, lockUntil,
 *   baselineDb, lastAutoAt}, currentDb, autoCount, heartbeatFresh, connected, busy
 * @returns {{ok:true, targetDb:number} | {ok:false, reason:string}}
 */
export function checkAction(a, c) {
  const L = LIMITS;
  const no = (reason) => ({ ok: false, reason });

  if (!c.connected) return no('Mesa desconectada.');
  if (c.mode === 'off') return no('O copiloto está desligado.');
  if (a.origin !== 'auto' && a.origin !== 'operador') return no('Origem da ação inválida.');
  if (a.origin === 'auto' && c.mode !== 'auto') return no('O modo automático não está ativo.');
  if (!L.params.includes(a.param)) return no(`O copiloto não altera "${a.param}".`);
  if (!c.verified?.[a.param]) return no('Este controle ainda não foi verificado nesta mesa.');
  if (!Number.isInteger(a.ch) || a.ch < 0 || a.ch >= L.maxChannels) return no('Canal da mesa inválido.');
  if (!Number.isFinite(a.deltaDb) || a.deltaDb >= 0) return no('O copiloto só reduz níveis; nunca aumenta.');
  if (-a.deltaDb > L.maxStepDb + 1e-9) return no(`Passo máximo: ${L.maxStepDb} dB por ação.`);
  if (c.busy) return no('Outra ação está em andamento.');

  const ch = c.channel ?? {};
  if (ch.lastActionAt && c.now - ch.lastActionAt < L.minIntervalPerChannelMs) {
    return no('Aguarde alguns segundos entre ajustes no mesmo canal.');
  }
  if (a.origin === 'auto') {
    if (!c.heartbeatFresh) return no('A análise de áudio não está respondendo.');
    if (ch.lockUntil && c.now < ch.lockUntil) return no('O operador mexeu neste canal há pouco; o automático não interfere.');
    // Vale também com o ISA aberto em duas abas: cada aba tem seus alertas,
    // mas é o servidor que guarda quando o canal foi ajustado.
    if (ch.lastAutoAt && c.now - ch.lastAutoAt < L.autoRepeatPerChannelMs) {
      return no('O automático já ajustou este canal há pouco; aguardando você avaliar.');
    }
    if (c.autoCount >= L.autoMaxActions) return no('Limite de ações automáticas atingido.');
  }

  if (!Number.isFinite(c.currentDb)) return no('O valor atual não permite redução (fader fechado ou desconhecido).');
  const target = c.currentDb + a.deltaDb;
  const baseline = Number.isFinite(ch.baselineDb) ? ch.baselineDb : c.currentDb;
  if (baseline - target > L.maxTotalReductionDb + 1e-9) {
    return no(`Limite de ${L.maxTotalReductionDb} dB de redução neste canal já foi usado nesta sessão.`);
  }
  if (a.param === 'gain' && target < 0) return no('O ganho já está no mínimo.');
  if (a.param === 'fader' && target < L.faderFloorDb) return no(`O copiloto não baixa o fader abaixo de ${L.faderFloorDb} dB.`);

  return { ok: true, targetDb: target };
}
