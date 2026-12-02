import { describe, expect, it } from 'vitest';
import {
  FLAG_THRESHOLD,
  STRONG_THRESHOLD,
  axisText,
  headlineFor,
  isUnderweight,
  levelFor,
  overallRatio,
  payloadToText,
  scoreAnswers,
  visibleAxes,
  type Answer,
  type AxisCopy,
  type ScoredAxis,
} from '../src/lib/quiz-scoring';
import { axes, steps } from '../src/lib/quiz-data';

const fakeAxes: AxisCopy[] = [
  { key: 'energie', name: 'Énergie', high: 'haut energie', low: 'bas energie' },
  { key: 'digestion', name: 'Digestion', high: 'haut digestion', low: 'bas digestion' },
];

const axisWith = (ratio: number): ScoredAxis => ({ ...fakeAxes[0], ratio, noticed: [] });

describe('scoreAnswers', () => {
  it('ramene chaque axe a une part de son maximum', () => {
    const answers: Answer[] = [
      { axis: 'energie', score: 2 },
      { axis: 'energie', score: 1 },
      { axis: 'digestion', score: 0 },
    ];

    const scored = scoreAnswers(answers, fakeAxes);
    const byKey = Object.fromEntries(scored.map((a) => [a.key, a.ratio]));

    expect(byKey.energie).toBeCloseTo(3 / 4);
    expect(byKey.digestion).toBe(0);
  });

  it('classe les axes du plus marque au moins marque', () => {
    const scored = scoreAnswers(
      [
        { axis: 'energie', score: 0 },
        { axis: 'digestion', score: 2 },
      ],
      fakeAxes
    );

    expect(scored.map((a) => a.key)).toEqual(['digestion', 'energie']);
  });

  it('garde a zero un axe sans aucune reponse plutot que de le supprimer', () => {
    const scored = scoreAnswers([{ axis: 'energie', score: 2 }], fakeAxes);

    expect(scored).toHaveLength(2);
    expect(scored.find((a) => a.key === 'digestion')?.ratio).toBe(0);
  });

  it('ne renvoie aucun axe quand la liste des axes est vide', () => {
    expect(scoreAnswers([{ axis: 'energie', score: 2 }], [])).toEqual([]);
  });

  it('conserve les textes de chaque axe', () => {
    const scored = scoreAnswers([{ axis: 'energie', score: 1 }], fakeAxes);
    expect(scored[0].high).toBe('haut energie');
    expect(scored[0].low).toBe('bas energie');
  });
});

describe('overallRatio', () => {
  it('fait la moyenne des axes', () => {
    expect(overallRatio([axisWith(1), axisWith(0)])).toBe(0.5);
  });

  it('vaut zero sans aucun axe', () => {
    expect(overallRatio([])).toBe(0);
  });
});

describe('levelFor', () => {
  it('classe selon les deux seuils', () => {
    expect(levelFor(0)).toBe('faible');
    expect(levelFor(FLAG_THRESHOLD - 0.01)).toBe('faible');
    expect(levelFor(FLAG_THRESHOLD)).toBe('moyen');
    expect(levelFor(STRONG_THRESHOLD - 0.01)).toBe('moyen');
    expect(levelFor(STRONG_THRESHOLD)).toBe('fort');
    expect(levelFor(1)).toBe('fort');
  });
});

describe('visibleAxes', () => {
  it('ne retient que les axes au-dessus du seuil', () => {
    const scored = [axisWith(0.8), axisWith(0.4), axisWith(0.1)];
    expect(visibleAxes(scored)).toHaveLength(2);
  });

  it('montre tout de meme le plus haut quand aucun ne depasse le seuil', () => {
    const scored = [axisWith(0.2), axisWith(0.1)];
    const visible = visibleAxes(scored);

    expect(visible).toHaveLength(1);
    expect(visible[0].ratio).toBe(0.2);
  });

  it('ne renvoie rien quand il n’y a aucun axe', () => {
    expect(visibleAxes([])).toEqual([]);
  });
});

