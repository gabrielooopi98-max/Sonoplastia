// Tela de Diagnóstico: o operador escolhe o que está OUVINDO e o ISA mostra
// o que está medindo agora sobre isso, as causas comuns e o passo a passo.
//
// O bloco "Agora no ISA" usa só alertas reais e ativos. Sem análise rodando,
// ele diz isso, em vez de supor qualquer coisa.

import { SYMPTOMS } from '../analysis/symptoms.js';
import { mixerCaps } from '../analysis/explain.js';
import { fixLabel } from '../analysis/fixes.js';
import { escapeHtml, SEVERITY, setHtml } from './dom.js';
import { typeColor, chNum } from './channel-types.js';

export class DiagnoseView {
  /** @param {{onSelectChannel:(ch:number)=>void}} opts */
  constructor(root, { onSelectChannel }) {
    this.selected = null;
    this.last = { running: false, alerts: [], configs: [], channels: 0, settings: {} };
    root.innerHTML = `
      <div class="view-head"><div><h2>Diagnóstico</h2>
        <p class="muted">Escolha o que você está ouvindo. O ISA mostra o que está medindo agora, as causas mais comuns e o passo a passo na mesa.</p></div></div>
      <div class="sym-grid"></div>
      <section class="sym-detail" hidden aria-live="polite"></section>`;
    this.grid = root.querySelector('.sym-grid');
    this.detail = root.querySelector('.sym-detail');
    this.grid.addEventListener('click', (e) => {
      const b = e.target.closest('[data-sym]');
      if (!b) return;
      this.selected = this.selected === b.dataset.sym ? null : b.dataset.sym;
      this.#render();
      if (this.selected) this.detail.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    });
    this.detail.addEventListener('click', (e) => {
      const ch = e.target.closest('[data-ch]');
      if (ch) onSelectChannel(Number(ch.dataset.ch));
    });
    this.#render();
  }

  /** Chamado a cada segundo e sempre que os alertas mudam. */
  update(data) {
    this.last = data;
    this.#render();
  }

  #matches(sym) {
    return this.last.alerts.filter((a) => sym.rules.includes(a.ruleId));
  }

  #render() {
    setHtml(
      this.grid,
      SYMPTOMS.map((s) => {
        const m = this.#matches(s);
        const worst = m.reduce((w, a) => (!w || SEVERITY[a.severity].order < SEVERITY[w].order ? a.severity : w), null);
        const live = m.length ? `<span class="sym-live sev-${worst}">${m.length} agora</span>` : '';
        return `<button class="sym-card${this.selected === s.id ? ' on' : ''}" data-sym="${s.id}" aria-expanded="${this.selected === s.id}">
          <span class="sym-title">${escapeHtml(s.title)}${live}</span>
          <span class="sym-hear">${escapeHtml(s.hear)}</span></button>`;
      }).join(''),
    );

    const sym = SYMPTOMS.find((s) => s.id === this.selected);
    this.detail.hidden = !sym;
    if (!sym) return;
    const caps = mixerCaps(this.last.settings);
    const unknown = Object.values(caps).includes('naosei');
    const li = (arr) => arr.map((x) => `<li>${x}</li>`).join('');
    setHtml(
      this.detail,
      `<header class="sym-head"><h3>${escapeHtml(sym.title)}</h3><p class="muted">${escapeHtml(sym.hear)}</p></header>
      <div class="sym-cols">
        <div>
          <h4>Agora no ISA</h4>${this.#liveHtml(sym)}
          <h4>Faça agora</h4><p class="sym-first">${escapeHtml(sym.first)}</p>
          <h4>Causas mais comuns</h4><ol class="sym-list">${li(sym.causes.map(escapeHtml))}</ol>
        </div>
        <div>
          <h4>Passo a passo na mesa</h4><ol class="sym-list steps-list">${li(sym.steps(caps))}</ol>
          ${unknown ? '<p class="hint">Alguns passos mostram uma alternativa porque a mesa está como "não sei" em <a href="#" data-goto="settings">Ajustes → Minha mesa</a>.</p>' : ''}
          <h4>O que o ISA não vê</h4><p class="muted">${escapeHtml(sym.blind)}</p>
        </div>
      </div>`,
    );
  }

  #liveHtml(sym) {
    const { running, configs, channels } = this.last;
    if (!running) {
      return '<p class="muted">A análise do som está parada. Ela precisa de uma entrada de áudio no computador (o cabo de rede leva só os ajustes da mesa, não o som). Veja <a href="#" data-goto="guide">Guia → Analisar o som</a>.</p>';
    }
    if (!sym.rules.length) return '<p class="muted">O ISA não mede este problema diretamente.</p>';
    const m = this.#matches(sym);
    if (!m.length) {
      return `<p class="sym-ok">Nos ${channels} canal(is) que chegam pela entrada de áudio, o ISA não está medindo este problema agora.</p>`;
    }
    return `<ul class="sym-alerts">${m
      .map((a) => {
        const isCh = a.channel !== null && a.channel !== undefined;
        const cfg = isCh ? configs[a.channel] : null;
        const chip = isCh
          ? `<span class="scribble-chip" style="--ch:${typeColor(cfg?.type)}"><b>${chNum(a.channel)}</b>${escapeHtml(cfg?.name ?? '')}</span>`
          : '<span class="scribble-chip">Mixagem geral</span>';
        const fix = a.fix ? `<span class="sym-fix">${escapeHtml(fixLabel(a.fix))}</span>` : '';
        const go = isCh ? `<button class="btn small" data-ch="${a.channel}">Ver no Monitor</button>` : '';
        return `<li><span class="sev sev-${a.severity}">${SEVERITY[a.severity].label}</span>${chip}<span class="sym-a-title">${escapeHtml(a.title)}</span>${fix}${go}</li>`;
      })
      .join('')}</ul>`;
  }
}
