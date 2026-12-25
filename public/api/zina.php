<?php
/*
  =========================================================================
   « Créer un post avec Zina » : le bouton de l'espace admin de Florie
   [Fidia, 2026-12-08].

   Les posts de Florie pour les réseaux sociaux s'écrivent avec Zina, dans
   son compte du Spot (app.lespot.club) : même charte, même historique, et
   décomptés de ses quotas. Aucune copie de Zina ni aucun agent ici.

   Au clic, et seulement au clic, ce script signe un jeton à usage unique
   (JWT HS256, valable 120 secondes) avec le secret de la connexion de site
   créée par Fidia dans le compte de Florie, puis redirige vers le Spot, qui
   ouvre Zina déjà connectée, dans un nouvel onglet.

   Rien des clientes de Florie ne part d'ici : le jeton ne porte que
   l'identifiant de Florie au Spot et celui de son site.

   Le secret reste sur le serveur : dans les variables d'environnement
   LESPOT_MEMBRE_ID, LESPOT_SITE_ID et LESPOT_SITE_SECRET si l'hébergement
   en a, sinon dans config.php (lespot_membre_id, lespot_site_id,
   lespot_site_secret), qui ne part jamais sur GitHub.
  =========================================================================
*/

declare(strict_types=1);

const UNSET_MARKER = 'A_DEMANDER_A_FIDIA';
const TOKEN_LIFETIME = 120;

header('Cache-Control: no-store');
header('X-Content-Type-Options: nosniff');
// Le jeton est dans l'adresse du Spot : il ne doit pas suivre un lien vers un autre site.
header('Referrer-Policy: no-referrer');

/** Une page courte, lisible par Florie, dans le nouvel onglet. */
function page(string $message, int $status): never
{
    http_response_code($status);
    header('Content-Type: text/html; charset=utf-8');
    echo '<!doctype html><html lang="fr"><head><meta charset="utf-8">'
        . '<meta name="viewport" content="width=device-width, initial-scale=1">'
        . '<meta name="robots" content="noindex, nofollow"><title>Zina</title></head>'
        . '<body style="font-family: system-ui, sans-serif; max-width: 32rem; margin: 3rem auto; padding: 0 1rem; line-height: 1.5">'
        . '<p>' . htmlspecialchars($message, ENT_QUOTES) . '</p>'
        . '<p><a href="/admin/">Revenir à mon espace</a></p></body></html>';
    exit;
}

/** Le réglage, pris dans l'environnement du serveur, sinon dans config.php. */
function setting(string $env, string $key, ?string $default = null): ?string
{
    static $config = null;
    $value = getenv($env);
    if (is_string($value) && $value !== '') {
        return $value;
    }
    if ($config === null) {
        // En local (npm run bo, tests), la configuration d'essai remplace celle du serveur.
        $path = getenv('BO_LOCAL_CONFIG') ?: __DIR__ . '/config.php';
        $config = is_file($path) ? (require $path) : [];
    }
    $value = $config[$key] ?? $default;
    return is_string($value) && $value !== '' && $value !== UNSET_MARKER ? $value : null;
}

function base64url(string $data): string
{
    return rtrim(strtr(base64_encode($data), '+/', '-_'), '=');
}

/** Le jeton tel que le Spot l'attend : sub, site, iat, exp, jti. */
function zinaToken(string $memberId, string $siteId, string $secret): string
{
    $now = time();
    $head = base64url((string) json_encode(['alg' => 'HS256', 'typ' => 'JWT']));
    $body = base64url((string) json_encode([
        'sub' => $memberId,
        'site' => $siteId,
        'iat' => $now,
        'exp' => $now + TOKEN_LIFETIME,
        'jti' => bin2hex(random_bytes(16)),
    ]));
    $signature = base64url(hash_hmac('sha256', "$head.$body", $secret, true));
    return "$head.$body.$signature";
}

// ---- Réservé à Florie, connectée à son espace ---------------------------

if (($_GET['action'] ?? '') !== 'ouvrir' || ($_SERVER['REQUEST_METHOD'] ?? 'GET') !== 'GET') {
    page('Cette adresse n’existe pas.', 404);
}

// La même session que l'espace admin, aux mêmes réglages que blog.php. Un
// cookie Strict part bien ici : le bouton est un lien du site vers le site.
session_set_cookie_params([
    'lifetime' => 0,
    'path' => '/',
    'secure' => !empty($_SERVER['HTTPS']),
    'httponly' => true,
    'samesite' => 'Strict',
]);
session_name('nd_admin');
session_start();
$authenticated = !empty($_SESSION['authenticated']);
session_write_close();

if (!$authenticated) {
    // Session expirée : on la renvoie se connecter, d'où elle pourra recliquer.
    header('Location: /admin/', true, 303);
    exit;
}

$memberId = setting('LESPOT_MEMBRE_ID', 'lespot_membre_id');
$siteId = setting('LESPOT_SITE_ID', 'lespot_site_id');
$secret = setting('LESPOT_SITE_SECRET', 'lespot_site_secret');
$spot = rtrim((string) setting('LESPOT_URL', 'lespot_url', 'https://app.lespot.club'), '/');

if ($memberId === null || $siteId === null || $secret === null) {
    page('Zina n’est pas encore branchée sur ton espace. Préviens Fidia.', 503);
}

header('Location: ' . $spot . '/connexion-site?jeton=' . rawurlencode(zinaToken($memberId, $siteId, $secret)), true, 303);
exit;
