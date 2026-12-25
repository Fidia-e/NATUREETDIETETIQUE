/**
 * « Ton dossier écrit en un clic » [proposition du 2026-12-05] : les notes
 * que Florie prend en lisant le rapport du BalanceTest, versees dans son
 * modele, deviennent le dossier qu'elle envoie ou imprime.
 *
 * Le modele est a elle : il se reprend de son document Word, et se modifie
 * dans son espace. Il ne contient ici que la place des notes : aucun texte
 * n'est ecrit a sa place.
 *
 * L'ecriture reste simple, la meme que dans ses notes :
 *   ## Un intertitre
 *   - un point de liste
 *   une ligne vide entre deux paragraphes
 *   **en gras**
 *
 * Fonctions pures, verifiees par tests/written-report.test.ts.
 */

import { fillMessage, type ClientRecord } from './client-records';

/** Le modele de depart, tant que Florie n'a pas recopie le sien. */
export const DEFAULT_MODEL = '{notes}';

export type Inline = { text: string; bold: boolean };

export type Block =
  | { kind: 'heading'; text: Inline[] }
  | { kind: 'paragraph'; lines: Inline[][] }
  | { kind: 'list'; items: Inline[][] };

/** Le texte du dossier : le modele, avec les notes, le prenom, le nom et la date. */
export function fillReport(model: string, notes: string, client: Pick<ClientRecord, 'prenom' | 'nom'>, date: string): string {
  const withNotes = (model.trim() === '' ? DEFAULT_MODEL : model).replace(/\{\s*notes\s*\}/giu, () => notes.trim());
  return fillMessage(withNotes, client).replace(/\{\s*date\s*\}/giu, date);
}

/** « du **fer** et du zinc » en morceaux, gras ou non. */
export function inline(text: string): Inline[] {
  const parts: Inline[] = [];
  text.split(/(\*\*[^*]+\*\*)/).forEach((part) => {
    if (part === '') return;
    const bold = part.startsWith('**') && part.endsWith('**') && part.length > 4;
    parts.push({ text: bold ? part.slice(2, -2) : part, bold });
  });
  return parts;
}

/** Le texte en blocs : intertitres, listes et paragraphes. */
export function reportBlocks(text: string): Block[] {
  const blocks: Block[] = [];
  let paragraph: Inline[][] = [];
  let list: Inline[][] = [];
  const flush = () => {
    if (paragraph.length) blocks.push({ kind: 'paragraph', lines: paragraph });
    if (list.length) blocks.push({ kind: 'list', items: list });
    paragraph = [];
    list = [];
  };
  for (const raw of text.replace(/\r\n?/g, '\n').split('\n')) {
    const line = raw.trim();
    if (line === '') {
      flush();
    } else if (/^#{1,3}\s+/.test(line)) {
      flush();
      blocks.push({ kind: 'heading', text: inline(line.replace(/^#{1,3}\s+/, '')) });
    } else if (/^[-*•]\s+/.test(line)) {
      if (paragraph.length) flush();
      list.push(inline(line.replace(/^[-*•]\s+/, '')));
    } else {
      if (list.length) flush();
      paragraph.push(inline(line));
    }
  }
  flush();
  return blocks;
}
