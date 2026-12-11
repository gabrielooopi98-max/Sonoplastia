// Retrato da mesa (js/mixer). Os valores "da mesa" aqui são de TESTE: provam
// as regras do retrato, não dizem nada sobre a Duonn Axios 32.

import test from 'node:test';
import assert from 'node:assert/strict';
import { MixerSnapshot, paramUnit } from '../js/mixer/snapshot.js';
import { OperatorSource, assertReadOnly, pull } from '../js/mixer/sources.js';

const OPERADOR = { id: 'operador', kind: 'operador', certainty: 'informado' };
const MESA_OK = { id: 'mesa-teste', kind: 'mesa', certainty: 'confirmado' };
const MESA_HIP = { id: 'mesa-hipotese', kind: 'mesa', certainty: 'hipotese' };

test('retrato: cada valor guarda fonte, certeza e horário', () => {
  const s = new MixerSnapshot();
  s.apply(OPERADOR, [{ scope: 0, param: 'name', value: 'Voz Pastor' }], 1000);
  assert.deepEqual(
    { ...s.get(0, 'name') },
    { scope: 0, param: 'name', value: 'Voz Pastor', source: 'operador', sourceId: 'operador', certainty: 'informado', at: 1000 },
  );
  assert.equal(s.value(0, 'fader'), undefined, 'o que ninguém informou fica desconhecido');
  assert.equal(s.channelCount(), undefined);
});

test('retrato: confirmado > informado > hipótese, e a divergência fica visível', () => {
  const s = new MixerSnapshot();
  s.apply(MESA_HIP, [{ scope: 2, param: 'name', value: 'CH3' }], 1);
  s.apply(OPERADOR, [{ scope: 2, param: 'name', value: 'Violão' }], 2);
  assert.equal(s.value(2, 'name'), 'Violão', 'informado vence hipótese, mesmo chegando depois');
  s.apply(MESA_OK, [{ scope: 2, param: 'name', value: 'VIOLAO' }], 3);
  assert.equal(s.value(2, 'name'), 'VIOLAO');
  assert.equal(s.get(2, 'name').certainty, 'confirmado');
  assert.ok(s.conflict(2, 'name'));
  assert.deepEqual(s.versions(2, 'name').map((v) => v.certainty), ['confirmado', 'informado', 'hipotese']);
  s.apply(MESA_HIP, [{ scope: 2, param: 'name', value: 'X' }], 9);
  assert.equal(s.value(2, 'name'), 'VIOLAO', 'hipótese mais nova não derruba o confirmado');
});

test('retrato: mesma certeza, vale o mais recente; avisa só quando o valor efetivo muda', () => {
  const s = new MixerSnapshot();
  const vistos = [];
  const parar = s.subscribe((ch) => vistos.push(...ch.map((c) => `${c.scope}.${c.param}: ${c.before?.value ?? '—'} → ${c.after?.value ?? '—'}`)));
  s.apply(MESA_OK, [{ scope: 0, param: 'fader', value: -10 }], 1);
  s.apply(MESA_OK, [{ scope: 0, param: 'fader', value: -10 }], 2); // igual: sem aviso
  s.apply(MESA_OK, [{ scope: 0, param: 'fader', value: -5 }], 3);
  parar();
  s.apply(MESA_OK, [{ scope: 0, param: 'fader', value: 0 }], 4);
  assert.deepEqual(vistos, ['0.fader: — → -10', '0.fader: -10 → -5']);
  assert.equal(s.value(0, 'fader'), 0);
});

test('retrato: sync tira o que a fonte deixou de informar', () => {
  const s = new MixerSnapshot();
  s.sync(OPERADOR, [{ scope: 0, param: 'name', value: 'Bumbo' }, { scope: 0, param: 'type', value: 'bumbo' }]);
  const ch = s.sync(OPERADOR, [{ scope: 0, param: 'type', value: 'bumbo' }]);
  assert.equal(s.value(0, 'name'), undefined);
  assert.equal(ch.length, 1);
  assert.equal(ch[0].after, null);
});

test('retrato: recusa parâmetro desconhecido, valor inválido e certeza indevida (tudo ou nada)', () => {
  const s = new MixerSnapshot();
  assert.throws(() => s.apply(MESA_OK, [{ scope: 0, param: 'fader', value: -3 }, { scope: 0, param: 'fadr', value: 1 }]), /desconhecido/);
  assert.equal(s.value(0, 'fader'), undefined, 'nada da lista entrou');
  assert.throws(() => s.apply(MESA_OK, [{ scope: 0, param: 'gain', value: NaN }]), /inválido/);
  assert.throws(() => s.apply(MESA_OK, [{ scope: -1, param: 'gain', value: 1 }]), /Escopo/);
  assert.throws(() => s.apply({ id: 'x', kind: 'operador', certainty: 'confirmado' }, []), /informado/);
  assert.throws(() => s.apply({ id: 'x', kind: 'mesa', certainty: 'informado' }, []), /confirmado/);
  assert.equal(paramUnit(0, 'eq.3.freq'), 'Hz');
  assert.equal(paramUnit(0, 'send.aux12'), 'dB');
  assert.equal(paramUnit('mesa', 'fader'), null);
});

