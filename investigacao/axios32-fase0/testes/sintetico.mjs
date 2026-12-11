// GERADOR DE CAPTURAS SINTÉTICAS: só para testar o ANALISADOR.
//
// Nada aqui é evidência sobre a Duonn Axios 32. Os cenários foram inventados
// com conteúdo conhecido para conferir se o analisador acha o que deve achar.
// Todo .pcapng gerado leva o comentário "ISA-SINTETICO" no cabeçalho, e o
// relatório mostra o aviso DADOS SINTÉTICOS quando o encontra.

import { SYNTHETIC_MARK } from '../analisador/captura.mjs';
import { crc16 } from '../analisador/axios24.mjs';

export const T0 = 1_800_000_000; // segundos desde 1970: início das capturas sintéticas

// ---------------------------------------------------------------- formatos de arquivo
function opt(code, value) {
  const v = Buffer.from(value, 'utf8');
  const pad = (4 - (v.length % 4)) % 4;
  const b = Buffer.alloc(4 + v.length + pad);
  b.writeUInt16LE(code, 0);
  b.writeUInt16LE(v.length, 2);
  v.copy(b, 4);
  return b;
}

export function pcapng(packets, { link = 1, comentario = SYNTHETIC_MARK } = {}) {
  const opts = comentario ? Buffer.concat([opt(1, comentario), Buffer.alloc(4)]) : Buffer.alloc(0);
  const shbLen = 28 + opts.length;
  const shb = Buffer.alloc(shbLen);
  shb.writeUInt32LE(0x0a0d0d0a, 0);
  shb.writeUInt32LE(shbLen, 4);
  shb.writeUInt32LE(0x1a2b3c4d, 8);
  shb.writeUInt16LE(1, 12);
  shb.writeInt32LE(-1, 16);
  shb.writeInt32LE(-1, 20);
  opts.copy(shb, 24);
  shb.writeUInt32LE(shbLen, shbLen - 4);
  const idb = Buffer.alloc(20);
  idb.writeUInt32LE(1, 0);
  idb.writeUInt32LE(20, 4);
  idb.writeUInt16LE(link, 8);
  idb.writeUInt32LE(20, 16);
  const blocks = [shb, idb];
  for (const { t, data, orig } of packets) {
    const pad = (4 - (data.length % 4)) % 4;
    const len = 32 + data.length + pad;
    const b = Buffer.alloc(len);
    const us = Math.round(t * 1e6);
    b.writeUInt32LE(6, 0);
    b.writeUInt32LE(len, 4);
    b.writeUInt32LE(Math.floor(us / 2 ** 32), 12);
    b.writeUInt32LE(us % 2 ** 32, 16);
    b.writeUInt32LE(data.length, 20);
    b.writeUInt32LE(orig ?? data.length, 24);
    data.copy(b, 28);
    b.writeUInt32LE(len, len - 4);
    blocks.push(b);
  }
  return Buffer.concat(blocks);
}

/** pcap clássico em big-endian (para testar a outra ordem de bytes). */
export function pcap(packets) {
  const h = Buffer.alloc(24);
  h.writeUInt32BE(0xa1b2c3d4, 0);
  h.writeUInt16BE(2, 4);
  h.writeUInt16BE(4, 6);
  h.writeUInt32BE(65535, 16);
  h.writeUInt32BE(1, 20);
  const parts = [h];
  for (const { t, data } of packets) {
    const r = Buffer.alloc(16);
    r.writeUInt32BE(Math.floor(t), 0);
    r.writeUInt32BE(Math.round((t % 1) * 1e6), 4);
    r.writeUInt32BE(data.length, 8);
    r.writeUInt32BE(data.length, 12);
    parts.push(r, data);
  }
  return Buffer.concat(parts);
}

// ---------------------------------------------------------------- pacotes
const ip4 = (s) => Buffer.from(s.split('.').map(Number));
function eth(ethertype) {
  const e = Buffer.alloc(14);
  e.writeUInt16BE(ethertype, 12);
  return e;
}
function ipHdr(src, dst, proto, len) {
  const ip = Buffer.alloc(20);
  ip[0] = 0x45;
  ip.writeUInt16BE(20 + len, 2);
  ip.writeUInt16BE(0x4000, 6);
  ip[8] = 64;
  ip[9] = proto;
  ip4(src).copy(ip, 12);
  ip4(dst).copy(ip, 16);
  return ip;
}
export function tcp(src, sport, dst, dport, seq, payload, flags = 0x18) {
  const h = Buffer.alloc(20);
  h.writeUInt16BE(sport, 0);
  h.writeUInt16BE(dport, 2);
  h.writeUInt32BE(seq >>> 0, 4);
  h[12] = 0x50;
  h[13] = flags;
  h.writeUInt16BE(65535, 14);
  return Buffer.concat([eth(0x0800), ipHdr(src, dst, 6, 20 + payload.length), h, payload]);
}
export function udp(src, sport, dst, dport, payload) {
  const h = Buffer.alloc(8);
  h.writeUInt16BE(sport, 0);
  h.writeUInt16BE(dport, 2);
  h.writeUInt16BE(8 + payload.length, 4);
  return Buffer.concat([eth(0x0800), ipHdr(src, dst, 17, 8 + payload.length), h, payload]);
}
export function icmpEcho(src, dst) {
  const h = Buffer.from([8, 0, 0, 0, 0, 1, 0, 1]);
  return Buffer.concat([eth(0x0800), ipHdr(src, dst, 1, 8), h]);
}

