// Evidências: fases de cada teste, valores que mudaram, medidores, tipos de
// mensagem e o grau de confiança de cada interpretação.
//
// Regra: nenhuma mensagem é chamada de "leitura" ou "escrita" pelo que a
// Axios 24 faria. A classificação vem do COMPORTAMENTO medido (periodicidade,
// resposta da outra ponta, coincidência com o instante em que o técnico mexeu,
// presença no repouso). A hipótese da 24 só aparece ao lado, como comparação.

import { safeStrings } from './privacidade.mjs';

export const CONF = { ALTA: 'ALTA', MEDIA: 'MÉDIA', BAIXA: 'BAIXA' };

export const hex = (b, max = 32) =>
  [...b.subarray(0, max)].map((x) => x.toString(16).padStart(2, '0')).join(' ') + (b.length > max ? ' …' : '');
/** Formato de uma mensagem: tamanho + primeiros bytes (3 para classificar tipos; 2 para séries de valores). */
export const shapeKey = (p, n = 3) => `${p.length} B · ${hex(p, n) || '(vazio)'}`;
export const median = (a) => {
  if (!a.length) return NaN;
  const s = [...a].sort((x, y) => x - y);
  return s[Math.floor(s.length / 2)];
};
const inside = (t, [a, b]) => t >= a && t < b;

// ---------------------------------------------------------------- mensagens por papel
/** A conversa com a mesa é criptografada (TLS)? */
export const isEncrypted = (file, serverKey) => file.convs.some((c) => c.server === serverKey && c.criptografada);

export function roleMessages(file, serverKey) {
  const out = { 'app→mesa': [], 'mesa→app': [] };
  for (const c of file.convs) {
    if (c.server !== serverKey) continue;
    for (const d of c.dirs.values()) for (const m of d.msgs) out[d.papel].push(m);
  }
  for (const k of Object.keys(out)) out[k].sort((a, b) => a.t - b.t);
  return out;
}

// ---------------------------------------------------------------- fases do teste
/**
 * antes / janela da alteração / durante / janela do desfazer / depois.
 * Com marcações (ENTER do técnico) as fases são exatas; sem elas, estimadas
 * pela proporção do ritmo do roteiro, e a confiança fica limitada a MÉDIA.
 */
export function phasesOf(file) {
  if (file.tipo !== 'alteracao') return null;
  const m = file.marcasRel;
  const d = file.duracao;
  if (m && Number.isFinite(m.alteracao) && Number.isFinite(m.desfeito)) {
    const p1 = Number.isFinite(m.pedidoAlteracao) ? m.pedidoAlteracao : m.alteracao - 6;
    const p2 = Number.isFinite(m.pedidoDesfazer) ? m.pedidoDesfazer : m.desfeito - 6;
    return {
      fonte: 'marcações do técnico',
      exata: true,
      antes: [0, p1 - 0.3],
      janela1: [p1 - 0.3, m.alteracao + 1.5],
      durante: [m.alteracao + 1.5, p2 - 0.3],
      janela2: [p2 - 0.3, m.desfeito + 1.5],
      depois: [m.desfeito + 1.5, d + 1],
    };
  }
  if (d < 15) return null;
  return {
    fonte: 'ESTIMADA pelo ritmo do roteiro (sem marcações)',
    exata: false,
    antes: [0, d * 0.25],
    janela1: [d * 0.25, d * 0.42],
    durante: [d * 0.42, d * 0.6],
    janela2: [d * 0.6, d * 0.78],
    depois: [d * 0.78, d + 1],
  };
}