test('retrato: parâmetros disponíveis e JSON para a análise', () => {
  const s = new MixerSnapshot();
  s.apply(MESA_OK, [{ scope: 'mesa', param: 'channels', value: 32 }, { scope: 1, param: 'mute', value: true }], 5);
  s.apply(OPERADOR, [{ scope: 0, param: 'type', value: 'voz' }, { scope: 'mesa', param: 'caps.hpf', value: true }], 6);
  assert.equal(s.channelCount(), 32);
  assert.deepEqual(s.available(), { mesa: { channels: 'confirmado', 'caps.hpf': 'informado' }, canal: { mute: 'confirmado', type: 'informado' } });
  const j = s.toJSON();
  assert.equal(j.version, 1);
  assert.deepEqual(j.canais.map((c) => c.index), [0, 1]);
  assert.equal(j.canais[1].mute.value, true);
  assert.equal(j.mesa.channels.source, 'mesa');
  assert.deepEqual(Object.keys(s.channel(1)), ['mute']);
});

test('fontes: só de leitura; método com cara de escrita é recusado', () => {
  assert.throws(() => assertReadOnly({ id: 'x' }), /read/);
  assert.throws(() => assertReadOnly({ id: 'x', read: () => [], sendCommand() {} }), /sendCommand/);
  assert.throws(() => assertReadOnly({ id: 'x', read: () => [], setFader() {} }), /setFader/);
  class Rede {
    read() {
      return [];
    }
    write() {}
  }
  assert.throws(() => assertReadOnly(Object.assign(new Rede(), { id: 'rede' })), /write/);
  assert.doesNotThrow(() => assertReadOnly({ id: 'ok', read: () => [], watch: () => () => {} }));
});

test('fonte do operador: só entra o que foi digitado, nunca os valores padrão', () => {
  const configs = [{ name: 'Canal 1', type: 'outro' }, { name: 'Voz Pastor', type: 'voz' }, { name: ' ', type: 'violao' }];
  const settings = { tapPoint: 'pos', mixer: { hpf: 'sim', peq: 'naosei', geq: 'nao' } };
  const src = new OperatorSource(() => configs, () => settings);
  assert.deepEqual(src.read(), [
    { scope: 1, param: 'name', value: 'Voz Pastor' },
    { scope: 1, param: 'type', value: 'voz' },
    { scope: 2, param: 'type', value: 'violao' },
    { scope: 'mesa', param: 'caps.hpf', value: true },
    { scope: 'mesa', param: 'caps.geq', value: false },
    { scope: 'mesa', param: 'tapPoint', value: 'pos' },
  ]);
  settings.tapPoint = 'naosei';
  assert.ok(!src.read().some((u) => u.param === 'tapPoint'));
  settings.tapPoint = 'pre'; // padrão do ISA, ninguém escolheu
  assert.ok(!src.read().some((u) => u.param === 'tapPoint'));
  settings.tapPointChosen = true;
  assert.ok(src.read().some((u) => u.param === 'tapPoint' && u.value === 'pre'));
});

test('fonte do operador: dados salvos estranhos (nome numérico, canal vazio) não derrubam nada', () => {
  const configs = [null, { name: 42, type: 7 }, { name: 'Baixo', type: 'baixo' }];
  const s = new MixerSnapshot();
  assert.doesNotThrow(() => pull(s, new OperatorSource(() => configs, () => null)));
  assert.deepEqual(Object.keys(s.toJSON().canais[0]), ['index', 'name', 'type']);
  assert.equal(s.value(2, 'name'), 'Baixo');
});

test('fonte do operador no retrato: renomear atualiza; voltar ao padrão apaga', () => {
  const configs = [{ name: 'Bumbo', type: 'bumbo' }];
  const s = new MixerSnapshot();
  const src = new OperatorSource(() => configs, () => ({}));
  pull(s, src, 1);
  assert.equal(s.value(0, 'name'), 'Bumbo');
  configs[0] = { name: 'Canal 1', type: 'outro' };
  const ch = pull(s, src, 2);
  assert.equal(s.value(0, 'name'), undefined);
  assert.equal(ch.length, 2);
});
