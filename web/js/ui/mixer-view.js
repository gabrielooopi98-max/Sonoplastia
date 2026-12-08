// Tela "Mesa": conexão de controle com a Axios, ligação entre os canais USB
// e os canais da mesa, verificação guiada, modos do copiloto e o registro de
// tudo o que ele fez.
//
// Esta tela só MOSTRA e PEDE. Quem decide se algo pode ser feito é o servidor
// (server/copilot/), que aplica os limites. Os botões desabilitados aqui são
// só conforto: mesmo se alguém os habilitasse, o servidor recusaria.
//
// Cada seção é redesenhada só quando o seu conteúdo muda; o campo de IP fica
// fora das partes redesenhadas para não perder o que está sendo digitado.

import { escapeHtml, fmtClock } from './dom.js';
import { typeColor, chNum } from './channel-types.js';
import { fmtDb } from '../dsp/units.js';
import { load, save } from '../storage.js';

function setHtml(el, html) {
  if (el._html !== html) {
    el._html = html;
    el.innerHTML = html;
  }
}

const MODE_TEXT = {
  off: 'Nada é enviado para a mesa. O assistente só recomenda.',
  assist: 'Cada recomendação de nível ganha um botão <b>Aplicar</b>. Nada muda na mesa sem o seu clique.',
  auto: 'Além do botão Aplicar, o ISA reduz o ganho <b>sozinho</b> em clipping persistente e microfonia crescendo, dentro dos limites abaixo.',
};

const STATUS_TEXT = {
  aplicando: 'Aplicando…',
  aplicada: 'Aplicada',
  desfeita: 'Desfeita',
  superada: 'Operador ajustou depois',
  interrompida: 'Interrompida',
  falhou: 'Falhou',
};

const valDb = (v, closed) => (closed ? '−∞ dB' : v === null || v === undefined ? '—' : fmtDb(v));

