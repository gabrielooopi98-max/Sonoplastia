// Análise completa: arquivo → pacotes → conversas → mensagens → evidências.

import { createHash } from 'node:crypto';
import { readCapture, linkToIp, parseIp, SUPPORTED_LINKS, LINK_NAMES, PROTO_NAMES, SYNTHETIC_MARK } from './captura.mjs';
import { addTcp, addUdp, reassemble, detectTcpProtocol, serverOf, timeAt } from './fluxo.mjs';
import { h24Analyze } from './axios24.mjs';

const inc = (obj, k, n = 1) => (obj[k] = (obj[k] ?? 0) + n);
export const sha256 = (buf) => createHash('sha256').update(buf).digest('hex');

/**
 * @param {Buffer} buf conteúdo do arquivo (nunca alterado)
 * @param {{name:string, mesaIp?:string|null, marcas?:object|null, tipo?:string}} meta
 */
export function analyzeBuffer(buf, { name, mesaIp = null, marcas = null, tipo = null }) {
  const hash = sha256(buf);
  let cap;
  try {
    cap = readCapture(buf);
  } catch (e) {
    return { name, hash, error: e.message };
  }
  const sintetico = cap.comentarios.some((c) => c.includes(SYNTHETIC_MARK)) || /sint[eé]tic/i.test(name);
  const st = { pacotes: cap.pacotes.length, semSuporte: 0, naoIp: 0, fragmentos: 0, duplicados: 0, outros: {}, links: {} };
  const convs = new Map();
  let t0 = null;
  let tLast = 0;
  const recent = [];
  for (const p of cap.pacotes) {
    const t = p.t ?? tLast;
    tLast = t;
    t0 ??= t;
    // O mesmo pacote registrado duas vezes (ex.: pktmon em mais de um ponto da placa).
    if (recent.some((r) => Math.abs(r.t - t) < 0.005 && r.data.equals(p.data))) {
      st.duplicados++;
      continue;
    }
    recent.push({ t, data: p.data });
    if (recent.length > 8) recent.shift();
    inc(st.links, LINK_NAMES[p.link] ?? `tipo ${p.link}`);
    const w = linkToIp(p.link, p.data);
    if (!w) {
      if (SUPPORTED_LINKS.has(p.link)) st.naoIp++;
      else st.semSuporte++;
      continue;
    }
    const ip = parseIp(w);
    if (!ip) {
      st.naoIp++;
      continue;
    }
    if (ip.frag) {
      st.fragmentos++;
      continue;
    }
    const rt = t - t0;
    if (ip.proto === 6 && ip.l4.length >= 20) addTcp(convs, ip, rt, p.cortado);
    else if (ip.proto === 17 && ip.l4.length >= 8) addUdp(convs, ip, rt, p.cortado);
    else inc(st.outros, PROTO_NAMES[ip.proto] ?? `protocolo IP ${ip.proto}`);
  }
  const list = [...convs.values()].sort((a, b) => b.bytes - a.bytes);
  for (const c of list) finishConv(c, mesaIp);

  const file = {
    name,
    hash,
    formato: cap.formato,
    sintetico,
    integridade: cap.integridade,
    st,
    convs: list,
    duracao: t0 === null ? 0 : tLast - t0,
    t0abs: t0,
    marcas,
    tipo: tipo ?? (/^00/.test(name) ? 'repouso' : 'alteracao'),
  };
  alignMarks(file);
  return file;
}

function finishConv(c, mesaIp) {
  const dirs = [...c.dirs.values()];
  if (c.proto === 'TCP') {
    for (const d of dirs) {
      const r = reassemble(d.segs, d.synSeq);
      Object.assign(d, { runs: r.runs, dup: r.dup, gapBytes: r.gapBytes, gaps: r.gaps });
      delete d.segs;
    }
    detectTcpProtocol(c, dirs);
  } else {
    c.protocolo = 'UDP';
    c.protocoloEvidencia = 'datagramas UDP (cada datagrama é uma mensagem)';
    c.mensagensReais = true;
  }
  [c.server, c.serverPor] = serverOf(c, mesaIp);
  for (const d of dirs) d.papel = d.from === c.server ? 'mesa→app' : 'app→mesa';
  h24Analyze(c, dirs, timeAt);
}

/** Converte as marcações (horário ISO, relógio do netbook) para segundos desde o início da gravação. */
function alignMarks(file) {
  const m = file.marcas;
  file.marcasRel = null;
  file.marcasAviso = null;
  if (!m || file.t0abs === null) return;
  const keys = ['inicio', 'pedidoAlteracao', 'alteracao', 'pedidoDesfazer', 'desfeito', 'fim'];
  const rel = {};
  for (const k of keys) {
    if (!m[k]) continue;
    const ms = Date.parse(m[k]);
    if (Number.isFinite(ms)) rel[k] = ms / 1000 - file.t0abs;
  }
  rel.eventos = (m.eventos ?? []).map((e) => ({ rotulo: e.rotulo, t: Date.parse(e.t) / 1000 - file.t0abs })).filter((e) => Number.isFinite(e.t));
  const vals = keys.map((k) => rel[k]).filter((v) => v !== undefined);
  // O relógio das marcações e o da gravação são o mesmo (netbook); se não baterem, não usamos.
  if (vals.some((v) => v < -10 || v > file.duracao + 10)) {
    file.marcasAviso = 'as marcações não batem com o horário da gravação (relógios diferentes?): fases ESTIMADAS';
    return;
  }
  file.marcasRel = rel;
}

/** Servidor principal: o lado servidor com mais bytes somando todos os arquivos. */
export function mainServer(files, mesaIp) {
  const bytes = {};
  for (const f of files) for (const c of f.convs ?? []) bytes[c.server] = (bytes[c.server] ?? 0) + c.bytes;
  const list = Object.entries(bytes).sort((a, b) => b[1] - a[1]);
  if (mesaIp) {
    const hit = list.find(([s]) => s.startsWith(mesaIp + ':'));
    if (hit) return { server: hit[0], por: 'IP informado + lado servidor com mais tráfego' };
  }
  return list[0] ? { server: list[0][0], por: 'lado servidor com mais tráfego' } : { server: null, por: null };
}
