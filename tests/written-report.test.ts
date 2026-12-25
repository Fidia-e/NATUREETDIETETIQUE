import { describe, expect, it } from 'vitest';
import { DEFAULT_MODEL, fillReport, inline, reportBlocks } from '../src/lib/written-report';

/** Le dossier ecrit : les notes de lecture, versees dans le modele de Florie. */
describe('le dossier ecrit', () => {
  const marie = { prenom: 'Marie', nom: 'Marie Dupont' };

  it('n’ecrit rien a la place de Florie : le modele de depart n’a que ses notes', () => {
    expect(DEFAULT_MODEL).toBe('{notes}');
    expect(fillReport('', '  Mes notes.  ', marie, '16 décembre 2026')).toBe('Mes notes.');
  });

  it('verse les notes, le prenom et la date dans le modele', () => {
    const model = 'Chère {prénom},\n\n{notes}\n\nMatran, le {date}';
    expect(fillReport(model, 'Oméga-3 bas.', marie, '16 décembre 2026')).toBe(
      'Chère Marie,\n\nOméga-3 bas.\n\nMatran, le 16 décembre 2026'
    );
  });

  it('ne lit pas les notes comme des remplacements', () => {
    expect(fillReport('{notes}', 'Un $& et un $1', marie, '')).toBe('Un $& et un $1');
  });

  it('met en forme intertitres, listes, paragraphes et gras', () => {
    expect(reportBlocks('## Tes résultats\nRatio **élevé**\nà suivre\n\n- un\n- deux\n\nFin')).toEqual([
      { kind: 'heading', text: [{ text: 'Tes résultats', bold: false }] },
      {
        kind: 'paragraph',
        lines: [
          [
            { text: 'Ratio ', bold: false },
            { text: 'élevé', bold: true },
          ],
          [{ text: 'à suivre', bold: false }],
        ],
      },
      { kind: 'list', items: [[{ text: 'un', bold: false }], [{ text: 'deux', bold: false }]] },
      { kind: 'paragraph', lines: [[{ text: 'Fin', bold: false }]] },
    ]);
  });

  it('laisse deux etoiles seules telles quelles', () => {
    expect(inline('a ** b')).toEqual([{ text: 'a ** b', bold: false }]);
  });
});
