// Testes automáticos do núcleo de análise (rode com: npm test).
//
// Usamos espectros SINTÉTICOS com resposta conhecida. Isto não é "simular a
// análise" para o usuário: é a forma de provar que o código calcula certo
// antes de confiarmos nele com áudio real.

import test from 'node:test';
import assert from 'node:assert/strict';
import { linToDb, powToDb, fmtDb, fmtHz } from '../js/dsp/units.js';
import { bandLevels } from '../js/dsp/bands.js';
import { findNarrowPeaks, FeedbackTracker } from '../js/dsp/feedback.js';
import { AlertManager } from '../js/analysis/alerts.js';
import { PROFILES, getProfile, suggestTypeFromName, rangeText } from '../js/analysis/profiles.js';
import { evaluateToneRule } from '../js/analysis/rules.js';
import { CONFIG } from '../js/config.js';

const N = CONFIG.fftSize / 2;
const BIN_HZ = 48000 / CONFIG.fftSize;

/** Piso de ruído em -100 dB com uma variação pequena e determinística. */
function noiseFloor() {
  const db = new Float32Array(N);
  for (let k = 0; k < N; k++) db[k] = -100 + 3 * Math.sin(k * 12.9898) * Math.cos(k * 4.1414);
  return db;
}

/** Desenha um tom (forma aproximada do lóbulo da janela Blackman). */
function addTone(db, bin, level) {
  const shape = [0, -6, -20, -45];
  for (let d = -3; d <= 3; d++) db[bin + d] = Math.max(db[bin + d], level + shape[Math.abs(d)]);
}

test('conversões em dB', () => {
  assert.equal(linToDb(1), 0);
  assert.ok(Math.abs(linToDb(0.5) - -6.0206) < 1e-3);
  assert.equal(powToDb(0), -Infinity);
  assert.equal(fmtDb(-6.02), '−6,0 dB');
  assert.equal(fmtHz(2500), '2,50 kHz');
});

test('nível por região separa graves de médios', () => {
  const db = noiseFloor();
  addTone(db, Math.round(1000 / BIN_HZ), -30); // 1 kHz = médios
  const p = bandLevels(db, BIN_HZ, { low: [80, 250], mid: [250, 4000] });
  assert.ok(powToDb(p.mid) - powToDb(p.low) > 40, 'médios deveriam dominar');
});

test('nível médio não depende da largura da região', () => {
  const db = new Float32Array(N).fill(-60); // espectro plano
  const p = bandLevels(db, BIN_HZ, { estreita: [100, 200], larga: [1000, 8000] });
  assert.ok(Math.abs(powToDb(p.estreita) - powToDb(p.larga)) < 0.01);
});

test('perfis: toda regra aponta para uma região que existe', () => {
  for (const p of Object.values(PROFILES)) {
    if (!p.bands) {
      assert.equal(p.rules.length, 0, `${p.id} tem regras mas não tem regiões`);
      continue;
    }
    assert.ok(p.bands[p.ref], `${p.id}: referência inexistente`);
    for (const r of p.rules) {
      assert.ok(p.bands[r.band], `${p.id}.${r.id}: região "${r.band}" inexistente`);
      assert.notEqual(r.band, p.ref, `${p.id}.${r.id}: compara a referência com ela mesma`);
      assert.ok(['above', 'below'].includes(r.cmp));
      if (r.requiresType) assert.ok(PROFILES[r.requiresType], `${p.id}.${r.id}: tipo exigido inexistente`);
    }
  }
  assert.equal(getProfile('tipo-que-nao-existe').id, 'outro');
  assert.equal(rangeText([250, 4000]), '250 Hz–4 kHz');
  assert.equal(rangeText([4000, 12000]), '4–12 kHz');
});

test('nome do canal sugere o tipo', () => {
  const cases = {
    'Bumbo': 'bumbo',
    'KICK': 'bumbo',
    'Violão Pedro': 'violao',
    'Caixa': 'caixa',
    'Hi-Hat': 'chimbal',
    'Chimbal': 'chimbal',
    'Baixo': 'baixo',
    'Teclado 1': 'teclado',
    'Órgão': 'teclado',
    'Guitarra base': 'guitarra',
    'Pastor': 'voz',
    'Back vocal 2': 'voz',
    'Retorno pregador': 'retorno',
    'Playback': 'playback',
    'Canal 7': null,
  };
  for (const [name, type] of Object.entries(cases)) assert.equal(suggestTypeFromName(name), type, name);
});

