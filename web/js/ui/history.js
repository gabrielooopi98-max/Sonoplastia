// Histórico de alertas e sessões, salvo no navegador e exportável.
// Útil para revisar o culto depois: o que aconteceu, quando e com qual medição.
//
// O RESUMO no topo é calculado só a partir dos alertas registrados: o que
// mais se repetiu, frequências de microfonia recorrentes e uma lista do que
// ajustar antes do próximo culto.

import { CONFIG } from '../config.js';
import { load, save } from '../storage.js';
import { escapeHtml, SEVERITY, fmtClock, fmtDuration } from './dom.js';
import { fixLabel } from '../analysis/fixes.js';
import { nearestThirdOctave } from '../dsp/octave.js';
import { fmtEqHz } from '../dsp/units.js';

const SCOPES = { hoje: 'Hoje', '7d': 'Últimos 7 dias', tudo: 'Tudo' };

/** O que deixar pronto antes do próximo culto, por tipo de problema. */
function nextTime(g) {
  const ch = g.channel;
  switch (g.ruleId) {
    case 'clipping':
    case 'headroom':
      return `${ch}: no ensaio, ajuste o ganho com o volume MAIS FORTE (picos entre −12 e −6 dBFS).`;
    case 'nivel-baixo':
      return `${ch}: suba o ganho e baixe o fader (picos perto de −12 dBFS).`;
    case 'zumbido':
      return `${ch}: verifique cabo, DI (ground lift) e tomada antes do culto.`;
    case 'playback-alto':
      return 'Playback: deixe a saída do aparelho fixa e nivele as músicas antes do culto.';
    case 'microfonia':
      return null; // tratado na lista de frequências
    default:
      return g.fix ? `${ch}: ${g.title.replace(/\.$/, '')}. Na mesa: ${fixLabel(g.fix).replace(/^./, (c) => c.toLowerCase())}.` : `${ch}: ${g.title}.`;
  }
}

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
      <section class="report">
        <header class="report-head">
          <h3>Resumo</h3>
          <select class="select" name="historico-periodo" data-act="scope" aria-label="Período do resumo">
            ${Object.entries(SCOPES).map(([v, t]) => `<option value="${v}">${t}</option>`).join('')}
          </select>
          <button class="btn" data-act="copy" title="Copia o resumo em texto, para mandar à equipe">Copiar resumo</button>
        </header>
        <div class="report-body"></div>
      </section>
      <div class="table-wrap">
        <table class="history-table">
          <thead><tr><th>Data / hora</th><th>Duração</th><th>Canal</th><th>Ocorrência</th><th>Evidência</th></tr></thead>
          <tbody></tbody>
        </table>
      </div>`;
    this.tbody = this.root.querySelector('tbody');
    this.reportBody = this.root.querySelector('.report-body');
    this.scope = 'hoje';
    this.root.querySelector('[data-act="scope"]').addEventListener('change', (e) => {
      this.scope = e.target.value;
      this.#renderReport();
    });
    this.root.querySelector('[data-act="copy"]').addEventListener('click', async (e) => {
      const btn = e.currentTarget;
      try {
        await navigator.clipboard.writeText(this.#reportText());
        btn.textContent = 'Copiado';
      } catch {
        btn.textContent = 'Não foi possível copiar';
      }
      setTimeout(() => (btn.textContent = 'Copiar resumo'), 2000);
    });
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
      fix: a.fix ?? null,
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
    it.fix = a.fix ?? null;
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

  /** Agrupa os alertas do período por canal + problema. */
  #summary() {
    const now = Date.now();
    const since =
      this.scope === 'hoje' ? new Date().setHours(0, 0, 0, 0) : this.scope === '7d' ? now - 7 * 864e5 : 0;
    const alerts = this.items.filter((it) => it.kind === 'alerta' && it.startedAt >= since);
    const groups = new Map();
    const feedback = new Map(); // canal → Map(banda do EQ gráfico → vezes)
    for (const it of alerts) {
      const key = `${it.channel}|${it.ruleId}`;
      const g = groups.get(key) ?? { channel: it.channel, ruleId: it.ruleId, title: it.title, severity: it.severity, count: 0, ms: 0, fix: null };
      g.count++;
      g.ms += (it.endedAt ?? now) - it.startedAt;
      if (SEVERITY[it.severity].order < SEVERITY[g.severity].order) g.severity = it.severity;
      g.fix = it.fix ?? g.fix;
      groups.set(key, g);
      if (it.ruleId === 'microfonia' && it.fix?.freq) {
        const m = feedback.get(it.channel) ?? new Map();
        const band = nearestThirdOctave(it.fix.freq);
        m.set(band, (m.get(band) ?? 0) + 1);
        feedback.set(it.channel, m);
      }
    }
    const list = [...groups.values()].sort(
      (a, b) => SEVERITY[a.severity].order - SEVERITY[b.severity].order || b.count - a.count || b.ms - a.ms,
    );
    return { alerts, list, feedback };
  }

  #renderReport() {
    const { alerts, list, feedback } = this.#summary();
    if (!alerts.length) {
      this.reportBody.innerHTML = `<p class="muted">Nenhum alerta em "${SCOPES[this.scope].toLowerCase()}".</p>`;
      return;
    }
    const crit = alerts.filter((a) => a.severity === 'critico').length;
    const channels = new Set(alerts.map((a) => a.channel)).size;
    const fbRows = [...feedback].map(
      ([ch, m]) =>
        `<li><b>${escapeHtml(ch)}</b>: ${[...m]
          .sort((a, b) => b[1] - a[1])
          .map(([f, n]) => `${fmtEqHz(f)} (${n}×)`)
          .join(', ')}</li>`,
    );
    const todo = [...new Set(list.map(nextTime).filter(Boolean))].slice(0, 8);
    this.reportBody.innerHTML = `
      <div class="kpis">
        <div><b>${alerts.length}</b><span>Alertas</span></div>
        <div class="${crit ? 'crit' : ''}"><b>${crit}</b><span>Críticos</span></div>
        <div><b>${channels}</b><span>Canais afetados</span></div>
      </div>
      <div class="report-cols">
        <div>
          <h4>O que mais se repetiu</h4>
          <ol class="rep-list">${list
            .slice(0, 8)
            .map(
              (g) => `<li><span class="sev-chip sev-${g.severity}">${SEVERITY[g.severity].label}</span>
                <b>${escapeHtml(g.channel)}</b> · ${escapeHtml(g.title)}
                <span class="muted">· ${g.count}× · ${fmtDuration(g.ms)}</span></li>`,
            )
            .join('')}</ol>
          ${fbRows.length ? `<h4>Microfonia por frequência (banda do EQ gráfico)</h4><ul class="rep-list">${fbRows.join('')}</ul>
            <p class="hint">Frequências que se repetem são boas candidatas a um corte fixo de 3 dB no EQ gráfico da saída (PA ou retorno).</p>` : ''}
        </div>
        <div>
          <h4>Para o próximo culto</h4>
          ${todo.length ? `<ul class="todo">${todo.map((t) => `<li>${escapeHtml(t)}</li>`).join('')}</ul>` : '<p class="muted">Nada além das frequências de microfonia.</p>'}
        </div>
      </div>`;
  }

  /** Versão em texto, para colar no WhatsApp da equipe. */
  #reportText() {
    const { alerts, list, feedback } = this.#summary();
    if (!alerts.length) return `ISA · Resumo (${SCOPES[this.scope]}): nenhum alerta.`;
    const lines = [`ISA · Resumo (${SCOPES[this.scope]}) · ${new Date().toLocaleDateString('pt-BR')}`, `${alerts.length} alertas, ${alerts.filter((a) => a.severity === 'critico').length} críticos.`, '', 'O que mais se repetiu:'];
    for (const g of list.slice(0, 8)) lines.push(`- ${g.channel}: ${g.title} (${g.count}x, ${fmtDuration(g.ms)})`);
    if (feedback.size) {
      lines.push('', 'Microfonia por frequência:');
      for (const [ch, m] of feedback) lines.push(`- ${ch}: ${[...m].map(([f, n]) => `${fmtEqHz(f)} (${n}x)`).join(', ')}`);
    }
    const todo = [...new Set(list.map(nextTime).filter(Boolean))].slice(0, 8);
    if (todo.length) lines.push('', 'Para o próximo culto:', ...todo.map((t) => `- ${t}`));
    return lines.join('\n');
  }

  render() {
    this.#renderReport();
    if (!this.items.length) {
      this.tbody.innerHTML = `<tr><td colspan="5" class="empty-row">Nenhum registro ainda.</td></tr>`;
      return;
    }
    this.tbody.innerHTML = this.items
      .map((it) => {
        const date = new Date(it.startedAt).toLocaleDateString('pt-BR');
        if (it.kind === 'sessao') {
          return `<tr class="row-session"><td data-label="Data / hora">${date} ${fmtClock(it.startedAt)}</td><td></td><td></td>
            <td colspan="2" data-label="Evento">${escapeHtml(it.title)}</td></tr>`;
        }
        const dur = it.endedAt ? fmtDuration(it.endedAt - it.startedAt) : '<span class="live-tag">ativo</span>';
        return `<tr>
          <td data-label="Data / hora">${date} ${fmtClock(it.startedAt)}</td>
          <td data-label="Duração">${dur}</td>
          <td data-label="Canal">${escapeHtml(it.channel)}</td>
          <td data-label="Ocorrência"><span class="sev-chip sev-${it.severity}">${SEVERITY[it.severity]?.label ?? ''}</span> ${escapeHtml(it.title)}</td>
          <td class="evidence" data-label="Evidência">${it.evidence.map(escapeHtml).join('<br>')}</td>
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
