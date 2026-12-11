// Conversas TCP/UDP, remontagem do fluxo TCP e reconhecimento de WebSocket.

import { safeText } from './privacidade.mjs';

// ---------------------------------------------------------------- conversas
export function getConv(convs, proto, src, dst) {
  const [a, b] = [src, dst].sort();
  const key = `${proto}|${a}|${b}`;
  let c = convs.get(key);
  if (!c) {
    c = { proto, ends: [a, b], pkts: 0, bytes: 0, first: null, last: 0, syn: [], events: [], dirs: new Map() };
    convs.set(key, c);
  }
  let d = c.dirs.get(src);
  if (!d) {
    d = { from: src, to: dst, segs: [], msgs: [], bytes: 0, pkts: 0, dupUdp: 0, cortados: 0 };
    c.dirs.set(src, d);
  }
  return [c, d];
}

function touch(c, d, t, n) {
  c.pkts++;
  c.bytes += n;
  c.first ??= t;
  c.last = t;
  d.pkts++;
  d.bytes += n;
}

export function addTcp(convs, ip, t, cortado) {
  const l = ip.l4;
  const off = (l[12] >> 4) * 4;
  if (off < 20 || off > l.length) return;
  const src = `${ip.src}:${l.readUInt16BE(0)}`;
  const dst = `${ip.dst}:${l.readUInt16BE(2)}`;
  const [c, d] = getConv(convs, 'TCP', src, dst);
  const flags = l[13];
  const payload = l.subarray(off);
  touch(c, d, t, payload.length);
  if (cortado) d.cortados++;
  const seq = l.readUInt32BE(4);
  if (flags & 2) {
    d.synSeq = seq;
    if (!(flags & 16)) {
      c.syn.push({ to: dst, t });
      c.events.push({ t, what: `SYN: ${src} abriu conexão com ${dst}` });
    }
  }
  if (flags & 1) c.events.push({ t, what: `FIN: ${src} encerrou a conexão` });
  if (flags & 4) c.events.push({ t, what: `RST: ${src} derrubou a conexão` });
  if (payload.length) d.segs.push({ seq, data: payload, t });
}

export function addUdp(convs, ip, t, cortado) {
  const l = ip.l4;
  const src = `${ip.src}:${l.readUInt16BE(0)}`;
  const dst = `${ip.dst}:${l.readUInt16BE(2)}`;
  const [c, d] = getConv(convs, 'UDP', src, dst);
  const payload = l.subarray(8, Math.max(8, Math.min(l.length, l.readUInt16BE(4) || l.length)));
  // Cópia idêntica em menos de 2 ms = o mesmo datagrama registrado duas vezes.
  for (let i = d.msgs.length - 1; i >= 0 && t - d.msgs[i].t < 0.002; i--) {
    if (d.msgs[i].payload.equals(payload)) {
      d.dupUdp++;
      return;
    }
  }
  touch(c, d, t, payload.length);
  if (cortado) d.cortados++;
  d.msgs.push({ t, payload, op: 2 });
}

// ---------------------------------------------------------------- remontagem TCP
// Junta os segmentos de um sentido na ordem do número de sequência,
// descartando retransmissões e cópias. Onde faltar dado (perda na captura ou
// pacote cortado), abre um novo trecho (run): nada é inventado no buraco.
export function reassemble(segs, synSeq) {
  if (!segs.length) return { runs: [], dup: 0, gapBytes: 0, gaps: 0 };
  const base = synSeq !== undefined ? (synSeq + 1) >>> 0 : segs[0].seq;
  const rel = (s) => {
    let r = (s - base) >>> 0;
    if (r > 0x7fffffff) r -= 0x100000000;
    return r;
  };
  const list = segs.map((s, i) => ({ r: rel(s.seq), data: s.data, t: s.t, i })).sort((a, b) => a.r - b.r || a.i - b.i);
  const runs = [];
  let cur = null;
  let next = -Infinity;
  let dup = 0;
  let gapBytes = 0;
  let gaps = 0;
  for (const s of list) {
    const end = s.r + s.data.length;
    if (end <= next) {
      dup++;
      continue;
    }
    if (cur && s.r > next) {
      gapBytes += s.r - next;
      gaps++;
      cur = null;
    }
    if (!cur) {
      cur = { parts: [], marks: [], len: 0 };
      runs.push(cur);
      next = s.r;
    }
    const piece = s.data.subarray(Math.max(0, next - s.r));
    cur.marks.push({ off: cur.len, t: s.t });
    cur.parts.push(piece);
    cur.len += piece.length;
    next = end;
  }
  for (const r of runs) {
    r.buf = Buffer.concat(r.parts);
    delete r.parts;
  }
  return { runs, dup, gapBytes, gaps };
}

