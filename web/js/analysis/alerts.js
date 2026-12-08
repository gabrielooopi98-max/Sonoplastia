// Gerenciador de alertas com histerese.
//
// Sem histerese, um sinal que fica na fronteira de um limiar faria o alerta
// aparecer e sumir várias vezes por segundo, o que é inútil e cansativo
// durante um culto. Aqui:
//   - o achado precisa persistir por `onDelayMs` para virar alerta;
//   - o alerta só é encerrado depois de `offDelayMs` sem o achado.
//
// `alert.present` diz se o problema está acontecendo AGORA (true) ou se o
// alerta só continua aberto pela histerese (false). O copiloto automático
// só age quando é true.

export class AlertManager {
  #entries = new Map();
  #seq = 0;

  constructor({ onRaise, onClear } = {}) {
    this.onRaise = onRaise;
    this.onClear = onClear;
  }

  /**
   * @param {string} key identificador único (regra + canal)
   * @param {object|null} finding achado da regra, ou null se está tudo certo
   * @param {number} nowMs relógio usado para a histerese
   * @param {{onDelayMs?: number, offDelayMs?: number}} timing
   * @param {object} meta dados fixos do alerta (regra, canal)
   */
  evaluate(key, finding, nowMs, { onDelayMs = 0, offDelayMs = 0 } = {}, meta = {}) {
    let e = this.#entries.get(key);
    if (!e) {
      e = { pendingSince: null, clearSince: null, alert: null };
      this.#entries.set(key, e);
    }
    e.timing = { onDelayMs, offDelayMs };

    if (finding) {
      e.clearSince = null;
      if (e.alert) {
        Object.assign(e.alert, finding); // atualiza evidência e severidade
        e.alert.present = true;
        return e.alert;
      }
      if (e.pendingSince === null) e.pendingSince = nowMs;
      if (nowMs - e.pendingSince >= onDelayMs) {
        e.alert = {
          id: `${Date.now()}-${++this.#seq}`,
          key,
          ...meta,
          ...finding,
          startedAt: Date.now(),
          endedAt: null,
          active: true,
          present: true,
        };
        this.onRaise?.(e.alert);
      }
    } else {
      e.pendingSince = null;
      if (e.alert) {
        e.alert.present = false;
        if (e.clearSince === null) e.clearSince = nowMs;
        if (nowMs - e.clearSince >= offDelayMs) this.#close(e);
      }
    }
    return e.alert;
  }

  #close(e) {
    e.alert.active = false;
    e.alert.endedAt = Date.now();
    const closed = e.alert;
    e.alert = null;
    e.clearSince = null;
    this.onClear?.(closed);
  }

  /**
   * Regras que deixaram de ser avaliadas (ex.: o canal mudou de "Voz" para
   * "Bumbo" e as regras de voz não rodam mais) são tratadas como "condição
   * resolvida": o alerta é encerrado normalmente, respeitando a histerese.
   * @param {Set<string>} seenKeys chaves avaliadas nesta rodada
   */
  sweep(seenKeys, nowMs) {
    for (const [key, e] of this.#entries) {
      if (!seenKeys.has(key)) this.evaluate(key, null, nowMs, e.timing);
    }
  }

  /** Encerra tudo (ex.: quando a análise para). */
  clearAll() {
    for (const e of this.#entries.values()) if (e.alert) this.#close(e);
    this.#entries.clear();
  }

  active() {
    const out = [];
    for (const e of this.#entries.values()) if (e.alert) out.push(e.alert);
    return out;
  }
}
