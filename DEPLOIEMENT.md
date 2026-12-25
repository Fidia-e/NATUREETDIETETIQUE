# Mise en ligne sur o2switch

Tout se fait une seule fois. Ensuite, chaque commit sur `main` et chaque
article publié depuis `/admin/` mettent le site à jour tout seuls.

**Rien n'est encore rempli.** Les valeurs ci-dessous n'ont pas été données : le
dépôt porte le marqueur `A_DEMANDER_A_FIDIA` à leur place, et le back-office
refuse de démarrer tant qu'il le trouve.

| À fournir | Où ça va | Étape |
| --- | --- | --- |
| Hôte, identifiant et mot de passe FTP | secrets GitHub | 1 |
| Dossier du site sur le serveur | variable GitHub | 1 |
| Jeton GitHub | `config.php` | 2 |
| Mot de passe de Florie | `npm run password` | 2 |
| Nom du sous-domaine du back-office, s'il y en a un | cPanel | 3 |

## Pour l'instant : la préprod sur `test.natureetdietetique.ch`

Le site part d'abord sur `https://test.natureetdietetique.ch`, avec le
back-office sur `/admin/`. Le build est le même que pour le vrai site : seul le
dossier d'envoi change. Suivre les étapes 1, 2 et 4, avec ces différences :

1. **Dans cPanel**, créer le sous-domaine `test.natureetdietetique.ch` et noter
   son dossier. Vérifier que son certificat https est actif. Si
   `natureetdietetique.ch` redirige déjà vers le `.com`, cette redirection ne
   doit pas s'appliquer au sous-domaine, et `test` doit pointer vers o2switch
   dans les DNS du domaine.
2. **`FTP_SERVER_DIR`** vise le dossier de ce sous-domaine. Avec un compte FTP
   limité à ce dossier, sa valeur est `./`.
3. **`config.php`** se dépose dans le dossier `api/` de ce sous-domaine.
4. **L'étape 3** ne sert pas encore.

Vérifier ensuite :

| À tester | Attendu |
| --- | --- |
| `http://test.natureetdietetique.ch/bilan/` | une seule redirection vers `https://test.natureetdietetique.ch/bilan/`, pas vers le `.com` |
| une page de la préprod | l'en-tête `X-Robots-Tag: noindex, nofollow` |
| `https://test.natureetdietetique.ch/api/config.php` | accès refusé (403) |
| `https://test.natureetdietetique.ch/admin/` | la connexion, puis la liste des articles |
| publier un article d'essai depuis `/admin/` | un commit sur `main`, puis l'article sur la préprod une à deux minutes plus tard |

La préprod reste publique, seulement hors des moteurs de recherche. Ses balises
canoniques et son plan du site annoncent déjà le `.com` : c'est voulu, ce sont
les fichiers du vrai site.

**Les articles d'essai sont de vrais commits sur `main`.** Ils partiront avec le
vrai site s'ils ne sont pas supprimés depuis `/admin/` avant le passage en
production.

### Passer en production

1. Supprimer les articles d'essai depuis `/admin/`.
2. Dans cPanel, faire pointer `natureetdietetique.com` vers son dossier.
3. Déposer un `config.php` dans le dossier `api/` de ce site, avec le mot de
   passe de Florie.
4. Changer `FTP_SERVER_DIR` et le compte FTP s'il était limité au dossier de
   test, puis lancer le workflow à la main : aucun code ne change.
5. Faire les vérifications de l'étape 5.

## 1. La GitHub Action

Dans le dépôt `Fidia-e/NATUREETDIETETIQUE` : Settings → Secrets and variables →
Actions.

| Secret         | Valeur                        |
| -------------- | ----------------------------- |
| `FTP_SERVER`   | l'hôte FTP du compte o2switch |
| `FTP_USERNAME` | l'identifiant FTP             |
| `FTP_PASSWORD` | le mot de passe FTP           |

Dans l'onglet Variables, créer `FTP_SERVER_DIR` : le dossier du site, avec la
barre finale, par exemple `./natureetdietetique.com/`.

