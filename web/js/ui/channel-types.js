// Tipos de canal na interface: cor (como as "scribble strips" das mesas
// digitais, uma cor por grupo) e a lista agrupada do seletor.
// As regras de análise de cada tipo ficam em analysis/profiles.js.

import { GROUPS, PROFILES, getProfile } from '../analysis/profiles.js';

export function typeColor(id) {
  return getProfile(id).color;
}

/** <option>s agrupadas por categoria (Vozes, Instrumentos, Bateria...). */
export function typeOptionsHtml() {
  return GROUPS.map((g) => {
    const opts = Object.values(PROFILES)
      .filter((p) => p.group === g.id)
      .map((p) => `<option value="${p.id}">${p.label}</option>`)
      .join('');
    return `<optgroup label="${g.label}">${opts}</optgroup>`;
  }).join('');
}

/** Número do canal com dois dígitos, como no visor da mesa: 01, 02… */
export const chNum = (i) => String(i + 1).padStart(2, '0');
