// Conexão só de leitura com a Duonn Axios 32 (js/mixer/axios32).
//
// Quadros "reais" abaixo vêm de uma gravação da página web de uma Duonn
// Axios 16E (mesmo protocolo) e do programa oficial da Axios 32. O resto usa
// a MESA SINTÉTICA (tests/sim): dados inventados, não a mesa da igreja.

import test from 'node:test';
import assert from 'node:assert/strict';
import * as proto from '../js/mixer/axios32/protocol.js';
import { crc16, infoRequest, readRequest, nameRequest, assertReadRequest, FrameParser, decodeInfo, decodePairs, decodeName, CMD } from '../js/mixer/axios32/protocol.js';
import { channelId, identify, idPlan, decodeChannel, plausibility, decodeFader, decodeFreq, CHANNEL_FIELDS, INPUTS } from '../js/mixer/axios32/map.js';
import { Axios32Connection, PHASE, ipKind, parseAddress, startTicker } from '../js/mixer/axios32/connection.js';
import { Axios32Source, groupOf, VERIFY_GROUPS } from '../js/mixer/axios32/source.js';
import { MixerSnapshot } from '../js/mixer/snapshot.js';
import { assertReadOnly, pull } from '../js/mixer/sources.js';
import { reviewMixer } from '../js/analysis/mixer-review.js';
import { mixerLine, mixerNote, withMixerContext } from '../js/analysis/mixer-context.js';
import { SyntheticAxios32, frameOf } from './sim/axios32-sintetico.mjs';

const bytes = (hex) => Uint8Array.from(hex.split(/\s+/).filter(Boolean).map((h) => parseInt(h, 16)));
const hex = (u8) => [...u8].map((b) => b.toString(16).padStart(2, '0')).join(' ');

// ---------------------------------------------------------------- protocolo

test('protocolo: CRC e pedidos batem com quadros reais', () => {
  assert.equal(hex(infoRequest()), '80 04 00 00 25 68'); // gravação da página web da Axios 16E
  assert.equal(hex(readRequest([1])), '80 05 06 00 01 d3 04'); // idem
  const app32 = bytes('80 05 06 00 00 13 c5'); // quadro pronto dentro do programa oficial da Axios 32
  assert.equal(crc16(app32, 5), 0x13c5);
  const resp = bytes('80 07 06 00 01 00 00 bf 42'); // resposta real da 16E
  assert.equal(crc16(resp, 7), 0xbf42);
  assert.equal(hex(nameRequest(5)).slice(0, 11), '80 04 2e 05');
});

test('protocolo: só existem pedidos de leitura (a lista de funções é conferida)', () => {
  assert.deepEqual(Object.keys(proto).sort(), [
    'CMD', 'FrameParser', 'MAX_ID', 'MAX_IDS_PER_READ', 'NAME_SLOTS', 'PORT',
    'assertReadRequest', 'crc16', 'decodeInfo', 'decodeName', 'decodePairs', 'infoRequest', 'nameRequest', 'readRequest',
  ]);
  for (const f of [infoRequest(), readRequest([0x4b, 0x4c]), nameRequest(63)]) assert.ok([0x00, 0x06, 0x2e].includes(f[2]));
});

test('protocolo: assertReadRequest recusa escrita, CRC errado e pedidos fora do padrão', () => {
  const set = frameOf(0x03, [0x00, 0x4b, 0x04, 0xb0]); // "gravar fader": exatamente o que o ISA NUNCA pode enviar
  assert.throws(() => assertReadRequest(set), /não é de leitura/);
  for (const cmd of [0x01, 0x11, 0x25, 0x2f, 0x39, 0x3a, 0x46, 0x72]) assert.throws(() => assertReadRequest(frameOf(cmd, [0])), /não é de leitura/);
  const broken = infoRequest();
  broken[5] ^= 1;
  assert.throws(() => assertReadRequest(broken), /CRC/);
  assert.throws(() => assertReadRequest(frameOf(0x00, [1])), /INFO/);
  assert.throws(() => assertReadRequest(frameOf(0x2e, [64])), /NAME/);
  assert.throws(() => assertReadRequest(frameOf(0x06, [0, 0])), /fora da faixa/);
  assert.throws(() => readRequest(Array.from({ length: 61 }, (_, i) => i + 1)), /1 a 60/);
  assert.throws(() => readRequest([0x16e7]), /inválido/);
  assert.throws(() => nameRequest(64), /inválido/);
});

