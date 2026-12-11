// Tela de ajustes: ponto de captura, tela ligada e a lista transparente de
// TODOS os critérios usados nas análises (gerada a partir do config.js).

import { CONFIG } from '../config.js';
import { fmtDb, fmtHz } from '../dsp/units.js';
import { PROFILES } from '../analysis/profiles.js';
import { describeToneRule } from '../analysis/rules.js';
import { mixerCaps } from '../analysis/explain.js';

// Recursos da mesa que mudam o passo a passo das correções.
const MIXER_FEATURES = [
  ['hpf', 'Filtro passa-altas (HPF / low cut) em cada canal'],
  ['peq', 'EQ paramétrico nos canais (ajuste de frequência, ganho e Q)'],
  ['geq', 'EQ gráfico nas saídas (PA e retornos)'],
];

export class SettingsView {
  constructor(root, settings, { onChange, onResetChannels }) {
    this.root = root;
    this.settings = settings;
    const c = CONFIG;
    const feedbackTypes = Object.values(PROFILES)
      .filter((p) => p.feedback)
      .map((p) => p.label.replace(' (aux)', '').toLowerCase())
      .join(', ');
    const criteria = [
      ['Sinal presente', `RMS acima de ${fmtDb(c.signal.presenceDb, 0)}FS. Abaixo disso o canal é tratado como silêncio e não é analisado.`, 'Medição'],
      ['Clipping', `${c.clip.minConsecutive}+ amostras seguidas acima de −0,1 dBFS. Alerta crítico imediato.`, 'Medição'],
      ['Pouca margem', `${c.headroom.minCount}+ momentos com pico acima de ${fmtDb(c.headroom.peakDb, 0)}FS em ${c.headroom.windowSec} s.`, 'Medição'],
      ['Sinal fraco', `Sinal presente em ${c.lowLevel.minPresenceRatio * 100}%+ de ${c.lowLevel.windowSec} s, mas pico máximo abaixo de ${fmtDb(c.lowLevel.maxPeakDb, 0)}FS.`, 'Medição'],
      [`Possível microfonia (${feedbackTypes})`, `Pico estreito ${c.feedback.minProminenceDb}+ dB acima da vizinhança (1/3 de oitava), entre ${fmtHz(c.feedback.fMin)} e ${fmtHz(c.feedback.fMax)}, parado por ${c.feedback.minDurationSec}+ s, sem harmônicos e sem diminuir. Crítico se cresceu ${c.feedback.growthDb}+ dB.`, 'Medição + heurística'],
      ['Zumbido elétrico (voz, violão, guitarra, retorno)', `Picos ${c.hum.minProminenceDb}+ dB acima da vizinhança em pelo menos 2 dos múltiplos de ${c.hum.mainsHz} Hz (60, 120, 180, 240 Hz), sendo um deles ímpar (60 ou 180 Hz), em ${c.hum.minRatio * 100}%+ das análises de ${c.hum.windowSec} s. Analisado também nas pausas (RMS acima de ${fmtDb(c.hum.minRmsDb, 0)}FS).`, 'Medição + heurística'],
      ['Onde está o excesso (correções de EQ)', 'Espectro médio (3 s) em 1/6 de oitava. Frequência = ponto mais forte da região; Q = frequência ÷ largura a −3 dB. Corte = quanto passou do limiar + 2 dB, entre 2 e 6 dB. Reforço entre 2 e 4 dB.', 'Medição + heurística'],
      ['Playback × vozes', `Só com captura pós-fader: RMS médio (3 s) do playback ${c.balance.playbackOverVocalDb}+ dB acima da voz mais alta.`, 'Medição'],
    ];
    const toneRows = Object.values(PROFILES)
      .filter((p) => p.rules.length)
      .flatMap((p) => p.rules.map((r, k) => [k === 0 ? p.label : '', r.label, describeToneRule(r, p)]));

    this.root.innerHTML = `
      <div class="view-head"><div><h2>Ajustes</h2><p class="muted">Salvos neste computador.</p></div></div>

      <section class="settings-block">
        <h3>Ponto de captura do áudio</h3>
        <p class="muted">O som que chega à entrada de áudio do ISA pode sair da mesa antes do EQ e do fader (pré) ou depois do fader (pós). Uma saída auxiliar ou o master costuma ser pós-fader; a USB da mesa depende do roteamento. Isso muda o que o ISA consegue concluir. Só vale para a análise do som: os ajustes lidos pelo cabo de rede não dependem disto.</p>
        <div class="radio-group">
          <label><input type="radio" name="tap" value="pre"><span><b>Pré-fader</b>: mede o que entra no canal (ganho, clipping, timbre do microfone). Não avalia o equilíbrio entre canais.</span></label>
          <label><input type="radio" name="tap" value="pos"><span><b>Pós-fader</b>: também compara o volume do playback com o das vozes.</span></label>
          <label><input type="radio" name="tap" value="naosei"><span><b>Não sei</b>: o ISA trata como pré-fader, por segurança.</span></label>
        </div>
      </section>

      <section class="settings-block">
        <h3>Minha mesa</h3>
        <p class="muted">O passo a passo de cada correção se adapta ao que a sua mesa tem. As fichas da Duonn Axios 32 que encontramos citam DSP, "DEQ", limitadores nos 32 canais e 14 auxiliares, mas não confirmam os recursos abaixo. Abra um canal no AX Control (ou na tela da mesa) e marque o que aparece.</p>
        <div class="mixer-caps">
          ${MIXER_FEATURES.map(([k, label]) => `<label class="cap-row"><span>${label}</span>
            <select class="select" name="mesa-recurso-${k}" data-cap="${k}"><option value="naosei">Não sei</option><option value="sim">Tem</option><option value="nao">Não tem</option></select></label>`).join('')}
        </div>
      </section>

      <section class="settings-block">
        <h3>Durante o culto</h3>
        <label class="check"><input type="checkbox" id="opt-wakelock"><span>Manter a tela do computador ligada enquanto a análise estiver ativa</span></label>
      </section>

      <section class="settings-block">
        <h3>Canais</h3>
        <p class="muted">Nomes e tipos são editados direto nas faixas do Monitor. O tipo define as análises de timbre e se a microfonia é verificada. Ao digitar um nome como "Bumbo", "Violão" ou "Kick", o tipo é escolhido sozinho (se ainda estiver como <b>Outro</b>).</p>
        <button class="btn danger-ghost" id="btn-reset-channels">Restaurar nomes e tipos padrão</button>
      </section>

      <section class="settings-block">
        <h3>Critérios das análises</h3>
        <p class="muted">Tudo o que o assistente afirma vem destas regras. "Heurística" = limiar de partida que ainda será calibrado com gravações desta igreja.</p>
        <div class="table-wrap">
          <table class="criteria-table">
            <thead><tr><th>Análise</th><th>Critério</th><th>Base</th></tr></thead>
            <tbody>${criteria.map(([a, b2, k]) => `<tr><td data-label="Análise">${a}</td><td data-label="Critério">${b2}</td><td data-label="Base"><span class="kind ${k === 'Medição' ? 'measured' : 'heuristic'}">${k}</span></td></tr>`).join('')}</tbody>
          </table>
        </div>
      </section>

      <section class="settings-block">
        <h3>Timbre por tipo de fonte</h3>
        <p class="muted">Cada instrumento é comparado com a sua própria região de referência, usando o nível médio de cada região do espectro (média de 3 s). Todos estes limiares são <span class="kind heuristic">heurísticos</span>: partem de práticas comuns de mixagem ao vivo e serão calibrados com gravações desta igreja.</p>
        <div class="table-wrap">
          <table class="criteria-table">
            <thead><tr><th>Fonte</th><th>Problema</th><th>Critério</th></tr></thead>
            <tbody>${toneRows.map(([p, l, d]) => `<tr${p ? ' class="group-start"' : ''}><td data-label="Fonte">${p}</td><td data-label="Problema">${l}</td><td data-label="Critério">${d}</td></tr>`).join('')}</tbody>
          </table>
        </div>
      </section>`;

    for (const r of this.root.querySelectorAll('input[name="tap"]')) {
      r.checked = r.value === settings.tapPoint;
      r.addEventListener('change', () => {
        settings.tapPoint = r.value;
        settings.tapPointChosen = true; // distingue escolha do operador do padrão "pré"
        onChange(settings);
      });
    }
    const caps = mixerCaps(settings);
    for (const sel of this.root.querySelectorAll('[data-cap]')) {
      sel.value = caps[sel.dataset.cap];
      sel.addEventListener('change', () => {
        settings.mixer = { ...mixerCaps(settings), [sel.dataset.cap]: sel.value };
        onChange(settings);
      });
    }
    const wl = this.root.querySelector('#opt-wakelock');
    wl.checked = !!settings.wakeLock;
    wl.addEventListener('change', () => {
      settings.wakeLock = wl.checked;
      onChange(settings);
    });
    this.root.querySelector('#btn-reset-channels').addEventListener('click', () => {
      if (confirm('Voltar todos os canais para "Canal N" e tipo "Outro"?')) onResetChannels();
    });
  }
}
