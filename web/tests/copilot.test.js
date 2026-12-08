// Testes do copiloto: protocolo, política de segurança e integração com o
// SIMULADOR de mesa. Rodar: npm test
//
// Lembrete: passar aqui prova que as peças do ISA conversam entre si do jeito
// planejado. NÃO prova que a Axios 32 real usa o mesmo mapa — isso só a
// verificação guiada, na mesa de verdade, confirma.

import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { crc16, buildFrame, FrameParser, CODECS, paramId, CMD } from '../server/axios/protocol.js';
import { checkAction, LIMITS } from '../server/copilot/policy.js';
import { MixerSimulator } from '../server/axios/simulator.js';
import { CopilotService } from '../server/copilot/service.js';
import { createApi } from '../server/api.js';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const bytes = (s) => [...s].map((c) => c.charCodeAt(0));

// ------------------------------------------------------------- protocolo

test('CRC-16/MODBUS confere com o valor de referência', () => {
  assert.equal(crc16(bytes('123456789')), 0x4b37);
});

test('quadro: monta e lê de volta, mesmo partido e com lixo no meio', () => {
  const f = buildFrame(CMD.SET, [0x01, 0x02, 0x03, 0x04]);
  assert.equal(f[0], 0x80);
  assert.equal(f[1], 4 + 3);
  const p = new FrameParser();
  assert.deepEqual(p.push(new Uint8Array([0x13, 0x37, ...f.slice(0, 3)])), []);
  const out = p.push(f.slice(3));
  assert.equal(out.length, 1);
  assert.equal(out[0].cmd, CMD.SET);
  assert.deepEqual([...out[0].payload], [1, 2, 3, 4]);
});

test('quadro com CRC errado é descartado', () => {
  const f = buildFrame(CMD.READ, [0, 0x48, 0, 5]);
  f[4] ^= 0xff;
  assert.deepEqual(new FrameParser().push(f), []);
});

test('fader: conversão de dB e preservação do bit 15', () => {
  const c = CODECS.fader;
  assert.equal(c.toDb(1200), 0);
  assert.equal(c.toDb(0), -Infinity);
  assert.equal(c.fromDb(-10, 0x8000 | 1200), 0x8000 | 1100);
  assert.equal(c.fromDb(-10, 1200), 1100);
  assert.ok(c.same(0x8000 | 1100, 1100));
  assert.ok(!c.plausible(1400));
  assert.equal(paramId(1, 'fader'), 0x42 + 0x3e + 0x0a);
});

// -------------------------------------------------------------- política

const ctx = (over = {}) => ({
  connected: true,
  mode: 'assist',
  verified: { gain: true, fader: true },
  now: 100_000,
  channel: null,
  currentDb: 30,
  autoCount: 0,
  heartbeatFresh: true,
  busy: false,
  ...over,
});
const act = (over = {}) => ({ ch: 0, param: 'gain', deltaDb: -3, origin: 'operador', ...over });

test('política: redução válida é aceita', () => {
  assert.deepEqual(checkAction(act(), ctx()), { ok: true, targetDb: 27 });
});

test('política: nunca aumenta, passo máximo e limite total', () => {
  assert.equal(checkAction(act({ deltaDb: +2 }), ctx()).ok, false);
  assert.equal(checkAction(act({ deltaDb: -4 }), ctx()).ok, false);
  const r = checkAction(act(), ctx({ currentDb: 26, channel: { baselineDb: 30 } }));
  assert.equal(r.ok, false);
  assert.match(r.reason, /6 dB/);
});

test('política: bloqueios de modo, verificação e parâmetro', () => {
  assert.equal(checkAction(act(), ctx({ mode: 'off' })).ok, false);
  assert.equal(checkAction(act(), ctx({ verified: { fader: true } })).ok, false);
  assert.equal(checkAction(act({ param: 'mute' }), ctx()).ok, false);
  assert.equal(checkAction(act({ origin: 'auto' }), ctx({ mode: 'assist' })).ok, false);
  assert.equal(checkAction(act({ ch: 32 }), ctx()).ok, false);
});

test('política: automático respeita operador, análise e cota', () => {
  const auto = act({ origin: 'auto' });
  assert.equal(checkAction(auto, ctx({ mode: 'auto' })).ok, true);
  assert.equal(checkAction(auto, ctx({ mode: 'auto', channel: { lockUntil: 100_500 } })).ok, false);
  // o operador (assistido) pode agir mesmo com o canal "travado" para o automático
  assert.equal(checkAction(act(), ctx({ channel: { lockUntil: 100_500 } })).ok, true);
  assert.equal(checkAction(auto, ctx({ mode: 'auto', heartbeatFresh: false })).ok, false);
  assert.equal(checkAction(auto, ctx({ mode: 'auto', autoCount: LIMITS.autoMaxActions })).ok, false);
  // segunda ação automática no mesmo canal logo depois (ex.: duas abas abertas)
  assert.equal(checkAction(auto, ctx({ mode: 'auto', channel: { lastAutoAt: 100_000 - 10_000 } })).ok, false);
  assert.equal(checkAction(auto, ctx({ mode: 'auto', channel: { lastAutoAt: 100_000 - 31_000 } })).ok, true);
  // o operador (clique em Aplicar) não espera esse intervalo
  assert.equal(checkAction(act(), ctx({ channel: { lastAutoAt: 100_000 - 10_000 } })).ok, true);
});

