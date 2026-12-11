// Protocolo de controle da Duonn Axios 32, do lado do ISA: SÓ LEITURA.
//
// A mesa tem um servidor WebSocket na porta 8088 (o mesmo que a página web da
// própria mesa usa). Por ele passam quadros binários:
//
//   0x80 | LEN | CMD | dados… | CRC alto | CRC baixo
//   LEN = quantidade de dados + 3; o quadro inteiro tem LEN + 2 bytes.
//   CRC = CRC-16/MODBUS de tudo o que vem antes dele (do 0x80 ao último dado).
//
// Pedidos que o ISA ENVIA (os únicos que este módulo sabe montar):
//   0x00 INFO  identificação: [0x00] → família, modelo, nome da mesa
//   0x06 READ  ler valores: lista de IDs (2 bytes cada, até 60) → pares ID + valor
//   0x2E NAME  nome de um canal: [índice] → índice + texto
//
// Comandos de escrita (0x03 e os outros) NÃO existem aqui: não há função,
// parâmetro ou "modo" que monte um. E assertReadRequest() confere cada quadro
// de novo, byte a byte, logo antes de ele sair (ver connection.js).
//
// A mesa também pode mandar sozinha:
//   0x25 CHANGED  pares ID + valor quando alguém (ex.: o AX Control) muda algo.
//   O ISA aproveita os valores e NÃO responde: devolver o quadro à mesa seria
//   repetir uma mudança.
//
// De onde veio: análise do programa oficial da Duonn para a Axios 32 (lido,
// nunca executado), conferida com gravações e projetos públicos testados em
// mesas Duonn (Axios 16E, Axios 24, Atrium 20).
// Detalhes: investigacao/axios32-fase0/INTEGRACAO.md.

export const PORT = 8088;
export const CMD = Object.freeze({ INFO: 0x00, READ: 0x06, CHANGED: 0x25, NAME: 0x2e });

/** Os únicos comandos que o ISA envia. */
const REQUESTS = new Set([CMD.INFO, CMD.READ, CMD.NAME]);
export const MAX_IDS_PER_READ = 60;
export const MAX_ID = 0x16e6; // maior ID de parâmetro da Axios 32
export const NAME_SLOTS = 64; // índices de nome que a Axios 32 aceita (0 a 63)
const LONG_FRAME = 264; // 0x80 0xFF 0xFF …: quadro longo de tamanho fixo (o ISA não usa)
const MAX_BUFFER = 4096;

const hex = (n, d = 2) => n.toString(16).toUpperCase().padStart(d, '0');

/** CRC-16/MODBUS (início 0xFFFF, polinômio 0xA001 refletido). */
export function crc16(bytes, end = bytes.length) {
  let crc = 0xffff;
  for (let i = 0; i < end; i++) {
    crc ^= bytes[i];
    for (let k = 0; k < 8; k++) crc = crc & 1 ? (crc >>> 1) ^ 0xa001 : crc >>> 1;
  }
  return crc;
}

function build(cmd, data) {
  const n = data.length;
  const f = new Uint8Array(n + 5);
  f[0] = 0x80;
  f[1] = n + 3;
  f[2] = cmd;
  f.set(data, 3);
  const c = crc16(f, n + 3);
  f[n + 3] = c >> 8;
  f[n + 4] = c & 0xff;
  return assertReadRequest(f);
}

/** Pedido de identificação da mesa. */
export function infoRequest() {
  return build(CMD.INFO, [0x00]);
}

/** Pedido de leitura de 1 a 60 parâmetros. */
export function readRequest(ids) {
  if (!Array.isArray(ids) || ids.length < 1 || ids.length > MAX_IDS_PER_READ) {
    throw new Error(`Leitura precisa de 1 a ${MAX_IDS_PER_READ} IDs.`);
  }
  const data = [];
  for (const id of ids) {
    if (!Number.isInteger(id) || id < 1 || id > MAX_ID) throw new Error(`ID inválido: ${id}.`);
    data.push(id >> 8, id & 0xff);
  }
  return build(CMD.READ, data);
}

/** Pedido do nome de um canal (índice 0 a 63). */
export function nameRequest(index) {
  if (!Number.isInteger(index) || index < 0 || index >= NAME_SLOTS) throw new Error(`Índice de nome inválido: ${index}.`);
  return build(CMD.NAME, [index]);
}

/**
 * Confere um quadro pronto para sair: precisa ser um dos 3 pedidos de leitura,
 * bem formado e com CRC certo. Qualquer outra coisa lança erro.
 * @returns {Uint8Array} o próprio quadro
 */