test('protocolo: separa quadros partidos, juntos e com lixo no meio', () => {
  const info = bytes('80 11 00 00 e0 01 3a 01 41 58 49 4f 53 31 36 45 00 27 67'); // INFO real da 16E
  const read = bytes('80 07 06 00 01 00 00 bf 42');
  const p = new FrameParser();
  assert.deepEqual(p.push(info.subarray(0, 7)), []);
  const a = p.push(Uint8Array.from([...info.subarray(7), 0x13, 0x37, ...read]));
  assert.equal(a.length, 2);
  assert.deepEqual(decodeInfo(a[0].data), { family: 0xe001, model: 0x3a, variant: 0x01, name: 'AXIOS16E' });
  assert.deepEqual(decodePairs(a[1].data), [[1, 0]]);
  assert.equal(p.stats.skippedBytes, 2);
  const bad = Uint8Array.from(read);
  bad[5] = 9;
  assert.equal(p.push(Uint8Array.from([...bad, ...read])).length, 1, 'quadro com CRC errado é descartado, o próximo é lido');
  assert.ok(p.stats.badCrc >= 1);
  const long = new Uint8Array(264);
  long.set([0x80, 0xff, 0xff]);
  const c = crc16(long, 262);
  long[262] = c >> 8;
  long[263] = c & 0xff;
  assert.equal(p.push(Uint8Array.from([...long, ...read])).length, 1, 'quadro longo é pulado inteiro');
  assert.equal(p.stats.ignoredLong, 1);
  assert.deepEqual(decodeName(Uint8Array.from([3, 0x56, 0x4f, 0x5a, 0x01, 0x20, 0, 0x41])), { index: 3, name: 'VOZ' });
});

// ---------------------------------------------------------------- mapa

test('mapa: IDs da Axios 32 e conversões', () => {
  assert.equal(channelId(0, 0x0c), 0x4b);
  assert.equal(channelId(31, 0x43), 0x93a);
  assert.ok(identify({ family: 0xe001, model: 0x27, variant: 1, name: 'AXIOS32' }).ok);
  assert.match(identify({ family: 0xe001, model: 0x3a, variant: 1, name: 'AXIOS16E' }).label, /16E/);
  assert.equal(identify(null).ok, false);
  assert.equal(decodeFader(0), -120);
  assert.equal(decodeFader(1200), 0);
  assert.equal(decodeFader(1300), 10);
  assert.equal(decodeFader(1150 | 0x8000), -5);
  assert.equal(decodeFader(1400), undefined, '+20 dB não existe no fader');
  assert.equal(decodeFreq(0x8000 | 800), 80);
  assert.equal(decodeFreq(120), 120);
  assert.ok(Number.isNaN(decodeFreq(0xffff)), 'bit 15 com valor acima de 100 Hz: leitura errada');
  const { fast, slow } = idPlan();
  assert.equal(fast.length, INPUTS * 3);
  assert.equal(fast.length + slow.length, INPUTS * CHANNEL_FIELDS.length);
  assert.equal(new Set([...fast, ...slow]).size, fast.length + slow.length, 'nenhum ID repetido');
});

test('mapa: valor fora da faixa não entra e conta contra a plausibilidade', () => {
  const sim = new SyntheticAxios32({ channels: { 0: { gain: 32, 'hpf.on': true, 'hpf.freq': 80, 'eq.3.gain': 4.5, 'eq.3.freq': 2500 } } });
  const raw = new Map();
  for (const id of [...idPlan().fast, ...idPlan().slow]) raw.set(id, sim.raw(id));
  const ch0 = decodeChannel(raw, 0);
  assert.deepEqual(ch0.invalid, []);
  assert.equal(ch0.values.gain, 32);
  assert.equal(ch0.values['hpf.freq'], 80);
  assert.equal(ch0.values['eq.3.gain'], 4.5);
  assert.equal(ch0.values.mute, false);
  assert.equal(plausibility(raw).ratio, 1);
  raw.set(channelId(0, 0x08), 200); // ganho 200 dB: impossível
  assert.deepEqual(decodeChannel(raw, 0).invalid, ['gain']);
  for (const id of raw.keys()) raw.set(id, 0xffff);
  assert.ok(plausibility(raw).ratio < 0.2, 'mapa errado: quase tudo fora da faixa');
});