// ---------------------------------------------------------------- quadros
const u16 = (v) => [(v >> 8) & 0xff, v & 0xff];
export function h24(cmd, data) {
  const f = Buffer.from([0x80, data.length + 3, cmd, ...data]);
  const c = crc16(f, 0, f.length);
  return Buffer.concat([f, Buffer.from([c >> 8, c & 0xff])]);
}
export function wsServer(p, { fin = true, op = 2 } = {}) {
  const b0 = (fin ? 0x80 : 0) | op;
  return Buffer.concat([Buffer.from(p.length < 126 ? [b0, p.length] : [b0, 126, ...u16(p.length)]), p]);
}
export function wsClient(p, { fin = true, op = 2 } = {}) {
  const key = Buffer.from([0x12, 0x34, 0x56, 0x78]);
  const m = Buffer.from([...p].map((x, i) => x ^ key[i & 3]));
  const b0 = (fin ? 0x80 : 0) | op;
  return Buffer.concat([Buffer.from(p.length < 126 ? [b0, 0x80 | p.length] : [b0, 0xfe, ...u16(p.length)]), key, m]);
}

function rng(seed) {
  let s = seed;
  return () => (s = (s * 1103515245 + 12345) & 0x7fffffff) % 200;
}
const iso = (t) => new Date(t * 1000).toISOString();

/** Marcações como as que o 3-GRAVAR-TESTES grava (horários relativos ao início). */
export function marcas(t0, { teste = '01-fader', valorAntes = '0 dB', valorDurante = '-10 dB' } = {}) {
  return {
    teste,
    tipo: 'alteracao',
    inicio: iso(t0 + 0.01),
    valorAntes,
    pedidoAlteracao: iso(t0 + 10),
    alteracao: iso(t0 + 11.6),
    valorDurante,
    pedidoDesfazer: iso(t0 + 22),
    desfeito: iso(t0 + 23.3),
    fim: iso(t0 + 34),
    axControlNormal: true,
  };
}

// ---------------------------------------------------------------- cenário 1: WebSocket + estrutura "24"
/**
 * App 192.168.0.20 ⇄ mesa 192.168.0.50:8088, conexão já aberta (sem aperto de mão).
 * - 14 "medidores" (IDs 1–14) lidos a cada 150 ms, com valores aleatórios;
 * - IDs 0x04A2 (fader, 1200) e 0x04A4 (constante 5) lidos a cada 500 ms;
 * - com `teste`: o app arrasta o fader 1200→1180→1150→1100 entre 10,6 e 11,2 s
 *   e volta 1100→1150→1200 entre 22,6 e 22,9 s; a mesa ecoa cada alteração.
 * Também: texto com "senha" (WIFI_PASS), um quadro dividido em 2 segmentos,
 * uma retransmissão, um pacote gravado em dobro e número de sequência dando a volta.
 */
