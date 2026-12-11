// Conexão SÓ DE LEITURA com a Duonn Axios 32 pela rede (WebSocket da mesa, porta 8088).
//
// Funciona ao lado do AX Control: a mesa aceita mais de um aparelho conectado
// (tablets, celulares, computador). Quantos ao mesmo tempo, ainda não sabemos:
// confira na primeira conexão com a mesa real. O ISA é só mais um leitor:
// pergunta valores e nomes e nunca envia mudança.
//
// Cuidados para não atrapalhar a mesa nem o AX Control:
//   - no máximo 10 pedidos por segundo na leitura inicial (1 a cada 100 ms; se
//     o relógio atrasar, até 4 de uma vez para manter a média) e cerca de 4 por
//     segundo depois;
//   - no máximo 4 pedidos esperando resposta ao mesmo tempo;
//   - o relógio da leitura roda num Worker (ticker-worker.js): com a janela do
//     ISA escondida atrás do AX Control, o Chrome segura os timers da página e a
//     mesa derrubaria a conexão;
//   - todo quadro passa por assertReadRequest() logo antes de sair;
//   - se a mesa não se identificar como Axios 32, ou se os valores lidos não
//     fizerem sentido, a conexão é encerrada e NÃO volta sozinha.
//
// Navegador: o Chrome e o Edge (141 ou mais novos) pedem uma vez a permissão de
// "acesso à rede local". Teste no Chrome 158: com a permissão, uma página https
// conecta em ws:// de IP privado (10.x, 172.16–31.x, 192.168.x); sem ela, a
// conexão é bloqueada. IP "da internet" (como 172.14.x.x, o Wi-Fi da própria
// mesa) e nome sem ponto são bloqueados antes de tentar ("conteúdo não seguro").

import { PORT, CMD, FrameParser, infoRequest, readRequest, nameRequest, assertReadRequest, decodeInfo, decodePairs, decodeName, MAX_IDS_PER_READ } from './protocol.js';
import { INPUTS, identify, idPlan, chunk, plausibility, decodeChannel, lookupId } from './map.js';

export const PHASE = Object.freeze({
  IDLE: 'parado',
  CONNECTING: 'conectando',
  IDENTIFYING: 'identificando',
  LOADING: 'lendo',
  READY: 'conectado',
  WAITING: 'aguardando', // caiu; tenta de novo sozinho
  ERROR: 'erro', // parou; precisa de ação do operador
});

const TICK_MS = 100; // 1 pedido por tique, no máximo
const MAX_INFLIGHT = 4;
const ANSWER_TIMEOUT_MS = 3000;
const INFO_TIMEOUT_MS = 5000;
const OPEN_TIMEOUT_MS = 12000;
const OPEN_TIMEOUT_PROMPT_MS = 60000; // tempo para o operador responder ao aviso do navegador
const SILENCE_MS = 6000; // a mesa derruba cliente parado há ~5 s; nós também desistimos de mesa calada
const FAST_EVERY_MS = 1000;
const NAMES_EVERY_MS = 60000;
const PACE_MS = { fast: 0, name: 250, slow: 450 }; // espaçamento depois da leitura inicial
const RETRY_MS = [2000, 4000, 8000, 15000, 30000];
const MIN_PLAUSIBLE = 0.9;
const MIN_COVERAGE = 0.9;

/** Classifica um IPv4: 'privado' | 'loopback' | 'publico' (null se não for IPv4). */
export function ipKind(ip) {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(ip ?? '');
  if (!m) return null;
  const [a, b] = [Number(m[1]), Number(m[2])];
  if (m.slice(1).some((x) => Number(x) > 255)) return null;
  if (a === 127) return 'loopback';
  if (a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 169 && b === 254)) return 'privado';
  return 'publico';
}

/** "192.168.0.50" ou "192.168.0.50:8088" → {host, port} (null se inválido). */
export function parseAddress(text) {
  const m = /^\s*(\d{1,3}(?:\.\d{1,3}){3})(?::(\d{1,5}))?\s*$/.exec(text ?? '');
  if (!m || !ipKind(m[1])) return null;
  const port = m[2] ? Number(m[2]) : PORT;
  if (port < 1 || port > 65535) return null;
  return { host: m[1], port };
}

