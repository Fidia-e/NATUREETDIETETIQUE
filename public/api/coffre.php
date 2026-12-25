<?php
/*
  =========================================================================
   Le coffre : ce que bilans.php et clients.php partagent pour garder des
   données de santé sur le serveur [Fidia, 2026-12-02].

   - Un seul dossier, à côté de celui du site et jamais dedans : rien ne
     peut le servir. Les bilans y sont à la racine, les dossiers clients
     dans clients/.
   - Une seule clé de chiffrement (api/bilans-cle.php), créée toute seule
     au premier besoin. Si elle disparaît, tout ce qui a été enregistré
     devient illisible : elle ne se supprime JAMAIS.
   - Une seule session : celle de l'espace admin, ouverte par blog.php.

   Ce fichier ne fait rien seul : il est inclus par les autres (fiches.php
   pour les fiches clients), et le .htaccess interdit de l'appeler depuis un
   navigateur.
  =========================================================================
*/

declare(strict_types=1);

if (realpath((string) ($_SERVER['SCRIPT_FILENAME'] ?? '')) === __FILE__) {
    http_response_code(404);
    exit;
}

// Date, heure, microsecondes, puis un peu de hasard : l'ordre suit l'arrivée,
// même pour deux enregistrements dans la même seconde.
const ID_PATTERN = '/^\d{8}-\d{6}-\d{6}[0-9a-f]{6}$/';

header('Content-Type: application/json; charset=utf-8');
header('Cache-Control: no-store');
header('X-Content-Type-Options: nosniff');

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
            // Le nom du site y figure, pour que la préprod et le vrai site ne
            // partagent pas leurs données.
            'dir' => $config['bilans_dir'] ?? dirname($site) . '/bilans-' . basename($site),
            'key_file' => $config['bilans_key_file'] ?? __DIR__ . '/bilans-cle.php',
            // false : aucun e-mail. Les tests écrivent l'e-mail dans un fichier.
            'notify' => $config['bilans_notify'] ?? null,
            'mail_log' => $config['bilans_mail_log'] ?? null,
            // L'adresse d'expédition des invitations (invitations.php). Par
            // défaut celle de Florie ; à changer seulement si l'hébergeur
            // n'a pas le droit d'envoyer pour son domaine (DEPLOIEMENT.md).
            'from' => $config['invitations_from'] ?? null,
        ];
    }
    return $settings;
}

/** Un dossier du coffre, créé au premier besoin, lisible par le seul site. */
function storage(string $sub = ''): string
{
    $root = settings()['dir'];
    $dir = $sub === '' ? $root : $root . '/' . $sub;
    if (!is_dir($dir) && !@mkdir($dir, 0700, true) && !is_dir($dir)) {
        error_log('Coffre : impossible de créer ' . $dir);
        fail('L’enregistrement est impossible pour le moment. Préviens Fidia.', 503);
    }
    // Ceinture et bretelles, si le dossier se retrouvait un jour sous le site.
    if (!is_file($root . '/.htaccess')) {
        @file_put_contents($root . '/.htaccess', "Require all denied\n");
    }
    return $dir;
}

/**
 * Le chiffrement demande l'extension PHP « sodium ». Sans elle, PHP s'arrêtait
 * net sur une erreur 500 muette : vu sur la préprod le 2026-12-03, où elle
 * n'était pas activée. Elle s'active dans cPanel, « Sélectionner une version
 * de PHP », onglet Extensions.
 */
function requireSodium(): void
{
    if (!function_exists('sodium_crypto_secretbox')) {
        error_log('Coffre : l’extension PHP sodium est absente. À activer dans cPanel, Sélectionner une version de PHP, Extensions.');
        fail('L’enregistrement est impossible pour le moment. Préviens Fidia.', 503);
    }
}

