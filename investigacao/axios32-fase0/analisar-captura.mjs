#!/usr/bin/env node
// FASE 0: analisador OFFLINE de capturas de rede (AX Control ↔ Duonn Axios 32).
//
// Lê os arquivos gravados no netbook e escreve um relatório. NÃO abre nenhuma
// conexão de rede, não fala com a mesa e não envia nada para lugar nenhum.
// Não faz parte do ISA (web/) e não é carregado por ele.
//
// Uso:
//   node analisar-captura.mjs <pasta-ou-arquivo> [--mesa 192.168.0.50] [--saida pasta]
//
// Na pasta, além das capturas (.pcapng/.pcap), ele usa se existirem:
//   mesa.txt            IP=... (gravado pelo 2-DESCOBRIR-MESA)
//   <teste>.marcas.json horários e valores anotados durante cada teste
//   testes.json         lista de testes (senão usa netbook/ferramentas/testes.json)
// Os resultados vão para <pasta>/resultado/ e os originais não são tocados.

import { readFileSync, readdirSync, writeFileSync, statSync, existsSync, mkdirSync } from 'node:fs';
import { join, basename, dirname, extname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { analyzeBuffer, sha256 } from './analisador/analise.mjs';
import { buildResults } from './analisador/relatorio.mjs';

const AQUI = dirname(fileURLToPath(import.meta.url));
const CAPTURE_EXT = /\.(pcapng|pcap|cap)$/i;

const readJson = (p) => JSON.parse(readFileSync(p, 'utf8').replace(/^﻿/, '')); // PowerShell 5 grava com BOM

export function readMesaTxt(pasta) {
  const p = join(pasta, 'mesa.txt');
  if (!existsSync(p)) return null;
  const m = readFileSync(p, 'utf8').match(/^﻿?IP=([0-9.]+)\s*$/m);
  return m ? m[1] : null;
}

export function analyzeFolder(alvo, { mesaIp = null, saida = null, agora = new Date() } = {}) {
  const ehPasta = statSync(alvo).isDirectory();
  const pasta = ehPasta ? alvo : dirname(alvo);
  const arquivos = ehPasta ? readdirSync(pasta).filter((f) => CAPTURE_EXT.test(f)).sort() : [basename(alvo)];
  const etlSemPar = ehPasta
    ? readdirSync(pasta).filter((f) => /\.etl$/i.test(f) && !arquivos.some((a) => a.replace(CAPTURE_EXT, '') === f.replace(/\.etl$/i, '')))
    : [];
  mesaIp ??= readMesaTxt(pasta);
  const testesPath = [join(pasta, 'testes.json'), join(AQUI, 'netbook', 'ferramentas', 'testes.json')].find(existsSync);
  const testes = testesPath ? readJson(testesPath) : [];

  const antes = new Map();
  const files = arquivos.map((nome) => {
    const caminho = join(pasta, nome);
    const buf = readFileSync(caminho);
    antes.set(nome, sha256(buf));
    const base = nome.slice(0, -extname(nome).length);
    const mp = join(pasta, `${base}.marcas.json`);
    let marcas = null;
    try {
      marcas = existsSync(mp) ? readJson(mp) : null;
    } catch {
      marcas = null;
    }
    const info = testes.find((t) => nome.startsWith(t.arquivo));
    return analyzeBuffer(buf, { name: nome, mesaIp, marcas, tipo: info?.tipo === 'repouso' ? 'repouso' : info?.tipo === 'alteracao' || !info ? undefined : info.tipo });
  });

  const res = buildResults(files, { mesaIp, testes, geradoEm: agora });
  const out = saida ?? join(pasta, 'resultado');
  mkdirSync(join(out, 'mensagens'), { recursive: true });
  let md = res.md;
  if (etlSemPar.length) md += `\n> Arquivos .etl sem versão .pcapng (não analisados): ${etlSemPar.join(', ')}. Converta com o ANALISAR.bat.\n`;
  writeFileSync(join(out, 'relatorio-automatico.md'), md);
  writeFileSync(join(out, 'resumo.json'), JSON.stringify(res.resumo, null, 2));
  for (const e of res.exports) writeFileSync(join(out, 'mensagens', `${e.name}.jsonl`), e.lines.map((l) => JSON.stringify(l)).join('\n') + '\n');

  // Os originais continuam idênticos?
  const alterados = arquivos.filter((nome) => sha256(readFileSync(join(pasta, nome))) !== antes.get(nome));
  return { files, res, out, etlSemPar, alterados, mesaIp };
}

// ---------------------------------------------------------------- linha de comando
if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const args = process.argv.slice(2);
  const opt = (name) => {
    const i = args.indexOf(name);
    return i >= 0 ? args[i + 1] : undefined;
  };
  const alvo = args.find((a, i) => !a.startsWith('--') && !['--mesa', '--saida'].includes(args[i - 1]));
  if (!alvo || !existsSync(alvo)) {
    console.error('Uso: node analisar-captura.mjs <pasta-ou-arquivo> [--mesa IP] [--saida pasta]');
    process.exit(1);
  }
  const r = analyzeFolder(alvo, { mesaIp: opt('--mesa') ?? null, saida: opt('--saida') ?? null });
  if (!r.files.length) {
    console.error('Nenhum .pcapng/.pcap encontrado.' + (r.etlSemPar.length ? ' Há arquivos .etl: converta-os antes (ANALISAR.bat).' : ''));
    process.exit(1);
  }
  for (const f of r.files) {
    if (f.error) console.log(`${f.name}: ERRO — ${f.error}`);
    else console.log(`${f.name}: ${f.st.pacotes} pacotes, ${f.convs.length} conversa(s), ${f.duracao.toFixed(1)} s${f.sintetico ? ' [SINTÉTICO]' : ''}`);
  }
  console.log(`\nMesa (lado servidor): ${r.res.server ?? 'DESCONHECIDO'} · análise ${r.res.modo === 'axios24' ? 'pela estrutura da Axios 24 (CRC conferiu)' : 'genérica'}`);
  console.log(r.alterados.length ? `ATENÇÃO: arquivos originais mudaram durante a análise: ${r.alterados.join(', ')}` : 'Arquivos originais intactos (hash conferido).');
  console.log(`Resultados em: ${r.out}`);
}