/** A própria página está na rede local (servidor do ISA no computador)? */
export function isLocalPage(hostname) {
  if (!hostname) return false;
  const h = hostname.replace(/^\[|\]$/g, '');
  return h === 'localhost' || h.endsWith('.localhost') || h === '::1' || ipKind(h) === 'loopback' || ipKind(h) === 'privado';
}

/**
 * Estado da permissão de rede local do navegador: {name, state, status}, ou
 * null se ela não existe neste navegador ou não se aplica (página aberta pelo
 * servidor local do ISA, que já está na rede local).
 */
export async function localNetworkPermission(perms = globalThis.navigator?.permissions, pageHost = globalThis.location?.hostname) {
  if (!perms?.query || isLocalPage(pageHost)) return null;
  for (const name of ['local-network', 'local-network-access']) {
    try {
      const status = await perms.query({ name });
      return { name, state: status.state, status };
    } catch {
      /* nome desconhecido neste navegador: tenta o próximo */
    }
  }
  return null;
}

/**
 * Relógio da agenda de pedidos: chama fn a cada `ms`. Usa um Worker
 * (ticker-worker.js) porque, com a janela do ISA escondida, o Chrome segura os
 * timers da página (1 disparo por minuto) e a mesa derrubaria a conexão. Sem
 * Worker (ou se ele não carregar), usa o timer da página.
 * @returns {{kind: 'worker'|'pagina', stop: () => void}}
 */
export function startTicker(fn, ms, { timers = globalThis, WorkerImpl = globalThis.Worker, onFallback } = {}) {
  let stopped = false;
  let worker = null;
  let interval = null;
  const usePage = () => {
    if (stopped || interval !== null) return;
    interval = timers.setInterval(fn, ms);
  };
  if (typeof WorkerImpl === 'function') {
    try {
      worker = new WorkerImpl(new URL('./ticker-worker.js', import.meta.url));
      worker.onmessage = () => {
        if (!stopped) fn();
      };
      worker.onerror = () => {
        // Não carregou (arquivo ou bloqueio do navegador): volta para o timer da página.
        worker?.terminate();
        worker = null;
        if (!stopped) {
          usePage();
          onFallback?.();
        }
      };
      worker.postMessage(ms);
    } catch {
      worker = null;
    }
  }
  if (!worker) usePage();
  return {
    get kind() {
      return worker ? 'worker' : 'pagina';
    },
    stop() {
      stopped = true;
      worker?.terminate();
      worker = null;
      if (interval !== null) timers.clearInterval(interval);
      interval = null;
    },
  };
}

export class Axios32Connection {
  #WS;
  #T;
  #now;
  #perms;
  #Worker;
  #ws = null;
  #parser = null;
  #desired = false;
  #attempt = 0;
  #tick = null;
  #retry = null;
  #openTimer = null;
  #infoTimer = null;
  #emitTimer = null;
  #listeners = new Set();
  #queues = { fast: [], name: [], slow: [] };
  #inflight = new Map(); // chave do pedido → {job, at}
  #byFirstId = new Map(); // primeiro ID de um READ → chave
  #lastSent = { fast: 0, name: 0, slow: 0 };
  #lastTickAt = 0;
  #lastFastFill = 0;
  #lastNamesFill = 0;
  #initialPass = false;
  #plan = null;
  #permWatch = null;
  #gen = 0; // cada tentativa de conexão tem um número; respostas atrasadas de tentativas velhas são ignoradas
  #problem = null; // motivo da última queda, para a mensagem de "tentando de novo"

