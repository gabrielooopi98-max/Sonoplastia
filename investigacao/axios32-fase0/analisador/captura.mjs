// Leitura de arquivos de captura (.pcapng / .pcap) e decodificação até TCP/UDP.
// Só lê bytes de arquivo: nenhuma rede envolvida.

export const SYNTHETIC_MARK = 'ISA-SINTETICO';

/**
 * @returns {{formato:string, pacotes:{t:number|null, link:number, data:Buffer, cortado:boolean}[],
 *   integridade:{bytesIgnorados:number, motivo:string|null, pacotesCortados:number}, comentarios:string[]}}
 */
export function readCapture(buf) {
  if (buf.length < 24) throw new Error('arquivo vazio ou pequeno demais para ser uma captura');
  const m = buf.readUInt32LE(0);
  if (m === 0x0a0d0d0a) return readPcapng(buf);
  if (m === 0xa1b2c3d4) return readPcap(buf, true, 1e6);
  if (m === 0xd4c3b2a1) return readPcap(buf, false, 1e6);
  if (m === 0xa1b23c4d) return readPcap(buf, true, 1e9);
  if (m === 0x4d3cb2a1) return readPcap(buf, false, 1e9);
  throw new Error(
    'formato desconhecido (esperado .pcapng ou .pcap). Arquivo .etl do pktmon precisa ser convertido antes (o ANALISAR.bat faz isso).',
  );
}

function readPcap(buf, le, res) {
  const u32 = (o) => (le ? buf.readUInt32LE(o) : buf.readUInt32BE(o));
  const link = u32(20);
  const out = { formato: 'pcap', pacotes: [], integridade: { bytesIgnorados: 0, motivo: null, pacotesCortados: 0 }, comentarios: [] };
  let o = 24;
  while (o < buf.length) {
    if (o + 16 > buf.length || o + 16 + u32(o + 8) > buf.length) {
      out.integridade.bytesIgnorados = buf.length - o;
      out.integridade.motivo = 'o arquivo termina no meio de um pacote (gravação interrompida?)';
      break;
    }
    const cap = u32(o + 8);
    const orig = u32(o + 12);
    const cortado = cap < orig;
    if (cortado) out.integridade.pacotesCortados++;
    out.pacotes.push({ t: u32(o) + u32(o + 4) / res, link, data: buf.subarray(o + 16, o + 16 + cap), cortado });
    o += 16 + cap;
  }
  return out;
}

function readOptions(buf, from, to, u16, onOpt) {
  let p = from;
  while (p + 4 <= to) {
    const code = u16(p);
    const olen = u16(p + 2);
    if (code === 0 || p + 4 + olen > to) break;
    onOpt(code, buf.subarray(p + 4, p + 4 + olen));
    p += 4 + ((olen + 3) & ~3);
  }
}

function readPcapng(buf) {
  const out = { formato: 'pcapng', pacotes: [], integridade: { bytesIgnorados: 0, motivo: null, pacotesCortados: 0 }, comentarios: [] };
  let o = 0;
  let le = true;
  let ifaces = [];
  const u16 = (p) => (le ? buf.readUInt16LE(p) : buf.readUInt16BE(p));
  const u32 = (p) => (le ? buf.readUInt32LE(p) : buf.readUInt32BE(p));
  while (o < buf.length) {
    if (o + 12 > buf.length) {
      out.integridade.bytesIgnorados = buf.length - o;
      out.integridade.motivo = 'o arquivo termina no meio de um bloco (gravação interrompida?)';
      break;
    }
    if (buf.readUInt32LE(o) === 0x0a0d0d0a) {
      const bom = buf.readUInt32LE(o + 8);
      if (bom === 0x1a2b3c4d) le = true;
      else if (bom === 0x4d3c2b1a) le = false;
      else throw new Error('pcapng corrompido (cabeçalho de seção inválido)');
      ifaces = [];
    }
    const type = u32(o);
    const len = u32(o + 4);
    if (len < 12 || len % 4 !== 0 || o + len > buf.length) {
      out.integridade.bytesIgnorados = buf.length - o;
      out.integridade.motivo = 'o arquivo termina no meio de um bloco (gravação interrompida?)';
      break;
    }
    if (type === 0x0a0d0d0a) {
      readOptions(buf, o + 24, o + len - 4, u16, (code, v) => {
        if (code === 1 || code === 4) out.comentarios.push(v.toString('utf8'));
      });
    } else if (type === 1) {
      const iface = { link: u16(o + 8), res: 1e6 };
      readOptions(buf, o + 16, o + len - 4, u16, (code, v) => {
        if (code === 9 && v.length >= 1) iface.res = v[0] & 0x80 ? 2 ** (v[0] & 0x7f) : 10 ** v[0];
      });
      ifaces.push(iface);
    } else if (type === 6 || type === 2) {
      const iface = ifaces[type === 6 ? u32(o + 8) : u16(o + 8)] ?? { link: -1, res: 1e6 };
      const ts = u32(o + 12) * 2 ** 32 + u32(o + 16);
      const cap = Math.min(u32(o + 20), len - 32);
      const orig = u32(o + 24);
      const cortado = cap < orig;
      if (cortado) out.integridade.pacotesCortados++;
      out.pacotes.push({ t: ts / iface.res, link: iface.link, data: buf.subarray(o + 28, o + 28 + cap), cortado });
    } else if (type === 3) {
      const iface = ifaces[0] ?? { link: -1 };
      const orig = u32(o + 8);
      const cap = Math.min(orig, len - 16);
      if (cap < orig) out.integridade.pacotesCortados++;
      out.pacotes.push({ t: null, link: iface.link, data: buf.subarray(o + 12, o + 12 + cap), cortado: cap < orig });
    }
    o += len;
  }
  return out;
}

