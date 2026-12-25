import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { cpSync, existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { createHmac } from 'node:crypto';
import { request } from 'node:http';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { z } from 'astro/zod';
import { parse as parseYaml } from 'yaml';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { collections } from '../src/content.config';
import { contact, leadEndpoint } from '../src/config';
import {
  CATEGORIES,
  CTAS,
  LIMITS,
  adviceChecks,
  containsKeyword,
  countWords,
  requiredChecks,
  slugify,
  textLength,
  type ArticleDraft,
} from '../src/lib/article-rules';

/**
 * Le back-office, de bout en bout : le vrai public/api/blog.php tourne sur le
 * serveur d'essai de `npm run bo`, dont le faux GitHub ecrit dans une copie
 * temporaire des articles. Rien ne touche a src/content/blog.
 *
 * Il suppose un `astro build` prealable : le script `npm test` l'enchaine.
 * PHP est donc necessaire : sans lui, le test tombe plutot que de se taire.
 */
const ROOT = new URL('../', import.meta.url).pathname;
const DIST = join(ROOT, 'dist');
const EM_DASH = '\u2014';

/** Le meme schema que le build, avec un `image()` qui se contente du chemin. */
const schema = (collections.blog as any).schema({ image: () => z.string() });

interface Response {
  status: number;
  data: any;
}

/** Un serveur de back-office isole, avec son dossier d'articles et sa session. */
class BackOffice {
  private process?: ChildProcess;
  private port = 0;
  private cookie = '';
  private csrf = '';
  readonly dir = mkdtempSync(join(tmpdir(), 'nd-back-office-'));

  async start(config = join(ROOT, 'tools/local-config.php')) {
    cpSync(join(ROOT, 'src/content/blog'), join(this.dir, 'src/content/blog'), { recursive: true });
    this.port = await freePort();
    this.process = spawn(
      'php',
      ['-S', `localhost:${this.port}`, '-t', DIST, join(ROOT, 'tools/local-server.php')],
      {
        stdio: 'ignore',
        // Son propre groupe de processus : stop() arrete aussi les quatre
        // ouvriers de PHP_CLI_SERVER_WORKERS, qui sinon survivent a la suite
        // et s'accumulent d'un lancement a l'autre (898 retrouves le 2026-12-01).
        detached: true,
        env: {
          ...process.env,
          BO_LOCAL_CONFIG: config,
          BO_PORT: String(this.port),
          BO_CONTENT_ROOT: this.dir,
          PHP_CLI_SERVER_WORKERS: '4',
          // Tentatives de connexion, sessions et faux GitHub restent dans ce dossier
          TMPDIR: this.dir,
        },
      }
    );
    for (let attempt = 0; attempt < 50; attempt += 1) {
      const up = await this.call('GET', 'session').catch(() => null);
      if (up) return;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    throw new Error('Le serveur PHP ne demarre pas : `php` est-il installe ?');
  }

  stop() {
    // Le signe moins vise tout le groupe : le serveur et ses ouvriers.
    if (this.process?.pid) {
      try {
        process.kill(-this.process.pid, 'SIGTERM');
      } catch {
        this.process.kill();
      }
    }
    rmSync(this.dir, { recursive: true, force: true });
  }

  /** node:http plutot que fetch : Happy DOM remplace le fetch global, et ses cookies avec. */
  call(
    method: string,
    action: string,
    body?: object,
    headers: Record<string, string> = {},
    script = 'blog.php'
  ): Promise<Response> {
    return new Promise((resolve, reject) => {
      const payload = body ? JSON.stringify(body) : undefined;
      const req = request(
        {
          host: 'localhost',
          port: this.port,
          method,
          path: `/api/${script}?action=${action}`,
          headers: {
            ...(payload ? { 'Content-Type': 'application/json', 'X-CSRF-Token': this.csrf } : {}),
            ...(this.cookie ? { Cookie: this.cookie } : {}),
            ...headers,
          },
        },
        (res) => {
          const chunks: Buffer[] = [];
          res.on('data', (chunk) => chunks.push(chunk));
          res.on('end', () => {
            const cookie = res.headers['set-cookie']?.[0];
            // Un appel anonyme (Cookie impose) ne remplace pas la session de la suite
            if (cookie && headers.Cookie === undefined) this.cookie = cookie.split(';')[0];
            resolve({
              status: res.statusCode ?? 0,
              data: JSON.parse(Buffer.concat(chunks).toString() || '{}'),
            });
          });
        }
      );
      req.on('error', reject);
      req.end(payload);
    });
  }

  /** Une page servie telle quelle : statut et emplacement de la redirection. */
  page(path: string): Promise<{ status: number; location?: string; body: string }> {
    return new Promise((resolve, reject) => {
      const req = request({ host: 'localhost', port: this.port, path }, (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk) => chunks.push(chunk));
        res.on('end', () =>
          resolve({
            status: res.statusCode ?? 0,
            location: res.headers.location,
            body: Buffer.concat(chunks).toString(),
          })
        );
      });
      req.on('error', reject);
      req.end();
    });
  }

  /** Une page ouverte dans la session de Florie, sans suivre la redirection. */
  open(path: string, cookie = this.cookie): Promise<{ status: number; location?: string; body: string }> {
    return new Promise((resolve, reject) => {
      const req = request({ host: 'localhost', port: this.port, path, headers: { Cookie: cookie } }, (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk) => chunks.push(chunk));
        res.on('end', () =>
          resolve({ status: res.statusCode ?? 0, location: res.headers.location, body: Buffer.concat(chunks).toString() })
        );
      });
      req.on('error', reject);
      req.end();
    });
  }

  async login(password = 'test') {
    const response = await this.call('POST', 'login', { password });
    if (response.data.csrf) this.csrf = response.data.csrf;
    return response;
  }

  /** Les bilans du quiz : meme session que le blog, autre fichier. */
  bilans(method: string, action: string, body?: object, headers: Record<string, string> = {}) {
    return this.call(method, action, body, headers, 'bilans.php');
  }

  /** Les dossiers clients : meme session, troisieme fichier. */
  clients(method: string, action: string, body?: object, headers: Record<string, string> = {}) {
    return this.call(method, action, body, headers, 'clients.php');
  }

  invitations(method: string, action: string, body?: object, headers: Record<string, string> = {}) {
    return this.call(method, action, body, headers, 'invitations.php');
  }

  /** Les e-mails « envoyes » par le serveur d'essai, du plus ancien au plus recent. */
  mails(): string[] {
    const log = join(this.dir, 'nd-bilans-mails.txt');
    return existsSync(log) ? readFileSync(log, 'utf-8').split('\n---\n').filter(Boolean) : [];
  }

  /** Envoie un fichier comme le formulaire de l'admin : en multipart, avec le jeton. */
  upload(client: string, name: string, content: Buffer, headers: Record<string, string> = {}, unique = false): Promise<Response> {
    const boundary = `----nd${Date.now()}`;
    const body = Buffer.concat([
      Buffer.from(unique ? `--${boundary}\r\nContent-Disposition: form-data; name="unique"\r\n\r\n1\r\n` : ''),
      Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="client"\r\n\r\n${client}\r\n`),
      Buffer.from(
        `--${boundary}\r\nContent-Disposition: form-data; name="document"; filename="${name}"\r\nContent-Type: application/octet-stream\r\n\r\n`
      ),
      content,
      Buffer.from(`\r\n--${boundary}--\r\n`),
    ]);
    return new Promise((resolve, reject) => {
      const req = request(
        {
          host: 'localhost',
          port: this.port,
          method: 'POST',
          path: '/api/clients.php?action=upload',
          headers: {
            'Content-Type': `multipart/form-data; boundary=${boundary}`,
            'Content-Length': body.length,
            'X-CSRF-Token': this.csrf,
            Cookie: this.cookie,
            ...headers,
          },
        },
        (res) => {
          const chunks: Buffer[] = [];
          res.on('data', (chunk) => chunks.push(chunk));
          res.on('end', () =>
            resolve({ status: res.statusCode ?? 0, data: JSON.parse(Buffer.concat(chunks).toString() || '{}') })
          );
        }
      );
      req.on('error', reject);
      req.end(body);
    });
  }

  /** Un document tel que le navigateur le recoit : octets et en-tetes. */
  download(path: string, cookie = this.cookie): Promise<{ status: number; type?: string; body: Buffer }> {
    return new Promise((resolve, reject) => {
      const req = request({ host: 'localhost', port: this.port, path, headers: { Cookie: cookie } }, (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk) => chunks.push(chunk));
        res.on('end', () =>
          resolve({ status: res.statusCode ?? 0, type: res.headers['content-type'], body: Buffer.concat(chunks) })
        );
      });
      req.on('error', reject);
      req.end();
    });
  }

  /** Un visiteur du site : aucun cookie de session. */
  sendBilan(body: object) {
    return this.bilans('POST', 'envoyer', body, { Cookie: '' });
  }

  /** Le formulaire de rappel poste sans JavaScript : encode comme un formulaire. */
  postForm(path: string, fields: Record<string, string>): Promise<{ status: number; location?: string }> {
    const body = new URLSearchParams(fields).toString();
    return new Promise((resolve, reject) => {
      const req = request(
        {
          host: 'localhost',
          port: this.port,
          method: 'POST',
          path,
          headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'Content-Length': Buffer.byteLength(body) },
        },
        (res) => {
          res.resume();
          res.on('end', () => resolve({ status: res.statusCode ?? 0, location: res.headers.location }));
        }
      );
      req.on('error', reject);
      req.end(body);
    });
  }

  get bilansDir() {
    return join(this.dir, 'nd-bilans');
  }

  save(article: object) {
    return this.call('POST', 'save', article);
  }

  file(slug: string) {
    return readFileSync(join(this.dir, 'src/content/blog', `${slug}.md`), 'utf-8');
  }

  exists(relative: string) {
    return existsSync(join(this.dir, 'src/content/blog', relative));
  }
}

const freePort = () =>
  new Promise<number>((resolve) => {
    const server = createServer();
    server.listen(0, () => {
      const { port } = server.address() as { port: number };
      server.close(() => resolve(port));
    });
  });

/** Ouvre le fichier comme le build : l'en-tete YAML, puis le texte. */
function readArticle(source: string) {
  const [, header, body] = source.match(/^---\n([\s\S]*?)\n---\n?([\s\S]*)$/)!;
  return { data: parseYaml(header) as Record<string, any>, body: body.trim() };
}

let unique = 0;

/** Un article valide et publiable : chaque cas ne change que ce qu'il teste. */
function validArticle(overrides: Record<string, unknown> = {}) {
  unique += 1;
  const keyword = `sujet numero ${unique}`;
  return {
    slug: '',
    keyword,
    title: `Un titre sur le ${keyword}`,
    seoTitle: '',
    description: `Une description assez longue pour le ${keyword}, avec une vraie raison de cliquer dessus.`,
    category: 'Nutrition',
    cta: 'bilan',
    coverAlt: '',
    body: `Ce premier paragraphe parle du ${keyword} et compte assez de caractères pour passer le seuil minimal.\n\n## Un intertitre\n\nLa suite.`,
    faq: [],
    pubDate: '2026-10-01',
    updatedDate: '',
    draft: false,
    image: null,
    removeImage: false,
    ...overrides,
  };
}

const text = (length: number) => 'a'.repeat(length);

const faqItem = (overrides: Record<string, string> = {}) => ({
  question: 'Une question assez longue ?',
  answer: 'Une réponse assez longue pour dépasser le seuil minimal.',
  ...overrides,
});

/** Un PNG d'un pixel : le plus petit fichier que blog.php reconnaisse comme une image. */
const PNG =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';

const bo = new BackOffice();
const repositoryFiles = readdirSync(join(ROOT, 'src/content/blog'));

beforeAll(async () => {
  if (!existsSync(join(DIST, 'api/blog.php'))) {
    throw new Error('dist/ est absent : lancez `npm run build` avant les tests, ou `npm test`.');
  }
  await bo.start();
  await bo.login();
}, 30000);

afterAll(() => bo.stop());

/*
 * Un article que le PHP accepte et que le schema refuse bloque toute mise en
 * ligne : le build echoue sur `main`, pour tous les articles. Chaque cas passe
 * donc par les trois : les limites de l'editeur fabriquent la valeur, le
 * schema et le PHP doivent rendre le meme verdict.
 */
describe('le schema et blog.php rendent le meme verdict', () => {
  interface Case {
    name: string;
    overrides: Record<string, unknown>;
    accepted: boolean;
  }

  const bounds = (name: string, min: number, max: number, field = name): Case[] => [
    { name: `${name} a ${min - 1}`, overrides: { [field]: text(min - 1) }, accepted: false },
    { name: `${name} a ${min}`, overrides: { [field]: text(min) }, accepted: true },
    { name: `${name} a ${max}`, overrides: { [field]: text(max) }, accepted: true },
    { name: `${name} a ${max + 1}`, overrides: { [field]: text(max + 1) }, accepted: false },
  ];

  const faqBounds = (key: 'question' | 'answer'): Case[] =>
    [LIMITS[key].min - 1, LIMITS[key].min, LIMITS[key].max, LIMITS[key].max + 1].map((length) => ({
      name: `${key} a ${length}`,
      overrides: { faq: [faqItem({ [key]: text(length) })] },
      accepted: length >= LIMITS[key].min && length <= LIMITS[key].max,
    }));

  const cases: Case[] = [
    ...bounds('title', LIMITS.title.min, LIMITS.title.max),
    ...bounds('seoTitle', LIMITS.seoTitle.min, LIMITS.seoTitle.max),
    ...bounds('description', LIMITS.description.min, LIMITS.description.max),
    ...bounds('keyword', LIMITS.keyword.min, LIMITS.keyword.max),
    ...faqBounds('question'),
    ...faqBounds('answer'),
    // Zod 4 compte en points de code : si cela change, ces deux cas tombent
    {
      name: 'description a 160 avec un emoji',
      overrides: { description: text(159) + '\u{1F34E}' },
      accepted: true,
    },
    {
      name: 'description a 161 avec un emoji',
      overrides: { description: text(160) + '\u{1F34E}' },
      accepted: false,
    },
    ...CATEGORIES.map((category) => ({
      name: `rubrique ${category}`,
      overrides: { category },
      accepted: true,
    })),
    { name: 'rubrique inconnue', overrides: { category: 'Sport' }, accepted: false },
    ...Object.keys(CTAS).map((cta) => ({ name: `renvoi ${cta}`, overrides: { cta }, accepted: true })),
    { name: 'renvoi inconnu', overrides: { cta: 'boutique' }, accepted: false },
    { name: 'date de publication absente', overrides: { pubDate: '' }, accepted: false },
    { name: 'date de publication sans sens', overrides: { pubDate: 'bientot' }, accepted: false },
    { name: 'date de mise a jour', overrides: { updatedDate: '2026-10-20' }, accepted: true },
    { name: 'date de mise a jour sans sens', overrides: { updatedDate: 'hier' }, accepted: false },
  ];

  /** L'en-tete que ces valeurs donneraient, sans passer par le PHP. */
  const toFrontmatter = (article: ReturnType<typeof validArticle>) =>
    Object.fromEntries(
      Object.entries({
        title: article.title,
        seoTitle: article.seoTitle,
        description: article.description,
        keyword: article.keyword,
        pubDate: article.pubDate,
        updatedDate: article.updatedDate,
        category: article.category,
        faq: article.faq,
        cta: article.cta,
        draft: article.draft,
      }).filter(([key, value]) => value !== '' || !['seoTitle', 'updatedDate'].includes(key))
    );

  it.each(cases)('$name', async ({ overrides, accepted }) => {
    const article = validArticle({ draft: true, ...overrides });

    expect(schema.safeParse(toFrontmatter(article)).success, 'verdict du schema').toBe(accepted);

    const response = await bo.save(article);
    expect(response.status, `verdict de blog.php : ${response.data.error}`).toBe(accepted ? 200 : 400);

    if (accepted) {
      const written = readArticle(bo.file(response.data.slug));
      const result = schema.safeParse(written.data);
      expect(result.success, 'le schema doit accepter le fichier ecrit').toBe(true);
    }
  });

  it('ne retient une couverture qu’avec sa description', async () => {
    const image = { data: PNG };

    const without = await bo.save(validArticle({ image, coverAlt: text(LIMITS.coverAlt.min - 1) }));
    expect(without.status).toBe(400);
    expect(schema.safeParse({ ...toFrontmatter(validArticle()), cover: 'a.png', coverAlt: 'abcd' }).success).toBe(false);

    const tooLong = await bo.save(validArticle({ image, coverAlt: text(LIMITS.coverAlt.max + 1) }));
    expect(tooLong.status).toBe(400);

    const saved = await bo.save(validArticle({ image, coverAlt: 'Une assiette de légumes' }));
    expect(saved.status).toBe(200);

    const written = readArticle(bo.file(saved.data.slug));
    expect(written.data.cover).toBe(`./images/${saved.data.slug}.png`);
    expect(written.data.coverAlt).toBe('Une assiette de légumes');
    expect(bo.exists(`images/${saved.data.slug}.png`)).toBe(true);
    expect(schema.safeParse(written.data).success).toBe(true);
  });
});

describe('le nettoyage de ce qu’envoie le formulaire', () => {
  const bodyOf = async (body: string) => {
    const response = await bo.save(validArticle({ body, draft: true }));
    expect(response.status, response.data.error).toBe(200);
    return readArticle(bo.file(response.data.slug)).body;
  };

  it('ne garde aucun tiret cadratin, sous aucune forme', async () => {
    const saved = await bo.save(
      validArticle({
        title: `Un titre ${EM_DASH} assez long pour passer`,
        description: `Une description ${EM_DASH} ${text(70)}`,
        body: `Un ${EM_DASH} deux &mdash; trois &#8212; quatre -- cinq --- six`,
        draft: true,
      })
    );
    const source = bo.file(saved.data.slug);

    expect(source).not.toContain(EM_DASH);
    expect(source).not.toContain('&mdash;');
    expect(source).not.toContain('&#8212;');
    expect(readArticle(source).body).not.toMatch(/-{2,}/);
  });

  it('ne touche pas aux tirets d’une adresse', async () => {
    expect(await bodyOf('Voir [ce site](https://exemple.ch/a--b) -- ici.')).toBe(
      'Voir [ce site](https://exemple.ch/a--b) - ici.'
    );
  });

  it('laisse intacts les tableaux et les filets', async () => {
    const table = '| Avant | Après |\n| --- | --- |\n| un | deux |\n\n---\n\nFin.';
    expect(await bodyOf(table)).toBe(table);
  });

  it('retire le HTML', async () => {
    expect(await bodyOf('Avant <script>alert(1)</script> après <b>gras</b> et 3 < 5.')).toBe(
      'Avant alert(1) après gras et 3 < 5.'
    );
  });

  it('ne laisse qu’un seul titre de niveau 1 sur la page', async () => {
    expect(await bodyOf('# Un\n\nTitre souligné\n===\n\n## Deux')).toBe('## Un\n\n## Titre souligné\n\n## Deux');
  });

  it('donne aux liens internes l’adresse canonique de la page', async () => {
    const body = await bodyOf(
      '[a](/bilan) [b](/bilan/) [c](/mentions-legales#eco-conception) [d](https://natureetdietetique.com/ateliers) [e](https://www.natureetdietetique.ch/l-eau/) [f](/images/logo-blanc.png) [g](https://exemple.ch/page)'
    );
    expect(body).toBe(
      '[a](/bilan/) [b](/bilan/) [c](/mentions-legales/#eco-conception) [d](/ateliers/) [e](/l-eau/) [f](/images/logo-blanc.png) [g](https://exemple.ch/page)'
    );
  });

  it('refuse une image dans le texte, qui peut faire echouer le build', async () => {
    const response = await bo.save(validArticle({ body: `![photo](./absente.jpg) ${text(120)}`, draft: true }));
    expect(response.status).toBe(400);
    expect(response.data.error).toContain('couverture');
  });

  it('ecarte les questions laissees vides dans le formulaire', async () => {
    const saved = await bo.save(
      validArticle({ faq: [{ question: ' ', answer: '' }, faqItem()], draft: true })
    );
    expect(readArticle(bo.file(saved.data.slug)).data.faq).toEqual([faqItem()]);
  });

  it('resserre les espaces et retire les caracteres de controle', async () => {
    const saved = await bo.save(
      validArticle({ title: '  Un   titre\u0007 assez\nlong pour passer  ', draft: true })
    );
    expect(readArticle(bo.file(saved.data.slug)).data.title).toBe('Un titre assez long pour passer');
  });

  it('ne plante pas sur des champs du mauvais type', async () => {
    const response = await bo.save(
      validArticle({ title: ['liste'], faq: 'pas une liste', draft: true })
    );
    expect(response.status).toBe(400);

    // Une ligne de faq illisible vaut une ligne vide : elle est ecartee
    const faq = await bo.save(validArticle({ faq: ['pas un objet'], draft: true }));
    expect(faq.status).toBe(200);
    expect(readArticle(bo.file(faq.data.slug)).data.faq).toBeUndefined();
  });

  it('refuse un fichier qui n’est pas une image', async () => {
    const response = await bo.save(
      validArticle({ image: { data: Buffer.from('<?php echo 1;').toString('base64') }, coverAlt: 'Une photo' })
    );
    expect(response.status).toBe(400);
    expect(response.data.error).toContain('image');
  });
});

/*
 * Ces regles ne sont pas dans le schema : ce sont celles que
 * tests/site-integrity.test.ts garde sur les pages publiees. Sans elles, un
 * article de Florie ferait tomber `npm test` au prochain commit de code.
 */
describe('ce que blog.php exige d’un article publie', () => {
  it('publie un article qui respecte tout', async () => {
    const response = await bo.save(validArticle());
    expect(response.status, response.data.error).toBe(200);
    expect(response.data.draft).toBe(false);
    expect(readArticle(bo.file(response.data.slug)).data.draft).toBeUndefined();
  });

  it.each([
    ['le titre pour Google', { seoTitle: 'Un titre sans le bon sujet' }, 'titre pour Google'],
    ['la description', { description: text(80) }, 'description'],
    ['le texte', { body: text(120) }, 'texte'],
  ])('veut l’expression visee dans %s', async (_, overrides, message) => {
    const response = await bo.save(validArticle(overrides));
    expect(response.status).toBe(400);
    expect(response.data.error).toContain(message);

    // Un brouillon peut rester inacheve
    expect((await bo.save(validArticle({ ...overrides, draft: true }))).status).toBe(200);
  });

  it('cherche l’expression sans se soucier de la casse, du gras ni de l’apostrophe', async () => {
    const response = await bo.save(
      validArticle({
        keyword: "L'eau du robinet",
        title: 'Que vaut l’eau du robinet chez nous ?',
        description: `Tout sur l’EAU du robinet : ${text(60)}`,
        body: `Parlons de **l'eau** du [robinet](/l-eau/) ici et maintenant. ${text(100)}`,
      })
    );
    expect(response.status, response.data.error).toBe(200);
  });

  it('demande un titre pour Google quand celui de l’article est trop long', async () => {
    const article = validArticle();
    const longTitle = `${article.keyword} ${text(60)}`;

    const refused = await bo.save({ ...article, title: longTitle });
    expect(refused.status).toBe(400);
    expect(refused.data.error).toContain('titre pour Google');

    const accepted = await bo.save({ ...article, title: longTitle, seoTitle: `${article.keyword} en clair` });
    expect(accepted.status, accepted.data.error).toBe(200);
  });

  it('refuse un texte presque vide', async () => {
    const keyword = 'texte trop court';
    const response = await bo.save(validArticle({
      keyword,
      title: `Un titre sur ${keyword}`,
      description: `Une description sur ${keyword}, assez longue pour passer le seuil des longueurs du schema.`,
      body: keyword,
    }));
    expect(response.status).toBe(400);
    expect(response.data.error).toContain('court');
  });

  /*
   * Les motifs viennent de tests/site-integrity.test.ts. Le premier est aussi
   * une question de droit : le titre est reglemente en Suisse (LPSan).
   */
  it.each([
    ['diététicienne', 'réglementé'],
    ['dieteticien', 'réglementé'],
    ['la CNIL', 'CNIL'],
    ['ADELI', 'ADELI'],
    ['le code de la santé publique', 'santé publique'],
    ["l'Assurance maladie", 'caisse maladie'],
    ['l’Assurance maladie', 'caisse maladie'],
    ['votre mutuelle', 'complémentaire'],
  ])('refuse « %s » sur une page publiee', async (word, message) => {
    const inBody = validArticle();
    const refused = await bo.save({ ...inBody, body: `${inBody.body} Il y a ${word} ici.` });
    expect(refused.status).toBe(400);
    expect(refused.data.error).toContain(message);

    const inFaq = await bo.save(
      validArticle({ faq: [faqItem({ answer: `Une réponse où il y a ${word} au milieu du texte.` })] })
    );
    expect(inFaq.status).toBe(400);
  });

  it('accepte le nom du site, qui n’est pas le titre reglemente', async () => {
    const article = validArticle();
    const response = await bo.save({ ...article, body: `${article.body} Nature & diététique, à Matran.` });
    expect(response.status, response.data.error).toBe(200);
  });

  it('refuse deux pages au meme titre ou a la meme description', async () => {
    const first = validArticle();
    expect((await bo.save(first)).status).toBe(200);

    const sameDescription = validArticle();
    const refused = await bo.save({
      ...sameDescription,
      description: first.description,
      keyword: first.keyword.slice(0, -1) + 'x',
    });
    expect(refused.status).toBe(400);
  });

  it('refuse deux articles sur la meme expression', async () => {
    const first = validArticle();
    expect((await bo.save(first)).status).toBe(200);

    const refused = await bo.save(
      validArticle({ keyword: first.keyword, title: first.title + ' bis', body: first.body })
    );
    expect(refused.status).toBe(400);
    expect(refused.data.error).toContain('expression');
  });

  describe('les liens', () => {
    const withLink = (link: string) => {
      const article = validArticle();
      return { ...article, body: `${article.body} Voir [ce lien](${link}).` };
    };

    it.each([
      '/bilan/',
      '/bilan',
      '/mentions-legales/#eco-conception',
      '/blog/faim-emotionnelle/',
      '/images/logo-blanc.png',
      '#une-partie',
      'https://exemple.ch/',
      'mailto:contact@exemple.ch',
      'tel:+41000000000',
    ])('accepte %s', async (link) => {
      const response = await bo.save(withLink(link));
      expect(response.status, response.data.error).toBe(200);
    });

    it.each([
      '/page-inconnue/',
      '/blog/article-inconnu/',
      // Le modele existe en brouillon, mais il n'a pas de page
      '/blog/modele-article/',
      '/images/absente.png',
      'bilan',
      './bilan',
      'www.exemple.ch',
      'javascript:alert(1)',
    ])('refuse %s', async (link) => {
      const response = await bo.save(withLink(link));
      expect(response.status).toBe(400);
      expect(response.data.error).toContain('ne mène nulle part');
    });

    it('accepte un lien vers un article qui vient d’etre publie', async () => {
      const first = await bo.save(validArticle());
      const response = await bo.save(withLink(`/blog/${first.data.slug}/`));
      expect(response.status, response.data.error).toBe(200);
    });

    it('refuse un lien vers un brouillon, qui n’a pas de page', async () => {
      const draft = await bo.save(validArticle({ draft: true }));
      const response = await bo.save(withLink(`/blog/${draft.data.slug}/`));
      expect(response.status).toBe(400);
    });
  });
});

describe('modifier un article', () => {
  /*
   * Le risque du portage : LNBIENETRE ne lisait que des lignes a plat. Ici, un
   * article ouvert puis enregistre sans rien toucher ne doit rien perdre, ni
   * sa faq, ni son renvoi, ni le moindre mot.
   */
  it.each(
    readdirSync(join(ROOT, 'src/content/blog'))
      .filter((name) => name.endsWith('.md') && name !== 'modele-article.md')
      .map((name) => name.slice(0, -3))
  )('reecrit %s a l’identique', async (slug) => {
    const original = readArticle(readFileSync(join(ROOT, 'src/content/blog', `${slug}.md`), 'utf-8'));
    const { articles } = (await bo.call('GET', 'list')).data;
    const article = articles.find((entry: any) => entry.slug === slug);

    const response = await bo.save({ ...article, image: null, removeImage: false });
    expect(response.status, response.data.error).toBe(200);

    const written = readArticle(bo.file(slug));
    expect(written.body).toBe(original.body);
    expect(written.data).toEqual(original.data);
    expect(schema.safeParse(written.data).success).toBe(true);
  });

  it('relit tous les champs d’un article ecrit par le back-office', async () => {
    const sent = validArticle({
      seoTitle: '',
      updatedDate: '2026-10-20',
      category: 'Bien-être',
      cta: 'rendez-vous',
      faq: [faqItem(), faqItem({ question: 'Une autre « question » ? Oui : "ici".' })],
      image: { data: PNG },
      coverAlt: 'Une photo : "avec" des guillemets',
      draft: true,
    });
    const { slug } = (await bo.save(sent)).data;

    const { articles } = (await bo.call('GET', 'list')).data;
    const article = articles.find((entry: any) => entry.slug === slug);

    expect(article).toMatchObject({
      keyword: sent.keyword,
      title: sent.title,
      description: sent.description,
      pubDate: sent.pubDate,
      updatedDate: sent.updatedDate,
      category: sent.category,
      cta: sent.cta,
      faq: sent.faq,
      coverAlt: sent.coverAlt,
      cover: `./images/${slug}.png`,
      draft: true,
      body: sent.body,
    });
  });

  it('garde l’adresse quand l’expression visee change', async () => {
    const first = validArticle();
    const { slug } = (await bo.save(first)).data;
    const keyword = 'une tout autre expression';

    const response = await bo.save({
      ...first,
      slug,
      keyword,
      title: `Un titre sur ${keyword}`,
      description: `Une description sur ${keyword}, assez longue pour passer le seuil du schema.`,
      body: `${first.body} Et ${keyword}.`,
    });

    expect(response.data.slug).toBe(slug);
    expect(readArticle(bo.file(slug)).data.keyword).toBe(keyword);
  });

  it('ne pose pas de date de mise a jour toute seule', async () => {
    const first = validArticle();
    const { slug } = (await bo.save(first)).data;
    await bo.save({ ...first, slug, body: `${first.body} Une coquille corrigée.` });

    expect(readArticle(bo.file(slug)).data.updatedDate).toBeUndefined();
  });

  it('retire l’image et son fichier a la demande', async () => {
    const first = validArticle({ image: { data: PNG }, coverAlt: 'Une photo' });
    const { slug } = (await bo.save(first)).data;
    expect(bo.exists(`images/${slug}.png`)).toBe(true);

    await bo.save({ ...first, slug, image: null, removeImage: true });

    expect(bo.exists(`images/${slug}.png`)).toBe(false);
    expect(readArticle(bo.file(slug)).data.cover).toBeUndefined();
  });

  it('refuse un article inconnu ou une adresse suspecte', async () => {
    expect((await bo.save(validArticle({ slug: 'inconnu' }))).status).toBe(404);
    expect((await bo.save(validArticle({ slug: '../../secret' }))).status).toBe(404);
    expect((await bo.save(validArticle({ slug: ['liste'] }))).status).toBe(404);
  });

  it('ne repasse pas en brouillon un article vers lequel un autre renvoie', async () => {
    const target = validArticle();
    const { slug } = (await bo.save(target)).data;
    const linking = validArticle();
    await bo.save({ ...linking, body: `${linking.body} Voir [cet article](/blog/${slug}/).` });

    const refused = await bo.save({ ...target, slug, draft: true });
    expect(refused.status).toBe(400);
    expect(refused.data.error).toContain('renvoie vers');
  });
});

describe('supprimer un article', () => {
  it('retire le fichier et son image', async () => {
    const { slug } = (await bo.save(validArticle({ image: { data: PNG }, coverAlt: 'Une photo' }))).data;

    const response = await bo.call('POST', 'delete', { slug });

    expect(response.status).toBe(200);
    expect(bo.exists(`${slug}.md`)).toBe(false);
    expect(bo.exists(`images/${slug}.png`)).toBe(false);
  });

  it('refuse tant qu’un article publie renvoie vers lui', async () => {
    const { slug } = (await bo.save(validArticle())).data;
    const linking = validArticle();
    await bo.save({ ...linking, body: `${linking.body} Voir [cet article](/blog/${slug}/).` });

    const response = await bo.call('POST', 'delete', { slug });

    expect(response.status).toBe(400);
    expect(response.data.error).toContain('renvoie vers');
    expect(bo.exists(`${slug}.md`)).toBe(true);
  });

  it('refuse un article inconnu ou une adresse suspecte', async () => {
    expect((await bo.call('POST', 'delete', { slug: 'inconnu' })).status).toBe(404);
    expect((await bo.call('POST', 'delete', { slug: '../content.config' })).status).toBe(404);
  });
});

describe('le modele d’article', () => {
  it('reste invisible et intouchable depuis le back-office', async () => {
    const { articles } = (await bo.call('GET', 'list')).data;
    expect(articles.map((entry: any) => entry.slug)).not.toContain('modele-article');

    expect((await bo.call('POST', 'delete', { slug: 'modele-article' })).status).toBe(404);
    expect((await bo.save(validArticle({ slug: 'modele-article' }))).status).toBe(404);
    expect(bo.exists('modele-article.md')).toBe(true);
  });

  it('ne se laisse pas ecraser par un nouvel article', async () => {
    const before = bo.file('modele-article');
    const response = await bo.save(
      validArticle({
        keyword: 'modèle article',
        title: 'Un modèle article pour écraser',
        description: `Un modèle article pour écraser l'autre, ${text(60)}`,
        body: `Un modèle article. ${text(120)}`,
      })
    );

    expect(response.status).toBe(400);
    expect(bo.file('modele-article')).toBe(before);
  });
});

describe('la connexion', () => {
  it('ferme tout sans session', async () => {
    const stranger = new BackOffice();
    await stranger.start();
    try {
      expect((await stranger.call('GET', 'session')).data.authenticated).toBe(false);
      expect((await stranger.call('GET', 'list')).status).toBe(401);
      expect((await stranger.call('POST', 'save', validArticle())).status).toBe(401);
      expect((await stranger.call('POST', 'delete', { slug: 'faim-emotionnelle' })).status).toBe(401);
      expect((await stranger.call('GET', 'status')).status).toBe(401);
      expect(stranger.exists('faim-emotionnelle.md')).toBe(true);
    } finally {
      stranger.stop();
    }
  }, 30000);

  it('refuse un mauvais mot de passe, puis bloque apres cinq essais', async () => {
    const stranger = new BackOffice();
    await stranger.start();
    try {
      const attempts = await Promise.all([1, 2, 3, 4].map(() => stranger.login('mauvais')));
      expect(attempts.map((attempt) => attempt.status)).toEqual([401, 401, 401, 401]);
      expect((await stranger.login('mauvais')).status).toBe(401);

      // Le bon mot de passe ne passe plus non plus
      expect((await stranger.login('test')).status).toBe(429);
    } finally {
      stranger.stop();
    }
  }, 30000);

  it('exige le jeton de la session pour toute ecriture', async () => {
    const before = bo.file('faim-emotionnelle');
    const response = await bo.call('POST', 'delete', { slug: 'faim-emotionnelle' }, { 'X-CSRF-Token': 'faux' });

    expect(response.status).toBe(403);
    expect(bo.file('faim-emotionnelle')).toBe(before);
  });

  it('referme la session a la deconnexion', async () => {
    const visitor = new BackOffice();
    await visitor.start();
    try {
      expect((await visitor.login()).status).toBe(200);
      expect((await visitor.call('GET', 'list')).status).toBe(200);

      await visitor.call('POST', 'logout', {});

      expect((await visitor.call('GET', 'list')).status).toBe(401);
    } finally {
      visitor.stop();
    }
  }, 30000);

  /*
   * Rien ne doit partir avec une valeur inventee : tant que le jeton et le mot
   * de passe n'ont pas ete donnes, le back-office refuse de demarrer.
   */
  it('refuse de demarrer tant que la configuration porte les marqueurs', async () => {
    const unset = new BackOffice();
    await unset.start(join(ROOT, 'public/api/config-exemple.php'));
    try {
      const response = await unset.login('A_DEMANDER_A_FIDIA');
      expect(response.status).toBe(503);
      expect(response.data.error).toContain('configuré');
    } finally {
      unset.stop();
    }
  }, 30000);
});

describe('le serveur d’essai', () => {
  it('sert les pages a leur adresse canonique, comme Apache', async () => {
    expect((await bo.page('/admin/')).status).toBe(200);
    expect((await bo.page('/bilan/')).status).toBe(200);

    const redirect = await bo.page('/admin');
    expect(redirect.status).toBe(301);
    expect(redirect.location).toBe('/admin/');

    const missing = await bo.page('/page-inconnue/');
    expect(missing.status).toBe(404);
    expect(missing.body).toContain('<html');
  });
});

describe('les aides de l’editeur', () => {
  const draft = (overrides: Partial<ArticleDraft> = {}): ArticleDraft => ({
    title: 'La faim émotionnelle expliquée',
    seoTitle: '',
    description: `La faim émotionnelle : ${text(60)}`,
    keyword: 'faim émotionnelle',
    body: 'La faim émotionnelle touche tout le monde.\n\n## Une partie',
    faq: [],
    hasCover: false,
    coverAlt: '',
    ...overrides,
  });

  /** Les memes adresses des deux cotes : l'apercu de l'editeur annonce la vraie. */
  it.each([
    ['faim émotionnelle du soir', 'faim-emotionnelle-du-soir'],
    ['Œuf et cœur de bœuf', 'oeuf-et-coeur-de-boeuf'],
    ["L'eau du robinet : qualité ?", 'l-eau-du-robinet-qualite'],
    ['Cuisine à côté, être là', 'cuisine-a-cote-etre-la'],
  ])('donne a « %s » la meme adresse que blog.php', async (keyword, slug) => {
    expect(slugify(keyword)).toBe(slug);

    const response = await bo.save(validArticle({ keyword, draft: true }));
    expect(response.data.slug).toBe(slug);
  });

  it('coche ce qui bloque la publication au meme niveau que blog.php', async () => {
    const complete = draft();
    expect(requiredChecks(complete).every((check) => check.done)).toBe(true);

    const incomplete = [
      { title: 'Trop court' },
      { title: `La faim émotionnelle ${text(60)}` },
      { description: 'Trop courte, et sans le sujet.' },
      { body: 'Un texte sur autre chose.' },
    ];
    for (const overrides of incomplete) {
      expect(
        requiredChecks(draft(overrides)).every((check) => check.done),
        JSON.stringify(overrides)
      ).toBe(false);
    }
  });

  it('coche le titre Google quand il prend le relais d’un titre trop long', () => {
    const longTitle = draft({
      title: `La faim émotionnelle ${text(60)}`,
      seoTitle: 'Faim émotionnelle : la comprendre',
    });
    expect(requiredChecks(longTitle).every((check) => check.done)).toBe(true);
  });

  it('cherche l’expression comme blog.php', () => {
    expect(containsKeyword('Parlons de **faim** émotionnelle', 'faim émotionnelle')).toBe(true);
    expect(containsKeyword('Que vaut l’eau du robinet', "l'eau du robinet")).toBe(true);
    expect(containsKeyword('Sur un [sujet](/faim-emotionnelle/) voisin', 'faim-emotionnelle')).toBe(false);
    expect(containsKeyword('Un texte', '')).toBe(false);
  });

  it('suit les reperes de SEO.md', () => {
    const labels = (overrides: Partial<ArticleDraft>) =>
      adviceChecks(draft(overrides))
        .filter((check) => check.done)
        .map((check) => check.label);

    expect(labels({})).toEqual(['Expression visée dans le premier paragraphe']);
    expect(labels({ body: 'Autre sujet.\n\nLa faim émotionnelle.' })).toEqual([]);
    expect(labels({ body: '## Un\n\n## Deux\n\n## Trois' })).toContain('Au moins trois intertitres');
    expect(labels({ body: '[a](/blog/faim-emotionnelle/)' })).toEqual(['Un lien vers un autre article']);
    expect(labels({ body: '[a](/bilan/)' })).toEqual(['Un lien vers une page du cabinet']);
    expect(labels({ faq: [faqItem(), faqItem()] })).toContain('Deux à quatre questions fréquentes');
    expect(labels({ faq: [faqItem()] })).not.toContain('Deux à quatre questions fréquentes');
    expect(labels({ hasCover: true, coverAlt: 'Une photo' })).toContain('Une image de couverture décrite');
    expect(labels({ hasCover: true })).not.toContain('Une image de couverture décrite');
  });

  it('compte les caracteres comme le schema', () => {
    expect(textLength('a\u{1F34E}')).toBe(2);
  });

  it('compte les mots sans la syntaxe Markdown', () => {
    expect(countWords('## Un titre\n\n- une [liste](/bilan/) *ici* | - |')).toBe(5);
  });
});

describe('la mise en ligne', () => {
  const read = (path: string) => readFileSync(join(ROOT, path), 'utf-8');

  it('ne laisse jamais partir la configuration sur GitHub', () => {
    expect(read('.gitignore')).toContain('public/api/config.php');
  });

  it('ne recopie aucun secret dans l’exemple de configuration', () => {
    const example = read('public/api/config-exemple.php');
    expect(example).toContain("'password_hash' => 'A_DEMANDER_A_FIDIA'");
    expect(example).toContain("'github_token' => 'A_DEMANDER_A_FIDIA'");
    expect(example).toContain("'github_repo' => 'Fidia-e/NATUREETDIETETIQUE'");
    expect(example).toContain("'lespot_membre_id' => 'A_DEMANDER_A_FIDIA'");
    expect(example).toContain("'lespot_site_id' => 'A_DEMANDER_A_FIDIA'");
    expect(example).toContain("'lespot_site_secret' => 'A_DEMANDER_A_FIDIA'");
  });

  it('interdit de lire la configuration depuis un navigateur', () => {
    // La cle des bilans du quiz est protegee de la meme facon [2026-12-01]
    expect(read('dist/.htaccess')).toMatch(
      /<FilesMatch "\^\(config\\\.php\|config-exemple\\\.php\|bilans-cle\\\.php\|coffre\\\.php\|fiches\\\.php\)\$">\s*Require all denied/
    );
  });

  /*
   * Le .htaccess de LNBIENETRE retire la barre finale : ses pages sont des
   * fichiers. Ici ce sont des dossiers, et la meme regle fait tourner chaque
   * page en boucle.
   */
  it('ne retire pas la barre finale, qui fait partie des adresses du site', () => {
    const htaccess = read('public/.htaccess');
    expect(htaccess).not.toMatch(/DirectorySlash\s+Off/);
    expect(htaccess).not.toMatch(/\/\$\s+\/\$1/);
  });

  /*
   * Le meme build sert la preprod et le vrai site. Un hote ecrit en dur
   * enverrait les visiteurs de la preprod sur le vrai site des qu'ils arrivent
   * en http, et un noindex mal cible sortirait le vrai site de Google.
   */
  it('garde la preprod sur son adresse et hors des moteurs, sans toucher au vrai site', () => {
    const htaccess = read('public/.htaccess');
    expect(htaccess).toContain('https://%1%{REQUEST_URI}');
    expect(htaccess).toContain('Header always set X-Robots-Tag "noindex, nofollow" env=PREPROD');

    const hostRule = htaccess.match(/^SetEnvIfNoCase Host (\S+) PREPROD$/m);
    expect(hostRule).not.toBeNull();
    const preprodHost = new RegExp(hostRule![1], 'i');
    expect(preprodHost.test('test.natureetdietetique.ch')).toBe(true);
    expect(preprodHost.test('natureetdietetique.com')).toBe(false);
    expect(preprodHost.test('www.natureetdietetique.com')).toBe(false);
    expect(preprodHost.test('natureetdietetique.ch')).toBe(false);
  });

  it('ne touche jamais a config.php sur le serveur, ni a un dossier devine', () => {
    const workflow = read('.github/workflows/deploy.yml');
    expect(workflow).toContain('api/config.php');
    expect(workflow).toContain('npm run build');
    // Un dossier par defaut pourrait ecraser un autre site du meme compte o2switch
    expect(workflow).not.toContain('public_html');
    expect(workflow).toContain("if: ${{ vars.FTP_SERVER_DIR != '' }}");
  });

  it('n’emploie jamais de tiret cadratin dans ce qui part sur le serveur', () => {
    for (const path of ['public/api/blog.php', 'public/api/zina.php', 'public/api/clients.php', 'public/api/fiches.php', 'public/api/invitations.php', 'public/api/desinscription.php', 'src/lib/client-records.ts', 'src/lib/client-import.ts', 'src/lib/written-report.ts', 'public/api/config-exemple.php', 'public/.htaccess', 'tools/local-server.php', 'src/pages/admin.astro', 'src/lib/article-rules.ts']) {
      expect(read(path).includes(EM_DASH), path).toBe(false);
    }
  });
});

/** Un bilan tel que le quiz l'envoie. */
const validBilan = (overrides: Record<string, unknown> = {}) => ({
  prenom: 'Camille',
  email: 'camille@example.ch',
  telephone: '+41 79 000 00 00',
  consentement: true,
  envoyeLe: '2026-12-01T10:00:00.000Z',
  synthese: [{ axe: 'Énergie', niveau: 72 }],
  reponses: [{ question: 'Comment dormez-vous ?', reponse: 'Mal, je me réveille épuisée' }],
  ...overrides,
});

/*
 * Les bilans du quiz, gardes sur le serveur pour l'espace admin de Florie
 * [Fidia, 2026-12-01]. Ce sont des donnees de sante : chiffrees, hors du
 * site, lisibles une fois connectee seulement, et jamais dans l'e-mail.
 */
describe('les bilans du quiz', () => {
  it('fait envoyer le quiz au serveur du site', () => {
    expect(leadEndpoint).toBe('/api/bilans.php?action=envoyer');
    expect(existsSync(join(DIST, 'api/bilans.php'))).toBe(true);
  });

  it('garde le bilan chiffre, hors du dossier du site', async () => {
    const before = existsSync(bo.bilansDir) ? readdirSync(bo.bilansDir).length : 0;
    expect((await bo.sendBilan(validBilan())).status).toBe(201);

    const files = readdirSync(bo.bilansDir).filter((name) => name.endsWith('.bilan'));
    expect(files.length).toBeGreaterThan(before - 1);
    for (const name of files) {
      const raw = readFileSync(join(bo.bilansDir, name)).toString('latin1');
      expect(raw).not.toContain('Camille');
      expect(raw).not.toContain('épuisée');
    }
    expect(bo.bilansDir.startsWith(DIST)).toBe(false);
  });

  it('previent Florie sans rien dire de la personne', async () => {
    await bo.sendBilan(validBilan({ prenom: 'Dominique' }));
    const mail = readFileSync(join(bo.dir, 'nd-bilans-mails.txt'), 'utf-8');
    expect(mail).toContain('/admin/');
    for (const secret of ['Dominique', 'camille@example.ch', '+41 79', 'épuisée', 'Énergie']) {
      expect(mail, secret).not.toContain(secret);
    }
  });

  it('refuse un bilan sans consentement, ou mal rempli', async () => {
    expect((await bo.sendBilan(validBilan({ consentement: false }))).status).toBe(400);
    expect((await bo.sendBilan(validBilan({ email: 'pas une adresse' }))).status).toBe(400);
    expect((await bo.sendBilan(validBilan({ telephone: 'appelez-moi' }))).status).toBe(400);
    expect((await bo.sendBilan(validBilan({ prenom: '  ' }))).status).toBe(400);
    expect((await bo.sendBilan(validBilan({ reponses: [] }))).status).toBe(400);
  });

  it('ne montre ni ne supprime rien sans connexion', async () => {
    expect((await bo.bilans('GET', 'list', undefined, { Cookie: '' })).status).toBe(401);
    expect((await bo.bilans('POST', 'delete', { id: 'x' }, { Cookie: '' })).status).toBe(401);
    expect((await bo.bilans('POST', 'delete', { id: 'x' }, { 'X-CSRF-Token': 'faux' })).status).toBe(403);
  });

  it('montre les bilans a Florie, le plus recent en haut, et les supprime', async () => {
    await bo.sendBilan(validBilan({ prenom: 'Le plus récent' }));
    const { status, data } = await bo.bilans('GET', 'list');
    expect(status).toBe(200);
    expect(data.bilans[0].prenom).toBe('Le plus récent');
    expect(data.bilans[0].reponses[0].reponse).toBe('Mal, je me réveille épuisée');
    expect(data.bilans[0].synthese[0]).toEqual({ axe: 'Énergie', niveau: 72 });

    const id = data.bilans[0].id;
    expect((await bo.bilans('POST', 'delete', { id })).status).toBe(200);
    const after = (await bo.bilans('GET', 'list')).data.bilans;
    expect(after.map((bilan: { id: string }) => bilan.id)).not.toContain(id);
    // Un identifiant qui sortirait du dossier n'est pas un bilan
    expect((await bo.bilans('POST', 'delete', { id: '../config' })).status).toBe(404);
  });

  it('efface tout seul les bilans de plus d\u2019un an', async () => {
    const old = join(bo.bilansDir, '20200101-000000-000000aaaaaa.bilan');
    writeFileSync(old, 'ancien');
    await bo.bilans('GET', 'list');
    expect(existsSync(old)).toBe(false);
  });

  it('limite les envois depuis une meme connexion', async () => {
    const other = new BackOffice();
    await other.start();
    try {
      for (let i = 0; i < 5; i += 1) {
        expect((await other.sendBilan(validBilan())).status).toBe(201);
      }
      expect((await other.sendBilan(validBilan())).status).toBe(429);
    } finally {
      other.stop();
    }
  });

  it('previent la bonne adresse, et ne publie jamais la cle', () => {
    const php = readFileSync(join(ROOT, 'public/api/bilans.php'), 'utf-8');
    expect(php).toContain(`const NOTIFY_EMAIL = '${contact.email}';`);
    expect(readFileSync(join(ROOT, '.gitignore'), 'utf-8')).toContain('public/api/bilans-cle.php');
    expect(readFileSync(join(ROOT, '.github/workflows/deploy.yml'), 'utf-8')).toContain('api/bilans-cle.php');
    expect(readFileSync(join(ROOT, 'public/.htaccess'), 'utf-8')).toMatch(/FilesMatch[^\n]*bilans-cle/);
  });
});

/** Une demande de rappel telle que l'envoie une page entonnoir. */
const validRappel = (overrides: Record<string, unknown> = {}) => ({
  page: 'eau-structuree',
  prenom: 'Sacha',
  nom: 'Exemple',
  telephone: '+41 79 111 22 33',
  consentement: true,
  site: '',
  ...overrides,
});

/*
 * Les demandes de rappel des deux pages entonnoir [Fidia, 2026-12-03, « un
 * formulaire que Florie recoit pour les rappeler »] : avec les bilans, dans
 * son espace, un e-mail sans nom pour la prevenir. Chaque cas passe par une
 * nouvelle instance : la limite d'envois par heure vaut pour tout le site.
 */
describe('les demandes de rappel', () => {
  let site: BackOffice;
  beforeAll(async () => {
    site = new BackOffice();
    await site.start();
    await site.login();
  }, 30000);
  afterAll(() => site.stop());

  const rappel = (body: object) => site.bilans('POST', 'rappel', body, { Cookie: '' });

  it('arrive dans l\u2019espace de Florie, avec la page d\u2019ou elle vient', async () => {
    expect((await rappel(validRappel())).status).toBe(201);
    const { data } = await site.bilans('GET', 'list');
    const demande = data.bilans.find((b: { prenom: string }) => b.prenom === 'Sacha');
    expect(demande).toMatchObject({ type: 'rappel', nom: 'Exemple', telephone: '+41 79 111 22 33', page: 'la page Sonatec' });
  });

  it('previent Florie sans dire qui', async () => {
    await rappel(validRappel({ prenom: 'Discrète', page: 'le-chiffre' }));
    const mail = readFileSync(join(site.dir, 'nd-bilans-mails.txt'), 'utf-8');
    expect(mail).toContain('Une demande de rappel est arrivée');
    expect(mail).toContain('la page équilibre cellulaire');
    expect(mail).not.toContain('Discrète');
    expect(mail).not.toContain('+41 79 111');
  });

  it('refuse sans consentement, sans prenom, sans numero valable ou d\u2019une page inconnue', async () => {
    expect((await rappel(validRappel({ consentement: false }))).status).toBe(400);
    expect((await rappel(validRappel({ prenom: ' ' }))).status).toBe(400);
    expect((await rappel(validRappel({ telephone: 'demain' }))).status).toBe(400);
    expect((await rappel(validRappel({ page: 'ailleurs' }))).status).toBe(400);
  });

  it('ignore un robot qui remplit le piege, sans rien enregistrer', async () => {
    const before = (await site.bilans('GET', 'list')).data.bilans.length;
    expect((await rappel(validRappel({ prenom: 'Robot', site: 'http://spam.example' }))).status).toBe(201);
    const after = (await site.bilans('GET', 'list')).data.bilans;
    expect(after).toHaveLength(before);
  });
});

describe('le formulaire de rappel sans JavaScript', () => {
  it('enregistre la demande et renvoie la personne sur sa page', async () => {
    const site = new BackOffice();
    await site.start();
    try {
      const sent = await site.postForm('/api/bilans.php?action=rappel', {
        page: 'le-chiffre',
        prenom: 'Camille',
        nom: '',
        telephone: '079 000 00 00',
        consentement: 'on',
        site: '',
      });
      expect(sent.status).toBe(303);
      expect(sent.location).toBe('/le-chiffre/?rappel=merci#rappel');
      await site.login();
      const { data } = await site.bilans('GET', 'list');
      expect(data.bilans[0]).toMatchObject({ type: 'rappel', prenom: 'Camille' });
    } finally {
      site.stop();
    }
  });
});

/** Le plus petit PDF qu'on puisse reconnaitre comme tel. */
const PDF = Buffer.from(
  '%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj 2 0 obj<</Type/Pages/Kids[]/Count 0>>endobj\n' +
    'trailer<</Root 1 0 R>>\n%%EOF\n% Resultat BalanceTest de Camille Exemple'
);

/*
 * Les dossiers clients de Florie, onglet « Mes clients » [Fidia, 2026-12-02].
 * Donnees de sante : chiffrees comme les bilans, lisibles une fois connectee
 * seulement, et rien ne s'efface tout seul.
 */
describe('les dossiers clients', () => {
  const clientsDir = () => join(bo.bilansDir, 'clients');

  it('cree un dossier, le liste et le relit', async () => {
    const created = await bo.clients('POST', 'save', {
      nom: 'Camille Exemple',
      telephone: '+41 79 000 00 00',
      email: 'camille@example.ch',
      notes: 'Fatigue le matin, digestion lourde.',
    });
    expect(created.status).toBe(200);
    const id = created.data.client.id;

    const list = (await bo.clients('GET', 'list')).data.clients;
    expect(list.map((client: { nom: string }) => client.nom)).toContain('Camille Exemple');

    const read = await bo.clients('GET', `get&id=${id}`);
    expect(read.data.client.notes).toBe('Fatigue le matin, digestion lourde.');
    expect(read.data.client.documents).toEqual([]);
  });

  it('garde la fiche chiffree, hors du dossier du site', async () => {
    const { data } = await bo.clients('POST', 'save', { nom: 'Dominique Secret', notes: 'Anémie sévère' });
    const fiche = readFileSync(join(clientsDir(), data.client.id, 'fiche.bin')).toString('latin1');
    expect(fiche).not.toContain('Dominique');
    expect(fiche).not.toContain('Anémie');
    expect(clientsDir().startsWith(DIST)).toBe(false);
  });

  it('enregistre les notes modifiees sans perdre les documents', async () => {
    const { data } = await bo.clients('POST', 'save', { nom: 'Alix Suivi' });
    const id = data.client.id;
    expect((await bo.upload(id, 'compte-rendu.pdf', PDF)).status).toBe(201);

    const saved = await bo.clients('POST', 'save', { id, nom: 'Alix Suivi', notes: 'Deuxième séance' });
    expect(saved.data.client.notes).toBe('Deuxième séance');
    expect(saved.data.client.documents).toHaveLength(1);
  });

  it('ajoute un PDF chiffre et le rend intact', async () => {
    const { data } = await bo.clients('POST', 'save', { nom: 'Camille Document' });
    const id = data.client.id;
    const uploaded = await bo.upload(id, 'BalanceTest mars.pdf', PDF);
    expect(uploaded.status).toBe(201);
    const document = uploaded.data.client.documents[0];
    expect(document).toMatchObject({ nom: 'BalanceTest mars.pdf', type: 'application/pdf', taille: PDF.length });

    const stored = readFileSync(join(clientsDir(), id, `${document.id}.bin`)).toString('latin1');
    expect(stored).not.toContain('BalanceTest de Camille');

    const file = await bo.download(`/api/clients.php?action=document&client=${id}&doc=${document.id}`);
    expect(file.status).toBe(200);
    expect(file.type).toBe('application/pdf');
    expect(file.body.equals(PDF)).toBe(true);
  });

  it('refuse ce qui n\u2019est ni un PDF ni une photo', async () => {
    const { data } = await bo.clients('POST', 'save', { nom: 'Camille Refus' });
    const response = await bo.upload(data.client.id, 'virus.pdf', Buffer.from('#!/bin/sh\necho pas un pdf\n'));
    expect(response.status).toBe(415);
  });

  it('refuse un dossier sans nom, ou une adresse invalide', async () => {
    expect((await bo.clients('POST', 'save', { nom: '  ' })).status).toBe(400);
    expect((await bo.clients('POST', 'save', { nom: 'Camille', email: 'pas une adresse' })).status).toBe(400);
  });

  it('ne montre rien sans connexion', async () => {
    const { data } = await bo.clients('POST', 'save', { nom: 'Camille Prive' });
    const id = data.client.id;
    const doc = (await bo.upload(id, 'prive.pdf', PDF)).data.client.documents[0].id;

    expect((await bo.clients('GET', 'list', undefined, { Cookie: '' })).status).toBe(401);
    expect((await bo.clients('GET', `get&id=${id}`, undefined, { Cookie: '' })).status).toBe(401);
    expect((await bo.download(`/api/clients.php?action=document&client=${id}&doc=${doc}`, '')).status).toBe(401);
    expect((await bo.upload(id, 'x.pdf', PDF, { Cookie: '' })).status).toBe(401);
    expect((await bo.upload(id, 'x.pdf', PDF, { 'X-CSRF-Token': 'faux' })).status).toBe(403);
    expect((await bo.clients('POST', 'delete', { id }, { 'X-CSRF-Token': 'faux' })).status).toBe(403);
  });

  it('ne sort jamais du coffre, quel que soit l\u2019identifiant', async () => {
    expect((await bo.clients('GET', 'get&id=../../config')).status).toBe(404);
    expect((await bo.download('/api/clients.php?action=document&client=..&doc=..')).status).toBe(404);
    expect((await bo.clients('POST', 'delete', { id: '../clients' })).status).toBe(404);
  });

  it('supprime un document, puis tout le dossier', async () => {
    const { data } = await bo.clients('POST', 'save', { nom: 'Camille Fin' });
    const id = data.client.id;
    const doc = (await bo.upload(id, 'fin.pdf', PDF)).data.client.documents[0].id;

    const afterDoc = await bo.clients('POST', 'delete-document', { client: id, doc });
    expect(afterDoc.data.client.documents).toEqual([]);
    expect(existsSync(join(clientsDir(), id, `${doc}.bin`))).toBe(false);

    expect((await bo.clients('POST', 'delete', { id })).status).toBe(200);
    expect(existsSync(join(clientsDir(), id))).toBe(false);
    expect((await bo.clients('GET', `get&id=${id}`)).status).toBe(404);
  });

  /*
   * Sur la preprod, l'extension sodium n'etait pas activee : PHP s'arretait
   * sur une erreur 500 muette [2026-12-03]. Le coffre le dit desormais, au
   * journal du serveur, et repond une erreur lisible.
   */
  it('dit clairement qu\u2019il manque l\u2019extension sodium', () => {
    const run = spawnSync(
      'php',
      [
        '-d',
        'disable_functions=sodium_crypto_secretbox',
        '-r',
        `$_SERVER['SCRIPT_FILENAME'] = 'test';
         register_shutdown_function(fn() => print("\\nSTATUT " . http_response_code()));
         require '${join(ROOT, 'public/api/coffre.php')}';
         writeSealed(sys_get_temp_dir() . '/nd-sans-sodium', 'secret');`,
      ],
      { encoding: 'utf-8', env: { ...process.env, BO_LOCAL_CONFIG: join(ROOT, 'tools/local-config.php') } }
    );
    expect(run.stdout).toContain('Préviens Fidia');
    expect(run.stdout).toContain('STATUT 503');
    expect(run.stderr + run.stdout).toContain('extension PHP sodium est absente');
  });

  it('partage la cle des bilans, et interdit d\u2019ouvrir le coffre depuis un navigateur', async () => {
    // Les dossiers passent par fiches.php, qui inclut le coffre une seule fois
    expect(readFileSync(join(ROOT, 'public/api/clients.php'), 'utf-8')).toContain("require_once __DIR__ . '/fiches.php';");
    expect(readFileSync(join(ROOT, 'public/api/fiches.php'), 'utf-8')).toContain("require_once __DIR__ . '/coffre.php';");
    expect(readFileSync(join(ROOT, 'public/api/bilans.php'), 'utf-8')).toContain("require __DIR__ . '/coffre.php';");
    expect((await bo.page('/api/coffre.php')).status).toBe(404);
    expect((await bo.page('/api/fiches.php')).status).toBe(404);
  });
});

describe('la suite elle-meme', () => {
  it('n’a rien ecrit dans les articles du depot', () => {
    const written = readdirSync(join(bo.dir, 'src/content/blog'));

    expect(written.length).toBeGreaterThan(repositoryFiles.length);
    expect(readdirSync(join(ROOT, 'src/content/blog'))).toEqual(repositoryFiles);
  });
});

/*
 * « Créer un post avec Zina » [Fidia, 2026-12-08] : le bouton ouvre Zina,
 * dans le compte de Florie au Spot, avec un jeton signe au moment du clic.
 * Le serveur d'essai porte une connexion de site factice (tools/local-config.php).
 */
describe('le bouton Zina', () => {
  const OPEN = '/api/zina.php?action=ouvrir';
  const SECRET = 'secret-essai-local';

  /** Le jeton de l'adresse de redirection, verifie et decode. */
  const tokenOf = (location: string) => {
    const match = location.match(/\/faux-spot\/connexion-site\?jeton=([^&]+)$/);
    expect(match, location).not.toBeNull();
    const [head, body, signature] = decodeURIComponent(match![1]).split('.');
    const expected = createHmac('sha256', SECRET).update(`${head}.${body}`).digest('base64url');
    return {
      signed: signature === expected,
      head: JSON.parse(Buffer.from(head, 'base64url').toString()),
      claims: JSON.parse(Buffer.from(body, 'base64url').toString()),
    };
  };

  it('renvoie a la connexion quand Florie n’est pas connectee', async () => {
    const response = await bo.open(OPEN, '');
    expect(response.status).toBe(303);
    expect(response.location).toBe('/admin/');
  });

  it('ouvre Zina avec un jeton signe, a usage unique, valable deux minutes', async () => {
    const response = await bo.open(OPEN);
    expect(response.status).toBe(303);

    const { signed, head, claims } = tokenOf(response.location!);
    expect(signed).toBe(true);
    expect(head).toEqual({ alg: 'HS256', typ: 'JWT' });
    expect(claims.sub).toBe('membre-essai');
    expect(claims.site).toBe('site_essai');
    expect(claims.exp - claims.iat).toBe(120);
    expect(Math.abs(claims.iat - Date.now() / 1000)).toBeLessThan(10);
    expect(claims.jti).toMatch(/^[0-9a-f]{32}$/);
    // Rien d'autre ne part au Spot : ni nom, ni donnee de cliente
    expect(Object.keys(claims).sort()).toEqual(['exp', 'iat', 'jti', 'site', 'sub']);
  });

  it('signe un nouveau jeton a chaque clic', async () => {
    const first = tokenOf((await bo.open(OPEN)).location!).claims.jti;
    const second = tokenOf((await bo.open(OPEN)).location!).claims.jti;
    expect(first).not.toBe(second);
  });

  it('ne connait aucune autre adresse', async () => {
    expect((await bo.open('/api/zina.php')).status).toBe(404);
    expect((await bo.open('/api/zina.php?action=jeton')).status).toBe(404);
  });

  it('previent Fidia tant que la connexion de site n’est pas posee', async () => {
    const config = join(mkdtempSync(join(tmpdir(), 'nd-sans-spot-')), 'config.php');
    writeFileSync(
      config,
      `<?php $c = require '${join(ROOT, 'tools/local-config.php')}'; $c['lespot_site_secret'] = 'A_DEMANDER_A_FIDIA'; return $c;`
    );
    const unset = new BackOffice();
    await unset.start(config);
    try {
      await unset.login();
      const response = await unset.open(OPEN);
      expect(response.status).toBe(503);
      expect(response.location).toBeUndefined();
      expect(response.body).toContain('Préviens Fidia');
    } finally {
      unset.stop();
      rmSync(dirname(config), { recursive: true, force: true });
    }
  }, 30000);

  it('met le bouton dans l’espace de Florie, sans aucun secret dans la page', () => {
    const admin = readFileSync(join(DIST, 'admin/index.html'), 'utf-8');
    expect(admin).toMatch(/<a[^>]+href="\/api\/zina\.php\?action=ouvrir"[^>]+target="_blank"[^>]*>\s*Créer un post avec Zina/);
    expect(admin).not.toMatch(/lespot_site_secret|LESPOT_SITE_SECRET|secret-essai-local/);
    expect(existsSync(join(DIST, 'api/zina.php'))).toBe(true);
  });
});

/*
 * La proposition du 2026-12-05 acceptee par Florie : tous ses clients
 * reunis, sa liste a relancer, ses invitations et son dossier ecrit. Tout
 * passe par le vrai PHP du serveur d'essai, chiffre dans le coffre.
 */
describe('le suivi dans la fiche', () => {
  it('garde le debut du suivi, le dernier contact, l’abonnement et les BalanceTests', async () => {
    const { status, data } = await bo.clients('POST', 'save', {
      nom: 'Suivi Complet',
      prenom: 'Sam',
      clienteDepuis: '2022-03-01',
      dernierContact: '2026-11-02',
      abonnement: 'arrete',
      abonnementArret: '2026-09-30',
      tests: ['2026-06-01', '2022-03-01', '2026-06-01', 'pas une date', '2026-02-30'],
    });
    expect(status).toBe(200);
    expect(data.client).toMatchObject({
      prenom: 'Sam',
      clienteDepuis: '2022-03-01',
      dernierContact: '2026-11-02',
      abonnement: 'arrete',
      abonnementArret: '2026-09-30',
      tests: ['2022-03-01', '2026-06-01'],
      relances: [],
      ecrits: [],
      desinscrit: '',
    });

    const listed = (await bo.clients('GET', 'list')).data.clients.find((client: { id: string }) => client.id === data.client.id);
    expect(listed).toMatchObject({ abonnement: 'arrete', tests: ['2022-03-01', '2026-06-01'], relances: [] });
    expect(listed.notes).toBeUndefined();
  });

  it('oublie la date d’arret d’un abonnement qui n’est pas arrete, et une valeur inconnue', async () => {
    const { data } = await bo.clients('POST', 'save', {
      nom: 'Suivi Incohérent',
      abonnement: 'peut-être',
      abonnementArret: '2026-09-30',
      dernierContact: '30.09.2026',
    });
    expect(data.client).toMatchObject({ abonnement: '', abonnementArret: '', dernierContact: '' });
  });

  it('coche et decoche « ne plus lui envoyer d’e-mails », en gardant la date de la demande', async () => {
    const { data } = await bo.clients('POST', 'save', { nom: 'Suivi Désinscrit', desinscrit: true });
    const day = data.client.desinscrit;
    expect(day).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    const again = await bo.clients('POST', 'save', { id: data.client.id, nom: 'Suivi Désinscrit', desinscrit: true });
    expect(again.data.client.desinscrit).toBe(day);
    const off = await bo.clients('POST', 'save', { id: data.client.id, nom: 'Suivi Désinscrit', desinscrit: false });
    expect(off.data.client.desinscrit).toBe('');
  });
});

describe('tous les clients reunis : l’import', () => {
  it('cree les fiches nouvelles, marquees comme importees', async () => {
    const { status, data } = await bo.clients('POST', 'import', {
      rows: [
        { nom: 'Import Neuve', email: 'IMPORT.NEUVE@example.ch', tests: ['2024-01-01'], abonnement: 'en-cours' },
        { nom: 'Import Adresse Fausse', email: 'pas une adresse' },
        { nom: '   ' },
      ],
    });
    expect(status).toBe(200);
    expect(data).toEqual({ crees: 2, completes: 0 });
    const list = (await bo.clients('GET', 'list')).data.clients;
    const created = list.find((client: { nom: string }) => client.nom === 'Import Neuve');
    expect(created).toMatchObject({ origine: 'import', email: 'import.neuve@example.ch', abonnement: 'en-cours', tests: ['2024-01-01'] });
    expect(list.find((client: { nom: string }) => client.nom === 'Import Adresse Fausse').email).toBe('');
  });

  it('complete une fiche existante sans rien effacer de ce que Florie a ecrit', async () => {
    const { data } = await bo.clients('POST', 'save', {
      nom: 'Import Existante',
      telephone: '079 000 00 01',
      notes: 'Mes notes à moi.',
      clienteDepuis: '2023-05-01',
      dernierContact: '2025-01-01',
      abonnement: 'en-cours',
      tests: ['2024-01-01'],
    });
    const id = data.client.id;
    const imported = await bo.clients('POST', 'import', {
      rows: [
        {
          id,
          nom: 'Autre Nom',
          telephone: '021 999 99 99',
          email: 'existante@example.ch',
          notes: 'Note de l’import.',
          clienteDepuis: '2021-02-01',
          dernierContact: '2024-01-01',
          abonnement: 'arrete',
          tests: ['2024-06-01', '2024-01-01'],
        },
        // La meme ligne une seconde fois : la note ne se double pas
        { id, nom: 'Autre Nom', notes: 'Note de l’import.' },
      ],
    });
    expect(imported.data).toEqual({ crees: 0, completes: 2 });
    const fiche = (await bo.clients('GET', `get&id=${id}`)).data.client;
    expect(fiche).toMatchObject({
      nom: 'Import Existante',
      telephone: '079 000 00 01',
      email: 'existante@example.ch',
      notes: 'Mes notes à moi.\n\nNote de l’import.',
      clienteDepuis: '2021-02-01',
      dernierContact: '2025-01-01',
      abonnement: 'en-cours',
      tests: ['2024-01-01', '2024-06-01'],
      origine: '',
    });
  });

  it('ne recree pas une fiche supprimee entre-temps, et refuse un trop gros paquet', async () => {
    const ghost = await bo.clients('POST', 'import', { rows: [{ id: '20260101-000000-000000abcdef', nom: 'Fantôme' }] });
    expect(ghost.data).toEqual({ crees: 0, completes: 0 });
    const rows = Array.from({ length: 201 }, (_, index) => ({ nom: `Trop ${index}` }));
    expect((await bo.clients('POST', 'import', { rows })).status).toBe(400);
  });

  it('ne s’ouvre qu’a Florie connectee', async () => {
    expect((await bo.clients('POST', 'import', { rows: [] }, { Cookie: '' })).status).toBe(401);
    expect((await bo.clients('POST', 'import', { rows: [] }, { 'X-CSRF-Token': 'faux' })).status).toBe(403);
  });
});

/**
 * Les dossiers Dropbox places d'un coup, avec leurs documents [Fidia, 2026-12-22].
 */
describe('les dossiers Dropbox', () => {
  // Une archive minimale, stockee sans compression : ce que contient tout .docx
  const zipEntry = (name: string) => {
    const header = Buffer.alloc(30);
    header.write('PK\x03\x04', 0, 'latin1');
    header.writeUInt16LE(20, 4);
    header.writeUInt16LE(name.length, 26);
    return Buffer.concat([header, Buffer.from(name)]);
  };
  const DOCX = Buffer.concat(['[Content_Types].xml', '_rels/.rels', 'word/document.xml'].map(zipEntry));

  it('ne double pas un document deja range, meme sous un autre nom', async () => {
    const { data } = await bo.clients('POST', 'save', { nom: 'Dropbox Reprise' });
    const id = data.client.id;
    expect((await bo.upload(id, 'test.pdf', PDF, {}, true)).status).toBe(201);
    const again = await bo.upload(id, '2024 - test.pdf', PDF, {}, true);
    expect(again.status).toBe(200);
    expect(again.data.doublon).toBe(true);
    expect(again.data.client.documents).toHaveLength(1);
    // Un contenu different de meme taille est bien un autre document
    const other = Buffer.from(PDF);
    other[other.length - 1] ^= 1;
    expect((await bo.upload(id, 'test.pdf', other, {}, true)).data.client.documents).toHaveLength(2);
    // A la main, Florie ajoute ce qu'elle veut
    expect((await bo.upload(id, 'test.pdf', PDF)).data.client.documents).toHaveLength(3);
  });

  it('accepte un document Word, le rend intact et en telechargement', async () => {
    const { data } = await bo.clients('POST', 'save', { nom: 'Dropbox Word' });
    const id = data.client.id;
    const uploaded = await bo.upload(id, 'Dossier.docx', DOCX);
    expect(uploaded.status).toBe(201);
    const document = uploaded.data.client.documents[0];
    expect(document.type).toBe('application/vnd.openxmlformats-officedocument.wordprocessingml.document');
    const file = await bo.download(`/api/clients.php?action=document&client=${id}&doc=${document.id}`);
    expect(file.body.equals(DOCX)).toBe(true);
    expect(file.type).toContain('wordprocessingml');
  });

  it('refuse une archive quelconque, meme nommee .docx', async () => {
    const { data } = await bo.clients('POST', 'save', { nom: 'Dropbox Archive' });
    expect((await bo.upload(data.client.id, 'faux.docx', zipEntry('virus.exe'))).status).toBe(415);
  });
});

/** « rattacher certains clients entre eux car ils peuvent se parrainer » [Fidia, 2026-12-22]. */
describe('les parrainages', () => {
  const create = async (nom: string, parrain = '') =>
    (await bo.clients('POST', 'save', { nom, parrain })).data.client;

  it('rattache une personne a une autre, dans la fiche et dans la liste', async () => {
    const sponsor = await create('Parrain Un');
    const sponsored = await create('Filleul Un', sponsor.id);
    expect(sponsored.parrain).toBe(sponsor.id);
    const list = (await bo.clients('GET', 'list')).data.clients;
    expect(list.find((client: { id: string }) => client.id === sponsored.id).parrain).toBe(sponsor.id);
    expect(sponsor.parrain).toBe('');

    // Un enregistrement qui n'en parle pas n'y touche pas ; « Personne » l'enleve
    const kept = await bo.clients('POST', 'save', { id: sponsored.id, nom: 'Filleul Un' });
    expect(kept.data.client.parrain).toBe(sponsor.id);
    const removed = await bo.clients('POST', 'save', { id: sponsored.id, nom: 'Filleul Un', parrain: '' });
    expect(removed.data.client.parrain).toBe('');
  });

  it('refuse de tourner en rond, ou un parrain qui n’existe pas', async () => {
    const a = await create('Chaîne A');
    const b = await create('Chaîne B', a.id);
    const c = await create('Chaîne C', b.id);
    expect((await bo.clients('POST', 'save', { id: a.id, nom: 'Chaîne A', parrain: a.id })).status).toBe(400);
    expect((await bo.clients('POST', 'save', { id: a.id, nom: 'Chaîne A', parrain: c.id })).status).toBe(400);
    expect((await bo.clients('POST', 'save', { nom: 'Chaîne D', parrain: '../../config' })).status).toBe(404);
    const names = (await bo.clients('GET', 'list')).data.clients.map((client: { nom: string }) => client.nom);
    expect(names).not.toContain('Chaîne D');
  });

  it('garde les filleuls quand la fiche du parrain est supprimee', async () => {
    const sponsor = await create('Parrain Supprimé');
    const sponsored = await create('Filleul Restant', sponsor.id);
    expect((await bo.clients('POST', 'delete', { id: sponsor.id })).status).toBe(200);
    expect((await bo.clients('GET', `get&id=${sponsored.id}`)).data.client).toMatchObject({ nom: 'Filleul Restant', parrain: '' });
  });
});

describe('le dossier ecrit', () => {
  it('garde le modele de Florie, chiffre', async () => {
    expect((await bo.clients('POST', 'save-modele', { modele: 'Chère {prénom},\n\n{notes}' })).status).toBe(200);
    expect((await bo.clients('GET', 'modele')).data.modele).toBe('Chère {prénom},\n\n{notes}');
    const raw = readFileSync(join(bo.bilansDir, 'modele-dossier.bin')).toString('latin1');
    expect(raw).not.toContain('Chère');
  });

  it('garde chaque dossier ecrit dans la fiche, le modifie et le supprime', async () => {
    const id = (await bo.clients('POST', 'save', { nom: 'Écrit Exemple' })).data.client.id;
    expect((await bo.clients('POST', 'save-ecrit', { client: id, notes: '  ' })).status).toBe(400);

    const saved = await bo.clients('POST', 'save-ecrit', { client: id, notes: 'Oméga-3 bas.', texte: 'Chère Écrit,\n\nOméga-3 bas.' });
    expect(saved.status).toBe(200);
    const ecrit = saved.data.ecrit;
    expect(saved.data.client.ecrits).toEqual([ecrit]);
    expect(readFileSync(join(bo.bilansDir, 'clients', id, 'fiche.bin')).toString('latin1')).not.toContain('Oméga');

    const edited = await bo.clients('POST', 'save-ecrit', { client: id, id: ecrit.id, notes: 'Oméga-3 corrigé.', texte: 'x' });
    expect(edited.data.client.ecrits).toHaveLength(1);
    expect(edited.data.client.ecrits[0].notes).toBe('Oméga-3 corrigé.');

    const removed = await bo.clients('POST', 'delete-ecrit', { client: id, id: ecrit.id });
    expect(removed.data.client.ecrits).toEqual([]);
    expect((await bo.clients('POST', 'delete-ecrit', { client: id, id: ecrit.id })).status).toBe(404);
  });
});

describe('les invitations', () => {
  it('envoie depuis l’adresse de Florie, celle du site', () => {
    expect(readFileSync(join(ROOT, 'public/api/invitations.php'), 'utf-8')).toContain(`const SENDER_EMAIL = '${contact.email}';`);
  });

  it('propose les trois messages de la proposition, sans texte ecrit a la place de Florie', async () => {
    const { data } = await bo.invitations('GET', 'messages');
    expect(data.messages.map((message: { titre: string }) => message.titre)).toEqual([
      'Invitation à une conférence sur les produits',
      'Une vidéo',
      'Proposition d’un nouveau test',
    ]);
    for (const message of data.messages) {
      expect(message.objet).toBe('');
      expect(message.texte).toBe('');
    }
  });

  it('enregistre les messages de Florie, chiffres', async () => {
    const messages = [{ id: '', titre: 'Conférence de janvier', objet: 'Une soirée\nsur les oméga-3', texte: 'Bonjour {prénom},' }];
    const saved = await bo.invitations('POST', 'save-messages', { messages });
    expect(saved.data.messages[0]).toMatchObject({ titre: 'Conférence de janvier', objet: 'Une soirée sur les oméga-3' });
    expect((await bo.invitations('GET', 'messages')).data.messages).toEqual(saved.data.messages);
    expect(readFileSync(join(bo.bilansDir, 'messages.bin')).toString('latin1')).not.toContain('Conférence');
    expect((await bo.invitations('POST', 'save-messages', { messages: [{ titre: ' ' }] })).status).toBe(400);
  });

  it('envoie un e-mail a chacun, personnalise, avec son lien pour se desinscrire', async () => {
    const marie = (await bo.clients('POST', 'save', { nom: 'Marie Envoi', email: 'marie.envoi@example.ch', tests: ['2025-01-01'] })).data.client.id;
    const sans = (await bo.clients('POST', 'save', { nom: 'Sans Adresse' })).data.client.id;
    const partie = (await bo.clients('POST', 'save', { nom: 'Partie Envoi', email: 'partie@example.ch', desinscrit: true })).data.client.id;
    const before = bo.mails().length;

    const { status, data } = await bo.invitations('POST', 'envoyer', {
      ids: [marie, sans, partie],
      objet: 'Pour toi, {prénom}',
      texte: 'Bonjour {prénom},\n\nÀ bientôt.',
      motif: 'controle',
    });
    expect(status).toBe(200);
    expect(data.envoyes).toEqual([marie]);
    expect(data.ignores).toEqual([
      { id: sans, nom: 'Sans Adresse', raison: 'pas d’adresse e-mail' },
      { id: partie, nom: 'Partie Envoi', raison: 'ne veut plus recevoir tes e-mails' },
    ]);

    const mails = bo.mails().slice(before);
    expect(mails).toHaveLength(1);
    const [mail] = mails;
    expect(mail).toContain('À : marie.envoi@example.ch');
    expect(mail).toContain('Objet : Pour toi, Marie');
    expect(mail).toContain(`From: "Florie d'Eternod" <${contact.email}>`);
    expect(mail).toContain(`Reply-To: ${contact.email}`);
    expect(mail).toContain('Bonjour Marie,\n\nÀ bientôt.');
    expect(mail).toContain('Pour ne plus recevoir mes e-mails : http://localhost:');
    expect(mail).toMatch(/List-Unsubscribe: <http:\/\/localhost:\d+\/api\/desinscription\.php\?c=[^>]+>/);
    expect(mail).toContain('List-Unsubscribe-Post: List-Unsubscribe=One-Click');
    // Personne d'autre n'apparait dans l'e-mail de Marie
    expect(mail).not.toContain('partie@example.ch');

    // L'envoi sort Marie de sa liste : la relance est notee dans sa fiche
    const fiche = (await bo.clients('GET', `get&id=${marie}`)).data.client;
    expect(fiche.relances).toEqual([{ date: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/), motif: 'controle', canal: 'email' }]);
  });

  it('n’ouvre pas d’autre en-tete par l’objet', async () => {
    const id = (await bo.clients('POST', 'save', { nom: 'Objet Piégé', email: 'objet@example.ch' })).data.client.id;
    const before = bo.mails().length;
    await bo.invitations('POST', 'envoyer', { ids: [id], objet: 'Salut\r\nBcc: espion@example.com', texte: 'Bonjour' });
    const [mail] = bo.mails().slice(before);
    // Le retour chariot tombe au nettoyage, le saut de ligne devient une espace
    expect(mail).toContain('Objet : Salut Bcc: espion@example.com');
    expect(mail).not.toMatch(/^Bcc:/m);
  });

  it('refuse un envoi sans objet, sans texte, ou trop gros d’un coup', async () => {
    const id = (await bo.clients('POST', 'save', { nom: 'Refus Envoi', email: 'refus@example.ch' })).data.client.id;
    expect((await bo.invitations('POST', 'envoyer', { ids: [id], objet: '', texte: 'x' })).status).toBe(400);
    expect((await bo.invitations('POST', 'envoyer', { ids: [id], objet: 'x', texte: ' ' })).status).toBe(400);
    const many = Array.from({ length: 26 }, () => id);
    expect((await bo.invitations('POST', 'envoyer', { ids: many, objet: 'x', texte: 'x' })).status).toBe(400);
  });

  it('envoie d’abord un essai a Florie seulement', async () => {
    const before = bo.mails().length;
    const { data } = await bo.invitations('POST', 'essai', { objet: 'Pour toi, {prénom}', texte: 'Bonjour {prénom},' });
    expect(data.envoye).toBe('florie@example.test');
    const mails = bo.mails().slice(before);
    expect(mails).toHaveLength(1);
    expect(mails[0]).toContain('Objet : [Essai] Pour toi, Florie');
    expect(mails[0]).toContain('Bonjour Florie,');
    expect(mails[0]).not.toContain('List-Unsubscribe');
  });

  it('garde la trace d’un message ouvert dans WhatsApp', async () => {
    const id = (await bo.clients('POST', 'save', { nom: 'Whats App', telephone: '079 000 00 02', abonnement: 'arrete' })).data.client.id;
    const { data } = await bo.invitations('POST', 'whatsapp', { id, motif: 'abonnement' });
    expect(data.client.relances).toEqual([{ date: expect.any(String), motif: 'abonnement', canal: 'whatsapp' }]);
    expect((await bo.invitations('POST', 'whatsapp', { id: '../x', motif: 'abonnement' })).status).toBe(404);
  });

  it('ne s’ouvre qu’a Florie connectee', async () => {
    expect((await bo.invitations('GET', 'messages', undefined, { Cookie: '' })).status).toBe(401);
    expect((await bo.invitations('POST', 'envoyer', { ids: [] }, { Cookie: '' })).status).toBe(401);
    expect((await bo.invitations('POST', 'essai', {}, { 'X-CSRF-Token': 'faux' })).status).toBe(403);
  });
});

