// SIMULADOR de mesa Axios, para testar o copiloto sem a mesa real.
//
// ATENÇÃO: isto NÃO é a mesa. Ele responde ao protocolo que nós MESMOS
// implementamos, então passar nos testes com o simulador prova que o ISA é
// coerente consigo mesmo, não que a Axios 32 se comporta assim. Para deixar
// isso claro, o modelo se apresenta como "AXIOS32 SIMULADOR" e a tela do ISA
// mostra um aviso enquanto estiver conectada a ele.
//
// Uso:  npm run simulador     (escuta em 127.0.0.1:8088)
// No terminal dá para simular o operador mexendo na mesa:
//   f 3 -10   → fader do canal 3 em −10 dB
//   g 3 30    → ganho do canal 3 em 30 dB
//   v 3       → mostra os valores do canal 3

import http from 'node:http';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { CMD, FrameParser, buildFrame, parseValues, u16, paramId, CODECS, READ_CHUNK, PORT } from './protocol.js';

const WS_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
const latin1 = (s) => [...s].map((c) => c.charCodeAt(0) & 0xff);

const DEFAULT_NAMES = [
  'VOZ 1', 'VOZ 2', 'VOZ 3', 'PASTOR', 'VIOLAO', 'GUITARRA', 'BAIXO', 'TECLADO L',
  'TECLADO R', 'BUMBO', 'CAIXA', 'CHIMBAL', 'TOM 1', 'TOM 2', 'OVER L', 'OVER R',
];

export class MixerSimulator {
  constructor({ channels = 32, model = 'AXIOS32 SIMULADOR', name = 'SIMULADOR ISA', fw = 'SIM-1.0' } = {}) {
    this.model = model;
    this.name = name;
    this.fw = fw;
    this.channels = channels;
    this.values = new Map();
    this.names = [];
    this.sockets = new Set();
    this.log = [];
    for (let ch = 0; ch < channels; ch++) {
      this.names[ch] = DEFAULT_NAMES[ch] ?? `CH ${ch + 1}`;
      this.values.set(paramId(ch, 'gain'), 24 + (ch % 8)); // 24…31 dB
      this.values.set(paramId(ch, 'fader'), ch < 16 ? 1150 - (ch % 4) * 20 : 0); // −5…−11 dB; 17–32 fechados
    }
  }

  start(port = PORT, host = '127.0.0.1') {
    this.server = http.createServer((req, res) => res.writeHead(426).end('Use WebSocket.'));
    this.server.on('upgrade', (req, socket) => this.#upgrade(req, socket));
    return new Promise((resolve, reject) => {
      this.server.once('error', reject);
      this.server.listen(port, host, () => resolve(this.server.address().port));
    });
  }

  stop() {
    for (const s of this.sockets) s.destroy();
    this.sockets.clear();
    return new Promise((r) => (this.server ? this.server.close(() => r()) : r()));
  }

  getValue(id) {
    return this.values.get(id) ?? 0;
  }

  /** Simula o operador mexendo na mesa por outro app: muda e avisa todos. */
  setValue(id, raw) {
    this.values.set(id, raw);
    this.#broadcast(buildFrame(CMD.SET, [...u16(id), ...u16(raw)]));
  }

  // ------------------------------------------------------------ WebSocket

  #upgrade(req, socket) {
    const key = req.headers['sec-websocket-key'];
    if (!key || String(req.headers.upgrade).toLowerCase() !== 'websocket') {
      socket.end('HTTP/1.1 400 Bad Request\r\n\r\n');
      return;
    }
    const accept = crypto.createHash('sha1').update(key + WS_GUID).digest('base64');
    socket.write(
      'HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n' +
        `Sec-WebSocket-Accept: ${accept}\r\n\r\n`,
    );
    socket.setNoDelay(true);
    this.sockets.add(socket);
    const parser = new FrameParser();
    let buf = Buffer.alloc(0);
    socket.on('data', (chunk) => {
      buf = Buffer.concat([buf, chunk]);
      for (;;) {
        const msg = readWsFrame(buf);
        if (!msg) break;
        buf = buf.subarray(msg.size);
        if (msg.opcode === 0x8) {
          socket.end(Buffer.from([0x88, 0]));
          return;
        }
        if (msg.opcode === 0x9) socket.write(wsFrame(msg.data, 0xa));
        if (msg.opcode === 0x2) for (const f of parser.push(msg.data)) this.#handle(socket, f);
      }
    });
    const drop = () => this.sockets.delete(socket);
    socket.on('close', drop);
    socket.on('error', drop);
  }