// ---------------------------------------------------------------- conexão

class FakeClock {
  t = 1_000_000;
  seq = 0;
  tasks = [];
  now = () => this.t;
  setTimeout = (fn, ms = 0) => this.#add(fn, ms, 0);
  setInterval = (fn, ms) => this.#add(fn, ms, ms);
  clearTimeout = (id) => {
    this.tasks = this.tasks.filter((x) => x.id !== id);
  };
  clearInterval = this.clearTimeout;
  #add(fn, ms, every) {
    const id = ++this.seq;
    this.tasks.push({ id, at: this.t + ms, fn, every });
    return id;
  }
  async advance(ms) {
    const end = this.t + ms;
    for (;;) {
      await settle();
      this.tasks.sort((a, b) => a.at - b.at || a.id - b.id);
      const next = this.tasks[0];
      if (!next || next.at > end) break;
      this.t = next.at;
      if (next.every) next.at += next.every;
      else this.tasks.shift();
      next.fn();
    }
    this.t = end;
    await settle();
  }
}
const settle = () => new Promise((r) => setImmediate(r));

/** Worker de mentira para o relógio: dispara pelo relógio falso, como o ticker-worker.js. */
function fakeWorkerFor(clock, { fail = false } = {}) {
  const made = [];
  class FakeWorker {
    constructor(url) {
      this.url = String(url);
      this.terminated = false;
      made.push(this);
      if (fail) clock.setTimeout(() => this.onerror?.({}), 1);
    }
    postMessage(ms) {
      this.ms = ms;
      if (!fail) this.timer = clock.setInterval(() => !this.terminated && this.onmessage?.({ data: 0 }), ms);
    }
    terminate() {
      this.terminated = true;
      clock.clearInterval(this.timer);
    }
  }
  return { FakeWorker, made };
}

function rig({ sim = new SyntheticAxios32(), perm = 'granted', autoOpen = true, construct, tickEvery, WorkerImpl } = {}) {
  const clock = new FakeClock();
  const sockets = [];
  class FakeWS {
    constructor(url) {
      if (construct) construct(url);
      this.url = url;
      this.readyState = 0;
      this.sent = [];
      this.mute = false; // true = a mesa para de responder
      sockets.push(this);
      if (autoOpen) clock.setTimeout(() => this.open(), 5);
    }
    open() {
      this.readyState = 1;
      this.onopen?.();
    }
    send(b) {
      const f = Uint8Array.from(b);
      this.sent.push(f);
      const reply = sim.reply(f);
      if (reply && !this.mute) clock.setTimeout(() => this.readyState === 1 && this.onmessage?.({ data: reply.buffer.slice(0) }), 3);
    }
    push(f) {
      this.onmessage?.({ data: Uint8Array.from(f).buffer });
    }
    close(code = 1006) {
      if (this.readyState === 3) return;
      this.readyState = 3;
      clock.setTimeout(() => this.onclose?.({ code }), 1);
    }
  }
  const status = { state: perm, onchange: null };
  const permissions = { query: async ({ name }) => (name === 'local-network' ? status : Promise.reject(new TypeError('x'))) };
  // tickEvery: imita o Chrome segurando os timers da página (aba escondida): todo setInterval vira `tickEvery` ms.
  const timers = tickEvery ? { setTimeout: clock.setTimeout, clearTimeout: clock.clearTimeout, setInterval: (fn) => clock.setInterval(fn, tickEvery), clearInterval: clock.clearInterval } : clock;
  const conn = new Axios32Connection({ WebSocketImpl: FakeWS, timers, now: clock.now, permissions, WorkerImpl });
  return { conn, clock, sockets, sim, status };
}

