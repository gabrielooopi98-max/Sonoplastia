// Motor de regras: transforma MEDIÇÕES em ACHADOS.
//
// Cada regra é determinística: mesmas medições geram sempre a mesma
// conclusão. Cada achado carrega a evidência numérica que o gerou, para o
// operador (e futuramente a IA) saber exatamente de onde veio a recomendação.
//
// Formato de um achado:
//   { severity: 'critico' | 'atencao' | 'sugestao',
//     title, evidence: string[], action, note?, fix?, why? }
// fix = correção sugerida na mesa (ver fixes.js); why = por que acontece.
//
// onDelayMs / offDelayMs: histerese. A condição precisa persistir para o alerta
// aparecer e precisa sumir por um tempo para ele ser encerrado. Isso evita
// alertas "piscando".
//
// Há dois tipos de regra:
//   - CHANNEL_RULES: valem para qualquer canal (clipping, nível, microfonia);
//   - regras de timbre: vêm do perfil do instrumento (profiles.js) e são
//     avaliadas por evaluateToneRule().

import { CONFIG } from '../config.js';
import { fmtDb, fmtSignedDb, fmtHz, fmtEqHz, fmtNum } from '../dsp/units.js';
import { sumSince, countSince, maxSince, relativeBands } from './channel-state.js';
import { getProfile, rangeText, PROFILES } from './profiles.js';
import { toneFix, feedbackFix } from './fixes.js';