describe('headlineFor', () => {
  // Les titres ont change avec les textes reecrits dans la voix de Florie
  // [Fidia, 2026-12-01] : les seuils, eux, n'ont pas bouge.
  it('choisit le ton selon le niveau general', () => {
    expect(headlineFor(0).title).toBe('Votre corps vous laisse plutôt tranquille');
    expect(headlineFor(0.3).title).toBe('Plusieurs petites choses reviennent');
    expect(headlineFor(0.9).title).toBe('Je lis beaucoup de fatigue dans vos réponses');
  });

  it('bascule exactement aux seuils annonces', () => {
    expect(headlineFor(0.199).title).toBe('Votre corps vous laisse plutôt tranquille');
    expect(headlineFor(0.2).title).toBe('Plusieurs petites choses reviennent');
    expect(headlineFor(0.449).title).toBe('Plusieurs petites choses reviennent');
    expect(headlineFor(0.45).title).toBe('Je lis beaucoup de fatigue dans vos réponses');
  });

  /*
   * Le test de Florie a 40 kg lui avait valu un compte rendu enthousiaste
   * [Florie, 2026-11-27]. Un poids bas prend le pas sur tout le reste, meme
   * quand toutes les autres reponses vont bien.
   */
  it('ne se rejouit jamais d\u2019un poids bas', () => {
    for (const value of [0, 0.3, 0.9]) {
      const headline = headlineFor(value, { underweight: true });
      expect(headline.intro).toContain('poids semble plutôt bas');
      expect(headline.title).not.toBe('Votre corps vous laisse plutôt tranquille');
    }
  });

  it('donne toujours un titre et une introduction non vides', () => {
    for (const value of [0, 0.25, 0.5, 1]) {
      const headline = headlineFor(value);
      expect(headline.title.length).toBeGreaterThan(0);
      expect(headline.intro.length).toBeGreaterThan(20);
    }
  });
});

describe('conclusion du compte rendu', () => {
  /*
   * Le texte de fin doit parler du profil du visiteur, pas du bilan en general.
   * Trois paliers, trois conclusions : si deux se ressemblent, c'est que le
   * texte est redevenu generique sans qu'on s'en apercoive.
   */
  it('donne une conclusion propre a chaque palier', () => {
    const paliers = [0.1, 0.3, 0.8].map((n) => headlineFor(n));

    for (const palier of paliers) {
      expect(palier.conclusion.length).toBeGreaterThan(0);
      for (const paragraphe of palier.conclusion) {
        expect(paragraphe.trim().length).toBeGreaterThan(40);
      }
    }

    const textes = paliers.map((p) => p.conclusion.join(' '));
    expect(new Set(textes).size, 'deux paliers partagent la meme conclusion').toBe(
      textes.length
    );
  });
});

describe('payloadToText', () => {
  it('reprend le contact, la synthese et les reponses', () => {
    const text = payloadToText({
      prenom: 'Camille',
      telephone: '+41 79 000 00 00',
      email: 'camille@example.ch',
      consentement: true,
      envoyeLe: '2026-01-01T00:00:00.000Z',
      synthese: [{ axe: 'Énergie', niveau: 75 }],
      reponses: [{ question: 'Dormez-vous bien ?', reponse: 'Non' }],
    });

    expect(text).toContain('Camille');
    // Le numero est la raison d'etre du formulaire : il doit arriver en clair
    expect(text).toContain('+41 79 000 00 00');
    expect(text).toContain('camille@example.ch');
    expect(text).toContain('- Énergie : 75 %');
    expect(text).toContain('- Dormez-vous bien ? : Non');
  });
});