test('conexão: identifica, lê nomes e ajustes e fica pronta, enviando SÓ pedidos de leitura', async () => {
  const sim = new SyntheticAxios32({ channels: { 2: { mute: true, gain: 41, fader: -7.5 } } });
  const { conn, clock, sockets } = rig({ sim });
  const fases = [];
  conn.subscribe((k) => k === 'status' && fases.push(conn.status.phase));
  assert.ok(conn.connect('192.168.0.50'));
  await clock.advance(10_000);
  assert.equal(sockets[0].url, 'ws://192.168.0.50:8088/');
  assert.equal(conn.status.phase, PHASE.READY, conn.status.detail);
  assert.deepEqual(fases.slice(0, 4), [PHASE.CONNECTING, PHASE.IDENTIFYING, PHASE.LOADING, PHASE.READY]);
  assert.equal(conn.channel(0).name, 'VOZ PR');
  assert.deepEqual([conn.channel(2).values.mute, conn.channel(2).values.gain, conn.channel(2).values.fader], [true, 41, -7.5]);
  assert.deepEqual(sim.violations, []);
  for (const f of sockets[0].sent) assert.doesNotThrow(() => assertReadRequest(f));
  assert.equal(sim.requests.info, 1);
  assert.equal(sim.requests.name, INPUTS);
});

test('conexão: ritmo baixo depois da leitura inicial e nenhuma resposta aos avisos da mesa', async () => {
  const { conn, clock, sockets, sim } = rig();
  conn.connect('10.0.0.119');
  await clock.advance(10_000);
  const ws = sockets[0];
  const before = ws.sent.length;
  await clock.advance(20_000);
  const perSec = (ws.sent.length - before) / 20;
  assert.ok(perSec <= 5, `pedidos por segundo: ${perSec}`);
  assert.ok(perSec >= 2, 'continua lendo (a mesa derruba cliente parado)');
  // Mudança feita "no AX Control": a mesa avisa (0x25) e o ISA só atualiza.
  const n = ws.sent.length;
  ws.push(sim.change(4, 'mute', true));
  assert.equal(conn.channel(4).values.mute, true);
  assert.equal(ws.sent.length, n, 'nada é enviado em resposta ao aviso');
  assert.equal(conn.stats.changed, 1);
  assert.deepEqual(sim.violations, []);
});

test('conexão: mesa que não é Axios 32 → para e não lê ajustes', async () => {
  const { conn, clock, sim } = rig({ sim: new SyntheticAxios32({ model: 0x3a, name: 'AXIOS16E' }) });
  conn.connect('192.168.1.20');
  await clock.advance(5000);
  assert.equal(conn.status.phase, PHASE.ERROR);
  assert.equal(conn.status.code, 'modelo');
  assert.match(conn.status.detail, /16E/);
  assert.equal(sim.requests.read, 0);
  await clock.advance(60_000);
  assert.equal(sim.requests.info, 1, 'não tenta de novo sozinho');
});

test('conexão: valores fora das faixas → para de ler (mapa não serve)', async () => {
  const sim = new SyntheticAxios32();
  sim.rawOverride = () => 0xfff0;
  const { conn, clock } = rig({ sim });
  conn.connect('192.168.1.20');
  await clock.advance(15_000);
  assert.equal(conn.status.code, 'mapa-incompativel');
  assert.equal(conn.ready, false);
});

test('conexão: navegador bloqueia (IP público vindo de https) → explica e não insiste', async () => {
  const { conn, clock, sockets } = rig({
    construct: () => {
      throw Object.assign(new Error('An insecure WebSocket connection may not be initiated from a page loaded over HTTPS.'), { name: 'SecurityError' });
    },
  });
  conn.connect('172.14.30.1');
  await clock.advance(1000);
  assert.equal(conn.status.code, 'bloqueado-https');
  assert.match(conn.status.detail, /cabo de rede/);
  assert.equal(sockets.length, 0);
});

test('conexão: permissão de rede local negada → explica; liberou → conecta sozinho', async () => {
  const { conn, clock, sockets, status } = rig({ perm: 'denied', autoOpen: false });
  conn.connect('192.168.0.50');
  await clock.advance(10);
  sockets[0].close(1006);
  await clock.advance(10);
  assert.equal(conn.status.code, 'rede-local-negada');
  status.state = 'granted';
  status.onchange();
  await clock.advance(10);
  assert.equal(sockets.length, 2);
  sockets[1].open();
  await clock.advance(10_000);
  assert.equal(conn.status.phase, PHASE.READY);
});

