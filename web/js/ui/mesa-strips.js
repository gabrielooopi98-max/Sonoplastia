// Fileira de canais da tela Mesa: os 32 canais de entrada da Axios 32 como
// faixas de mesa, só com o que foi LIDO pelo cabo de rede (nome, mute, +48 V,
// HPF, EQ, compressor, gate, fader e ganho).
//
// Não há medidor de nível: a mesa não envia os níveis pela rede (os códigos
// deles não foram achados). A tampa do fader mostra onde o fader ESTÁ, não o
// som. Nada aqui é enviado à mesa: clicar numa faixa só escolhe o canal cujos
// ajustes aparecem embaixo.
//
// Bancos: como numa mesa, quando não cabem as 32 faixas lado a lado, elas são
// mostradas em bancos de 16 ou de 8, conforme a largura da tela.

import { escapeHtml, setHtml } from './dom.js';
import { chNum, typeColor } from './channel-types.js';
import { fmtNum } from '../dsp/units.js';
import { suggestTypeFromName } from '../analysis/profiles.js';
import { INPUTS } from '../mixer/axios32/map.js';

// Escala do fader parecida com a das mesas: o 0 dB fica a ~3/4 do curso e o
// trecho perto de −∞ é comprimido. Pares [dB, posição de 0 a 1].
const SCALE = [[-120, 0], [-60, 0.05], [-40, 0.16], [-30, 0.26], [-20, 0.39], [-10, 0.57], [-5, 0.67], [0, 0.77], [5, 0.885], [10, 1]];

/** Posição do fader (0 = embaixo, 1 = em cima) para um valor em dB (−120 = −∞). */
export function faderPos(db) {
  if (!(db > -120)) return 0;
  for (let i = 1; i < SCALE.length; i++) {
    const [d1, p1] = SCALE[i];
    if (db <= d1) {
      const [d0, p0] = SCALE[i - 1];
      return p0 + ((db - d0) / (d1 - d0)) * (p1 - p0);
    }
  }
  return 1;
}

// Marcas da escala ao lado do trilho (a de 0 dB é mais forte). Iguais em todas as faixas: montadas uma vez.
const TICKS_HTML = [10, 0, -10, -20, -40, -120]
  .map((db) => `<i class="mc-tick${db === 0 ? ' zero' : ''}" style="--pos:${faderPos(db).toFixed(3)}"></i>`)
  .join('');

// Largura mínima de cada faixa para caber 32 ou 16 lado a lado; abaixo disso, bancos de 8.
const MIN_W = { 32: 44, 16: 48 };

const dash = '—';

export class MesaStrips {
  /**
   * @param {HTMLElement} root
   * @param {{onSelect:(ch:number)=>void}} o
   */
  constructor(root, { onSelect }) {
    root.innerHTML = `
      <div class="mc-bar">
        <div class="mc-banks" role="group" aria-label="Banco de canais"></div>
        <span class="mc-note">Posição dos faders lida da mesa. Sem medidor de nível: a mesa não envia os níveis pela rede.</span>
      </div>
      <div class="mc-row"></div>`;
    this.banksEl = root.querySelector('.mc-banks');
    this.row = root.querySelector('.mc-row');
    // As 32 faixas são criadas uma vez; depois só o conteúdo que mudou é trocado (setHtml).
    this.strips = Array.from({ length: INPUTS }, (_, ch) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'mc-strip';
      b.dataset.ch = String(ch);
      this.row.append(b);
      return b;
    });
    this.perBank = 16;
    this.bank = 0;
    this.sel = 0;
    this.banksEl.addEventListener('click', (e) => {
      const b = e.target.closest('[data-bank]');
      if (!b) return;
      this.bank = Number(b.dataset.bank);
      this.#layout();
    });
    this.row.addEventListener('click', (e) => {
      const s = e.target.closest('[data-ch]');
      if (s) onSelect(Number(s.dataset.ch));
    });
    new ResizeObserver(() => this.#fit()).observe(this.row);
    this.#layout();
  }