test('política: piso do fader e fader fechado', () => {
  assert.equal(checkAction(act({ param: 'fader' }), ctx({ currentDb: -38 })).ok, false);
  assert.equal(checkAction(act({ param: 'fader' }), ctx({ currentDb: -Infinity })).ok, false);
  assert.equal(checkAction(act(), ctx({ channel: { lastActionAt: 99_000 } })).ok, false);
});

// ---------------------------------------------- integração com o simulador

async function setup() {
  const sim = new MixerSimulator();
  const port = await sim.start(0);
  const dir = mkdtempSync(path.join(tmpdir(), 'isa-copiloto-'));
  const svc = new CopilotService({ dataDir: dir });
  await svc.connect('127.0.0.1', port);
  const done = async () => {
    svc.shutdown();
    await sim.stop();
    await sleep(50);
    rmSync(dir, { recursive: true, force: true });
  };
  return { sim, svc, dir, port, done };
}

async function verifyAll(svc, answers = [true, true, true]) {
  await svc.verifyStart({ chA: 20, chB: 21, confirmUnused: true });
  for (const ok of answers) {
    assert.equal(svc.wizard.phase, 'asking', svc.wizard.message ?? '');
    await svc.verifyAnswer(ok);
    if (!ok) break;
  }
}

test('integração: conexão lê modelo, nomes e confere o mapa', async () => {
  const { svc, done } = await setup();
  try {
    const s = svc.snapshot();
    assert.equal(s.connected, true);
    assert.equal(s.simulator, true);
    assert.equal(s.mapCheck.ok, true);
    assert.equal(s.channels[0].name, 'VOZ 1');
    assert.equal(s.channels[0].gainDb, 24);
    assert.equal(s.mode, 'off');
    assert.throws(() => svc.setMode('assist'), /verificação/);
  } finally {
    await done();
  }
});

test('integração: verificação guiada mexe, pergunta e restaura', async () => {
  const { sim, svc, dir, done } = await setup();
  try {
    const fA = paramId(20, 'fader');
    const gA = paramId(20, 'gain');
    const before = [sim.getValue(fA), sim.getValue(gA)];
    await svc.verifyStart({ chA: 20, chB: 21, confirmUnused: true });
    assert.equal(svc.wizard.phase, 'asking');
    assert.equal(CODECS.fader.toDb(sim.getValue(fA)), -20); // fader fechado → teste em −20 dB
    await svc.verifyAnswer(true);
    assert.equal(sim.getValue(fA), before[0]); // voltou
    await svc.verifyAnswer(true);
    await svc.verifyAnswer(true);
    assert.equal(svc.wizard.phase, 'done');
    assert.deepEqual(svc.verification.params, { fader: true, gain: true });
    assert.deepEqual([sim.getValue(fA), sim.getValue(gA)], before);
    const saved = JSON.parse(readFileSync(path.join(dir, 'verificacao-mesa.json'), 'utf8'));
    assert.ok(saved['AXIOS32 SIMULADOR|SIM-1.0']);
  } finally {
    await done();
  }
});

test('integração: resposta "não" reprova e não salva nada', async () => {
  const { svc, done } = await setup();
  try {
    await verifyAll(svc, [true, false]);
    assert.equal(svc.wizard.phase, 'failed');
    assert.equal(svc.verification, null);
    assert.throws(() => svc.setMode('assist'));
  } finally {
    await done();
  }
});

test('integração: assistido aplica com rampa, confere e desfaz', async () => {
  const { sim, svc, done } = await setup();
  try {
    await verifyAll(svc);
    svc.setMode('assist');
    const g0 = paramId(0, 'gain');
    sim.log.length = 0;
    const r = await svc.requestAction({ ch: 0, param: 'gain', deltaDb: -3, origin: 'operador', reason: 'teste' });
    assert.equal(r.ok, true, r.reason);
    assert.equal(sim.getValue(g0), 21);
    assert.deepEqual(sim.log.map((x) => x.raw), [23, 22, 21]); // rampa de 1 em 1 dB
    const again = await svc.requestAction({ ch: 0, param: 'gain', deltaDb: -3, origin: 'operador' });
    assert.equal(again.ok, false); // intervalo mínimo entre ajustes no canal
    const u = await svc.undo(r.action.id);
    assert.equal(u.ok, true, u.reason);
    assert.equal(sim.getValue(g0), 24);
    assert.equal((await svc.requestAction({ ch: 1, param: 'gain', deltaDb: +3, origin: 'operador' })).ok, false);
  } finally {
    await done();
  }
});

