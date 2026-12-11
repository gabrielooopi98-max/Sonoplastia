// Relatório automático (Markdown), resumo em JSON e exportação das mensagens.
//
// Cada afirmação leva uma etiqueta:
//   [MEDIDO]    visto diretamente nos bytes da captura;
//   [INFERIDO]  conclusão tirada do medido, com o critério ao lado;
//   [HIPÓTESE]  vem da Axios 24 ou de suposição: não confirmado na 32;
//   [INFORMADO] digitado pelo técnico (mesa.txt, valores nas marcações).

import { mainServer } from './analise.mjs';
import { H24_MEANING } from './axios24.mjs';
import { redactBytes } from './privacidade.mjs';
import {
  CONF, hex, phasesOf, seriesOf, evaluateChanges, encodingHint, classifyShapes,
  messagesInWindows, repetitions, textsOf, modelAndFirmware, channelNames, roleMessages, shapeKey,
} from './evidencias.mjs';

const num = (x, d = 1) => (Number.isFinite(x) ? x.toFixed(d).replace('.', ',') : '—');
const seg = (t) => `${num(t, 1)} s`;
const code = (s) => '`' + String(s).replace(/`/g, "'") + '`';
const range = ([a, b]) => `${num(Math.max(0, a), 1)}–${num(b, 1)} s`;

export function buildResults(files, { mesaIp = null, testes = [], geradoEm = new Date() } = {}) {
  const ok = files.filter((f) => !f.error);
  const sintetico = ok.some((f) => f.sintetico);
  const base = ok.find((f) => f.tipo === 'repouso') ?? null;
  const { server, por } = mainServer(ok, mesaIp);
  const modo = ok.some((f) => f.convs.some((c) => c.server === server && c.h24?.confere)) ? 'axios24' : 'generico';
  const baseSeries = base && server ? seriesOf(base, server, modo) : new Map();
  const testeInfo = (f) => testes.find((t) => f.name.startsWith(t.arquivo)) ?? null;

  // ---------- análise por teste
  const porTeste = [];
  for (const f of ok) {
    if (f === base || f.tipo !== 'alteracao' || !server) continue;
    const ph = phasesOf(f);
    const { candidatos, medidores } = evaluateChanges(seriesOf(f, server, modo), base, server, modo, baseSeries, ph);
    for (const c of candidatos) c.pista = encodingHint(c, f.marcas);
    porTeste.push({
      f,
      info: testeInfo(f),
      ph,
      candidatos,
      medidores,
      tipos: classifyShapes(f, base, server, ph),
      janelas: messagesInWindows(f, server, ph),
    });
  }
  const tiposBase = base && server ? classifyShapes(base, base, server, null) : [];
  const allTexts = server ? ok.flatMap((f) => textsOf(f, server)) : [];
  const mf = modelAndFirmware(allTexts);
  const nomes = server ? channelNames(ok, server) : { evid: null, nomes: [] };
  const h24Nomes = new Map();
  for (const f of ok) for (const c of f.convs) if (c.server === server && c.h24?.dec) for (const [i, b] of c.h24.dec.nomes) h24Nomes.set(i, b);

  // ---------- Markdown
  const L = [];
  const p = (s = '') => L.push(s);
  p('# Fase 0: relatório automático das capturas');
  p();
  if (sintetico) {
    p('> **ATENÇÃO: DADOS SINTÉTICOS.** Pelo menos um arquivo foi gerado por computador para testar o analisador.');
    p('> Nada neste relatório é evidência sobre a Duonn Axios 32.');
    p();
  } else {
    p('> **Dados reais de captura.** Este relatório contém IPs e nomes da igreja: **não publique** (fica fora do GitHub pelo `.gitignore`).');
    p();
  }
  p('Etiquetas: **[MEDIDO]** visto nos bytes · **[INFERIDO]** conclusão do medido, com critério · **[HIPÓTESE]** Axios 24 ou suposição, não confirmado · **[INFORMADO]** digitado pelo técnico.');
  p();
  p(`Gerado em ${geradoEm.toLocaleString('pt-BR')} · ${ok.length} arquivo(s) analisado(s)${files.length > ok.length ? `, ${files.length - ok.length} com erro` : ''}.`);
  p();

  // ---------- 1. Resumo
  const tcpUdp = new Set();
  for (const f of ok) for (const c of f.convs) if (c.server === server) tcpUdp.add(`${c.proto} ${c.server.slice(c.server.lastIndexOf(':') + 1)}`);
  const proto = ok.flatMap((f) => f.convs.filter((c) => c.server === server)).map((c) => `${c.protocolo} (${c.protocoloEvidencia})`);
  const altas = porTeste.flatMap((t) => t.candidatos.filter((c) => c.conf === CONF.ALTA).map((c) => ({ t, c })));
  p('## 1. Resumo');
  p();
  p('| Pergunta | Resposta |');
  p('|---|---|');
  p(`| IP e porta da mesa | ${server ? `${code(server)} [INFERIDO: ${por}]${mesaIp ? ` · informado: ${mesaIp} [INFORMADO]` : ''}` : 'DESCONHECIDO (nenhuma conversa)'} |`);
  p(`| Protocolo | ${proto.length ? `${[...new Set(proto)][0]} [MEDIDO]` : 'DESCONHECIDO'} |`);
  p(`| Portas | ${tcpUdp.size ? [...tcpUdp].join(', ') + ' [MEDIDO]' : 'DESCONHECIDO'} |`);
  p(`| Estrutura da Axios 24 | ${modo === 'axios24' ? 'o CRC confere no tráfego [MEDIDO]; o significado dos códigos segue [HIPÓTESE] até os testes confirmarem' : 'não confere ou não testável: análise genérica, byte a byte'} |`);
  p(`| Modelo | ${mf.model.length ? mf.model.map(([s]) => code(s)).join(', ') + ' [MEDIDO: texto visto; interpretação INFERIDA]' : 'DESCONHECIDO'} |`);
  p(`| Firmware | ${mf.fw.length ? mf.fw.map(([s]) => code(s)).join(', ') + ' [MEDIDO: texto visto; interpretação INFERIDA]' : 'DESCONHECIDO'} |`);
  p(`| Canais (nomes) | ${nomes.nomes.length ? `${nomes.nomes.length} textos no formato em que o nome trafega [INFERIDO, ver seção 7]` : h24Nomes.size ? `${h24Nomes.size} nomes pelo código 0x2E [HIPÓTESE da 24]` : 'DESCONHECIDO'} |`);
  p(`| Parâmetros com confiança ALTA | ${altas.length ? altas.map(({ t, c }) => `${t.info?.parametro ?? t.f.name}: ${code(c.key)}`).join('; ') : 'nenhum'} |`);
  const escritas = porTeste.flatMap((t) => t.tipos.filter((x) => /ESCRITA/.test(x.rotulo)));
  p(`| Alterações do AX Control reconhecíveis? | ${escritas.length ? `sim: ${escritas.length} formato(s) de mensagem aparecem só quando o técnico mexe [INFERIDO]` : porTeste.length ? 'nenhuma mensagem exclusiva das alterações foi encontrada' : 'DESCONHECIDO (sem testes de alteração)'} |`);
  const espont = tiposBase.filter((x) => /sem pedido/.test(x.rotulo));
  const leitura = tiposBase.filter((x) => /LEITURA/.test(x.rotulo));
  p(`| A mesa envia sozinha ou o app pergunta? | ${leitura.length ? `o app faz ${leitura.length} tipo(s) de pedido periódico respondido pela mesa [INFERIDO]` : ''}${espont.length ? `${leitura.length ? '; ' : ''}a mesa envia ${espont.length} tipo(s) de mensagem sem pedido [INFERIDO]` : ''}${!leitura.length && !espont.length ? 'DESCONHECIDO' : ''} |`);
  p('| Ler sem interferir no AX Control | DESCONHECIDO por definição: exige um segundo cliente (fase separada) |');
  p();

  // ---------- 2. Integridade
  p('## 2. Arquivos e integridade');
  p();
  p('Os arquivos originais **não são alterados**. O hash SHA-256 abaixo permite conferir isso a qualquer momento.');
  p();
  p('| Arquivo | Tipo | Pacotes | Duração | Marcações | Avisos | SHA-256 |');
  p('|---|---|---|---|---|---|---|');
  for (const f of files) {
    if (f.error) {
      p(`| ${f.name} | — | — | — | — | **ERRO: ${f.error}** | ${f.hash.slice(0, 16)}… |`);
      continue;
    }
    const av = [];
    if (f.sintetico) av.push('**SINTÉTICO**');
    if (f.integridade.motivo) av.push(`**${f.integridade.motivo}** (${f.integridade.bytesIgnorados} bytes finais ignorados)`);
    if (f.integridade.pacotesCortados) av.push(`**${f.integridade.pacotesCortados} pacotes CORTADOS na gravação: dados incompletos (gravar com --pkt-size 0)**`);
    if (f.st.duplicados) av.push(`${f.st.duplicados} pacotes registrados em dobro (descartados)`);
    if (f.st.semSuporte) av.push(`${f.st.semSuporte} com enlace sem suporte`);
    if (f.st.fragmentos) av.push(`${f.st.fragmentos} fragmentos IP ignorados`);
    if (f.marcasAviso) av.push(f.marcasAviso);
    if (!f.convs.length) av.push('**nenhuma conversa TCP/UDP** (filtro ou placa errados?)');
    const outros = Object.entries(f.st.outros).map(([k, n]) => `${n} ${k}`);
    if (outros.length) av.push(outros.join(', '));
    const marc = f.marcasRel ? 'sim' : f.marcas ? 'inválidas' : f.tipo === 'repouso' ? '—' : 'não';
    p(`| ${f.name} | ${f.tipo} | ${f.st.pacotes} | ${seg(f.duracao)} | ${marc} | ${av.join('; ') || '—'} | ${f.hash.slice(0, 16)}… |`);
  }
  p();
  if (!base) p('**Sem arquivo de repouso (`00-...`):** não dá para separar o que muda sozinho (medidores) do que mudou por causa de um teste. Nenhum candidato pode ter confiança ALTA.\n');

  // ---------- 3. Conversas
  p('## 3. Conversas e protocolo');
  p();
  for (const f of ok) {
    p(`### ${f.name}`);
    p();
    if (!f.convs.length) {
      p('Nenhuma conversa TCP/UDP.\n');
      continue;
    }
    for (const c of f.convs.slice(0, 6)) {
      p(`**${c.proto} ${c.ends.join(' ⇄ ')}**: ${c.protocolo} [MEDIDO: ${c.protocoloEvidencia}] · servidor ${code(c.server)} [${c.serverPor}] · ${c.pkts} pacotes, ${c.bytes} bytes, ${seg(c.first ?? 0)}–${seg(c.last)}`);
      p();
      if (c.handshake) {
        p(`- Aperto de mão: ${code(c.handshake.pedido)} → ${code(c.handshake.resposta)}`);
        if (c.handshake.subprotocolo) p(`- Subprotocolo: ${code(c.handshake.subprotocolo)}`);
        if (c.handshake.extensoes) p(`- Extensões: ${code(c.handshake.extensoes)}${/deflate/i.test(c.handshake.extensoes) ? ' (**mensagens comprimidas: conteúdo não decodificado**)' : ''}`);
      }
      for (const d of c.dirs.values()) {
        const x = [];
        if (d.dup) x.push(`${d.dup} segmentos repetidos (retransmissões) descartados`);
        if (d.gaps) x.push(`**${d.gaps} buraco(s), ${d.gapBytes} bytes faltando na captura**`);
        if (d.cortados) x.push(`**${d.cortados} pacotes cortados**`);
        if (d.dupUdp) x.push(`${d.dupUdp} datagramas duplicados descartados`);
        if (d.ws?.compressed) x.push(`**${d.ws.compressed} mensagens comprimidas**`);
        if (d.ws?.closes?.length) x.push(`**pedido de FECHAMENTO do WebSocket em ${d.ws.closes.map(seg).join(', ')}**`);
        if (d.wsTentativa) x.push(`estrutura WebSocket só em ${Math.round(d.wsTentativa * 100)}% (não é WebSocket)`);
        const multi = d.msgs.filter((m) => m.quadros > 1).length;
        if (multi) x.push(`${multi} mensagens remontadas de vários quadros`);
        p(`- ${d.papel} (${d.from}): ${d.msgs.length} mensagens${c.mensagensReais ? '' : ' (aproximação: 1 segmento TCP = 1 mensagem)'}, ${d.bytes} bytes${x.length ? ' — ' + x.join('; ') : ''}`);
      }
      for (const e of c.events) p(`- Evento em ${seg(e.t)}: ${e.what}`);
      if (c.http) p(`- Linhas HTTP: ${c.http.map(code).join(', ')}`);
      if (c.criptografada) p('- **Conexão criptografada (TLS): o conteúdo NÃO pode ser lido numa gravação passiva. Só tamanhos e horários das mensagens servem como pista; nenhum parâmetro pode ser decodificado desta conversa.**');
      const caiu = c.events.some((e) => /RST|FIN/.test(e.what)) || [...c.dirs.values()].some((d) => d.ws?.closes?.length);
      if (caiu) p('- **A conexão foi encerrada durante a gravação: conferir na folha se o AX Control continuou normal.**');
      p();
    }
  }

  // ---------- 4. Hipótese 24
  p('## 4. Hipótese "estrutura da Axios 24" testada no tráfego');
  p();
  p('Quadro publicado para a Axios 24: `0x80 | LEN | CMD | dados | CRC16-MODBUS`. Coincidência por acaso: ~1 em 65 536 por quadro.');
  p();
  p('| Arquivo | Servidor | Bytes em quadros válidos | Quadros | CRC alto-baixo / baixo-alto | Resultado |');
  p('|---|---|---|---|---|---|');
  for (const f of ok) for (const c of f.convs.slice(0, 4)) p(`| ${f.name} | ${c.server} | ${num(c.h24.cover * 100, 0)}% | ${c.h24.frames} | ${c.h24.hiLo} / ${c.h24.loHi} | ${c.h24.confere ? '**CONFERE** [MEDIDO]' : 'não confere'} |`);
  p();
  if (modo === 'axios24') {
    const ids = {};
    for (const f of ok) for (const c of f.convs) if (c.server === server && c.h24?.dec) for (const [k, n] of Object.entries(c.h24.dec.idsPedidos)) ids[k] = (ids[k] ?? 0) + n;
    const idl = Object.keys(ids).map(Number).sort((a, b) => a - b);
    if (idl.length) p(`IDs que o app lista no código 0x06: ${idl.length} [MEDIDO], de 0x${idl[0].toString(16)} a 0x${idl.at(-1).toString(16)}. Na 24, 0x06 = leitura [HIPÓTESE].\n`);
  }

  // ---------- 5. Tipos de mensagem
  p('## 5. Tipos de mensagem e o que fazem (por evidência de comportamento)');
  p();
  p('A classificação usa só o que foi medido: regularidade, resposta da outra ponta, presença no repouso e coincidência com o instante em que o técnico mexeu. A coluna "Na Axios 24" é só comparação [HIPÓTESE].');
  p();
  const allTipos = new Map();
  for (const x of tiposBase) allTipos.set(`${x.papel}|${x.k}`, { ...x, onde: base.name });
  for (const t of porTeste) for (const x of t.tipos) {
    const k = `${x.papel}|${x.k}`;
    const prev = allTipos.get(k);
    if (!prev || (x.conf && /ESCRITA|eco/.test(x.rotulo))) allTipos.set(k, { ...x, onde: t.f.name });
  }
  if (!allTipos.size) p('Nenhuma mensagem.\n');
  else {
    p('| Sentido | Formato (tamanho · 3 primeiros bytes) | Classificação [INFERIDO] | Confiança | Evidência | Na Axios 24 [HIPÓTESE] |');
    p('|---|---|---|---|---|---|');
    for (const x of [...allTipos.values()].sort((a, b) => b.n - a.n).slice(0, 25)) {
      const cmd = modo === 'axios24' && x.exemplo[0] === 0x80 && x.exemplo.length > 2 ? H24_MEANING[x.exemplo[2]] ?? 'código desconhecido' : '—';
      p(`| ${x.papel} | ${code(x.k)} | ${x.rotulo} | ${x.conf ?? '—'} | ${x.evid.join('; ')} (${x.onde}) | ${cmd} |`);
    }
    p();
  }

  // ---------- 6. Repetições
  p('## 6. Mensagens repetidas');
  p();
  const dupTot = ok.reduce((s, f) => s + f.st.duplicados + f.convs.reduce((a, c) => a + [...c.dirs.values()].reduce((b, d) => b + (d.dup ?? 0) + d.dupUdp, 0), 0), 0);
  p(`- Cópias descartadas (pacotes em dobro, retransmissões TCP, datagramas repetidos): ${dupTot} [MEDIDO].`);
  const rep = base && server ? repetitions(base, server) : [];
  if (rep.length) {
    p(`- Mensagens idênticas repetidas no repouso (${base.name}):`);
    for (const r of rep.slice(0, 8)) p(`  - ${r.papel}: ${r.n}×, a cada ~${Math.round(r.intervalo * 1000)} ms — ${code(hex(r.payload, 24))}`);
  } else p('- Nenhuma mensagem idêntica repetida 3+ vezes no repouso (ou sem repouso).');
  p();

  // ---------- 7. Testes
  p('## 7. O que mudou em cada teste');
  p();
  if (!porTeste.length) p('Nenhum arquivo de teste (além do repouso).\n');
  for (const t of porTeste) {
    const { f, info, ph } = t;
    p(`### ${f.name}${info ? ` — ${info.parametro}` : ''}`);
    p();
    if (f.marcas) {
      const mm = f.marcas;
      const extra = [mm.valorAntes && `antes: "${mm.valorAntes}"`, mm.valorDurante && `durante: "${mm.valorDurante}"`, mm.axControlNormal === false && '**técnico marcou que o AX Control NÃO ficou normal**', mm.observacao && `obs.: "${mm.observacao}"`].filter(Boolean);
      if (extra.length) p(`Anotado pelo técnico [INFORMADO]: ${extra.join(' · ')}`);
    }
    if (ph) p(`Fases (${ph.fonte}): antes ${range(ph.antes)} · alteração ${range(ph.janela1)} · durante ${range(ph.durante)} · desfazer ${range(ph.janela2)} · depois ${range(ph.depois)}`);
    else p('Sem fases: teste curto demais e sem marcações.');
    p();
    if (!t.candidatos.length) p('Nenhum valor mudou além dos que variam sozinhos. O parâmetro pode não ter sido transmitido, ou usa um formato que não variou de forma detectável.');
    else {
      p(`| Endereço (${modo === 'axios24' ? 'ID pela hipótese da 24' : 'formato · posição'}) | Confiança | Antes → durante → depois | Evidência |`);
      p('|---|---|---|---|');
      for (const c of t.candidatos.slice(0, 15)) {
        p(`| ${code(c.key)} | **${c.conf}** | ${c.valores.antes ?? '—'} → ${c.valores.durante ?? '—'} → ${c.valores.depois ?? '—'} | ${c.evid.join('; ')}${c.origens?.length ? `; visto em: ${c.origens.join(', ')}` : ''}${c.pista ? `; ${c.pista}` : ''} |`);
      }
    }
    p();
    const alta = t.candidatos.find((c) => c.conf === CONF.ALTA);
    if (alta) p(`→ **${info?.parametro ?? 'Parâmetro deste teste'}** provavelmente é ${code(alta.key)} [INFERIDO, confiança ALTA].\n`);
    // Só o que NÃO existe no repouso: as leituras periódicas também passam pelas janelas e são ruído aqui.
    const baseShapes = new Set(base && server ? Object.values(roleMessages(base, server)).flat().map((m) => shapeKey(m.payload)) : []);
    const ws = t.janelas.filter((x) => !baseShapes.has(x.k));
    if (ws.length) {
      p(`Mensagens que só aparecem nas janelas em que o técnico mexeu (não existem no repouso) [MEDIDO] (${ws.length}, primeiras 8):`);
      p();
      for (const x of ws.slice(0, 8)) p(`- ${seg(x.t)} (${x.janela}, ${x.papel}): ${code(hex(redactBytes(x.payload).bytes, 32))}`);
      p();
    }
    if (t.medidores.length) p(`${t.medidores.length} endereço(s) ignorado(s) por variarem sozinhos (prováveis medidores).\n`);
  }

  // ---------- 7b. Telas e reconexão
  const outrosTestes = server ? ok.filter((f) => f.tipo === 'telas' || f.tipo === 'reconexao') : [];
  if (outrosTestes.length) {
    p('## 7b. Troca de telas e reconexão');
    p();
    for (const f of outrosTestes) {
      p(`### ${f.name}`);
      p();
      const app = roleMessages(f, server)['app→mesa'];
      const ev = f.marcasRel?.eventos ?? [];
      if (!ev.length) p('- Sem marcações de eventos: DESCONHECIDO.');
      for (const e of ev) {
        const antes = new Set(app.filter((m) => m.t >= e.t - 3 && m.t < e.t).map((m) => shapeKey(m.payload)));
        const depois = app.filter((m) => m.t >= e.t && m.t < e.t + 3);
        const novos = [...new Set(depois.map((m) => shapeKey(m.payload)))].filter((k) => !antes.has(k));
        p(`- ${seg(e.t)} ${e.rotulo}: ${depois.length} mensagens do app nos 3 s seguintes${novos.length ? `; formatos que não apareciam antes: ${novos.map(code).join(', ')}` : '; nenhum formato novo'} [MEDIDO]`);
      }
      if (f.tipo === 'reconexao') {
        const nova = f.convs.filter((c) => c.server === server && c.syn.length);
        const hs = f.convs.find((c) => c.server === server && c.handshake);
        p(`- Nova conexão com a mesa: ${nova.length ? 'sim' : 'não vista'}${hs ? `; aperto de mão ${code(hs.handshake.pedido)}` : ''} [MEDIDO]`);
        const fechou = ev.find((e) => /fechado/i.test(e.rotulo));
        const conectou = ev.find((e) => /conectado/i.test(e.rotulo));
        if (fechou && conectou) {
          const n = app.filter((m) => m.t >= fechou.t && m.t < conectou.t + 5).length;
          p(`- Mensagens do app entre fechar e terminar de carregar: ${n} [MEDIDO]. É aqui que costuma estar a leitura inicial completa (o "retrato" da mesa).`);
        }
      }
      p();
    }
  }

  // ---------- 8. Medidores
  p('## 8. Prováveis medidores (variam com ninguém mexendo)');
  p();
  if (base && server) {
    const bs = seriesOf(base, server, modo);
    const med = [...bs].filter(([, l]) => new Set(l.map((x) => x.val)).size > 1).map(([k, l]) => ({ k, n: l.length, d: new Set(l.map((x) => x.val)).size }));
    if (!med.length) p('Nenhum valor variou no repouso.');
    for (const m of med.slice(0, 20)) p(`- ${code(m.k)}: ${m.d} valores diferentes em ${m.n} leituras [MEDIDO]; medidor [INFERIDO]`);
    if (med.length > 20) p(`- (+${med.length - 20})`);
  } else p('Sem repouso: DESCONHECIDO.');
  p();

  // ---------- 9. Textos
  p('## 9. Textos legíveis (nomes, modelo, firmware)');
  p();
  p('Qualquer coisa que pareça senha é **ocultada** automaticamente.');
  p();
  if (nomes.evid) {
    p(`Nomes de canal: ${nomes.evid} [INFERIDO]`);
    p();
    p(nomes.nomes.map(code).join(', ') || '(nenhum)');
    p();
  } else p('Nomes de canal: sem o teste 17-nome não há evidência de onde os nomes trafegam. DESCONHECIDO.\n');
  if (h24Nomes.size) {
    p(`Pelo código 0x2E (na 24 = nome por índice) [HIPÓTESE]: ${[...h24Nomes].slice(0, 40).map(([i, b]) => `${i}=${code(redactBytes(b).bytes.toString('latin1').replace(/\0.*$/s, '').trim())}`).join(', ')}`);
    p();
  }
  const tops = new Map();
  for (const x of allTexts) tops.set(`${x.papel}: ${x.s}`, (tops.get(`${x.papel}: ${x.s}`) ?? 0) + 1);
  const topList = [...tops].sort((a, b) => b[1] - a[1]).slice(0, 40);
  if (!topList.length) p('Nenhum texto legível (o protocolo pode ser todo binário).');
  for (const [s, n] of topList) p(`- ${code(s)} (${n}×)`);
  p();

  // ---------- 10. Desconhecido
  p('## 10. Continua DESCONHECIDO');
  p();
  const feitos = new Set(porTeste.map((t) => t.info?.arquivo ?? t.f.name));
  const faltam = testes.filter((t) => t.tipo === 'alteracao' && !feitos.has(t.arquivo)).map((t) => t.parametro);
  const semAlta = porTeste.filter((t) => !t.candidatos.some((c) => c.conf === CONF.ALTA)).map((t) => t.info?.parametro ?? t.f.name);
  if (faltam.length) p(`- Parâmetros sem gravação: ${faltam.join(', ')}.`);
  if (semAlta.length) p(`- Testes sem candidato de confiança ALTA: ${semAlta.join(', ')}.`);
  p('- Se a mesa aceita o ISA conectado **ao mesmo tempo** que o AX Control (fase separada, mesa livre, técnico junto).');
  p('- Se a mesa avisa outros clientes quando um deles muda algo.');
  p('- A codificação exata de cada valor (dB, Hz, %) até haver mais de dois pontos por parâmetro.');
  p('- Ponto de captura do áudio USB (teste manual, ver ROTEIRO).');
  p();

  // ---------- JSON e exportações
  const resumo = {
    tipoDeDados: sintetico ? 'SINTETICO' : 'REAL',
    geradoEm: geradoEm.toISOString(),
    mesa: { servidor: server, criterio: por, informado: mesaIp },
    estruturaAxios24: modo === 'axios24',
    arquivos: files.map((f) => ({ nome: f.name, sha256: f.hash, erro: f.error ?? null, sintetico: !!f.sintetico, tipo: f.tipo ?? null })),
    parametros: porTeste.map((t) => ({
      teste: t.f.name,
      parametro: t.info?.parametro ?? null,
      fases: t.ph?.fonte ?? null,
      candidatos: t.candidatos.slice(0, 10).map((c) => ({ endereco: c.key, confianca: c.conf, valores: c.valores, evidencias: c.evid })),
    })),
    tiposDeMensagem: [...allTipos.values()].map((x) => ({ sentido: x.papel, formato: x.k, classificacao: x.rotulo, confianca: x.conf, evidencias: x.evid })),
  };
  const exports = [];
  for (const f of ok) {
    const lines = [];
    for (const c of f.convs) {
      for (const d of c.dirs.values()) {
        for (const m of d.msgs) {
          const r = redactBytes(m.payload);
          lines.push({ t: Number(m.t.toFixed(6)), papel: d.papel, de: d.from, para: d.to, bytes: r.bytes.toString('hex'), ...(r.redigido ? { redigido: true } : {}), ...(m.comprimida ? { comprimida: true } : {}) });
        }
      }
    }
    lines.sort((a, b) => a.t - b.t);
    exports.push({ name: f.name, lines });
  }
  return { md: L.join('\n') + '\n', resumo, exports, server, modo, porTeste };
}
