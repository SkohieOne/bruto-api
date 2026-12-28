// Catálogo propio (versión 1) de nombres y descripciones en español para armas,
// habilidades, mascotas y subidas de estadística de My Brute.
//
// Fuente: redacción propia a partir de la observación del juego y de los textos
// públicos del sitio; NO se copian textos de Zenoo/labrute (PolyForm Noncommercial
// 1.0.0 / CC BY-NC-SA 4.0). Cuando el efecto numérico no es legible en el sitio,
// se indica en la descripción y no se inventan cifras.

import { z } from 'zod';

export const CATALOG_VERSION = 1;
export const CATALOG_SOURCE = 'catalogo-propio v1';

export const catalogEntrySchema = z.object({
  key: z.string().regex(/^[a-z0-9]+$/),
  kind: z.enum(['weapon', 'skill', 'pet', 'stat']),
  nameEs: z.string().trim().min(1),
  descriptionEs: z.string().trim().min(20),
  effectEs: z.string().trim().min(1).nullable().default(null),
  aliases: z.array(z.string().regex(/^[a-z0-9]+$/)).default([]),
  source: z.string().trim().min(1),
});
export type CatalogEntry = z.infer<typeof catalogEntrySchema>;
export type CatalogKind = CatalogEntry['kind'];

type Draft = Omit<CatalogEntry, 'source'>;

