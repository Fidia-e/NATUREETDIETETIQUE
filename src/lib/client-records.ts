/**
 * Les fiches clients de Florie, cote espace admin : ce qu'une fiche porte, et
 * les trois listes « à relancer » qui s'en deduisent [proposition du
 * 2026-12-05, « Ta liste à relancer, faite pour toi »].
 *
 * Fonctions pures, sans navigateur ni serveur : tests/client-records.test.ts
 * les verifie sur des dates fixes. Le serveur (public/api/fiches.php) garde
 * les memes noms de champs.
 */

export type Subscription = '' | 'en-cours' | 'arrete';

/** Les trois listes a relancer, et ce qu'une relance vient regler. */
export type FollowUpKey = 'controle' | 'abonnement' | 'silence';

export interface Relance {
  /** AAAA-MM-JJ */
  date: string;
  /** La liste depuis laquelle Florie a relance, ou rien pour un envoi libre. */
  motif: FollowUpKey | '';
  canal: 'email' | 'whatsapp';
}

export interface ClientRecord {
  id: string;
  nom: string;
  prenom: string;
  telephone: string;
  email: string;
  /** Les dates sont toutes au format AAAA-MM-JJ, ou vides quand on ne sait pas. */
  clienteDepuis: string;
  dernierContact: string;
  abonnement: Subscription;
  abonnementArret: string;
  /** Les BalanceTests faits, du plus ancien au plus recent. */
  tests: string[];
  relances: Relance[];
  /** La date a laquelle la personne a demande a ne plus recevoir d'e-mails. */
  desinscrit: string;
  /** Date et heure ISO de creation de la fiche. */
  cree: string;
  /** « import » pour une fiche reprise d'Outlook, de l'agenda ou d'un tableau. */
  origine: string;
  /** L'identifiant de la fiche qui l'a parrainee, ou rien [Fidia, 2026-12-22]. */
  parrain?: string;
}

/**
 * Le test de controle se fait quatre mois apres le BalanceTest : c'est ce
 * qu'annoncent l'accueil et la page accompagnement.
 */
export const CONTROL_TEST_MONTHS = 4;

/** Sans nouvelles depuis un an : la troisieme liste. */
export const SILENCE_MONTHS = 12;

export const FOLLOW_UPS: Record<FollowUpKey, { title: string; hint: string }> = {
  controle: {
    title: 'Tests de contrôle à proposer',
    hint: `Leur dernier BalanceTest date de plus de ${CONTROL_TEST_MONTHS} mois.`,
  },
  abonnement: {
    title: 'Abonnements arrêtés',
    hint: 'Elles ou ils ont arrêté leur abonnement.',
  },
  silence: {
    title: 'Sans nouvelles depuis un an',
    hint: 'Aucun contact, aucun test ni aucune relance depuis plus d’un an.',
  },
};

const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;

export const isIsoDay = (value: unknown): value is string => {
  if (typeof value !== 'string' || !ISO_DAY.test(value)) return false;
  const [year, month, day] = value.split('-').map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
};

