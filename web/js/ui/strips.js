// Faixas de canal (channel strips) com medidor de LED segmentado.
//
// Cada medidor tem duas colunas:
//   - fina e clara: RMS (nível médio, ~300 ms), mais próximo do volume percebido;
//   - larga e colorida: pico, com balística e marca de pico (hold).
//
// Desempenho: os medidores são desenhados em <canvas> dentro de um único laço
// requestAnimationFrame. Atualizar dezenas de elementos HTML 60 vezes por
// segundo travaria a tela; o canvas é feito para esse tipo de desenho.

import { CONFIG } from '../config.js';
import { fmtNum } from '../dsp/units.js';
import { setupCanvas } from './dom.js';
import { typeOptionsHtml, typeColor, chNum } from './channel-types.js';

const W = 58;
// Altura do medidor conforme a janela, para o espectro continuar visível em
// telas baixas (netbook 1024×600 sobra ~480 px úteis no navegador) e no
// celular (onde as faixas ficam acima do espectro). Calculada quando a página abre.
const H = window.innerWidth <= 600 || window.innerHeight < 680 ? 106 : window.innerHeight >= 860 ? 216 : 156;
const PAD = 4;
const SEG = 5; // altura de cada segmento (4 px aceso + 1 px de vão)
const RMS_X = 5;
const RMS_W = 4;
const PK_X = 12;
const PK_W = 13;
const TICK_X = 28;

// Geometria e cores calculadas uma vez só (não a cada quadro).
const N_SEG = Math.floor((H - 2 * PAD) / SEG);
const { minDb: MIN_DB, maxDb: MAX_DB } = CONFIG.meter;
const STEP_DB = (MAX_DB - MIN_DB) / N_SEG;
const ZONES = {
  green: ['#3ecf6e', 'rgba(62,207,110,0.09)'],
  amber: ['#f0b429', 'rgba(240,180,41,0.10)'],
  red: ['#f2484b', 'rgba(242,72,75,0.12)'],
};
const SEGMENTS = Array.from({ length: N_SEG }, (_, k) => {
  const lo = MIN_DB + k * STEP_DB;
  const center = lo + STEP_DB / 2;
  const zone = center >= -6 ? ZONES.red : center >= -18 ? ZONES.amber : ZONES.green;
  return { lo, y: H - PAD - (k + 1) * SEG + 1, on: zone[0], off: zone[1] };
});

const segIndex = (db) => Math.min(N_SEG - 1, Math.floor((db - MIN_DB) / STEP_DB));
const tickY = (db) => H - PAD - ((db - MIN_DB) / (MAX_DB - MIN_DB)) * N_SEG * SEG;

export class StripsView {
  constructor(root, { onSelect, onConfigChange, onClipReset }) {
    this.root = root;
    this.onSelect = onSelect;
    this.onConfigChange = onConfigChange;
    this.onClipReset = onClipReset;
    this.items = [];
  }

  build(configs, selected) {
    this.root.replaceChildren();
    this.items = configs.map((cfg, i) => this.#createStrip(i, cfg));
    this.setSelected(selected);
  }

  #createStrip(i, cfg) {
    const el = document.createElement('div');
    el.className = 'strip';
    el.innerHTML = `
      <div class="scribble">
        <div class="scribble-top"><span class="ch-num">${chNum(i)}</span><span class="strip-led" title="Alerta neste canal"></span></div>
        <input class="ch-name" name="canal-${i + 1}-nome" maxlength="24" spellcheck="false" title="Nome do canal (clique para editar)">
      </div>
      <select class="ch-type" name="canal-${i + 1}-tipo" title="Tipo do canal: define quais análises são feitas">${typeOptionsHtml()}</select>
      <div class="meter-box"><canvas class="meter"></canvas></div>
      <button class="clip-led" type="button" title="Acende quando houve clipping. Clique para apagar.">CLIP</button>
      <div class="readouts">
        <div><span>Pico</span><b class="ro-peak">—</b></div>
        <div><span>RMS</span><b class="ro-rms">—</b></div>
      </div>`;

    const item = {
      el,
      name: el.querySelector('.ch-name'),
      type: el.querySelector('.ch-type'),
      clip: el.querySelector('.clip-led'),
      led: el.querySelector('.strip-led'),
      roPeak: el.querySelector('.ro-peak'),
      roRms: el.querySelector('.ro-rms'),
      display: -Infinity,
      hold: -Infinity,
      holdUntil: 0,
      lastReadout: 0,
    };
    item.name.value = cfg.name;
    item.type.value = cfg.type;
    el.style.setProperty('--ch', typeColor(cfg.type));
    item.g = setupCanvas(el.querySelector('.meter'), W, H);

    el.addEventListener('click', (e) => {
      if (e.target.closest('input, select, button')) return;
      this.onSelect(i);
    });
    item.name.addEventListener('focus', () => this.onSelect(i));
    item.name.addEventListener('keydown', (e) => e.key === 'Enter' && item.name.blur());
    item.name.addEventListener('change', () => this.onConfigChange(i, { name: item.name.value.trim() || `Canal ${i + 1}` }));
    item.type.addEventListener('change', () => this.onConfigChange(i, { type: item.type.value }));
    item.clip.addEventListener('click', () => this.onClipReset(i));

    this.root.append(el);
    return item;
  }