export const CHANNEL_RULES = [
  {
    id: 'clipping',
    label: 'Clipping',
    onDelayMs: 0,
    offDelayMs: 5000,
    appliesTo: () => true,
    evaluate(st, ctx) {
      const w = CONFIG.clip.windowSec;
      const events = sumSince(st.clipLog, ctx.t - w, 1);
      if (!events) return null;
      return {
        severity: 'critico',
        title: 'Clipping: o sinal está distorcendo',
        evidence: [
          `${events} evento(s) de clipping nos últimos ${w} s`,
          `Critério: ${CONFIG.clip.minConsecutive} ou mais amostras seguidas acima de −0,1 dBFS`,
        ],
        action: 'Reduza o ganho de entrada (GAIN) deste canal até os picos ficarem entre −12 e −6 dBFS.',
        note:
          ctx.settings.tapPoint === 'pos'
            ? 'A captura está marcada como pós-fader: confira também o fader e reforços de EQ deste canal.'
            : null,
      };
    },
  },
  {
    id: 'headroom',
    label: 'Pouca margem',
    onDelayMs: 0,
    offDelayMs: 5000,
    appliesTo: () => true,
    evaluate(st, ctx) {
      const { windowSec: w, minCount, peakDb } = CONFIG.headroom;
      if (sumSince(st.clipLog, ctx.t - CONFIG.clip.windowSec, 1) > 0) return null; // já é clipping
      const hot = countSince(st.hotLog, ctx.t - w);
      if (hot < minCount) return null;
      return {
        severity: 'atencao',
        title: 'Picos muito perto do limite',
        evidence: [
          `${hot} momentos com pico acima de ${fmtDb(peakDb, 0)}FS nos últimos ${w} s`,
          `Maior pico recente: ${fmtDb(maxSince(st.levelLog, ctx.t - w, 1))}FS`,
        ],
        action: 'Reduza um pouco o ganho (2 a 4 dB) para ter margem antes do clipping.',
      };
    },
  },
  {
    id: 'nivel-baixo',
    label: 'Sinal fraco',
    onDelayMs: 3000,
    offDelayMs: 3000,
    appliesTo: () => true,
    evaluate(st, ctx) {
      const { windowSec: w, maxPeakDb, minPresenceRatio } = CONFIG.lowLevel;
      if (st.firstT === null || ctx.t - st.firstT < w) return null; // janela ainda não cheia
      const present = sumSince(st.levelLog, ctx.t - w, 2);
      if (present / w < minPresenceRatio) return null;
      const maxPk = maxSince(st.levelLog, ctx.t - w, 1);
      if (maxPk >= maxPeakDb) return null;
      return {
        severity: 'sugestao',
        title: 'Sinal fraco na entrada',
        evidence: [
          `Maior pico nos últimos ${w} s: ${fmtDb(maxPk)}FS`,
          `Havia sinal em ${Math.round((present / w) * 100)}% desse tempo`,
        ],
        action:
          'Se esta é a fonte principal do canal, aumente o ganho de entrada até os picos chegarem perto de −12 dBFS. Ganho baixo deixa o ruído mais evidente ao compensar no fader.',
      };
    },
  },
  {
    id: 'microfonia',
    label: 'Possível microfonia',
    onDelayMs: 0,
    offDelayMs: 2000,
    appliesTo: (cfg) => getProfile(cfg.type).feedback,
    evaluate(st) {
      if (!st.feedbackSuspects.length) return null;
      const s = st.feedbackSuspects.reduce((a, b) => (b.levelDb > a.levelDb ? b : a));
      const growing = s.growthDb >= CONFIG.feedback.growthDb;
      return {
        severity: growing ? 'critico' : 'atencao',
        title: growing ? `Possível microfonia crescendo em ~${fmtHz(s.freq)}` : `Tom persistente suspeito em ~${fmtHz(s.freq)}`,
        evidence: [
          `Pico estreito ${fmtNum(s.prominence)} dB acima da vizinhança`,
          `Parado na mesma frequência há ${fmtNum(s.durationSec)} s`,
          `Variação de nível: ${fmtSignedDb(s.growthDb)}`,
          'Sem harmônicos: não se comporta como nota cantada ou tocada',
        ],
        action: `Abaixe o envio deste canal para o retorno ou PA mais próximo, ou corte 3 a 6 dB em ~${fmtHz(s.freq)} com filtro estreito (Q alto) no EQ do canal ou da saída.`,
        note: 'Detector automático: uma nota muito longa e pura pode enganá-lo. Confirme no ouvido.',
        fix: feedbackFix(s.freq, growing),
      };
    },
  },
  {
    id: 'zumbido',
    label: 'Zumbido elétrico (60 Hz)',
    onDelayMs: 1000,
    offDelayMs: 5000,
    appliesTo: (cfg) => getProfile(cfg.type).hum,
    evaluate(st, ctx) {
      const { windowSec: w, minRatio, minProminenceDb } = CONFIG.hum;
      const frames = st.humLog.length;
      // Janela precisa estar (quase) cheia: no mínimo 80% das análises de 5 s.
      if (frames < ((w * 1000) / CONFIG.analysisIntervalMs) * 0.8) return null;
      const ratio = sumSince(st.humLog, ctx.t - w, 1) / frames;
      if (ratio < minRatio) return null;
      const strong = (st.humLast ?? []).filter((r) => r.prominence >= minProminenceDb);
      if (!strong.length) return null;
      return {
        severity: 'atencao',
        title: 'Zumbido elétrico (60 Hz da rede)',
        evidence: [
          `Picos fixos em ${strong.map((r) => `${r.freq} Hz (+${fmtNum(r.prominence, 0)} dB)`).join(', ')} acima da vizinhança`,
          `Presente em ${Math.round(ratio * 100)}% das análises dos últimos ${w} s, inclusive nas pausas`,
          'Múltiplos exatos de 60 Hz, inclusive ímpares: não se comporta como nota cantada ou tocada',
        ],
        action:
          'Procure a causa antes de equalizar: cabo com defeito, instrumento ligado em tomada diferente da mesa (laço de terra) ou cabo de áudio junto de cabo de força. Em instrumentos, uma DI com "ground lift" costuma resolver.',
        fix: { kind: 'hum', freqs: strong.map((r) => r.freq) },
      };
    },
  },
];

/** O canal está com zumbido de 60 Hz agora? (mesmo critério da regra) */
export function humPresent(st) {
  const frames = st.humLog?.length ?? 0;
  if (frames < ((CONFIG.hum.windowSec * 1000) / CONFIG.analysisIntervalMs) * 0.8) return false;
  return sumSince(st.humLog, -Infinity, 1) / frames >= CONFIG.hum.minRatio;
}

/** Histerese das regras de timbre (iguais para todos os perfis). */
export const TONE_TIMING = { onDelayMs: CONFIG.bands.onDelayMs, offDelayMs: CONFIG.bands.offDelayMs };

/** Descrição do critério em texto (usada na evidência e na tela de Ajustes). */
export function describeToneRule(rule, profile) {
  const b = profile.bands[rule.band];
  const r = profile.bands[profile.ref];
  const dir = rule.cmp === 'above' ? 'acima de' : 'abaixo de';
  const extra = rule.requiresType ? ` Só quando há um canal de ${PROFILES[rule.requiresType].label.toLowerCase()}.` : '';
  return `${b.name} (${rangeText(b.range)}) ${dir} ${fmtSignedDb(rule.db, 0)} em relação a ${r.name.toLowerCase()} (${rangeText(r.range)}).${extra}`;
}

/** Janela em que uma microfonia recente ainda "contamina" a média de timbre (≈ 3 × tau). */
const FEEDBACK_MEMORY_SEC = 10;