/** Le jour local, au format AAAA-MM-JJ : celui que voit Florie. */
export const isoDay = (date: Date) =>
  `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;

/** Ajoute des mois a un jour, en restant au dernier jour d'un mois plus court. */
export function addMonths(day: string, months: number): string {
  const [year, month, date] = day.split('-').map(Number);
  const target = new Date(Date.UTC(year, month - 1 + months, 1));
  const lastDay = new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0)).getUTCDate();
  target.setUTCDate(Math.min(date, lastDay));
  return target.toISOString().slice(0, 10);
}

/** Le plus recent de plusieurs jours, vides ignores. */
const latest = (days: string[]) => days.filter(isIsoDay).sort().at(-1) ?? '';

export const lastTest = (client: ClientRecord) => latest(client.tests);

/** Le jour ou le test de controle devient a proposer, s'il y a eu un test. */
export function controlTestDue(client: ClientRecord): string {
  const test = lastTest(client);
  return test ? addMonths(test, CONTROL_TEST_MONTHS) : '';
}

/**
 * Les dernieres nouvelles connues : le dernier contact, le dernier test, la
 * derniere relance, ou le debut du suivi. Une fiche creee dans l'espace (un
 * bilan, un nouveau dossier) compte aussi : c'est un contact. Une fiche
 * importee, non, puisque l'import ne dit rien de la personne.
 */
export function lastNews(client: ClientRecord): string {
  return latest([
    client.dernierContact,
    client.clienteDepuis,
    ...client.tests,
    ...client.relances.map((relance) => relance.date),
    client.origine === 'import' ? '' : client.cree.slice(0, 10),
  ]);
}

export interface FollowUpItem {
  client: ClientRecord;
  /** Depuis quand la personne est dans cette liste. Vide si on ne sait pas. */
  since: string;
  /** La relance qui l'a sortie de la liste, s'il y en a une. */
  relancee: string;
}

export interface FollowUpList {
  key: FollowUpKey;
  /** A relancer, le plus ancien en haut. */
  todo: FollowUpItem[];
  /** Deja relances : ils reviennent en haut si leur situation change. */
  done: FollowUpItem[];
}

/** La derniere relance faite pour cette liste depuis `since`. */
function relanceSince(client: ClientRecord, key: FollowUpKey, since: string): string {
  return latest(
    client.relances
      // Toute relance donne des nouvelles ; pour les deux autres listes, il faut la bonne.
      .filter((relance) => key === 'silence' || relance.motif === key)
      .filter((relance) => relance.date >= since)
      .map((relance) => relance.date)
  );
}

/** Pour une liste, la date d'entree de la personne, ou null si elle n'y est pas. */
function entry(client: ClientRecord, key: FollowUpKey, today: string): string | null {
  if (key === 'controle') {
    const due = controlTestDue(client);
    return due && due <= today ? due : null;
  }
  if (key === 'abonnement') {
    return client.abonnement === 'arrete' ? client.abonnementArret : null;
  }
  const news = lastNews(client);
  // Rien de connu du tout : on ne la range pas d'office parmi les silences.
  if (!news) return null;
  const since = addMonths(news, SILENCE_MONTHS);
  return since <= today ? since : null;
}

/** Les trois listes, telles que Florie les trouve en ouvrant son espace ce jour-la. */
export function followUps(clients: ClientRecord[], today: string): FollowUpList[] {
  return (Object.keys(FOLLOW_UPS) as FollowUpKey[]).map((key) => {
    const list: FollowUpList = { key, todo: [], done: [] };
    for (const client of clients) {
      const since = entry(client, key, today);
      if (since === null) continue;
      // Pour le silence, la relance elle-meme est une nouvelle : la personne sort deja par lastNews.
      const relancee = key === 'silence' ? '' : relanceSince(client, key, since);
      (relancee ? list.done : list.todo).push({ client, since, relancee });
    }
    // Le plus ancien d'abord : c'est lui qui attend depuis le plus longtemps.
    list.todo.sort((a, b) => (a.since || '0').localeCompare(b.since || '0') || a.client.nom.localeCompare(b.client.nom, 'fr'));
    list.done.sort((a, b) => b.relancee.localeCompare(a.relancee));
    return list;
  });
}

/** Le prenom pour les messages : celui de la fiche, sinon le premier mot du nom. */
export const firstName = (client: Pick<ClientRecord, 'prenom' | 'nom'>) =>
  client.prenom.trim() || client.nom.trim().split(/\s+/)[0] || '';

/**
 * Le message de Florie, pour une personne : {prénom} et {nom} sont remplaces.
 * Avec ou sans accent, en majuscules ou non : Florie ne doit pas avoir a s'en soucier.
 */
export function fillMessage(text: string, client: Pick<ClientRecord, 'prenom' | 'nom'>): string {
  return text
    .replace(/\{\s*pr[ée]nom\s*\}/giu, firstName(client))
    .replace(/\{\s*nom\s*\}/giu, client.nom.trim());
}

/**
 * Un numero pour WhatsApp : l'indicatif du pays, puis le numero, sans le 0
 * initial. Un numero suisse ecrit a la suisse (079 ...) prend le 41.
 * null quand ce n'est pas un numero de telephone.
 */
export function whatsappNumber(phone: string): string | null {
  const trimmed = phone.trim();
  let digits = trimmed.replace(/\D/g, '');
  if (trimmed.startsWith('+')) {
    // +41 (0)79 : le zero entre parentheses ne se compose pas depuis l'etranger
    digits = trimmed.replace(/\(0\)/, '').replace(/\D/g, '');
  } else if (digits.startsWith('00')) {
    digits = digits.slice(2);
  } else if (digits.startsWith('0')) {
    digits = `41${digits.slice(1)}`;
  } else if (digits.length < 11) {
    // Ni indicatif ni 0 : un numero tronque, qu'on ne devine pas
    return null;
  }
  return digits.length >= 9 && digits.length <= 15 ? digits : null;
}

/** Le lien qui ouvre WhatsApp, message deja ecrit, sur la conversation de la personne. */
export function whatsappLink(phone: string, text: string): string | null {
  const number = whatsappNumber(phone);
  return number ? `https://wa.me/${number}?text=${encodeURIComponent(text)}` : null;
}

// ---- La liste des clients ----------------------------------------------

