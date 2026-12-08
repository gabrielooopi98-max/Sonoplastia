// Protocolo de controle das mesas Duonn Axios (NÃO OFICIAL).
//
// A Duonn não publica este protocolo. Os fatos abaixo vêm da engenharia
// reversa publicada em github.com/fernandoseguins/Axioscontrol, feita numa
// Axios 24. Aquele projeto não declara licença, então NÃO copiamos o código
// dele: reimplementamos a partir dos fatos do protocolo.
//
// NADA disto foi confirmado na Axios 32. É por isso que o ISA:
//   1. confere se os valores lidos fazem sentido (checkPlausible);
//   2. exige a verificação guiada antes de qualquer escrita;
//   3. relê cada valor depois de escrever.
//
// Formato de cada mensagem (quadro), dentro de um WebSocket binário na porta 8088:
//   0x80 | LEN | CMD | dados... | CRC16 (alto, baixo)
//   LEN = tamanho dos dados + 3;  CRC16 = padrão MODBUS sobre tudo menos o CRC.

export const PORT = 8088;

export const CMD = Object.freeze({
  INFO: 0x00, // pede o modelo da mesa
  SET: 0x03, // altera um parâmetro: ID(2) + VALOR(2); a mesa ecoa o quadro
  READ: 0x06, // lê parâmetros: lista de IDs(2); resposta: pares ID(2)+VALOR(2)
  NAME: 0x2e, // nome de um canal pelo índice
  TEXT: 0x39, // texto CHAVE=valor (DEVNAME=, FW_VER=)
});

const START = 0x80;
export const READ_CHUNK = 60; // IDs por quadro de leitura

/** CRC-16/MODBUS: valor inicial 0xFFFF, polinômio refletido 0xA001. */
export function crc16(bytes, n = bytes.length) {
  let crc = 0xffff;
  for (let i = 0; i < n; i++) {
    crc ^= bytes[i];
    for (let b = 0; b < 8; b++) crc = crc & 1 ? (crc >>> 1) ^ 0xa001 : crc >>> 1;
  }
  return crc;
}

export function buildFrame(cmd, payload = []) {
  if (payload.length > 252) throw new RangeError('Dados grandes demais para um quadro.');
  const f = new Uint8Array(payload.length + 5);
  f[0] = START;
  f[1] = payload.length + 3;
  f[2] = cmd;
  f.set(payload, 3);
  const c = crc16(f, f.length - 2);
  f[f.length - 2] = c >> 8;
  f[f.length - 1] = c & 0xff;
  return f;
}

/**
 * Separa os quadros recebidos. Quadros com CRC errado são descartados
 * (nunca confiamos em dado corrompido).
 */
export class FrameParser {
  #buf = new Uint8Array(0);

  push(chunk) {
    const data = new Uint8Array(this.#buf.length + chunk.length);
    data.set(this.#buf);
    data.set(chunk, this.#buf.length);
    const frames = [];
    let i = 0;
    while (i < data.length) {
      if (data[i] !== START) {
        i++;
        continue;
      }
      if (i + 1 >= data.length) break;
      const len = data[i + 1];
      if (len < 3) {
        i++;
        continue;
      }
      const total = len + 2;
      if (i + total > data.length) break; // quadro incompleto: espera o resto
      const f = data.subarray(i, i + total);
      const c = crc16(f, total - 2);
      if (f[total - 2] === c >> 8 && f[total - 1] === (c & 0xff)) {
        frames.push({ cmd: f[2], payload: f.slice(3, total - 2) });
        i += total;
      } else {
        i++; // CRC inválido: procura o próximo início
      }
    }
    this.#buf = data.slice(i);
    if (this.#buf.length > 4096) this.#buf = new Uint8Array(0);
    return frames;
  }
}

export const u16 = (v) => [(v >> 8) & 0xff, v & 0xff];
const ascii = (s) => [...s].map((ch) => ch.charCodeAt(0) & 0xff);

export const frames = {
  info: () => buildFrame(CMD.INFO, [0]),
  text: (s) => buildFrame(CMD.TEXT, ascii(s)),
  name: (index) => buildFrame(CMD.NAME, [index]),
  read: (ids) => buildFrame(CMD.READ, ids.flatMap(u16)),
  set: (id, raw) => buildFrame(CMD.SET, [...u16(id), ...u16(raw)]),
};

const latin1 = new TextDecoder('latin1');
export const decodeText = (bytes) => latin1.decode(bytes).replace(/\0[\s\S]*$/, '').trim();

/** Resposta de READ (e eco de SET): pares [id, valor]. */
export function parseValues(payload) {
  const out = [];
  for (let k = 0; k + 3 < payload.length; k += 4) {
    out.push([(payload[k] << 8) | payload[k + 1], (payload[k + 2] << 8) | payload[k + 3]]);
  }
  return out;
}

export const parseName = (payload) => ({ index: payload[0], name: decodeText(payload.subarray(1)) });
export const parseInfo = (payload) => (payload.length > 5 ? decodeText(payload.subarray(5)) : null);

export function parseKeyValues(payload) {
  const out = {};
  for (const m of latin1.decode(payload).matchAll(/([A-Z_]+)=([^\n\0]*)/g)) out[m[1]] = m[2].trim();
  return out;
}

// ---------------------------------------------------------------------------
// Mapa de parâmetros dos canais (HIPÓTESE vinda da Axios 24):
//   ID = 0x42 + canal × 0x3E + deslocamento
// O ISA só usa ganho e fader. Mute existe no mapa, mas o copiloto nunca usa.
export const CHANNEL_MAP = Object.freeze({
  base: 0x42,
  stride: 0x3e,
  offsets: Object.freeze({ gain: 0x06, mute: 0x08, fader: 0x0a }),
});

export function paramId(ch, param) {
  const off = CHANNEL_MAP.offsets[param];
  if (off === undefined) throw new Error(`Parâmetro desconhecido: ${param}`);
  if (!Number.isInteger(ch) || ch < 0 || ch > 63) throw new Error(`Canal inválido: ${ch}`);
  return CHANNEL_MAP.base + ch * CHANNEL_MAP.stride + off;
}

/** Conversão entre o valor bruto da mesa e dB, por tipo de parâmetro. */
export const CODECS = {
  gain: {
    label: 'Ganho',
    stepDb: 1, // rampa de 1 em 1 dB
    stepMs: 120,
    toDb: (raw) => raw, // hipótese: valor bruto = dB (0 a 48)
    fromDb: (db) => Math.max(0, Math.min(48, Math.round(db))),
    plausible: (raw) => Number.isInteger(raw) && raw >= 0 && raw <= 48,
    same: (a, b) => a === b,
  },
  fader: {
    label: 'Fader',
    stepDb: 0.5,
    stepMs: 40,
    // valor = (dB + 120) × 10; 0 = −∞; 1200 = 0 dB; 1300 = +10 dB.
    // O bit 15 tem função desconhecida: lemos, preservamos e nunca alteramos.
    toDb: (raw) => {
      const r = raw & 0x7fff;
      return r <= 0 ? -Infinity : r / 10 - 120;
    },
    fromDb: (db, prevRaw) =>
      (prevRaw & 0x8000) | (db === -Infinity ? 0 : Math.max(0, Math.min(1300, Math.round((db + 120) * 10)))),
    plausible: (raw) => Number.isInteger(raw) && (raw & 0x7fff) <= 1300,
    same: (a, b) => (a & 0x7fff) === (b & 0x7fff),
  },
};
