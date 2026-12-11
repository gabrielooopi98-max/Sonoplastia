// Analisador de espectro (RTA) do canal selecionado.
//
// Eixo X logarítmico (como o ouvido percebe: cada oitava ocupa o mesmo
// espaço). Eixo Y em dB RELATIVOS do analisador, não em dBFS: a FFT espalha
// a energia entre as faixas, então o valor absoluto depende do tamanho da FFT
// e da janela. Para comparar regiões do espectro, isso não importa.

import { fmtHz } from '../dsp/units.js';

const F_MIN = 20;
const F_MAX = 20000;
const DB_MIN = -130;
const DB_MAX = -10;
const PAD = { l: 40, r: 14, t: 24, b: 24 };
const FREQ_GRID = [31.5, 63, 125, 250, 500, 1000, 2000, 4000, 8000, 16000];
const LABEL_FONT = '500 10px Bahnschrift, "Segoe UI", sans-serif';
const CAPS_FONT = '600 9.5px Bahnschrift, "Segoe UI", sans-serif';

export class SpectrumView {
  constructor(canvas) {
    this.canvas = canvas;
    this.g = canvas.getContext('2d');
    this.smooth = null;
    this.w = 0;
    this.h = 0;
    new ResizeObserver(() => this.#resize()).observe(canvas.parentElement);
    this.#resize();
  }

  #resize() {
    const r = this.canvas.parentElement.getBoundingClientRect();
    const dpr = window.devicePixelRatio || 1;
    this.w = Math.max(200, r.width);
    this.h = Math.max(120, r.height);
    this.canvas.width = Math.round(this.w * dpr);
    this.canvas.height = Math.round(this.h * dpr);
    this.canvas.style.width = `${this.w}px`;
    this.canvas.style.height = `${this.h}px`;
    this.g.setTransform(dpr, 0, 0, dpr, 0, 0);
  }