const MONTHS = [
  'janvier', 'février', 'mars', 'avril', 'mai', 'juin',
  'juillet', 'août', 'septembre', 'octobre', 'novembre', 'décembre',
];

/** « mars 2021 », pour dire depuis quand : le jour n'apprend rien de plus. */
export function monthText(day: string): string {
  if (!isIsoDay(day)) return '';
  return `${MONTHS[Number(day.slice(5, 7)) - 1]} ${day.slice(0, 4)}`;
}

/** « 3 décembre 2026 », sans passer par la langue du navigateur. */
export function dayText(day: string): string {
  if (!isIsoDay(day)) return '';
  return `${Number(day.slice(8, 10))} ${monthText(day)}`;
}

/** Sans majuscules ni accents, pour chercher « chloe » et trouver Chloé. */
const fold = (text: string) =>
  text.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();

/**
 * La recherche de la liste : un bout du nom, du prénom ou de l'e-mail, ou
 * quelques chiffres du téléphone, écrits avec ou sans espaces, avec 0 ou +41.
 */
export function matchesSearch(client: Pick<ClientRecord, 'nom' | 'prenom' | 'email' | 'telephone'>, query: string): boolean {
  const wanted = fold(query.trim());
  if (wanted === '') return true;
  const words = wanted.split(/\s+/);
  const text = fold(`${client.nom} ${client.prenom} ${client.email}`);
  if (words.every((word) => text.includes(word))) return true;

  // Un numero : au moins trois chiffres, et rien d'autre que des signes de numero
  if (!/^[\d\s+().\-/]+$/.test(wanted)) return false;
  let digits = wanted.replace(/\D/g, '');
  if (digits.length < 3) return false;
  const phone = whatsappNumber(client.telephone) ?? client.telephone.replace(/\D/g, '');
  if (phone.includes(digits)) return true;
  // « 079 123 » se cherche dans 4179123… : le 0 du debut vaut l'indicatif
  if (digits.startsWith('0') && !digits.startsWith('00')) digits = `41${digits.slice(1)}`;
  return phone.includes(digits);
}

/**
 * Ce que la liste dit de chaque personne, sous son nom [proposition du
 * 2026-12-05]. « suivi depuis » plutot que « cliente depuis » : la liste
 * compte aussi des hommes.
 */
export function clientDetails(client: ClientRecord & { documents?: number }): string[] {
  const details: string[] = [];
  if (isIsoDay(client.clienteDepuis)) details.push(`suivi depuis ${monthText(client.clienteDepuis)}`);
  const news = lastNews(client);
  if (news) details.push(`dernier contact le ${dayText(news)}`);
  if (client.abonnement === 'en-cours') details.push('abonnement en cours');
  if (client.abonnement === 'arrete') details.push('abonnement arrêté');
  const tests = client.tests.filter(isIsoDay).length;
  if (tests > 0) details.push(tests === 1 ? '1 test' : `${tests} tests`);
  if (client.documents) details.push(client.documents === 1 ? '1 document' : `${client.documents} documents`);
  if (client.desinscrit) details.push('plus d’e-mails groupés');
  return details;
}

// ---- Les parrainages -----------------------------------------------------

type Sponsored = Pick<ClientRecord, 'id' | 'nom' | 'parrain'>;

/** Les personnes que celle-ci a parrainees. */
export const sponsoredBy = <C extends Sponsored>(id: string, clients: C[]) =>
  clients.filter((client) => id !== '' && client.parrain === id);

/**
 * Qui peut avoir parraine cette personne : tout le monde, sauf elle-meme et
 * celles qui viennent d'elle, sinon la chaine tournerait en rond. Le serveur
 * refuse la meme chose.
 */
export function sponsorChoices<C extends Sponsored>(id: string, clients: C[]): C[] {
  const parents = new Map(clients.map((client) => [client.id, client.parrain ?? '']));
  const comesFrom = (start: string) => {
    const seen = new Set<string>();
    for (let current = start; current !== '' && !seen.has(current); current = parents.get(current) ?? '') {
      if (current === id) return true;
      seen.add(current);
    }
    return false;
  };
  return clients.filter((client) => id === '' || !comesFrom(client.id));
}

/** Ce que la liste dit des parrainages. Sans accord au feminin ni au masculin. */
export function sponsorDetails(client: Sponsored, clients: Sponsored[]): string[] {
  const sponsor = clients.find((other) => other.id === client.parrain);
  const count = sponsoredBy(client.id, clients).length;
  return [
    sponsor ? `parrainage : ${sponsor.nom}` : '',
    count === 1 ? 'a parrainé 1 personne' : count > 1 ? `a parrainé ${count} personnes` : '',
  ].filter(Boolean);
}
