<?php
/*
  =========================================================================
   Les bilans du quiz : reçus du site, gardés sur le serveur, lus par Florie
   dans son espace admin [Fidia, 2026-12-01].

   Tout est fait pour que Florie n'ait rien à régler :
   - elle se connecte avec le mot de passe du blog, rien de plus ;
   - un e-mail la prévient de chaque nouveau bilan, sans rien en dire ;
   - un bilan s'efface tout seul au bout d'un an, comme l'annoncent les
     mentions légales.

   Ce sont des données de santé, d'où trois précautions :
   - chaque bilan est chiffré, dans un dossier HORS du site ;
   - la clé de chiffrement est rangée ailleurs, à côté de config.php, et se
     crée toute seule au premier bilan : il n'y a rien à déposer à la main ;
   - l'e-mail d'alerte ne contient ni nom ni réponse.

   Si la clé (api/bilans-cle.php) disparaît, les bilans déjà reçus deviennent
   illisibles. Elle n'est ni dans git ni dans les envois automatiques : elle
   ne vit que sur le serveur.
  =========================================================================
*/

declare(strict_types=1);

const MAX_BODY_BYTES = 60000;
const MAX_PER_HOUR = 5;
const KEEP_DAYS = 365;
// Même adresse que contact.email dans src/config.ts : un test le vérifie.
const NOTIFY_EMAIL = 'fdeternod@deternodf.ch';
// Date, heure, microsecondes, puis un peu de hasard : l'ordre suit l'arrivée,
// même pour deux bilans reçus dans la même seconde.
const ID_PATTERN = '/^\d{8}-\d{6}-\d{6}[0-9a-f]{6}$/';

header('Content-Type: application/json; charset=utf-8');
header('Cache-Control: no-store');
header('X-Content-Type-Options: nosniff');

// ---- Outils -------------------------------------------------------------

