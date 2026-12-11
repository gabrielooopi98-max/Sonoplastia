// Escala do fader da fileira de canais (tela Mesa). Só desenho: nada aqui é
// enviado à mesa.

import test from 'node:test';
import assert from 'node:assert/strict';
import { faderPos } from '../js/ui/mesa-strips.js';

test('fader: −∞ embaixo, +10 dB em cima, 0 dB a ~3/4 do curso', () => {
  assert.equal(faderPos(-120), 0);
  assert.equal(faderPos(10), 1);
  assert.equal(faderPos(0), 0.77);
});

test('fader: a posição sempre sobe junto com o dB (sem saltos para trás)', () => {
  let last = -1;
  for (let db = -120; db <= 10; db += 0.1) {
    const p = faderPos(db);
    assert.ok(p >= last && p >= 0 && p <= 1, `posição ${p} em ${db} dB`);
    last = p;
  }
});

test('fader: valor ausente ou fora da faixa não quebra o desenho', () => {
  assert.equal(faderPos(undefined), 0);
  assert.equal(faderPos(NaN), 0);
  assert.equal(faderPos(-200), 0);
  assert.equal(faderPos(50), 1);
});
