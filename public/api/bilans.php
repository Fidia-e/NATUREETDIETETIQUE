<?php
/*
  =========================================================================
   Les bilans du quiz : reçus du site, gardés sur le serveur, lus par Florie
   dans son espace admin [Fidia, 2026-12-01]. Les demandes de rappel des deux
   pages entonnoir arrivent au même endroit [Fidia, 2026-12-03, « un
   formulaire que Florie reçoit pour les rappeler »].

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
// Les pages qui portent le formulaire de rappel, et leur nom pour Florie.
const CALLBACK_PAGES = [
    'le-chiffre' => 'la page équilibre cellulaire',
    'eau-structuree' => 'la page Sonatec',
];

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

/**
 * Quelques envois par heure et par adresse, bilans et rappels confondus :
 * assez pour une personne qui recommence, trop peu pour remplir le serveur.
 */
function rateFile(): string
{
    $ip = (string) ($_SERVER['REMOTE_ADDR'] ?? 'inconnu');
    return sys_get_temp_dir() . '/nd-bilans-' . hash('sha256', $ip) . '.json';
}

/** Les envois de la dernière heure, ou arrête s'il y en a déjà trop. */
function checkRate(): array
{
    $recent = array_values(array_filter(
        json_decode((string) @file_get_contents(rateFile()), true) ?: [],
        fn($time) => is_int($time) && $time > time() - 3600
    ));
    if (count($recent) >= MAX_PER_HOUR) {
        fail('Trop d’envois depuis cette connexion. Réessayez dans une heure.', 429);
    }
    return $recent;
}

function countSend(array $recent): void
{
    $recent[] = time();
    file_put_contents(rateFile(), json_encode($recent), LOCK_EX);
}

/** L'hôte de la demande, pour le lien de l'e-mail, s'il a une forme saine. */
function host(): string
{
    $host = (string) ($_SERVER['HTTP_HOST'] ?? '');
    return preg_match('/^[a-z0-9.-]+(:\d+)?$/i', $host) === 1 ? $host : 'natureetdietetique.com';
}

/** Prévient Florie. Aucune donnée de la personne ne part dans l'e-mail. */
function notify(string $subject = 'Un nouveau bilan est arrivé', string $what = 'Un nouveau bilan est arrivé sur ton site.'): void
{
    $to = settings()['notify'] ?? NOTIFY_EMAIL;
    if (!$to) {
        return;
    }
    $host = host();
    $body = "Bonjour Florie,\n\n"
        . "$what\n\n"
        . "Pour le lire, ouvre https://$host/admin/\n"
        . "et entre le même mot de passe que pour le blog.\n\n"
        . "Par prudence, cet e-mail ne dit rien de la personne.\n";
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

    $recent = checkRate();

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

    countSend($recent);
    purge($dir);
    notify();
    respond(['ok' => true], 201);
}

// ---- Une demande de rappel, depuis une page entonnoir : ouverte à tous ----

if ($action === 'rappel' && $method === 'POST') {
    // Sans JavaScript, le navigateur poste le formulaire lui-même : on le lit,
    // puis on renvoie la personne sur sa page.
    $asForm = str_starts_with((string) ($_SERVER['CONTENT_TYPE'] ?? ''), 'application/x-www-form-urlencoded');
    if ($asForm) {
        $input = $_POST;
        $input['consentement'] = isset($_POST['consentement']);
    } else {
        $raw = (string) file_get_contents('php://input', false, null, 0, MAX_BODY_BYTES + 1);
        $input = strlen($raw) > MAX_BODY_BYTES ? null : json_decode($raw, true);
    }
    if (!is_array($input)) {
        fail('Requête illisible.');
    }
    // Le piège à robots est rempli : on fait comme si tout allait bien.
    if (text($input['site'] ?? '', 200) !== '') {
        respond(['ok' => true], 201);
    }
    $recent = checkRate();
    if (($input['consentement'] ?? null) !== true) {
        fail('Merci de cocher la case pour que je puisse vous rappeler.');
    }
    $page = (string) ($input['page'] ?? '');
    if (!isset(CALLBACK_PAGES[$page])) {
        fail('Requête illisible.');
    }
    $demande = [
        'prenom' => text($input['prenom'] ?? '', 80),
        'nom' => text($input['nom'] ?? '', 80),
        'telephone' => text($input['telephone'] ?? '', 30),
    ];
    if ($demande['prenom'] === '') {
        fail('Le prénom manque.');
    }
    if (preg_match('/^[0-9+().\/\s-]{6,30}$/', $demande['telephone']) !== 1) {
        fail('Le numéro de téléphone n’est pas valide.');
    }

    $dir = storage();
    $id = newId();
    // Même forme qu'un bilan, sans réponses : l'espace admin les montre ensemble.
    $demande = ['id' => $id, 'recu' => date('c'), 'type' => 'rappel', 'page' => CALLBACK_PAGES[$page]]
        + $demande + ['email' => '', 'synthese' => [], 'reponses' => []];
    writeSealed("$dir/$id.bilan", json_encode($demande, JSON_UNESCAPED_UNICODE));

    countSend($recent);
    purge($dir);
    notify(
        'Une demande de rappel est arrivée',
        'Quelqu’un demande que tu le rappelles, depuis ' . CALLBACK_PAGES[$page] . '.'
    );
    if ($asForm) {
        header('Location: /' . $page . '/?rappel=merci#rappel', true, 303);
        exit;
    }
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