function respond(array $data, int $status = 200): never
{
    http_response_code($status);
    echo json_encode($data, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
    exit;
}

function fail(string $message, int $status = 400): never
{
    respond(['error' => $message], $status);
}

/** Réglages, avec des valeurs par défaut : config.php n'a besoin d'aucune ligne en plus. */
function settings(): array
{
    static $settings = null;
    if ($settings === null) {
        // En local (npm run bo, tests), la configuration d'essai remplace celle du serveur.
        $path = getenv('BO_LOCAL_CONFIG') ?: __DIR__ . '/config.php';
        $config = is_file($path) ? (require $path) : [];
        $site = dirname(__DIR__);
        $settings = [
            // À côté du dossier du site, jamais dedans : rien ne peut le servir.
            // Le nom du site y figure, pour que la préprod et le vrai site ne
            // partagent pas leurs bilans.
            'dir' => $config['bilans_dir'] ?? dirname($site) . '/bilans-' . basename($site),
            'key_file' => $config['bilans_key_file'] ?? __DIR__ . '/bilans-cle.php',
            // false : aucun e-mail. Les tests écrivent l'e-mail dans un fichier.
            'notify' => $config['bilans_notify'] ?? NOTIFY_EMAIL,
            'mail_log' => $config['bilans_mail_log'] ?? null,
        ];
    }
    return $settings;
}

/** Le dossier des bilans, créé au premier besoin, lisible par le seul site. */
function storage(): string
{
    $dir = settings()['dir'];
    if (!is_dir($dir) && !@mkdir($dir, 0700, true) && !is_dir($dir)) {
        error_log('Bilans : impossible de créer ' . $dir);
        fail('Le bilan n’a pas pu être enregistré.', 503);
    }
    // Ceinture et bretelles, si le dossier se retrouvait un jour sous le site.
    if (!is_file($dir . '/.htaccess')) {
        @file_put_contents($dir . '/.htaccess', "Require all denied\n");
    }
    return $dir;
}

/** La clé de chiffrement. Absente, elle est créée, une fois pour toutes. */
function secretKey(): string
{
    $file = settings()['key_file'];
    if (!is_file($file)) {
        $key = sodium_crypto_secretbox_keygen();
        $source = "<?php\n"
            . "// Clé de chiffrement des bilans, créée le " . date('Y-m-d') . ".\n"
            . "// NE JAMAIS SUPPRIMER : sans elle, les bilans reçus deviennent illisibles.\n"
            . "return '" . base64_encode($key) . "';\n";
        // Écrite à part puis mise en place d'un coup : deux bilans arrivés
        // ensemble ne peuvent pas créer deux clés différentes.
        $temporary = tempnam(dirname($file), 'cle');
        if ($temporary === false || file_put_contents($temporary, $source) === false) {
            error_log('Bilans : impossible d’écrire la clé dans ' . dirname($file));
            fail('Le bilan n’a pas pu être enregistré.', 503);
        }
        chmod($temporary, 0600);
        // link() refuse d'écraser une clé déjà là. S'il est interdit sur le
        // serveur, rename() prend le relais.
        if (@link($temporary, $file) || is_file($file)) {
            unlink($temporary);
        } else {
            rename($temporary, $file);
        }
    }
    $key = base64_decode((string) (require $file), true);
    if ($key === false || strlen($key) !== SODIUM_CRYPTO_SECRETBOX_KEYBYTES) {
        error_log('Bilans : la clé ' . $file . ' est illisible.');
        fail('Les bilans sont momentanément illisibles. Préviens Fidia.', 500);
    }
    return $key;
}

/** Les bilans de plus d'un an s'effacent, sans que personne ait à y penser. */
function purge(string $dir): void
{
    $limit = date('Ymd', strtotime('-' . KEEP_DAYS . ' days'));
    foreach (glob($dir . '/*.bilan') ?: [] as $file) {
        if (substr(basename($file), 0, 8) < $limit) {
            @unlink($file);
        }
    }
}

/** Texte nettoyé : sans caractère de contrôle, et coupé à la longueur permise. */
function text(mixed $value, int $max): string
{
    if (!is_string($value)) {
        return '';
    }
    $value = (string) preg_replace('/[^\P{Cc}\n\t]/u', '', $value);
    return mb_substr(trim($value), 0, $max);
}

/** L'hôte de la demande, pour le lien de l'e-mail, s'il a une forme saine. */
function host(): string
{
    $host = (string) ($_SERVER['HTTP_HOST'] ?? '');
    return preg_match('/^[a-z0-9.-]+(:\d+)?$/i', $host) === 1 ? $host : 'natureetdietetique.com';
}

/** Prévient Florie. Aucune donnée de la personne ne part dans l'e-mail. */
function notify(): void
{
    $to = settings()['notify'];
    if (!$to) {
        return;
    }
    $host = host();
    $subject = 'Un nouveau bilan est arrivé';
    $body = "Bonjour Florie,\n\n"
        . "Un nouveau bilan est arrivé sur ton site.\n\n"
        . "Pour le lire, ouvre https://$host/admin/\n"
        . "et entre le même mot de passe que pour le blog.\n\n"
        . "Par prudence, cet e-mail ne dit rien de la personne ni de ses réponses.\n";
    $domain = preg_replace('/^(www|test)\./', '', explode(':', $host)[0]);
    $headers = [
        'From' => "Nature & diététique <no-reply@$domain>",
        'Content-Type' => 'text/plain; charset=utf-8',
    ];

    $log = settings()['mail_log'];
    if ($log) {
        file_put_contents($log, "À : $to\nObjet : $subject\n\n$body\n---\n", FILE_APPEND | LOCK_EX);
        return;
    }
    if (!@mail($to, '=?UTF-8?B?' . base64_encode($subject) . '?=', $body, $headers)) {
        // Le bilan est enregistré quand même : Florie le verra en se connectant.
        error_log('Bilans : l’e-mail d’alerte n’est pas parti.');
    }
}

// ---- Recevoir un bilan : la seule action ouverte à tous -----------------

$method = $_SERVER['REQUEST_METHOD'] ?? 'GET';
$action = (string) ($_GET['action'] ?? '');

if ($action === 'envoyer' && $method === 'POST') {
    $raw = (string) file_get_contents('php://input', false, null, 0, MAX_BODY_BYTES + 1);
    if (strlen($raw) > MAX_BODY_BYTES) {
        fail('Le bilan est trop long.', 413);
    }
    $input = json_decode($raw, true);
    if (!is_array($input)) {
        fail('Requête illisible.');
    }

    // Quelques envois par heure et par adresse : assez pour une personne qui
    // recommence, trop peu pour remplir le serveur.
    $ip = (string) ($_SERVER['REMOTE_ADDR'] ?? 'inconnu');
    $counter = sys_get_temp_dir() . '/nd-bilans-' . hash('sha256', $ip) . '.json';
    $recent = array_values(array_filter(
        json_decode((string) @file_get_contents($counter), true) ?: [],
        fn($time) => is_int($time) && $time > time() - 3600
    ));
    if (count($recent) >= MAX_PER_HOUR) {
        fail('Trop d’envois depuis cette connexion. Réessayez dans une heure.', 429);
    }

    // Données de santé : rien ne s'enregistre sans consentement explicite.
    if (($input['consentement'] ?? null) !== true) {
        fail('Le consentement est nécessaire pour envoyer le bilan.');
    }
    $bilan = [
        'prenom' => text($input['prenom'] ?? '', 80),
        'email' => text($input['email'] ?? '', 200),
        'telephone' => text($input['telephone'] ?? '', 30),
        'synthese' => [],
        'reponses' => [],
    ];
    if ($bilan['prenom'] === '') {
        fail('Le prénom manque.');
    }
    if (filter_var($bilan['email'], FILTER_VALIDATE_EMAIL) === false) {
        fail('L’adresse e-mail n’est pas valide.');
    }
    if (preg_match('/^[0-9+().\/\s-]{6,30}$/', $bilan['telephone']) !== 1) {
        fail('Le numéro de téléphone n’est pas valide.');
    }
    foreach (array_slice(is_array($input['synthese'] ?? null) ? $input['synthese'] : [], 0, 12) as $item) {
        $level = is_array($item) ? ($item['niveau'] ?? null) : null;
        if (is_int($level) && $level >= 0 && $level <= 100) {
            $bilan['synthese'][] = ['axe' => text($item['axe'] ?? '', 60), 'niveau' => $level];
        }
    }
    foreach (array_slice(is_array($input['reponses'] ?? null) ? $input['reponses'] : [], 0, 60) as $item) {
        if (is_array($item)) {
            $bilan['reponses'][] = [
                'question' => text($item['question'] ?? '', 300),
                'reponse' => text($item['reponse'] ?? '', 500),
            ];
        }
    }
    if ($bilan['reponses'] === []) {
        fail('Le bilan ne contient aucune réponse.');
    }

    $dir = storage();
    $now = microtime(true);
    $id = date('Ymd-His', (int) $now) . '-' . sprintf('%06d', (int) (($now - floor($now)) * 1e6))
        . bin2hex(random_bytes(3));
    $bilan = ['id' => $id, 'recu' => date('c')] + $bilan;
    $nonce = random_bytes(SODIUM_CRYPTO_SECRETBOX_NONCEBYTES);
    $sealed = $nonce . sodium_crypto_secretbox(json_encode($bilan, JSON_UNESCAPED_UNICODE), $nonce, secretKey());

    $temporary = $dir . '/.' . $id . '.tmp';
    if (file_put_contents($temporary, $sealed, LOCK_EX) === false || !rename($temporary, "$dir/$id.bilan")) {
        error_log('Bilans : impossible d’écrire dans ' . $dir);
        fail('Le bilan n’a pas pu être enregistré.', 503);
    }
    @chmod("$dir/$id.bilan", 0600);

    $recent[] = time();
    file_put_contents($counter, json_encode($recent), LOCK_EX);
    purge($dir);
    notify();
    respond(['ok' => true], 201);
}

// ---- Tout ce qui suit demande d'être connectée --------------------------
// La session est celle de l'espace admin, ouverte par blog.php.

session_set_cookie_params([
    'lifetime' => 0,
    'path' => '/',
    'secure' => !empty($_SERVER['HTTPS']),
    'httponly' => true,
    'samesite' => 'Strict',
]);
session_name('nd_admin');
session_start();

if (empty($_SESSION['authenticated'])) {
    fail('Connexion requise.', 401);
}
if ($method === 'POST' && !hash_equals($_SESSION['csrf'] ?? '', (string) ($_SERVER['HTTP_X_CSRF_TOKEN'] ?? ''))) {
    fail('Session expirée, reconnecte-toi.', 403);
}

if ($action === 'list' && $method === 'GET') {
    $dir = storage();
    purge($dir);
    $bilans = [];
    $files = glob($dir . '/*.bilan') ?: [];
    if ($files !== []) {
        $key = secretKey();
        foreach ($files as $file) {
            $sealed = (string) file_get_contents($file);
            $plain = sodium_crypto_secretbox_open(
                substr($sealed, SODIUM_CRYPTO_SECRETBOX_NONCEBYTES),
                substr($sealed, 0, SODIUM_CRYPTO_SECRETBOX_NONCEBYTES),
                $key
            );
            $bilan = $plain === false ? null : json_decode($plain, true);
            if (!is_array($bilan)) {
                error_log('Bilans : ' . basename($file) . ' est illisible.');
                continue;
            }
            $bilans[] = $bilan;
        }
    }
    // Le plus récent en haut : l'identifiant commence par la date.
    usort($bilans, fn($a, $b) => strcmp($b['id'], $a['id']));
    respond(['bilans' => $bilans]);
}

if ($action === 'delete' && $method === 'POST') {
    $input = json_decode((string) file_get_contents('php://input'), true);
    $id = is_array($input) ? ($input['id'] ?? '') : '';
    $file = is_string($id) && preg_match(ID_PATTERN, $id) === 1 ? storage() . "/$id.bilan" : '';
    if ($file === '' || !is_file($file)) {
        fail('Bilan introuvable.', 404);
    }
    unlink($file);
    respond(['deleted' => $id]);
}

fail('Action inconnue.', 404);
