// Ajustes da mesa nas anotações do assistente.
//
// Quando um canal de áudio do ISA (entrada USB) está ligado a um canal da mesa
// (Mesa → Canais analisados pelo áudio), as anotações desse canal ganham:
//   - uma linha de evidência com os ajustes atuais lidos da mesa;
//   - uma observação que adapta o conselho, mas SÓ com valores conferidos.
// Nada aqui cria nem esconde alerta: isso continua sendo papel das medições.

import { fmtEqHz, fmtNum, fmtSignedDb } from '../dsp/units.js';
import { CERTAINTY } from '../mixer/snapshot.js';
import { chNum } from '../ui/channel-types.js';

const sure = (snap, ch, p) => {
  const r = snap.get(ch, p);
  return r?.certainty === CERTAINTY.CONFIRMED ? r.value : undefined;
};

export const fmtFader = (v) => (v <= -120 ? '−∞' : `${fmtNum(v, 1)} dB`);

/** "Na mesa (CH05 · VOZ PR): ganho 32 dB · fader −5,0 dB · HPF 100 Hz · EQ lig." ou null. */
export function mixerLine(snap, ch) {
  const used = [];
  const get = (p) => {
    const r = snap.get(ch, p);
    if (r) used.push(r);
    return r?.value;
  };
  const parts = [];
  if (get('mute') === true) parts.push('MUTADO');
  const gain = get('gain');
  if (gain !== undefined) parts.push(`ganho ${gain} dB`);
  const fader = get('fader');
  if (fader !== undefined) parts.push(`fader ${fmtFader(fader)}`);
  const hpf = get('hpf.on');
  if (hpf !== undefined) {
    const hz = hpf ? get('hpf.freq') : undefined;
    parts.push(hpf ? `HPF ${hz !== undefined ? fmtEqHz(hz) : 'lig.'}` : 'HPF desl.');
  }
  const eq = get('eq.on');
  if (eq !== undefined) parts.push(eq ? 'EQ lig.' : 'EQ desl.');
  if (!parts.length) return null;
  const name = snap.get(ch, 'name')?.value;
  const pending = used.some((r) => r.certainty !== CERTAINTY.CONFIRMED);
  return `Na mesa (CH${chNum(ch)}${name ? ` · ${name}` : ''}): ${parts.join(' · ')}${pending ? ' (leitura ainda não conferida)' : ''}`;
}

/** Banda de EQ conferida mais perto de freq (dentro de maxOct oitavas) com ganho de pelo menos 1 dB. */
function nearBand(snap, ch, freq, maxOct) {
  if (sure(snap, ch, 'eq.on') !== true || !Number.isFinite(freq)) return null;
  let best = null;
  for (let k = 1; k <= 4; k++) {
    const g = sure(snap, ch, `eq.${k}.gain`);
    const f = sure(snap, ch, `eq.${k}.freq`);
    if (g === undefined || f === undefined || Math.abs(g) < 1) continue;
    const d = Math.abs(Math.log2(f / freq));
    if (d <= maxOct && (!best || d < best.d)) best = { k, g, f, d };
  }
  return best;
}

const bandText = (b) => `${b.g > 0 ? 'reforço' : 'corte'} de ${fmtSignedDb(b.g, 1)} em ${fmtEqHz(b.f)} (banda ${b.k})`;

/** Observação que adapta o conselho ao que a mesa tem agora (só valores conferidos). */
export function mixerNote(snap, ch, ruleId, fix) {
  if (ruleId === 'microfonia') {
    if (sure(snap, ch, 'mute') === true) return 'Este canal está mutado na mesa: o apito captado aqui vem de outro microfone ou do retorno, não da saída deste canal.';
    const b = nearBand(snap, ch, fix?.freq, 1 / 3);
    if (b && b.g > 0) return `O EQ deste canal na mesa tem ${bandText(b)}, perto do apito: desfaça esse reforço primeiro.`;
    return null;
  }
  const gain = sure(snap, ch, 'gain');
  if (ruleId === 'clipping' || ruleId === 'headroom') {
    if (gain === undefined) return null;
    if (gain <= 0) return 'O ganho já está no mínimo (0 dB) na mesa: ligue o PAD, se houver, ou baixe o volume na fonte.';
    const [lo, hi] = ruleId === 'clipping' ? [3, 6] : [2, 4];
    return `Na mesa, o ganho está em ${gain} dB: comece tirando ${lo} a ${hi} dB (para ~${Math.max(0, gain - hi)}–${Math.max(0, gain - lo)} dB).`;
  }
  if (ruleId === 'nivel-baixo') {
    if (gain === undefined) return null;
    if (gain >= 55) return `O ganho já está em ${gain} dB na mesa, perto do máximo (60 dB): antes de subir mais, confira o cabo, o +48 V e a distância do microfone.`;
    return `Na mesa, o ganho está em ${gain} dB: há espaço para subir (máximo 60 dB).`;
  }
  if (!ruleId?.startsWith('timbre-') || !fix) return null;
  if (fix.kind === 'hpf') {
    const on = sure(snap, ch, 'hpf.on');
    const hz = sure(snap, ch, 'hpf.freq');
    if (on === false) return 'O HPF deste canal está desligado na mesa.';
    if (on === true && hz !== undefined) {
      return hz >= fix.freq * 0.9
        ? `O HPF já está ligado em ${fmtEqHz(hz)} na mesa. Se o grave continua alto, o excesso está acima dele: confira o EQ e a posição do microfone.`
        : `O HPF está ligado em ${fmtEqHz(hz)} na mesa: suba para perto de ${fmtEqHz(fix.freq)}.`;
    }
    return null;
  }
  if (fix.kind === 'cut' || fix.kind === 'boost') {
    if (sure(snap, ch, 'eq.on') === false) return 'O EQ deste canal está desligado na mesa: ligue-o para aplicar o ajuste.';
    const b = nearBand(snap, ch, fix.freq, 1 / 2);
    if (!b) return null;
    if (fix.kind === 'cut') {
      return b.g > 0
        ? `Na mesa já há um ${bandText(b)}, perto deste excesso: comece tirando esse reforço.`
        : `Na mesa já há um ${bandText(b)} nesta região: aprofunde esse corte em vez de usar outra banda.`;
    }
    return b.g < 0
      ? `Na mesa há um ${bandText(b)} nesta região: desfaça esse corte antes de reforçar.`
      : `Na mesa já há um ${bandText(b)}: se ainda falta, confira a posição do microfone antes de reforçar mais.`;
  }
  return null;
}

/**
 * Junta o contexto da mesa a um achado de um canal ligado à mesa.
 * Devolve um NOVO achado (o original não é alterado).
 */
export function withMixerContext(finding, snap, mixerCh, ruleId) {
  if (!finding || !snap || !Number.isInteger(mixerCh)) return finding;
  const line = mixerLine(snap, mixerCh);
  const note = mixerNote(snap, mixerCh, ruleId, finding.fix);
  if (!line && !note) return finding;
  return {
    ...finding,
    evidence: line ? [...finding.evidence, line] : finding.evidence,
    note: [finding.note, note].filter(Boolean).join(' ') || null,
  };
}
