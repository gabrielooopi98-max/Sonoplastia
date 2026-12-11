// Painel do assistente: um resumo (contadores) e as anotações de ajuste, uma
// por problema detectado. Tudo aqui vem do motor de regras
// (analysis/rules.js): cada anotação mostra a medição que a gerou.
//
// O painel é redesenhado a cada segundo ("há X s", evidência ao vivo). Para
// não recriar tudo (e perder seleção de texto ou cliques), cada anotação é
// criada uma vez e só as PARTES que mudaram são trocadas.

import { escapeHtml, SEVERITY, timeAgo, setHtml } from './dom.js';
import { typeColor, chNum } from './channel-types.js';
import { fixLabel, fixSource } from '../analysis/fixes.js';
import { explainAlert } from '../analysis/explain.js';

export class AssistantView {
  #notes = new Map(); // id do alerta → {el, top, title, ev, act, fix, more}

  /**
   * @param {HTMLElement} root
   * @param {{onSelect:(ch:number)=>void}} opts
   */
  constructor(root, { onSelect }) {
    this.root = root;
    this.summary = document.createElement('div');
    this.list = document.createElement('div');
    root.replaceChildren(this.summary, this.list);
    root.addEventListener('click', (e) => {
      if (e.target.closest('a, button, details')) return; // "Entender e resolver" não troca de canal
      const note = e.target.closest('[data-ch]');
      if (note && note.dataset.ch !== '') onSelect(Number(note.dataset.ch));
    });
  }

  /**
   * @param {{running:boolean, alerts:object[], configs:object[], states:object[]}} data
   */
  render({ running, alerts, configs, states, settings, mesa }) {
    this.settings = settings;
    // Linha da conexão com a mesa (só aparece se o operador configurou a mesa).
    const mesaLine = mesa
      ? `<a href="#" class="as-mesa" data-goto="mesa"><span class="led ${mesa.led}"></span><span>${escapeHtml(mesa.text)}</span></a>`
      : '';
    if (!running) {
      setHtml(
        this.summary,
        `${mesaLine}<div class="as-state"><span class="led off"></span>
          <p>Em espera. O assistente começa a avaliar o som assim que houver uma entrada de áudio ativa. Sem áudio real, nenhuma recomendação é feita.</p>
        </div>`,
      );
      this.#sync([], configs);
      return;
    }

    const count = { critico: 0, atencao: 0, sugestao: 0 };
    for (const a of alerts) count[a.severity]++;
    const withSignal = states.filter((s) => s.hasSignal).length;

    const counters = `
      <div class="as-counters">
        <div class="ctr crit ${count.critico ? 'on' : ''}"><b>${count.critico}</b><span>Crítico</span></div>
        <div class="ctr warn ${count.atencao ? 'on' : ''}"><b>${count.atencao}</b><span>Atenção</span></div>
        <div class="ctr tip ${count.sugestao ? 'on' : ''}"><b>${count.sugestao}</b><span>Sugestão</span></div>
      </div>`;

    let state;
    if (alerts.length) {
      state = `<div class="as-state"><span class="led ${count.critico ? 'crit' : 'warn'}"></span>
        <p>${count.critico ? '<b>Há ajustes urgentes.</b> ' : ''}Clique em uma anotação para ver o canal no espectro.</p></div>`;
    } else if (withSignal) {
      state = `<div class="as-state"><span class="led live"></span>
        <p><b>Som dentro dos critérios.</b> ${withSignal} de ${states.length} canal(is) com sinal, nenhum ajuste necessário agora.</p></div>`;
    } else {
      state = `<div class="as-state"><span class="led off"></span>
        <p>Entrada conectada, mas nenhum canal tem sinal acima de −60 dBFS. Nada a avaliar.</p></div>`;
    }
    setHtml(this.summary, mesaLine + counters + state);

    const sorted = [...alerts].sort(
      (a, b) => SEVERITY[a.severity].order - SEVERITY[b.severity].order || b.startedAt - a.startedAt,
    );
    this.#sync(sorted, configs);
  }

