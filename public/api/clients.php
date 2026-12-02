<?php
/*
  =========================================================================
   Les dossiers clients de Florie, dans son espace admin, onglet « Mes
   clients » [Fidia, 2026-12-02].

   Un dossier par personne : ses coordonnées, les notes de Florie, et les
   documents qu'elle y ajoute (comptes rendus du BalanceTest en PDF, photos
   prises avec son téléphone). Tout est chiffré dans le coffre (coffre.php),
   hors du site, et ne s'ouvre qu'une fois connectée.

   Contrairement aux bilans, rien ne s'efface tout seul : un dossier se garde
   pendant le suivi, et Florie le supprime quand elle le décide.

   Sur le disque :
     clients/<id>/fiche.bin        la fiche, en JSON chiffré
     clients/<id>/<document>.bin   chaque document, chiffré
  =========================================================================
*/

declare(strict_types=1);

require __DIR__ . '/coffre.php';

const MAX_DOCUMENT_BYTES = 15000000;
const DOCUMENT_TYPES = [
    'application/pdf' => 'PDF',
    'image/jpeg' => 'photo',
    'image/png' => 'image',
    'image/webp' => 'image',
    'image/heic' => 'photo',
    'image/heif' => 'photo',
];

requireAdmin();

$method = $_SERVER['REQUEST_METHOD'] ?? 'GET';
$action = (string) ($_GET['action'] ?? '');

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
    return is_array($fiche) ? $fiche : null;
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

function jsonInput(): array
{
    $input = json_decode((string) file_get_contents('php://input'), true);
    if (!is_array($input)) {
        fail('Requête illisible.');
    }
    return $input;
}

/** Un nom de fichier lisible et sans danger, pour l'affichage et le téléchargement. */
function documentName(string $name): string
{
    $name = text(basename(str_replace('\\', '/', $name)), 120);
    $name = (string) preg_replace('/[\x00-\x1f"\/\\\\]/u', '', $name);
    return $name === '' ? 'document' : $name;
}

// ---- La liste des dossiers ------------------------------------------------

if ($action === 'list' && $method === 'GET') {
    $clients = [];
    foreach (glob(storage('clients') . '/*', GLOB_ONLYDIR) ?: [] as $dir) {
        $fiche = isId(basename($dir)) ? readFiche($dir) : null;
        if ($fiche !== null) {
            $clients[] = [
                'id' => $fiche['id'],
                'nom' => $fiche['nom'],
                'telephone' => $fiche['telephone'],
                'email' => $fiche['email'],
                'modifie' => $fiche['modifie'],
                'documents' => count($fiche['documents']),
            ];
        }
    }
    // Par ordre alphabétique, sans se soucier des majuscules ni des accents.
    $collator = class_exists('Collator') ? new Collator('fr_CH') : null;
    usort($clients, fn($a, $b) => $collator
        ? $collator->compare($a['nom'], $b['nom'])
        : strcasecmp($a['nom'], $b['nom']));
    respond(['clients' => $clients]);
}

// ---- Un dossier ------------------------------------------------------------

if ($action === 'get' && $method === 'GET') {
    [, $fiche] = ficheOrFail($_GET['id'] ?? '');
    respond(['client' => $fiche]);
}

// Créer un dossier, ou enregistrer ses coordonnées et les notes de Florie.
if ($action === 'save' && $method === 'POST') {
    $input = jsonInput();
    $values = [
        'nom' => text($input['nom'] ?? '', 120),
        'telephone' => text($input['telephone'] ?? '', 40),
        'email' => text($input['email'] ?? '', 200),
        'notes' => text($input['notes'] ?? '', 100000),
    ];
    if ($values['nom'] === '') {
        fail('Écris au moins le nom de la personne.');
    }
    if ($values['email'] !== '' && filter_var($values['email'], FILTER_VALIDATE_EMAIL) === false) {
        fail('L’adresse e-mail n’est pas valide.');
    }

    if (!empty($input['id'])) {
        [$dir, $fiche] = ficheOrFail($input['id']);
        $fiche = $values + $fiche;
    } else {
        $id = newId();
        $dir = storage('clients') . '/' . $id;
        if (!@mkdir($dir, 0700)) {
            fail('Le dossier n’a pas pu être créé. Réessaie.', 503);
        }
        $fiche = ['id' => $id, 'cree' => date('c')] + $values + ['documents' => []];
    }
    writeFiche($dir, $fiche);
    respond(['client' => readFiche($dir)]);
}