const WEAPONS: Draft[] = [
  { key: 'fan', kind: 'weapon', nameEs: 'Abanico', descriptionEs: 'Arma ligera y rápida: golpea pronto, pero hace poco daño por impacto. El sitio no muestra su daño numérico.', effectEs: null, aliases: [] },
  { key: 'keyboard', kind: 'weapon', nameEs: 'Teclado', descriptionEs: 'Arma ligera que se usa como objeto contundente improvisado; ataca rápido con daño bajo. El sitio no muestra su daño numérico.', effectEs: null, aliases: [] },
  { key: 'knife', kind: 'weapon', nameEs: 'Cuchillo', descriptionEs: 'Arma ligera y afilada: ataca rápido y puede encadenar golpes. El sitio no muestra su daño numérico.', effectEs: null, aliases: ['cuchill'] },
  { key: 'leek', kind: 'weapon', nameEs: 'Puerro', descriptionEs: 'Arma ligera de vegetal: rápida y de daño bajo. El sitio no muestra su daño numérico.', effectEs: null, aliases: [] },
  { key: 'mug', kind: 'weapon', nameEs: 'Jarra', descriptionEs: 'Arma ligera de taberna: se blande rápido y hace poco daño. El sitio no muestra su daño numérico.', effectEs: null, aliases: [] },
  { key: 'sai', kind: 'weapon', nameEs: 'Sai', descriptionEs: 'Arma ligera de tres puntas: ataques rápidos y daño bajo; útil para encadenar golpes. El sitio no muestra su daño numérico.', effectEs: null, aliases: [] },
  { key: 'racquet', kind: 'weapon', nameEs: 'Raqueta', descriptionEs: 'Arma ligera: golpea rápido y hace poco daño por impacto. El sitio no muestra su daño numérico.', effectEs: null, aliases: [] },
  { key: 'noodlebowl', kind: 'weapon', nameEs: 'Cuenco de fideos', descriptionEs: 'Arma ligera de cocina: rápida y de daño bajo. El sitio no muestra su daño numérico.', effectEs: null, aliases: [] },
  { key: 'bumps', kind: 'weapon', nameEs: 'Nudillos', descriptionEs: 'Arma ligera de puño: golpea rápido y hace poco daño. El sitio no muestra su daño numérico.', effectEs: null, aliases: [] },
  { key: 'shuriken', kind: 'weapon', nameEs: 'Shuriken', descriptionEs: 'Arma arrojadiza ligera: se lanza a distancia y hace poco daño por impacto. El sitio no muestra su daño numérico.', effectEs: null, aliases: [] },
  { key: 'hatchet', kind: 'weapon', nameEs: 'Hachuela', descriptionEs: 'Arma de mano corta y ligera: equilibrio entre velocidad y daño medio. El sitio no muestra su daño numérico.', effectEs: null, aliases: [] },
  { key: 'fryingpan', kind: 'weapon', nameEs: 'Sartén', descriptionEs: 'Arma contundente de cocina: daño medio y velocidad normal. El sitio no muestra su daño numérico.', effectEs: null, aliases: [] },
  { key: 'baton', kind: 'weapon', nameEs: 'Porra', descriptionEs: 'Arma contundente de mano: daño medio y golpes sólidos. El sitio no muestra su daño numérico.', effectEs: null, aliases: [] },
  { key: 'trombone', kind: 'weapon', nameEs: 'Trombón', descriptionEs: 'Arma larga y pesada que se blande como un garrote: daño medio-alto y ataque lento. El sitio no muestra su daño numérico.', effectEs: null, aliases: [] },
  { key: 'whip', kind: 'weapon', nameEs: 'Látigo', descriptionEs: 'Arma de alcance medio: golpea desde más lejos y hace daño moderado. El sitio no muestra su daño numérico.', effectEs: null, aliases: [] },
  { key: 'trident', kind: 'weapon', nameEs: 'Tridente', descriptionEs: 'Arma de asta con tres puntas: alcance largo y daño alto. El sitio no muestra su daño numérico.', effectEs: null, aliases: [] },
  { key: 'lance', kind: 'weapon', nameEs: 'Lanza', descriptionEs: 'Arma de asta larga: golpea a distancia y hace daño alto. El sitio no muestra su daño numérico.', effectEs: null, aliases: [] },
  { key: 'halbard', kind: 'weapon', nameEs: 'Alabarda', descriptionEs: 'Arma de asta pesada con hoja y punta: daño alto y ataque lento. El sitio no muestra su daño numérico.', effectEs: null, aliases: ['halberd'] },
  { key: 'axe', kind: 'weapon', nameEs: 'Hacha', descriptionEs: 'Arma pesada de dos manos: daño alto, pero golpea despacio. El sitio no muestra su daño numérico.', effectEs: null, aliases: [] },
  { key: 'flail', kind: 'weapon', nameEs: 'Mangual', descriptionEs: 'Arma pesada de cadena y bola: daño alto y ataque lento. El sitio no muestra su daño numérico.', effectEs: null, aliases: [] },
  { key: 'morningstar', kind: 'weapon', nameEs: 'Lucero del alba', descriptionEs: 'Maza pesada con pinchos: daño alto y golpes lentos. El sitio no muestra su daño numérico.', effectEs: null, aliases: [] },
  { key: 'mammothbone', kind: 'weapon', nameEs: 'Hueso de mamut', descriptionEs: 'Arma muy pesada de gran tamaño: daño muy alto y ataque muy lento. El sitio no muestra su daño numérico.', effectEs: null, aliases: [] },
  { key: 'broadsword', kind: 'weapon', nameEs: 'Espada ancha', descriptionEs: 'Espada pesada de hoja amplia: daño alto y ataque lento. El sitio no muestra su daño numérico.', effectEs: null, aliases: [] },
  { key: 'scimitar', kind: 'weapon', nameEs: 'Cimitarra', descriptionEs: 'Sable curvo ligero: daño medio con ataques rápidos y fluidos. El sitio no muestra su daño numérico.', effectEs: null, aliases: [] },
  { key: 'sword', kind: 'weapon', nameEs: 'Espada', descriptionEs: 'Espada clásica de una mano: daño medio y velocidad equilibrada. El sitio no muestra su daño numérico.', effectEs: null, aliases: [] },
  { key: 'piopio', kind: 'weapon', nameEs: 'Piopío', descriptionEs: 'Arma ligera y peculiar: rápida y de daño bajo. El sitio no muestra su daño numérico.', effectEs: null, aliases: [] },
];

