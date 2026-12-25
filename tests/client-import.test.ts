import { describe, expect, it } from 'vitest';
import {
  TABLE_COLUMNS,
  blankTable,
  decodeText,
  nameKey,
  parseCsv,
  parseDate,
  parseDates,
  parseIcs,
  parseSubscription,
  planImport,
  rowsFromEvents,
  rowsFromNames,
  rowsFromTable,
  type ImportRow,
} from '../src/lib/client-import';

/**
 * « Tous tes clients, enfin réunis » : Outlook, l'agenda, Dropbox et le
 * tableau a completer, lus dans le navigateur avant tout enregistrement.
 */

describe('le CSV', () => {
  it('lit le point-virgule d’Excel, les guillemets et les retours a la ligne', () => {
    const table = parseCsv('﻿Nom;Notes\r\n"Dupont; Marie";"Deux lignes\r\net des ""guillemets"""\r\n\r\n');
    expect(table).toEqual([
      ['Nom', 'Notes'],
      ['Dupont; Marie', 'Deux lignes\r\net des "guillemets"'],
    ]);
  });

  it('lit la virgule d’Outlook', () => {
    expect(parseCsv('"First Name","Last Name"\n"Marie","Dupont"')).toEqual([
      ['First Name', 'Last Name'],
      ['Marie', 'Dupont'],
    ]);
  });

  it('lit un fichier en Windows-1252, comme les exports d’Outlook', () => {
    const latin = Uint8Array.from([0x48, 0xe9, 0x6c, 0xe8, 0x6e, 0x65]); // « Hélène »
    expect(decodeText(latin.buffer)).toBe('Hélène');
    expect(decodeText(new TextEncoder().encode('﻿Hélène').buffer)).toBe('Hélène');
  });
});

describe('les dates et l’abonnement', () => {
  it('lit les dates ecrites a la suisse ou exportees par un logiciel', () => {
    expect(parseDate('05.04.2023')).toBe('2023-04-05');
    expect(parseDate('5/4/2023')).toBe('2023-04-05');
    expect(parseDate('05.04.23')).toBe('2023-04-05');
    expect(parseDate('2023-04-05')).toBe('2023-04-05');
    expect(parseDate('2023-04-05 14:30')).toBe('2023-04-05');
    expect(parseDate('31.02.2023')).toBe('');
    expect(parseDate('bientôt')).toBe('');
  });

  it('lit plusieurs tests dans une meme case', () => {
    expect(parseDates('03.02.2024, 12.06.2024')).toEqual(['2024-02-03', '2024-06-12']);
    expect(parseDates('03.02.2024 et 12.06.2024')).toEqual(['2024-02-03', '2024-06-12']);
    expect(parseDates('03.02.2024 12.06.2024')).toEqual(['2024-02-03', '2024-06-12']);
  });

  it('comprend ce que Florie ecrit dans la colonne abonnement', () => {
    expect(parseSubscription('En cours')).toBe('en-cours');
    expect(parseSubscription('oui')).toBe('en-cours');
    expect(parseSubscription('Arrêté')).toBe('arrete');
    expect(parseSubscription('non')).toBe('arrete');
    expect(parseSubscription('résilié en mars')).toBe('arrete');
    expect(parseSubscription('')).toBe('');
    expect(parseSubscription('?')).toBe('');
  });
});

describe('les contacts d’Outlook', () => {
  it('reconnait l’export en francais', () => {
    const rows = rowsFromTable(
      parseCsv(
        [
          'Prénom;Deuxième prénom;Nom;Adresse de messagerie;Type de messagerie;Nom complet de l\'adresse de messagerie;Téléphone (domicile);Téléphone mobile;Télécopie (bureau)',
          'Marie;Anne;Dupont;Marie.Dupont@example.ch;SMTP;Marie Dupont (marie.dupont@example.ch);026 000 00 00;079 111 22 33;026 999 99 99',
        ].join('\n')
      )
    );
    expect(rows).toEqual([
      expect.objectContaining({
        prenom: 'Marie',
        nom: 'Marie Dupont',
        email: 'marie.dupont@example.ch',
        // Le portable d'abord : c'est lui qui recoit WhatsApp
        telephone: '079 111 22 33',
      }),
    ]);
  });

  it('reconnait l’export en anglais, sans prendre « Last Name » pour un dernier contact', () => {
    const rows = rowsFromTable(
      parseCsv(
        [
          'First Name,Middle Name,Last Name,E-mail Address,E-mail Display Name,Home Phone,Notes',
          'Léa,,Martin,lea@example.ch,Léa Martin,021 000 00 00,Vue au salon',
        ].join('\n')
      )
    );
    expect(rows[0]).toMatchObject({
      nom: 'Léa Martin',
      email: 'lea@example.ch',
      telephone: '021 000 00 00',
      dernierContact: '',
      notes: 'Vue au salon',
    });
  });

  it('ecarte les lignes sans nom ni adresse, et nomme une adresse seule', () => {
    const rows = rowsFromTable(parseCsv('Prénom;Nom;E-mail\n;;\n;;sans.nom@example.ch\n;;pas une adresse'));
    expect(rows.map((row) => row.nom)).toEqual(['sans.nom']);
  });
});