  /**
   * @param {object} [deps] dependências (trocadas nos testes)
   * @param {Function} [deps.WebSocketImpl]
   * @param {object} [deps.timers] {setTimeout, clearTimeout, setInterval, clearInterval}
   * @param {() => number} [deps.now]
   * @param {object} [deps.permissions] navigator.permissions
   * @param {Function|null} [deps.WorkerImpl] Worker do relógio (null = só o timer da página)
   */
  constructor({ WebSocketImpl = globalThis.WebSocket, timers = globalThis, now = () => Date.now(), permissions = globalThis.navigator?.permissions, WorkerImpl = globalThis.Worker } = {}) {
    this.#WS = WebSocketImpl;
    this.#T = timers;
    this.#now = now;
    this.#perms = permissions;
    this.#Worker = WorkerImpl;
    this.raw = new Map(); // ID → valor cru
    this.names = new Array(INPUTS).fill(undefined);
    this.info = null;
    this.identity = null;
    this.address = null;
    this.status = { phase: PHASE.IDLE, code: null, title: 'Desconectado', detail: '' };
    this.lastRx = 0;
    this.readyAt = 0;
    this.stats = { sent: 0, frames: 0, changed: 0, lost: 0, unknown: {} };
    this.log = []; // diagnóstico: últimos eventos
    this.received = new Set();
  }

  /** Avisa mudanças: fn('status' | 'data'). Devolve a função que cancela. */
  subscribe(fn) {
    this.#listeners.add(fn);
    return () => this.#listeners.delete(fn);
  }

  get ready() {
    return this.status.phase === PHASE.READY;
  }

  /** Valores já convertidos de um canal da mesa (0 a 31). */
  channel(ch) {
    return { name: this.names[ch], ...decodeChannel(this.raw, ch) };
  }

  /** Liga a conexão (o operador quer ficar conectado até clicar em Desconectar). */
  connect(text) {
    const addr = parseAddress(text);
    this.disconnect(false);
    if (!addr) {
      this.#status(PHASE.ERROR, 'ip-invalido', 'Endereço inválido', 'Digite o IP da mesa, por exemplo 192.168.0.50 (veja na tela de rede da mesa).');
      return false;
    }
    this.address = addr;
    this.#desired = true;
    this.#attempt = 0;
    this.#note(`Conectar em ${addr.host}:${addr.port} (${ipKind(addr.host)})`);
    this.#open();
    return true;
  }

  /** Desliga a conexão e esquece os valores lidos. */
  disconnect(byOperator = true) {
    this.#desired = false;
    this.#gen++;
    this.#problem = null;
    this.#teardown();
    this.#T.clearTimeout(this.#retry);
    this.#retry = null;
    this.raw.clear();
    this.received.clear();
    this.names.fill(undefined);
    this.info = null;
    this.identity = null;
    this.readyAt = 0;
    if (byOperator) {
      this.#note('Desconectado pelo operador');
      this.#status(PHASE.IDLE, null, 'Desconectado', '');
    }
    this.#emitData(true);
  }