const SKILLS: Draft[] = [
  { key: 'herculeanstrength', kind: 'skill', nameEs: 'Fuerza hercúlea', descriptionEs: 'Aumenta la Fuerza del bruto, lo que se traduce en golpes más dañinos.', effectEs: null, aliases: [] },
  { key: 'felineagility', kind: 'skill', nameEs: 'Agilidad felina', descriptionEs: 'Aumenta la Agilidad del bruto: mejora la precisión y la capacidad de esquivar.', effectEs: null, aliases: [] },
  { key: 'lightningbolt', kind: 'skill', nameEs: 'Rayo', descriptionEs: 'El bruto se mueve como un rayo: ataca antes que el rival y golpea más rápido.', effectEs: null, aliases: [] },
  { key: 'vitality', kind: 'skill', nameEs: 'Vitalidad', descriptionEs: 'Aumenta los puntos de vida del bruto, alargando su resistencia en combate.', effectEs: null, aliases: [] },
  { key: 'immortality', kind: 'skill', nameEs: 'Inmortalidad', descriptionEs: 'Refuerza la resistencia del bruto y le ayuda a sobrevivir a golpes muy fuertes.', effectEs: null, aliases: [] },
  { key: 'reconnaissance', kind: 'skill', nameEs: 'Reconocimiento', descriptionEs: 'Permite estudiar al rival antes del combate y anticipar su comportamiento.', effectEs: null, aliases: [] },
  { key: 'weaponsmaster', kind: 'skill', nameEs: 'Maestro de armas', descriptionEs: 'Mejora el manejo de las armas: más precisión y mejores golpes con ellas.', effectEs: null, aliases: [] },
  { key: 'martialarts', kind: 'skill', nameEs: 'Artes marciales', descriptionEs: 'Mejora los ataques sin arma: puños, patadas y llaves más efectivos.', effectEs: null, aliases: [] },
  { key: 'sixthsense', kind: 'skill', nameEs: 'Sexto sentido', descriptionEs: 'Aumenta la probabilidad de esquivar los ataques del rival.', effectEs: null, aliases: [] },
  { key: 'hostility', kind: 'skill', nameEs: 'Hostilidad', descriptionEs: 'Aumenta la probabilidad de responder con un contraataque tras recibir un golpe.', effectEs: null, aliases: [] },
  { key: 'fistsoffury', kind: 'skill', nameEs: 'Puños de furia', descriptionEs: 'Acelera los ataques con los puños y favorece las combinaciones de golpes.', effectEs: null, aliases: [] },
  { key: 'shield', kind: 'skill', nameEs: 'Escudo', descriptionEs: 'Permite bloquear golpes del rival con frecuencia.', effectEs: null, aliases: [] },
  { key: 'armor', kind: 'skill', nameEs: 'Armadura', descriptionEs: 'Reduce el daño físico de los golpes recibidos.', effectEs: null, aliases: [] },
  { key: 'toughenedskin', kind: 'skill', nameEs: 'Piel endurecida', descriptionEs: 'Endurece la piel del bruto para rebajar el daño de los ataques recibidos.', effectEs: null, aliases: [] },
  { key: 'untouchable', kind: 'skill', nameEs: 'Intocable', descriptionEs: 'Mejora la esquiva, sobre todo frente a ataques repetidos o en cadena.', effectEs: null, aliases: [] },
  { key: 'sabotage', kind: 'skill', nameEs: 'Sabotaje', descriptionEs: 'Reduce la eficacia del arma del rival durante el combate.', effectEs: null, aliases: [] },
  { key: 'shock', kind: 'skill', nameEs: 'Shock', descriptionEs: 'Puede aturdir al rival y hacerle perder turnos de ataque.', effectEs: null, aliases: [] },
  { key: 'bodybuilder', kind: 'skill', nameEs: 'Culturista', descriptionEs: 'Combina entrenamiento de fuerza y resistencia: mejora Fuerza y puntos de vida.', effectEs: null, aliases: [] },
  { key: 'relentless', kind: 'skill', nameEs: 'Incansable', descriptionEs: 'El bruto sigue atacando aunque reciba daño y resiste mejor el aturdimiento.', effectEs: null, aliases: [] },
  { key: 'survival', kind: 'skill', nameEs: 'Supervivencia', descriptionEs: 'Aumenta la vida y la resistencia del bruto para aguantar combates largos.', effectEs: null, aliases: [] },
  { key: 'leadskeleton', kind: 'skill', nameEs: 'Esqueleto de plomo', descriptionEs: 'Refuerza el esqueleto: golpes más contundentes y mayor resistencia al daño.', effectEs: null, aliases: [] },
  { key: 'balletshoes', kind: 'skill', nameEs: 'Zapatillas de ballet', descriptionEs: 'Mejora la iniciativa y la velocidad de ataque para golpear antes que el rival.', effectEs: null, aliases: [] },
  { key: 'determination', kind: 'skill', nameEs: 'Determinación', descriptionEs: 'Refuerza el ataque del bruto cuando la vida es baja.', effectEs: null, aliases: [] },
  { key: 'firststrike', kind: 'skill', nameEs: 'Primer golpe', descriptionEs: 'Aumenta la probabilidad de iniciar el combate con el primer ataque.', effectEs: null, aliases: [] },
  { key: 'resistant', kind: 'skill', nameEs: 'Resistente', descriptionEs: 'Reduce el daño recibido en cada golpe.', effectEs: null, aliases: [] },
  { key: 'counterattack', kind: 'skill', nameEs: 'Contraataque', descriptionEs: 'Responde a los ataques del rival con un golpe propio.', effectEs: null, aliases: [] },
  { key: 'ironhead', kind: 'skill', nameEs: 'Cabeza de hierro', descriptionEs: 'Endurece la cabeza: reduce el daño de los golpes recibidos y evita aturdimientos.', effectEs: null, aliases: [] },
  { key: 'thief', kind: 'skill', nameEs: 'Ladrón', descriptionEs: 'Puede robar el arma del rival al golpearlo.', effectEs: null, aliases: [] },
  { key: 'fiercebrute', kind: 'skill', nameEs: 'Bruto feroz', descriptionEs: 'Aumenta el daño de los ataques del bruto.', effectEs: null, aliases: [] },
  { key: 'tragicpotion', kind: 'skill', nameEs: 'Poción trágica', descriptionEs: 'El bruto bebe una poción que aumenta su daño a cambio de reducir su vida.', effectEs: null, aliases: [] },
  { key: 'net', kind: 'skill', nameEs: 'Red', descriptionEs: 'Lanza una red para inmovilizar al rival durante un turno.', effectEs: null, aliases: [] },
  { key: 'bomb', kind: 'skill', nameEs: 'Bomba', descriptionEs: 'Acción especial: lanza una bomba que alcanza a todos los rivales en el área.', effectEs: null, aliases: [] },
  { key: 'hammer', kind: 'skill', nameEs: 'Martillo', descriptionEs: 'Golpe especial contundente que puede aturdir al rival.', effectEs: null, aliases: [] },
  { key: 'cryofthedamned', kind: 'skill', nameEs: 'Grito de los condenados', descriptionEs: 'Asusta al rival y reduce su ataque y su defensa.', effectEs: null, aliases: [] },
  { key: 'hypnosis', kind: 'skill', nameEs: 'Hipnosis', descriptionEs: 'Hipnotiza al rival y le impide atacar durante un turno.', effectEs: null, aliases: [] },
  { key: 'flashflood', kind: 'skill', nameEs: 'Riada', descriptionEs: 'Golpea con una ola que arrastra y empuja al rival.', effectEs: null, aliases: [] },
  { key: 'tamer', kind: 'skill', nameEs: 'Domador', descriptionEs: 'Mejora el control de las mascotas: atacan con más eficacia.', effectEs: null, aliases: [] },
  { key: 'regeneration', kind: 'skill', nameEs: 'Regeneración', descriptionEs: 'Recupera puntos de vida a lo largo del combate.', effectEs: null, aliases: [] },
  { key: 'chef', kind: 'skill', nameEs: 'Cocinero', descriptionEs: 'Prepara comida que ayuda a recuperar vida durante el combate.', effectEs: null, aliases: [] },
  { key: 'spy', kind: 'skill', nameEs: 'Espía', descriptionEs: 'Observa al rival y mejora la precisión de los primeros golpes.', effectEs: null, aliases: [] },
  { key: 'saboteur', kind: 'skill', nameEs: 'Saboteador', descriptionEs: 'Daña o inutiliza el arma del rival durante el combate.', effectEs: null, aliases: [] },
  { key: 'backup', kind: 'skill', nameEs: 'Refuerzo', descriptionEs: 'Invoca a un aliado más débil que ayuda al bruto durante el combate.', effectEs: null, aliases: [] },
  { key: 'hideaway', kind: 'skill', nameEs: 'Escondite', descriptionEs: 'Reduce la probabilidad de recibir golpes al inicio del combate.', effectEs: null, aliases: [] },
  { key: 'monk', kind: 'skill', nameEs: 'Monje', descriptionEs: 'Mejora la esquiva y favorece los contraataques con artes marciales.', effectEs: null, aliases: [] },
  { key: 'vampirism', kind: 'skill', nameEs: 'Vampirismo', descriptionEs: 'Recupera vida equivalente a una parte del daño que inflige.', effectEs: null, aliases: [] },
  { key: 'chaining', kind: 'skill', nameEs: 'Encadenamiento', descriptionEs: 'Permite encadenar varios ataques seguidos en un mismo turno.', effectEs: null, aliases: [] },
  { key: 'haste', kind: 'skill', nameEs: 'Prisa', descriptionEs: 'Aumenta la velocidad de ataque al comenzar el combate.', effectEs: null, aliases: [] },
  { key: 'treat', kind: 'skill', nameEs: 'Golosina', descriptionEs: 'Da una golosina a su mascota para que se recupere y siga luchando después de caer.', effectEs: null, aliases: [] },
  { key: 'repulse', kind: 'skill', nameEs: 'Repulsión', descriptionEs: 'Empuja al rival y le hace perder su ataque.', effectEs: null, aliases: [] },
  { key: 'fastmetabolism', kind: 'skill', nameEs: 'Metabolismo rápido', descriptionEs: 'Acelera la recuperación del bruto y su resistencia a los efectos negativos.', effectEs: null, aliases: [] },
  { key: 'mimic', kind: 'skill', nameEs: 'Mímica', descriptionEs: 'Copia una habilidad o un ataque del rival durante el combate.', effectEs: null, aliases: [] },
  { key: 'stickyhands', kind: 'skill', nameEs: 'Manos pegajosas', descriptionEs: 'Puede arrebatar el arma al rival al entrar en contacto.', effectEs: null, aliases: [] },
  { key: 'deity', kind: 'skill', nameEs: 'Deidad', descriptionEs: 'Poder divino que mejora todas las características del bruto.', effectEs: null, aliases: [] },
  { key: 'rewind', kind: 'skill', nameEs: 'Rebobinar', descriptionEs: 'Permite repetir o evitar un golpe una vez por combate.', effectEs: null, aliases: [] },
  { key: 'reload', kind: 'skill', nameEs: 'Recargar', descriptionEs: 'Recarga el arma arrojadiza para poder volver a lanzarla.', effectEs: null, aliases: [] },
];

