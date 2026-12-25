/**
 * Le select sur mesure : un bouton et une liste dessines aux couleurs du site,
 * jamais le select du systeme [Fidia, 2026-12-18, « je veux des selects custom
 * à chaque fois dans la charte graphique », le chevron natif etant « trop
 * collé à droite »].
 *
 * Il habille un vrai <select>, qui reste dans le formulaire : c'est lui qu'on
 * lit et qu'on envoie. Sans JavaScript, le select du navigateur s'affiche et
 * tout fonctionne.
 *
 * L'espace de Florie change ses selects apres coup : des options qui bougent
 * (ses messages, ajoutes ou renommes) et une valeur posee par le script
 * (`select.value = ...` en ouvrant une fiche). Le bouton suit les deux.
 *
 * Clavier : Entree, Espace ou les fleches ouvrent la liste ; les fleches,
 * Debut et Fin s'y deplacent ; une lettre va a l'option qui commence par
 * elle ; Entree choisit ; Echap et Tab ferment.
 */
let count = 0;

/** L'etiquette du select : celle qui l'entoure, ou celle qui le nomme par `for`. */
function labelOf(select: HTMLSelectElement): HTMLLabelElement | null {
  const around = select.closest('label');
  if (around) return around;
  if (!select.id) return null;
  return document.querySelector<HTMLLabelElement>(`label[for="${CSS.escape(select.id)}"]`);
}