**Cette variable est la dernière à poser.** Tant qu'elle n'existe pas, le
workflow s'arrête sans rien envoyer : un dossier deviné pourrait écraser un
autre site du même compte. Une fois posée, le prochain commit sur `main` part
en ligne.

Conseil : créer dans cPanel un compte FTP limité au dossier du site, plutôt que
d'utiliser le compte principal.

## 2. Le back-office

### Le jeton GitHub

GitHub → Settings → Developer settings → Fine-grained tokens → Generate new token.

- Repository access : **Only select repositories** → `NATUREETDIETETIQUE`
- Permissions : **Contents : Read and write**, **Actions : Read-only**

### Le fichier de configuration

```bash
npm run password
```

La commande demande le mot de passe de Florie (12 caractères au moins), crée
`public/api/config.php` à partir de l'exemple et n'y écrit que son empreinte.
Coller ensuite le jeton dans `github_token`, puis déposer ce fichier **par FTP**
dans le dossier `api/` du site. Il n'est pas dans git et la GitHub Action ne le
touche jamais : le jeton ne quitte pas le serveur.

### Les bilans du quiz et les dossiers clients

Les bilans remplis sur le site arrivent dans l'espace admin de Florie, onglet
« Demandes reçues » (`public/api/bilans.php`), avec les demandes de rappel des deux pages entonnoir. L'onglet « Mes clients »
(`public/api/clients.php`) garde un dossier par personne : coordonnées, notes
et documents (PDF, photos). Les deux partagent le même coffre
(`public/api/coffre.php`). Il n'y a **rien à configurer** :

- ils sont gardés chiffrés dans un dossier à côté de celui du site, jamais
  dedans : `bilans-` suivi du nom du dossier du site, les dossiers clients
  dans son sous-dossier `clients/`. La préprod et le vrai site ont donc
  chacun le leur ;
- la clé qui les chiffre, `api/bilans-cle.php`, se crée toute seule au premier
  bilan reçu. Elle n'est ni dans git ni dans les envois automatiques.
  **Ne jamais la supprimer** : sans elle, les bilans et les dossiers clients
  deviennent illisibles. En passant en production, le vrai site crée la
  sienne ;
- o2switch sauvegarde chaque jour tout l'hébergement : le coffre et sa clé
  compris ;
- un e-mail prévient Florie à chaque bilan, sans rien dire de la personne ;
- un bilan s'efface tout seul au bout d'un an. Un dossier client, jamais :
  Florie le supprime quand le suivi est terminé.

### Les dossiers Dropbox de Florie

Dans « Mes clients », « Importer des clients », le bouton « Choisir le dossier »
range d'un coup un dossier par personne, avec ses documents (15 Mo au plus
chacun). Avant le vrai import :

- dans cPanel, « Sélectionner une version de PHP », onglet Options :
  `upload_max_filesize` et `post_max_size` à 20M au moins ;
- demander par écrit à o2switch si l'offre convient à des données de santé.
  Leur accord de sous-traitance (septembre 2026) laisse ce choix à la
  responsabilité du client ;
- sauvegarder `api/bilans-cle.php` à part : sans cette clé, tous les dossiers
  sont illisibles.

### La liste à relancer, les invitations et le dossier écrit

Depuis la proposition du 5 décembre 2026, l'espace a deux onglets de plus,
« À relancer » et « Mes messages ». Les fiches portent le début du suivi, le
dernier contact, l'abonnement et les BalanceTests, et s'importent d'Outlook,
de l'agenda, de Dropbox ou du tableau à compléter (bouton « Importer des
clients »). Le dossier écrit se compose depuis chaque fiche. Tout reste dans
le même coffre, chiffré : rien à configurer de plus.

**Une vérification avant le premier envoi groupé.** Les invitations partent
par le serveur d'o2switch (`public/api/invitations.php`), avec l'adresse de
Florie en expéditeur. Pour qu'elles n'arrivent pas en indésirables, le domaine
`deternodf.ch` doit autoriser ce serveur à envoyer pour lui :

