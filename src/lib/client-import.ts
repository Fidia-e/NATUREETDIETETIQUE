/**
 * « Tous tes clients, enfin réunis » [proposition du 2026-12-05] : lire ce
 * que Florie a deja, ailleurs, pour en faire des fiches.
 *
 * Trois sources :
 * - un fichier CSV : les contacts exportes d'Outlook, ou le tableau a
 *   completer pour les clients qui ne sont nulle part en numerique ;
 * - son agenda, exporte en .ics : il ne cree personne, il date les fiches
 *   (cliente depuis le premier rendez-vous, dernier contact au dernier) ;
 * - une liste de noms collee, un par ligne : ses dossiers Dropbox.
 *
 * Tout se lit dans le navigateur. Rien ne part tant que Florie n'a pas vu ce
 * qui va etre cree ou complete, et confirme. Fonctions pures, verifiees par
 * tests/client-import.test.ts.
 */

import { isIsoDay, type ClientRecord, type Subscription } from './client-records';

/** Une ligne a importer : une fiche a creer, ou a completer si `id` est la. */
export interface ImportRow {
  id?: string;
  nom: string;
  prenom: string;
  telephone: string;
  email: string;
  clienteDepuis: string;
  dernierContact: string;
  abonnement: Subscription;
  abonnementArret: string;
  tests: string[];
  notes: string;
}

export const emptyRow = (): ImportRow => ({
  nom: '',
  prenom: '',
  telephone: '',
  email: '',
  clienteDepuis: '',
  dernierContact: '',
  abonnement: '',
  abonnementArret: '',
  tests: [],
  notes: '',
});

/** Les colonnes du tableau a completer, dans l'ordre. */
export const TABLE_COLUMNS = [
  'Prénom',
  'Nom',
  'Téléphone',
  'E-mail',
  'Cliente depuis',
  'Dernier contact',
  'Abonnement',
  'Abonnement arrêté le',
  'BalanceTests',
  'Notes',
] as const;

/**
 * Le tableau vide, pret a ouvrir dans Excel : point-virgule et marque UTF-8,
 * sinon Excel en francais met tout dans une colonne et casse les accents.
 */
export function blankTable(): string {
  return `﻿${TABLE_COLUMNS.join(';')}\r\n`;
}

/** Un fichier en UTF-8, ou en Windows-1252 comme les exports d'Outlook et d'Excel. */
export function decodeText(buffer: ArrayBuffer): string {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(buffer).replace(/^﻿/, '');
  } catch {
    return new TextDecoder('windows-1252').decode(buffer);
  }
}

/** Pour comparer : sans accent, sans majuscule. */
export const plain = (text: string) =>
  text.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();

/**
 * La cle d'un nom, pour reconnaitre « Dupont Marie » dans « Marie Dupont » :
 * les mots du nom, sans accent, dans l'ordre alphabetique.
 */
export const nameKey = (name: string) =>
  plain(name)
    .split(/[^a-z0-9]+/)
    .filter(Boolean)
    .sort()
    .join(' ');

// ---- CSV --------------------------------------------------------------

/** Le separateur de la premiere ligne : point-virgule, virgule ou tabulation. */
function delimiterOf(text: string): string {
  const firstLine = text.split(/\r?\n/, 1)[0] ?? '';
  const counts = [';', ',', '\t'].map((sep) => [sep, firstLine.split(sep).length] as const);
  return counts.sort((a, b) => b[1] - a[1])[0][0];
}

/** Un CSV en lignes de cellules, guillemets et retours a la ligne compris. */
export function parseCsv(text: string): string[][] {
  const source = text.replace(/^﻿/, '');
  const sep = delimiterOf(source);
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < source.length; i += 1) {
    const char = source[i];
    if (quoted) {
      if (char === '"' && source[i + 1] === '"') {
        cell += '"';
        i += 1;
      } else if (char === '"') {
        quoted = false;
      } else {
        cell += char;
      }
    } else if (char === '"' && cell === '') {
      quoted = true;
    } else if (char === sep) {
      row.push(cell);
      cell = '';
    } else if (char === '\n' || char === '\r') {
      if (char === '\r' && source[i + 1] === '\n') i += 1;
      row.push(cell);
      rows.push(row);
      row = [];
      cell = '';
    } else {
      cell += char;
    }
  }
  if (cell !== '' || row.length > 0) {
    row.push(cell);
    rows.push(row);
  }
  // Les lignes entierement vides ne comptent pas
  return rows.filter((cells) => cells.some((value) => value.trim() !== ''));
}