test('conexão: mesa calada → derruba e tenta de novo; Desconectar limpa tudo', async () => {
  const { conn, clock, sockets } = rig();
  conn.connect('192.168.0.50');
  await clock.advance(10_000);
  assert.equal(conn.ready, true);
  sockets[0].mute = true;
  await clock.advance(7000);
  assert.equal(conn.status.phase, PHASE.WAITING);
  assert.equal(conn.status.code, 'sem-resposta');
  await clock.advance(3000);
  assert.equal(sockets.length, 2, 'nova tentativa');
  await clock.advance(10_000);
  assert.equal(conn.ready, true);
  conn.disconnect();
  assert.equal(conn.status.phase, PHASE.IDLE);
  assert.equal(conn.raw.size, 0);
  assert.equal(sockets[1].readyState, 3);
  await clock.advance(60_000);
  assert.equal(sockets.length, 2, 'desconectado não volta sozinho');
});

test('relógio atrasado (aba escondida, timer da página a cada 1 s): leitura inicial termina e nada fica parado', async () => {
  const { conn, clock, sockets, sim } = rig({ tickEvery: 1000 });
  conn.connect('192.168.0.50');
  await clock.advance(40_000);
  assert.equal(conn.status.phase, PHASE.READY, conn.status.detail);
  assert.equal(conn.tickSource, 'pagina');
  const ws = sockets[0];
  const before = ws.sent.length;
  // Mudanças na mesa SEM aviso 0x25: só aparecem se o ISA continuar lendo tudo.
  sim.channels[3]['hpf.on'] = true;
  sim.channels[3].name = 'CORAL';
  await clock.advance(70_000);
  const perSec = (ws.sent.length - before) / 70;
  assert.ok(perSec <= 5, `pedidos por segundo: ${perSec}`);
  assert.ok(perSec >= 2, `continua lendo: ${perSec}`);
  assert.equal(conn.channel(3).values['hpf.on'], true, 'leitura lenta (HPF, EQ...) continua');
  assert.equal(conn.channel(3).name, 'CORAL', 'nomes continuam');
  assert.equal(conn.stats.lost, 0);
  assert.deepEqual(sim.violations, []);
  assert.equal(sockets.length, 1, 'a conexão não caiu');
});

test('relógio: usa o Worker quando existe; se ele falhar, volta para o timer da página', async () => {
  const clock = new FakeClock();
  let n = 0;
  const ok = fakeWorkerFor(clock);
  const t1 = startTicker(() => n++, 100, { timers: clock, WorkerImpl: ok.FakeWorker });
  assert.equal(t1.kind, 'worker');
  assert.match(ok.made[0].url, /ticker-worker\.js$/);
  assert.equal(ok.made[0].ms, 100);
  await clock.advance(1000);
  assert.equal(n, 10);
  t1.stop();
  assert.equal(ok.made[0].terminated, true);
  await clock.advance(1000);
  assert.equal(n, 10, 'parado não dispara');

  n = 0;
  let fellBack = 0;
  const bad = fakeWorkerFor(clock, { fail: true });
  const t2 = startTicker(() => n++, 100, { timers: clock, WorkerImpl: bad.FakeWorker, onFallback: () => fellBack++ });
  await clock.advance(1000);
  assert.equal(t2.kind, 'pagina');
  assert.equal(fellBack, 1);
  assert.ok(n >= 9, `timer da página assumiu: ${n}`);
  t2.stop();
  const m = n;
  await clock.advance(1000);
  assert.equal(n, m);

  // Erro do Worker depois de parar: não pode deixar timer órfão.
  n = 0;
  const late = fakeWorkerFor(clock, { fail: true });
  const t3 = startTicker(() => n++, 100, { timers: clock, WorkerImpl: late.FakeWorker });
  t3.stop();
  await clock.advance(1000);
  assert.equal(n, 0);

  // Worker que nem constrói (bloqueado): timer da página na hora.
  const t4 = startTicker(() => {}, 100, { timers: clock, WorkerImpl: class { constructor() { throw new Error('bloqueado'); } } });
  assert.equal(t4.kind, 'pagina');
  t4.stop();
  assert.equal(startTicker(() => {}, 100, { timers: clock, WorkerImpl: undefined }).kind, 'pagina');
});

