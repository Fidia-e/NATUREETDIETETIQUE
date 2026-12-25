<?php
/*
  =========================================================================
   Les dossiers clients de Florie, dans son espace admin, onglet « Mes
   clients » [Fidia, 2026-12-02].

   Un dossier par personne : ses coordonnées, les notes de Florie, et les
   documents qu'elle y ajoute (comptes rendus du BalanceTest en PDF, photos
   prises avec son téléphone, documents Word). Tout est chiffré dans le coffre (coffre.php),
   hors du site, et ne s'ouvre qu'une fois connectée.

   Contrairement aux bilans, rien ne s'efface tout seul : un dossier se garde
   pendant le suivi, et Florie le supprime quand elle le décide.

   Depuis la proposition du 2026-12-05 acceptée par Florie, une fiche dit
   aussi depuis quand la personne est cliente, son dernier contact, son
   abonnement et ses BalanceTests : les listes à relancer s'en déduisent
   (src/lib/client-records.ts). Les clients d'Outlook, de l'agenda et de
   Dropbox arrivent par « import », et le dossier écrit de chaque lecture de
   rapport se garde dans la fiche (« ecrits »).

   Sur le disque :
     clients/<id>/fiche.bin        la fiche, en JSON chiffré
     clients/<id>/<document>.bin   chaque document, chiffré
     modele-dossier.bin            le modèle du dossier écrit, chiffré
  =========================================================================
*/

declare(strict_types=1);

require_once __DIR__ . '/fiches.php';

const MAX_DOCUMENT_BYTES = 15000000;
const WORD_TYPE = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
const DOCUMENT_TYPES = [
    'application/pdf' => 'PDF',
    'image/jpeg' => 'photo',
    'image/png' => 'image',
    'image/webp' => 'image',
    'image/heic' => 'photo',
    'image/heif' => 'photo',
    'application/msword' => 'Word',
    WORD_TYPE => 'Word',
];

requireAdmin();

$method = $_SERVER['REQUEST_METHOD'] ?? 'GET';
$action = (string) ($_GET['action'] ?? '');

/** Un nom de fichier lisible et sans danger, pour l'affichage et le téléchargement. */
function documentName(string $name): string
{
    $name = text(basename(str_replace('\\', '/', $name)), 120);
    $name = (string) preg_replace('/[\x00-\x1f"\/\\\\]/u', '', $name);
    return $name === '' ? 'document' : $name;
}

/**
 * Le vrai type d'un document, lu dans son contenu. Un Word est une archive, ou
 * un fichier OLE : selon le serveur, il n'est pas reconnu comme tel. On le
 * confirme alors par son contenu et son extension.
 */
function documentType(string $path, string $name): string
{
    $type = (string) (new finfo(FILEINFO_MIME_TYPE))->file($path);
    $extension = strtolower(pathinfo($name, PATHINFO_EXTENSION));
    if ($extension === 'docx' && in_array($type, ['application/zip', 'application/octet-stream'], true)) {
        $content = (string) file_get_contents($path);
        return str_starts_with($content, "PK\x03\x04") && str_contains($content, 'word/document.xml') ? WORD_TYPE : $type;
    }
    if ($extension === 'doc' && in_array($type, ['application/CDFV2', 'application/x-ole-storage', 'application/vnd.ms-office'], true)) {
        return 'application/msword';
    }
    return $type;
}

/** Ce contenu est-il déjà dans la fiche ? Un import repris ne double rien. */
function hasDocument(string $dir, array $fiche, string $content): bool
{
    foreach ($fiche['documents'] as $document) {
        if ($document['taille'] === strlen($content)
            && readSealed($dir . '/' . $document['id'] . '.bin') === $content) {
            return true;
        }
    }
    return false;
}

// ---- La liste des dossiers ------------------------------------------------

