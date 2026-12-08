// Conversa do navegador com o copiloto (que roda no servidor local).
//
// - Estado e avisos chegam por Server-Sent Events (/api/events): uma conexão
//   HTTP que fica aberta e o servidor vai escrevendo. Mais simples que
//   WebSocket e reconecta sozinha.
// - Pedidos (conectar, aplicar, desfazer...) vão por POST com JSON.
//
// O navegador NUNCA fala com a mesa diretamente. Ele só pede; quem decide é
// o servidor, que aplica a política de segurança.

export class CopilotClient {
  constructor({ onState, onNotice, onLink }) {
    this.state = null;
    this.online = false;
    this.onState = onState;
    this.onNotice = onNotice;
    this.onLink = onLink;
    this.#open();
  }

  #open() {
    const es = new EventSource('/api/events');
    es.addEventListener('state', (e) => {
      this.state = JSON.parse(e.data);
      if (!this.online) {
        this.online = true;
        this.onLink?.(true);
      }
      this.onState?.(this.state);
    });
    es.addEventListener('notice', (e) => this.onNotice?.(JSON.parse(e.data)));
    es.addEventListener('error', () => {
      // O navegador tenta reconectar sozinho. Enquanto isso, nada de copiloto.
      if (this.online) {
        this.online = false;
        this.onLink?.(false);
      }
    });
  }

  /** @returns {Promise<{ok:boolean, error?:string, result?:any}>} */
  async post(route, body = {}) {
    try {
      const res = await fetch(`/api/${route}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      const data = await res.json();
      if (data.state) {
        this.state = data.state;
        this.onState?.(this.state);
      }
      return data;
    } catch {
      return { ok: false, error: 'O servidor do ISA não respondeu. Ele está aberto (iniciar.bat)?' };
    }
  }

  connect(host) {
    return this.post('mixer/connect', { host });
  }
  disconnect() {
    return this.post('mixer/disconnect');
  }
  refreshNames() {
    return this.post('mixer/names');
  }
  verifyStart(chA, chB, confirmUnused) {
    return this.post('verify/start', { chA, chB, confirmUnused });
  }
  verifyAnswer(ok) {
    return this.post('verify/answer', { ok });
  }
  verifyCancel() {
    return this.post('verify/cancel');
  }
  verifyForget() {
    return this.post('verify/forget');
  }
  setMode(mode, confirm = false) {
    return this.post('copilot/mode', { mode, confirm });
  }
  heartbeat(analysisRunning) {
    return this.post('copilot/heartbeat', { analysisRunning });
  }
  action(req) {
    return this.post('copilot/action', req);
  }
  undo(id) {
    return this.post('copilot/undo', { id });
  }
  panic() {
    return this.post('copilot/panic');
  }
}
