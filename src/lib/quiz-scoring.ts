/**
 * Calcul du compte rendu du bilan.
 * Fonctions pures : elles ne touchent ni au DOM ni au reseau, ce qui permet de
 * les verifier directement et de garder le controleur le plus mince possible.
 */

export type AxisKey = 'energie' | 'inflammation' | 'digestion' | 'cellules' | 'moral';

/** Score maximal d'une question : trois reponses de 0 a 2. */
export const MAX_SCORE_PER_QUESTION = 2;

/** Au-dela de ce rapport, un axe est juge digne d'etre commente. */
export const FLAG_THRESHOLD = 0.34;

/** Au-dela de celui-ci, il est signale comme marque. */
export const STRONG_THRESHOLD = 0.6;

export interface AxisCopy {
  key: AxisKey;
  name: string;
  /** Le texte « s'il y a des signes », quand tous les signes sont coches. */
  high: string;
  low: string;
  /**
   * Un texte qui enumere des signes ne cite que ceux que la personne a
   * coches [Florie, 2026-12-02, « Et s'il n'y a que les douleurs ou que le
   * froid ? »]. La phrase de chaque question, puis la suite du texte, au
   * singulier et au pluriel.
   */
  signs?: {
    phrases: Record<string, string>;
    one: string;
    many: string;
  };
}

/** Une reponse retenue, reduite a ce qui compte pour le score. */
export interface Answer {
  axis: AxisKey;
  score: number;
  /** Identifiant de la question, pour savoir quels signes citer. */
  question?: string;
}

export interface ScoredAxis extends AxisCopy {
  /** Part du maximum atteignable sur cet axe, entre 0 et 1. */
  ratio: number;
  /** Les questions de cet axe ou la personne a signale quelque chose. */
  noticed: string[];
}

export type Level = 'faible' | 'moyen' | 'fort';

export interface Headline {
  title: string;
  intro: string;
  /**
   * Conclusion propre au profil, un paragraphe par entree. C'est le texte
   * qu'on lit apres les axes : il remplace l'ancien bloc identique pour tout
   * le monde.
   */
  conclusion: string[];
}

/**
 * Repartit les reponses par axe et ramene chaque total a une part du maximum.
 * Un axe sans aucune reponse reste a zero plutot que de disparaitre : le
 * compte rendu doit pouvoir afficher les cinq axes.
 */
export function scoreAnswers(answers: Answer[], axes: AxisCopy[]): ScoredAxis[] {
  const totals = new Map<AxisKey, number>();
  const maxima = new Map<AxisKey, number>();
  const noticed = new Map<AxisKey, string[]>();

  for (const answer of answers) {
    if (answer.score > 0 && answer.question) {
      noticed.set(answer.axis, [...(noticed.get(answer.axis) ?? []), answer.question]);
    }
    totals.set(answer.axis, (totals.get(answer.axis) ?? 0) + answer.score);
    maxima.set(
      answer.axis,
      (maxima.get(answer.axis) ?? 0) + MAX_SCORE_PER_QUESTION
    );
  }

  return axes
    .map((axis) => {
      const max = maxima.get(axis.key) ?? 0;
      return {
        ...axis,
        ratio: max === 0 ? 0 : (totals.get(axis.key) ?? 0) / max,
        noticed: noticed.get(axis.key) ?? [],
      };
    })
    .sort((a, b) => b.ratio - a.ratio);
}

/** Moyenne des axes, qui donne le ton general du compte rendu. */
export function overallRatio(scored: ScoredAxis[]): number {
  if (scored.length === 0) return 0;
  return scored.reduce((sum, axis) => sum + axis.ratio, 0) / scored.length;
}

export function levelFor(ratio: number): Level {
  if (ratio >= STRONG_THRESHOLD) return 'fort';
  if (ratio >= FLAG_THRESHOLD) return 'moyen';
  return 'faible';
}

/**
 * Axes commentes dans le compte rendu.
 * Quand rien ne depasse le seuil, on montre tout de meme le plus haut : une
 * page de resultat vide ne dit rien a personne.
 */
/**
 * Ce que dit un axe dans le compte rendu. Quand son texte enumere des signes,
 * seuls ceux que la personne a coches y figurent, une seule fois chacun.
 */
export function axisText(axis: ScoredAxis): string {
  if (axis.ratio < FLAG_THRESHOLD) return axis.low;
  if (!axis.signs) return axis.high;

  const phrases = [
    ...new Set(axis.noticed.map((id) => axis.signs!.phrases[id]).filter(Boolean)),
  ];
  if (phrases.length === 0) return axis.high;

  const list = phrases.join(', ');
  const tail = phrases.length === 1 ? axis.signs.one : axis.signs.many;
  return `${list.charAt(0).toUpperCase()}${list.slice(1)} : ${tail}`;
}

export function visibleAxes(scored: ScoredAxis[]): ScoredAxis[] {
  const flagged = scored.filter((axis) => axis.ratio >= FLAG_THRESHOLD);
  return flagged.length > 0 ? flagged : scored.slice(0, 1);
}