test('regra de timbre do bumbo: papelão acima do limiar gera achado', () => {
  const profile = PROFILES.bumbo;
  const rule = profile.rules.find((r) => r.id === 'papelao');
  const st = (papelaoDb) => ({
    profileId: 'bumbo',
    signalSec: 10,
    bandPow: { peso: 1, papelao: 10 ** (papelaoDb / 10), ataque: 10 ** (-20 / 10) },
  });
  const ctx = { channels: [] };
  assert.equal(evaluateToneRule(rule, profile, st(rule.db - 4), ctx), null, 'abaixo do limiar: sem alerta');
  const f = evaluateToneRule(rule, profile, st(rule.db + 4), ctx);
  assert.ok(f, 'acima do limiar: alerta');
  assert.match(f.evidence[0], /Papelão \(250–500 Hz\)/);
  assert.equal(evaluateToneRule(rule, profile, { ...st(rule.db + 4), signalSec: 1 }, ctx), null, 'pouco sinal: não opina');
});

test('regra do teclado só vale quando há baixo configurado', () => {
  const profile = PROFILES.teclado;
  const rule = profile.rules[0];
  const st = { profileId: 'teclado', signalSec: 10, bandPow: { sub: 10 ** ((rule.db + 5) / 10), medioGrave: 1 } };
  assert.equal(evaluateToneRule(rule, profile, st, { channels: [{ config: { type: 'voz' } }] }), null);
  assert.ok(evaluateToneRule(rule, profile, st, { channels: [{ config: { type: 'baixo' } }] }));
});

test('a referência de cada perfil não se sobrepõe às outras regiões', () => {
  // Comparar uma região com outra que a contém trava a escala (ver profiles.js).
  for (const p of Object.values(PROFILES)) {
    if (!p.bands) continue;
    const [r0, r1] = p.bands[p.ref].range;
    for (const b of p.bandList) {
      if (b.key === p.ref) continue;
      const [b0, b1] = b.range;
      assert.ok(b1 <= r0 || b0 >= r1, `${p.id}: ${b.key} se sobrepõe à referência`);
    }
  }
});

/**
 * Espectro médio de fala (ANSI S3.5, nível espectral em dB/Hz, valores
 * aproximados), com queda de 12 dB/oitava abaixo de 160 Hz.
 * `tweak(f)` permite somar dB em uma faixa para simular um problema.
 */
function speechBandPow(tweak = () => 0) {
  const f = [160, 200, 250, 315, 400, 500, 630, 800, 1000, 1250, 1600, 2000, 2500, 3150, 4000, 5000, 6300, 8000];
  const L = [32.4, 34.5, 34.8, 34.0, 34.6, 34.3, 32.1, 28.3, 25.0, 23.0, 20.2, 17.3, 13.2, 11.6, 9.3, 5.3, 2.6, 1.1];
  const db = new Float32Array(N);
  for (let k = 0; k < N; k++) {
    const fr = Math.max(k * BIN_HZ, 1);
    let v;
    if (fr <= f[0]) v = L[0] - 12 * Math.log2(f[0] / fr);
    else if (fr >= 8000) v = L.at(-1) - 6 * Math.log2(fr / 8000);
    else {
      let i = 0;
      while (f[i + 1] < fr) i++;
      v = L[i] + ((L[i + 1] - L[i]) * Math.log2(fr / f[i])) / Math.log2(f[i + 1] / f[i]);
    }
    db[k] = v - 100 + tweak(fr);
  }
  return bandLevels(db, BIN_HZ, PROFILES.voz.ranges);
}

test('voz típica não gera nenhum alerta de timbre; cada desvio gera o alerta certo', () => {
  const profile = PROFILES.voz;
  const fired = (bandPow) =>
    profile.rules
      .filter((r) => evaluateToneRule(r, profile, { profileId: 'voz', signalSec: 10, bandPow }, { channels: [] }))
      .map((r) => r.id);
  assert.deepEqual(fired(speechBandPow()), [], 'voz média não pode disparar nada');
  const boost = (f0, f1, dB) => (f) => (f >= f0 && f < f1 ? dB : 0);
  assert.deepEqual(fired(speechBandPow(boost(20, 80, 15))), ['ronco']);
  assert.deepEqual(fired(speechBandPow(boost(80, 250, 9))), ['graves']);
  assert.deepEqual(fired(speechBandPow(boost(1000, 4000, -10))), ['sem-presenca']);
  assert.deepEqual(fired(speechBandPow(boost(1000, 4000, 10))), ['estridente']);
  assert.deepEqual(fired(speechBandPow(boost(4000, 12000, -10))), ['abafada']);
  assert.deepEqual(fired(speechBandPow(boost(4000, 12000, 17))), ['sibilancia']);
});

