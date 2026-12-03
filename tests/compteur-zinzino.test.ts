import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { extractCount, isPlausible } from '../scripts/compteur-zinzino.mjs';
import { testsRealises } from '../src/config';

/*
 * Le compteur de BalanceTests, relu chaque jour sur le site de Zinzino
 * [Fidia, 2026-12-03]. L'extrait ci-dessous est recopie de leur page : si
 * elle change de forme, le script garde l'ancien chiffre plutot que
 * d'afficher n'importe quoi.
 */
const PAGE =
  '<div class=""><p style="text-align: center;"><span class="display-1">1 972 077<br /></span>' +
  '<span class="display-2">BalanceTests effectu&eacute;s &agrave; ce jour</span></p></div>';

describe('le compteur Zinzino', () => {
  it('lit le chiffre tel que Zinzino l’affiche', () => {
    expect(extractCount(PAGE)).toBe(1972077);
  });

  it('lit aussi les milliers separes autrement', () => {
    for (const sep of [' ', ' ', '.', '’']) {
      expect(extractCount(`<span>2${sep}004${sep}311</span> BalanceTests effectués`), sep).toBe(2004311);
    }
  });

  it('ne trouve rien dans une page qui a change de forme', () => {
    expect(extractCount('<p>Nos produits</p>')).toBeNull();
    expect(extractCount('<p>Plus de tests effectués</p>')).toBeNull();
  });

  it('refuse un chiffre qui recule ou qui bondit', () => {
    expect(isPlausible(1972077, 1889176)).toBe(true);
    expect(isPlausible(1972077, 1972077)).toBe(true);
    expect(isPlausible(1000, 1889176)).toBe(false);
    expect(isPlausible(9000000, 1889176)).toBe(false);
  });

  it('donne a la page le chiffre et la date du fichier', () => {
    const fichier = JSON.parse(readFileSync(new URL('../src/data/tests-realises.json', import.meta.url), 'utf-8'));
    expect(testsRealises).toEqual(fichier);
    expect(fichier.releveLe).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });

  it('relit le chiffre avant chaque construction, et chaque nuit', () => {
    const action = readFileSync(new URL('../.github/workflows/deploy.yml', import.meta.url), 'utf-8');
    expect(action).toMatch(/schedule:\s*\n\s*- cron:/);
    expect(action.indexOf('npm run compteur')).toBeGreaterThan(-1);
    expect(action.indexOf('npm run compteur')).toBeLessThan(action.indexOf('npm run build'));
  });
});
