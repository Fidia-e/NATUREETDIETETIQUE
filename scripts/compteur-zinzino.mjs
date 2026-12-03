#!/usr/bin/env node
/*
 * Le compteur de BalanceTests de Zinzino, relu chaque jour [Fidia,
 * 2026-12-03, « scrape le vrai chiffre mis à jour des tests et le mettre à
 * jour tous les jours »].
 *
 * La GitHub Action le lance avant chaque construction du site, et elle tourne
 * aussi chaque nuit : /le-chiffre/ affiche donc le chiffre du jour. Il écrit
 * src/data/tests-realises.json.
 *
 * S'il échoue (site injoignable, page changée, chiffre douteux), il garde le
 * dernier chiffre connu et ne bloque jamais la mise en ligne : l'Action
 * affiche alors un avertissement jaune.
 *
 *   npm run compteur
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export const SOURCE = 'https://www.zinzino.com/site/fr/fr-fr';
const FILE = new URL('../src/data/tests-realises.json', import.meta.url);

/**
 * Le nombre affiché juste avant « BalanceTests effectués à ce jour ». Les
 * milliers peuvent être séparés par une espace, une espace insécable, un
 * point ou une apostrophe ; des balises peuvent s'intercaler.
 */
export function extractCount(html) {
  const match = html.match(
    /(\d[\d   .'’]{3,}\d)\s*(?:<[^>]*>\s*)*BalanceTests?\s+effectu/i
  );
  if (!match) return null;
  const count = Number(match[1].replace(/\D/g, ''));
  return Number.isSafeInteger(count) && count > 0 ? count : null;
}

/** Un chiffre plausible : il ne recule pas, et ne bondit pas de plus de moitié d'un coup. */
export function isPlausible(next, previous) {
  return next >= previous && next <= previous * 1.5;
}

async function main() {
  const current = JSON.parse(readFileSync(FILE, 'utf-8'));
  try {
    const response = await fetch(SOURCE, {
      headers: { 'User-Agent': 'Mozilla/5.0 (compatible; site-build)' },
      signal: AbortSignal.timeout(20000),
    });
    if (!response.ok) throw new Error(`réponse ${response.status}`);
    const count = extractCount(await response.text());
    if (count === null) throw new Error('chiffre introuvable dans la page');
    if (!isPlausible(count, current.nombre)) {
      throw new Error(`chiffre douteux, ${count} après ${current.nombre}`);
    }
    const today = new Date().toISOString().slice(0, 10);
    writeFileSync(FILE, JSON.stringify({ nombre: count, releveLe: today }, null, 2) + '\n');
    console.log(`Compteur Zinzino : ${count} au ${today}.`);
  } catch (error) {
    console.log(
      `::warning::Compteur Zinzino inchangé (${error.message}) : on garde ${current.nombre}, relevé le ${current.releveLe}.`
    );
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  await main();
}
