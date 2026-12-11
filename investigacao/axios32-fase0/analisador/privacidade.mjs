// Proteção de dados sensíveis nas SAÍDAS do analisador.
//
// O arquivo de captura original nunca é alterado (ele é a prova para
// auditoria, conferida por hash). Já tudo o que o analisador ESCREVE
// (relatório e exportações) passa por aqui: qualquer texto que pareça senha
// ou chave é trocado por asteriscos/[ocultado], inclusive nos bytes exportados.

const SECRET = /(pass|senha|pwd|psk|wpa|key|chave|token|secret|auth|cookie|session)/i;
const MIN = 4;

/** Trechos de texto ASCII legível (≥ 4 caracteres), com posição. */
function rawStrings(payload) {
  const out = [];
  let start = -1;
  for (let i = 0; i <= payload.length; i++) {
    const ok = i < payload.length && payload[i] >= 0x20 && payload[i] <= 0x7e;
    if (ok && start < 0) start = i;
    if (!ok && start >= 0) {
      if (i - start >= MIN) out.push({ start, end: i, s: payload.toString('latin1', start, i) });
      start = -1;
    }
  }
  return out;
}

/**
 * Intervalos [início, fim) de bytes secretos: o valor depois de "CHAVE=" ou,
 * se a chave vier sozinha, o próximo trecho de texto inteiro.
 */
export function secretRanges(payload) {
  const parts = rawStrings(payload);
  const ranges = [];
  for (let k = 0; k < parts.length; k++) {
    const { start, s } = parts[k];
    // Uma mesma mensagem pode ter várias linhas CHAVE=valor.
    let lineStart = 0;
    // Separadores comuns: linhas, "a=1;b=2", "?a=1&b=2" e JSON {"a":"1","b":"2"}.
    for (const line of s.split(/[\n\r;&,{}]/)) {
      const at = start + lineStart;
      lineStart += line.length + 1;
      const eq = line.search(/[=:]/);
      // Com "CHAVE=valor", só o NOME da chave decide (assim "NOME=Keyboard" não é escondido).
      // Texto solto decide pelo texto todo: na dúvida, esconde.
      if (!SECRET.test(eq > 0 ? line.slice(0, eq) : line)) continue;
      if (eq >= 0 && eq < line.length - 1) ranges.push([at + eq + 1, at + line.length]);
      else if (eq < 0 || eq === line.length - 1) {
        // chave sem valor no mesmo trecho: esconde também o trecho seguinte
        ranges.push([at, at + line.length]);
        if (parts[k + 1]) ranges.push([parts[k + 1].start, parts[k + 1].end]);
      }
    }
  }
  return ranges;
}

/** Cópia dos bytes com os trechos secretos trocados por '*'. */
export function redactBytes(payload) {
  const ranges = secretRanges(payload);
  if (!ranges.length) return { bytes: payload, redigido: false };
  const copy = Buffer.from(payload);
  for (const [a, b] of ranges) copy.fill(0x2a, a, b);
  return { bytes: copy, redigido: true };
}

/** Uma linha de texto (ex.: cabeçalho HTTP) já protegida, pronta para o relatório. */
export function safeText(text) {
  return redactBytes(Buffer.from(text, 'latin1')).bytes.toString('latin1').replace(/\*{2,}/g, '[ocultado]');
}

/** Textos legíveis já protegidos, prontos para o relatório. */
export function safeStrings(payload) {
  const { bytes } = redactBytes(payload);
  return rawStrings(bytes).map((x) => x.s.replace(/\*{2,}/g, '[ocultado]'));
}