// ---------------------------------------------------------------- séries de valores
/** Séries "endereço → valores no tempo". Pela hipótese da 24 (se o CRC conferiu) ou genéricas (byte a byte). */
export function seriesOf(file, serverKey, modo) {
  const out = new Map();
  if (modo === 'axios24') {
    for (const c of file.convs) {
      if (c.server !== serverKey || !c.h24?.dec) continue;
      for (const [id, list] of c.h24.dec.series) {
        const k = `ID 0x${id.toString(16).toUpperCase().padStart(4, '0')}`;
        if (!out.has(k)) out.set(k, []);
        out.get(k).push(...list);
      }
    }
  } else {
    // Bytes criptografados mudam o tempo todo: procurar "valores" neles só geraria candidatos falsos.
    if (isEncrypted(file, serverKey)) return out;
    const roles = roleMessages(file, serverKey);
    for (const [papel, msgs] of Object.entries(roles)) {
      const groups = new Map();
      for (const m of msgs) {
        const k = shapeKey(m.payload, 2);
        if (!groups.has(k)) groups.set(k, []);
        groups.get(k).push(m);
      }
      for (const [k, list] of groups) {
        const len = list[0].payload.length;
        if (len > 1500) continue;
        const varying = [];
        for (let i = 2; i < len; i++) {
          const v0 = list[0].payload[i];
          if (list.some((x) => x.payload[i] !== v0)) varying.push(i);
        }
        // Agrupa bytes vizinhos que variam em campos de até 2 bytes (valor de 16 bits).
        for (let j = 0; j < varying.length; ) {
          const a = varying[j];
          const b = j + 1 < varying.length && varying[j + 1] === a + 1 ? a + 1 : a;
          const key = `${papel} · ${k} · byte${a === b ? ` ${a}` : `s ${a}-${b}`}`;
          out.set(
            key,
            list.map((x) => ({ t: x.t, val: a === b ? x.payload[a] : x.payload.readUInt16BE(a), origem: papel })),
          );
          j += b === a ? 1 : 2;
        }
      }
    }
  }
  for (const l of out.values()) l.sort((a, b) => a.t - b.t);
  return out;
}

/** Para o modo genérico: o mesmo endereço no repouso (o campo pode não variar lá, então é recalculado). */
export function baselineSeriesFor(base, serverKey, key, modo, baseSeries) {
  if (baseSeries.has(key)) return baseSeries.get(key);
  if (modo === 'axios24' || !base) return null;
  const m = key.match(/^(app→mesa|mesa→app) · (.+) · bytes? (\d+)(?:-(\d+))?$/);
  if (!m) return null;
  const [, papel, shape, a, b] = m;
  const list = roleMessages(base, serverKey)[papel].filter((x) => shapeKey(x.payload, 2) === shape);
  if (!list.length) return null;
  const i = Number(a);
  return list.map((x) => ({ t: x.t, val: b === undefined ? x.payload[i] : x.payload.readUInt16BE(i) }));
}

const distinct = (l) => new Set(l.map((x) => x.val));
const modeOf = (vals) => {
  const c = new Map();
  for (const v of vals) c.set(v, (c.get(v) ?? 0) + 1);
  return [...c].sort((a, b) => b[1] - a[1])[0]?.[0];
};

// ---------------------------------------------------------------- candidatos (o que mudou)
/**
 * Avalia cada endereço que mudou num teste.
 * @returns {{candidatos:object[], medidores:object[]}}
 */
