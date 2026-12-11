// Testes automáticos do ANALISADOR da Fase 0, com capturas SINTÉTICAS.
// Passar aqui prova que o analisador faz o que promete; NÃO prova nada sobre a
// Duonn Axios 32 (isso só com as gravações reais).
//
// Rodar (dentro de investigacao/axios32-fase0): node --test "testes/*.test.mjs"

import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readFileSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { analyzeFolder } from '../analisar-captura.mjs';
import { analyzeBuffer } from '../analisador/analise.mjs';
import { readCapture } from '../analisador/captura.mjs';
import { reassemble } from '../analisador/fluxo.mjs';
import { redactBytes, safeStrings, safeText } from '../analisador/privacidade.mjs';
import * as S from './sintetico.mjs';

const ANTES = new Date(2026, 0, 1);

function pasta(arquivos) {
  const d = mkdtempSync(join(tmpdir(), 'isa-fase0-'));
  for (const [nome, c] of Object.entries(arquivos)) writeFileSync(join(d, nome), Buffer.isBuffer(c) || typeof c === 'string' ? c : JSON.stringify(c));
  return d;
}

function cenarioCompleto() {
  const fader = S.cenarioWs({ teste: true, seed: 11 });
  const nome = S.cenarioWs({ teste: '17', seed: 12 });
  return pasta({
    '00-repouso.pcapng': S.pcapng(S.cenarioWs({}).packets),
    '01-fader.pcapng': S.pcapng(fader.packets),
    '01-fader.marcas.json': '﻿' + JSON.stringify(fader.marcas), // PowerShell 5 grava com BOM
    '17-nome.pcapng': S.pcapng(nome.packets),
    '17-nome.marcas.json': nome.marcas,
    'mesa.txt': '﻿IP=192.168.0.50\r\nPORTA=8088\r\n',
  });
}

const run = (d) => analyzeFolder(d, { agora: ANTES });
const md = (r) => readFileSync(join(r.out, 'relatorio-automatico.md'), 'utf8');
const porTeste = (r, nome) => r.res.porTeste.find((t) => t.f.name.startsWith(nome));

// ====================================================================== integridade
test('integridade: pcap (big-endian) e pcapng (little-endian) leem o mesmo conteúdo', () => {
  const { packets } = S.cenarioGenerico({});
  const a = readCapture(S.pcap(packets));
  const b = readCapture(S.pcapng(packets));
  assert.equal(a.pacotes.length, packets.length);
  assert.equal(b.pacotes.length, packets.length);
  for (let i = 0; i < packets.length; i++) {
    assert.ok(a.pacotes[i].data.equals(b.pacotes[i].data));
    assert.ok(Math.abs(a.pacotes[i].t - b.pacotes[i].t) < 2e-6);
  }
});

test('integridade: os arquivos originais não mudam e o hash vai para o relatório', () => {
  const d = cenarioCompleto();
  const antes = readFileSync(join(d, '01-fader.pcapng'));
  const r = run(d);
  assert.deepEqual(r.alterados, []);
  assert.ok(readFileSync(join(d, '01-fader.pcapng')).equals(antes));
  const f = r.files.find((x) => x.name === '01-fader.pcapng');
  assert.match(md(r), new RegExp(f.hash.slice(0, 16)));
});

test('integridade: dados sintéticos são marcados; captura sem a marca é tratada como real', () => {
  const r1 = run(cenarioCompleto());
  assert.match(md(r1), /ATENÇÃO: DADOS SINTÉTICOS/);
  assert.equal(r1.res.resumo.tipoDeDados, 'SINTETICO');
  const r2 = run(pasta({ '00-repouso.pcapng': S.pcapng(S.cenarioGenerico({}).packets, { comentario: null }) }));
  assert.doesNotMatch(md(r2), /DADOS SINTÉTICOS/);
  assert.match(md(r2), /Dados reais de captura/);
  assert.equal(r2.res.resumo.tipoDeDados, 'REAL');
});