export function timeAt(run, off) {
  let lo = 0;
  let hi = run.marks.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (run.marks[mid].off <= off) lo = mid;
    else hi = mid - 1;
  }
  return run.marks[lo].t;
}

const nextBound = (run, x) => {
  for (const m of run.marks) if (m.off > x) return m.off;
  return null;
};

// ---------------------------------------------------------------- WebSocket (RFC 6455)
const WS_OPS = new Set([0, 1, 2, 8, 9, 10]);

function wsFrame(buf, o, masked) {
  if (o + 2 > buf.length) return 'short';
  const b0 = buf[o];
  const b1 = buf[o + 1];
  const fin = (b0 & 0x80) !== 0;
  const op = b0 & 15;
  if (!WS_OPS.has(op) || (b0 & 0x30) !== 0) return null; // RSV2/RSV3 nunca são usados
  if (((b1 & 0x80) !== 0) !== masked) return null; // cliente sempre mascara; servidor nunca
  let len = b1 & 0x7f;
  let h = 2;
  if (op >= 8 && (!fin || len > 125)) return null;
  if (len === 126) {
    if (o + 4 > buf.length) return 'short';
    len = buf.readUInt16BE(o + 2);
    h = 4;
    if (len < 126) return null;
  } else if (len === 127) {
    if (o + 10 > buf.length) return 'short';
    const hi = buf.readUInt32BE(o + 2);
    len = buf.readUInt32BE(o + 6);
    h = 10;
    if (hi !== 0 || len < 65536 || len > 16 * 2 ** 20) return null;
  }
  const mk = masked ? 4 : 0;
  if (o + h + mk + len > buf.length) return 'short';
  let payload = buf.subarray(o + h + mk, o + h + mk + len);
  if (masked) {
    const key = buf.subarray(o + h, o + h + 4);
    payload = Buffer.from(payload);
    for (let i = 0; i < payload.length; i++) payload[i] ^= key[i & 3];
  }
  return { fin, op, rsv1: (b0 & 0x40) !== 0, payload, size: h + mk + len, off: o };
}

function wsAttempt(buf, start, masked) {
  const frames = [];
  let o = start;
  while (o < buf.length) {
    const f = wsFrame(buf, o, masked);
    if (!f || f === 'short') break;
    frames.push(f);
    o += f.size;
  }
  // Uma tentativa só vale se emendar 2 quadros, ou 1 quadro que fecha o trecho exato.
  return { frames, end: o, ok: frames.length >= 2 || (frames.length === 1 && o === buf.length) };
}

// A captura quase sempre começa com a conexão já aberta (o AX Control já
// estava conectado): procuramos o início de quadro nas fronteiras dos segmentos.
export function parseWsRuns(runs, masked, startOff = 0) {
  const msgs = [];
  let covered = 0;
  let total = 0;
  const closes = [];
  let compressed = 0;
  let control = 0;
  runs.forEach((run, ri) => {
    let pos = ri === 0 ? startOff : 0;
    total += run.buf.length - pos;
    let frag = null;
    while (pos !== null && pos < run.buf.length) {
      const a = wsAttempt(run.buf, pos, masked);
      if (a.ok) {
        for (const f of a.frames) {
          covered += f.size;
          const t = timeAt(run, f.off);
          if (f.op >= 8) {
            control++;
            if (f.op === 8) closes.push(t);
            continue;
          }
          if (f.rsv1) compressed++;
          if (f.op !== 0) frag = { t, op: f.op, parts: [f.payload], z: f.rsv1, frames: 1 };
          else if (frag) {
            frag.parts.push(f.payload);
            frag.frames++;
          } else continue; // continuação cujo início ficou fora da captura
          if (f.fin) {
            msgs.push({ t: frag.t, op: frag.op, payload: Buffer.concat(frag.parts), comprimida: frag.z, quadros: frag.frames });
            frag = null;
          }
        }
        if (a.end >= run.buf.length) break;
        pos = nextBound(run, a.end);
      } else {
        pos = nextBound(run, pos);
      }
    }
  });
  return { msgs, cover: total ? covered / total : 0, closes, compressed, control };
}