export function cenarioWs({ teste = false, t0 = T0, seed = 7, comSenha = true } = {}) {
  const APP = '192.168.0.20';
  const MESA = '192.168.0.50';
  const AP = 51234;
  const MP = 8088;
  const rand = rng(seed);
  const ev = [];
  const cli = (t, payload) => ev.push({ t, app: true, payload });
  const srv = (t, payload, split = false) => ev.push({ t, app: false, payload, split });
  const ascii = (s) => [...Buffer.from(s, 'latin1')];
  cli(0.05, wsClient(h24(0x39, ascii('DEVNAME=\nFW_VER=\n'))));
  srv(0.08, wsServer(h24(0x39, ascii(`DEVNAME=AXIOS32-SINT\nFW_VER=V0.0.1\n${comSenha ? 'WIFI_PASS=segredo123\n' : ''}`))));
  cli(0.1, wsClient(h24(0x2e, [31])));
  srv(0.12, wsServer(h24(0x2e, [31, ...ascii(teste === '17' ? 'TESTE\0' : 'CANAL LIVRE\0')])));
  cli(0.13, wsClient(h24(0x2e, [0])));
  srv(0.14, wsServer(h24(0x2e, [0, ...ascii('VOZ PASTOR\0')])));
  for (let t = 0.2; t < 34; t += 0.15) {
    const ids = Array.from({ length: 14 }, (_, i) => i + 1);
    cli(t, wsClient(h24(0x06, ids.flatMap(u16))));
    srv(t + 0.01, wsServer(h24(0x06, ids.flatMap((id) => [...u16(id), ...u16(rand())]))), Math.abs(t - 3.05) < 0.08);
  }
  let fader = 1200;
  const writes = teste && teste !== '17' ? [[10.6, 1180], [10.9, 1150], [11.2, 1100], [22.6, 1150], [22.9, 1200]] : [];
  for (const [t, v] of writes) {
    cli(t, wsClient(h24(0x03, [...u16(0x04a2), ...u16(v)])));
    srv(t + 0.012, wsServer(h24(0x03, [...u16(0x04a2), ...u16(v)])));
  }
  for (let t = 0.5; t < 34; t += 0.5) {
    for (const [tw, v] of writes) if (tw <= t) fader = v;
    cli(t + 0.03, wsClient(h24(0x06, [...u16(0x04a2), ...u16(0x04a4)])));
    srv(t + 0.04, wsServer(h24(0x06, [...u16(0x04a2), ...u16(fader), ...u16(0x04a4), ...u16(5)])));
  }
  ev.sort((a, b) => a.t - b.t);
  let cs = 1_000_000;
  let ss = 4_294_960_000; // perto de dar a volta em 2^32
  const pk = [];
  for (const e of ev) {
    if (e.app) {
      pk.push({ t: t0 + e.t, data: tcp(APP, AP, MESA, MP, cs, e.payload) });
      cs += e.payload.length;
    } else if (e.split) {
      const a = e.payload.subarray(0, 5);
      const b = e.payload.subarray(5);
      pk.push({ t: t0 + e.t, data: tcp(MESA, MP, APP, AP, ss, a) });
      pk.push({ t: t0 + e.t + 0.001, data: tcp(MESA, MP, APP, AP, ss + a.length, b) });
      ss += e.payload.length;
    } else {
      pk.push({ t: t0 + e.t, data: tcp(MESA, MP, APP, AP, ss, e.payload) });
      ss += e.payload.length;
    }
  }
  const i = pk.findIndex((p) => p.t > t0 + 4);
  pk.splice(i + 1, 0, { t: pk[i].t + 0.2, data: pk[i].data }); // retransmissão TCP
  const j = pk.findIndex((p) => p.t > t0 + 6);
  pk.splice(j + 1, 0, { t: pk[j].t + 0.0004, data: pk[j].data }); // mesmo pacote gravado 2× (pktmon)
  return { packets: pk, marcas: teste ? marcas(t0, teste === '17' ? { teste: '17-nome', valorAntes: 'CANAL LIVRE', valorDurante: 'TESTE' } : {}) : null };
}

// ---------------------------------------------------------------- cenário 2: protocolo próprio, sem WebSocket e sem "24"
/**
 * App 10.0.0.5 ⇄ mesa 10.0.0.119:9000 por TCP puro.
 * - app pergunta `55 01 00 10` a cada 200 ms; mesa responde `aa 01 VV 07 MM`
 *   (VV = parâmetro, 0x32; MM = medidor aleatório);
 * - a cada 3 s a mesa manda sozinha `bb 05 00 00 00 00`;
 * - com `teste`: app envia `77 02 00 28` (VV vira 0x28) e depois `77 02 00 32` (volta).
 */
export function cenarioGenerico({ teste = false, t0 = T0, seed = 99 } = {}) {
  const APP = '10.0.0.5';
  const MESA = '10.0.0.119';
  const rand = rng(seed);
  const ev = [];
  const cli = (t, b) => ev.push({ t, app: true, b: Buffer.from(b) });
  const srv = (t, b) => ev.push({ t, app: false, b: Buffer.from(b) });
  let vv = 0x32;
  for (let t = 0.1; t < 34; t += 0.2) {
    if (teste && t > 10.8 && t < 11.0) {
      cli(10.85, [0x77, 0x02, 0x00, 0x28]);
      vv = 0x28;
    }
    if (teste && t > 22.8 && t < 23.0) {
      cli(22.85, [0x77, 0x02, 0x00, 0x32]);
      vv = 0x32;
    }
    cli(t, [0x55, 0x01, 0x00, 0x10]);
    srv(t + 0.01, [0xaa, 0x01, vv, 0x07, rand()]);
  }
  for (let t = 1.13; t < 34; t += 3) srv(t, [0xbb, 0x05, 0, 0, 0, 0]);
  ev.sort((a, b) => a.t - b.t);
  let cs = 10;
  let ss = 900;
  const pk = [];
  for (const e of ev) {
    if (e.app) {
      pk.push({ t: t0 + e.t, data: tcp(APP, 50000, MESA, 9000, cs, e.b) });
      cs += e.b.length;
    } else {
      pk.push({ t: t0 + e.t, data: tcp(MESA, 9000, APP, 50000, ss, e.b) });
      ss += e.b.length;
    }
  }
  return { packets: pk, marcas: teste ? marcas(t0, { teste: '01-teste', valorAntes: '50', valorDurante: '40' }) : null };
}