Relevé le 18 décembre 2026 : `deternodf.ch` est géré chez Infomaniak
(ns11/ns12.infomaniak.ch), son courrier passe par Microsoft 365, et son SPF
n'autorise que lui, en refus strict :
`v=spf1 include:spf.protection.outlook.com -all`. o2switch n'y figure pas.
Le DMARC est `p=none`. En l'état, les invitations parties d'o2switch au nom de
cette adresse risquent le dossier indésirable. Deux voies :

- ajouter les adresses d'o2switch au SPF, chez Infomaniak, avec l'accès de
  Florie : `v=spf1 include:spf.protection.outlook.com ip4:109.234.164.92
  ip4:109.234.163.0/24 -all` (les adresses que le SPF de
  `natureetdietetique.com` autorise déjà) ;
- ou faire partir les invitations d'une adresse de `natureetdietetique.com`
  (`invitations_from`, plus bas), les réponses arrivant chez Florie.

La marche à suivre générale :

1. chercher l'enregistrement SPF de `deternodf.ch` (un TXT qui commence par
   `v=spf1`) chez l'hébergeur de ce domaine ;
2. s'il n'inclut pas le serveur d'o2switch, l'ajouter, ou demander à
   l'hébergeur de le faire ;
3. faire un essai depuis « Mes messages », « M'envoyer d'abord un essai », et
   regarder s'il arrive en boîte de réception.

Si le domaine ne peut pas être modifié, une ligne dans `config.php` fait partir
les invitations d'une adresse du domaine du site, les réponses allant toujours
à Florie :

```php
'invitations_from' => 'florie@natureetdietetique.com',
```

L'adresse ci-dessus est un exemple : elle doit exister dans cPanel avant
d'être utilisée.

Chaque e-mail porte un lien de désinscription (`public/api/desinscription.php`).
Une personne désinscrite reste dans les fiches, marquée, et ne reçoit plus
aucun envoi groupé.

## 3. L'adresse à donner à Florie

Le back-office est sur `https://natureetdietetique.com/admin/`.

Pour lui éviter de retenir `/admin/`, un sous-domaine peut y rediriger. Son nom
reste à décider (`A_DEMANDER_A_FIDIA`). Dans cPanel, il a son propre dossier sur
le serveur (celui qui contient `cgi-bin`) : il suffit d'y déposer, une fois, le
fichier `tools/admin-subdomain/.htaccess` du projet. Il ne change jamais, la
GitHub Action n'a pas à y toucher.

Le sous-domaine n'héberge rien et n'ajoute aucune sécurité : c'est une adresse
plus simple, rien d'autre.

## 4. Premier envoi

Pousser `main`, ou lancer le workflow à la main depuis l'onglet Actions. Le
premier envoi dure quelques minutes (toutes les images), les suivants une à deux.

## 5. Vérifier

| À tester                                          | Attendu                                                 |
| ------------------------------------------------- | ------------------------------------------------------- |
| `http://www.natureetdietetique.com`               | une seule redirection vers `https://natureetdietetique.com/` |
| `https://natureetdietetique.com/bilan/`           | la page, **avec** sa barre finale                       |
| `https://natureetdietetique.com/bilan`            | redirige vers `/bilan/`                                 |
| une adresse inexistante                           | la page 404 du site                                     |
| `https://natureetdietetique.com/api/config.php`   | accès refusé (403)                                      |
| `https://natureetdietetique.com/admin/`           | la connexion, puis la liste des articles                |
| le sous-domaine du back-office, s'il existe       | redirige vers `https://natureetdietetique.com/admin/`   |
| enregistrer un brouillon depuis `/admin/`         | un commit « Blog : nouvel article » dans le dépôt       |
| `https://natureetdietetique.ch`                   | une redirection 301 vers le `.com` (voir `SEO.md`)      |

Le `.htaccess` a été essayé sur un Apache local, à une exception près : la
redirection arrive bien sur `https` sans `www`, mais le certificat lui-même
demande le vrai serveur. C'est donc la première ligne du tableau qu'il faut
regarder de près en ligne.

## 6. Après la mise en ligne

- **Note EcoIndex A** : la mesurer sur le site en ligne, avec la compression et
  le cache de l'hébergeur.
- **Search Console** : voir `SEO.md`.