test('integração: não desfaz por cima de um ajuste do operador', async () => {
  const { sim, svc, done } = await setup();
  try {
    await verifyAll(svc);
    svc.setMode('assist');
    const f2 = paramId(2, 'fader');
    const r = await svc.requestAction({ ch: 2, param: 'fader', deltaDb: -2, origin: 'operador' });
    assert.equal(r.ok, true, r.reason);
    sim.setValue(f2, 1000); // operador mexeu depois
    await sleep(100);
    const u = await svc.undo(r.action.id);
    assert.equal(u.ok, false);
    assert.equal(sim.getValue(f2), 1000);
  } finally {
    await done();
  }
});

test('integração: automático exige análise, respeita operador e desliga no vigia', async () => {
  const { sim, svc, done } = await setup();
  try {
    await verifyAll(svc);
    assert.throws(() => svc.setMode('auto', { confirm: true }), /análise/);
    svc.heartbeat({ analysisRunning: true });
    assert.throws(() => svc.setMode('auto'), /Confirme/);
    svc.setMode('auto', { confirm: true });

    sim.setValue(paramId(3, 'gain'), 20); // operador mexeu no canal 4
    await sleep(100);
    const locked = await svc.requestAction({ ch: 3, param: 'gain', deltaDb: -3, origin: 'auto' });
    assert.equal(locked.ok, false);
    assert.match(locked.reason, /operador/);

    const ok = await svc.requestAction({ ch: 4, param: 'gain', deltaDb: -3, origin: 'auto' });
    assert.equal(ok.ok, true, ok.reason);

    svc.heartbeatAt = Date.now() - 10_000; // a aba do navegador parou
    await sleep(700);
    assert.equal(svc.mode, 'off');
  } finally {
    await done();
  }
});

test('integração: botão de parar desliga e interrompe', async () => {
  const { sim, svc, done } = await setup();
  try {
    await verifyAll(svc);
    svc.setMode('assist');
    const p = svc.requestAction({ ch: 5, param: 'fader', deltaDb: -3, origin: 'operador' });
    await sleep(60);
    svc.panic();
    const r = await p;
    assert.equal(r.ok, false);
    assert.equal(svc.mode, 'off');
    const raw = sim.getValue(paramId(5, 'fader'));
    assert.ok(raw > 1100 && raw < 1130, `a rampa deveria ter parado no meio (valor ${raw})`);
  } finally {
    await done();
  }
});

test('integração: queda da mesa desliga o copiloto', async () => {
  const { sim, svc, done } = await setup();
  try {
    await verifyAll(svc);
    svc.setMode('assist');
    await sim.stop();
    await sleep(200);
    assert.equal(svc.connected, false);
    assert.equal(svc.mode, 'off');
  } finally {
    await done();
  }
});

// ---------------------------------------------------- proteção da API

test('API: recusa outro Host, POST sem origem ou sem JSON', async () => {
  const svc = new CopilotService({ dataDir: mkdtempSync(path.join(tmpdir(), 'isa-api-')) });
  const server = http.createServer();
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;
  const api = createApi(svc, { port });
  server.on('request', async (req, res) => {
    if (!(await api(req, res, new URL(req.url, 'http://x').pathname))) res.writeHead(404).end();
  });
  const call = (method, p, headers = {}, body) =>
    new Promise((resolve, reject) => {
      const req = http.request({ host: '127.0.0.1', port, method, path: p, headers }, (res) => {
        res.resume();
        res.on('end', () => resolve(res.statusCode));
      });
      req.on('error', reject);
      req.end(body);
    });
  const good = { Origin: `http://127.0.0.1:${port}`, 'Content-Type': 'application/json' };
  try {
    assert.equal(await call('GET', '/api/state', { Host: 'evil.example:80' }), 403);
    assert.equal(await call('GET', '/api/state'), 200);
    assert.equal(await call('POST', '/api/copilot/panic', { 'Content-Type': 'application/json' }, '{}'), 403);
    assert.equal(await call('POST', '/api/copilot/panic', { ...good, Origin: 'http://evil.example' }, '{}'), 403);
    assert.equal(await call('POST', '/api/copilot/panic', { ...good, 'Content-Type': 'text/plain' }, '{}'), 415);
    assert.equal(await call('POST', '/api/copilot/panic', good, '{}'), 200);
    assert.equal(await call('POST', '/api/copilot/mode', good, '{"mode":"auto","confirm":true}'), 409);
  } finally {
    svc.shutdown();
    server.close();
  }
});
