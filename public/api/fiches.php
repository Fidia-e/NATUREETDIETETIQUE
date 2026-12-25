<?php
/*
  =========================================================================
   Les fiches clients, partagées par clients.php (les dossiers),
   invitations.php (les envois) et desinscription.php (le lien de chaque
   e-mail) [Fidia, 2026-12-16].

   Une fiche, sur le disque : clients/<id>/fiche.bin, en JSON chiffré par le
   coffre. Les champs ajoutés pour « Tous tes clients, enfin réunis » et
   « Ta liste à relancer » prennent une valeur vide sur les fiches plus
   anciennes : aucune fiche n'a besoin d'être réécrite.

   Les noms des champs sont ceux de src/lib/client-records.ts.

   Ce fichier ne fait rien seul : le .htaccess interdit de l'appeler.
  =========================================================================
*/

declare(strict_types=1);

require_once __DIR__ . '/coffre.php';

if (realpath((string) ($_SERVER['SCRIPT_FILENAME'] ?? '')) === __FILE__) {
    http_response_code(404);
    exit;
}

const SUBSCRIPTIONS = ['', 'en-cours', 'arrete'];
const FOLLOW_UP_KEYS = ['', 'controle', 'abonnement', 'silence'];
const CHANNELS = ['email', 'whatsapp'];

/** Ce que porte toute fiche, même créée avant ces champs. */
const FICHE_DEFAULTS = [
    'prenom' => '',
    'telephone' => '',
    'email' => '',
    'notes' => '',
    'clienteDepuis' => '',
    'dernierContact' => '',
    'abonnement' => '',
    'abonnementArret' => '',
    'tests' => [],
    'relances' => [],
    'desinscrit' => '',
    'origine' => '',
    'parrain' => '',
    'documents' => [],
    'ecrits' => [],
];

/** Le dossier d'un client, s'il existe. */
function clientDir(mixed $id): ?string
{
    if (!isId($id)) {
        return null;
    }
    $dir = storage('clients') . '/' . $id;
    return is_dir($dir) ? $dir : null;
}

function readFiche(string $dir): ?array
{
    $fiche = json_decode((string) readSealed($dir . '/fiche.bin'), true);
    return is_array($fiche) ? $fiche + FICHE_DEFAULTS : null;
}

function writeFiche(string $dir, array $fiche): void
{
    $fiche['modifie'] = date('c');
    writeSealed($dir . '/fiche.bin', json_encode($fiche, JSON_UNESCAPED_UNICODE));
}

/** La fiche d'un client, ou arrête si elle est introuvable. */
function ficheOrFail(mixed $id): array
{
    $dir = clientDir($id);
    $fiche = $dir === null ? null : readFiche($dir);
    if ($fiche === null) {
        fail('Dossier introuvable.', 404);
    }
    return [$dir, $fiche];
}

/** Crée le dossier d'une nouvelle fiche et renvoie son chemin. */
function newClientDir(string $id): string
{
    $dir = storage('clients') . '/' . $id;
    if (!@mkdir($dir, 0700)) {
        fail('Le dossier n’a pas pu être créé. Réessaie.', 503);
    }
    return $dir;
}

/** Toutes les fiches lisibles. */
function allFiches(): array
{
    $fiches = [];
    foreach (glob(storage('clients') . '/*', GLOB_ONLYDIR) ?: [] as $dir) {
        $fiche = isId(basename($dir)) ? readFiche($dir) : null;
        if ($fiche !== null) {
            $fiches[] = $fiche;
        }
    }
    return $fiches;
}

function jsonInput(): array
{
    $input = json_decode((string) file_get_contents('php://input'), true);
    if (!is_array($input)) {
        fail('Requête illisible.');
    }
    return $input;
}

// ---- Les valeurs, nettoyées ----------------------------------------------

/** Un jour AAAA-MM-JJ qui existe, ou rien. */
function day(mixed $value): string
{
    if (!is_string($value) || preg_match('/^(\d{4})-(\d{2})-(\d{2})$/', $value, $m) !== 1) {
        return '';
    }
    return checkdate((int) $m[2], (int) $m[3], (int) $m[1]) ? $value : '';
}

