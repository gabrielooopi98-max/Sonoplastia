// HIPÓTESE "estrutura da Axios 24".
//
// Fonte: engenharia reversa da Axios 24 publicada em
// github.com/fernandoseguins/Axioscontrol (sem licença: só usamos os fatos).
// Quadro: 0x80 | LEN | CMD | dados | CRC16-MODBUS, com LEN = dados + 3.
//
// Aqui ela é TESTADA contra o tráfego: contamos quantos bytes formam quadros
// com CRC válido. Coincidência por acaso tem chance de ~1 em 65 536 por
// quadro, então cobertura alta é evidência forte de que a ESTRUTURA confere.
// O SIGNIFICADO dos códigos (0x03, 0x06...) continua hipótese até ser
// confirmado pelos testes controlados: o relatório mostra essa diferença.

export const H24_MEANING = {
  0x00: 'informações do aparelho',
  0x03: 'alterar parâmetro (ID + valor)',
  0x04: 'nome de cena',
  0x06: 'ler parâmetros (lista de IDs → pares ID + valor)',
  0x2e: 'nome por índice',
  0x39: 'texto CHAVE=valor (modelo, firmware)',
};

export function crc16(b, start, end) {
  let crc = 0xffff;
  for (let i = start; i < end; i++) {
    crc ^= b[i];
    for (let k = 0; k < 8; k++) crc = crc & 1 ? (crc >>> 1) ^ 0xa001 : crc >>> 1;
  }
  return crc;
}

export function h24Scan(b) {
  const frames = [];
  let covered = 0;
  let hiLo = 0;
  let loHi = 0;
  let o = 0;
  while (o + 5 <= b.length) {
    if (b[o] !== 0x80 || b[o + 1] < 3 || o + b[o + 1] + 2 > b.length) {
      o++;
      continue;
    }
    const total = b[o + 1] + 2;
    const c = crc16(b, o, o + total - 2);
    const x = b[o + total - 2];
    const y = b[o + total - 1];
    const ab = x === c >> 8 && y === (c & 0xff);
    const ba = y === c >> 8 && x === (c & 0xff);
    if (ab || ba) {
      if (ab) hiLo++;
      else loHi++;
      frames.push({ cmd: b[o + 2], data: b.subarray(o + 3, o + total - 2), off: o });
      covered += total;
      o += total;
    } else o++;
  }
  return { frames, covered, hiLo, loHi };
}

export const pairs = (data) => {
  const out = [];
  for (let k = 0; k + 3 < data.length; k += 4) out.push([data.readUInt16BE(k), data.readUInt16BE(k + 2)]);
  return out;
};

/** Testa a hipótese numa conversa e, se conferir, extrai séries ID → valores. */
export function h24Analyze(c, dirs, timeAt) {
  let covered = 0;
  let total = 0;
  let nFrames = 0;
  let hiLo = 0;
  let loHi = 0;
  for (const d of dirs) {
    d.h24 = [];
    if (!c.mensagensReais && d.runs) {
      // Sem limites de mensagem: um quadro pode atravessar segmentos, então varre o fluxo inteiro.
      for (const r of d.runs) {
        const s = h24Scan(r.buf);
        total += r.buf.length;
        covered += s.covered;
        hiLo += s.hiLo;
        loHi += s.loHi;
        for (const f of s.frames) d.h24.push({ ...f, t: timeAt(r, f.off) });
      }
    } else {
      for (const m of d.msgs) {
        total += m.payload.length;
        if (m.op !== 2) continue;
        const s = h24Scan(m.payload);
        covered += s.covered;
        hiLo += s.hiLo;
        loHi += s.loHi;
        for (const f of s.frames) d.h24.push({ ...f, t: m.t, msg: m });
      }
    }
    nFrames += d.h24.length;
  }
  c.h24 = { cover: total ? covered / total : 0, frames: nFrames, hiLo, loHi };
  c.h24.confere = nFrames >= 10 && c.h24.cover >= 0.9;
  if (!c.h24.confere) return;

  // Séries de valores por ID. A origem registra QUEM enviou e com QUAL código,
  // sem dizer "leitura" ou "escrita": essa classificação exige evidência (evidencias.mjs).
  const series = new Map();
  const add = (id, t, val, origem) => {
    if (!series.has(id)) series.set(id, []);
    series.get(id).push({ t, val, origem });
  };
  const ids = {};
  const nomes = new Map();
  const textos = [];
  for (const d of dirs) {
    for (const f of d.h24) {
      const code = `0x${f.cmd.toString(16).padStart(2, '0')}`;
      if (d.papel === 'app→mesa' && f.cmd === 0x06) {
        for (let k = 0; k + 1 < f.data.length; k += 2) ids[f.data.readUInt16BE(k)] = (ids[f.data.readUInt16BE(k)] ?? 0) + 1;
      }
      // Pares ID+valor: formato visto na 24 nos códigos 0x03 (os dois lados) e 0x06 (resposta).
      if (f.cmd === 0x03 || (f.cmd === 0x06 && d.papel === 'mesa→app')) {
        for (const [id, val] of pairs(f.data)) add(id, f.t, val, `${d.papel} ${code}`);
      }
      if (d.papel === 'mesa→app' && f.cmd === 0x2e && f.data.length > 1) nomes.set(f.data[0], f.data.subarray(1));
      if (d.papel === 'mesa→app' && (f.cmd === 0x39 || f.cmd === 0x00)) textos.push(f.data);
    }
  }
  c.h24.dec = { series, idsPedidos: ids, nomes, textos };
}