  /** Escolhe 32, 16 ou 8 faixas por banco conforme a largura (escondida = largura 0: não mexe). */
  #fit() {
    const w = this.row.clientWidth;
    if (!w) return;
    const n = w >= INPUTS * MIN_W[32] ? 32 : w >= 16 * MIN_W[16] ? 16 : 8;
    if (n === this.perBank) return;
    this.perBank = n;
    this.bank = Math.floor(this.sel / n); // o canal escolhido continua à vista
    this.#layout();
  }

  #layout() {
    const n = this.perBank;
    const banks = INPUTS / n;
    if (this.bank >= banks) this.bank = 0;
    this.row.style.setProperty('--n', String(n));
    this.strips.forEach((s, ch) => {
      s.hidden = Math.floor(ch / n) !== this.bank;
    });
    setHtml(
      this.banksEl,
      banks === 1
        ? ''
        : Array.from({ length: banks }, (_, b) => `<button type="button" data-bank="${b}" class="${b === this.bank ? 'on' : ''}" aria-pressed="${b === this.bank}">${b * n + 1}–${(b + 1) * n}</button>`).join(''),
    );
  }

  /**
   * @param {object} o
   * @param {import('../mixer/axios32/connection.js').Axios32Connection} o.conn
   * @param {Record<string,string>} o.checks conferência do operador por grupo ("nao-confere" = não usar)
   * @param {number} o.sel canal escolhido
   */
  render({ conn, checks, sel }) {
    if (sel !== this.sel) {
      this.sel = sel;
      const b = Math.floor(sel / this.perBank);
      if (b !== this.bank) {
        this.bank = b; // escolhido na tabela ou na conferência: o banco acompanha
        this.#layout();
      }
    }
    const bad = (g) => checks[g] === 'nao-confere';
    for (let ch = 0; ch < INPUTS; ch++) {
      const { name, values: v } = conn.channel(ch);
      const nameOk = !bad('nomes');
      const type = name && nameOk ? suggestTypeFromName(name) : null;
      const basicOk = !bad('basico');
      const mute = basicOk && v.mute === true;
      const hasFader = basicOk && v.fader !== undefined;
      // Indicador: aceso (ligado), apagado (desligado ou ainda não lido) ou riscado (grupo "não confere").
      const flag = (label, key, group) => {
        if (bad(group)) return `<i class="nc" title="Marcado como &quot;não confere&quot;">${label}</i>`;
        return `<i class="${v[key] ? 'on' : ''}">${label}</i>`;
      };
      const faderTxt = !basicOk ? '×' : v.fader === undefined ? dash : v.fader <= -120 ? '−∞' : fmtNum(v.fader, 1);
      const gainTxt = !basicOk ? '×' : v.gain === undefined ? dash : `${v.gain}`;
      const shownName = !nameOk ? '×' : name ? escapeHtml(name) : dash;

      const s = this.strips[ch];
      s.className = `mc-strip${ch === sel ? ' sel' : ''}${mute ? ' muted' : ''}`;
      const withDb = (t) => (/\d/.test(t) ? `${t} dB` : t); // "−3,0" → "−3,0 dB"; "−∞", "—" e "×" ficam como estão
      s.title = `CH${chNum(ch)}${name && nameOk ? ` · ${name}` : ''} · fader ${withDb(faderTxt)} · ganho ${withDb(gainTxt)}${mute ? ' · MUTE' : ''}`;
      setHtml(
        s,
        `<span class="mc-scribble" style="--ch:${typeColor(type)}"><b>${chNum(ch)}</b><span class="mc-name${name && nameOk ? '' : ' none'}">${shownName}</span></span>
        <span class="mc-mute${mute ? ' on' : ''}">MUTE</span>
        <span class="mc-flags">${flag('48V', 'phantom', 'outros')}${flag('HPF', 'hpf.on', 'hpf')}${flag('EQ', 'eq.on', 'eq')}${flag('COMP', 'comp.on', 'dinamica')}${flag('GATE', 'gate.on', 'dinamica')}</span>
        <span class="mc-fader"><span class="mc-track"></span>${TICKS_HTML}${hasFader ? `<span class="mc-cap" style="--pos:${faderPos(v.fader).toFixed(3)}"></span>` : ''}</span>
        <span class="mc-db">${faderTxt}</span>
        <span class="mc-gain">G ${gainTxt}</span>`,
      );
    }
  }
}
