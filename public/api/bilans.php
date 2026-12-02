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

   Le chiffrement, la clé et la session sont dans coffre.php, partagés avec
   les dossiers clients (clients.php).
  =========================================================================
*/

declare(strict_types=1);

require __DIR__ . '/coffre.php';

const MAX_BODY_BYTES = 60000;
const MAX_PER_HOUR = 5;
const KEEP_DAYS = 365;
// Même adresse que contact.email dans src/config.ts : un test le vérifie.
const NOTIFY_EMAIL = 'fdeternod@deternodf.ch';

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

/** L'hôte de la demande, pour le lien de l'e-mail, s'il a une forme saine. */
function host(): string
{
    $host = (string) ($_SERVER['HTTP_HOST'] ?? '');
    return preg_match('/^[a-z0-9.-]+(:\d+)?$/i', $host) === 1 ? $host : 'natureetdietetique.com';
}

/** Prévient Florie. Aucune donnée de la personne ne part dans l'e-mail. */
function notify(): void
{
    $to = settings()['notify'] ?? NOTIFY_EMAIL;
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
    $id = newId();
    $bilan = ['id' => $id, 'recu' => date('c')] + $bilan;
    writeSealed("$dir/$id.bilan", json_encode($bilan, JSON_UNESCAPED_UNICODE));

    $recent[] = time();
    file_put_contents($counter, json_encode($recent), LOCK_EX);
    purge($dir);
    notify();
    respond(['ok' => true], 201);
}

// ---- Tout ce qui suit demande d'être connectée --------------------------
// La session est celle de l'espace admin, ouverte par blog.php.

requireAdmin();

if ($action === 'list' && $method === 'GET') {
    $dir = storage();
    purge($dir);
    $bilans = [];
    foreach (glob($dir . '/*.bilan') ?: [] as $file) {
        $bilan = json_decode((string) readSealed($file), true);
        if (is_array($bilan)) {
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
    $file = isId($id) ? storage() . "/$id.bilan" : '';
    if ($file === '' || !is_file($file)) {
        fail('Bilan introuvable.', 404);
    }
    unlink($file);
    respond(['deleted' => $id]);
}

fail('Action inconnue.', 404);