test('conexão com o relógio no Worker: lê normalmente; Desconectar encerra o Worker', async () => {
  // O Worker falso precisa do relógio do rig, que só existe depois: a classe passada adia a criação.
  const holder = {};
  const { conn, clock, sim } = rig({
    WorkerImpl: class {
      constructor(url) {
        return new holder.FakeWorker(url);
      }
    },
  });
  const fw = fakeWorkerFor(clock);
  holder.FakeWorker = fw.FakeWorker;
  conn.connect('192.168.0.50');
  await clock.advance(10_000);
  assert.equal(conn.status.phase, PHASE.READY, conn.status.detail);
  assert.equal(conn.tickSource, 'worker');
  assert.equal(fw.made.length, 1);
  assert.deepEqual(sim.violations, []);
  conn.disconnect();
  assert.equal(fw.made[0].terminated, true);
  assert.equal(conn.tickSource, null);
});

test('conexão: "tentar de novo agora" só age quando a mesa caiu e o ISA está esperando', async () => {
  const { conn, clock, sockets } = rig();
  conn.connect('192.168.0.50');
  await clock.advance(10_000);
  assert.equal(conn.retryNow(), false, 'conectada: nada a fazer');
  sockets[0].mute = true;
  await clock.advance(7000);
  assert.equal(conn.status.phase, PHASE.WAITING);
  assert.equal(sockets.length, 1);
  assert.equal(conn.retryNow(), true);
  await clock.advance(10);
  assert.equal(sockets.length, 2, 'tentou na hora, sem esperar o intervalo');
  await clock.advance(10_000);
  assert.equal(conn.ready, true);
  conn.disconnect();
  assert.equal(conn.retryNow(), false, 'desconectado pelo operador: não reconecta');
  await clock.advance(60_000);
  assert.equal(sockets.length, 2);
});

test('conexão: endereços', () => {
  assert.equal(ipKind('192.168.0.50'), 'privado');
  assert.equal(ipKind('10.0.0.119'), 'privado');
  assert.equal(ipKind('172.20.1.1'), 'privado');
  assert.equal(ipKind('172.14.30.1'), 'publico', 'Wi-Fi da própria mesa: fora das faixas privadas');
  assert.equal(ipKind('127.0.0.1'), 'loopback');
  assert.equal(ipKind('300.1.1.1'), null);
  assert.deepEqual(parseAddress(' 192.168.0.50 '), { host: '192.168.0.50', port: 8088 });
  assert.deepEqual(parseAddress('127.0.0.1:18088'), { host: '127.0.0.1', port: 18088 });
  assert.equal(parseAddress('axios32'), null);
  assert.equal(parseAddress('192.168.0.50:99999'), null);
});

// ---------------------------------------------------------------- retrato, revisão e anotações

async function readyConn(channels) {
  const r = rig({ sim: new SyntheticAxios32({ channels }) });
  r.conn.connect('192.168.0.50');
  await r.clock.advance(10_000);
  assert.equal(r.conn.ready, true);
  return r;
}

test('fonte da mesa: só leitura; o que confere vira "confirmado", o que não confere sai', async () => {
  const { conn } = await readyConn();
  let checks = {};
  const ok = new Axios32Source(conn, () => checks, 'confirmado');
  const hip = new Axios32Source(conn, () => checks, 'hipotese');
  assert.doesNotThrow(() => assertReadOnly(ok));
  const snap = new MixerSnapshot();
  pull(snap, ok);
  pull(snap, hip);
  assert.equal(snap.get(0, 'name').certainty, 'hipotese');
  assert.equal(snap.get(0, 'fader').certainty, 'hipotese');
  checks = { nomes: 'confere', basico: 'confere', hpf: 'nao-confere' };
  pull(snap, ok);
  pull(snap, hip);
  assert.equal(snap.get(0, 'name').certainty, 'confirmado');
  assert.equal(snap.get(0, 'gain').certainty, 'confirmado');
  assert.equal(snap.get(0, 'eq.on').certainty, 'hipotese');
  assert.equal(snap.get(0, 'hpf.on'), undefined, 'grupo que não confere não entra no retrato');
  assert.equal(snap.value('mesa', 'channels'), 32);
  assert.deepEqual(VERIFY_GROUPS.map((g) => g.id), ['nomes', 'basico', 'hpf', 'eq', 'dinamica', 'outros']);
  for (const f of CHANNEL_FIELDS) assert.ok(groupOf(f.key), `grupo de ${f.key}`);
  conn.disconnect();
  pull(snap, ok);
  pull(snap, hip);
  assert.equal(snap.get(0, 'gain'), undefined, 'sem conexão, nada da mesa no retrato');
});