export function evaluateChanges(testSeries, base, serverKey, modo, baseSeries, ph) {
  const candidatos = [];
  const medidores = [];
  for (const [key, list] of testSeries) {
    const baseList = baselineSeriesFor(base, serverKey, key, modo, baseSeries);
    const dv = distinct(list);
    const baseLast = baseList?.at(-1)?.val;
    if (dv.size < 2 && (baseLast === undefined || baseLast === list[0].val)) continue;

    const baseVaria = baseList ? distinct(baseList).size > 1 : null;
    const trans = [];
    for (let i = 1; i < list.length; i++) if (list[i].val !== list[i - 1].val) trans.push({ t: list[i].t, de: list[i - 1].val, para: list[i].val });
    if (baseVaria) {
      medidores.push({ key, mudancas: trans.length, motivo: 'também varia no repouso (ninguém mexendo)' });
      continue;
    }
    if (!ph) {
      candidatos.push({ key, conf: CONF.BAIXA, valores: { antes: list[0].val, durante: null, depois: list.at(-1).val }, trans, evid: ['sem fases (teste sem marcações e curto demais)'] });
      continue;
    }
    const A = list.filter((x) => inside(x.t, ph.antes)).map((x) => x.val);
    const B = list.filter((x) => inside(x.t, ph.durante)).map((x) => x.val);
    const C = list.filter((x) => inside(x.t, ph.depois)).map((x) => x.val);
    const est = (v) => new Set(v).size <= 1;
    // Varia sozinho com ninguém mexendo (dentro das fases paradas) = comportamento de medidor.
    if ((A.length > 2 && !est(A)) || (B.length > 2 && !est(B)) || (C.length > 2 && !est(C))) {
      medidores.push({ key, mudancas: trans.length, motivo: 'varia nas fases em que ninguém mexe' });
      continue;
    }
    if (!A.length && !B.length && !C.length) continue; // só existe nas janelas: listado em "mensagens nas janelas"
    const a = A.length ? modeOf(A) : baseLast;
    const b = B.length ? modeOf(B) : undefined;
    const c = C.length ? modeOf(C) : undefined;
    const nasJanelas = trans.length > 0 && trans.every((x) => inside(x.t, ph.janela1) || inside(x.t, ph.janela2));
    const evid = [];
    if (baseList) evid.push(`parado no repouso (${baseList.length} valores, sempre ${baseList[0].val})`);
    else evid.push(base ? 'não aparece no repouso' : 'sem arquivo de repouso para comparar');
    evid.push(`antes = ${a ?? '—'} · durante = ${b ?? '—'} · depois = ${c ?? '—'}`);
    evid.push(
      trans.length
        ? `${trans.length} mudança(s), ${nasJanelas ? 'todas dentro das janelas em que o técnico alterou/desfez' : 'nem todas dentro das janelas da alteração'}`
        : 'valor diferente do repouso, sem mudança dentro do teste',
    );
    let conf = CONF.BAIXA;
    const fezDesfez = a !== undefined && b !== undefined && c !== undefined && a !== b && c === a;
    if (fezDesfez && nasJanelas) conf = ph.exata && baseList ? CONF.ALTA : CONF.MEDIA;
    else if (a !== undefined && b !== undefined && a !== b && nasJanelas) conf = CONF.MEDIA;
    if (fezDesfez) evid.push('padrão faz-e-desfaz: mudou na alteração e voltou ao valor original ao desfazer');
    if (!ph.exata && conf === CONF.ALTA) conf = CONF.MEDIA;
    candidatos.push({ key, conf, valores: { antes: a, durante: b, depois: c }, trans, evid, origens: [...new Set(list.map((x) => x.origem).filter(Boolean))] });
  }
  const ord = { [CONF.ALTA]: 0, [CONF.MEDIA]: 1, [CONF.BAIXA]: 2 };
  candidatos.sort((x, y) => ord[x.conf] - ord[y.conf] || (x.trans[0]?.t ?? 0) - (y.trans[0]?.t ?? 0));
  return { candidatos, medidores };
}

// ---------------------------------------------------------------- pista de codificação
/** Converte "−10 dB", "2 kHz", "4:1", "L100" etc. num número (ou null). */
export function parseTyped(s) {
  if (s === null || s === undefined) return null;
  const t = String(s).trim().replace(',', '.').replace('−', '-');
  if (!t) return null;
  if (/^(desl|off|não|nao)/i.test(t)) return 0;
  if (/^(lig|on|sim)/i.test(t)) return 1;
  if (/^c(entro)?$/i.test(t)) return 0;
  const lr = t.match(/^([LER])\s*(\d+)/i);
  if (lr) return (/[LE]/i.test(lr[1]) ? -1 : 1) * Number(lr[2]);
  const m = t.match(/-?\d+(\.\d+)?/);
  if (!m) return null;
  let v = Number(m[0]);
  if (/k\s*hz/i.test(t)) v *= 1000;
  return v;
}

export function encodingHint(cand, marcas) {
  const va = parseTyped(marcas?.valorAntes);
  const vb = parseTyped(marcas?.valorDurante);
  const { antes: a, durante: b } = cand.valores;
  if (va === null || vb === null || a === undefined || b === undefined || va === vb || typeof a !== 'number' || typeof b !== 'number') return null;
  const escala = (b - a) / (vb - va);
  return `bruto ${a} ↔ "${marcas.valorAntes}" e bruto ${b} ↔ "${marcas.valorDurante}": ${Number.isFinite(escala) ? `${escala.toFixed(3).replace('.', ',')} unidades por unidade digitada` : '—'} (pista para descobrir a codificação; confirmar com mais pontos)`;
}