// ---------------------------------------------------------------- TLS (conexão criptografada)
// Registro TLS: tipo 20–23, versão 3.x, tamanho até 2^14 + 2048. Se quase todos
// os bytes formam registros assim, o conteúdo é criptografado e não dá para ler.
function tlsCover(runs) {
  let covered = 0;
  let total = 0;
  for (const run of runs) {
    const b = run.buf;
    total += b.length;
    let pos = 0;
    while (pos !== null && pos < b.length) {
      let o = pos;
      let n = 0;
      while (o + 5 <= b.length && b[o] >= 20 && b[o] <= 23 && b[o + 1] === 3 && b[o + 2] <= 4) {
        const len = b.readUInt16BE(o + 3);
        if (len === 0 || len > 18432 || o + 5 + len > b.length) break;
        o += 5 + len;
        n++;
      }
      if (n) {
        covered += o - pos;
        if (o >= b.length) break;
        pos = nextBound(run, o);
      } else pos = nextBound(run, pos);
    }
  }
  return total ? covered / total : 0;
}

// ---------------------------------------------------------------- protocolo de cada conversa
export function detectTcpProtocol(c, dirs) {
  // 1) Aperto de mão HTTP → WebSocket (só aparece se a gravação pegou a conexão sendo aberta).
  const cli = dirs.find((d) => d.runs[0]?.buf.subarray(0, 4).toString('latin1') === 'GET ');
  if (cli) {
    const head = cli.runs[0].buf.toString('latin1', 0, Math.min(cli.runs[0].buf.length, 4096));
    const endH = head.indexOf('\r\n\r\n');
    if (endH > 0 && /^upgrade:\s*websocket/im.test(head.slice(0, endH))) {
      const srv = dirs.find((d) => d !== cli);
      const sHead = srv?.runs[0]?.buf.toString('latin1', 0, Math.min(srv.runs[0].buf.length, 4096)) ?? '';
      const sEnd = sHead.indexOf('\r\n\r\n');
      c.handshake = {
        pedido: safeText(head.slice(0, head.indexOf('\r\n'))), // URL pode ter ?token=...
        resposta: safeText(sHead.slice(0, Math.max(0, sHead.indexOf('\r\n')))) || '(resposta não capturada)',
        subprotocolo: safeText((head.match(/^sec-websocket-protocol:\s*(.*)$/im) ?? [])[1] ?? '') || null,
        extensoes: (sHead.match(/^sec-websocket-extensions:\s*(.*)$/im) ?? [])[1] ?? null,
      };
      cli.ws = { ...parseWsRuns(cli.runs, true, endH + 4), masked: true };
      if (srv && sEnd > 0) srv.ws = { ...parseWsRuns(srv.runs, false, sEnd + 4), masked: false };
    }
  }
  // 2) Sem aperto de mão: os bytes têm a estrutura de quadros WebSocket?
  for (const d of dirs) {
    if (d.ws || !d.runs.length) continue;
    const m = parseWsRuns(d.runs, true);
    const u = parseWsRuns(d.runs, false);
    d.ws = m.cover >= u.cover ? { ...m, masked: true } : { ...u, masked: false };
  }
  const data = dirs.filter((d) => d.runs.length);
  const wsOk = data.length > 0 && data.every((d) => d.ws.cover >= 0.9);
  const papeisOk = data.length < 2 || data[0].ws.masked !== data[1].ws.masked;
  if (wsOk && papeisOk) {
    c.protocolo = 'WebSocket';
    c.protocoloEvidencia = c.handshake
      ? 'aperto de mão HTTP "Upgrade: websocket" capturado'
      : `estrutura de quadros WebSocket em ${data.map((d) => `${Math.round(d.ws.cover * 100)}%`).join(' e ')} dos bytes, com máscara só do lado cliente (aperto de mão não capturado: a conexão já estava aberta)`;
    for (const d of dirs) d.msgs = d.ws?.msgs ?? [];
    c.mensagensReais = true;
    return;
  }
  // 3) Criptografado (TLS, ex.: wss://)?
  const tls = data.map((d) => tlsCover(d.runs));
  if (data.length && tls.every((x) => x >= 0.9)) {
    c.protocolo = 'TLS (criptografado)';
    c.protocoloEvidencia = `estrutura de registros TLS em ${tls.map((x) => `${Math.round(x * 100)}%`).join(' e ')} dos bytes`;
    c.criptografada = true;
  }
  // 4) HTTP comum?
  const httpLines = [];
  for (const d of data) {
    for (const r of d.runs) {
      const txt = r.buf.toString('latin1', 0, Math.min(r.buf.length, 200000));
      for (const m of txt.matchAll(/^(GET|POST|PUT|HEAD|OPTIONS) (\S+) HTTP\/1\.[01]|^HTTP\/1\.[01] (\d{3})/gm)) httpLines.push(safeText(m[0]));
    }
  }
  if (c.criptografada) {
    // o conteúdo não pode ser lido; segue abaixo só com tamanhos e horários
  } else if (httpLines.length) {
    c.protocolo = 'HTTP';
    c.protocoloEvidencia = 'linhas de pedido/resposta HTTP em texto';
    c.http = httpLines.slice(0, 30);
  } else {
    c.protocolo = 'TCP (formato próprio, desconhecido)';
    c.protocoloEvidencia = `não tem estrutura de WebSocket (${data.map((d) => `${Math.round((d.ws?.cover ?? 0) * 100)}%`).join(' e ')}) nem de HTTP`;
  }
  // Sem limites de mensagem conhecidos: cada segmento TCP vira uma "mensagem" (aproximação declarada no relatório).
  for (const d of dirs) {
    d.wsTentativa = d.ws ? d.ws.cover : 0;
    d.ws = null;
    d.msgs = [];
    for (const r of d.runs) {
      r.marks.forEach((mk, i) => {
        const end = i + 1 < r.marks.length ? r.marks[i + 1].off : r.buf.length;
        d.msgs.push({ t: mk.t, payload: r.buf.subarray(mk.off, end), op: 2 });
      });
    }
  }
  c.mensagensReais = false;
}

export function serverOf(c, mesaIp) {
  const dirs = [...c.dirs.values()];
  const wsServer = dirs.find((d) => d.ws && !d.ws.masked && d.ws.cover >= 0.9);
  const wsClient = dirs.find((d) => d.ws && d.ws.masked && d.ws.cover >= 0.9);
  if (wsServer) return [wsServer.from, 'medido: lado que envia quadros WebSocket sem máscara (servidor)'];
  if (wsClient) return [wsClient.to, 'medido: o outro lado envia quadros com máscara (cliente)'];
  if (c.syn.length) return [c.syn[0].to, 'medido: recebeu o pedido de conexão (SYN)'];
  if (mesaIp) {
    const e = c.ends.find((x) => x.startsWith(mesaIp + ':'));
    if (e) return [e, 'informado: IP da mesa salvo em mesa.txt / --mesa'];
  }
  const port = (e) => Number(e.slice(e.lastIndexOf(':') + 1));
  const e = port(c.ends[0]) <= port(c.ends[1]) ? c.ends[0] : c.ends[1];
  return [e, 'hipótese: porta menor (portas altas costumam ser do cliente)'];
}