  #sync(alerts, configs) {
    const keep = new Set();
    alerts.forEach((a, idx) => {
      keep.add(a.id);
      let n = this.#notes.get(a.id);
      if (!n) n = this.#create(a.id);
      this.#update(n, a, configs);
      if (this.list.children[idx] !== n.el) this.list.insertBefore(n.el, this.list.children[idx] ?? null);
    });
    for (const [id, n] of this.#notes) {
      if (!keep.has(id)) {
        n.el.remove();
        this.#notes.delete(id);
      }
    }
  }

  #create(id) {
    const el = document.createElement('article');
    el.innerHTML = `
      <div class="note-top"></div>
      <h3></h3>
      <dl>
        <div><dt>Medição</dt><dd class="n-ev"></dd></div>
        <div><dt>Ajuste sugerido</dt><dd class="n-act"></dd></div>
      </dl>
      <p class="fix-line"></p>
      <details class="n-more"><summary>Entender e resolver</summary><div class="n-explain"></div></details>`;
    const n = {
      el,
      top: el.querySelector('.note-top'),
      title: el.querySelector('h3'),
      ev: el.querySelector('.n-ev'),
      act: el.querySelector('.n-act'),
      fix: el.querySelector('.fix-line'),
      more: el.querySelector('.n-explain'),
    };
    el.querySelector('details').addEventListener('toggle', () => this.#fillMore(n));
    this.#notes.set(id, n);
    return n;
  }

  #update(n, a, configs) {
    const isGlobal = a.channel === null || a.channel === undefined;
    const cfg = isGlobal ? null : configs[a.channel];
    n.el.className = `note sev-${a.severity}`;
    n.el.dataset.ch = isGlobal ? '' : String(a.channel);
    const chip = isGlobal
      ? `<span class="scribble-chip">Mixagem geral</span>`
      : `<span class="scribble-chip" style="--ch:${typeColor(cfg?.type)}"><b>${chNum(a.channel)}</b>${escapeHtml(cfg?.name ?? '')}</span>`;
    setHtml(n.top, `<span class="sev">${SEVERITY[a.severity].label}</span>${chip}<span class="note-time">${timeAgo(a.startedAt)}</span>`);
    setHtml(n.title, escapeHtml(a.title));
    setHtml(n.ev, `<ul class="evidence">${a.evidence.map((e) => `<li>${escapeHtml(e)}</li>`).join('')}</ul>`);
    setHtml(n.act, `${escapeHtml(a.action)}${a.note ? `<p class="caveat">${escapeHtml(a.note)}</p>` : ''}`);
    // Correção concreta (frequência, quantidade, Q) e de onde ela veio.
    setHtml(n.fix, a.fix ? `<span class="fix-tag">Na mesa</span><span>${escapeHtml(fixLabel(a.fix))}</span><em>${escapeHtml(fixSource(a.fix))}</em>` : '');
    n.alert = a;
    n.chName = isGlobal ? 'Mixagem geral' : cfg?.name;
    this.#fillMore(n);
  }

  /** "Entender e resolver": só é montado quando está aberto (economiza processamento). */
  #fillMore(n) {
    if (!n.more.parentElement.open || !n.alert) return;
    const x = explainAlert(n.alert, { channelName: n.chName, settings: this.settings });
    setHtml(
      n.more,
      `${x.why ? `<h4>Por que acontece</h4><p>${escapeHtml(x.why)}</p>` : ''}
      ${x.ear ? `<h4>Como confirmar no ouvido</h4><p>${escapeHtml(x.ear)}</p>` : ''}
      ${x.steps.length ? `<h4>Passo a passo na mesa</h4><ol>${x.steps.map((st) => `<li>${st}</li>`).join('')}</ol>` : ''}`,
    );
  }
}