/** Des jours, sans doublon, du plus ancien au plus récent. */
function days(mixed $values): array
{
    $days = array_values(array_unique(array_filter(array_map('day', is_array($values) ? array_slice($values, 0, 100) : []))));
    sort($days);
    return $days;
}

function subscription(mixed $value): string
{
    return in_array($value, SUBSCRIPTIONS, true) ? $value : '';
}

function validEmail(string $email): bool
{
    return $email === '' || filter_var($email, FILTER_VALIDATE_EMAIL) !== false;
}

/** Ce que la liste des clients montre, et ce dont les listes à relancer ont besoin. */
function ficheSummary(array $fiche): array
{
    return [
        'id' => $fiche['id'],
        'nom' => $fiche['nom'],
        'prenom' => $fiche['prenom'],
        'telephone' => $fiche['telephone'],
        'email' => $fiche['email'],
        'cree' => $fiche['cree'] ?? '',
        'modifie' => $fiche['modifie'] ?? '',
        'origine' => $fiche['origine'],
        'clienteDepuis' => $fiche['clienteDepuis'],
        'dernierContact' => $fiche['dernierContact'],
        'abonnement' => $fiche['abonnement'],
        'abonnementArret' => $fiche['abonnementArret'],
        'tests' => $fiche['tests'],
        'relances' => $fiche['relances'],
        'desinscrit' => $fiche['desinscrit'],
        'parrain' => $fiche['parrain'],
        'documents' => count($fiche['documents']),
    ];
}

/**
 * La personne qui a parrainé cette fiche : une autre fiche, qui existe, et
 * qui ne vient pas elle-même de celle-ci, sinon la chaîne tournerait en rond.
 */
function sponsorOrFail(mixed $sponsor, string $id): string
{
    if ($sponsor === '' || $sponsor === null) {
        return '';
    }
    [, $fiche] = ficheOrFail($sponsor);
    $seen = [];
    while ($fiche !== null && !isset($seen[$fiche['id']])) {
        if ($fiche['id'] === $id) {
            fail('Ce parrainage tournerait en rond : cette personne vient déjà de ce dossier.');
        }
        $seen[$fiche['id']] = true;
        $dir = clientDir($fiche['parrain']);
        $fiche = $dir === null ? null : readFiche($dir);
    }
    return $sponsor;
}

/** Note une relance dans la fiche : elle sort de la liste d'où Florie l'a relancée. */
function addRelance(array $fiche, string $motif, string $canal): array
{
    $fiche['relances'][] = [
        'date' => date('Y-m-d'),
        'motif' => in_array($motif, FOLLOW_UP_KEYS, true) ? $motif : '',
        'canal' => in_array($canal, CHANNELS, true) ? $canal : 'email',
    ];
    // Les plus anciennes s'effacent : l'historique sert à la liste, pas aux archives.
    $fiche['relances'] = array_slice($fiche['relances'], -50);
    return $fiche;
}

// ---- Le lien de désinscription -----------------------------------------

/** L'hôte de la demande, s'il a une forme saine. */
function publicHost(): string
{
    $host = (string) ($_SERVER['HTTP_HOST'] ?? '');
    return preg_match('/^[a-z0-9.-]+(:\d+)?$/i', $host) === 1 ? $host : 'natureetdietetique.com';
}

/**
 * La signature du lien : sans elle, n'importe qui pourrait désinscrire
 * n'importe quelle fiche en devinant son identifiant.
 */
function unsubscribeToken(string $id): string
{
    return substr(hash_hmac('sha256', 'desinscription|' . $id, secretKey()), 0, 32);
}

function unsubscribeUrl(string $id): string
{
    $scheme = !empty($_SERVER['HTTPS']) && $_SERVER['HTTPS'] !== 'off' ? 'https' : 'http';
    return $scheme . '://' . publicHost() . '/api/desinscription.php?c=' . $id . '&t=' . unsubscribeToken($id);
}