describe('le lien de desinscription', () => {
  async function linkFor(nom: string) {
    const id = (await bo.clients('POST', 'save', { nom, email: `${id8()}@example.ch` })).data.client.id;
    const before = bo.mails().length;
    await bo.invitations('POST', 'envoyer', { ids: [id], objet: 'Bonjour', texte: 'Bonjour' });
    const mail = bo.mails().slice(before)[0];
    const path = mail.match(/http:\/\/localhost:\d+(\/api\/desinscription\.php\?c=[^&\s]+&t=[0-9a-f]{32})/)![1];
    return { id, path };
  }
  let counter = 0;
  const id8 = () => `personne${(counter += 1)}`;

  it('demande confirmation avant de desinscrire, sans montrer de nom', async () => {
    const { id, path } = await linkFor('Lien Prudent');
    const page = await bo.page(path);
    expect(page.status).toBe(200);
    expect(page.body).toContain('Me désinscrire');
    expect(page.body).toContain('noindex');
    expect(page.body).not.toContain('Prudent');
    // Ouvrir le lien ne suffit pas : un antivirus de messagerie l'ouvre aussi
    expect((await bo.clients('GET', `get&id=${id}`)).data.client.desinscrit).toBe('');
  });

  it('desinscrit au bouton, et l’envoi suivant la laisse de cote', async () => {
    const { id, path } = await linkFor('Lien Bouton');
    expect((await bo.postForm(path, {})).status).toBe(200);
    expect((await bo.clients('GET', `get&id=${id}`)).data.client.desinscrit).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    const again = await bo.invitations('POST', 'envoyer', { ids: [id], objet: 'Encore', texte: 'Encore' });
    expect(again.data.envoyes).toEqual([]);
    expect((await bo.page(path)).body).toContain('vous ne recevrez plus mes e-mails');
  });

  it('accepte le bouton « Se désabonner » des messageries, en un clic', async () => {
    const { id, path } = await linkFor('Lien Un Clic');
    expect((await bo.postForm(path, { 'List-Unsubscribe': 'One-Click' })).status).toBe(200);
    expect((await bo.clients('GET', `get&id=${id}`)).data.client.desinscrit).not.toBe('');
  });

  it('refuse un lien dont la signature ne correspond pas', async () => {
    const { id, path } = await linkFor('Lien Falsifié');
    const forged = path.replace(/t=[0-9a-f]{32}/, `t=${'0'.repeat(32)}`);
    expect((await bo.page(forged)).status).toBe(404);
    expect((await bo.postForm(forged, {})).status).toBe(404);
    expect((await bo.page('/api/desinscription.php?c=../config&t=x')).status).toBe(404);
    expect((await bo.clients('GET', `get&id=${id}`)).data.client.desinscrit).toBe('');
  });
});

