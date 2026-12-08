// Servidor local mínimo, sem dependências externas.
//
// Por que um servidor? O navegador só libera o acesso ao áudio em um
// "contexto seguro" (https:// ou http://127.0.0.1). Abrindo o index.html direto
// como arquivo, o áudio e os módulos JavaScript ficam bloqueados.
//
// Ele escuta só em 127.0.0.1: nenhum outro computador da rede consegue acessar.
//
// Além das páginas, ele hospeda o COPILOTO da mesa (pasta server/): é o
// servidor, e não o navegador, que conversa com a mesa e aplica os limites.

import http from 'node:http';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { CopilotService } from './server/copilot/service.js';
import { createApi } from './server/api.js';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const HOST = '127.0.0.1';
const PORT = Number(process.env.PORT) || 5173;

// Pastas que nunca são servidas como arquivo (registros, código do servidor).
const PRIVATE = ['data', 'server', 'tests'];

const copilot = new CopilotService({ dataDir: path.join(ROOT, 'data') });
const api = createApi(copilot, { port: PORT });

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, `http://${HOST}`);
    if (await api(req, res, url.pathname)) return;
    let rel = decodeURIComponent(url.pathname);
    if (rel.endsWith('/')) rel += 'index.html';
    const file = path.normalize(path.join(ROOT, rel));
    // Impede acessar arquivos fora da pasta do site (ex.: /../../segredo.txt).
    const top = path.relative(ROOT, file).split(path.sep)[0];
    if (!file.startsWith(ROOT + path.sep) || PRIVATE.includes(top) || path.basename(file) === 'server.js') {
      res.writeHead(403).end();
      return;
    }
    const data = await readFile(file);
    res.writeHead(200, {
      'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream',
      'Cache-Control': 'no-store',
    });
    res.end(data);
  } catch {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }).end('Não encontrado');
  }
});

server.on('error', (err) => {
  if (err.code === 'EADDRINUSE') {
    console.log(`A porta ${PORT} já está em uso. O ISA provavelmente já está aberto: acesse http://${HOST}:${PORT}`);
  } else {
    console.error(err);
  }
  process.exit(1);
});

server.listen(PORT, HOST, () => {
  console.log(`ISA rodando em http://${HOST}:${PORT}`);
  console.log('Deixe esta janela aberta enquanto usar o ISA. Para encerrar: Ctrl+C.');
});
