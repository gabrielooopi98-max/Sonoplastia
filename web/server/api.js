// API local do copiloto (só em 127.0.0.1).
//
// Segurança: o servidor só escuta neste computador, mas um SITE MALICIOSO
// aberto no mesmo navegador poderia tentar mandar pedidos para
// http://127.0.0.1:5173. Por isso:
//   - o cabeçalho Host precisa ser 127.0.0.1/localhost (bloqueia "DNS rebinding");
//   - todo POST precisa vir da página do próprio ISA (cabeçalho Origin) e ter
//     corpo JSON; formulários de outros sites não conseguem cumprir as duas coisas;
//   - nenhuma resposta libera CORS, então outros sites não leem nada.
//
// Rotas:
//   GET  /api/state            estado atual
//   GET  /api/events           fluxo de eventos (Server-Sent Events): state, notice
//   POST /api/mixer/connect    {host}
//   POST /api/mixer/disconnect
//   POST /api/mixer/names
//   POST /api/verify/start     {chA, chB, confirmUnused}
//   POST /api/verify/answer    {ok}
//   POST /api/verify/cancel | /api/verify/forget
//   POST /api/copilot/mode     {mode, confirm}
//   POST /api/copilot/heartbeat {analysisRunning}
//   POST /api/copilot/action   {ch, param, deltaDb, origin, reason, alertKey}
//   POST /api/copilot/undo     {id}
//   POST /api/copilot/panic

const MAX_BODY = 16 * 1024;

export function createApi(service, { port }) {
  const hosts = new Set([`127.0.0.1:${port}`, `localhost:${port}`]);
  const origins = new Set([`http://127.0.0.1:${port}`, `http://localhost:${port}`]);
  const streams = new Set();
  let stateTimer = null;

  const send = (res, status, body) => {
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify(body));
  };

  const broadcast = (event, data) => {
    const msg = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
    for (const res of streams) res.write(msg);
  };

  service.on('state', () => {
    if (stateTimer) return;
    stateTimer = setTimeout(() => {
      stateTimer = null;
      broadcast('state', service.snapshot());
    }, 150);
  });
  service.on('notice', (n) => broadcast('notice', n));
  const ping = setInterval(() => {
    for (const res of streams) res.write(': ping\n\n');
  }, 15_000);
  ping.unref();

  const routes = {
    'mixer/connect': async (b) => service.connect(String(b.host ?? '').trim()),
    'mixer/disconnect': async () => service.disconnect(),
    'mixer/names': async () => service.refreshNames(),
    'verify/start': async (b) => service.verifyStart(b),
    'verify/answer': async (b) => service.verifyAnswer(b.ok === true),
    'verify/cancel': async () => service.verifyCancel(),
    'verify/forget': async () => service.verifyForget(),
    'copilot/mode': async (b) => service.setMode(String(b.mode), { confirm: b.confirm === true }),
    'copilot/heartbeat': async (b) => service.heartbeat({ analysisRunning: b.analysisRunning === true }),
    'copilot/action': async (b) => service.requestAction(b),
    'copilot/undo': async (b) => service.undo(String(b.id ?? '')),
    'copilot/panic': async () => service.panic(),
  };

  function readJson(req) {
    return new Promise((resolve, reject) => {
      let size = 0;
      const chunks = [];
      req.on('data', (c) => {
        size += c.length;
        if (size > MAX_BODY) {
          reject(new Error('Pedido grande demais.'));
          req.destroy();
        } else chunks.push(c);
      });
      req.on('end', () => {
        try {
          const text = Buffer.concat(chunks).toString('utf8');
          const v = text ? JSON.parse(text) : {};
          resolve(v && typeof v === 'object' && !Array.isArray(v) ? v : {});
        } catch {
          reject(new Error('JSON inválido.'));
        }
      });
      req.on('error', reject);
    });
  }

  /** Trata a requisição se for da API; devolve false se não for. */
  return async function handle(req, res, pathname) {
    if (!pathname.startsWith('/api/')) return false;
    if (!hosts.has(String(req.headers.host))) {
      send(res, 403, { ok: false, error: 'Host não permitido.' });
      return true;
    }
    const origin = req.headers.origin;
    if (origin !== undefined && !origins.has(origin)) {
      send(res, 403, { ok: false, error: 'Origem não permitida.' });
      return true;
    }
    const route = pathname.slice(5);

    if (req.method === 'GET' && route === 'state') {
      send(res, 200, service.snapshot());
      return true;
    }
    if (req.method === 'GET' && route === 'events') {
      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-store',
        Connection: 'keep-alive',
      });
      res.write(`retry: 2000\nevent: state\ndata: ${JSON.stringify(service.snapshot())}\n\n`);
      streams.add(res);
      req.on('close', () => streams.delete(res));
      return true;
    }

    const fn = routes[route];
    if (req.method !== 'POST' || !fn) {
      send(res, 404, { ok: false, error: 'Rota não encontrada.' });
      return true;
    }
    if (!origin) {
      send(res, 403, { ok: false, error: 'Pedido sem origem.' });
      return true;
    }
    if (!String(req.headers['content-type'] ?? '').startsWith('application/json')) {
      send(res, 415, { ok: false, error: 'Use JSON.' });
      return true;
    }
    try {
      const body = await readJson(req);
      const result = await fn(body);
      // Ações devolvem {ok, reason}; as demais lançam erro quando não podem.
      if (result && result.ok === false) send(res, 409, { ok: false, error: result.reason, state: service.snapshot() });
      else send(res, 200, { ok: true, result: result ?? null, state: service.snapshot() });
    } catch (e) {
      send(res, 409, { ok: false, error: e.message, state: service.snapshot() });
    }
    return true;
  };
}
