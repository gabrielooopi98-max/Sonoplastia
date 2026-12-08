// Tela de ajustes: ponto de captura, tela ligada e a lista transparente de
// TODOS os critérios usados nas análises (gerada a partir do config.js).

import { CONFIG } from '../config.js';
import { fmtDb, fmtHz } from '../dsp/units.js';
import { PROFILES } from '../analysis/profiles.js';
import { describeToneRule } from '../analysis/rules.js';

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
      ['Playback × vozes', `Só com captura pós-fader: RMS médio (3 s) do playback ${c.balance.playbackOverVocalDb}+ dB acima da voz mais alta.`, 'Medição'],
    ];
    const toneRows = Object.values(PROFILES)
      .filter((p) => p.rules.length)
      .flatMap((p) => p.rules.map((r, k) => [k === 0 ? p.label : '', r.label, describeToneRule(r, p)]));

    this.root.innerHTML = `
      <div class="view-head"><div><h2>Ajustes</h2><p class="muted">Salvos neste computador.</p></div></div>

      <section class="settings-block">
        <h3>Ponto de captura dos sinais USB</h3>
        <p class="muted">Na mesa digital, o sinal enviado para a USB pode sair antes do EQ e do fader (pré) ou depois do fader (pós). Isso muda o que o ISA consegue concluir.</p>
        <div class="radio-group">
          <label><input type="radio" name="tap" value="pre"><span><b>Pré-fader</b>: mede o que entra no canal (ganho, clipping, timbre do microfone). Não avalia o equilíbrio entre canais.</span></label>
          <label><input type="radio" name="tap" value="pos"><span><b>Pós-fader</b>: também compara o volume do playback com o das vozes.</span></label>
          <label><input type="radio" name="tap" value="naosei"><span><b>Não sei</b>: o ISA trata como pré-fader, por segurança.</span></label>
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
            <tbody>${criteria.map(([a, b2, k]) => `<tr><td>${a}</td><td>${b2}</td><td><span class="kind ${k === 'Medição' ? 'measured' : 'heuristic'}">${k}</span></td></tr>`).join('')}</tbody>
          </table>
        </div>
      </section>

      <section class="settings-block">
        <h3>Timbre por tipo de fonte</h3>
        <p class="muted">Cada instrumento é comparado com a sua própria região de referência, usando o nível médio de cada região do espectro (média de 3 s). Todos estes limiares são <span class="kind heuristic">heurísticos</span>: partem de práticas comuns de mixagem ao vivo e serão calibrados com gravações desta igreja.</p>
        <div class="table-wrap">
          <table class="criteria-table">
            <thead><tr><th>Fonte</th><th>Problema</th><th>Critério</th></tr></thead>
            <tbody>${toneRows.map(([p, l, d]) => `<tr${p ? ' class="group-start"' : ''}><td>${p}</td><td>${l}</td><td>${d}</td></tr>`).join('')}</tbody>
          </table>
        </div>
      </section>`;

    for (const r of this.root.querySelectorAll('input[name="tap"]')) {
      r.checked = r.value === settings.tapPoint;
      r.addEventListener('change', () => {
        settings.tapPoint = r.value;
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