/**
 * Une date telle qu'on l'ecrit en Suisse ou que l'exporte un logiciel :
 * 05.04.2023, 5/4/2023, 05.04.23 ou 2023-04-05. Vide si ce n'en est pas une.
 */
export function parseDate(value: string): string {
  const text = value.trim();
  let match = text.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
  if (match) return toIso(+match[1], +match[2], +match[3]);
  match = text.match(/^(\d{1,2})[./-](\d{1,2})[./-](\d{2}|\d{4})(?!\d)/);
  if (match) {
    const year = match[3].length === 2 ? 2000 + +match[3] : +match[3];
    return toIso(year, +match[2], +match[1]);
  }
  return '';
}

function toIso(year: number, month: number, day: number): string {
  const iso = `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
  return isIsoDay(iso) ? iso : '';
}

/** Toutes les dates d'une cellule : « 03.02.2024, 12.06.2024 ». */
export function parseDates(value: string): string[] {
  return value
    .split(/[,;\n]|\s+(?:et|puis)\s+|\s{2,}|\s(?=\d{1,2}[./]\d)/)
    .map(parseDate)
    .filter(Boolean);
}

/** Ce que veut dire la colonne « Abonnement » : en cours, arrete, ou on ne sait pas. */
export function parseSubscription(value: string): Subscription {
  const text = plain(value).trim();
  if (text === '') return '';
  if (/arret|stop|fini|termine|resili|plus d.abo|^non\b|^ancien/.test(text)) return 'arrete';
  if (/cours|^oui\b|actif|^abonne/.test(text)) return 'en-cours';
  return '';
}

type Field = 'prenom' | 'nom' | 'fullName' | 'email' | 'phone' | 'mobile' | 'depuis' | 'contact' | 'abonnement' | 'arret' | 'tests' | 'notes';

/** Ce que contient une colonne, d'apres son titre, en francais ou en anglais (Outlook). */
function fieldOf(header: string): Field | null {
  const h = plain(header).replace(/[^a-z0-9]/g, '');
  if (h === '') return null;
  if (/fax|telecopie|pager|radiomessagerie/.test(h)) return null;
  if (/^(type|nomcomplet|displayname)/.test(h) && /mail|messagerie/.test(h)) return null;
  // Les titres exacts d'abord : « Last Name » n'est pas un « dernier » contact
  if (/^(prenom|firstname|givenname)$/.test(h)) return 'prenom';
  if (/^(nom|lastname|surname|familyname|nomdefamille)$/.test(h)) return 'nom';
  if (/^(name|nomcomplet|nometprenom|prenometnom|fullname|client|cliente|clientes|clients)$/.test(h)) return 'fullName';
  if (/^(notes?|remarques?|commentaires?)$/.test(h)) return 'notes';
  if (/arret|resili|findabo/.test(h)) return 'arret';
  if (/abonnement|subscription/.test(h)) return 'abonnement';
  if (/test/.test(h)) return 'tests';
  if (/depuis|premier|since/.test(h)) return 'depuis';
  if (/dernier|contact|last/.test(h) && !/mail|tel|phone/.test(h)) return 'contact';
  if (/mail|messagerie/.test(h)) return 'email';
  if (/mobile|portable|natel|cell/.test(h)) return 'mobile';
  if (/tel|phone/.test(h)) return 'phone';
  return null;
}

const looksLikeEmail = (value: string) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value.trim());
const looksLikePhone = (value: string) => /^[0-9+().\/\s-]{6,30}$/.test(value.trim()) && /\d{6}/.test(value.replace(/\D/g, ''));

/**
 * Un tableau (Outlook ou le tableau a completer) en lignes a importer. Les
 * colonnes sont reconnues a leur titre ; une ligne sans nom ni adresse est
 * ecartee.
 */
export function rowsFromTable(table: string[][]): ImportRow[] {
  const [header = [], ...lines] = table;
  const fields = header.map(fieldOf);
  const columns = (field: Field) => fields.flatMap((value, index) => (value === field ? [index] : []));
  const first = (cells: string[], field: Field, valid: (value: string) => boolean = () => true) =>
    columns(field)
      .map((index) => (cells[index] ?? '').trim())
      .find((value) => value !== '' && valid(value)) ?? '';

  const rows: ImportRow[] = [];
  for (const cells of lines) {
    const row = emptyRow();
    row.prenom = first(cells, 'prenom');
    const lastName = first(cells, 'nom');
    row.nom = [row.prenom, lastName].filter(Boolean).join(' ') || first(cells, 'fullName');
    row.email = first(cells, 'email', looksLikeEmail).toLowerCase();
    // Le portable d'abord : c'est lui qui recoit WhatsApp
    row.telephone = first(cells, 'mobile', looksLikePhone) || first(cells, 'phone', looksLikePhone);
    row.clienteDepuis = columns('depuis').map((index) => parseDate(cells[index] ?? '')).find(Boolean) ?? '';
    row.dernierContact = columns('contact').map((index) => parseDate(cells[index] ?? '')).find(Boolean) ?? '';
    row.abonnement = parseSubscription(first(cells, 'abonnement'));
    row.abonnementArret = columns('arret').map((index) => parseDate(cells[index] ?? '')).find(Boolean) ?? '';
    // Une date d'arret dit a elle seule que l'abonnement est arrete
    if (row.abonnementArret && row.abonnement === '') row.abonnement = 'arrete';
    row.tests = [...new Set(columns('tests').flatMap((index) => parseDates(cells[index] ?? '')))].sort();
    row.notes = columns('notes')
      .map((index) => (cells[index] ?? '').trim())
      .filter(Boolean)
      .join('\n');
    if (row.nom === '' && row.email !== '') row.nom = row.email.split('@')[0];
    if (row.nom !== '') rows.push(row);
  }
  return rows;
}

/** Une liste de noms collee, un par ligne : les dossiers Dropbox, par exemple. */
export function rowsFromNames(text: string): ImportRow[] {
  return text
    .split(/\r?\n/)
    .map((line) => line.replace(/\s+/g, ' ').trim())
    // Un dossier se nomme parfois « Dupont Marie - 2023 » : la date n'est pas le nom
    .map((line) => line.replace(/\s*[-_(]?\s*\b(19|20)\d{2}\b.*$/, '').replace(/[_]+/g, ' ').trim())
    .filter((line) => line.length >= 2 && /\p{L}/u.test(line))
    .map((nom) => ({ ...emptyRow(), nom }));
}

// ---- Agenda (.ics) ----------------------------------------------------

export interface CalendarEvent {
  /** AAAA-MM-JJ */
  date: string;
  summary: string;
  attendees: { email: string; name: string }[];
}

/** Les evenements d'un agenda exporte (Outlook, Google, Apple). */
export function parseIcs(text: string): CalendarEvent[] {
  // Une ligne longue continue sur la suivante, qui commence par une espace
  const lines = text.replace(/\r?\n[ \t]/g, '').split(/\r?\n/);
  const events: CalendarEvent[] = [];
  let current: CalendarEvent | null = null;
  const unescape = (value: string) => value.replace(/\\n/gi, ' ').replace(/\\([,;\\])/g, '$1').trim();
  for (const line of lines) {
    if (line === 'BEGIN:VEVENT') {
      current = { date: '', summary: '', attendees: [] };
    } else if (line === 'END:VEVENT') {
      if (current?.date) events.push(current);
      current = null;
    } else if (current) {
      const colon = line.indexOf(':');
      if (colon < 0) continue;
      const [name, ...params] = line.slice(0, colon).split(';');
      const value = line.slice(colon + 1);
      if (name === 'DTSTART') {
        const match = value.match(/^(\d{4})(\d{2})(\d{2})/);
        if (match) current.date = toIso(+match[1], +match[2], +match[3]);
      } else if (name === 'SUMMARY') {
        current.summary = unescape(value);
      } else if (name === 'ATTENDEE' || name === 'ORGANIZER') {
        const email = value.replace(/^mailto:/i, '').trim().toLowerCase();
        const cn = params.find((param) => param.toUpperCase().startsWith('CN='));
        const nameValue = cn ? cn.slice(3).replace(/^"|"$/g, '') : '';
        if (looksLikeEmail(email)) current.attendees.push({ email, name: nameValue });
      }
    }
  }
  return events;
}

type KnownClient = Pick<ClientRecord, 'id' | 'nom' | 'email'>;

/**
 * Les rendez-vous de l'agenda, rapportes aux fiches : par l'adresse d'un
 * invite, sinon par le nom complet de la personne dans le titre du
 * rendez-vous. Un rendez-vous a venir ne compte pas encore comme contact.
 * L'agenda ne cree aucune fiche : il ne fait que dater celles qui existent.
 */
export function rowsFromEvents(events: CalendarEvent[], clients: KnownClient[], today: string, ownEmails: string[] = []): ImportRow[] {
  const own = new Set(ownEmails.map((email) => email.toLowerCase()));
  const byEmail = new Map(clients.filter((client) => client.email).map((client) => [client.email.toLowerCase(), client]));
  // Un nom d'un seul mot (« Marie ») trouverait n'importe quel rendez-vous : on l'ecarte
  const byName = clients
    .map((client) => ({ client, words: nameKey(client.nom).split(' ').filter((word) => word.length > 1) }))
    .filter(({ words }) => words.length >= 2);

  const dates = new Map<string, string[]>();
  for (const event of events) {
    if (event.date > today) continue;
    const found = new Set<KnownClient>();
    for (const attendee of event.attendees) {
      const client = own.has(attendee.email) ? undefined : byEmail.get(attendee.email);
      if (client) found.add(client);
    }
    if (found.size === 0) {
      const words = new Set(nameKey(event.summary).split(' '));
      for (const { client, words: needed } of byName) {
        if (needed.every((word) => words.has(word))) found.add(client);
      }
    }
    for (const client of found) {
      dates.set(client.id, [...(dates.get(client.id) ?? []), event.date]);
    }
  }

  return clients
    .filter((client) => dates.has(client.id))
    .map((client) => {
      const days = dates.get(client.id)!.sort();
      return { ...emptyRow(), id: client.id, nom: client.nom, clienteDepuis: days[0], dernierContact: days.at(-1)! };
    });
}

// ---- Ce que l'import va faire ----------------------------------------

/** Reunit deux lignes de la meme personne : rien ne se perd. */
export function mergeRows(a: ImportRow, b: ImportRow): ImportRow {
  const pick = (x: string, y: string) => x || y;
  const earliest = (x: string, y: string) => [x, y].filter(Boolean).sort()[0] ?? '';
  const latestDay = (x: string, y: string) => [x, y].filter(Boolean).sort().at(-1) ?? '';
  return {
    id: a.id ?? b.id,
    nom: a.nom.length >= b.nom.length ? a.nom : b.nom,
    prenom: pick(a.prenom, b.prenom),
    telephone: pick(a.telephone, b.telephone),
    email: pick(a.email, b.email),
    clienteDepuis: earliest(a.clienteDepuis, b.clienteDepuis),
    dernierContact: latestDay(a.dernierContact, b.dernierContact),
    abonnement: a.abonnement || b.abonnement,
    abonnementArret: latestDay(a.abonnementArret, b.abonnementArret),
    tests: [...new Set([...a.tests, ...b.tests])].sort(),
    notes: [a.notes, b.notes].filter(Boolean).filter((note, index, all) => all.indexOf(note) === index).join('\n'),
  };
}

export interface ImportPlan {
  /** Les fiches a creer. */
  create: ImportRow[];
  /** Les fiches existantes a completer : chaque ligne porte l'`id` de la fiche. */
  update: ImportRow[];
}

/**
 * Ce que l'import va faire : chaque ligne retrouve sa fiche par l'adresse
 * e-mail, sinon par le nom (« Dupont Marie » = « Marie Dupont »). Deux lignes
 * de la meme personne n'en font qu'une.
 */
export function planImport(rows: ImportRow[], clients: KnownClient[]): ImportPlan {
  const byEmail = new Map(clients.filter((client) => client.email).map((client) => [client.email.toLowerCase(), client.id]));
  const byName = new Map(clients.map((client) => [nameKey(client.nom), client.id]));

  // D'abord les lignes entre elles : une meme personne dans Outlook et dans Dropbox
  const merged: ImportRow[] = [];
  for (const row of rows) {
    const twin = merged.find(
      (other) =>
        (row.id && other.id === row.id) ||
        (row.email && other.email.toLowerCase() === row.email.toLowerCase()) ||
        (nameKey(row.nom) !== '' && nameKey(other.nom) === nameKey(row.nom))
    );
    if (twin) merged[merged.indexOf(twin)] = mergeRows(twin, row);
    else merged.push(row);
  }

  const plan: ImportPlan = { create: [], update: [] };
  for (const row of merged) {
    const id = row.id || (row.email ? byEmail.get(row.email.toLowerCase()) : undefined) || byName.get(nameKey(row.nom));
    if (id) plan.update.push({ ...row, id });
    else if (row.nom) plan.create.push(row);
  }
  return plan;
}
