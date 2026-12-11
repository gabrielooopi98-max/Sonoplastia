// MESA SINTÉTICA para testes: responde como a Duonn Axios 32 responderia aos
// pedidos de leitura do ISA, com DADOS INVENTADOS. Não é a mesa real e não diz
// nada sobre a mesa da igreja: serve para testar o código do ISA sem a mesa.
//
// Ela também vigia o ISA: qualquer quadro que não seja pedido de leitura
// (0x00, 0x06, 0x2E) é guardado em `violations`. Os testes exigem zero.

import { crc16, CMD } from '../../js/mixer/axios32/protocol.js';
import { channelId, CHANNEL_FIELDS, INPUTS, lookupId } from '../../js/mixer/axios32/map.js';

/** Monta um quadro qualquer (só para a mesa sintética responder). */
export function frameOf(cmd, data) {
  const f = new Uint8Array(data.length + 5);
  f[0] = 0x80;
  f[1] = data.length + 3;
  f[2] = cmd;
  f.set(data, 3);
  const c = crc16(f, data.length + 3);
  f[data.length + 3] = c >> 8;
  f[data.length + 4] = c & 0xff;
  return f;
}

const ascii = (s) => [...s].map((c) => c.charCodeAt(0) & 0x7f);

// Nomes inventados, parecidos com os de uma igreja (para testar o tipo pelo nome).
export const SYNTH_NAMES = ['VOZ PR', 'VOZ 2', 'BACK 1', 'BACK 2', 'VIOLAO', 'GUITARRA', 'BAIXO', 'TECLADO', 'KICK', 'CAIXA', 'HH', 'OH', 'PB L', 'PB R', 'NOTE L', 'NOTE R'];

/** Valores crus (como a mesa guarda) a partir de valores reais. */
export const encode = {
  mute: (muted) => (muted ? 0 : 1),
  fader: (db) => (db <= -120 ? 0 : Math.round(db * 10) + 1200),
  gain: (db) => db,
  bool: (b) => (b ? 1 : 0),
  pan: (p) => p + 100,
  gateThr: (db) => -db, // módulo
  compThr: (db) => (db === 0 ? 0 : 0x8000 | Math.round(-db * 10)),
  ratio: (r) => Math.round(r * 100),
  freq: (f) => (f < 100 ? 0x8000 | Math.round(f * 10) : Math.round(f)),
  eqType: (t) => ({ peak: 7, 'low-shelf': 6, 'high-shelf': 5 })[t],
  eqGain: (db) => Math.round(db * 10) + 500,
  q: (q) => Math.round(q * 100),
};

/** Canal sintético padrão: tudo "zerado" e plausível. */
export function defaultChannel(ch) {
  return {
    mute: false, fader: -120, gain: 20, phantom: false, pan: 0,
    'gate.on': false, 'gate.threshold': -60, 'comp.on': false, 'comp.ratio': 2, 'comp.threshold': -20,
    'eq.on': true, 'hpf.on': false, 'hpf.freq': 80,
    'eq.1.type': 'low-shelf', 'eq.1.freq': 100, 'eq.1.gain': 0, 'eq.1.q': 0.7,
    'eq.2.type': 'peak', 'eq.2.freq': 500, 'eq.2.gain': 0, 'eq.2.q': 1.4,
    'eq.3.type': 'peak', 'eq.3.freq': 2500, 'eq.3.gain': 0, 'eq.3.q': 1.4,
    'eq.4.type': 'high-shelf', 'eq.4.freq': 10000, 'eq.4.gain': 0, 'eq.4.q': 0.7,
    name: SYNTH_NAMES[ch] ?? '',
  };
}

const ENC = {
  mute: encode.mute, fader: encode.fader, gain: encode.gain, phantom: encode.bool, pan: encode.pan,
  'gate.on': encode.bool, 'gate.threshold': encode.gateThr, 'comp.on': encode.bool, 'comp.ratio': encode.ratio, 'comp.threshold': encode.compThr,
  'eq.on': encode.bool, 'hpf.on': encode.bool, 'hpf.freq': encode.freq,
};
for (let k = 1; k <= 4; k++) Object.assign(ENC, { [`eq.${k}.type`]: encode.eqType, [`eq.${k}.freq`]: encode.freq, [`eq.${k}.gain`]: encode.eqGain, [`eq.${k}.q`]: encode.q });

export class SyntheticAxios32 {
  constructor({ model = 0x27, name = 'AXIOS32', channels } = {}) {
    this.model = model;
    this.name = name;
    this.channels = Array.from({ length: INPUTS }, (_, ch) => ({ ...defaultChannel(ch), ...(channels?.[ch] ?? {}) }));
    this.violations = [];
    this.requests = { info: 0, read: 0, name: 0 };
  }

  /** Valor cru de um ID (0 se o ID não é de canal). */
  raw(id) {
    if (this.rawOverride) return this.rawOverride(id);
    const hit = lookupId(id);
    return hit ? ENC[hit.field.key](this.channels[hit.ch][hit.field.key]) : 0;
  }

  /** Muda um valor "na mesa" (como se fosse pelo AX Control) e devolve o aviso 0x25. */
  change(ch, key, value) {
    this.channels[ch][key] = value;
    const f = CHANNEL_FIELDS.find((x) => x.key === key);
    const id = channelId(ch, f.p);
    const v = this.raw(id);
    return frameOf(CMD.CHANGED, [id >> 8, id & 0xff, v >> 8, v & 0xff]);
  }

  /** Resposta a um quadro recebido (ou null). */
  reply(frame) {
    const f = Uint8Array.from(frame);
    const cmd = f[2];
    const data = f.subarray(3, f.length - 2);
    const crc = crc16(f, f.length - 2);
    const crcOk = f.length >= 5 && f[f.length - 2] === crc >> 8 && f[f.length - 1] === (crc & 0xff);
    const lenOk = f[1] === f.length - 2; // um quadro inteiro, nem mais nem menos
    if (f[0] !== 0x80 || !lenOk || !crcOk || ![CMD.INFO, CMD.READ, CMD.NAME].includes(cmd)) {
      this.violations.push(Buffer.from(f).toString('hex'));
      return null;
    }
    if (cmd === CMD.INFO) {
      this.requests.info++;
      return frameOf(CMD.INFO, [0x00, 0xe0, 0x01, this.model, 0x01, ...ascii(this.name), 0]);
    }
    if (cmd === CMD.READ) {
      this.requests.read++;
      const out = [];
      for (let i = 0; i + 1 < data.length; i += 2) {
        const id = (data[i] << 8) | data[i + 1];
        const v = this.raw(id);
        out.push(id >> 8, id & 0xff, v >> 8, v & 0xff);
      }
      return frameOf(CMD.READ, out);
    }
    this.requests.name++;
    const idx = data[0];
    const name = idx < INPUTS ? this.channels[idx].name : '';
    return frameOf(CMD.NAME, [idx, ...ascii(name), 0]);
  }
}