export function enhanceSelect(select: HTMLSelectElement): void {
  if (select.dataset.customSelect === 'on') return;
  select.dataset.customSelect = 'on';
  count += 1;
  const id = `select-${count}`;

  const wrapper = document.createElement('div');
  wrapper.className = 'select';

  const button = document.createElement('button');
  button.type = 'button';
  button.id = `${id}-button`;
  button.className = 'select__button';
  button.setAttribute('aria-haspopup', 'listbox');
  button.setAttribute('aria-expanded', 'false');
  button.setAttribute('aria-controls', `${id}-list`);
  const value = document.createElement('span');
  value.className = 'select__value';
  value.id = `${id}-value`;
  button.append(value);

  const list = document.createElement('ul');
  list.className = 'select__list';
  list.id = `${id}-list`;
  list.setAttribute('role', 'listbox');
  list.tabIndex = -1;

  // Le nom lu par un lecteur d'ecran : l'etiquette, puis le choix en cours.
  // Une etiquette qui entoure le champ ne prete que son texte, pas la liste.
  const label = labelOf(select);
  const name = label?.contains(select) ? label.querySelector('span') : label;
  if (name) {
    if (!name.id) name.id = `${id}-label`;
    button.setAttribute('aria-labelledby', `${name.id} ${value.id}`);
    list.setAttribute('aria-labelledby', name.id);
  }
  // Un clic sur l'etiquette donne la main au bouton, comme a un select.
  label?.addEventListener('click', (event) => {
    if (wrapper.contains(event.target as Node)) return;
    event.preventDefault();
    button.focus();
  });

  let items: HTMLLIElement[] = [];
  let active = 0;

  /** Refait la liste depuis les options du vrai select. */
  function render() {
    items = [...select.options].map((option, index) => {
      const item = document.createElement('li');
      item.id = `${id}-option-${index}`;
      item.className = 'select__option';
      item.setAttribute('role', 'option');
      item.textContent = option.textContent;
      if (option.disabled) item.setAttribute('aria-disabled', 'true');
      item.addEventListener('click', () => {
        if (option.disabled) return;
        choose(index);
        close();
      });
      item.addEventListener('mousemove', () => highlight(index));
      return item;
    });
    list.replaceChildren(...items);
    sync();
  }

  /** Le bouton montre le choix du vrai select. */
  function sync() {
    value.textContent = select.options[select.selectedIndex]?.textContent ?? '';
    items.forEach((item, i) => item.setAttribute('aria-selected', String(i === select.selectedIndex)));
    button.disabled = select.disabled;
  }

  function highlight(index: number) {
    if (items.length === 0) return;
    active = Math.max(0, Math.min(items.length - 1, index));
    items.forEach((item, i) => item.classList.toggle('is-active', i === active));
    list.setAttribute('aria-activedescendant', items[active].id);
    items[active].scrollIntoView({ block: 'nearest' });
  }

  function choose(index: number) {
    if (index === select.selectedIndex) return;
    select.selectedIndex = index;
    select.dispatchEvent(new Event('input', { bubbles: true }));
    select.dispatchEvent(new Event('change', { bubbles: true }));
  }

  const isOpen = () => wrapper.classList.contains('is-open');

  function open() {
    if (select.disabled || items.length === 0) return;
    wrapper.classList.add('is-open');
    button.setAttribute('aria-expanded', 'true');
    highlight(Math.max(0, select.selectedIndex));
    list.focus();
  }

  function close(focusButton = true) {
    if (!isOpen()) return;
    wrapper.classList.remove('is-open');
    button.setAttribute('aria-expanded', 'false');
    if (focusButton) button.focus();
  }

  /** Une lettre tapee : la prochaine option qui commence par elle. */
  function jumpTo(letter: string, from: number) {
    const wanted = letter.toLocaleLowerCase('fr');
    for (let step = 1; step <= items.length; step += 1) {
      const index = (from + step) % items.length;
      if ((items[index].textContent ?? '').trim().toLocaleLowerCase('fr').startsWith(wanted)) return index;
    }
    return -1;
  }

  button.addEventListener('click', () => (isOpen() ? close() : open()));
  button.addEventListener('keydown', (event) => {
    if (['ArrowDown', 'ArrowUp', 'Enter', ' '].includes(event.key)) {
      event.preventDefault();
      open();
    } else if (event.key.length === 1 && /\S/.test(event.key) && !event.ctrlKey && !event.metaKey && !event.altKey) {
      // Comme un select ferme : la lettre change le choix sans ouvrir
      const index = jumpTo(event.key, select.selectedIndex);
      if (index >= 0) choose(index);
    }
  });
  list.addEventListener('keydown', (event) => {
    const moves: Record<string, number> = {
      ArrowDown: active + 1,
      ArrowUp: active - 1,
      Home: 0,
      End: items.length - 1,
    };
    if (event.key in moves) {
      event.preventDefault();
      highlight(moves[event.key]);
    } else if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      if (!select.options[active]?.disabled) choose(active);
      close();
    } else if (event.key === 'Escape') {
      event.preventDefault();
      close();
    } else if (event.key === 'Tab') {
      close(false);
    } else if (event.key.length === 1 && /\S/.test(event.key)) {
      const index = jumpTo(event.key, active);
      if (index >= 0) highlight(index);
    }
  });
  // Dans une etiquette qui entoure le champ, un clic sur une option
  // « activerait » l'etiquette, donc le bouton, et rouvrirait la liste.
  list.addEventListener('click', (event) => event.preventDefault());
  // Un clic ailleurs dans la page referme la liste.
  document.addEventListener('click', (event) => {
    if (!wrapper.contains(event.target as Node)) close(false);
  });

  // Le script de la page change le select : options, valeur, verrou.
  select.addEventListener('change', sync);
  select.form?.addEventListener('reset', () => setTimeout(sync));
  new MutationObserver(render).observe(select, {
    childList: true,
    subtree: true,
    characterData: true,
    attributes: true,
    attributeFilter: ['disabled', 'label'],
  });
  // `select.value = ...` ne previent personne : on se glisse dans l'ecriture.
  for (const property of ['value', 'selectedIndex'] as const) {
    const native = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, property)!;
    Object.defineProperty(select, property, {
      configurable: true,
      get() {
        return native.get!.call(select);
      },
      set(next) {
        native.set!.call(select, next);
        sync();
      },
    });
  }

  wrapper.append(button, list);
  select.before(wrapper);
  // Le vrai select reste dans le formulaire, cache : c'est lui qu'on lit.
  select.hidden = true;
  render();
}

/** Habille tous les selects d'un morceau de page qui ne le sont pas encore. */
export function enhanceSelects(root: ParentNode = document): void {
  root.querySelectorAll<HTMLSelectElement>('select:not([multiple]):not([size])').forEach(enhanceSelect);
}
