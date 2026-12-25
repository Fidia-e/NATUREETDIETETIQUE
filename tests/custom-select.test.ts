import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { enhanceSelect, enhanceSelects } from '../src/lib/custom-select';

/**
 * Les selects sur mesure [Fidia, 2026-12-18, « je veux des selects custom à
 * chaque fois dans la charte graphique »] : jamais le select du systeme, ni
 * son chevron colle au bord droit.
 */
const ROOT = new URL('../', import.meta.url).pathname;

function page(html: string) {
  document.body.innerHTML = html;
  enhanceSelects();
  const select = document.querySelector('select')!;
  const button = document.querySelector<HTMLButtonElement>('.select__button')!;
  const list = document.querySelector<HTMLUListElement>('.select__list')!;
  const options = () => [...list.querySelectorAll<HTMLLIElement>('.select__option')];
  return { select, button, list, options, wrapper: button.parentElement! };
}

const SUBJECT = `
  <form>
    <label for="sujet">Votre demande porte sur</label>
    <select id="sujet">
      <option value="bilan">Le bilan</option>
      <option value="atelier">Un atelier</option>
      <option value="autre">Autre chose</option>
    </select>
  </form>`;

const key = (target: Element, name: string) =>
  target.dispatchEvent(new KeyboardEvent('keydown', { key: name, bubbles: true }));

describe('le select sur mesure', () => {
  beforeEach(() => {
    document.body.innerHTML = '';
  });

  it('cache le select du systeme et montre son choix dans un bouton', () => {
    const { select, button, options } = page(SUBJECT);
    expect(select.hidden).toBe(true);
    expect(button.textContent).toBe('Le bilan');
    expect(options().map((item) => item.textContent)).toEqual(['Le bilan', 'Un atelier', 'Autre chose']);
    expect(options()[0].getAttribute('aria-selected')).toBe('true');
  });

  it('se lit avec son etiquette, et l etiquette donne la main au bouton', () => {
    const { button } = page(SUBJECT);
    const label = document.querySelector('label')!;
    expect(button.getAttribute('aria-labelledby')).toContain(label.id);
    label.click();
    expect(document.activeElement).toBe(button);
  });

  it('ouvre, choisit et previent le formulaire', () => {
    const { select, button, wrapper, options } = page(SUBJECT);
    const changed = vi.fn();
    select.addEventListener('change', changed);
    button.click();
    expect(wrapper.classList.contains('is-open')).toBe(true);
    expect(button.getAttribute('aria-expanded')).toBe('true');
    options()[1].click();
    expect(select.value).toBe('atelier');
    expect(button.textContent).toBe('Un atelier');
    expect(changed).toHaveBeenCalledOnce();
    expect(wrapper.classList.contains('is-open')).toBe(false);
  });

  it('se mene au clavier', () => {
    const { select, button, list, wrapper } = page(SUBJECT);
    key(button, 'ArrowDown');
    expect(wrapper.classList.contains('is-open')).toBe(true);
    key(list, 'End');
    key(list, 'Enter');
    expect(select.value).toBe('autre');
    key(button, 'Enter');
    key(list, 'Escape');
    expect(wrapper.classList.contains('is-open')).toBe(false);
    expect(select.value).toBe('autre');
    // Une lettre va a l'option qui commence par elle, select ferme
    key(button, 'u');
    expect(select.value).toBe('atelier');
  });

  it('suit une valeur posee par le script', () => {
    const { select, button, options } = page(SUBJECT);
    select.value = 'autre';
    expect(button.textContent).toBe('Autre chose');
    expect(options()[2].getAttribute('aria-selected')).toBe('true');
    select.selectedIndex = 1;
    expect(button.textContent).toBe('Un atelier');
    expect(select.value).toBe('atelier');
  });

  it('suit des options qui changent apres coup', async () => {
    const { select, button, options } = page(SUBJECT);
    select.innerHTML = '<option value="video">Une vidéo</option><option value="conference">Une conférence</option>';
    await new Promise((resolve) => setTimeout(resolve));
    expect(options().map((item) => item.textContent)).toEqual(['Une vidéo', 'Une conférence']);
    expect(button.textContent).toBe('Une vidéo');
  });

  it('reste ferme apres un choix quand l etiquette entoure le champ', () => {
    // Le formulaire de contact : <label class="field"><span>…</span><select>
    const { select, button, wrapper, options } = page(`
      <form><label class="field"><span>Votre demande porte sur</span>
        <select name="sujet"><option>Le bilan offert</option><option>Un accompagnement</option></select>
      </label></form>`);
    expect(button.getAttribute('aria-labelledby')).toContain(document.querySelector('.field span')!.id);
    button.click();
    options()[1].click();
    expect(select.value).toBe('Un accompagnement');
    expect(wrapper.classList.contains('is-open')).toBe(false);
  });

  it('n habille pas deux fois le meme select', () => {
    const { select } = page(SUBJECT);
    enhanceSelect(select);
    enhanceSelects();
    expect(document.querySelectorAll('.select')).toHaveLength(1);
  });

  it('se referme d un clic ailleurs', () => {
    const { button, wrapper } = page(`${SUBJECT}<p id="ailleurs">Ailleurs</p>`);
    button.click();
    document.getElementById('ailleurs')!.click();
    expect(wrapper.classList.contains('is-open')).toBe(false);
  });
});

describe('partout sur le site', () => {
  const sources = (dir: string): string[] =>
    readdirSync(join(ROOT, dir), { withFileTypes: true }).flatMap((entry) =>
      entry.isDirectory() ? sources(join(dir, entry.name)) : /\.astro$/.test(entry.name) ? [join(dir, entry.name)] : []
    );

  it('chaque page qui a un select l habille', () => {
    const withSelect = sources('src').filter((path) => /<select\b/.test(readFileSync(join(ROOT, path), 'utf-8')));
    expect(withSelect.length).toBeGreaterThan(0);
    for (const path of withSelect) {
      expect(readFileSync(join(ROOT, path), 'utf-8'), path).toMatch(/enhanceSelects\(/);
    }
  });

  it('l espace habille aussi les vues montees plus tard', () => {
    const admin = readFileSync(join(ROOT, 'src/pages/admin.astro'), 'utf-8');
    expect(admin).toMatch(/replaceChildren\(template\.content\.cloneNode\(true\)\);\s*\/\/[^\n]*\n\s*enhanceSelects\(views\[view\]\);/);
  });

  it('dessine son chevron, decolle du bord droit', () => {
    const css = readFileSync(join(ROOT, 'src/styles/global.css'), 'utf-8');
    const button = css.match(/\.select__button \{[^}]*\}/)![0];
    expect(button).toMatch(/padding: 0\.7rem 1\.1rem 0\.7rem 0\.85rem;/);
    const chevron = css.match(/\.select__button::after \{[^}]*\}/)![0];
    expect(chevron).toMatch(/mask: url\("data:image\/svg\+xml/);
    expect(chevron).toMatch(/background-color: var\(--color-green-deep\);/);
  });
});
