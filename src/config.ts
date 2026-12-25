import compteurZinzino from './data/tests-realises.json';

/** Donnees de la structure, rassemblees ici pour n'avoir qu'un seul endroit a modifier. */
export const site = {
  name: 'Nature & diététique',
  tagline: 'bien vivre, chaque jour',
  description:
    "Accompagnement en nutrition à Matran (Fribourg) : bilan offert, BalanceTest et suivi personnalisé pour retrouver énergie et confiance, avec Florie d'Eternod.",
} as const;

export const practitioner = {
  firstName: 'Florie',
  // Avec l'apostrophe et la majuscule [Florie, 2026-12-01]
  lastName: "d'Eternod",
  get fullName() {
    return `${this.firstName} ${this.lastName}`;
  },
} as const;

export const contact = {
  email: 'fdeternod@deternodf.ch',
  phone: '+41 79 634 05 23',
  // Sans espaces ni indicatif local, pour les liens tel:
  phoneLink: '+41796340523',
  address: {
    street: 'Route de la Maison Neuve 5A',
    zip: 'CH-1753',
    city: 'Matran',
    canton: 'Fribourg',
  },
} as const;

/**
 * Lien Calendly du rendez-vous decouverte de 15 minutes.
 * Tant qu'il vaut null, les pages concernees basculent sur le telephone et le
 * formulaire plutot que d'afficher un widget vide.
 */
/**
 * Numero d'identification des entreprises, inscrit au registre du commerce.
 * Mentionne dans les mentions legales, comme l'exige la LCD art. 3 al. 1 let. s.
 */
export const ide = 'CHE-112.041.437';

export const calendlyUrl: string | null =
  'https://calendly.com/fdeternod-deternodf/15minutes-offertes';

/**
 * Video de presentation (2 min 21) sur l'equilibre : la version que Fidia a
 * fait traduire en francais, voix et textes a l'ecran, servie par le site.
 *
 * Elle passait avant par le lecteur de Zinzino. Zinzino a retire la video, et
 * l'accueil affichait « The asset requested does not exist » [2026-12-23].
 */
export const balanceVideoFile = '/videos/equilibre-zinzino.mp4';

/**
 * Destination des bilans remplis dans le quiz : le serveur du site, qui les
 * garde chiffres pour l'espace admin de Florie (public/api/bilans.php)
 * [Fidia, 2026-12-01]. A null, le bilan repartirait par la messagerie du
 * visiteur.
 */
export const leadEndpoint: string | null = '/api/bilans.php?action=envoyer';

/**
 * Destination des demandes de rappel des deux pages entonnoir (/le-chiffre/
 * et /eau-structuree/) : le meme serveur, dans l'espace de Florie.
 */
export const callbackEndpoint = '/api/bilans.php?action=rappel';

/**
 * Destination du formulaire de contact.
 * Attendu : une URL qui accepte un POST (Formspree, Brevo, fonction
 * serverless...). Renseignee, le formulaire fonctionne meme sans JavaScript,
 * puisque le navigateur poste directement dessus. Tant qu'elle vaut null, le
 * message part par le client de messagerie du visiteur.
 */
export const contactEndpoint: string | null = null;

/**
 * Compteur de tests realises, affiche sur la page entonnoir.
 * Chiffre publie par Zinzino sur son site, relu a chaque construction et
 * chaque nuit par scripts/compteur-zinzino.mjs [Fidia, 2026-12-03]. Le
 * fichier garde le dernier chiffre connu si la lecture echoue.
 */
export const testsRealises: { nombre: number; releveLe: string } = compteurZinzino;

/** Liens vers les partenaires et les boutiques. */
export const links = {
  sonatec: 'https://www.sonatec.com/fr/accueil.php',
  zestalnow: 'http://florie1.zestalnow.com',
  vidyaAyurveda: 'https://vidya-ayurveda.org/heroes-shop/ref/6/',
} as const;

/**
 * Note EcoIndex affichee en pied de page.
 * Mesuree par `npm run eco` sur le site construit, pas estimee a vue. La
 * valeur ci-dessous est la plus basse obtenue sur l'ensemble des pages.
 */
export const ecoIndex = {
  grade: 'A',
  /** Score de la page la moins bien notee, sur 100. */
  worstScore: 81.8,
  measuredOn: '2026-12-26',
} as const;

export const nav = [
  { href: '/bilan/', label: 'Le bilan offert' },
  { href: '/accompagnement/', label: 'Accompagnement' },
  { href: '/ateliers/', label: 'Ateliers' },
  { href: '/mon-histoire/', label: 'Mon histoire' },
  { href: '/blog/', label: 'Conseils' },
  { href: '/contact/', label: 'Contact' },
] as const;
