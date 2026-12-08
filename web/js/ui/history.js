// Histórico de alertas e sessões, salvo no navegador e exportável.
// Útil para revisar o culto depois: o que aconteceu, quando e com qual medição.

import { CONFIG } from '../config.js';
import { load, save } from '../storage.js';
import { escapeHtml, SEVERITY, fmtClock, fmtDuration } from './dom.js';

const KEY = 'isa.history';

export class HistoryView {
  constructor(root, { onChange } = {}) {
    this.root = root;
    this.onChange = onChange;
    this.items = load(KEY, []);
    this.root.innerHTML = `
      <div class="view-head">
        <div>
          <h2>Histórico</h2>
          <p class="muted">Alertas e sessões salvos neste computador. Exporte depois do culto para revisar com a equipe.</p>
        </div>
        <div class="actions">
          <button class="btn" data-act="csv">Exportar CSV</button>
          <button class="btn" data-act="json">Exportar JSON</button>
          <button class="btn danger-ghost" data-act="clear">Limpar</button>
        </div>
      </div>
      <div class="table-wrap">
        <table class="history-table">
          <thead><tr><th>Data / hora</th><th>Duração</th><th>Canal</th><th>Ocorrência</th><th>Evidência</th></tr></thead>
          <tbody></tbody>
        </table>
      </div>`;
    this.tbody = this.root.querySelector('tbody');
    this.root.querySelector('.actions').addEventListener('click', (e) => {
      const act = e.target.closest('[data-act]')?.dataset.act;
      if (act === 'csv') this.#exportCsv();
      if (act === 'json') this.#download('isa-historico.json', 'application/json', JSON.stringify(this.items, null, 2));
      if (act === 'clear' && confirm('Apagar todo o histórico deste computador?')) {
        this.items = [];
        this.#persist();
      }
    });
    this.render();
  }

  addAlert(a, channelName) {
    this.items.unshift({
      kind: 'alerta',
      id: a.id,
      startedAt: a.startedAt,
      endedAt: null,
      channel: channelName,
      ruleId: a.ruleId,
      severity: a.severity,
      title: a.title,
      evidence: [...a.evidence],
    });
    this.#persist();
  }

  closeAlert(a) {
    const it = this.items.find((x) => x.id === a.id);
    if (!it) return;
    it.endedAt = a.endedAt;
    it.title = a.title;
    it.severity = a.severity;
    it.evidence = [...a.evidence];
    this.#persist();
  }

  addEvent(text) {
    this.items.unshift({ kind: 'sessao', id: `s-${Date.now()}`, startedAt: Date.now(), title: text });
    this.#persist();
  }

  #persist() {
    if (this.items.length > CONFIG.historyMaxItems) this.items.length = CONFIG.historyMaxItems;
    save(KEY, this.items);
    this.render();
    this.onChange?.();
  }

  render() {
    if (!this.items.length) {
      this.tbody.innerHTML = `<tr><td colspan="5" class="empty-row">Nenhum registro ainda.</td></tr>`;
      return;
    }
    this.tbody.innerHTML = this.items
      .map((it) => {
        const date = new Date(it.startedAt).toLocaleDateString('pt-BR');
        if (it.kind === 'sessao') {
          return `<tr class="row-session"><td>${date} ${fmtClock(it.startedAt)}</td><td></td><td></td>
            <td colspan="2">${escapeHtml(it.title)}</td></tr>`;
        }
        const dur = it.endedAt ? fmtDuration(it.endedAt - it.startedAt) : '<span class="live-tag">ativo</span>';
        return `<tr>
          <td>${date} ${fmtClock(it.startedAt)}</td>
          <td>${dur}</td>
          <td>${escapeHtml(it.channel)}</td>
          <td><span class="sev-chip sev-${it.severity}">${SEVERITY[it.severity]?.label ?? ''}</span> ${escapeHtml(it.title)}</td>
          <td class="evidence">${it.evidence.map(escapeHtml).join('<br>')}</td>
        </tr>`;
      })
      .join('');
  }

  #exportCsv() {
    // Ponto e vírgula + BOM: o Excel em português abre direto, com acentos.
    const esc = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
    const rows = [['Início', 'Fim', 'Tipo', 'Canal', 'Severidade', 'Ocorrência', 'Evidência']];
    for (const it of [...this.items].reverse()) {
      rows.push([
        new Date(it.startedAt).toLocaleString('pt-BR'),
        it.endedAt ? new Date(it.endedAt).toLocaleString('pt-BR') : '',
        it.kind,
        it.channel ?? '',
        SEVERITY[it.severity]?.label ?? '',
        it.title,
        (it.evidence ?? []).join(' | '),
      ]);
    }
    this.#download('isa-historico.csv', 'text/csv;charset=utf-8', '﻿' + rows.map((r) => r.map(esc).join(';')).join('\r\n'));
  }

  #download(name, type, content) {
    const url = URL.createObjectURL(new Blob([content], { type }));
    const a = Object.assign(document.createElement('a'), { href: url, download: name });
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
}