/**
 * Avisos de medição contaminada: zumbido ou microfonia somam energia ao
 * espectro médio e podem gerar uma correção de timbre que não é de timbre.
 */
function toneNote(st, band, fix) {
  const fb = st.lastFeedback;
  if (
    fix?.kind === 'cut' &&
    fix.measured &&
    fb &&
    st.lastT - fb.t <= FEEDBACK_MEMORY_SEC &&
    Math.abs(Math.log2(fix.freq / fb.freq)) <= 1 / 3
  ) {
    return `Houve suspeita de microfonia em ~${fmtEqHz(fb.freq)} neste canal. Esse excesso pode ser a própria microfonia: resolva-a primeiro e veja se este aviso some.`;
  }
  // Zumbido soma energia em 60–240 Hz e infla a medição dessas regiões.
  if (band.range[0] < 250 && humPresent(st)) {
    return 'Há zumbido de 60 Hz neste canal e ele altera a medição do grave. Resolva o zumbido primeiro.';
  }
  return null;
}

/**
 * Avalia uma regra de timbre do perfil.
 * @returns {object|null} achado, ou null se está tudo dentro do critério
 */
export function evaluateToneRule(rule, profile, st, ctx) {
  if (rule.requiresType && !ctx.channels.some((c) => c.config.type === rule.requiresType)) return null;
  const rel = relativeBands(st, profile);
  const v = rel?.[rule.band];
  if (!Number.isFinite(v)) return null;
  const hit = rule.cmp === 'above' ? v > rule.db : v < rule.db;
  if (!hit) return null;

  const b = profile.bands[rule.band];
  const r = profile.bands[profile.ref];
  const fix = toneFix(rule, profile, st, v);
  const where =
    fix?.kind === 'cut'
      ? fix.measured && !fix.broad
        ? [`Ponto mais forte da região: ~${fmtEqHz(fix.freq)} (largura ≈ Q ${fmtNum(fix.q, 1)})`]
        : ['O excesso está espalhado pela região (sem um ponto único)']
      : [];
  return {
    severity: rule.severity,
    title: rule.title,
    fix,
    why: rule.why,
    note: toneNote(st, b, fix),
    evidence: [
      `${b.name} (${rangeText(b.range)}): ${fmtSignedDb(v)} em relação a ${r.name.toLowerCase()} (${rangeText(r.range)})`,
      ...where,
      'Nível médio de cada região, média de 3 s',
      `Limiar heurístico (${rule.cmp === 'above' ? 'acima de' : 'abaixo de'} ${fmtSignedDb(rule.db, 0)}), ainda não calibrado nesta igreja`,
      ...(rule.requiresType ? [`Há um canal de ${PROFILES[rule.requiresType].label.toLowerCase()} configurado`] : []),
    ],
    action: rule.action,
  };
}

export const GLOBAL_RULES = [
  {
    id: 'playback-alto',
    label: 'Playback × vozes',
    onDelayMs: 5000,
    offDelayMs: 5000,
    evaluate(ctx) {
      // Só faz sentido se o sinal capturado já passou pelo fader. Com captura
      // pré-fader, o nível no USB não diz nada sobre o equilíbrio na igreja.
      if (ctx.settings.tapPoint !== 'pos') return null;
      const live = ctx.channels.filter((c) => c.state.hasSignal && Number.isFinite(c.state.rmsSlowDb));
      const pb = live.filter((c) => c.config.type === 'playback');
      const vz = live.filter((c) => c.config.type === 'voz');
      if (!pb.length || !vz.length) return null;
      const loudest = (arr) => arr.reduce((a, b) => (b.state.rmsSlowDb > a.state.rmsSlowDb ? b : a));
      const p = loudest(pb);
      const v = loudest(vz);
      const diff = p.state.rmsSlowDb - v.state.rmsSlowDb;
      if (diff < CONFIG.balance.playbackOverVocalDb) return null;
      return {
        severity: 'atencao',
        title: 'Playback alto em relação às vozes',
        evidence: [
          `${p.config.name}: ${fmtDb(p.state.rmsSlowDb)}FS RMS (média de 3 s)`,
          `${v.config.name}: ${fmtDb(v.state.rmsSlowDb)}FS RMS (média de 3 s)`,
          `Diferença: ${fmtSignedDb(diff)} (RMS, não é loudness percebido)`,
        ],
        action: 'Abaixe o playback cerca de 3 dB ou suba a voz principal, e confirme no ouvido.',
      };
    },
  },
];
