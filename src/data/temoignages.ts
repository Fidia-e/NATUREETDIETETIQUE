/**
 * Temoignages de clientes de Florie, affiches sur l'accueil et sur
 * /le-chiffre/ (components/Testimonials.astro) [Fidia, 2026-12-08]. La
 * section ne s'affiche que s'il y en a au moins un. Ne jamais y reprendre
 * ceux d'un autre praticien, ils seraient attribues a sa pratique.
 */
export interface Temoignage {
  /** La note, sur 5 : des etoiles en tete de carte. */
  note: number;
  /**
   * La phrase mise en avant sur la carte : toujours prise mot pour mot dans
   * son texte, jamais reecrite.
   */
  citation: string;
  /** Le texte entier, un paragraphe par entree : il se deplie sur demande. */
  texte: string[];
  auteur: string;
}

export const temoignages: Temoignage[] = [
  // Ses mots, avec seulement la typographie corrigee [Fidia, 2026-12-08]
  {
    note: 5,
    citation: '« Son accompagnement est personnalisé, sans frustration. »',
    texte: [
      'Florie m’a accompagnée vers une alimentation anti-inflammatoire, et elle le fait avec beaucoup d’humanité. Elle s’adapte vraiment à la personne. Dès notre premier rendez-vous, elle m’a demandé : « Dis-moi ce que tu aimes manger, et quel est ton plat préféré ? » Ça m’a tout de suite mise à l’aise.',
      'Elle est très à l’écoute, fait le tour de nos habitudes et donne des conseils très justes. Son accompagnement est personnalisé, sans frustration, et elle explique en profondeur pourquoi privilégier tel ou tel aliment. On sent qu’elle maîtrise son sujet, jusqu’à la composition des aliments.',
      'Autre point qui l’a rendue encore plus crédible à mes yeux : en 2 ans, elle fait partie des deux seules personnes que je connais à avoir eu un premier test Zinzino équilibré. Grâce à elle j’ai appris que je pouvais survivre sans féculents haha :))',
    ],
    auteur: 'Fidia Elani',
  },
];
