import { describe, expect, it } from 'vitest';
import {
  CONTROL_TEST_MONTHS,
  addMonths,
  clientDetails,
  controlTestDue,
  dayText,
  fillMessage,
  firstName,
  followUps,
  isIsoDay,
  lastNews,
  matchesSearch,
  monthText,
  whatsappLink,
  whatsappNumber,
  type ClientRecord,
  type FollowUpKey,
} from '../src/lib/client-records';

/**
 * Les listes a relancer [proposition du 2026-12-05, « Ta liste à relancer,
 * faite pour toi »] : tests de controle a proposer, abonnements arretes,
 * sans nouvelles depuis un an. Toujours sur une date fixe.
 */
const TODAY = '2026-12-16';

let counter = 0;
function client(overrides: Partial<ClientRecord> = {}): ClientRecord {
  counter += 1;
  return {
    id: `id-${counter}`,
    nom: `Personne ${counter}`,
    prenom: '',
    telephone: '',
    email: '',
    clienteDepuis: '',
    dernierContact: '',
    abonnement: '',
    abonnementArret: '',
    tests: [],
    relances: [],
    desinscrit: '',
    // Une fiche creee il y a longtemps, hors import : elle compte comme contact
    cree: '2020-01-01T10:00:00+01:00',
    origine: '',
    ...overrides,
  };
}

const list = (clients: ClientRecord[], key: FollowUpKey, today = TODAY) =>
  followUps(clients, today).find((item) => item.key === key)!;
const names = (items: { client: ClientRecord }[]) => items.map((item) => item.client.nom);

describe('les dates', () => {
  it('ajoute des mois sans deborder sur le mois suivant', () => {
    expect(addMonths('2026-01-31', 1)).toBe('2026-02-28');
    expect(addMonths('2024-01-31', 1)).toBe('2024-02-29');
    expect(addMonths('2026-08-15', 4)).toBe('2026-12-15');
    expect(addMonths('2025-12-16', 12)).toBe('2026-12-16');
  });

  it('ne reconnait que les jours qui existent', () => {
    expect(isIsoDay('2026-02-28')).toBe(true);
    expect(isIsoDay('2026-02-30')).toBe(false);
    expect(isIsoDay('16.12.2026')).toBe(false);
    expect(isIsoDay('')).toBe(false);
  });

  it('prend le delai du site : le controle quatre mois apres le BalanceTest', () => {
    expect(CONTROL_TEST_MONTHS).toBe(4);
    expect(controlTestDue(client({ tests: ['2026-03-01', '2026-08-10'] }))).toBe('2026-12-10');
    expect(controlTestDue(client())).toBe('');
  });
});

describe('les tests de controle a proposer', () => {
  it('liste ceux dont le dernier test a plus de quatre mois, le plus ancien en haut', () => {
    const lists = [
      client({ nom: 'Recent', tests: ['2026-10-01'] }),
      client({ nom: 'Ancien', tests: ['2025-01-10'] }),
      client({ nom: 'Pile aujourd’hui', tests: ['2026-08-16'] }),
      client({ nom: 'Deux tests, le dernier recent', tests: ['2025-01-10', '2026-11-01'] }),
      client({ nom: 'Sans test' }),
    ];
    expect(names(list(lists, 'controle').todo)).toEqual(['Ancien', 'Pile aujourd’hui']);
  });

  it('sort la personne relancee pour son controle, et la fait revenir a un nouveau test', () => {
    const relancee = client({
      nom: 'Relancée',
      tests: ['2026-01-05'],
      relances: [{ date: '2026-06-01', motif: 'controle', canal: 'email' }],
    });
    const result = list([relancee], 'controle');
    expect(result.todo).toEqual([]);
    expect(result.done[0].relancee).toBe('2026-06-01');

    // Un nouveau test, puis quatre mois : elle revient, l'ancienne relance ne compte plus
    relancee.tests.push('2026-07-01');
    expect(names(list([relancee], 'controle', '2026-11-02').todo)).toEqual(['Relancée']);
  });

  it('ne compte pas une relance faite pour une autre raison', () => {
    const other = client({
      tests: ['2026-01-05'],
      relances: [{ date: '2026-06-01', motif: 'abonnement', canal: 'whatsapp' }],
    });
    expect(list([other], 'controle').todo).toHaveLength(1);
  });

  it('ne compte pas une relance faite avant que le controle soit du', () => {
    const early = client({
      tests: ['2026-01-05'],
      relances: [{ date: '2026-02-01', motif: 'controle', canal: 'email' }],
    });
    expect(list([early], 'controle').todo).toHaveLength(1);
  });
});

