// Painel do assistente: um resumo (contadores) e as anotações de ajuste, uma
// por problema detectado. Tudo aqui vem do motor de regras
// (analysis/rules.js): cada anotação mostra a medição que a gerou.
//
// O painel é redesenhado a cada segundo ("há X s", evidência ao vivo). Para
// não destruir os botões do copiloto no meio de um clique, cada anotação é
// criada uma vez e só as PARTES que mudaram são trocadas.

import { escapeHtml, SEVERITY, timeAgo } from './dom.js';
import { typeColor, chNum } from './channel-types.js';

/** Troca o conteúdo só se mudou (evita recriar botões e perder cliques). */
function setHtml(el, html) {
  if (el._html !== html) {
    el._html = html;
    el.innerHTML = html;
  }
}

export class AssistantView {
  #notes = new Map(); // id do alerta → {el, top, title, ev, act, cop}

  /**
   * @param {HTMLElement} root
   * @param {{onSelect:(ch:number)=>void, copilotHtml?:(alert)=>string, onCopilot?:(el:HTMLElement)=>void}} opts
   */
  constructor(root, { onSelect, copilotHtml, onCopilot }) {
    this.root = root;
    this.copilotHtml = copilotHtml ?? (() => '');
    this.summary = document.createElement('div');
    this.list = document.createElement('div');
    root.replaceChildren(this.summary, this.list);
    root.addEventListener('click', (e) => {
      const cop = e.target.closest('[data-cop]');
      if (cop) {
        e.stopPropagation();
        if (!cop.disabled) onCopilot?.(cop);
        return;
      }
      if (e.target.closest('a, button')) return;
      const note = e.target.closest('[data-ch]');
      if (note && note.dataset.ch !== '') onSelect(Number(note.dataset.ch));
    });
  }

  /**
   * @param {{running:boolean, alerts:object[], configs:object[], states:object[]}} data
   */
  render({ running, alerts, configs, states }) {
    if (!running) {
      setHtml(
        this.summary,
        `<div class="as-state"><span class="led off"></span>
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
    setHtml(this.summary, counters + state);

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
      <div class="n-cop"></div>`;
    const n = {
      el,
      top: el.querySelector('.note-top'),
      title: el.querySelector('h3'),
      ev: el.querySelector('.n-ev'),
      act: el.querySelector('.n-act'),
      cop: el.querySelector('.n-cop'),
    };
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
    setHtml(n.cop, this.copilotHtml(a));
  }
}