const MESA_OK = { id: 'mesa-ok', kind: 'mesa', certainty: 'confirmado' };
const MESA_HIP = { id: 'mesa-hip', kind: 'mesa', certainty: 'hipotese' };
const ch = (i, o) => Object.entries(o).map(([param, value]) => ({ scope: i, param, value }));

test('revisão da mesa: aponta HPF desligado na voz e reforço grande; ignora mutado e não conferido', () => {
  const s = new MixerSnapshot();
  s.apply(MESA_OK, [
    ...ch(0, { name: 'VOZ PR', mute: false, 'hpf.on': false, 'eq.on': true, 'eq.3.gain': 8, 'eq.3.freq': 3000, gain: 30, fader: 0 }),
    ...ch(1, { name: 'VOZ 2', mute: true, 'hpf.on': false }),
    ...ch(2, { name: 'KICK', mute: false, 'hpf.on': false, fader: 8, gain: 58 }),
    ...ch(3, { name: 'CH 4', mute: false, 'hpf.on': false }),
  ]);
  s.apply(MESA_HIP, ch(4, { name: 'VIOLAO', mute: false, 'hpf.on': false }));
  const r = reviewMixer(s);
  const ids = r.map((x) => `${x.channel}:${x.id}`);
  assert.deepEqual(ids, ['0:hpf-desligado', '0:eq-reforco', '2:fader-alto', '2:ganho-alto']);
  assert.match(r[0].action, /100 Hz/);
  assert.match(r[1].title, /\+8,0 dB em 3,0 kHz/);
});

test('anotações: linha da mesa sempre; conselho adaptado só com valor conferido', () => {
  const s = new MixerSnapshot();
  s.apply(MESA_OK, ch(4, { name: 'VOZ PR', mute: false, gain: 32, fader: -5, 'hpf.on': true, 'hpf.freq': 100, 'eq.on': true, 'eq.3.gain': 4, 'eq.3.freq': 2500 }));
  assert.equal(mixerLine(s, 4), 'Na mesa (CH05 · VOZ PR): ganho 32 dB · fader −5,0 dB · HPF 100 Hz · EQ lig.');
  assert.match(mixerNote(s, 4, 'clipping'), /ganho está em 32 dB: comece tirando 3 a 6 dB \(para ~26–29 dB\)/);
  assert.match(mixerNote(s, 4, 'microfonia', { kind: 'notch', freq: 2600 }), /\+4,0 dB em 2,5 kHz \(banda 3\), perto do apito/);
  assert.match(mixerNote(s, 4, 'timbre-voz-ronco', { kind: 'hpf', freq: 100 }), /já está ligado em 100 Hz/);
  assert.match(mixerNote(s, 4, 'timbre-voz-estridente', { kind: 'cut', freq: 2700 }), /comece tirando esse reforço/);
  s.apply(MESA_OK, ch(4, { mute: true }));
  assert.match(mixerNote(s, 4, 'microfonia', { kind: 'notch', freq: 2600 }), /mutado na mesa/);

  const h = new MixerSnapshot();
  h.apply(MESA_HIP, ch(0, { gain: 32, 'hpf.on': false }));
  assert.match(mixerLine(h, 0), /\(leitura ainda não conferida\)$/);
  assert.equal(mixerNote(h, 0, 'clipping'), null, 'hipótese não muda conselho');

  const finding = { severity: 'critico', title: 'Clipping', evidence: ['3 eventos'], action: 'Reduza o ganho.', note: null };
  const out = withMixerContext(finding, s, 4, 'clipping');
  assert.equal(out.evidence.length, 2);
  assert.match(out.note, /32 dB/);
  assert.equal(finding.evidence.length, 1, 'o achado original não muda');
  assert.equal(withMixerContext(null, s, 4, 'clipping'), null);
});