describe('les abonnements arretes', () => {
  it('liste les abonnements arretes, avec ou sans date', () => {
    const result = list(
      [
        client({ nom: 'Arrêt daté', abonnement: 'arrete', abonnementArret: '2026-09-01' }),
        client({ nom: 'Arrêt sans date', abonnement: 'arrete' }),
        client({ nom: 'En cours', abonnement: 'en-cours' }),
      ],
      'abonnement'
    );
    expect(names(result.todo)).toEqual(['Arrêt sans date', 'Arrêt daté']);
  });

  it('sort la personne relancee apres son arret', () => {
    const result = list(
      [
        client({
          abonnement: 'arrete',
          abonnementArret: '2026-09-01',
          relances: [{ date: '2026-10-01', motif: 'abonnement', canal: 'email' }],
        }),
      ],
      'abonnement'
    );
    expect(result.todo).toEqual([]);
    expect(result.done).toHaveLength(1);
  });
});

describe('sans nouvelles depuis un an', () => {
  it('prend la plus recente des nouvelles : contact, test, relance ou debut du suivi', () => {
    expect(
      lastNews(
        client({
          dernierContact: '2024-05-01',
          tests: ['2025-02-01'],
          relances: [{ date: '2025-06-01', motif: '', canal: 'email' }],
          cree: '2023-01-01T00:00:00+01:00',
        })
      )
    ).toBe('2025-06-01');
  });

  it('liste ceux dont les dernieres nouvelles ont plus d’un an', () => {
    const result = list(
      [
        client({ nom: 'Silencieuse', dernierContact: '2025-03-01' }),
        client({ nom: 'Vue cette année', dernierContact: '2026-03-01' }),
        client({ nom: 'Relancée cette année', dernierContact: '2024-01-01', relances: [{ date: '2026-02-01', motif: '', canal: 'email' }] }),
      ],
      'silence'
    );
    expect(names(result.todo)).toEqual(['Silencieuse']);
  });

  it('compte la creation d’un dossier comme un contact, mais pas un import', () => {
    const fromBilan = client({ nom: 'Venue par le bilan', cree: '2026-11-01T09:00:00+01:00' });
    const imported = client({ nom: 'Importée', cree: '2026-12-01T09:00:00+01:00', origine: 'import', dernierContact: '2023-04-01' });
    const unknown = client({ nom: 'Importée sans date', cree: '2026-12-01T09:00:00+01:00', origine: 'import' });
    expect(names(list([fromBilan, imported, unknown], 'silence').todo)).toEqual(['Importée']);
  });
});

describe('les messages', () => {
  it('remplace {prénom} et {nom}, avec ou sans accent', () => {
    const marie = { prenom: 'Marie', nom: 'Marie Dupont' };
    expect(fillMessage('Bonjour {prénom},', marie)).toBe('Bonjour Marie,');
    expect(fillMessage('Bonjour {Prenom} ({ nom })', marie)).toBe('Bonjour Marie (Marie Dupont)');
  });

  it('prend le premier mot du nom quand le prenom manque', () => {
    expect(firstName({ prenom: '', nom: 'Hélène Martin' })).toBe('Hélène');
    expect(firstName({ prenom: ' Léa ', nom: 'Martin Léa' })).toBe('Léa');
  });
});