// Ajouter un document : un PDF ou une photo, depuis l'ordinateur ou le téléphone.
if ($action === 'upload' && $method === 'POST') {
    [$dir, $fiche] = ficheOrFail($_POST['client'] ?? '');
    $file = $_FILES['document'] ?? null;
    $error = is_array($file) ? (int) $file['error'] : UPLOAD_ERR_NO_FILE;
    if ($error === UPLOAD_ERR_INI_SIZE || $error === UPLOAD_ERR_FORM_SIZE
        || ($error === UPLOAD_ERR_OK && $file['size'] > MAX_DOCUMENT_BYTES)) {
        fail('Ce document est trop lourd : 15 Mo au plus.', 413);
    }
    if ($error !== UPLOAD_ERR_OK || !is_uploaded_file($file['tmp_name'])) {
        fail('Le document n’est pas arrivé. Réessaie.');
    }
    $type = (string) (new finfo(FILEINFO_MIME_TYPE))->file($file['tmp_name']);
    if (!isset(DOCUMENT_TYPES[$type])) {
        fail('Seuls les PDF et les photos peuvent être ajoutés.', 415);
    }

    $document = [
        'id' => newId(),
        'nom' => documentName((string) $file['name']),
        'type' => $type,
        'taille' => (int) $file['size'],
        'ajoute' => date('c'),
    ];
    writeSealed($dir . '/' . $document['id'] . '.bin', (string) file_get_contents($file['tmp_name']));
    $fiche['documents'][] = $document;
    writeFiche($dir, $fiche);
    respond(['client' => readFiche($dir)], 201);
}

// Ouvrir un document dans le navigateur.
if ($action === 'document' && $method === 'GET') {
    [$dir, $fiche] = ficheOrFail($_GET['client'] ?? '');
    $id = $_GET['doc'] ?? '';
    $found = null;
    foreach ($fiche['documents'] as $document) {
        if (isId($id) && $document['id'] === $id) {
            $found = $document;
        }
    }
    $content = $found === null ? null : readSealed($dir . '/' . $found['id'] . '.bin');
    if ($content === null) {
        fail('Document introuvable.', 404);
    }
    header('Content-Type: ' . $found['type']);
    header('Content-Length: ' . strlen($content));
    header("Content-Disposition: inline; filename*=UTF-8''" . rawurlencode($found['nom']));
    // Un document ne charge rien d'autre et ne s'affiche pas dans un autre site.
    header("Content-Security-Policy: default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; object-src 'self'");
    header('X-Frame-Options: SAMEORIGIN');
    echo $content;
    exit;
}

if ($action === 'delete-document' && $method === 'POST') {
    $input = jsonInput();
    [$dir, $fiche] = ficheOrFail($input['client'] ?? '');
    $id = $input['doc'] ?? '';
    $kept = array_values(array_filter($fiche['documents'], fn($document) => $document['id'] !== $id));
    if (!isId($id) || count($kept) === count($fiche['documents'])) {
        fail('Document introuvable.', 404);
    }
    @unlink($dir . '/' . $id . '.bin');
    $fiche['documents'] = $kept;
    writeFiche($dir, $fiche);
    respond(['client' => readFiche($dir)]);
}

// Supprimer tout le dossier : la fiche et chacun de ses documents.
if ($action === 'delete' && $method === 'POST') {
    $input = jsonInput();
    [$dir] = ficheOrFail($input['id'] ?? '');
    foreach (array_diff(scandir($dir) ?: [], ['.', '..']) as $name) {
        if (is_file("$dir/$name")) {
            unlink("$dir/$name");
        }
    }
    rmdir($dir);
    respond(['deleted' => $input['id']]);
}

fail('Action inconnue.', 404);