describe('donnees du questionnaire', () => {
  it('couvre les cinq axes commentes dans le compte rendu', () => {
    const used = new Set(
      steps.flatMap((step) => step.questions.map((q) => q.axis))
    );
    expect([...used].sort()).toEqual(axes.map((a) => a.key).sort());
  });

  it('propose des identifiants de question uniques', () => {
    const ids = steps.flatMap((step) => step.questions.map((q) => q.id));
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('n\u2019utilise que des identifiants simples, utilisables en selecteur', () => {
    for (const step of steps) {
      for (const question of step.questions) {
        expect(question.id).toMatch(/^[a-z][a-z0-9-]*$/);
      }
    }
  });

  it('offre partout au moins une reponse neutre et une reponse marquee', () => {
    for (const step of steps) {
      for (const question of step.questions) {
        const scores = question.choices.map((c) => c.score);
        expect(Math.min(...scores)).toBe(0);
        expect(Math.max(...scores)).toBe(2);
      }
    }
  });

  it('donne a chaque axe un texte haut et un texte bas distincts', () => {
    for (const axis of axes) {
      expect(axis.high).not.toBe(axis.low);
      expect(axis.high.length).toBeGreaterThan(30);
      expect(axis.low.length).toBeGreaterThan(10);
    }
  });
});

describe('isUnderweight', () => {
  it('reconnait le test de Florie : 40 kg', () => {
    expect(isUnderweight(165, 40)).toBe(true);
    expect(isUnderweight(165, 40, 61)).toBe(true);
  });

  it('ne s\u2019alarme pas d\u2019un poids dans la norme', () => {
    expect(isUnderweight(165, 60)).toBe(false);
    expect(isUnderweight(180, 90)).toBe(false);
  });

  it('bascule a un indice de 18,5', () => {
    // 1,70 m : 18,5 x 1,70 x 1,70 = 53,465 kg
    expect(isUnderweight(170, 53.4)).toBe(true);
    expect(isUnderweight(170, 53.5)).toBe(false);
  });

  it('ne conclut rien sans taille ni poids, ni avant 18 ans', () => {
    expect(isUnderweight(0, 40)).toBe(false);
    expect(isUnderweight(165, 0)).toBe(false);
    expect(isUnderweight(Number.NaN, 40)).toBe(false);
    expect(isUnderweight(160, 40, 15)).toBe(false);
  });
});

/*
 * Un theme qui enumere des signes ne cite que ceux qui sont coches [Florie,
 * 2026-12-02, « Et s'il n'y a que les douleurs ou que le froid ? »].
 */
describe('axisText', () => {
  const answersFor = (picked: Record<string, number>) =>
    steps.flatMap((step) =>
      step.questions.map((q) => ({ axis: q.axis, score: picked[q.id] ?? 0, question: q.id }))
    );
  const textOf = (key: string, picked: Record<string, number>) =>
    axisText(scoreAnswers(answersFor(picked), axes).find((axis) => axis.key === key)!);

  it('ne cite que les signes coches', () => {
    expect(textOf('inflammation', { frilosite: 2, muscles: 1 })).not.toContain('maux de tête');
    const text = textOf('inflammation', { frilosite: 2, 'maux-de-tete': 1 });
    expect(text).toBe(
      "Des maux de tête, le froid qui vous saisit : ces signes racontent quelque chose. Ils valent la peine d'être mesurés."
    );
  });

  it('accorde au singulier un signe seul', () => {
    // Un seul signe ne depasse le seuil que s'il pese assez : 2 + 1 sur 8
    const text = textOf('inflammation', { frilosite: 2, articulations: 1, muscles: 0 });
    expect(text).toContain('ces signes');
    const alone = axisText({
      ...axes.find((axis) => axis.key === 'inflammation')!,
      ratio: 0.5,
      noticed: ['frilosite'],
    });
    expect(alone).toBe("Le froid qui vous saisit : ce signe raconte quelque chose. Il vaut la peine d'être mesuré.");
  });

  it('cite les douleurs une seule fois, articulations et muscles compris', () => {
    const text = textOf('inflammation', { articulations: 2, muscles: 2 });
    expect(text.match(/douleurs/g)).toHaveLength(1);
  });

  it('reprend la phrase de Florie quand tout est coche', () => {
    expect(textOf('inflammation', { articulations: 2, muscles: 2, 'maux-de-tete': 2, frilosite: 2 })).toBe(
      axes.find((axis) => axis.key === 'inflammation')!.high
    );
  });

  it('ne parle jamais de poids a qui ne l\u2019a pas coche', () => {
    const text = textOf('cellules', { peau: 2, cheveux: 2 });
    expect(text).not.toContain('poids');
    expect(text.startsWith('Une peau sèche, des cheveux fragiles : ')).toBe(true);
  });

  it('garde la phrase « si tout va bien » sous le seuil', () => {
    expect(textOf('inflammation', {})).toBe(axes.find((axis) => axis.key === 'inflammation')!.low);
  });
});