export function assertReadRequest(f) {
  if (!(f instanceof Uint8Array) || f.length < 6) throw new Error('Quadro recusado: formato inválido.');
  if (f[0] !== 0x80 || f[1] !== f.length - 2) throw new Error('Quadro recusado: cabeçalho inválido.');
  const cmd = f[2];
  if (!REQUESTS.has(cmd)) throw new Error(`Quadro recusado: comando 0x${hex(cmd)} não é de leitura. O ISA só lê a mesa.`);
  const crc = crc16(f, f.length - 2);
  if (f[f.length - 2] !== crc >> 8 || f[f.length - 1] !== (crc & 0xff)) throw new Error('Quadro recusado: CRC inválido.');
  const data = f.subarray(3, f.length - 2);
  if (cmd === CMD.INFO && !(data.length === 1 && data[0] === 0)) throw new Error('Quadro recusado: INFO fora do padrão.');
  if (cmd === CMD.NAME && !(data.length === 1 && data[0] < NAME_SLOTS)) throw new Error('Quadro recusado: NAME fora do padrão.');
  if (cmd === CMD.READ) {
    if (data.length < 2 || data.length > MAX_IDS_PER_READ * 2 || data.length % 2) throw new Error('Quadro recusado: READ fora do padrão.');
    for (let i = 0; i < data.length; i += 2) {
      const id = (data[i] << 8) | data[i + 1];
      if (id < 1 || id > MAX_ID) throw new Error(`Quadro recusado: ID 0x${hex(id, 4)} fora da faixa.`);
    }
  }
  return f;
}

/**
 * Separa os quadros que chegam da mesa. Aguenta quadro partido entre
 * mensagens, vários quadros numa mensagem e lixo no meio (descarta byte a
 * byte até achar um quadro com CRC certo).
 */
export class FrameParser {
  #buf = new Uint8Array(0);
  constructor() {
    this.stats = { frames: 0, badCrc: 0, skippedBytes: 0, ignoredLong: 0, overflows: 0 };
  }

  /** @returns {{cmd:number, data:Uint8Array}[]} */
  push(chunk) {
    const incoming = chunk instanceof Uint8Array ? chunk : new Uint8Array(chunk);
    let b = incoming;
    if (this.#buf.length) {
      b = new Uint8Array(this.#buf.length + incoming.length);
      b.set(this.#buf);
      b.set(incoming, this.#buf.length);
    }
    const out = [];
    let i = 0;
    while (i < b.length) {
      if (b[i] !== 0x80) {
        i++;
        this.stats.skippedBytes++;
        continue;
      }
      if (b.length - i < 3) break; // espera o resto
      const long = b[i + 1] === 0xff && b[i + 2] === 0xff;
      const total = long ? LONG_FRAME : b[i + 1] + 2;
      if (!long && b[i + 1] < 3) {
        i++;
        this.stats.skippedBytes++;
        continue;
      }
      if (b.length - i < total) break; // quadro incompleto: espera a próxima mensagem
      const crc = crc16(b.subarray(i, i + total - 2));
      if (b[i + total - 2] !== crc >> 8 || b[i + total - 1] !== (crc & 0xff)) {
        i++;
        this.stats.badCrc++;
        continue;
      }
      if (long) this.stats.ignoredLong++;
      else {
        out.push({ cmd: b[i + 2], data: b.slice(i + 3, i + total - 2) });
        this.stats.frames++;
      }
      i += total;
    }
    this.#buf = b.slice(i);
    if (this.#buf.length > MAX_BUFFER) {
      this.#buf = new Uint8Array(0);
      this.stats.overflows++;
    }
    return out;
  }
}

/** Texto da mesa: até o primeiro byte zero, sem caracteres de controle. */
function text(bytes, max = 31) {
  let s = '';
  for (const c of bytes) {
    if (c === 0) break;
    if (c >= 0x20 && c !== 0x7f) s += String.fromCharCode(c);
  }
  return s.trim().slice(0, max);
}

/** Resposta do INFO: {family, model, variant, name} ou null. */
export function decodeInfo(data) {
  if (!data || data.length < 5) return null;
  return { family: (data[1] << 8) | data[2], model: data[3], variant: data[4], name: text(data.subarray(5)) };
}

/** Pares ID + valor (respostas do READ e avisos CHANGED). */
export function decodePairs(data) {
  const out = [];
  for (let k = 0; k + 3 < data.length; k += 4) out.push([(data[k] << 8) | data[k + 1], (data[k + 2] << 8) | data[k + 3]]);
  return out;
}

/** Resposta do NAME: {index, name} ou null. */
export function decodeName(data) {
  if (!data || data.length < 1) return null;
  return { index: data[0], name: text(data.subarray(1)) };
}