// ---------------------------------------------------------------- enlace → IP
export const SUPPORTED_LINKS = new Set([0, 1, 12, 14, 101, 105, 108, 113, 127, 228, 229, 276]);
export const LINK_NAMES = {
  0: 'loopback', 1: 'Ethernet', 101: 'IP puro', 105: 'Wi-Fi 802.11', 127: 'Wi-Fi radiotap', 113: 'Linux SLL', 276: 'Linux SLL2',
};
export const PROTO_NAMES = { 1: 'ICMP', 2: 'IGMP', 58: 'ICMPv6' };

const byEthertype = (et, d) => (et === 0x0800 ? { v: 4, d } : et === 0x86dd ? { v: 6, d } : null);
const rawIp = (d) => (!d.length ? null : d[0] >> 4 === 4 ? { v: 4, d } : d[0] >> 4 === 6 ? { v: 6, d } : null);

function wifi(d) {
  if (d.length < 24) return null;
  const fc0 = d[0];
  const fc1 = d[1];
  if (((fc0 >> 2) & 3) !== 2) return null; // só quadros de dados
  if (fc1 & 0x40) return null; // criptografado: ilegível
  let o = (fc1 & 3) === 3 ? 30 : 24;
  if (fc0 & 0x80) {
    o += 2; // QoS
    if (fc1 & 0x80) o += 4; // HT control
  }
  if (d.length < o + 8 || d[o] !== 0xaa || d[o + 1] !== 0xaa) return null;
  return byEthertype(d.readUInt16BE(o + 6), d.subarray(o + 8));
}

export function linkToIp(link, d) {
  switch (link) {
    case 1: {
      if (d.length < 14) return null;
      let o = 12;
      let et = d.readUInt16BE(o);
      while ((et === 0x8100 || et === 0x88a8) && d.length >= o + 6) {
        o += 4;
        et = d.readUInt16BE(o);
      }
      return byEthertype(et, d.subarray(o + 2));
    }
    case 0:
    case 108: {
      if (d.length < 4) return null;
      const le = d.readUInt32LE(0);
      const fam = [2, 24, 28, 30].includes(le) && link === 0 ? le : d.readUInt32BE(0);
      return fam === 2 ? { v: 4, d: d.subarray(4) } : [24, 28, 30].includes(fam) ? { v: 6, d: d.subarray(4) } : null;
    }
    case 12:
    case 14:
    case 101:
      return rawIp(d);
    case 228:
      return { v: 4, d };
    case 229:
      return { v: 6, d };
    case 113:
      return d.length >= 16 ? byEthertype(d.readUInt16BE(14), d.subarray(16)) : null;
    case 276:
      return d.length >= 20 ? byEthertype(d.readUInt16BE(0), d.subarray(20)) : null;
    case 105:
      return wifi(d);
    case 127:
      return d.length >= 4 ? wifi(d.subarray(d.readUInt16LE(2))) : null;
    default:
      return null;
  }
}

const ipv4 = (d, o) => `${d[o]}.${d[o + 1]}.${d[o + 2]}.${d[o + 3]}`;
const ipv6 = (d, o) => {
  const g = [];
  for (let i = 0; i < 16; i += 2) g.push(d.readUInt16BE(o + i).toString(16));
  return g.join(':');
};

export function parseIp({ v, d }) {
  if (v === 4) {
    if (d.length < 20) return null;
    const ihl = (d[0] & 15) * 4;
    // No Windows, pacotes que saem podem ser gravados antes da segmentação da
    // placa (total = 0 ou maior que o real): nesse caso vale o tamanho gravado.
    const total = Math.min(d.readUInt16BE(2) || d.length, d.length);
    const fr = d.readUInt16BE(6);
    return { proto: d[9], src: ipv4(d, 12), dst: ipv4(d, 16), frag: (fr & 0x2000) !== 0 || (fr & 0x1fff) !== 0, l4: d.subarray(ihl, total) };
  }
  if (d.length < 40) return null;
  let nh = d[6];
  let o = 40;
  const end = Math.min(40 + d.readUInt16BE(4), d.length);
  while ([0, 43, 60].includes(nh) && o + 8 <= end) {
    nh = d[o];
    o += (d[o + 1] + 1) * 8;
  }
  return { proto: nh, src: `[${ipv6(d, 8)}]`, dst: `[${ipv6(d, 24)}]`, frag: nh === 44, l4: d.subarray(o, end) };
}