test('detecta tom isolado e estima a frequência', () => {
  const db = noiseFloor();
  const bin = Math.round(2500 / BIN_HZ);
  addTone(db, bin, -40);
  const peaks = findNarrowPeaks(db, BIN_HZ, CONFIG.feedback);
  assert.equal(peaks.length, 1);
  assert.ok(Math.abs(peaks[0].freq - bin * BIN_HZ) < BIN_HZ);
  assert.ok(peaks[0].prominence > 40);
  assert.equal(peaks[0].harmonic, false);
});

test('nota com harmônicos é marcada como harmônica', () => {
  const db = noiseFloor();
  const f0 = Math.round(220 / BIN_HZ);
  addTone(db, f0, -40);
  addTone(db, f0 * 2, -46);
  addTone(db, f0 * 3, -50);
  const peaks = findNarrowPeaks(db, BIN_HZ, CONFIG.feedback);
  const fundamental = peaks.find((p) => p.bin === f0);
  assert.ok(fundamental, 'fundamental deveria ser encontrada');
  assert.equal(fundamental.harmonic, true);
});

test('tom abaixo do nível mínimo é ignorado', () => {
  const db = noiseFloor();
  addTone(db, 500, CONFIG.feedback.minLevelDb - 5);
  assert.equal(findNarrowPeaks(db, BIN_HZ, CONFIG.feedback).length, 0);
});

test('rastreador só suspeita depois de 1 s parado e sem harmônicos', () => {
  const tracker = new FeedbackTracker(CONFIG.feedback);
  const bin = 427;
  let suspects = [];
  for (let i = 0; i <= 12; i++) {
    const t = i * 0.1;
    suspects = tracker.update([{ bin, freq: bin * BIN_HZ, db: -50 + i * 0.5, prominence: 30, harmonic: false }], t);
    if (t < CONFIG.feedback.minDurationSec - 1e-9) assert.equal(suspects.length, 0, `cedo demais em t=${t}`);
  }
  assert.equal(suspects.length, 1);
  assert.ok(suspects[0].growthDb >= CONFIG.feedback.growthDb);

  const voice = new FeedbackTracker(CONFIG.feedback);
  let s2 = [];
  for (let i = 0; i <= 15; i++) s2 = voice.update([{ bin, freq: 0, db: -50, prominence: 30, harmonic: true }], i * 0.1);
  assert.equal(s2.length, 0, 'nota com harmônicos não é microfonia');
});

test('histerese: alerta exige persistência para abrir e para fechar', () => {
  const raised = [];
  const cleared = [];
  const m = new AlertManager({ onRaise: (a) => raised.push(a), onClear: (a) => cleared.push(a) });
  const timing = { onDelayMs: 1000, offDelayMs: 2000 };
  const f = { severity: 'atencao', title: 'x', evidence: [] };
  m.evaluate('k', f, 0, timing);
  m.evaluate('k', f, 500, timing);
  assert.equal(raised.length, 0);
  m.evaluate('k', f, 1000, timing);
  assert.equal(raised.length, 1);
  m.evaluate('k', null, 1500, timing);
  m.evaluate('k', null, 3000, timing);
  assert.equal(cleared.length, 0, 'ainda dentro do offDelay');
  m.evaluate('k', null, 3500, timing);
  assert.equal(cleared.length, 1);
  assert.equal(m.active().length, 0);
});

test('sweep encerra alertas de regras que deixaram de ser avaliadas', () => {
  const cleared = [];
  const m = new AlertManager({ onClear: (a) => cleared.push(a) });
  const timing = { onDelayMs: 0, offDelayMs: 1000 };
  m.evaluate('timbre-voz:0', { severity: 'sugestao', title: 'x', evidence: [] }, 0, timing);
  assert.equal(m.active().length, 1);
  m.sweep(new Set(), 500); // canal virou outro tipo: regra não roda mais
  assert.equal(cleared.length, 0, 'respeita a histerese');
  m.sweep(new Set(), 1500);
  assert.equal(cleared.length, 1);
});