export class MixerView {
  /**
   * @param {HTMLElement} root
   * @param {{client, getChannels:()=>object[], onMapChange:(i:number, mx:number|null)=>void,
   *          onUseNames:()=>number}} opts
   */
  constructor(root, { client, getChannels, onMapChange, onUseNames }) {
    this.root = root;
    this.client = client;
    this.getChannels = getChannels;
    this.onMapChange = onMapChange;
    this.onUseNames = onUseNames;
    this.ui = { chA: 30, chB: 31, confirmUnused: false, ack1: false, ack2: false, msg: {} };

    root.innerHTML = `
      <div class="view-head"><div><h2>Mesa</h2>
        <p class="muted">Controle da Duonn Axios pela rede. Opcional: sem conectar, o ISA continua só recomendando.</p></div></div>

      <div id="mx-sim" class="sim-banner" hidden><b>Simulador</b> Conectado ao SIMULADOR de mesa, não à Axios real. Use só para aprender e testar.</div>

      <section class="settings-block">
        <h3>Conexão de controle</h3>
        <p class="muted">A mesa e este computador precisam estar na mesma rede (cabo ou Wi-Fi). O IP aparece nas configurações de rede da mesa ou no AX Control. O áudio continua vindo pela USB; a rede serve só para comandos.</p>
        <div class="mx-row">
          <label class="field"><span>IP da mesa</span><input id="mx-host" class="input" inputmode="decimal" autocomplete="off" spellcheck="false" placeholder="192.168.0.10"></label>
          <button class="btn primary" data-act="connect">Conectar</button>
          <button class="btn" data-act="disconnect">Desconectar</button>
        </div>
        <div id="mx-conn"></div>
      </section>

      <section class="settings-block">
        <h3>Canais USB → canais da mesa</h3>
        <p class="muted">Diga ao ISA qual canal da mesa corresponde a cada canal que chega pela USB. Sem isso o copiloto não age naquele canal. Confira no roteamento USB da mesa antes de usar o mapeamento padrão.</p>
        <div class="mx-row">
          <button class="btn" data-act="map-default">Mapeamento padrão (USB n → canal n)</button>
          <button class="btn" data-act="use-names">Usar nomes da mesa nas faixas</button>
        </div>
        <div id="mx-map"></div>
      </section>

      <section class="settings-block">
        <h3>Verificação da mesa</h3>
        <div id="mx-verify"></div>
      </section>

      <section class="settings-block">
        <h3>Copiloto</h3>
        <div id="mx-copilot"></div>
      </section>

      <section class="settings-block">
        <h3>Registro de ações</h3>
        <p class="muted">Tudo o que o copiloto fez ou recusou também fica gravado em <code>web/data/copiloto-registro.jsonl</code>.</p>
        <div id="mx-log"></div>
      </section>`;

    this.el = {
      host: root.querySelector('#mx-host'),
      sim: root.querySelector('#mx-sim'),
      conn: root.querySelector('#mx-conn'),
      map: root.querySelector('#mx-map'),
      verify: root.querySelector('#mx-verify'),
      copilot: root.querySelector('#mx-copilot'),
      log: root.querySelector('#mx-log'),
      connect: root.querySelector('[data-act="connect"]'),
      disconnect: root.querySelector('[data-act="disconnect"]'),
      useNames: root.querySelector('[data-act="use-names"]'),
    };
    this.el.host.value = load('isa.mixerHost', '');
    this.el.host.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') this.#act('connect');
    });

    root.addEventListener('click', (e) => {
      const b = e.target.closest('[data-act]');
      if (b && !b.disabled) this.#act(b.dataset.act, b);
    });
    root.addEventListener('change', (e) => {
      const t = e.target;
      if (t.dataset.map !== undefined) {
        this.onMapChange(Number(t.dataset.map), t.value === '' ? null : Number(t.value));
        this.render();
      } else if (t.dataset.ui) {
        this.ui[t.dataset.ui] = t.type === 'checkbox' ? t.checked : Number(t.value);
        this.render();
      }
    });
  }

  async #act(act, btn) {
    const c = this.client;
    const run = async (section, promise) => {
      this.ui.msg[section] = null;
      this.ui.busy = act;
      this.render();
      const r = await promise;
      this.ui.busy = null;
      this.ui.msg[section] = r.ok ? null : r.error;
      this.render();
      return r;
    };
    switch (act) {
      case 'connect': {
        const host = this.el.host.value.trim();
        save('isa.mixerHost', host);
        await run('conn', c.connect(host));
        break;
      }
      case 'disconnect':
        await run('conn', c.disconnect());
        break;
      case 'map-default': {
        const chans = this.getChannels();
        if (!chans.length) return;
        if (!confirm('Ligar cada canal USB ao canal da mesa de mesmo número (USB 1 → canal 1…)? Confira antes o roteamento USB da mesa.')) return;
        chans.forEach((_, i) => this.onMapChange(i, i < 32 ? i : null));
        this.render();
        break;
      }
      case 'use-names': {
        const n = this.onUseNames();
        this.ui.msg.map = n ? null : 'Nenhum canal ligado à mesa tem nome para copiar.';
        this.render();
        break;
      }
      case 'verify-start':
        await run('verify', c.verifyStart(this.ui.chA, this.ui.chB, this.ui.confirmUnused));
        break;
      case 'verify-yes':
        await run('verify', c.verifyAnswer(true));
        break;
      case 'verify-no':
        await run('verify', c.verifyAnswer(false));
        break;
      case 'verify-cancel':
        await run('verify', c.verifyCancel());
        this.ui.confirmUnused = false;
        break;
      case 'verify-forget':
        if (!confirm('Apagar a verificação desta mesa? O copiloto ficará bloqueado até verificar de novo.')) return;
        await run('verify', c.verifyForget());
        break;
      case 'mode': {
        const mode = btn.dataset.mode;
        const r = await run('copilot', c.setMode(mode, mode === 'auto' && this.ui.ack1 && this.ui.ack2));
        if (r.ok && mode !== 'auto') {
          this.ui.ack1 = false;
          this.ui.ack2 = false;
        }
        break;
      }
      case 'undo':
        await run('log', c.undo(btn.dataset.id));
        break;
      default:
        break;
    }
  }

  render() {
    const s = this.client.state;
    const online = this.client.online && s;
    const connected = !!(online && s.connected);
    const busy = !!this.ui.busy;

    this.el.sim.hidden = !(connected && s.simulator);
    this.el.connect.disabled = !online || busy;
    this.el.disconnect.disabled = !connected || busy;
    this.el.host.disabled = !online || busy;
    this.el.useNames.disabled = !connected;

    setHtml(this.el.conn, this.#connHtml(s, online, connected));
    this.#renderMap(s, connected);
    setHtml(this.el.verify, this.#verifyHtml(s, connected));
    setHtml(this.el.copilot, this.#copilotHtml(s, connected));
    setHtml(this.el.log, this.#logHtml(s, connected));
  }

  #msg(section) {
    const m = this.ui.msg[section];
    return m ? `<p class="mx-error">${escapeHtml(m)}</p>` : '';
  }

  #connHtml(s, online, connected) {
    if (!online) {
      return `<p class="mx-status"><span class="led error"></span>O servidor do ISA não está respondendo. Abra o ISA pelo <b>iniciar.bat</b>.</p>`;
    }
    if (this.ui.busy === 'connect') return `<p class="mx-status"><span class="led connecting"></span>Conectando…</p>`;
    if (!connected) {
      // O erro da última tentativa vem do servidor (s.error); não repetir a mesma mensagem.
      const err = this.ui.msg.conn && this.ui.msg.conn !== s.error ? this.#msg('conn') : '';
      return `<p class="mx-status"><span class="led off"></span>Não conectado.${s.error ? ` ${escapeHtml(s.error)}` : ''}</p>${err}`;
    }
    const i = s.info ?? {};
    const map = s.mapCheck;
    const mapHtml = map?.ok
      ? `<p class="mx-ok">Leitura conferida: ganho e fader dos 32 canais têm valores dentro do esperado.</p>`
      : `<div class="mx-error"><b>A leitura não passou na conferência.</b> O copiloto fica bloqueado com esta mesa.
          <ul>${(map?.problems ?? []).map((p) => `<li>${escapeHtml(p)}</li>`).join('')}</ul>
          ${map?.total > (map?.problems?.length ?? 0) ? `<p>…e mais ${map.total - map.problems.length}.</p>` : ''}</div>`;
    return `
      <p class="mx-status"><span class="led live"></span>Conectado a <b>${escapeHtml(s.host)}</b></p>
      <dl class="mx-facts">
        <div><dt>Modelo</dt><dd>${escapeHtml(i.model ?? '—')}</dd></div>
        <div><dt>Nome</dt><dd>${escapeHtml(i.name ?? '—')}</dd></div>
        <div><dt>Firmware</dt><dd>${escapeHtml(i.fw ?? '—')}</dd></div>
      </dl>
      ${mapHtml}${this.#msg('conn')}`;
  }

  /** A tabela é recriada só quando a estrutura muda; os valores, a cada estado. */
  #renderMap(s, connected) {
    const chans = this.getChannels();
    const names = connected ? s.channels.map((c) => c.name ?? '') : [];
    const sig = JSON.stringify([chans.map((c) => [c.name, c.type, c.mixerCh ?? null]), names, connected]);
    if (this.el.map._sig !== sig) {
      this.el.map._sig = sig;
      if (!chans.length) {
        this.el.map.innerHTML = `<p class="muted">Inicie a análise no Monitor para listar os canais que chegam pela USB.</p>`;
      } else {
        const opts = (sel) =>
          `<option value="">— não controlar</option>` +
          Array.from({ length: 32 }, (_, k) => {
            const nm = names[k] ? ` · ${escapeHtml(names[k])}` : '';
            return `<option value="${k}"${sel === k ? ' selected' : ''}>Canal ${chNum(k)}${nm}</option>`;
          }).join('');
        const rows = chans
          .map(
            (c, i) => `<tr>
              <td><span class="scribble-chip" style="--ch:${typeColor(c.type)}"><b>USB ${chNum(i)}</b>${escapeHtml(c.name)}</span></td>
              <td><select class="select" data-map="${i}" aria-label="Canal da mesa para USB ${i + 1}">${opts(c.mixerCh ?? null)}</select></td>
              <td class="num" data-v="g${i}">—</td>
              <td class="num" data-v="f${i}">—</td>
              <td data-v="l${i}"></td>
            </tr>`,
          )
          .join('');
        this.el.map.innerHTML = `${this.#msg('map')}<div class="table-wrap"><table class="mx-table">
          <thead><tr><th>Canal USB (ISA)</th><th>Canal da mesa</th><th>Ganho</th><th>Fader</th><th></th></tr></thead>
          <tbody>${rows}</tbody></table></div>`;
      }
    }
    chans.forEach((c, i) => {
      const m = connected && c.mixerCh !== null && c.mixerCh !== undefined ? s.channels[c.mixerCh] : null;
      const set = (k, t) => {
        const el = this.el.map.querySelector(`[data-v="${k}${i}"]`);
        if (el && el.textContent !== t) el.textContent = t;
      };
      set('g', m ? valDb(m.gainDb) : '—');
      set('f', m ? valDb(m.faderDb, m.faderClosed) : '—');
      set('l', m && m.lockedForMs > 0 ? 'Operador mexeu agora' : '');
    });
  }

  #verifyHtml(s, connected) {
    const intro = `<p class="muted">O protocolo da Axios não é oficial: foi descoberto numa Axios 24 por outra pessoa. Antes de qualquer ajuste, o ISA faz um teste em <b>dois canais sem uso</b>: mexe no fader e no ganho, pergunta se você viu a mudança no lugar certo e devolve o valor original. Feito uma vez por mesa e versão de firmware.</p>`;
    if (!connected) return `${intro}<p class="muted">Conecte a mesa para verificar.</p>`;
    const v = s.verification;
    const w = s.wizard;
    const busy = !!this.ui.busy;
    let body = '';

    if (w && (w.phase === 'running' || w.phase === 'asking')) {
      body = `<div class="wizard">
        <div class="wizard-step">Teste ${w.step} de ${w.steps}</div>
        ${w.phase === 'running'
          ? `<p><span class="led connecting"></span> Aplicando o teste na mesa…</p>`
          : `<p class="wizard-q">${escapeHtml(w.question)}</p>
             <div class="mx-row">
               <button class="btn primary" data-act="verify-yes"${busy ? ' disabled' : ''}>Sim, mudou</button>
               <button class="btn" data-act="verify-no"${busy ? ' disabled' : ''}>Não, nada mudou ou mudou outro controle</button>
               <button class="btn danger-ghost" data-act="verify-cancel"${busy ? ' disabled' : ''}>Cancelar</button>
             </div>`}
      </div>`;
    } else {
      const status = v
        ? `<p class="mx-ok">Verificada em ${new Date(v.at).toLocaleString('pt-BR')}: fader ${v.params.fader ? 'conferido' : 'não conferido'}, ganho ${v.params.gain ? 'conferido' : 'NÃO conferido (bloqueado)'}.</p>`
        : `<p class="mx-warn">Esta mesa ainda não foi verificada. O copiloto fica bloqueado.</p>`;
      const result = w && (w.phase === 'done' || w.phase === 'failed')
        ? `<p class="${w.phase === 'done' ? 'mx-ok' : 'mx-error'}">${escapeHtml(w.message ?? '')}</p>` : '';
      const chOpts = (sel) =>
        Array.from({ length: 32 }, (_, k) => {
          const nm = s.channels[k]?.name ? ` · ${escapeHtml(s.channels[k].name)}` : '';
          return `<option value="${k}"${sel === k ? ' selected' : ''}>Canal ${chNum(k)}${nm}</option>`;
        }).join('');
      const canStart = s.mapCheck?.ok && s.mode === 'off' && !busy;
      body = `${status}${result}
        <div class="mx-row">
          <label class="field"><span>Canal de teste A</span><select class="select" data-ui="chA">${chOpts(this.ui.chA)}</select></label>
          <label class="field"><span>Canal de teste B</span><select class="select" data-ui="chB">${chOpts(this.ui.chB)}</select></label>
        </div>
        <label class="check"><input type="checkbox" data-ui="confirmUnused"${this.ui.confirmUnused ? ' checked' : ''}>
          <span>Os dois canais estão <b>sem nada conectado</b> e fora da mixagem (o teste vai mexer no fader e no ganho deles).</span></label>
        ${s.mode !== 'off' ? `<p class="muted">Desligue o copiloto para verificar de novo.</p>` : ''}
        <div class="mx-row">
          <button class="btn primary" data-act="verify-start"${canStart && this.ui.confirmUnused ? '' : ' disabled'}>${v ? 'Verificar de novo' : 'Iniciar verificação'}</button>
          ${v ? `<button class="btn danger-ghost" data-act="verify-forget"${busy ? ' disabled' : ''}>Apagar verificação</button>` : ''}
        </div>`;
    }
    return intro + body + this.#msg('verify');
  }

  #copilotHtml(s, connected) {
    const mode = s?.mode ?? 'off';
    const busy = !!this.ui.busy;
    const mapped = this.getChannels().some((c) => c.mixerCh !== null && c.mixerCh !== undefined);
    const req = [
      ['Mesa conectada', connected],
      ['Leitura da mesa conferida', connected && s.mapCheck?.ok],
      ['Mesa verificada', connected && !!s.verification],
      ['Pelo menos um canal USB ligado a um canal da mesa', mapped],
    ];
    const reqAuto = [['Análise de áudio rodando', connected && s.heartbeatFresh]];
    const baseOk = req.slice(0, 3).every(([, ok]) => ok);
    const autoOk = baseOk && reqAuto.every(([, ok]) => ok) && this.ui.ack1 && this.ui.ack2;
    const seg = ['off', 'assist', 'auto']
      .map((m) => {
        const label = { off: 'Desligado', assist: 'Assistido', auto: 'Automático' }[m];
        const dis = busy || (m === 'assist' && !baseOk) || (m === 'auto' && mode !== 'auto' && !autoOk);
        return `<button class="seg-btn ${m}${mode === m ? ' on' : ''}" data-act="mode" data-mode="${m}"${dis && mode !== m ? ' disabled' : ''}>${label}</button>`;
      })
      .join('');
    const li = ([t, ok]) => `<li class="${ok ? 'ok' : 'no'}">${t}</li>`;
    const L = s?.limits;
    const limits = L
      ? `<ul class="mx-limits">
          <li>Só <b>reduz</b>; nunca aumenta nada. (Desfazer volta ao valor exato anterior.)</li>
          <li>Só ganho e fader de canais de entrada. Nunca mute, master, envios ou EQ.</li>
          <li>No máximo ${L.maxStepDb} dB por ação e ${L.maxTotalReductionDb} dB por canal na sessão; ${L.minIntervalPerChannelMs / 1000} s entre ajustes no mesmo canal. Depois de agir sozinho num canal, o automático espera ${L.autoRepeatPerChannelMs / 1000} s antes de mexer nele de novo.</li>
          <li>Mudanças em rampa suave, com releitura da mesa para confirmar cada uma.</li>
          <li>Se o operador mexer num canal, o automático fica ${L.operatorLockMs / 1000} s longe dele. Se mexer durante um ajuste, o ajuste para.</li>
          <li>O automático desliga sozinho: com ${L.autoMaxActions} ações em ${L.autoWindowMs / 60000} min, se a análise de áudio parar por ${L.heartbeatTimeoutMs / 1000} s, se a mesa cair ou em qualquer falha.</li>
          <li>Tecla <b>Esc</b> ou botão <b>Parar copiloto</b> desliga tudo na hora.</li>
        </ul>`
      : '';
    const ackHtml =
      mode !== 'auto'
        ? `<div class="mx-acks">
            <p class="muted">Para ligar o automático, confirme:</p>
            <label class="check"><input type="checkbox" data-ui="ack1"${this.ui.ack1 ? ' checked' : ''}><span>Entendo que o automático reduz o <b>ganho</b> sozinho (que afeta PA e retornos) quando há clipping por mais de 2 s ou microfonia crescendo.</span></label>
            <label class="check"><input type="checkbox" data-ui="ack2"${this.ui.ack2 ? ' checked' : ''}><span>Há um operador na mesa, pronto para intervir.</span></label>
          </div>`
        : `<p class="mx-warn">Automático ligado: ${s.autoCount} de ${L?.autoMaxActions} ações automáticas usadas nos últimos ${(L?.autoWindowMs ?? 0) / 60000} min.</p>`;
    return `
      <div class="seg" role="group" aria-label="Modo do copiloto">${seg}</div>
      <p class="mx-mode-text">${MODE_TEXT[mode]}</p>
      ${this.#msg('copilot')}
      <ul class="mx-req">${req.map(li).join('')}${reqAuto.map(li).join('')}</ul>
      ${ackHtml}
      <h4 class="mx-sub">Limites de segurança (fixos)</h4>
      ${limits}`;
  }

  #logHtml(s, connected) {
    const actions = s?.actions ?? [];
    if (!actions.length) return `<p class="muted">Nenhuma ação nesta sessão.</p>${this.#msg('log')}`;
    const rows = actions
      .map((a) => {
        const canUndo = connected && a.status === 'aplicada' && !this.ui.busy;
        return `<tr>
          <td>${fmtClock(a.at)}</td>
          <td>Canal ${chNum(a.ch)}${a.chName ? ` · ${escapeHtml(a.chName)}` : ''}</td>
          <td>${escapeHtml(a.label)}: ${valDb(a.beforeDb)} → ${valDb(a.afterDb)}</td>
          <td>${a.origin === 'auto' ? '<span class="kind heuristic">Automático</span>' : 'Operador'}</td>
          <td>${escapeHtml(a.reason || '—')}</td>
          <td>${STATUS_TEXT[a.status] ?? escapeHtml(a.status)}</td>
          <td>${a.status === 'aplicada' ? `<button class="btn small" data-act="undo" data-id="${escapeHtml(a.id)}"${canUndo ? '' : ' disabled'}>Desfazer</button>` : ''}</td>
        </tr>`;
      })
      .join('');
    return `${this.#msg('log')}<div class="table-wrap"><table class="mx-table">
      <thead><tr><th>Hora</th><th>Canal da mesa</th><th>Alteração</th><th>Origem</th><th>Motivo</th><th>Situação</th><th></th></tr></thead>
      <tbody>${rows}</tbody></table></div>`;
  }
}