/** La clé de chiffrement. Absente, elle est créée, une fois pour toutes. */
function secretKey(): string
{
    requireSodium();
    static $key = null;
    if ($key !== null) {
        return $key;
    }
    $file = settings()['key_file'];
    if (!is_file($file)) {
        $source = "<?php\n"
            . "// Clé de chiffrement des bilans et des dossiers clients, créée le " . date('Y-m-d') . ".\n"
            . "// NE JAMAIS SUPPRIMER : sans elle, tout ce qui a été enregistré devient illisible.\n"
            . "return '" . base64_encode(sodium_crypto_secretbox_keygen()) . "';\n";
        // Écrite à part puis mise en place d'un coup : deux enregistrements
        // simultanés ne peuvent pas créer deux clés différentes.
        $temporary = tempnam(dirname($file), 'cle');
        if ($temporary === false || file_put_contents($temporary, $source) === false) {
            error_log('Coffre : impossible d’écrire la clé dans ' . dirname($file));
            fail('L’enregistrement est impossible pour le moment. Préviens Fidia.', 503);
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
    $decoded = base64_decode((string) (require $file), true);
    if ($decoded === false || strlen($decoded) !== SODIUM_CRYPTO_SECRETBOX_KEYBYTES) {
        error_log('Coffre : la clé ' . $file . ' est illisible.');
        fail('Les données sont momentanément illisibles. Préviens Fidia.', 500);
    }
    return $key = $decoded;
}

/** Chiffre et écrit d'un coup : un fichier n'est jamais à moitié écrit. */
function writeSealed(string $path, string $plain): void
{
    requireSodium();
    $nonce = random_bytes(SODIUM_CRYPTO_SECRETBOX_NONCEBYTES);
    $sealed = $nonce . sodium_crypto_secretbox($plain, $nonce, secretKey());
    $temporary = dirname($path) . '/.' . basename($path) . '.' . bin2hex(random_bytes(4)) . '.tmp';
    if (file_put_contents($temporary, $sealed, LOCK_EX) === false || !rename($temporary, $path)) {
        @unlink($temporary);
        error_log('Coffre : impossible d’écrire ' . $path);
        fail('L’enregistrement est impossible pour le moment. Préviens Fidia.', 503);
    }
    @chmod($path, 0600);
}

/** Lit et déchiffre. null si le fichier manque ou ne s'ouvre pas avec la clé. */
function readSealed(string $path): ?string
{
    requireSodium();
    $sealed = is_file($path) ? (string) file_get_contents($path) : '';
    if (strlen($sealed) <= SODIUM_CRYPTO_SECRETBOX_NONCEBYTES) {
        return null;
    }
    $plain = sodium_crypto_secretbox_open(
        substr($sealed, SODIUM_CRYPTO_SECRETBOX_NONCEBYTES),
        substr($sealed, 0, SODIUM_CRYPTO_SECRETBOX_NONCEBYTES),
        secretKey()
    );
    if ($plain === false) {
        error_log('Coffre : ' . $path . ' est illisible.');
        return null;
    }
    return $plain;
}

function newId(): string
{
    $now = microtime(true);
    return date('Ymd-His', (int) $now) . '-' . sprintf('%06d', (int) (($now - floor($now)) * 1e6))
        . bin2hex(random_bytes(3));
}

function isId(mixed $value): bool
{
    return is_string($value) && preg_match(ID_PATTERN, $value) === 1;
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

/** Ouvre la session de l'espace admin, ou arrête : connexion et jeton exigés. */
function requireAdmin(): void
{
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
    $method = $_SERVER['REQUEST_METHOD'] ?? 'GET';
    if ($method === 'POST' && !hash_equals($_SESSION['csrf'] ?? '', (string) ($_SERVER['HTTP_X_CSRF_TOKEN'] ?? ''))) {
        fail('Session expirée, reconnecte-toi.', 403);
    }
    // Rien d'autre à écrire dans la session : elle se libère pour la requête suivante.
    session_write_close();
}