// ---------------------------------------------------------------- tipos de mensagem
/** Classifica cada formato de mensagem SÓ com evidência de comportamento. */
export function classifyShapes(file, base, serverKey, ph) {
  const roles = roleMessages(file, serverKey);
  const baseRoles = base ? roleMessages(base, serverKey) : null;
  // Pareamento um-para-um: cada mensagem do app pode ser "respondida" por uma
  // única mensagem da mesa, chegando em até 250 ms. Assim, com o app
  // perguntando a cada 150 ms, uma mensagem extra da mesa NÃO vira "resposta".
  const timeline = [
    ...roles['app→mesa'].map((m) => ({ m, app: true })),
    ...roles['mesa→app'].map((m) => ({ m, app: false })),
  ].sort((a, b) => a.m.t - b.m.t);
  const paired = new Set();
  const pending = [];
  for (const x of timeline) {
    if (x.app) pending.push(x.m);
    else {
      while (pending.length && x.m.t - pending[0].t > 0.25) pending.shift();
      if (pending.length) {
        paired.add(pending.shift());
        paired.add(x.m);
      }
    }
  }
  const out = [];
  for (const [papel, msgs] of Object.entries(roles)) {
    const groups = new Map();
    for (const m of msgs) {
      const k = shapeKey(m.payload);
      if (!groups.has(k)) groups.set(k, []);
      groups.get(k).push(m);
    }
    for (const [k, list] of groups) {
      const n = list.length;
      const iv = list.slice(1).map((x, i) => x.t - list[i].t);
      const med = median(iv);
      const sd = iv.length ? Math.sqrt(iv.reduce((s, x) => s + (x - med) ** 2, 0) / iv.length) : NaN;
      const periodico = n >= 5 && med > 0 && sd / med < 0.35;
      const noRepouso = baseRoles ? baseRoles[papel].filter((x) => shapeKey(x.payload) === k).length : null;
      const resp = list.filter((x) => paired.has(x)).length / n;
      const perto = ph ? list.filter((x) => inside(x.t, ph.janela1) || inside(x.t, ph.janela2)).length / n : null;
      const nasDuas = ph ? list.some((x) => inside(x.t, ph.janela1)) && list.some((x) => inside(x.t, ph.janela2)) : false;
      const evid = [
        `${n}×${periodico ? `, a cada ~${Math.round(med * 1000)} ms (regular)` : ''}`,
        papel === 'app→mesa' ? `${Math.round(resp * 100)}% respondidas pela mesa em até 250 ms (pareamento 1 para 1)` : `${Math.round(resp * 100)}% pareadas com uma mensagem do app de até 250 ms antes`,
        noRepouso === null ? 'sem repouso para comparar' : noRepouso ? `também aparece no repouso (${noRepouso}×)` : 'não aparece no repouso',
      ];
      if (ph) evid.push(`${Math.round(perto * 100)}% dentro das janelas em que o técnico mexeu`);
      let rotulo = 'sem evidência suficiente para classificar';
      let conf = null;
      if (papel === 'app→mesa' && periodico && resp >= 0.8 && noRepouso !== 0) {
        rotulo = 'pedido periódico respondido pela mesa (provável LEITURA)';
        conf = noRepouso && resp >= 0.95 ? CONF.ALTA : CONF.MEDIA;
      } else if (papel === 'app→mesa' && ph && perto >= 0.8 && !periodico && noRepouso === 0) {
        rotulo = 'enviada só quando o técnico mexeu (provável ESCRITA / alteração)';
        conf = nasDuas && ph.exata ? CONF.ALTA : CONF.MEDIA;
      } else if (papel === 'mesa→app' && ph && perto >= 0.8 && noRepouso === 0) {
        rotulo = 'mesa respondeu só quando o técnico mexeu (provável confirmação/eco da alteração)';
        conf = CONF.MEDIA;
      } else if (papel === 'mesa→app' && resp >= 0.8) {
        rotulo = 'resposta a mensagem do app';
        conf = resp >= 0.95 ? CONF.ALTA : CONF.MEDIA;
      } else if (papel === 'mesa→app' && resp < 0.2 && n >= 3) {
        rotulo = 'enviada pela mesa sem pedido (possível atualização automática)';
        conf = CONF.MEDIA;
      }
      out.push({ papel, k, n, rotulo, conf, evid, exemplo: list[0].payload, primeiro: list[0].t });
    }
  }
  return out.sort((a, b) => b.n - a.n);
}

/** Mensagens do app dentro das janelas da alteração/desfazer (o que foi "dito" à mesa quando o técnico mexeu). */
export function messagesInWindows(file, serverKey, ph) {
  if (!ph) return [];
  const roles = roleMessages(file, serverKey);
  const out = [];
  for (const [papel, msgs] of Object.entries(roles)) {
    for (const m of msgs) {
      const w = inside(m.t, ph.janela1) ? 'alteração' : inside(m.t, ph.janela2) ? 'desfazer' : null;
      if (w) out.push({ papel, janela: w, t: m.t, k: shapeKey(m.payload), payload: m.payload });
    }
  }
  return out;
}