  #x(f) {
    return PAD.l + (Math.log10(f / F_MIN) / Math.log10(F_MAX / F_MIN)) * (this.w - PAD.l - PAD.r);
  }

  #freqAt(x) {
    return F_MIN * (F_MAX / F_MIN) ** ((x - PAD.l) / (this.w - PAD.l - PAD.r));
  }

  #y(db) {
    const f = (Math.min(DB_MAX, Math.max(DB_MIN, db)) - DB_MIN) / (DB_MAX - DB_MIN);
    return this.h - PAD.b - f * (this.h - PAD.t - PAD.b);
  }

  /** @param {{name:string, range:[number,number]}[]} bands regiões do perfil do canal */
  #drawGrid(bands) {
    const g = this.g;
    const top = PAD.t;
    const bottom = this.h - PAD.b;
    g.clearRect(0, 0, this.w, this.h);

    // Grade de dB e de frequência
    g.lineWidth = 1;
    g.strokeStyle = '#191c20';
    g.fillStyle = '#5d646d';
    g.font = LABEL_FONT;
    for (let db = DB_MAX; db >= DB_MIN; db -= 20) {
      const y = Math.round(this.#y(db)) + 0.5;
      g.beginPath();
      g.moveTo(PAD.l, y);
      g.lineTo(this.w - PAD.r, y);
      g.stroke();
      g.fillText(String(db).replace('-', '−'), 6, y + 3);
    }
    // Em telas estreitas, rótulos que encostariam no anterior são pulados
    // (a linha da grade continua lá).
    let lastRight = -Infinity;
    for (const f of FREQ_GRID) {
      const x = Math.round(this.#x(f)) + 0.5;
      g.beginPath();
      g.moveTo(x, top);
      g.lineTo(x, bottom);
      g.stroke();
      const label = f >= 1000 ? `${f / 1000}k` : String(f);
      const lw = g.measureText(label).width;
      const lx = x - lw / 2;
      if (lx < lastRight + 6 || lx + lw > this.w) continue;
      g.fillText(label, lx, this.h - 8);
      lastRight = lx + lw;
    }

    // Moldura da área de medição e unidades dos eixos (no canto, fora das escalas).
    g.strokeStyle = '#22262b';
    g.strokeRect(PAD.l + 0.5, top + 0.5, this.w - PAD.l - PAD.r - 1, bottom - top - 1);
    g.fillStyle = '#454b53';
    g.font = CAPS_FONT;
    g.fillText('dB', 6, top - 9);
    g.fillText('Hz', 6, this.h - 8);

    // Regiões analisadas para este tipo de fonte (as mesmas das regras):
    // faixa levemente destacada, bordas tracejadas e nome no topo.
    g.font = CAPS_FONT;
    for (const { name, range } of bands) {
      const x0 = Math.round(this.#x(range[0])) + 0.5;
      const x1 = Math.round(this.#x(range[1])) + 0.5;
      g.fillStyle = 'rgba(255,255,255,0.018)';
      g.fillRect(x0, top, x1 - x0, bottom - top);
      g.strokeStyle = '#2a2e34';
      g.setLineDash([2, 4]);
      for (const x of [x0, x1]) {
        g.beginPath();
        g.moveTo(x, top);
        g.lineTo(x, bottom);
        g.stroke();
      }
      g.setLineDash([]);
      // Nome da região; se não couber, abrevia ("MÉDIO-GRAVE" → "M-GRAVE"); se nem assim, omite.
      const full = name.toUpperCase();
      const label = [full, full.replace('MÉDIO-', 'M-')].find((l) => g.measureText(l).width <= x1 - x0 - 4);
      if (!label) continue;
      g.fillStyle = '#5d646d';
      g.fillText(label, (x0 + x1) / 2 - g.measureText(label).width / 2, top - 9);
    }
  }

  /**
   * @param {Float32Array|null} db espectro em dB, ou null quando não há sinal
   * @param {number} binHz
   * @param {{freq:number}[]} suspects frequências suspeitas de microfonia
   * @param {string} emptyMessage texto exibido quando não há dados
   * @param {string} color cor do traço (a mesma do tipo do canal)
   * @param {{name:string, range:[number,number]}[]} bands regiões do perfil
   * @param {{freq:number, label:string}[]} markers correções sugeridas (EQ, filtros, zumbido)
   */
  draw(db, binHz, suspects, emptyMessage, color = '#cfd5dc', bands = [], markers = []) {
    this.#drawGrid(bands);
    const g = this.g;

    if (!db) {
      this.smooth = null;
      g.fillStyle = '#5d646d';
      g.font = '600 12px Bahnschrift, "Segoe UI", sans-serif';
      const text = emptyMessage.toUpperCase();
      const tw = g.measureText(text).width;
      g.fillText(text, (this.w - tw) / 2, this.h / 2);
      return;
    }

    // Suavização só para a VISUALIZAÇÃO (sobe rápido, desce devagar).
    // As análises usam o espectro cru.
    if (!this.smooth || this.smooth.length !== db.length) this.smooth = Float32Array.from(db);
    const s = this.smooth;
    for (let k = 0; k < db.length; k++) {
      const v = Number.isFinite(db[k]) ? db[k] : DB_MIN;
      s[k] = v > s[k] ? 0.6 * v + 0.4 * s[k] : 0.85 * s[k] + 0.15 * v;
    }

    // Um ponto por pixel: em agudos, vários bins caem no mesmo pixel e
    // usamos o maior deles (para não esconder picos estreitos).
    const x0 = Math.ceil(this.#x(F_MIN));
    const x1 = Math.floor(this.#x(F_MAX));
    const bottom = this.h - PAD.b;
    g.beginPath();
    for (let x = x0; x <= x1; x++) {
      const k0 = Math.max(1, Math.floor(this.#freqAt(x) / binHz));
      const k1 = Math.min(s.length - 1, Math.max(k0, Math.floor(this.#freqAt(x + 1) / binHz)));
      let v = -Infinity;
      for (let k = k0; k <= k1; k++) if (s[k] > v) v = s[k];
      const y = this.#y(v);
      if (x === x0) g.moveTo(x, y);
      else g.lineTo(x, y);
    }
    g.strokeStyle = color;
    g.lineWidth = 1.4;
    g.lineJoin = 'round';
    g.stroke();
    g.lineTo(x1, bottom);
    g.lineTo(x0, bottom);
    g.closePath();
    g.globalAlpha = 0.1;
    g.fillStyle = color;
    g.fill();
    g.globalAlpha = 1;

    // Correções sugeridas: linha tracejada âmbar com o rótulo embaixo.
    g.font = '600 10.5px Bahnschrift, "Segoe UI", sans-serif';
    markers.forEach((m, i) => {
      const x = Math.round(this.#x(m.freq)) + 0.5;
      g.strokeStyle = '#f0b429';
      g.lineWidth = 1;
      g.setLineDash([4, 3]);
      g.beginPath();
      g.moveTo(x, PAD.t);
      g.lineTo(x, bottom);
      g.stroke();
      g.setLineDash([]);
      const tw = g.measureText(m.label).width;
      const lx = Math.max(PAD.l + 2, Math.min(this.w - PAD.r - tw - 10, x - (tw + 10) / 2));
      const ly = bottom - 20 - (i % 3) * 19;
      g.fillStyle = '#2a2108';
      g.fillRect(lx, ly, tw + 10, 16);
      g.fillStyle = '#f0b429';
      g.fillText(m.label, lx + 5, ly + 12);
    });

    // Frequências suspeitas de microfonia
    for (const sp of suspects) {
      const x = Math.round(this.#x(sp.freq)) + 0.5;
      g.strokeStyle = '#f2484b';
      g.lineWidth = 1;
      g.beginPath();
      g.moveTo(x, PAD.t);
      g.lineTo(x, bottom);
      g.stroke();
      const label = fmtHz(sp.freq);
      g.font = '600 11px Bahnschrift, "Segoe UI", sans-serif';
      const tw = g.measureText(label).width;
      const lx = Math.min(this.w - PAD.r - tw - 10, x + 5);
      g.fillStyle = '#f2484b';
      g.fillRect(lx, PAD.t + 2, tw + 10, 17);
      g.fillStyle = '#fff';
      g.fillText(label, lx + 5, PAD.t + 14);
    }
  }
}