// ====================================================================== reconstrução
test('reconstrução: mensagem dividida em 3 segmentos, fora de ordem e com retransmissão', () => {
  const payload = S.h24(0x06, Array.from({ length: 40 }, (_, i) => i));
  const frame = S.wsServer(payload);
  const [a, b, c] = [frame.subarray(0, 3), frame.subarray(3, 20), frame.subarray(20)]; // corta até o cabeçalho WS
  const seg = (t, seq, p) => ({ t: S.T0 + t, data: S.tcp('192.168.0.50', 8088, '192.168.0.20', 5000, seq, p) });
  const cli = (t, seq) => ({ t: S.T0 + t, data: S.tcp('192.168.0.20', 5000, '192.168.0.50', 8088, seq, S.wsClient(S.h24(0x06, [0, 1]))) });
  const pk = [cli(0, 100), seg(0.01, 1000, a), seg(0.03, 1000 + a.length + b.length, c), seg(0.02, 1000 + a.length, b), seg(0.05, 1000 + a.length, b)];
  const f = analyzeBuffer(S.pcapng(pk), { name: 'x.pcapng' });
  const srv = [...f.convs[0].dirs.values()].find((d) => d.papel === 'mesa→app');
  assert.equal(srv.msgs.length, 1);
  assert.ok(srv.msgs[0].payload.equals(payload));
  assert.equal(srv.dup, 1, 'retransmissão descartada');
});

test('reconstrução: número de sequência TCP dando a volta em 2^32', () => {
  const r = reassemble(
    [
      { seq: 0xfffffff0, data: Buffer.alloc(16, 1), t: 0 },
      { seq: 0, data: Buffer.alloc(16, 2), t: 0.1 },
    ],
    undefined,
  );
  assert.equal(r.runs.length, 1);
  assert.equal(r.runs[0].buf.length, 32);
  assert.equal(r.gaps, 0);
});

test('reconstrução: mensagem WebSocket fragmentada (FIN=0 + continuação) vira uma só', () => {
  const p1 = Buffer.from([1, 2, 3]);
  const p2 = Buffer.from([4, 5]);
  const f1 = S.wsClient(p1, { fin: false, op: 2 });
  const f2 = S.wsClient(p2, { fin: true, op: 0 });
  const f3 = S.wsClient(Buffer.from([9]));
  const pk = [
    { t: S.T0, data: S.tcp('192.168.0.20', 5000, '192.168.0.50', 8088, 1, f1) },
    { t: S.T0 + 0.01, data: S.tcp('192.168.0.20', 5000, '192.168.0.50', 8088, 1 + f1.length, f2) },
    { t: S.T0 + 0.02, data: S.tcp('192.168.0.20', 5000, '192.168.0.50', 8088, 1 + f1.length + f2.length, f3) },
    { t: S.T0 + 0.03, data: S.tcp('192.168.0.50', 8088, '192.168.0.20', 5000, 1, S.wsServer(Buffer.from([7, 7]))) },
  ];
  const f = analyzeBuffer(S.pcapng(pk), { name: 'x.pcapng' });
  const cli = [...f.convs[0].dirs.values()].find((d) => d.papel === 'app→mesa');
  assert.equal(f.convs[0].protocolo, 'WebSocket');
  assert.equal(cli.msgs.length, 2);
  assert.deepEqual([...cli.msgs[0].payload], [1, 2, 3, 4, 5]);
  assert.equal(cli.msgs[0].quadros, 2);
});

test('reconstrução: pacote perdido vira "buraco" declarado, sem inventar bytes', () => {
  const { packets } = S.cenarioGenerico({});
  const semUm = packets.filter((_, i) => i !== 51); // tira um segmento do meio
  const d = pasta({ '00-repouso.pcapng': S.pcapng(semUm) });
  const r = run(d);
  const dirs = [...r.files[0].convs[0].dirs.values()];
  assert.equal(dirs.reduce((s, x) => s + x.gaps, 0), 1);
  assert.match(md(r), /1 buraco\(s\), \d+ bytes faltando na captura/);
});