describe('l’espace de Florie', () => {
  const admin = () => readFileSync(join(DIST, 'admin/index.html'), 'utf-8');

  it('a ses deux nouvelles rubriques, a cote des anciennes', () => {
    const tabs = [...admin().matchAll(/<button class="admin-tab"[^>]*>([^<]+)</g)].map((match) => match[1]);
    expect(tabs).toEqual(['Demandes reçues', 'Mes clients', 'À relancer', 'Mes messages', 'À partager', 'Mes articles', 'Mes posts']);
  });

  it('imprime le dossier ecrit avec les coordonnees du site, et rien d’autre de la page', () => {
    const page = admin();
    expect(page).toContain('id="report-doc"');
    expect(page).toContain(contact.email);
    const css = [...page.matchAll(/href="(\/_astro\/[^"]+\.css)"/g)]
      .map((match) => readFileSync(join(DIST, match[1]), 'utf-8'))
      .join('');
    expect(css.replace(/\s+/g, '')).toMatch(
      /@mediaprint\{body\*\{visibility:hidden;?\}#report-doc,#report-doc\*\{visibility:visible;?\}/
    );
  });

  it('ne monte les vues rarement ouvertes qu’a leur premiere ouverture', () => {
    const page = admin();
    for (const view of ['import-view', 'messages-view', 'share-view', 'report-view']) {
      expect(page, view).toMatch(new RegExp(`<section id="${view}" hidden><template>`));
    }
  });

  it('donne ses funnels a partager, Zinzino, Sonatec et le bilan', () => {
    // [Fidia, 2026-12-21] : « qu'elle puisse y avoir accès et les faire diffuser »
    const page = admin();
    const view = page.slice(page.indexOf('<section id="share-view"'), page.indexOf('</section>', page.indexOf('<section id="share-view"')));
    for (const path of ['/le-chiffre/', '/eau-structuree/', '/bilan/']) {
      // La page existe vraiment, et son lien part tel quel, sur le bon domaine
      expect(existsSync(join(DIST, path, 'index.html')), path).toBe(true);
      expect(view, path).toContain(`data-share-url="https://natureetdietetique.com${path}"`);
      expect(view, path).toContain(`https://wa.me/?text=`);
      expect(view, path).toContain(encodeURIComponent(`https://natureetdietetique.com${path}`));
      expect(view, path).toMatch(new RegExp(`href="${path}" target="_blank"`));
    }
    expect(view).toContain('Zinzino, le BalanceTest');
    expect(view).toContain('Sonatec');
    expect(view).toMatch(/data-share-copy/);
    // Le partage du telephone n'apparait que la ou il existe
    expect(view).toMatch(/data-share-native hidden/);
  });

  it('accompagne chaque lien du titre de sa page, et de rien d autre', () => {
    const page = admin();
    for (const [path, title] of [
      ['le-chiffre', 'Le chiffre le plus important de votre santé'],
      ['eau-structuree', "L'eau structurée selon Sonatec"],
      ['bilan', 'Bilan offert : faites le point en 3 minutes'],
    ]) {
      expect(page).toContain(`https://wa.me/?text=${encodeURIComponent(`${title} : https://natureetdietetique.com/${path}/`)}`);
    }
  });

  it('cherche un nom, un e-mail ou un numero, et compte les dossiers', () => {
    const page = admin();
    expect(page).toContain('Chercher un nom, un e-mail ou un numéro');
    expect(page).toMatch(/id="clients-count" aria-live="polite"/);
  });

  it('garde la session ouverte et le texte intact dans chaque vue ou elle ecrit', () => {
    // Une fiche, un dossier ecrit ou un message prennent du temps, comme un
    // article : la reconnexion doit ramener a la vue quittee, pas a la liste.
    const source = readFileSync(join(ROOT, 'src/pages/admin.astro'), 'utf-8');
    expect(source).toContain("const WRITING_VIEWS = ['editor', 'client', 'report', 'messages'] as const;");
    expect(source).toMatch(/setInterval\(\(\) => \{\s*if \(writingView\(\)\)/);
    expect(source).not.toContain('resumeEditor');
  });

  it('sert les nouveaux scripts, et garde la bibliotheque des fiches fermee', async () => {
    for (const script of ['invitations.php', 'desinscription.php', 'fiches.php']) {
      expect(existsSync(join(DIST, 'api', script)), script).toBe(true);
    }
    expect((await bo.page('/api/invitations.php?action=messages')).status).toBe(401);
  });
});
