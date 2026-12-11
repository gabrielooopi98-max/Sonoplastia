// Revisão dos ajustes lidos da mesa, sem áudio: pontos que costumam causar
// problema num culto (filtro passa-altas desligado na voz, reforço grande de
// EQ em canal sujeito a microfonia, fader ou ganho nos extremos).
//
// Cuidados:
//   - só usa valores CONFERIDOS pelo operador (certeza 'confirmado');
//   - só olha canais com nome reconhecível (o tipo vem do nome, como nas
//     faixas do ISA: "VOZ PR" → Voz, "KICK" → Bumbo) e que NÃO estão mutados;
//   - tudo aqui é heurística de mixagem ao vivo: sugestão para conferir no
//     ouvido, nunca ordem. O ISA não muda nada na mesa.

import { getProfile, suggestTypeFromName } from './profiles.js';
import { fmtEqHz, fmtSignedDb } from '../dsp/units.js';
import { CERTAINTY } from '../mixer/snapshot.js';

/** Tipos em que filtro passa-altas no canal é prática comum. */
const HPF_TYPES = new Set(['voz', 'violao', 'guitarra', 'caixa', 'chimbal']);
export const REVIEW_LIMITS = Object.freeze({ eqBoostDb: 6, faderHighDb: 6, gainHighDb: 57 });

/** Frequência de HPF de referência do perfil (a mesma das correções de timbre). */
export function recommendedHpf(type) {
  return getProfile(type).rules.find((r) => r.fix?.kind === 'hpf')?.fix.freq ?? null;
}

/** Valor conferido de um parâmetro (ou undefined). */
export const sure = (snap, ch, param) => {
  const r = snap.get(ch, param);
  return r?.certainty === CERTAINTY.CONFIRMED ? r.value : undefined;
};

/**
 * @param {import('../mixer/snapshot.js').MixerSnapshot} snap retrato da mesa (app.mesa)
 * @returns {object[]} achados: {id, channel, name, type, severity, title, evidence[], action}
 */
export function reviewMixer(snap, channels = 32) {
  const out = [];
  for (let ch = 0; ch < channels; ch++) {
    const name = sure(snap, ch, 'name');
    const type = name ? suggestTypeFromName(name) : null;
    if (!type || sure(snap, ch, 'mute') !== false) continue;
    const profile = getProfile(type);
    const label = profile.label.toLowerCase();
    const who = `Nome na mesa: "${name}" (tipo ${label}, pelo nome)`;
    const add = (id, title, evidence, action) => out.push({ id, channel: ch, name, type, severity: 'sugestao', title, evidence: [who, ...evidence], action });

    const rec = HPF_TYPES.has(type) ? recommendedHpf(type) : null;
    const hpfOn = sure(snap, ch, 'hpf.on');
    const hpfHz = sure(snap, ch, 'hpf.freq');
    if (rec && hpfOn === false) {
      add('hpf-desligado', `HPF desligado em canal de ${label}`, ['Filtro passa-altas (HPF): desligado'], `Ligue o HPF em ~${fmtEqHz(rec)}. Ele tira ronco, pancadas e vazamento de grave que não fazem parte deste som.`);
    } else if (rec && hpfOn === true && hpfHz !== undefined && hpfHz < rec / 2) {
      add('hpf-baixo', `HPF muito baixo (${fmtEqHz(hpfHz)})`, [`HPF ligado em ${fmtEqHz(hpfHz)}; referência para ${label}: ~${fmtEqHz(rec)}`], `Suba o HPF devagar para perto de ${fmtEqHz(rec)}, ouvindo o canal em solo: pare quando o som começar a afinar.`);
    }

    if (profile.feedback && sure(snap, ch, 'eq.on') === true) {
      let big = null;
      for (let k = 1; k <= 4; k++) {
        const g = sure(snap, ch, `eq.${k}.gain`);
        const f = sure(snap, ch, `eq.${k}.freq`);
        if (g !== undefined && f !== undefined && g >= REVIEW_LIMITS.eqBoostDb && (!big || g > big.g)) big = { k, g, f };
      }
      if (big) {
        add('eq-reforco', `Reforço grande no EQ: ${fmtSignedDb(big.g, 1)} em ${fmtEqHz(big.f)}`, [`EQ ligado; banda ${big.k}: ${fmtSignedDb(big.g, 1)} em ${fmtEqHz(big.f)}`, `Referência: reforços acima de +${REVIEW_LIMITS.eqBoostDb} dB em ${label} aproximam a microfonia`], 'Tente deixar esse reforço em +3 dB ou menos. Se ainda faltar, corte o que sobra em outra região ou ajuste a posição do microfone.');
      }
    }

    const fader = sure(snap, ch, 'fader');
    if (fader !== undefined && fader >= REVIEW_LIMITS.faderHighDb) {
      add('fader-alto', `Fader alto (${fmtSignedDb(fader, 1)})`, [`Fader: ${fmtSignedDb(fader, 1)} (0 dB é a posição de referência)`], 'Fader muito acima de 0 dB costuma indicar ganho de entrada baixo. Suba o ganho (GAIN) e traga o fader para perto de 0 dB.');
    }
    const gain = sure(snap, ch, 'gain');
    if (gain !== undefined && gain >= REVIEW_LIMITS.gainHighDb) {
      add('ganho-alto', `Ganho quase no máximo (${gain} dB)`, [`Ganho: ${gain} dB (máximo da mesa: 60 dB)`], 'Confira o cabo, o +48 V (microfone condensador precisa dele) e a distância do microfone. Com o ganho no máximo, o ruído fica alto e sobra pouca margem contra microfonia.');
    }
  }
  return out;
}