// ====================================================================== diferenças
test('diferenças: fader que faz-e-desfaz nas janelas = ALTA; medidores separados; constante ignorada', () => {
  const r = run(cenarioCompleto());
  assert.equal(r.res.modo, 'axios24');
  const t = porTeste(r, '01-fader');
  assert.equal(t.ph.exata, true);
  const c = t.candidatos.find((x) => x.key === 'ID 0x04A2');
  assert.equal(c.conf, 'ALTA');
  assert.deepEqual(c.valores, { antes: 1200, durante: 1100, depois: 1200 });
  assert.ok(!t.candidatos.some((x) => x.key === 'ID 0x04A4'), 'valor constante não é candidato');
  assert.equal(t.medidores.length, 14, 'os 14 medidores ficam fora dos candidatos');
  assert.ok(!t.candidatos.some((x) => /^ID 0x000/.test(x.key)));
  assert.match(c.pista, /10,000 unidades por unidade digitada/);
});

test('diferenças: protocolo desconhecido (sem WebSocket e sem "24") acha o byte alterado', () => {
  const a = S.cenarioGenerico({ teste: true });
  const r = run(pasta({ '00-repouso.pcap': S.pcap(S.cenarioGenerico({}).packets), '01-fader.pcapng': S.pcapng(a.packets), '01-fader.marcas.json': a.marcas }));
  assert.equal(r.res.modo, 'generico');
  const t = porTeste(r, '01-fader');
  assert.equal(t.candidatos[0].key, 'mesa→app · 5 B · aa 01 … · byte 2');
  assert.equal(t.candidatos[0].conf, 'ALTA');
  assert.deepEqual(t.candidatos[0].valores, { antes: 0x32, durante: 0x28, depois: 0x32 });
  assert.ok(t.medidores.some((m) => /byte 4/.test(m.key)), 'o medidor (byte 4) é separado');
});

test('diferenças: sem marcações, as fases são estimadas e nada passa de MÉDIA', () => {
  const a = S.cenarioWs({ teste: true, seed: 11 });
  const r = run(pasta({ '00-repouso.pcapng': S.pcapng(S.cenarioWs({}).packets), '01-fader.pcapng': S.pcapng(a.packets) }));
  const t = porTeste(r, '01-fader');
  assert.equal(t.ph.exata, false);
  assert.ok(t.candidatos.length > 0);
  assert.ok(t.candidatos.every((c) => c.conf !== 'ALTA'));
  assert.ok(t.tipos.every((x) => x.conf !== 'ALTA' || !/ESCRITA/.test(x.rotulo)));
  assert.match(md(r), /ESTIMADA pelo ritmo do roteiro/);
});

test('diferenças: sem arquivo de repouso não há confiança ALTA e o relatório avisa', () => {
  const a = S.cenarioWs({ teste: true, seed: 11 });
  const r = run(pasta({ '01-fader.pcapng': S.pcapng(a.packets), '01-fader.marcas.json': a.marcas }));
  const t = porTeste(r, '01-fader');
  assert.ok(t.candidatos.every((c) => c.conf !== 'ALTA'));
  assert.match(md(r), /Sem arquivo de repouso/);
});

test('diferenças: marcações com relógio diferente do da gravação são ignoradas', () => {
  const a = S.cenarioWs({ teste: true, seed: 11 });
  const errado = S.marcas(S.T0 + 3600);
  const r = run(pasta({ '00-repouso.pcapng': S.pcapng(S.cenarioWs({}).packets), '01-fader.pcapng': S.pcapng(a.packets), '01-fader.marcas.json': errado }));
  const f = r.files.find((x) => x.name === '01-fader.pcapng');
  assert.match(f.marcasAviso, /não batem/);
  assert.equal(porTeste(r, '01-fader').ph.exata, false);
});

// ====================================================================== repetidas
test('repetidas: pacote gravado em dobro e retransmissão TCP são descartados e contados', () => {
  const f = analyzeBuffer(S.pcapng(S.cenarioWs({}).packets), { name: '00.pcapng' });
  assert.equal(f.st.duplicados, 1);
  assert.equal([...f.convs[0].dirs.values()].reduce((s, d) => s + d.dup, 0), 1);
});

