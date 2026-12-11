// SIMULADOR DE DESENVOLVIMENTO: uma "Axios 32" falsa, com DADOS INVENTADOS,
// para testar a tela Mesa do ISA sem a mesa real. Não é a mesa da igreja.
//
// Uso (na pasta web):   node tests/sim/servidor-simulado.mjs [porta]
// No ISA:               Mesa → IP "127.0.0.1:18088" → Conectar
//
// Escuta só em 127.0.0.1 (nenhum outro computador acessa). A cada 4 s ele muda
// um valor "como se fosse o AX Control" e avisa os clientes (quadro 0x25).
// Mostra no terminal o que recebe e AVISA se chegar qualquer quadro que não
// seja pedido de leitura (o ISA nunca deve mandar um).

import http from 'node:http';
import crypto from 'node:crypto';
import { SyntheticAxios32 } from './axios32-sintetico.mjs';

const PORT = Number(process.argv[2]) || 18088;
const sim = new SyntheticAxios32({
  channels: {
    0: { gain: 34, fader: -3, 'hpf.on': true, 'hpf.freq': 100, 'eq.3.gain': 3, 'eq.3.freq': 3150, 'comp.on': true, 'comp.threshold': -18, 'comp.ratio': 3 },
    1: { gain: 30, fader: -6, 'hpf.on': false },
    2: { mute: true },
    4: { gain: 22, fader: 0, 'hpf.on': true, 'hpf.freq': 80, 'eq.on': true, 'eq.2.gain': 8, 'eq.2.freq': 250 },
    8: { gain: 25, fader: 2, phantom: false, 'gate.on': true, 'gate.threshold': -42 },
    11: { gain: 58, fader: 7 },
  },
});
const clients = new Set();

function sendFrame(socket, payload) {
  const head = payload.length < 126 ? Buffer.from([0x82, payload.length]) : Buffer.from([0x82, 126, payload.length >> 8, payload.length & 0xff]);
  socket.write(Buffer.concat([head, Buffer.from(payload)]));
}

const server = http.createServer((req, res) => res.writeHead(404).end());
server.on('upgrade', (req, socket) => {
  const accept = crypto.createHash('sha1').update(req.headers['sec-websocket-key'] + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
  socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
  console.log(`[sim] cliente conectado (Origin: ${req.headers.origin ?? '—'})`);
  clients.add(socket);
  let buf = Buffer.alloc(0);
  socket.on('data', (d) => {
    buf = Buffer.concat([buf, d]);
    while (buf.length >= 2) {
      const op = buf[0] & 0x0f;
      let len = buf[1] & 0x7f;
      let off = 2;
      if (len === 126) {
        len = buf.readUInt16BE(2);
        off = 4;
      }
      const mask = buf[1] & 0x80 ? buf.subarray(off, off + 4) : null;
      if (mask) off += 4;
      if (buf.length < off + len) break;
      const p = Buffer.from(buf.subarray(off, off + len));
      if (mask) for (let i = 0; i < p.length; i++) p[i] ^= mask[i & 3];
      buf = buf.subarray(off + len);
      if (op === 8) {
        socket.end(Buffer.from([0x88, 0]));
        return;
      }
      if (op !== 2) continue;
      // O ISA manda exatamente um pedido por mensagem. Qualquer outra coisa
      // (escrita, CRC errado, dois quadros juntos) é registrada como violação.
      const reply = sim.reply(p);
      if (reply) sendFrame(socket, reply);
      else console.log(`[sim] ATENÇÃO: mensagem que não é um pedido de leitura: ${p.toString('hex')}`);
    }
  });
  socket.on('close', () => {
    clients.delete(socket);
    console.log('[sim] cliente desconectado');
  });
  socket.on('error', () => {});
});

// "AX Control" mexendo na mesa: fader do CH01 sobe e desce; mute do CH03 alterna.
let step = 0;
setInterval(() => {
  step++;
  const frames = [sim.change(0, 'fader', -3 - (step % 4) * 2.5)];
  if (step % 3 === 0) frames.push(sim.change(2, 'mute', !sim.channels[2].mute));
  for (const s of clients) for (const f of frames) sendFrame(s, f);
}, 4000);

setInterval(() => {
  const r = sim.requests;
  console.log(`[sim] pedidos: INFO ${r.info} · READ ${r.read} · NAME ${r.name} · quadros que não são de leitura: ${sim.violations.length}`);
}, 10000);

server.listen(PORT, '127.0.0.1', () => console.log(`[sim] Axios 32 SIMULADA (dados inventados) em ws://127.0.0.1:${PORT}/`));
