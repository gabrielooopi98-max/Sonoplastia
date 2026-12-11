// Tela "Mesa": conexão SÓ DE LEITURA com a Duonn Axios 32 pela rede, ao lado
// do AX Control.
//   - Conexão: IP da mesa, conectar/desconectar, situação e ajuda;
//   - Conferir a leitura: o operador compara com o AX Control, grupo a grupo;
//   - Revisão dos ajustes: sugestões a partir do que foi lido (só valores conferidos);
//   - Canais da mesa: os 32 canais, com detalhes do canal escolhido;
//   - Canais analisados pelo áudio: qual canal da mesa chega em cada entrada de áudio;
//   - Diagnóstico: o que aconteceu na conexão (para descobrir problemas).

import { escapeHtml, setHtml, fmtClock, SEVERITY } from './dom.js';
import { chNum, typeColor } from './channel-types.js';
import { fmtNum, fmtSignedDb } from '../dsp/units.js';
import { suggestTypeFromName } from '../analysis/profiles.js';
import { PHASE, ipKind, parseAddress } from '../mixer/axios32/connection.js';
import { VERIFY_GROUPS } from '../mixer/axios32/source.js';
import { INPUTS } from '../mixer/axios32/map.js';
import { fmtFader } from '../analysis/mixer-context.js';
import { MesaStrips } from './mesa-strips.js';

const EQ_TYPE = { peak: 'Pico', 'low-shelf': 'Grave (shelf)', 'high-shelf': 'Agudo (shelf)' };
export const LED_BY_PHASE = {
  [PHASE.IDLE]: 'off',
  [PHASE.CONNECTING]: 'connecting',
  [PHASE.IDENTIFYING]: 'connecting',
  [PHASE.LOADING]: 'connecting',
  [PHASE.READY]: 'live',
  [PHASE.WAITING]: 'warn',
  [PHASE.ERROR]: 'error',
};
const CHECK_LABEL = { pendente: 'A conferir', confere: 'Confere', 'nao-confere': 'Não confere' };

const dash = '—';
const onOff = (b) => (b === undefined ? dash : b ? 'lig.' : 'desl.');
// Frequência como a mesa guarda, sem casas inúteis: "80 Hz", "42,5 Hz", "3,15 kHz", "10 kHz".
const hz = (f) => {
  if (f === undefined) return dash;
  if (f < 1000) return `${fmtNum(f, f < 100 && !Number.isInteger(f) ? 1 : 0)} Hz`;
  const digits = !Number.isInteger(f) ? 2 : f % 1000 === 0 ? 0 : f % 100 === 0 ? 1 : 2;
  return `${fmtNum(f / 1000, digits)} kHz`;
};
const pan = (p) => (p === undefined ? dash : p === 0 ? 'C' : p < 0 ? `L${-p}` : `R${p}`);

export class MesaView {
  /**
   * @param {HTMLElement} root
   * @param {object} o
   * @param {import('../mixer/axios32/connection.js').Axios32Connection} o.conn
   * @param {object} o.prefs {address, auto, checks, checkedAt}
   * @param {(prefs:object) => void} o.onPrefs
   * @param {(address:string) => void} o.onConnect
   * @param {() => void} o.onDisconnect
   * @param {() => {index:number, name:string, mesa:number|null}[]} o.getLinks
   * @param {(index:number, mesa:number|null) => void} o.onLink
   * @param {() => object[]} o.getReview
   */
  constructor(root, o) {
    this.root = root;
    this.o = o;
    this.conn = o.conn;
    this.sel = 0;
    this.verifyOpen = null; // null = automático (aberto enquanto houver grupo a conferir)
    this.#build();
    this.update();
  }