  #send(socket, frame) {
    if (!socket.destroyed) socket.write(wsFrame(frame, 0x2));
  }

  #broadcast(frame) {
    for (const s of this.sockets) this.#send(s, frame);
  }

  #handle(socket, { cmd, payload }) {
    switch (cmd) {
      case CMD.INFO:
        this.#send(socket, buildFrame(CMD.INFO, [0, 0, 0, 0, 0, ...latin1(this.model), 0]));
        break;
      case CMD.TEXT:
        this.#send(socket, buildFrame(CMD.TEXT, latin1(`DEVNAME=${this.name}\nFW_VER=${this.fw}\n`)));
        break;
      case CMD.NAME: {
        const i = payload[0];
        if (i < this.channels) this.#send(socket, buildFrame(CMD.NAME, [i, ...latin1(this.names[i]), 0]));
        break;
      }
      case CMD.READ: {
        const ids = [];
        for (let k = 0; k + 1 < payload.length; k += 2) ids.push((payload[k] << 8) | payload[k + 1]);
        for (let i = 0; i < ids.length; i += READ_CHUNK) {
          const part = ids.slice(i, i + READ_CHUNK).flatMap((id) => [...u16(id), ...u16(this.getValue(id))]);
          this.#send(socket, buildFrame(CMD.READ, part));
        }
        break;
      }
      case CMD.SET:
        for (const [id, raw] of parseValues(payload)) {
          this.values.set(id, raw);
          this.log.push({ id, raw, at: Date.now() });
          if (this.log.length > 1000) this.log.shift();
          this.#broadcast(buildFrame(CMD.SET, [...u16(id), ...u16(raw)])); // eco, como a mesa real
        }
        break;
      default:
        break;
    }
  }
}

/** Lê um quadro WebSocket (cliente → servidor sempre vem mascarado). */
function readWsFrame(buf) {
  if (buf.length < 2) return null;
  const opcode = buf[0] & 0x0f;
  const masked = (buf[1] & 0x80) !== 0;
  let len = buf[1] & 0x7f;
  let off = 2;
  if (len === 126) {
    if (buf.length < 4) return null;
    len = buf.readUInt16BE(2);
    off = 4;
  } else if (len === 127) {
    if (buf.length < 10) return null;
    len = Number(buf.readBigUInt64BE(2));
    off = 10;
  }
  const maskOff = off;
  if (masked) off += 4;
  if (buf.length < off + len) return null;
  const data = Buffer.from(buf.subarray(off, off + len));
  if (masked) for (let i = 0; i < len; i++) data[i] ^= buf[maskOff + (i & 3)];
  return { opcode, data: new Uint8Array(data), size: off + len };
}

/** Monta um quadro WebSocket servidor → cliente (sem máscara). */
function wsFrame(data, opcode) {
  const len = data.length;
  const head = len < 126 ? Buffer.from([0x80 | opcode, len]) : Buffer.from([0x80 | opcode, 126, len >> 8, len & 0xff]);
  return Buffer.concat([head, Buffer.from(data)]);
}

// ------------------------------------------------------------------- CLI

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const sim = new MixerSimulator();
  const port = Number(process.env.SIM_PORT) || PORT;
  sim
    .start(port, '127.0.0.1')
    .then((p) => {
      console.log(`SIMULADOR de mesa Axios rodando em 127.0.0.1:${p} (não é a mesa real).`);
      console.log('No ISA, aba Mesa, conecte no IP 127.0.0.1.');
      console.log('Simular o operador:  f <canal> <dB>  (fader)   g <canal> <dB>  (ganho)   v <canal>  (ver)');
    })
    .catch((e) => {
      console.error(e.code === 'EADDRINUSE' ? `A porta ${port} já está em uso.` : e.message);
      process.exit(1);
    });
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', (line) => {
    const [cmd, chS, dbS] = line.trim().split(/\s+/);
    const ch = Number(chS) - 1;
    if (!Number.isInteger(ch) || ch < 0 || ch >= sim.channels) return console.log('Canal inválido.');
    const fid = paramId(ch, 'fader');
    const gid = paramId(ch, 'gain');
    if (cmd === 'v') {
      console.log(`Canal ${ch + 1} "${sim.names[ch]}": ganho ${CODECS.gain.toDb(sim.getValue(gid))} dB, ` +
        `fader ${CODECS.fader.toDb(sim.getValue(fid))} dB`);
    } else if (cmd === 'f' || cmd === 'g') {
      const db = Number(String(dbS).replace(',', '.'));
      if (!Number.isFinite(db)) return console.log('Valor inválido.');
      const id = cmd === 'f' ? fid : gid;
      sim.setValue(id, CODECS[cmd === 'f' ? 'fader' : 'gain'].fromDb(db, sim.getValue(id)));
      console.log('Ok (simulando o operador).');
    } else {
      console.log('Comandos: f <canal> <dB>, g <canal> <dB>, v <canal>');
    }
  });
}
