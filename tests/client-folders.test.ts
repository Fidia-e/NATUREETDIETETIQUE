import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { MAX_DOCUMENT_BYTES, planFolders } from '../src/lib/client-folders';
import { sponsorChoices, sponsorDetails, sponsoredBy } from '../src/lib/client-records';

/**
 * Les dossiers Dropbox de Florie, un par client, et les parrainages
 * [Fidia, 2026-12-22]. Des donnees de sante : un document ne doit jamais
 * arriver dans la fiche de quelqu'un d'autre.
 */

const file = (path: string, size = 1000) => ({ path, size });

describe('les dossiers Dropbox', () => {
  it('fait une personne par dossier, et garde les sous-dossiers dans le nom du document', () => {
    const plan = planFolders(
      [file('Clients/Dupont Marie/test.pdf'), file('Clients/Dupont Marie/2024/photo.JPG'), file('Clients/Exemple Anne/dossier.docx')],
      []
    );
    expect(plan.people.map((person) => [person.nom, person.files.map((entry) => entry.name)])).toEqual([
      ['Dupont Marie', ['test.pdf', '2024 - photo.JPG']],
      ['Exemple Anne', ['dossier.docx']],
    ]);
    expect(plan.skipped).toEqual([]);
  });

  it('retrouve la fiche existante, dans les deux sens et avec les accents de macOS', () => {
    const plan = planFolders([file(`Clients/${'Zoé Dupré'.normalize('NFD')}/a.pdf`)], [{ id: 'z', nom: 'Dupré Zoé' }]);
    expect(plan.people[0]).toMatchObject({ id: 'z', nom: 'Zoé Dupré', ambiguous: false });
  });

  it('ne choisit pas entre deux fiches du meme nom', () => {
    const plan = planFolders([file('Clients/Dupont Marie/a.pdf')], [{ id: '1', nom: 'Marie Dupont' }, { id: '2', nom: 'Dupont Marie' }]);
    expect(plan.people[0]).toMatchObject({ id: '', ambiguous: true });
  });

  it('dit quels dossiers il reunit dans une seule fiche', () => {
    const plan = planFolders([file('Clients/Dupont Marie/a.pdf'), file('Clients/Marie Dupont - 2023/b.pdf')], []);
    expect(plan.people).toHaveLength(1);
    expect(plan.people[0].folders).toEqual(['Dupont Marie', 'Marie Dupont - 2023']);
  });

  it('comprend le dossier d’une seule personne', () => {
    const plan = planFolders([file('Dupont Marie/a.pdf'), file('Dupont Marie/b.pdf')], []);
    expect(plan.people).toHaveLength(1);
    expect(plan.people[0].files).toHaveLength(2);
  });

  it('laisse de cote ce qui ne se range pas, et le dit', () => {
    const plan = planFolders(
      [
        file('Clients/liste.pdf'),
        file('Clients/2024/a.pdf'),
        file('Clients/Dupont Marie/tableau.xlsx'),
        file('Clients/Dupont Marie/lourd.pdf', MAX_DOCUMENT_BYTES + 1),
        file('Clients/Dupont Marie/vide.pdf', 0),
        file('Clients/Dupont Marie/.DS_Store'),
        file('Clients/Dupont Marie/~$dossier.docx'),
      ],
      []
    );
    expect(plan.people.map((person) => person.files.length)).toEqual([0]);
    expect(plan.skipped.map(({ path }) => path)).toEqual([
      'liste.pdf',
      '2024/a.pdf',
      'Dupont Marie/tableau.xlsx',
      'Dupont Marie/lourd.pdf',
      'Dupont Marie/vide.pdf',
    ]);
  });

  it('a la meme limite de poids que le serveur', () => {
    const server = readFileSync(join(__dirname, '../public/api/clients.php'), 'utf-8');
    expect(server).toContain(`const MAX_DOCUMENT_BYTES = ${MAX_DOCUMENT_BYTES};`);
  });
});

describe('les parrainages', () => {
  const clients = [
    { id: 'a', nom: 'Anne', parrain: '' },
    { id: 'b', nom: 'Bruno', parrain: 'a' },
    { id: 'c', nom: 'Chloé', parrain: 'b' },
    { id: 'd', nom: 'David' },
  ];

  it('propose tout le monde, sauf soi-meme et ceux qui viennent de soi', () => {
    expect(sponsorChoices('a', clients).map(({ id }) => id)).toEqual(['d']);
    expect(sponsorChoices('c', clients).map(({ id }) => id)).toEqual(['a', 'b', 'd']);
    expect(sponsorChoices('', clients)).toHaveLength(4);
  });

  it('retrouve les personnes parrainees et le dit dans la liste', () => {
    expect(sponsoredBy('a', clients).map(({ id }) => id)).toEqual(['b']);
    expect(sponsoredBy('', clients)).toEqual([]);
    expect(sponsorDetails(clients[1], clients)).toEqual(['parrainage : Anne', 'a parrainé 1 personne']);
    expect(sponsorDetails(clients[3], clients)).toEqual([]);
  });
});
