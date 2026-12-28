// Reglas verificadas de creación de brutos y compra de slots.
// Cada valor lleva su fuente y la fecha de verificación. Lo que no se pudo
// verificar queda como unknown (null / known:false): el bot no adivina.

export const CREATION_RULES_VERSION = 'labrute-create-2026-12-21';
export const CREATION_RULES_CHECKED_AT = '2026-12-21';

export interface RuleSource {
  id: string;
  reference: string;
  note: string;
}

export const CREATION_RULE_SOURCES: readonly RuleSource[] = [
  {
    id: 'live-bundle',
    reference: 'https://mybrute.eternaltwin.org/assets/index-fmB3veLo.js (v2.104.6, 2026-12-21)',
    note: 'Cliente real: validación de nombre, isNameAvailable, PUT /api/brute, fórmula de coste y aria-label del botón de oro.',
  },
  {
    id: 'zenoo-core',
    reference: 'https://github.com/Zenoo/labrute/blob/main/core/src/brute/isNameValid.ts',
    note: 'Nombre: 3-16 caracteres, ^[a-zA-Z0-9_-]*$.',
  },
  {
    id: 'zenoo-cost',
    reference: 'https://github.com/Zenoo/labrute/blob/main/core/src/brute/getGoldNeededForNewBrute.ts y core/src/constants.ts',
    note: 'NEW_BRUTE_BASE_COST = 500; coste = round(500 + max(brutos-3, 0) * 500 / 3) cuando no quedan slots.',
  },
  {
    id: 'zenoo-controller',
    reference: 'https://github.com/Zenoo/labrute/blob/main/server/src/controllers/Brutes.ts',
    note: 'Validaciones del servidor, límite por defecto 3 (prisma User.bruteLimit), cargo de oro y aumento de límite dentro de PUT /api/brute.',
  },
  {
    id: 'zenoo-hotname',
    reference: 'https://github.com/Zenoo/labrute/blob/main/client/src/views/HomeView.tsx y core/src/brute/getRandomBody.ts / getRandomColors.ts',
    note: 'La apariencia se genera en el cliente (cuerpo y colores aleatorios); el servidor solo la valida.',
  },
  {
    id: 'wiki',
    reference: 'https://mybrute.eternaltwin.org/wiki (2026-12-21)',
    note: 'Coste de nuevos brutos: 4º = 500, 5º = 667, 6º = 833 de oro; sacrificar un bruto da oro.',
  },
];

export const NAME_RULES = {
  minLength: 3,
  maxLength: 16,
  /** Patrón del cliente real (eo): /^[a-zA-Z0-9_-]*$/ y longitud 3-16. */
  pattern: /^[A-Za-z0-9_-]+$/,
  patternSource: '^[a-zA-Z0-9_-]*$',
  caseInsensitiveUnique: true,
  uniquenessPrecheck: true,
  /** Lista de palabras prohibidas: vive en la tabla BannedWord del servidor; no se pudo verificar. */
  bannedWordsKnown: false,
  reservedNamesKnown: false,
  sourceIds: ['live-bundle', 'zenoo-core', 'zenoo-controller'],
} as const;

export const SLOT_RULES = {
  currency: 'gold' as const,
  /** Límite por defecto de la cuenta (prisma User.bruteLimit @default(3)). */
  defaultBruteLimit: 3,
  /** Coste del 4º bruto (NEW_BRUTE_BASE_COST). */
  baseCost: 500,
  /** Incremento por cada bruto adicional a partir del 4º: baseCost / 3. */
  extraRatio: 1 / 3,
  /**
   * La compra del slot ocurre dentro de PUT /api/brute cuando el número de brutos
   * alcanza el límite: no existe un endpoint separado de compra.
   */
  purchaseIsImplicitInCreation: true,
  separatePurchaseEndpoint: null,
  /** Tope máximo de brutos/slots: no se encontró ninguno en el código oficial. */
  maxSlots: null as number | null,
  maxSlotsKnown: false,
  /** El coste se lee de la UI real (aria-label «You need N Gold to create a new Brute.»). */
  costVisibleInUi: true,
  bruteLimitVisibleInUi: false,
  sourceIds: ['live-bundle', 'zenoo-cost', 'zenoo-controller', 'wiki'],
} as const;

export const APPEARANCE_RULES = {
  generatedBy: 'client' as const,
  randomBodyAndColors: true,
  /** Tablas de partes del cuerpo/colores: no verificadas en el repo ni necesarias en el cliente. */
  paletteTablesKnown: false,
  lockAppearanceControl: true,
  sourceIds: ['live-bundle', 'zenoo-hotname'],
} as const;

export const CREATION_ERRORS = {
  nameTakenStatus: 409,
  bruteLimitReachedStatus: 409,
  invalidNameStatus: 501,
  invalidParametersStatus: 400,
  bannedUserStatus: 403,
  bannedWordsStatus: 409,
  sourceIds: ['zenoo-controller'],
} as const;