  setName(i, name) {
    const it = this.items[i];
    if (it) it.name.value = name;
  }

  setType(i, type) {
    const it = this.items[i];
    if (!it) return;
    it.el.style.setProperty('--ch', typeColor(type));
    it.type.value = type;
  }

  setSelected(i) {
    this.items.forEach((it, k) => it.el.classList.toggle('selected', k === i));
  }

  /** @param {Map<number,string>} severities severidade mais alta por canal */
  setAlertSeverities(severities) {
    this.items.forEach((it, i) => {
      it.led.className = `strip-led ${severities.get(i) ?? ''}`;
    });
  }

  draw(states, nowMs, dt) {
    const { fallDbPerSec, peakHoldMs } = CONFIG.meter;
    for (let i = 0; i < this.items.length; i++) {
      const it = this.items[i];
      const st = states[i];
      if (!st) continue;

      // Balística: sobe instantaneamente, desce devagar (fácil de ler).
      const pk = st.pendingPeakDb;
      st.pendingPeakDb = -Infinity;
      it.display = Math.max(pk, it.display - fallDbPerSec * dt);
      if (pk >= it.hold) {
        it.hold = pk;
        it.holdUntil = nowMs + peakHoldMs;
      } else if (nowMs > it.holdUntil) {
        it.hold = it.display;
      }

      this.#drawMeter(it, st.rmsDb);
      it.clip.classList.toggle('on', st.clipLatched);
      it.el.classList.toggle('silent', !st.hasSignal);

      // Números mudando 60x/s são ilegíveis; atualizamos ~6x/s.
      // O número de pico acompanha a marca de pico (hold), como nas mesas.
      if (nowMs - it.lastReadout > 160) {
        it.roPeak.textContent = it.hold > MIN_DB ? fmtNum(it.hold) : '—';
        it.roRms.textContent = st.hasSignal ? fmtNum(st.rmsDb) : '—';
        it.lastReadout = nowMs;
      }
    }
  }

  #drawMeter(it, rmsDb) {
    const g = it.g;
    g.clearRect(0, 0, W, H);

    const holdSeg = it.hold > MIN_DB ? segIndex(it.hold) : -1;
    for (let k = 0; k < N_SEG; k++) {
      const s = SEGMENTS[k];
      // Coluna de pico (colorida por zona)
      g.fillStyle = it.display > s.lo || k === holdSeg ? s.on : s.off;
      g.fillRect(PK_X, s.y, PK_W, SEG - 1);
      // Coluna de RMS (neutra)
      g.fillStyle = rmsDb > s.lo ? '#cfd5dc' : 'rgba(255,255,255,0.045)';
      g.fillRect(RMS_X, s.y, RMS_W, SEG - 1);
    }

    // Escala: números sem sinal de menos, como nos medidores de mesa.
    g.fillStyle = '#69707a';
    g.font = '500 9px Bahnschrift, "Segoe UI", sans-serif';
    for (const db of CONFIG.meter.ticks) {
      const y = Math.round(tickY(db));
      g.fillRect(TICK_X, y, 3, 1);
      g.fillText(String(Math.abs(db)), TICK_X + 6, Math.max(8, Math.min(H - 1, y + 3)));
    }
  }
}
