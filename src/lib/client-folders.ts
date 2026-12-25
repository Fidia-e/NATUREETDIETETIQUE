/**
 * Les dossiers Dropbox de Florie, un par client, places d'un coup dans son
 * espace avec leurs documents [Fidia, 2026-12-22, « il faut pouvoir les placer
 * dans son site »].
 *
 * Florie choisit le dossier qui contient tous ses clients ; le navigateur
 * donne chaque fichier avec son chemin (« Clients/Dupont Marie/test.pdf »).
 * Ici on en deduit qui recoit quoi, sans rien envoyer : elle voit d'abord ce
 * qui va se passer. Ce sont des donnees de sante, donc au moindre doute sur la
 * personne, on ne range pas a sa place. Fonctions pures, verifiees par
 * tests/client-folders.test.ts.
 */

import { nameKey, rowsFromNames } from './client-import';
import type { ClientRecord } from './client-records';

/** La meme limite que le serveur (MAX_DOCUMENT_BYTES, public/api/clients.php). */
export const MAX_DOCUMENT_BYTES = 15000000;

/** Ce que le serveur accepte (DOCUMENT_TYPES, public/api/clients.php). */
const ACCEPTED = /\.(pdf|jpe?g|png|webp|heic|heif|docx?)$/i;

/** Les fichiers que l'ordinateur ajoute tout seul : ni montres, ni comptes. */
const SYSTEM_FILE = /^(\.|~\$|desktop\.ini$|thumbs\.db$|icon\r?$)/i;

export interface FolderFile {
  /** Le chemin depuis le dossier choisi, avec son nom. */
  path: string;
  size: number;
}

export interface PlacedFile<T> {
  file: T;
  /** Le nom du document dans la fiche : il garde ses sous-dossiers. */
  name: string;
}

export interface FolderPerson<T> {
  key: string;
  nom: string;
  /** Les dossiers reunis dans cette fiche : plus d'un, Florie doit le voir. */
  folders: string[];
  /** La fiche qui existe deja, ou rien : elle sera creee. */
  id: string;
  /** Plusieurs fiches portent ce nom : on ne choisit pas a la place de Florie. */
  ambiguous: boolean;
  files: PlacedFile<T>[];
}

export interface FolderPlan<T> {
  people: FolderPerson<T>[];
  /** Ce qui ne sera pas range, et pourquoi. */
  skipped: { path: string; reason: string }[];
}

type KnownClient = Pick<ClientRecord, 'id' | 'nom'>;

/** Les fiches qui portent ce nom, dans un sens ou dans l'autre. */
export const clientsNamed = <C extends KnownClient>(clients: C[], key: string) =>
  clients.filter((client) => nameKey(client.nom) === key);

export function planFolders<T extends FolderFile>(files: T[], clients: KnownClient[]): FolderPlan<T> {
  // macOS decompose les accents dans les noms de fichiers : on les recompose
  const entries = files
    .map((file) => ({ file, parts: file.path.normalize('NFC').split('/').filter(Boolean) }))
    .filter(({ parts }) => parts.length > 0 && !parts.some((part) => SYSTEM_FILE.test(part)));

  // Aucun sous-dossier : Florie a choisi le dossier d'une seule personne
  const single = entries.every(({ parts }) => parts.length <= 2);
  const people = new Map<string, FolderPerson<T>>();
  const plan: FolderPlan<T> = { people: [], skipped: [] };

  for (const { file, parts } of entries) {
    const shown = parts.slice(1).join('/') || parts[0];
    const inside = single ? parts.slice(1) : parts.slice(2);
    const folder = single ? parts[0] : parts[1];
    if (inside.length === 0) {
      plan.skipped.push({ path: shown, reason: 'il n’est dans le dossier de personne' });
      continue;
    }
    const nom = rowsFromNames(folder)[0]?.nom ?? '';
    const key = nameKey(nom);
    if (key === '') {
      plan.skipped.push({ path: shown, reason: 'son dossier ne porte pas de nom' });
      continue;
    }
    let person = people.get(key);
    if (!person) {
      const known = clientsNamed(clients, key);
      person = { key, nom, folders: [], id: known.length === 1 ? known[0].id : '', ambiguous: known.length > 1, files: [] };
      people.set(key, person);
    }
    if (!person.folders.includes(folder)) person.folders.push(folder);
    if (!ACCEPTED.test(parts.at(-1)!)) {
      plan.skipped.push({ path: shown, reason: 'seuls les PDF, les photos et les documents Word sont acceptés' });
    } else if (file.size > MAX_DOCUMENT_BYTES) {
      plan.skipped.push({ path: shown, reason: 'il dépasse 15 Mo' });
    } else if (file.size === 0) {
      plan.skipped.push({ path: shown, reason: 'il est vide' });
    } else {
      person.files.push({ file, name: inside.join(' - ') });
    }
  }
  plan.people = [...people.values()].sort((a, b) => a.nom.localeCompare(b.nom, 'fr'));
  return plan;
}