test('repetidas: datagrama UDP idêntico em menos de 2 ms é descartado', () => {
  const u = (t, b, ipId = 0) => {
    const data = S.udp('10.0.0.119', 9100, '10.0.0.5', 9101, Buffer.from(b));
    data.writeUInt16BE(ipId, 14 + 4); // outra identificação IP: o pacote não é cópia byte a byte
    return { t: S.T0 + t, data };
  };
  // (a) cópia idêntica do pacote inteiro: descartada já na leitura (pktmon às vezes registra em dobro)
  const a = analyzeBuffer(S.pcapng([u(0, [1, 2]), u(0.001, [1, 2]), u(1, [3])]), { name: 'a.pcapng' });
  assert.equal(a.st.duplicados, 1);
  // (b) mesmo conteúdo UDP reenviado em < 2 ms com outro cabeçalho IP: descartado na conversa
  const b = analyzeBuffer(S.pcapng([u(0, [1, 2], 1), u(0.001, [1, 2], 2), u(0.5, [1, 2], 3), u(1, [3], 4)]), { name: 'b.pcapng' });
  const d = [...b.convs[0].dirs.values()][0];
  assert.equal(b.st.duplicados, 0);
  assert.equal(d.msgs.length, 3, 'a repetição depois de 500 ms é mensagem nova, não duplicata');
  assert.equal(d.dupUdp, 1);
});