const PETS: Draft[] = [
  { key: 'dog', kind: 'pet', nameEs: 'Perro', descriptionEs: 'Mascota canina pequeña: ataca cuerpo a cuerpo y distrae al rival.', effectEs: null, aliases: ['dog1', 'perro'] },
  { key: 'dog2', kind: 'pet', nameEs: 'Perro mediano', descriptionEs: 'Mascota canina de tamaño medio: más resistente y con golpes más fuertes que el perro pequeño.', effectEs: null, aliases: ['dogmedium'] },
  { key: 'dog3', kind: 'pet', nameEs: 'Perro grande', descriptionEs: 'Mascota canina grande: resiste más daño e inflige golpes contundentes.', effectEs: null, aliases: ['bigdog'] },
  { key: 'panther', kind: 'pet', nameEs: 'Pantera', descriptionEs: 'Felino ágil y sigiloso: ataca rápido y con buena precisión.', effectEs: null, aliases: ['pantera'] },
  { key: 'bear', kind: 'pet', nameEs: 'Oso', descriptionEs: 'Mascota enorme y lenta: inflige mucho daño y aguanta golpes.', effectEs: null, aliases: ['oso'] },
];

const STATS: Draft[] = [
  { key: 'hp', kind: 'stat', nameEs: 'Vida', descriptionEs: 'Subida de puntos de vida: cada punto añade resistencia y permite aguantar más golpes.', effectEs: 'Cada subida indica en la tarjeta cuántos puntos de vida suma (por ejemplo, «+12 en Vida»). El máximo y el daño exacto dependen del sitio.', aliases: ['health', 'healthpoints', 'vida', 'pv'] },
  { key: 'strength', kind: 'stat', nameEs: 'Fuerza', descriptionEs: 'Subida de Fuerza: aumenta el daño de los golpes físicos del bruto.', effectEs: 'La tarjeta de mejora indica cuántos puntos de Fuerza se suman; el daño final depende del arma y las habilidades.', aliases: ['fuerza'] },
  { key: 'agility', kind: 'stat', nameEs: 'Agilidad', descriptionEs: 'Subida de Agilidad: mejora la precisión y la capacidad de esquivar ataques.', effectEs: 'La tarjeta de mejora indica cuántos puntos de Agilidad se suman; la probabilidad exacta no se publica en el sitio.', aliases: ['agilidad'] },
  { key: 'speed', kind: 'stat', nameEs: 'Velocidad', descriptionEs: 'Subida de Velocidad: permite atacar antes y con más frecuencia que el rival.', effectEs: 'La tarjeta de mejora indica cuántos puntos de Velocidad se suman; el número exacto de ataques por turno no se publica en el sitio.', aliases: ['velocidad'] },
];