/** Ce que le contexte dit en plus des reponses notees. */
export interface ReportContext {
  /** Poids bas pour la taille : le compte rendu ne doit surtout pas s'en rejouir. */
  underweight?: boolean;
}

/** Seuil de l'indice de masse corporelle en dessous duquel on parle de maigreur. */
export const UNDERWEIGHT_BMI = 18.5;

/**
 * Poids bas pour la taille, chez l'adulte. Le test de Florie a 40 kg lui
 * avait valu un compte rendu enthousiaste [Florie, 2026-11-27] : le quiz ne
 * lisait ni la taille ni le poids. Avant 18 ans, l'indice ne se lit pas avec
 * le meme seuil : on ne conclut rien.
 */
export function isUnderweight(heightCm: number, weightKg: number, age?: number): boolean {
  if (!(heightCm > 0) || !(weightKg > 0)) return false;
  if (age !== undefined && age > 0 && age < 18) return false;
  const meters = heightCm / 100;
  return weightKg / (meters * meters) < UNDERWEIGHT_BMI;
}

/**
 * Le ton general du compte rendu, dans la voix de Florie [Fidia, 2026-12-01,
 * « reformule de maniere plus humaine »]. Chacun se termine, dans la page,
 * par la meme invitation aux quinze minutes.
 */
export function headlineFor(overall: number, context: ReportContext = {}): Headline {
  if (context.underweight) {
    return {
      title: 'J’aimerais en parler avec vous',
      intro:
        "Merci pour vos réponses. Votre poids semble plutôt bas pour votre taille. Ce n'est pas un jugement, chaque corps a son histoire, mais j'aimerais en parler avec vous, tranquillement, pour comprendre comment vous vous sentez.",
      conclusion: [
        "Un poids bas peut avoir bien des raisons, et chacune mérite d'être écoutée. Si ce n'est pas encore fait, parlez-en aussi à votre médecin : je travaille toujours en complément de son suivi, jamais à sa place.",
        'Ensemble, on peut regarder ce dont votre corps a besoin, sans pression, à votre rythme.',
      ],
    };
  }

  if (overall < 0.2) {
    return {
      title: 'Votre corps vous laisse plutôt tranquille',
      intro:
        "Merci d'avoir pris ce temps pour vous. D'après vos réponses, votre corps vous laisse plutôt tranquille en ce moment.",
      conclusion: [
        "C'est souvent le meilleur moment pour faire le point : sans pression, sans rien à réparer, simplement pour comprendre ce qui vous fait du bien et le garder dans le temps.",
        "Un test sanguin montre ce qui ne se ressent pas encore. Rien ne presse, et c'est justement ce qui en fait le bon moment.",
      ],
    };
  }

  if (overall < 0.45) {
    return {
      title: 'Plusieurs petites choses reviennent',
      intro:
        "Merci pour vos réponses. Plusieurs petites choses reviennent : rien d'inquiétant prises une à une, mais ensemble, elles méritent qu'on s'y arrête.",
      conclusion: [
        "Ces gênes-là s'installent doucement, et on finit par s'y habituer. Un réveil difficile, une digestion lourde, et l'on se dit que c'est comme ça.",
        'À ce stade, quelques changements simples peuvent déjà vous faire du bien. Un test sanguin aide à savoir par où commencer.',
      ],
    };
  }

  return {
    title: 'Je lis beaucoup de fatigue dans vos réponses',
    intro:
      'Merci pour votre sincérité. Je lis de la fatigue et des gênes dans vos réponses, et je comprends que ce soit pesant au quotidien.',
    conclusion: [
      // Sa phrase [Florie, 2026-12-02]
      "Ce n'est pas une fatalité. Les signes sont souvent interconnectés et en comprendre l'origine permet d'ouvrir la voie vers un meilleur équilibre.",
      'On peut avancer pas à pas, à votre rythme. Un test sanguin met des chiffres sur ce que vous vivez, et nous construisons ensemble un plan qui tient dans votre quotidien.',
    ],
  };
}

export interface LeadPayload {
  prenom: string;
  email: string;
  /** Numero a rappeler : c'est la demande meme du formulaire. */
  telephone: string;
  /** Le serveur refuse un bilan sans consentement explicite. */
  consentement: true;
  envoyeLe: string;
  synthese: { axe: string; niveau: number }[];
  reponses: { question: string; reponse: string }[];
}

/** Mise en forme du bilan pour un corps d'e-mail, quand aucun service n'est configure. */
export function payloadToText(payload: LeadPayload): string {
  return [
    `Prénom : ${payload.prenom}`,
    `Téléphone : ${payload.telephone}`,
    `E-mail : ${payload.email}`,
    '',
    'Synthèse :',
    ...payload.synthese.map((item) => `- ${item.axe} : ${item.niveau} %`),
    '',
    'Réponses :',
    ...payload.reponses.map((item) => `- ${item.question} : ${item.reponse}`),
  ].join('\n');
}