  #build() {
    const p = this.o.prefs;
    this.root.innerHTML = `
      <div class="view-head"><div><h2>Mesa</h2><p class="muted">Leitura da Duonn Axios 32 pela rede, ao lado do AX Control. O ISA só lê: nada é alterado na mesa.</p></div></div>

      <section class="settings-block">
        <h3>Conexão</h3>
        <form class="conn-row" data-role="form" autocomplete="off">
          <label class="ip-field"><span>IP da mesa</span><input class="input" name="mesa-ip" data-role="ip" inputmode="decimal" spellcheck="false" placeholder="ex.: 192.168.0.50" maxlength="21"></label>
          <button class="btn primary" type="submit" data-role="connect">Conectar</button>
          <button class="btn" type="button" data-role="disconnect" hidden>Desconectar</button>
        </form>
        <div class="conn-status"><span class="led off" data-role="led"></span><div><b data-role="title"></b><span data-role="detail"></span></div></div>
        <label class="check"><input type="checkbox" name="mesa-auto" data-role="auto"><span>Conectar sozinho quando o ISA abrir</span></label>
        <details class="mesa-help">
          <summary>Onde achar o IP e o que acontece ao conectar</summary>
          <ul>
            <li><b>IP da mesa:</b> na tela de rede da própria mesa (só olhe, não altere nada) ou na lista de aparelhos conectados do roteador. O computador precisa estar na mesma rede (o mesmo roteador ou cabo que o AX Control usa).</li>
            <li><b>Primeira vez:</b> o navegador pergunta se o site pode acessar dispositivos da rede local. Clique em <b>Permitir</b>. Isso fica salvo.</li>
            <li><b>Wi-Fi da própria mesa</b> (IP 172.14.x.x): o navegador bloqueia esse endereço vindo de um site https. Prefira a mesa ligada ao roteador pelo cabo de rede. Outras saídas no Guia.</li>
            <li><b>O que o ISA faz:</b> pede à mesa os nomes e os ajustes dos 32 canais, cerca de 4 vezes por segundo, como mais um aparelho conectado. Ele não envia nenhuma mudança. Se o AX Control ficar lento ou cair com o ISA conectado, clique em Desconectar e copie o Diagnóstico abaixo.</li>
            <li><b>Janela escondida:</b> pode deixar o ISA atrás do AX Control. A leitura continua; ao voltar para o ISA, se a mesa tiver caído, ele tenta conectar na hora.</li>
            <li><b>Dica:</b> peça para o roteador sempre dar o mesmo IP para a mesa (reserva de DHCP). Assim o ISA conecta sozinho todo culto.</li>
          </ul>
        </details>
      </section>

      <section class="settings-block" data-role="verify" hidden></section>
      <section class="settings-block" data-role="review" hidden></section>
      <section class="settings-block" data-role="channels" hidden>
        <h3>Canais da mesa</h3>
        <div class="mesa-console" data-role="console"></div>
        <p class="muted" data-role="stale"></p>
        <div data-role="detail-top"></div>
        <details class="mesa-tablebox">
          <summary>Tabela dos 32 canais</summary>
          <div class="table-wrap mesa-table-wrap"><table class="mesa-table"><thead><tr>
            <th>CH</th><th>Nome</th><th>Mute</th><th>Ganho</th><th>Fader</th><th>+48 V</th><th>HPF</th><th>EQ</th><th>Comp.</th><th>Gate</th>
          </tr></thead><tbody data-role="rows"></tbody></table></div>
        </details>
      </section>
      <section class="settings-block" data-role="links"></section>
      <section class="settings-block">
        <details class="mesa-diag" data-role="diag-box"><summary>Diagnóstico da conexão</summary>
          <pre data-role="diag"></pre>
          <button class="btn small" type="button" data-role="copy">Copiar diagnóstico</button>
        </details>
      </section>`;

    const $ = (r) => this.root.querySelector(`[data-role="${r}"]`);
    this.el = { ip: $('ip'), connect: $('connect'), disconnect: $('disconnect'), led: $('led'), title: $('title'), detail: $('detail'), auto: $('auto'), verify: $('verify'), review: $('review'), channels: $('channels'), stale: $('stale'), detailTop: $('detail-top'), rows: $('rows'), links: $('links'), diag: $('diag'), diagBox: $('diag-box') };
    this.el.ip.value = p.address ?? '';
    this.el.auto.checked = !!p.auto;
    // Fileira de faixas: clicar numa faixa escolhe o canal (os ajustes dele aparecem embaixo).
    this.console = new MesaStrips($('console'), {
      onSelect: (ch) => {
        this.sel = ch;
        this.update();
      },
    });