if ($action === 'list' && $method === 'GET') {
    $clients = array_map('ficheSummary', allFiches());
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

// Créer un dossier, ou enregistrer ses coordonnées, son suivi et les notes de Florie.
if ($action === 'save' && $method === 'POST') {
    $input = jsonInput();
    $values = [
        'nom' => text($input['nom'] ?? '', 120),
        'prenom' => text($input['prenom'] ?? '', 80),
        'telephone' => text($input['telephone'] ?? '', 40),
        'email' => text($input['email'] ?? '', 200),
        'notes' => text($input['notes'] ?? '', 100000),
        'clienteDepuis' => day($input['clienteDepuis'] ?? ''),
        'dernierContact' => day($input['dernierContact'] ?? ''),
        'abonnement' => subscription($input['abonnement'] ?? ''),
        'abonnementArret' => day($input['abonnementArret'] ?? ''),
        'tests' => days($input['tests'] ?? []),
    ];
    if ($values['nom'] === '') {
        fail('Écris au moins le nom de la personne.');
    }
    if (!validEmail($values['email'])) {
        fail('L’adresse e-mail n’est pas valide.');
    }
    // Une date d'arrêt n'a de sens que pour un abonnement arrêté
    if ($values['abonnement'] !== 'arrete') {
        $values['abonnementArret'] = '';
    }

    // Vérifié avant de créer quoi que ce soit : un refus ne laisse pas de dossier vide.
    $sponsor = sponsorOrFail($input['parrain'] ?? '', is_string($input['id'] ?? null) ? $input['id'] : '');

    if (!empty($input['id'])) {
        [$dir, $fiche] = ficheOrFail($input['id']);
        $fiche = $values + $fiche;
    } else {
        $id = newId();
        $dir = newClientDir($id);
        $fiche = ['id' => $id, 'cree' => date('c')] + $values + FICHE_DEFAULTS;
    }
    // La case « ne plus lui envoyer d'e-mails » : la date reste celle de la demande.
    if (array_key_exists('desinscrit', $input)) {
        $fiche['desinscrit'] = $input['desinscrit'] === true ? ($fiche['desinscrit'] ?: date('Y-m-d')) : '';
    }
    if (array_key_exists('parrain', $input)) {
        $fiche['parrain'] = $sponsor;
    }
    writeFiche($dir, $fiche);
    respond(['client' => readFiche($dir)]);
}

// ---- Tous les clients réunis : l'import -----------------------------------

/**
 * Complète une fiche sans rien effacer de ce que Florie y a écrit : les
 * champs vides se remplissent, les dates s'étendent (le début le plus
 * ancien, le dernier contact le plus récent), les tests s'ajoutent.
 */
function mergeImport(array $fiche, array $row): array
{
    foreach (['prenom', 'telephone', 'email', 'abonnement', 'abonnementArret'] as $field) {
        if ($fiche[$field] === '' && $row[$field] !== '') {
            $fiche[$field] = $row[$field];
        }
    }
    $earliest = array_filter([$fiche['clienteDepuis'], $row['clienteDepuis']]);
    $fiche['clienteDepuis'] = $earliest === [] ? '' : min($earliest);
    $latest = array_filter([$fiche['dernierContact'], $row['dernierContact']]);
    $fiche['dernierContact'] = $latest === [] ? '' : max($latest);
    $fiche['tests'] = days(array_merge($fiche['tests'], $row['tests']));
    if ($row['notes'] !== '' && !str_contains($fiche['notes'], $row['notes'])) {
        $fiche['notes'] = trim($fiche['notes'] . "\n\n" . $row['notes']);
    }
    return $fiche;
}

/** Une ligne d'import, nettoyée comme un enregistrement. */
function importRow(mixed $row): ?array
{
    if (!is_array($row)) {
        return null;
    }
    $clean = [
        'nom' => text($row['nom'] ?? '', 120),
        'prenom' => text($row['prenom'] ?? '', 80),
        'telephone' => text($row['telephone'] ?? '', 40),
        'email' => strtolower(text($row['email'] ?? '', 200)),
        'notes' => text($row['notes'] ?? '', 20000),
        'clienteDepuis' => day($row['clienteDepuis'] ?? ''),
        'dernierContact' => day($row['dernierContact'] ?? ''),
        'abonnement' => subscription($row['abonnement'] ?? ''),
        'abonnementArret' => day($row['abonnementArret'] ?? ''),
        'tests' => days($row['tests'] ?? []),
    ];
    // Une adresse invalide ne bloque pas tout l'import : elle est laissée de côté
    if (!validEmail($clean['email'])) {
        $clean['email'] = '';
    }
    return $clean;
}

// Le navigateur a lu les fichiers et montré à Florie ce qui allait se passer :
// ici, on crée les fiches nouvelles et on complète celles qui ont un `id`.
if ($action === 'import' && $method === 'POST') {
    $rows = jsonInput()['rows'] ?? null;
    if (!is_array($rows) || count($rows) > 200) {
        fail('Requête illisible.');
    }
    $created = 0;
    $updated = 0;
    foreach ($rows as $raw) {
        $row = importRow($raw);
        if ($row === null) {
            continue;
        }
        $id = is_array($raw) ? ($raw['id'] ?? null) : null;
        if ($id !== null && $id !== '') {
            $dir = clientDir($id);
            $fiche = $dir === null ? null : readFiche($dir);
            // Une fiche supprimée entre-temps : on ne la recrée pas
            if ($fiche !== null) {
                writeFiche($dir, mergeImport($fiche, $row));
                $updated += 1;
            }
            continue;
        }
        if ($row['nom'] === '') {
            continue;
        }
        $newId = newId();
        $dir = newClientDir($newId);
        writeFiche($dir, ['id' => $newId, 'cree' => date('c')] + $row + ['origine' => 'import'] + FICHE_DEFAULTS);
        $created += 1;
    }
    respond(['crees' => $created, 'completes' => $updated]);
}

// ---- Le dossier écrit -------------------------------------------------------

/** Le modèle de Florie : son document Word, recopié une fois dans son espace. */
if ($action === 'modele' && $method === 'GET') {
    respond(['modele' => (string) readSealed(storage() . '/modele-dossier.bin')]);
}

if ($action === 'save-modele' && $method === 'POST') {
    writeSealed(storage() . '/modele-dossier.bin', text(jsonInput()['modele'] ?? '', 50000));
    respond(['ok' => true]);
}

// Garder un dossier écrit dans la fiche : ses notes de lecture, et le texte tel qu'il est sorti.
if ($action === 'save-ecrit' && $method === 'POST') {
    $input = jsonInput();
    [$dir, $fiche] = ficheOrFail($input['client'] ?? '');
    $ecrit = [
        'id' => isId($input['id'] ?? null) ? $input['id'] : newId(),
        'date' => date('Y-m-d'),
        'notes' => text($input['notes'] ?? '', 100000),
        'texte' => text($input['texte'] ?? '', 150000),
    ];
    if ($ecrit['notes'] === '') {
        fail('Écris d’abord tes notes de lecture.');
    }
    $kept = array_values(array_filter($fiche['ecrits'], fn($other) => $other['id'] !== $ecrit['id']));
    $fiche['ecrits'] = [...$kept, $ecrit];
    writeFiche($dir, $fiche);
    respond(['client' => readFiche($dir), 'ecrit' => $ecrit]);
}

if ($action === 'delete-ecrit' && $method === 'POST') {
    $input = jsonInput();
    [$dir, $fiche] = ficheOrFail($input['client'] ?? '');
    $id = $input['id'] ?? '';
    $kept = array_values(array_filter($fiche['ecrits'], fn($ecrit) => $ecrit['id'] !== $id));
    if (!isId($id) || count($kept) === count($fiche['ecrits'])) {
        fail('Dossier écrit introuvable.', 404);
    }
    $fiche['ecrits'] = $kept;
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
    $type = documentType($file['tmp_name'], (string) $file['name']);
    if (!isset(DOCUMENT_TYPES[$type])) {
        fail('Seuls les PDF, les photos et les documents Word peuvent être ajoutés.', 415);
    }
    $content = (string) file_get_contents($file['tmp_name']);
    // L'import des dossiers Dropbox, relancé après une coupure
    if (($_POST['unique'] ?? '') === '1' && hasDocument($dir, $fiche, $content)) {
        respond(['client' => $fiche, 'doublon' => true]);
    }

    $document = [
        'id' => newId(),
        'nom' => documentName((string) $file['name']),
        'type' => $type,
        'taille' => (int) $file['size'],
        'ajoute' => date('c'),
    ];
    writeSealed($dir . '/' . $document['id'] . '.bin', $content);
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
    // Un Word ne s'affiche pas dans le navigateur : il se télécharge.
    $disposition = DOCUMENT_TYPES[$found['type']] === 'Word' ? 'attachment' : 'inline';
    header("Content-Disposition: $disposition; filename*=UTF-8''" . rawurlencode($found['nom']));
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
    // Ses filleuls restent, sans parrain : la fiche n'existe plus.
    foreach (allFiches() as $fiche) {
        if ($fiche['parrain'] === $input['id']) {
            writeFiche(clientDir($fiche['id']), ['parrain' => ''] + $fiche);
        }
    }
    respond(['deleted' => $input['id']]);
}

fail('Action inconnue.', 404);