  // ---------- ciclo da conexão ----------
  async #open() {
    const gen = ++this.#gen;
    const { host, port } = this.address;
    this.#teardown();
    this.#parser = new FrameParser();
    const perm = await localNetworkPermission(this.#perms);
    if (!this.#desired || gen !== this.#gen) return;
    let ws;
    try {
      ws = new this.#WS(`ws://${host}:${port}/`);
    } catch (err) {
      this.#desired = false;
      if (err?.name === 'SecurityError') {
        const pub = ipKind(host) === 'publico';
        this.#status(
          PHASE.ERROR,
          'bloqueado-https',
          'O navegador bloqueou este endereço',
          pub
            ? `${host} é um endereço "da internet" (o Wi-Fi da própria mesa usa um assim), e o navegador não deixa um site https abrir conexão sem segurança com ele. Ligue a mesa ao roteador pelo cabo de rede e use o IP que ela recebe (192.168.x.x ou 10.x.x.x). Outras saídas estão no Guia.`
            : 'O navegador não deixou abrir a conexão com a mesa. Use o IP numérico da mesa (ex.: 192.168.0.50).',
        );
      } else {
        this.#status(PHASE.ERROR, 'falha', 'Não foi possível conectar', String(err?.message ?? err));
      }
      this.#note(`Conexão recusada pelo navegador: ${err?.name ?? ''} ${err?.message ?? ''}`.trim());
      return;
    }
    ws.binaryType = 'arraybuffer';
    this.#ws = ws;
    const waitingPrompt = perm?.state === 'prompt';
    this.#status(
      PHASE.CONNECTING,
      null,
      'Conectando…',
      waitingPrompt
        ? 'Se o navegador perguntar sobre acesso à rede local (aviso perto da barra de endereço), clique em Permitir.'
        : `Abrindo conexão com ${host}.`,
    );
    this.#openTimer = this.#T.setTimeout(() => {
      this.#note('Tempo esgotado abrindo a conexão');
      ws.close();
    }, waitingPrompt ? OPEN_TIMEOUT_PROMPT_MS : OPEN_TIMEOUT_MS);
    let opened = false;
    ws.onopen = () => {
      if (ws !== this.#ws) return;
      opened = true;
      this.#T.clearTimeout(this.#openTimer);
      this.#note('Conexão aberta; pedindo identificação');
      this.#status(PHASE.IDENTIFYING, null, 'Conectado; identificando a mesa…', '');
      this.lastRx = this.#now();
      this.#transmit({ key: 'info', kind: 'info', frame: infoRequest() });
      this.#infoTimer = this.#T.setTimeout(() => this.#drop('sem-identificacao', 'A mesa não se identificou', 'A conexão abriu, mas não chegou a identificação. Confira se o IP é mesmo o da Axios 32.'), INFO_TIMEOUT_MS);
    };
    ws.onmessage = (ev) => {
      if (ws !== this.#ws || !(ev.data instanceof ArrayBuffer)) return;
      for (const f of this.#parser.push(new Uint8Array(ev.data))) this.#handle(f);
    };
    ws.onerror = () => {}; // o motivo chega no onclose
    ws.onclose = (ev) => {
      if (ws !== this.#ws) return;
      this.#ws = null;
      this.#teardown();
      this.#closed(opened, ev, gen);
    };
  }

  async #closed(opened, ev, gen) {
    if (!this.#desired || gen !== this.#gen) return;
    this.#note(`Conexão fechada (código ${ev?.code ?? '?'}${opened ? '' : ', antes de abrir'})`);
    if (this.status.phase === PHASE.ERROR) return; // já parou por um motivo definitivo
    const problem = this.#problem;
    this.#problem = null;
    if (!opened) {
      const perm = await localNetworkPermission(this.#perms);
      if (!this.#desired || gen !== this.#gen) return;
      if (perm?.state === 'denied') {
        this.#watchPermission(perm.status);
        this.#status(PHASE.ERROR, 'rede-local-negada', 'Acesso à rede local bloqueado', 'O navegador está bloqueando o acesso do ISA à rede local. Clique no ícone ao lado do endereço do site → Configurações do site → Acesso à rede local → Permitir. Depois clique em Conectar.');
        this.#desired = false;
        return;
      }
      if (perm?.state === 'prompt') {
        // Não insiste sozinho: repetir o aviso do navegador irrita e o Chrome pode passar a bloquear.
        this.#watchPermission(perm.status);
        this.#status(PHASE.ERROR, 'sem-conexao', 'Não conectou', 'Se apareceu um aviso do navegador sobre acesso à rede local, clique em Conectar de novo e escolha Permitir. Se não apareceu, confira o IP da mesa e se este computador está na mesma rede (o AX Control conecta?).');
        this.#desired = false;
        return;
      }
    }
    const { host, port } = this.address;
    const wait = RETRY_MS[Math.min(this.#attempt, RETRY_MS.length - 1)];
    this.#attempt++;
    const where = `${host}${port === PORT ? '' : `:${port}`}`;
    const [code, title, detail] = problem
      ? [problem.code, problem.title, problem.detail]
      : opened
        ? ['conexao-perdida', 'Conexão perdida', 'A conexão com a mesa caiu.']
        : ['sem-conexao', 'Sem resposta da mesa', `A mesa não respondeu em ${where}. Confira o IP e se este computador está na mesma rede.`];
    this.#status(PHASE.WAITING, code, title, `${detail} Nova tentativa em ${Math.round(wait / 1000)} s.`);
    this.#retry = this.#T.setTimeout(() => {
      this.#retry = null;
      if (this.#desired && gen === this.#gen) this.#open();
    }, wait);
  }

  #watchPermission(status) {
    if (!status || this.#permWatch === status) return;
    this.#permWatch = status;
    status.onchange = () => {
      // Liberou a rede local depois do erro: tenta de novo sozinho.
      if (status.state === 'granted' && this.address && !this.#desired && this.status.phase === PHASE.ERROR && ['rede-local-negada', 'sem-conexao'].includes(this.status.code)) {
        this.#note('Permissão de rede local liberada; conectando de novo');
        this.#desired = true;
        this.#attempt = 0;
        this.#open();
      }
    };
  }

  /** Fecha o socket e para tudo, sem mudar o estado. */
  #teardown() {
    for (const t of [this.#openTimer, this.#infoTimer]) this.#T.clearTimeout(t);
    this.#tick?.stop();
    this.#tick = this.#openTimer = this.#infoTimer = null;
    this.#plan = null; // sem plano, nenhum tique atrasado manda pedido
    this.#queues = { fast: [], name: [], slow: [] };
    this.#inflight.clear();
    this.#byFirstId.clear();
    this.#initialPass = false;
    const ws = this.#ws;
    this.#ws = null;
    if (ws) {
      ws.onopen = ws.onmessage = ws.onclose = ws.onerror = null;
      try {
        ws.close(1000);
      } catch {
        /* já fechado */
      }
    }
  }

  /** Derruba a conexão por um problema: tenta de novo (retry) ou para de vez. */
  #drop(code, title, detail, retry = true) {
    this.#note(`${title}: ${detail}`);
    if (!retry) {
      this.#desired = false;
      this.#teardown();
      this.#status(PHASE.ERROR, code, title, detail);
      return;
    }
    this.#problem = { code, title, detail };
    const ws = this.#ws;
    if (ws) ws.close(); // o onclose agenda a nova tentativa
  }

  // ---------- quadros recebidos ----------
  #handle({ cmd, data }) {
    this.lastRx = this.#now();
    this.stats.frames++;
    if (cmd === CMD.INFO) return this.#onInfo(decodeInfo(data));
    if (cmd === CMD.READ || cmd === CMD.CHANGED) {
      const pairs = decodePairs(data);
      if (cmd === CMD.READ && pairs.length) {
        const key = this.#byFirstId.get(pairs[0][0]);
        if (key) this.#answered(key);
      }
      let changed = false;
      for (const [id, v] of pairs) {
        if (!lookupId(id)) continue; // ID que o ISA não pediu (ex.: aviso de outro parâmetro)
        this.received.add(id);
        if (this.raw.get(id) !== v) {
          this.raw.set(id, v);
          changed = true;
        }
      }
      if (cmd === CMD.CHANGED && changed) this.stats.changed++;
      if (changed) this.#emitData();
      return;
    }
    if (cmd === CMD.NAME) {
      const n = decodeName(data);
      if (!n) return;
      this.#answered(`name:${n.index}`);
      if (n.index < INPUTS && this.names[n.index] !== n.name) {
        this.names[n.index] = n.name;
        this.#emitData();
      }
      return;
    }
    // Outros quadros (status, cenas...): o ISA ignora. Conta para o diagnóstico.
    const k = `0x${cmd.toString(16).toUpperCase().padStart(2, '0')}`;
    if (!this.stats.unknown[k]) this.#note(`Quadro ignorado: comando ${k}`);
    this.stats.unknown[k] = (this.stats.unknown[k] ?? 0) + 1;
  }

  #onInfo(info) {
    if (this.status.phase !== PHASE.IDENTIFYING) return;
    this.#T.clearTimeout(this.#infoTimer);
    this.#answered('info');
    this.info = info;
    const id = identify(info);
    this.#note(info ? `Identificação: família 0x${info.family.toString(16)}, modelo 0x${info.model.toString(16)}, nome "${info.name}"` : 'Identificação ilegível');
    if (!id.ok) {
      this.#drop('modelo', 'Esta mesa não é uma Axios 32', `O aparelho se identificou como ${id.label}${info?.name ? ` ("${info.name}")` : ''}. O ISA só tem o mapa da Axios 32 e não vai ler os ajustes desta mesa.`, false);
      return;
    }
    this.identity = { label: id.label, name: info.name };
    this.#attempt = 0;
    // Plano de leitura: rápidos (mute, fader, ganho), nomes, e o resto em rodízio.
    const { fast, slow } = idPlan();
    const reads = (kind, ids) => chunk(ids, MAX_IDS_PER_READ).map((part, i) => ({ key: `${kind}:${i}`, kind, ids: part, frame: readRequest(part) }));
    this.#plan = {
      fast: reads('fast', fast),
      slow: reads('slow', slow),
      names: Array.from({ length: INPUTS }, (_, i) => ({ key: `name:${i}`, kind: 'name', frame: nameRequest(i) })),
      total: fast.length + slow.length,
    };
    this.#queues = { fast: [...this.#plan.fast], name: [...this.#plan.names], slow: [...this.#plan.slow] };
    this.#initialPass = true;
    this.#lastFastFill = this.#lastNamesFill = this.#now();
    this.#status(PHASE.LOADING, null, 'Lendo a mesa…', `${this.identity.label}${info.name ? ` · ${info.name}` : ''}`);
    this.#lastTickAt = 0;
    this.#tick = startTicker(() => this.#onTick(), TICK_MS, {
      timers: this.#T,
      WorkerImpl: this.#Worker,
      onFallback: () => this.#note('Relógio separado indisponível; usando o da página (com a janela do ISA escondida a leitura fica mais lenta)'),
    });
    this.#note(this.#tick.kind === 'worker' ? 'Relógio da leitura: thread separada (segue com a janela do ISA escondida)' : 'Relógio da leitura: o da página');
  }

  /** De onde vem o relógio da leitura: 'worker', 'pagina' ou null (sem leitura). */
  get tickSource() {
    return this.#tick?.kind ?? null;
  }

  /**
   * Tenta de novo agora, sem esperar o intervalo (ex.: o operador voltou para a
   * janela do ISA). Só age se a conexão caiu e está esperando nova tentativa.
   */
  retryNow() {
    if (!this.#desired || this.status.phase !== PHASE.WAITING || !this.#retry) return false;
    this.#T.clearTimeout(this.#retry);
    this.#retry = null;
    this.#note('Tentando de novo agora (janela do ISA de volta)');
    this.#open();
    return true;
  }

  #answered(key) {
    const e = this.#inflight.get(key);
    if (!e) return;
    this.#inflight.delete(key);
    if (e.job.ids) this.#byFirstId.delete(e.job.ids[0]);
  }

  // ---------- agenda de pedidos ----------
  #onTick() {
    const ws = this.#ws;
    if (!ws || ws.readyState !== 1 || !this.#plan) return;
    const now = this.#now();
    // Quanto o relógio atrasou desde o último tique (normalmente ~100 ms).
    const late = this.#lastTickAt ? now - this.#lastTickAt : TICK_MS;
    this.#lastTickAt = now;
    if (now - this.lastRx > SILENCE_MS) {
      this.#drop('sem-resposta', 'A mesa parou de responder', `Nenhuma resposta há ${Math.round((now - this.lastRx) / 1000)} s.`);
      return;
    }
    for (const [key, e] of this.#inflight) {
      if (now - e.at < ANSWER_TIMEOUT_MS) continue;
      this.#answered(key);
      this.stats.lost++;
      // Na leitura inicial, cada pedido perdido é repetido uma vez.
      if (this.#initialPass && !e.job.retried) this.#queues[e.job.kind]?.push({ ...e.job, retried: true });
    }
    const busy = (kind) => this.#queues[kind].length > 0 || [...this.#inflight.values()].some((e) => e.job.kind === kind);
    // Antes de reabastecer os rápidos: com tiques de 1 s eles voltariam para a
    // fila a cada tique e a leitura inicial nunca seria dada por terminada.
    if (this.#initialPass && !busy('name') && !busy('slow') && !busy('fast')) {
      this.#finishInitialPass(now);
      if (!this.#plan) return;
    }
    if (now - this.#lastFastFill >= FAST_EVERY_MS && !busy('fast')) {
      this.#queues.fast.push(...this.#plan.fast);
      this.#lastFastFill = now;
    }
    if (!this.#initialPass) {
      if (!busy('slow')) this.#queues.slow.push(...this.#plan.slow);
      if (now - this.#lastNamesFill >= NAMES_EVERY_MS && !busy('name')) {
        this.#queues.name.push(...this.#plan.names);
        this.#lastNamesFill = now;
      }
    }
    // Um pedido por tique. Se o relógio atrasou (ex.: janela escondida sem o
    // Worker, tiques de 1 s), manda até 4 neste tique para manter o ritmo médio,
    // sem passar de 1 pedido por 100 ms na média nem de 4 esperando resposta.
    let budget = Math.min(MAX_INFLIGHT, Math.max(1, Math.floor(late / TICK_MS)));
    while (budget > 0 && this.#inflight.size < MAX_INFLIGHT) {
      const kind = ['fast', 'name', 'slow'].find((k) => this.#queues[k].length > 0 && (this.#initialPass || now - this.#lastSent[k] >= PACE_MS[k]));
      if (!kind) break;
      const job = this.#queues[kind].shift();
      this.#lastSent[kind] = now;
      this.#transmit(job);
      budget--;
    }
  }

  #finishInitialPass(now) {
    this.#initialPass = false;
    const coverage = this.received.size / this.#plan.total;
    const pl = plausibility(this.raw);
    this.#note(`Leitura inicial: ${this.received.size}/${this.#plan.total} valores (${Math.round(coverage * 100)}%), ${Math.round(pl.ratio * 100)}% dentro das faixas esperadas`);
    if (coverage < MIN_COVERAGE) {
      this.#drop('leitura-incompleta', 'Leitura incompleta', `A mesa respondeu só ${Math.round(coverage * 100)}% das leituras. O ISA parou de ler para não mostrar dados pela metade.`, false);
      return;
    }
    if (pl.ratio < MIN_PLAUSIBLE) {
      this.#drop('mapa-incompativel', 'Valores fora do esperado', `${Math.round((1 - pl.ratio) * 100)}% dos valores lidos ficaram fora das faixas da Axios 32. Pode ser outra versão de firmware: o ISA parou de ler para não mostrar dados errados.`, false);
      return;
    }
    this.readyAt = now;
    this.#status(PHASE.READY, null, 'Mesa conectada', `${this.identity.label}${this.info?.name ? ` · ${this.info.name}` : ''} · ${this.address.host}`);
    this.#emitData(true);
  }

  #transmit(job) {
    const ws = this.#ws;
    if (!ws || ws.readyState !== 1) return;
    ws.send(assertReadRequest(job.frame)); // última conferência: só pedido de leitura sai
    this.stats.sent++;
    this.#inflight.set(job.key, { job, at: this.#now() });
    if (job.ids) this.#byFirstId.set(job.ids[0], job.key);
  }

  // ---------- avisos ----------
  #status(phase, code, title, detail) {
    this.status = { phase, code, title, detail, at: this.#now() };
    for (const fn of this.#listeners) fn('status');
  }

  #emitData(now = false) {
    if (now) {
      this.#T.clearTimeout(this.#emitTimer);
      this.#emitTimer = null;
      for (const fn of this.#listeners) fn('data');
      return;
    }
    if (this.#emitTimer) return;
    this.#emitTimer = this.#T.setTimeout(() => {
      this.#emitTimer = null;
      for (const fn of this.#listeners) fn('data');
    }, 200);
  }

  #note(text) {
    this.log.push({ at: this.#now(), text });
    if (this.log.length > 60) this.log.shift();
  }
}