const RAW: Draft[] = [...WEAPONS, ...SKILLS, ...PETS, ...STATS].map((entry) => ({ ...entry, aliases: [...new Set(entry.aliases)] }));

export const CATALOG_ENTRIES: readonly CatalogEntry[] = z
  .array(catalogEntrySchema)
  .parse(RAW.map((entry) => ({ ...entry, source: CATALOG_SOURCE })));

export const CATALOG_BY_KEY: ReadonlyMap<string, CatalogEntry> = new Map(CATALOG_ENTRIES.map((entry) => [entry.key, entry]));

function norm(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]/g, '');
}

/** Busca una entrada del catálogo por nombre visible o alias normalizado. */
export function findCatalogEntry(kind: CatalogKind | null, names: Array<string | null | undefined>): CatalogEntry | null {
  for (const raw of names) {
    if (!raw) continue;
    const key = norm(raw);
    if (!key) continue;
    const direct = CATALOG_BY_KEY.get(key);
    if (direct && (kind === null || direct.kind === kind)) return direct;
    if (kind !== null) {
      // Alias de la misma clase (p. ej. "Lightning Bolt" → lightningbolt, "Dog 2" → dog2).
      for (const entry of CATALOG_ENTRIES) {
        if (entry.kind !== kind) continue;
        if (entry.aliases.includes(key)) return entry;
      }
    }
  }
  return null;
}

/** Total de entradas por clase (para tests y resumen). */
export function catalogCounts(): Record<CatalogKind, number> {
  const counts: Record<CatalogKind, number> = { weapon: 0, skill: 0, pet: 0, stat: 0 };
  for (const entry of CATALOG_ENTRIES) counts[entry.kind] += 1;
  return counts;
}