describe('WhatsApp', () => {
  it('compose le numero international, comme le demande wa.me', () => {
    expect(whatsappNumber('079 634 05 23')).toBe('41796340523');
    expect(whatsappNumber('+41 79 634 05 23')).toBe('41796340523');
    expect(whatsappNumber('+41 (0)79 634 05 23')).toBe('41796340523');
    expect(whatsappNumber('0041 79 634 05 23')).toBe('41796340523');
    expect(whatsappNumber('+33 6 12 34 56 78')).toBe('33612345678');
    expect(whatsappNumber('41796340523')).toBe('41796340523');
  });

  it('refuse ce qui n’est pas un numero complet', () => {
    expect(whatsappNumber('')).toBeNull();
    expect(whatsappNumber('796340523')).toBeNull();
    expect(whatsappNumber('appelez-moi')).toBeNull();
  });

  it('ouvre la conversation avec le message deja ecrit', () => {
    expect(whatsappLink('079 634 05 23', 'Bonjour Marie, à jeudi ?')).toBe(
      'https://wa.me/41796340523?text=Bonjour%20Marie%2C%20%C3%A0%20jeudi%20%3F'
    );
    expect(whatsappLink('', 'Bonjour')).toBeNull();
  });
});

describe('la liste des clients', () => {
  it('ecrit les dates en francais, sans dependre du navigateur', () => {
    expect(monthText('2021-03-09')).toBe('mars 2021');
    expect(dayText('2026-12-03')).toBe('3 décembre 2026');
    expect(dayText('2026-08-01')).toBe('1 août 2026');
    expect(dayText('')).toBe('');
  });

  it('dit sous le nom depuis quand, le dernier contact, l abonnement et les tests', () => {
    const anne = client({
      clienteDepuis: '2021-03-09',
      dernierContact: '2026-05-02',
      abonnement: 'en-cours',
      tests: ['2025-01-10', '2026-04-20'],
    });
    expect(clientDetails({ ...anne, documents: 1 })).toEqual([
      'suivi depuis mars 2021',
      'dernier contact le 2 mai 2026',
      'abonnement en cours',
      '2 tests',
      '1 document',
    ]);
  });

  it('dit quand la personne ne veut plus d e-mails groupes', () => {
    const details = clientDetails(client({ desinscrit: '2026-11-02', abonnement: 'arrete' }));
    expect(details).toContain('abonnement arrêté');
    expect(details).toContain('plus d’e-mails groupés');
  });

  it('ne dit rien de ce qu elle ne sait pas', () => {
    expect(clientDetails(client({ origine: 'import' }))).toEqual([]);
  });

  const chloe = { nom: 'Chloé Martin', prenom: 'Chloé', email: 'chloe.m@exemple.ch', telephone: '079 123 45 67' };

  it('trouve un nom sans accents ni majuscules, mots dans le desordre', () => {
    expect(matchesSearch(chloe, 'chloe')).toBe(true);
    expect(matchesSearch(chloe, 'MARTIN chloé')).toBe(true);
    expect(matchesSearch(chloe, 'martine')).toBe(false);
    expect(matchesSearch(chloe, '')).toBe(true);
  });

  it('trouve une adresse e-mail', () => {
    expect(matchesSearch(chloe, 'chloe.m@')).toBe(true);
  });

  it('trouve un numero ecrit de toutes les facons', () => {
    expect(matchesSearch(chloe, '079 123')).toBe(true);
    expect(matchesSearch(chloe, '0791234567')).toBe(true);
    expect(matchesSearch(chloe, '+41 79 123 45 67')).toBe(true);
    expect(matchesSearch(chloe, '45 67')).toBe(true);
    expect(matchesSearch(chloe, '078')).toBe(false);
    // Deux chiffres ne suffisent pas : tout le monde aurait un 4 et un 5
    expect(matchesSearch(chloe, '45')).toBe(false);
  });
});
