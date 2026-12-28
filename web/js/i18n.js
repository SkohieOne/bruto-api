// i18n mínima del panel (sin dependencias). Todos los textos nuevos pasan por t();
// para añadir otro idioma basta con registrar su tabla en LOCALES y ampliar el
// selector de Ajustes. El idioma se guarda en localStorage (preferencia no secreta).

const LOCALES = {
  es: {
    'nav.inicio': 'Inicio',
    'nav.cuentas': 'Cuentas',
    'nav.brutos': 'Brutos',
    'nav.combates': 'Combates',
    'nav.torneos': 'Torneos',
    'nav.clan': 'Clan',
    'nav.automatizacion': 'Automatización',
    'nav.envivo': 'En vivo',
    'nav.registros': 'Registros',
    'nav.ajustes': 'Ajustes',
    'nav.salud': 'Salud del sistema',
    'nav.crear': 'Crear brutos',
    'nav.ejecuciones': 'Ejecuciones',
    'title.inicio': 'Inicio',
    'title.cuentas': 'Cuentas',
    'title.brutos': 'Brutos',
    'title.combates': 'Combates y repeticiones',
    'title.torneos': 'Torneos',
    'title.clan': 'Clan',
    'title.automatizacion': 'Automatización',
    'title.envivo': 'En vivo',
    'title.registros': 'Registros',
    'title.ajustes': 'Ajustes',
    'title.salud': 'Salud del sistema',
    'title.crear': 'Crear brutos',
    'title.ejecuciones': 'Ejecuciones',
    'search.placeholder': 'Buscar bruto, sección o acción…',
    'search.label': 'Búsqueda rápida',
    'accounts.all': 'Todas las cuentas',
    'accounts.label': 'Filtrar por cuenta',
    'sidebar.collapse': 'Colapsar menú',
    'sidebar.expand': 'Expandir menú',
  },
};

let locale = 'es';

export function getLocale() {
  return locale;
}

export function setLocale(next) {
  if (typeof next === 'string' && LOCALES[next]) {
    locale = next;
    return true;
  }
  return false;
}

export function availableLocales() {
  return Object.keys(LOCALES);
}

export function t(key, vars) {
  const table = LOCALES[locale] || LOCALES.es;
  let text = table[key] ?? LOCALES.es[key] ?? key;
  if (vars && typeof vars === 'object') {
    for (const [name, value] of Object.entries(vars)) text = text.replaceAll(`{${name}}`, String(value));
  }
  return text;
}

/** Aplica data-i18n y data-i18n-aria a los nodos bajo root. */
export function applyI18n(root = document) {
  root.querySelectorAll('[data-i18n]').forEach((node) => {
    const text = t(node.getAttribute('data-i18n'));
    if (text) node.textContent = text;
  });
  root.querySelectorAll('[data-i18n-aria]').forEach((node) => {
    node.setAttribute('aria-label', t(node.getAttribute('data-i18n-aria')));
  });
}