    $('form').addEventListener('submit', (e) => {
      e.preventDefault();
      const text = this.el.ip.value.trim();
      if (parseAddress(text)) {
        p.address = text;
        this.o.onPrefs(p);
      }
      this.o.onConnect(text);
    });
    this.el.disconnect.addEventListener('click', () => this.o.onDisconnect());
    this.el.auto.addEventListener('change', () => {
      p.auto = this.el.auto.checked;
      this.o.onPrefs(p);
    });
    this.el.diagBox.addEventListener('toggle', () => this.#renderDiag());
    $('copy').addEventListener('click', () => {
      navigator.clipboard?.writeText(this.#diagText()).catch(() => {});
    });
    this.root.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-check]');
      if (btn) {
        p.checks = { ...(p.checks ?? {}), [btn.dataset.check]: btn.dataset.state };
        p.checkedAt = Date.now();
        this.o.onPrefs(p);
        this.update();
        return;
      }
      if (e.target.closest('[data-role="verify-toggle"]')) {
        this.verifyOpen = !this.#verifyIsOpen();
        this.update();
        return;
      }
      const row = e.target.closest('tr[data-ch], article[data-ch]');
      if (row) {
        this.sel = Number(row.dataset.ch);
        this.update();
        if (row.tagName === 'ARTICLE') this.el.detailTop.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      }
    });
    this.root.addEventListener('change', (e) => {
      const t = e.target;
      if (t.matches('[data-role="verify-ch"]')) {
        this.sel = Number(t.value);
        this.update();
      } else if (t.matches('[data-link]')) {
        this.o.onLink(Number(t.dataset.link), t.value === '' ? null : Number(t.value));
      }
    });
  }

  /** Reflete preferências mudadas fora desta tela (ex.: "conectar sozinho" ligado na primeira conexão). */
  syncPrefs() {
    this.el.auto.checked = !!this.o.prefs.auto;
  }

  #verifyIsOpen() {
    if (this.verifyOpen !== null) return this.verifyOpen;
    const checks = this.o.prefs.checks ?? {};
    return VERIFY_GROUPS.some((g) => (checks[g.id] ?? 'pendente') === 'pendente');
  }

  /** Redesenha o que mudou (situação, valores, conferência). */
  update() {
    const s = this.conn.status;
    const st = this.el;
    st.led.className = `led ${LED_BY_PHASE[s.phase] ?? 'off'}`;
    st.title.textContent = s.title;
    st.detail.textContent = s.detail || (s.phase === PHASE.IDLE && !this.o.prefs.address ? 'Digite o IP da mesa e clique em Conectar.' : '');
    const active = s.phase !== PHASE.IDLE && s.phase !== PHASE.ERROR;
    st.connect.hidden = active;
    st.disconnect.hidden = !active;
    st.ip.disabled = active;

    const hasData = this.conn.received.size > 0;
    const ready = this.conn.ready;
    st.verify.hidden = !ready;
    st.review.hidden = !ready;
    st.channels.hidden = !hasData;
    if (ready) {
      this.#renderVerify();
      this.#renderReview();
    }
    if (hasData) this.#renderChannels(ready);
    this.#renderLinks();
    this.#renderDiag();
  }

  // ---------- conferência ----------
  #renderVerify() {
    const checks = this.o.prefs.checks ?? {};
    const open = this.#verifyIsOpen();
    const counts = { confere: 0, 'nao-confere': 0, pendente: 0 };
    for (const g of VERIFY_GROUPS) counts[checks[g.id] ?? 'pendente']++;
    const head = `<h3>Conferir a leitura</h3>`;
    if (!open) {
      const when = this.o.prefs.checkedAt ? ` em ${new Date(this.o.prefs.checkedAt).toLocaleDateString('pt-BR')}` : '';
      setHtml(this.el.verify, `${head}<p class="muted">Leitura conferida${when}: ${counts.confere} de ${VERIFY_GROUPS.length} grupos conferem${counts['nao-confere'] ? `, ${counts['nao-confere']} não confere(m) e não são usados` : ''}.</p>
        <button class="btn small" type="button" data-role="verify-toggle">Ver ou refazer a conferência</button>`);
      return;
    }
    const options = Array.from({ length: INPUTS }, (_, ch) => `<option value="${ch}"${ch === this.sel ? ' selected' : ''}>CH${chNum(ch)}${this.conn.names[ch] ? ` · ${escapeHtml(this.conn.names[ch])}` : ''}</option>`).join('');
    const rows = VERIFY_GROUPS.map((g) => {
      const state = checks[g.id] ?? 'pendente';
      return `<div class="verify-row"><div class="verify-what"><b>${g.label}</b><span>${g.how}</span></div>
        <span class="vstate vs-${state}">${CHECK_LABEL[state]}</span>
        <div class="verify-btns"><button class="btn small" type="button" data-check="${g.id}" data-state="confere">Confere</button><button class="btn small" type="button" data-check="${g.id}" data-state="nao-confere">Não confere</button></div></div>`;
    }).join('');
    setHtml(
      this.el.verify,
      `${head}<p class="muted">Faça uma vez, de preferência fora do culto. Abra o mesmo canal no AX Control e compare com os valores abaixo. Só o que você marcar como <b>Confere</b> passa a mudar as recomendações; o que não confere deixa de ser usado.</p>
      <label class="verify-pick"><span>Canal</span><select class="select" name="mesa-conferir-canal" data-role="verify-ch">${options}</select></label>
      ${this.#detail(this.sel, true)}
      <div class="verify-groups">${rows}</div>
      ${counts.pendente ? '' : '<button class="btn small" type="button" data-role="verify-toggle">Fechar a conferência</button>'}`,
    );
  }

  // ---------- revisão ----------
  #renderReview() {
    const checks = this.o.prefs.checks ?? {};
    const any = VERIFY_GROUPS.some((g) => checks[g.id] === 'confere');
    let body;
    if (!any) {
      body = '<p class="muted">A revisão usa só valores conferidos. Faça a conferência acima para ativá-la.</p>';
    } else {
      const items = this.o.getReview();
      body = items.length
        ? `<div class="review-list">${items
            .map(
              (f) => `<article class="note sev-${f.severity}" data-ch="${f.channel}">
                <div class="note-top"><span class="sev">${SEVERITY[f.severity].label}</span><span class="scribble-chip" style="--ch:${typeColor(f.type)}"><b>${chNum(f.channel)}</b>${escapeHtml(f.name)}</span></div>
                <h3>${escapeHtml(f.title)}</h3>
                <ul class="evidence">${f.evidence.map((e) => `<li>${escapeHtml(e)}</li>`).join('')}</ul>
                <p class="review-act">${escapeHtml(f.action)}</p></article>`,
            )
            .join('')}</div>`
        : '<p class="muted">Nada a apontar nos canais abertos com nome reconhecido.</p>';
    }
    setHtml(this.el.review, `<h3>Revisão dos ajustes</h3>${body}<p class="hint">Heurísticas de mixagem ao vivo, a partir dos ajustes lidos da mesa (sem ouvir o som). Confira no ouvido: o ISA não muda nada na mesa.</p>`);
  }

  // ---------- canais ----------
  #renderChannels(ready) {
    const checks = this.o.prefs.checks ?? {};
    const bad = (g) => checks[g] === 'nao-confere';
    const x = '<span class="val-bad" title="Marcado como &quot;não confere&quot;">×</span>';
    const rows = [];
    for (let ch = 0; ch < INPUTS; ch++) {
      const { name, values: v } = this.conn.channel(ch);
      const type = name ? suggestTypeFromName(name) : null;
      const cell = (group, html) => (bad(group) ? x : html);
      const comp = v['comp.on'] === undefined ? dash : v['comp.on'] ? `${fmtNum(v['comp.threshold'], 0)} · ${fmtNum(v['comp.ratio'], 1)}:1` : '<span class="val-off">desl.</span>';
      const gate = v['gate.on'] === undefined ? dash : v['gate.on'] ? `${fmtNum(v['gate.threshold'], 0)}` : '<span class="val-off">desl.</span>';
      rows.push(`<tr data-ch="${ch}" class="${ch === this.sel ? 'sel' : ''}${v.mute ? ' muted-row' : ''}">
        <td data-label="CH" style="--ch:${typeColor(type)}"><b class="ch-n">${chNum(ch)}</b></td>
        <td data-label="Nome">${cell('nomes', name ? escapeHtml(name) : `<span class="val-off">${dash}</span>`)}</td>
        <td data-label="Mute">${cell('basico', v.mute === undefined ? dash : v.mute ? '<span class="mute-tag">MUTE</span>' : '')}</td>
        <td data-label="Ganho">${cell('basico', v.gain === undefined ? dash : `${v.gain}`)}</td>
        <td data-label="Fader">${cell('basico', v.fader === undefined ? dash : fmtFader(v.fader).replace(' dB', ''))}</td>
        <td data-label="+48 V">${cell('outros', v.phantom ? '48V' : v.phantom === false ? '' : dash)}</td>
        <td data-label="HPF">${cell('hpf', v['hpf.on'] === undefined ? dash : v['hpf.on'] ? hz(v['hpf.freq']) : '<span class="val-off">desl.</span>')}</td>
        <td data-label="EQ">${cell('eq', v['eq.on'] === undefined ? dash : v['eq.on'] ? 'lig.' : '<span class="val-off">desl.</span>')}</td>
        <td data-label="Comp.">${cell('dinamica', comp)}</td>
        <td data-label="Gate">${cell('dinamica', gate)}</td></tr>`);
    }
    setHtml(this.el.rows, rows.join(''));
    this.console.render({ conn: this.conn, checks, sel: this.sel });
    this.el.channels.classList.toggle('stale', !ready);
    // Ainda lendo (primeira leitura ou reconexão) não é o mesmo que "sem conexão".
    const reading = [PHASE.CONNECTING, PHASE.IDENTIFYING, PHASE.LOADING].includes(this.conn.status.phase);
    this.el.stale.textContent = ready
      ? 'Clique numa faixa para ver todos os ajustes do canal. Valores em dB; × = grupo marcado como "não confere".'
      : reading
        ? 'Lendo os canais da mesa… Os valores só entram nas recomendações quando a leitura terminar.'
        : `Sem conexão agora: valores da última leitura (às ${fmtClock(this.conn.lastRx)}). Eles não entram nas recomendações.`;
    setHtml(this.el.detailTop, this.#verifyIsOpen() && ready ? '' : this.#detail(this.sel, false));
  }

  /** Todos os ajustes lidos de um canal. showAll = mostra até o que "não confere" (para conferir de novo). */
  #detail(ch, showAll) {
    const { name, values: v, invalid } = this.conn.channel(ch);
    const checks = this.o.prefs.checks ?? {};
    const item = (label, group, text) => {
      const hide = !showAll && checks[group] === 'nao-confere';
      return `<div><dt>${label}</dt><dd>${hide ? '<span class="val-bad">não confere</span>' : text}</dd></div>`;
    };
    const bands = [1, 2, 3, 4]
      .map((k) => {
        const t = v[`eq.${k}.type`];
        const f = v[`eq.${k}.freq`];
        const g = v[`eq.${k}.gain`];
        const q = v[`eq.${k}.q`];
        if ([t, f, g, q].every((z) => z === undefined)) return `${k}: ${dash}`;
        return `${k}: ${EQ_TYPE[t] ?? dash} · ${hz(f)} · ${g === undefined ? dash : fmtSignedDb(g, 1)}${t === 'peak' && q !== undefined ? ` · Q ${fmtNum(q, 2)}` : ''}`;
      })
      .join('<br>');
    const invalidNote = invalid.length ? `<p class="hint">Fora da faixa esperada (não usados): ${invalid.map(escapeHtml).join(', ')}.</p>` : '';
    return `<div class="ch-detail"><h4>CH${chNum(ch)}${name ? ` · ${escapeHtml(name)}` : ''}</h4>
      <dl class="kv-grid">
        ${item('Mute', 'basico', v.mute === undefined ? dash : v.mute ? '<span class="mute-tag">MUTE</span>' : 'não')}
        ${item('Ganho', 'basico', v.gain === undefined ? dash : `${v.gain} dB`)}
        ${item('Fader', 'basico', v.fader === undefined ? dash : fmtFader(v.fader))}
        ${item('+48 V', 'outros', onOff(v.phantom))}
        ${item('Pan', 'outros', pan(v.pan))}
        ${item('HPF', 'hpf', v['hpf.on'] === undefined ? dash : `${onOff(v['hpf.on'])} · ${hz(v['hpf.freq'])}`)}
        ${item('EQ', 'eq', `${onOff(v['eq.on'])}<br>${bands}`)}
        ${item('Compressor', 'dinamica', v['comp.on'] === undefined ? dash : `${onOff(v['comp.on'])} · limiar ${fmtNum(v['comp.threshold'], 1)} dB · ${fmtNum(v['comp.ratio'], 2)}:1`)}
        ${item('Gate', 'dinamica', v['gate.on'] === undefined ? dash : `${onOff(v['gate.on'])} · limiar ${fmtNum(v['gate.threshold'], 0)} dB`)}
      </dl>${invalidNote}</div>`;
  }

  // ---------- canais analisados pelo áudio ----------
  #renderLinks() {
    const links = this.o.getLinks();
    const names = this.conn.names;
    const body = links.length
      ? `<div class="link-rows">${links
          .map((l) => {
            const opts = [`<option value="">Não ligado</option>`]
              .concat(Array.from({ length: INPUTS }, (_, ch) => `<option value="${ch}"${l.mesa === ch ? ' selected' : ''}>CH${chNum(ch)}${names[ch] ? ` · ${escapeHtml(names[ch])}` : ''}</option>`))
              .join('');
            return `<label class="link-row"><span><b>Entrada ${l.index + 1}</b> ${escapeHtml(l.name)}</span><select class="select" name="entrada-${l.index + 1}-canal-mesa" data-link="${l.index}">${opts}</select></label>`;
          })
          .join('')}</div>`
      : '<p class="muted">Só se houver análise do som: com uma entrada de áudio ativa no Monitor, as entradas aparecem aqui para você ligar cada uma a um canal da mesa. Sem entrada de áudio, nada a fazer nesta parte.</p>';
    setHtml(this.el.links, `<h3>Canais analisados pelo áudio</h3><p class="muted">O cabo de rede leva só os ajustes; o som chega por uma entrada de áudio do computador. Diga qual canal da mesa chega em cada entrada. Assim as anotações do assistente mostram os ajustes desse canal na mesa (ganho, HPF, EQ). Se a entrada recebe uma mistura (um auxiliar, o master ou um microfone na sala), deixe como "Não ligado".</p>${body}`);
  }

  // ---------- diagnóstico ----------
  #diagText() {
    const c = this.conn;
    const s = c.stats;
    const lines = [
      `ISA · diagnóstico da conexão com a mesa (${new Date().toLocaleString('pt-BR')})`,
      `Situação: ${c.status.title}${c.status.detail ? ` · ${c.status.detail}` : ''}`,
      `Endereço: ${c.address ? `${c.address.host}:${c.address.port} (${ipKind(c.address.host)})` : '—'}`,
      `Identificação: ${c.info ? `família 0x${c.info.family.toString(16)}, modelo 0x${c.info.model.toString(16)}, variante 0x${c.info.variant.toString(16)}, nome "${c.info.name}"` : '—'}`,
      `Pedidos enviados: ${s.sent} · quadros recebidos: ${s.frames} · avisos de mudança da mesa: ${s.changed} · pedidos sem resposta: ${s.lost}`,
      `Valores lidos: ${c.received.size} · quadros ignorados: ${Object.entries(s.unknown).map(([k, n]) => `${k}×${n}`).join(', ') || 'nenhum'}`,
      `Relógio da leitura: ${{ worker: 'thread separada (segue com a janela escondida)', pagina: 'da página' }[c.tickSource] ?? '—'}`,
      `Navegador: ${navigator.userAgent}`,
      '',
      ...c.log.map((l) => `${fmtClock(l.at)}  ${l.text}`),
    ];
    return lines.join('\n');
  }

  #renderDiag() {
    if (this.el.diagBox.open) this.el.diag.textContent = this.#diagText();
  }
}