export interface NameValidation {
  valid: boolean;
  issues: string[];
}

/** Valida un nombre de bruto con las reglas verificadas (sin listas no verificables). */
export function validateBruteName(name: unknown): NameValidation {
  const issues: string[] = [];
  if (typeof name !== 'string' || name.length === 0) {
    return { valid: false, issues: ['El nombre es obligatorio.'] };
  }
  if (name.length < NAME_RULES.minLength || name.length > NAME_RULES.maxLength) {
    issues.push(`El nombre debe tener entre ${NAME_RULES.minLength} y ${NAME_RULES.maxLength} caracteres.`);
  }
  if (!NAME_RULES.pattern.test(name)) {
    issues.push('El nombre solo admite letras sin tilde, números, guion y guion bajo.');
  }
  return { valid: issues.length === 0, issues };
}

/**
 * Coste verificado de un slot cuando la cuenta ya está en el límite de brutos
 * (`bruteCount >= bruteLimit`). Es la fórmula del cliente real y de Zenoo/labrute.
 */
export function paidSlotCost(bruteCount: number): number {
  const count = Number.isInteger(bruteCount) && bruteCount > 0 ? bruteCount : 0;
  return Math.round(SLOT_RULES.baseCost + Math.max(count - 3, 0) * SLOT_RULES.baseCost * SLOT_RULES.extraRatio);
}

/**
 * Coste del siguiente bruto con la fórmula oficial. Devuelve null si el límite
 * de la cuenta es desconocido (no se puede suponer). En la práctica el dato
 * fiable es el que muestra la UI (`You need N Gold...`).
 */
export function slotCostForCount(bruteCount: number, bruteLimit: number | null): number | null {
  if (bruteLimit === null || !Number.isInteger(bruteLimit) || bruteLimit < 0) return null;
  if (bruteCount < bruteLimit) return 0;
  return paidSlotCost(bruteCount);
}

/** Coste del siguiente slot tras crear un bruto pagando `paidCost`. */
export function nextPaidCostAfterPurchase(newBruteCount: number): number {
  return paidSlotCost(newBruteCount);
}

export interface CreationRulesInfo {
  version: string;
  checkedAt: string;
  sources: readonly RuleSource[];
  name: {
    minLength: number;
    maxLength: number;
    pattern: string;
    caseInsensitiveUnique: boolean;
    uniquenessPrecheck: boolean;
    bannedWordsKnown: boolean;
    reservedNamesKnown: boolean;
  };
  slot: {
    currency: 'gold';
    defaultBruteLimit: number;
    baseCost: number;
    extraRatio: number;
    purchaseIsImplicitInCreation: boolean;
    separatePurchaseEndpoint: string | null;
    maxSlots: number | null;
    maxSlotsKnown: boolean;
    costVisibleInUi: boolean;
    bruteLimitVisibleInUi: boolean;
  };
  appearance: {
    generatedBy: 'client';
    randomBodyAndColors: boolean;
    paletteTablesKnown: boolean;
    lockAppearanceControl: boolean;
  };
}

export function creationRulesInfo(): CreationRulesInfo {
  return {
    version: CREATION_RULES_VERSION,
    checkedAt: CREATION_RULES_CHECKED_AT,
    sources: CREATION_RULE_SOURCES,
    name: {
      minLength: NAME_RULES.minLength,
      maxLength: NAME_RULES.maxLength,
      pattern: NAME_RULES.patternSource,
      caseInsensitiveUnique: NAME_RULES.caseInsensitiveUnique,
      uniquenessPrecheck: NAME_RULES.uniquenessPrecheck,
      bannedWordsKnown: NAME_RULES.bannedWordsKnown,
      reservedNamesKnown: NAME_RULES.reservedNamesKnown,
    },
    slot: {
      currency: SLOT_RULES.currency,
      defaultBruteLimit: SLOT_RULES.defaultBruteLimit,
      baseCost: SLOT_RULES.baseCost,
      extraRatio: SLOT_RULES.extraRatio,
      purchaseIsImplicitInCreation: SLOT_RULES.purchaseIsImplicitInCreation,
      separatePurchaseEndpoint: SLOT_RULES.separatePurchaseEndpoint,
      maxSlots: SLOT_RULES.maxSlots,
      maxSlotsKnown: SLOT_RULES.maxSlotsKnown,
      costVisibleInUi: SLOT_RULES.costVisibleInUi,
      bruteLimitVisibleInUi: SLOT_RULES.bruteLimitVisibleInUi,
    },
    appearance: {
      generatedBy: APPEARANCE_RULES.generatedBy,
      randomBodyAndColors: APPEARANCE_RULES.randomBodyAndColors,
      paletteTablesKnown: APPEARANCE_RULES.paletteTablesKnown,
      lockAppearanceControl: APPEARANCE_RULES.lockAppearanceControl,
    },
  };
}