// ---------------------------------------------------------------- repetições
export function repetitions(file, serverKey) {
  const roles = roleMessages(file, serverKey);
  const groups = new Map();
  for (const [papel, msgs] of Object.entries(roles)) {
    for (const m of msgs) {
      if (m.payload.length > 512) continue;
      const k = `${papel}|${m.payload.toString('hex')}`;
      if (!groups.has(k)) groups.set(k, { papel, payload: m.payload, ts: [] });
      groups.get(k).ts.push(m.t);
    }
  }
  return [...groups.values()]
    .filter((g) => g.ts.length >= 3)
    .map((g) => ({ ...g, n: g.ts.length, intervalo: median(g.ts.slice(1).map((t, i) => t - g.ts[i])) }))
    .sort((a, b) => b.n - a.n);
}

// ---------------------------------------------------------------- textos: modelo, firmware, nomes
const MODEL_RE = /(axios|duonn|atrium|ax\s?-?\d{2}|devname|model)/i;
const FW_RE = /(fw|firmware|ver(sion|s[aã]o)?)[=:_ ]|\bv\d+(\.\d+){1,3}\b/i;

/** Agrupamento para nomes: 1º e 3º bytes, ignorando o tamanho (nomes têm tamanhos diferentes). */
const nameKey = (p) => `${hex(p.subarray(0, 1))} ?? ${hex(p.subarray(2, 3))}`;

export function textsOf(file, serverKey) {
  const out = [];
  if (isEncrypted(file, serverKey)) return out; // "textos" em bytes criptografados seriam ruído
  const roles = roleMessages(file, serverKey);
  for (const [papel, msgs] of Object.entries(roles)) {
    for (const m of msgs) {
      for (const raw of safeStrings(m.payload)) {
        // Bytes de cabeçalho que por acaso são letras ("9DEVNAME=") saem do começo de CHAVE=valor.
        const s = raw.replace(/^[^A-Z_]{1,3}(?=[A-Z_]{3,}=)/, '');
        out.push({ papel, s, k: shapeKey(m.payload), nk: nameKey(m.payload), t: m.t });
      }
    }
  }
  return out;
}

export function modelAndFirmware(allTexts) {
  const model = new Map();
  const fw = new Map();
  for (const x of allTexts) {
    if (x.papel !== 'mesa→app') continue;
    if (MODEL_RE.test(x.s)) model.set(x.s, (model.get(x.s) ?? 0) + 1);
    if (FW_RE.test(x.s)) fw.set(x.s, (fw.get(x.s) ?? 0) + 1);
  }
  return { model: [...model].sort((a, b) => b[1] - a[1]).slice(0, 8), fw: [...fw].sort((a, b) => b[1] - a[1]).slice(0, 8) };
}

/**
 * Nomes de canais. Evidência forte: no teste 17-nome o técnico digitou um nome
 * conhecido; achamos em QUAL formato de mensagem ele viaja e listamos os
 * outros textos que viajam no mesmo formato.
 */
export function channelNames(files, serverKey) {
  const nomeFile = files.find((f) => /^17/.test(f.name));
  const digitado = (nomeFile?.marcas?.valorDurante || 'TESTE').trim();
  if (!nomeFile) return { evid: null, nomes: [] };
  const hits = textsOf(nomeFile, serverKey).filter((x) => x.s.toUpperCase().includes(digitado.toUpperCase()));
  if (!hits.length) return { evid: `o nome digitado ("${digitado}") não apareceu em nenhuma mensagem do teste 17`, nomes: [] };
  const shapes = new Set(hits.map((x) => x.nk));
  const nomes = new Map();
  for (const f of files) {
    for (const x of textsOf(f, serverKey)) {
      if (x.papel === 'mesa→app' && shapes.has(x.nk)) nomes.set(x.s, (nomes.get(x.s) ?? 0) + 1);
    }
  }
  return {
    evid: `o nome digitado ("${digitado}") apareceu em mensagens que começam com ${[...shapes].map((k) => '`' + k + '`').join(', ')} (1º e 3º bytes); textos no mesmo tipo de mensagem:`,
    nomes: [...nomes.keys()].slice(0, 64),
  };
}