test('repetidas: mensagens idênticas periódicas aparecem com o intervalo', () => {
  const r = run(cenarioCompleto());
  assert.match(md(r), /## 6\. Mensagens repetidas[\s\S]*app→mesa: \d+×, a cada ~150 ms/);
});

// ====================================================================== leitura × escrita
test('classificação: leitura e escrita só com evidência de comportamento', () => {
  const r = run(cenarioCompleto());
  const tipos = porTeste(r, '01-fader').tipos;
  const escrita = tipos.find((x) => x.papel === 'app→mesa' && x.k.startsWith('9 B · 80 07 03'));
  assert.match(escrita.rotulo, /provável ESCRITA/);
  assert.equal(escrita.conf, 'ALTA');
  const leitura = tipos.find((x) => x.papel === 'app→mesa' && x.k.startsWith('33 B'));
  assert.match(leitura.rotulo, /provável LEITURA/);
});

test('classificação: sem repouso, nenhuma mensagem é chamada de escrita', () => {
  const a = S.cenarioWs({ teste: true, seed: 11 });
  const r = run(pasta({ '01-fader.pcapng': S.pcapng(a.packets), '01-fader.marcas.json': a.marcas }));
  assert.ok(porTeste(r, '01-fader').tipos.every((x) => !/ESCRITA/.test(x.rotulo)));
});

test('classificação: envio espontâneo da mesa não é confundido com resposta (pareamento 1 para 1)', () => {
  const r = run(pasta({ '00-repouso.pcapng': S.pcapng(S.cenarioGenerico({}).packets) }));
  assert.match(md(r), /`6 B · bb 05 00 …` \| enviada pela mesa sem pedido/);
});

// ====================================================================== dados sensíveis
test('sensíveis: a senha não aparece em nenhuma saída, nem em hexadecimal', () => {
  const r = run(cenarioCompleto());
  const hexSenha = Buffer.from('segredo123').toString('hex');
  const saidas = [join(r.out, 'relatorio-automatico.md'), join(r.out, 'resumo.json'), ...readdirSync(join(r.out, 'mensagens')).map((f) => join(r.out, 'mensagens', f))];
  for (const s of saidas) {
    const txt = readFileSync(s, 'utf8');
    assert.ok(!txt.includes('segredo123'), `senha em ${s}`);
    assert.ok(!txt.includes(hexSenha), `senha (hex) em ${s}`);
  }
  assert.match(md(r), /WIFI_PASS=\[ocultado\]/);
  const jsonl = readFileSync(join(r.out, 'mensagens', '00-repouso.pcapng.jsonl'), 'utf8');
  assert.match(jsonl, /"redigido":true/);
});

test('sensíveis: redação mantém o tamanho e esconde o valor; chave sozinha esconde o texto seguinte', () => {
  const a = redactBytes(Buffer.from('\x01SSID=Igreja\nPASS=abc123\x00'));
  assert.equal(a.bytes.toString('latin1'), '\x01SSID=Igreja\nPASS=******\x00');
  assert.ok(a.redigido);
  const b = safeStrings(Buffer.from('\x00PASSWORD\x00minhasenha\x00'));
  assert.ok(!b.some((s) => s.includes('minhasenha')));
  assert.equal(redactBytes(Buffer.from('VOZ PASTOR')).redigido, false);
});

test('sensíveis: CHAVE=valor decide pelo nome da chave; JSON e cabeçalhos também', () => {
  const t = (s) => safeText(s);
  assert.equal(t('NAME=Keyboard'), 'NAME=Keyboard', 'nome de canal com "key" não é escondido');
  assert.equal(t('{"ssid":"Igreja","pass":"abc123"}'), '{"ssid":"Igreja","pass":[ocultado]}');
  assert.equal(t('GET /ws?user=op&token=xyz987 HTTP/1.1'), 'GET /ws?user=op&token=[ocultado]');
  assert.equal(t('Authorization: Basic dXNlcjpzZW5oYQ=='), 'Authorization:[ocultado]');
});

test('sensíveis: aperto de mão WebSocket com token na URL não vaza no relatório', () => {
  const req = Buffer.from('GET /ctl?token=segredo456 HTTP/1.1\r\nHost: x\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n', 'latin1');
  const resp = Buffer.from('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\n\r\n', 'latin1');
  const c2s = (t, seq, p) => ({ t: S.T0 + t, data: S.tcp('192.168.0.20', 5000, '192.168.0.50', 8088, seq, p) });
  const s2c = (t, seq, p) => ({ t: S.T0 + t, data: S.tcp('192.168.0.50', 8088, '192.168.0.20', 5000, seq, p) });
  const a = S.wsClient(Buffer.from([1, 2, 3]));
  const b = S.wsServer(Buffer.from([4, 5, 6]));
  const pk = [c2s(0, 1, req), s2c(0.01, 1, resp), c2s(0.1, 1 + req.length, a), s2c(0.11, 1 + resp.length, b), c2s(0.2, 1 + req.length + a.length, a), s2c(0.21, 1 + resp.length + b.length, b)];
  const r = run(pasta({ '00-repouso.pcapng': S.pcapng(pk) }));
  const texto = md(r) + readFileSync(join(r.out, 'resumo.json'), 'utf8');
  assert.equal(r.files[0].convs[0].protocolo, 'WebSocket');
  assert.ok(!texto.includes('segredo456'));
  assert.match(md(r), /token=\[ocultado\]/);
});

// ====================================================================== criptografia
test('criptografada: conexão TLS é reconhecida, avisada e não gera candidatos', () => {
  const rec = (n, seed) => Buffer.concat([Buffer.from([0x17, 3, 3, n >> 8, n & 255]), Buffer.from(Array.from({ length: n }, (_, i) => (i * 37 + seed * 101) & 255))]);
  const pk = [];
  let sc = 1;
  let ss = 1;
  for (let i = 0; i < 300; i++) {
    const t = i * 0.12;
    const a = rec(40, i);
    const b = rec(120, i + 7);
    pk.push({ t: S.T0 + t, data: S.tcp('192.168.0.20', 5000, '192.168.0.50', 443, sc, a) });
    pk.push({ t: S.T0 + t + 0.01, data: S.tcp('192.168.0.50', 443, '192.168.0.20', 5000, ss, b) });
    sc += a.length;
    ss += b.length;
  }
  const marcas = S.marcas(S.T0);
  const r = run(pasta({ '00-repouso.pcapng': S.pcapng(pk), '01-fader.pcapng': S.pcapng(pk), '01-fader.marcas.json': marcas }));
  const c = r.files[0].convs[0];
  assert.equal(c.protocolo, 'TLS (criptografado)');
  assert.match(md(r), /Conexão criptografada \(TLS\)/);
  assert.equal(porTeste(r, '01-fader').candidatos.length, 0);
});

// ====================================================================== relatórios
test('relatório: seções, resumo JSON e exportação por arquivo', () => {
  const r = run(cenarioCompleto());
  const texto = md(r);
  for (const s of ['## 1. Resumo', '## 2. Arquivos e integridade', '## 3. Conversas', '## 4. Hipótese', '## 5. Tipos de mensagem', '## 6. Mensagens repetidas', '## 7. O que mudou', '## 8. Prováveis medidores', '## 9. Textos', '## 10. Continua DESCONHECIDO']) {
    assert.ok(texto.includes(s), `falta a seção ${s}`);
  }
  assert.match(texto, /\[MEDIDO\]/);
  assert.match(texto, /\[INFERIDO/);
  assert.match(texto, /\[HIPÓTESE\]/);
  assert.match(texto, /\[INFORMADO\]/);
  const resumo = JSON.parse(readFileSync(join(r.out, 'resumo.json'), 'utf8'));
  assert.equal(resumo.mesa.servidor, '192.168.0.50:8088');
  assert.equal(resumo.mesa.informado, '192.168.0.50');
  assert.equal(resumo.parametros.find((p) => p.teste === '01-fader.pcapng').candidatos[0].confianca, 'ALTA');
  assert.deepEqual(readdirSync(join(r.out, 'mensagens')).sort(), ['00-repouso.pcapng.jsonl', '01-fader.pcapng.jsonl', '17-nome.pcapng.jsonl']);
});

test('relatório: modelo, firmware e nomes de canal com a evidência do teste 17', () => {
  const texto = md(run(cenarioCompleto()));
  assert.match(texto, /\| Modelo \| `DEVNAME=AXIOS32-SINT`/);
  assert.match(texto, /\| Firmware \| `FW_VER=V0\.0\.1`/);
  assert.match(texto, /o nome digitado \("TESTE"\) apareceu/);
  assert.match(texto, /`VOZ PASTOR`/);
});

// ====================================================================== capturas incompletas
test('incompletas: arquivo cortado no meio de um bloco é lido até onde dá, com aviso', () => {
  const buf = S.pcapng(S.cenarioGenerico({}).packets);
  const cortado = buf.subarray(0, buf.length - 37);
  const c = readCapture(cortado);
  assert.match(c.integridade.motivo, /termina no meio/);
  assert.ok(c.pacotes.length > 300);
  const r = run(pasta({ '00-repouso.pcapng': cortado }));
  assert.match(md(r), /termina no meio de um bloco/);
});

test('incompletas: pacotes cortados pela gravação (sem --pkt-size 0) geram aviso forte', () => {
  const pk = S.cenarioGenerico({}).packets.map((p, i) => (i % 10 === 3 ? { ...p, data: p.data.subarray(0, 56), orig: p.data.length } : p));
  const r = run(pasta({ '00-repouso.pcapng': S.pcapng(pk) }));
  assert.ok(r.files[0].integridade.pacotesCortados > 0);
  assert.match(md(r), /pacotes CORTADOS na gravação/);
});

test('incompletas: arquivo vazio, lixo e .etl não convertido dão erro claro sem derrubar a análise', () => {
  const d = pasta({
    '00-repouso.pcapng': S.pcapng(S.cenarioGenerico({}).packets),
    '02-lixo.pcapng': Buffer.from('isto não é uma captura de rede, só texto qualquer'),
    '03-vazio.pcap': Buffer.alloc(0),
    '04-gain.etl': Buffer.from('etl'),
  });
  const r = run(d);
  const texto = md(r);
  assert.match(texto, /02-lixo\.pcapng \| — \| — \| — \| — \| \*\*ERRO: formato desconhecido/);
  assert.match(texto, /03-vazio\.pcap .*ERRO: arquivo vazio/);
  assert.match(texto, /\.etl sem versão \.pcapng \(não analisados\): 04-gain\.etl/);
});

test('incompletas: captura só com ping (sem TCP/UDP) não quebra o analisador', () => {
  const pk = [0, 1, 2].map((i) => ({ t: S.T0 + i, data: S.icmpEcho('192.168.0.20', '192.168.0.1') }));
  const r = run(pasta({ '00-autoteste.pcapng': S.pcapng(pk) }));
  const texto = md(r);
  assert.match(texto, /nenhuma conversa TCP\/UDP/);
  assert.match(texto, /3 ICMP/);
  assert.equal(r.res.server, null);
});

test('incompletas: só um sentido da conversa gravado', () => {
  const pk = S.cenarioGenerico({}).packets.filter((p) => p.data[26] === 10 && p.data[29] === 5); // só o que sai do app (10.0.0.5)
  const r = run(pasta({ '00-repouso.pcapng': S.pcapng(pk) }));
  assert.equal(r.res.server, '10.0.0.119:9000');
  assert.ok(md(r).includes('app→mesa'));
});
