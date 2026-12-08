// Persistência simples no próprio navegador (localStorage).
// Fica salvo neste computador; nada é enviado para a internet.

export function load(key, fallback) {
  try {
    const raw = localStorage.getItem(key);
    return raw === null ? fallback : JSON.parse(raw);
  } catch {
    return fallback;
  }
}

export function save(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch (err) {
    console.warn(`Não foi possível salvar "${key}"`, err);
  }
}
