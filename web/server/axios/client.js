// Cliente de rede da mesa Duonn Axios (lado do servidor local, Node.js).
//
// Responsabilidade única: conversar com a mesa. NÃO decide nada sobre
// segurança; isso é trabalho do copiloto (copilot/service.js).

import { EventEmitter } from 'node:events';
import {
  PORT, CMD, FrameParser, frames, parseValues, parseName, parseInfo, parseKeyValues, READ_CHUNK,
} from './protocol.js';

const IPV4 = /^(?:(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\.){3}(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)$/;
const OWN_WRITE_WINDOW_MS = 1500;

export class AxiosClient extends EventEmitter {
  #ws = null;
  #parser = null;
  #seq = 0; // contador de respostas recebidas
  #rx = new Map(); // chave → número da última resposta
  #waiters = new Set();
  #own = new Map(); // id → [{raw, until}]: nossas escritas recentes (para reconhecer o eco)

  constructor({ timeoutMs = 1500 } = {}) {
    super();
    this.timeoutMs = timeoutMs;
    this.connected = false;
    this.cache = new Map();
    this.names = [];
    this.info = {};
    this.host = null;
  }

  static isValidHost(host) {
    return IPV4.test(String(host));
  }

  async connect(host, port = PORT) {
    if (!AxiosClient.isValidHost(host)) throw new Error('Informe o IP da mesa no formato 192.168.0.10.');
    this.close();
    const ws = new WebSocket(`ws://${host}:${port}/`);
    ws.binaryType = 'arraybuffer';
    await new Promise((resolve, reject) => {
      const fail = (msg) => {
        clearTimeout(timer);
        try {
          ws.close();
        } catch {
          /* já fechado */
        }
        reject(new Error(msg));
      };
      const timer = setTimeout(
        () => fail(`A mesa não respondeu em ${host}:${port}. Confira o IP e se o computador está na mesma rede.`),
        4000,
      );
      ws.addEventListener('open', () => { clearTimeout(timer); resolve(); }, { once: true });
      ws.addEventListener('error', () => fail(`Não foi possível conectar em ${host}:${port}.`), { once: true });
    });
    this.#ws = ws;
    this.#parser = new FrameParser();
    this.host = host;
    this.port = port;
    this.connected = true;
    ws.addEventListener('message', (e) => this.#onMessage(ws, e.data));
    ws.addEventListener('close', () => this.#onClose(ws));
  }

  close() {
    const ws = this.#ws;
    this.#ws = null;
    if (ws) {
      try {
        ws.close();
      } catch {
        /* já fechado */
      }
    }
    if (this.connected) {
      this.connected = false;
      this.#rejectAll('Conexão encerrada.');
    }
  }

  #onClose(ws) {
    if (ws !== this.#ws) return; // socket antigo ou fechamento intencional
    this.#ws = null;
    this.connected = false;
    this.#rejectAll('A conexão com a mesa caiu.');
    this.emit('disconnected');
  }

  #onMessage(ws, data) {
    if (ws !== this.#ws || !(data instanceof ArrayBuffer)) return;
    for (const f of this.#parser.push(new Uint8Array(data))) this.#handle(f);
    for (const w of this.#waiters) {
      if (w.test()) {
        this.#waiters.delete(w);
        clearTimeout(w.timer);
        w.resolve();
      }
    }
  }

  #handle({ cmd, payload }) {
    const now = Date.now();
    switch (cmd) {
      case CMD.READ:
        for (const [id, raw] of parseValues(payload)) {
          this.cache.set(id, raw);
          this.#rx.set(id, ++this.#seq);
        }
        break;
      case CMD.SET:
        // Eco da nossa escrita, ou alguém mudou o valor por outro app.
        for (const [id, raw] of parseValues(payload)) {
          this.cache.set(id, raw);
          const own = (this.#own.get(id) ?? []).filter((w) => now < w.until);
          this.#own.set(id, own);
          if (!own.some((w) => w.raw === raw)) this.emit('external-change', id, raw);
        }
        break;
      case CMD.NAME: {
        const { index, name } = parseName(payload);
        this.names[index] = name;
        this.#rx.set(`name:${index}`, ++this.#seq);
        break;
      }
      case CMD.INFO: {
        const model = parseInfo(payload);
        if (model) this.info.model = model;
        this.#rx.set('info', ++this.#seq);
        break;
      }
      case CMD.TEXT: {
        const kv = parseKeyValues(payload);
        if (kv.DEVNAME) this.info.name = kv.DEVNAME;
        if (kv.FW_VER) this.info.fw = kv.FW_VER;
        this.#rx.set('text', ++this.#seq);
        break;
      }
      default:
        break; // comando desconhecido: ignorado
    }
  }

  #until(test, message, timeoutMs = this.timeoutMs) {
    if (test()) return Promise.resolve();
    return new Promise((resolve, reject) => {
      const w = { test, resolve, reject };
      w.timer = setTimeout(() => {
        this.#waiters.delete(w);
        reject(new Error(message));
      }, timeoutMs);
      this.#waiters.add(w);
    });
  }

  #rejectAll(message) {
    for (const w of this.#waiters) {
      clearTimeout(w.timer);
      w.reject(new Error(message));
    }
    this.#waiters.clear();
  }

  #send(frame) {
    if (!this.connected || !this.#ws) throw new Error('Mesa desconectada.');
    this.#ws.send(frame);
  }

  /** Lê parâmetros. Só resolve quando TODOS chegaram (ou falha por tempo). */
  async read(ids) {
    const start = this.#seq;
    for (let i = 0; i < ids.length; i += READ_CHUNK) this.#send(frames.read(ids.slice(i, i + READ_CHUNK)));
    await this.#until(() => ids.every((id) => (this.#rx.get(id) ?? -1) > start), 'A mesa não respondeu à leitura.');
    return new Map(ids.map((id) => [id, this.cache.get(id)]));
  }

  /** Escreve um valor bruto. A confirmação é feita relendo (quem chama). */
  write(id, raw) {
    const now = Date.now();
    const own = (this.#own.get(id) ?? []).filter((w) => now < w.until);
    own.push({ raw, until: now + OWN_WRITE_WINDOW_MS });
    this.#own.set(id, own);
    this.#send(frames.set(id, raw));
  }

  async readInfo() {
    const start = this.#seq;
    this.#send(frames.info());
    this.#send(frames.text('DEVNAME=\nFW_VER=\n'));
    await this.#until(
      () => (this.#rx.get('info') ?? -1) > start && (this.#rx.get('text') ?? -1) > start,
      'sem resposta',
    ).catch(() => {});
    return { ...this.info };
  }

  /** Nomes dos canais 0..count−1 (null para os que não responderam). */
  async readNames(count) {
    const start = this.#seq;
    for (let i = 0; i < count; i++) this.#send(frames.name(i));
    const got = (i) => (this.#rx.get(`name:${i}`) ?? -1) > start;
    await this.#until(
      () => Array.from({ length: count }, (_, i) => i).every(got),
      'sem resposta',
      this.timeoutMs * 2,
    ).catch(() => {});
    return Array.from({ length: count }, (_, i) => (got(i) ? this.names[i] : null));
  }
}