describe('le tableau a completer', () => {
  it('se telecharge vide, pret pour Excel', () => {
    const table = blankTable();
    expect(table.startsWith('﻿')).toBe(true);
    expect(parseCsv(table)).toEqual([[...TABLE_COLUMNS]]);
  });

  it('se relit tel que Florie l’a rempli', () => {
    const rows = rowsFromTable(
      parseCsv(
        `${TABLE_COLUMNS.join(';')}\n` +
          'Hélène;Martin;079 000 11 22;helene@example.ch;12.03.2021;02.10.2025;Arrêté;15.06.2025;"03.02.2024, 12.06.2024";Préfère le matin\n' +
          'Jean;Roux;;;;;;01.05.2025;;'
      )
    );
    expect(rows[0]).toEqual({
      nom: 'Hélène Martin',
      prenom: 'Hélène',
      telephone: '079 000 11 22',
      email: 'helene@example.ch',
      clienteDepuis: '2021-03-12',
      dernierContact: '2025-10-02',
      abonnement: 'arrete',
      abonnementArret: '2025-06-15',
      tests: ['2024-02-03', '2024-06-12'],
      notes: 'Préfère le matin',
    });
    // Une date d'arret dit a elle seule que l'abonnement est arrete
    expect(rows[1]).toMatchObject({ nom: 'Jean Roux', abonnement: 'arrete', abonnementArret: '2025-05-01' });
  });
});

describe('les dossiers Dropbox', () => {
  it('fait une fiche par nom colle, sans la date du dossier', () => {
    expect(rowsFromNames('Dupont Marie\n\n  Martin_Léa - 2023\nRoux Jean (2022)\n2024\n').map((row) => row.nom)).toEqual([
      'Dupont Marie',
      'Martin Léa',
      'Roux Jean',
    ]);
  });

  it('reconnait un nom dans les deux ordres, avec ou sans accent', () => {
    expect(nameKey('Dupont Marie')).toBe(nameKey('marie DUPONT'));
    expect(nameKey('Hélène Martin')).toBe(nameKey('Martin Helene'));
  });
});

describe('l’agenda', () => {
  const ICS = [
    'BEGIN:VCALENDAR',
    'BEGIN:VEVENT',
    'DTSTART;TZID=Europe/Zurich:20210312T090000',
    'SUMMARY:BalanceTest Marie Dupont',
    'END:VEVENT',
    'BEGIN:VEVENT',
    'DTSTART:20251002T140000Z',
    'SUMMARY:Suivi',
    'ATTENDEE;CN="Marie D.";ROLE=REQ-PARTICIPANT:mailto:Marie.Dupont@example.ch',
    'ORGANIZER;CN=Florie:mailto:fdeternod@deternodf.ch',
    'END:VEVENT',
    'BEGIN:VEVENT',
    'DTSTART;VALUE=DATE:20270115',
    'SUMMARY:Contrôle Marie Dupont',
    'END:VEVENT',
    'BEGIN:VEVENT',
    'DTSTART:20240501T080000Z',
    'SUMMARY:Rendez-vous avec Léa Mar',
    ' tin\\, premier bilan',
    'END:VEVENT',
    'BEGIN:VEVENT',
    'DTSTART:20240601T080000Z',
    'SUMMARY:Café avec Marie',
    'END:VEVENT',
    'END:VCALENDAR',
  ].join('\r\n');

  const clients = [
    { id: 'marie', nom: 'Marie Dupont', email: 'marie.dupont@example.ch' },
    { id: 'lea', nom: 'Léa Martin', email: '' },
    { id: 'jean', nom: 'Jean', email: '' },
    { id: 'florie', nom: 'Florie Test', email: 'fdeternod@deternodf.ch' },
  ];

  it('lit les evenements, lignes repliees comprises', () => {
    const events = parseIcs(ICS);
    expect(events).toHaveLength(5);
    expect(events[3].summary).toBe('Rendez-vous avec Léa Martin, premier bilan');
    expect(events[1].attendees).toEqual([
      { email: 'marie.dupont@example.ch', name: 'Marie D.' },
      { email: 'fdeternod@deternodf.ch', name: 'Florie' },
    ]);
  });

  it('date les fiches existantes, sans compter les rendez-vous a venir ni l’adresse de Florie', () => {
    const rows = rowsFromEvents(parseIcs(ICS), clients, '2026-12-16', ['fdeternod@deternodf.ch']);
    expect(rows).toEqual([
      expect.objectContaining({ id: 'marie', clienteDepuis: '2021-03-12', dernierContact: '2025-10-02' }),
      expect.objectContaining({ id: 'lea', clienteDepuis: '2024-05-01', dernierContact: '2024-05-01' }),
    ]);
  });
});

describe('ce que l’import va faire', () => {
  const row = (overrides: Partial<ImportRow>): ImportRow => ({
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
    ...overrides,
  });

  it('complete une fiche retrouvee par l’adresse, ou par le nom dans l’autre ordre', () => {
    const plan = planImport(
      [
        row({ nom: 'Marie Dupont-Autre', email: 'MARIE@example.ch' }),
        row({ nom: 'Martin Léa' }),
        row({ nom: 'Jean Neuf' }),
      ],
      [
        { id: 'marie', nom: 'Marie Dupont', email: 'marie@example.ch' },
        { id: 'lea', nom: 'Léa Martin', email: '' },
      ]
    );
    expect(plan.update.map((item) => item.id)).toEqual(['marie', 'lea']);
    expect(plan.create.map((item) => item.nom)).toEqual(['Jean Neuf']);
  });

  it('reunit les lignes d’une meme personne venues de deux sources', () => {
    const plan = planImport(
      [
        row({ nom: 'Dupont Marie', tests: ['2024-01-01'], dernierContact: '2024-02-01' }),
        row({ nom: 'Marie Dupont', email: 'marie@example.ch', tests: ['2024-06-01'], dernierContact: '2023-01-01', clienteDepuis: '2022-01-01' }),
      ],
      []
    );
    expect(plan.create).toEqual([
      expect.objectContaining({
        nom: 'Dupont Marie',
        email: 'marie@example.ch',
        tests: ['2024-01-01', '2024-06-01'],
        dernierContact: '2024-02-01',
        clienteDepuis: '2022-01-01',
      }),
    ]);
  });
});
