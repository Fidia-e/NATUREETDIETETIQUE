<?php
/*
  =========================================================================
   « Tes invitations, prêtes à partir » [proposition du 2026-12-05, acceptée
   par Florie].

   Florie choisit un groupe, puis un message : invitation à une conférence,
   vidéo, proposition d'un nouveau test. Ses messages sont les siens, écrits
   avec elle : ce fichier n'en contient aucun, seulement leurs titres de
   départ. Avant chaque envoi, elle modifie le texte comme elle veut.

   Deux façons d'envoyer :
   - par e-mail, à tout le groupe d'un coup, depuis son adresse. Chaque
     personne reçoit son propre e-mail (personne ne voit les adresses des
     autres), avec un lien pour se désinscrire, comme l'exige la loi
     (LCD art. 3 al. 1 let. o). Une personne désinscrite ne reçoit plus rien ;
   - par WhatsApp : le navigateur ouvre le message prêt à partir, une
     personne à la fois. Ce fichier ne fait qu'en garder la trace.

   Chaque envoi se note dans la fiche : la personne sort de la liste à
   relancer d'où elle vient.

   Sur le disque, dans le coffre : messages.bin, les modèles, chiffrés.
  =========================================================================
*/

declare(strict_types=1);

require_once __DIR__ . '/fiches.php';

// L'adresse de Florie, la même que contact.email dans src/config.ts : un test le vérifie.
const SENDER_EMAIL = 'fdeternod@deternodf.ch';
const SENDER_NAME = "Florie d'Eternod";
// Un envoi se fait par petits paquets : le navigateur enchaîne, et montre où il en est.
const MAX_PER_REQUEST = 25;

/** Les trois messages de la proposition. Leur texte s'écrit avec Florie. */
const STARTING_MESSAGES = [
    'Invitation à une conférence sur les produits',
    'Une vidéo',
    'Proposition d’un nouveau test',
];

requireAdmin();

$method = $_SERVER['REQUEST_METHOD'] ?? 'GET';
$action = (string) ($_GET['action'] ?? '');

function messagesFile(): string
{
    return storage() . '/messages.bin';
}

function readMessages(): array
{
    $saved = json_decode((string) readSealed(messagesFile()), true);
    if (is_array($saved)) {
        return $saved;
    }
    return array_map(fn($titre) => ['id' => newId(), 'titre' => $titre, 'objet' => '', 'texte' => ''], STARTING_MESSAGES);
}

/** Le prénom pour les messages : celui de la fiche, sinon le premier mot du nom. */
function firstNameOf(array $fiche): string
{
    $prenom = trim((string) ($fiche['prenom'] ?? ''));
    return $prenom !== '' ? $prenom : (string) (preg_split('/\s+/', trim((string) $fiche['nom']))[0] ?? '');
}

/** {prénom} et {nom}, comme fillMessage() dans src/lib/client-records.ts. */
function personalize(string $text, array $fiche): string
{
    $text = (string) preg_replace_callback('/\{\s*pr[ée]nom\s*\}/iu', fn() => firstNameOf($fiche), $text);
    return (string) preg_replace_callback('/\{\s*nom\s*\}/iu', fn() => trim((string) $fiche['nom']), $text);
}

/** L'objet et le texte d'un envoi, ou arrête s'il en manque un. */
function messageInput(array $input): array
{
    $objet = text($input['objet'] ?? '', 150);
    $texte = text($input['texte'] ?? '', 20000);
    if ($objet === '') {
        fail('Écris l’objet de l’e-mail.');
    }
    if ($texte === '') {
        fail('Le message est vide.');
    }
    // Un retour à la ligne dans l'objet ouvrirait la porte à d'autres en-têtes
    return [str_replace(["\r", "\n"], ' ', $objet), $texte];
}

/**
 * Envoie un e-mail depuis l'adresse de Florie. Les tests l'écrivent dans un
 * fichier au lieu de l'envoyer (bilans_mail_log).
 */
function deliver(string $to, string $subject, string $body, ?string $unsubscribe): bool
{
    $from = settings()['from'] ?? SENDER_EMAIL;
    $headers = [
        'From' => '"' . SENDER_NAME . '" <' . $from . '>',
        'Reply-To' => SENDER_EMAIL,
        'MIME-Version' => '1.0',
        'Content-Type' => 'text/plain; charset=utf-8',
        'Content-Transfer-Encoding' => '8bit',
    ];
    if ($unsubscribe !== null) {
        // Le bouton « Se désabonner » de Gmail et d'Apple Mail, en un clic.
        $headers['List-Unsubscribe'] = '<' . $unsubscribe . '>';
        $headers['List-Unsubscribe-Post'] = 'List-Unsubscribe=One-Click';
    }

    $log = settings()['mail_log'];
    if ($log) {
        $lines = '';
        foreach ($headers as $name => $value) {
            $lines .= "$name: $value\n";
        }
        file_put_contents($log, "À : $to\nObjet : $subject\n$lines\n$body\n---\n", FILE_APPEND | LOCK_EX);
        return true;
    }
    return @mail($to, '=?UTF-8?B?' . base64_encode($subject) . '?=', $body, $headers);
}

/** Le texte de l'e-mail, et le lien pour ne plus en recevoir. */
function emailBody(string $text, string $unsubscribe): string
{
    return rtrim($text) . "\n\n-- \nPour ne plus recevoir mes e-mails : " . $unsubscribe . "\n";
}

// ---- Les modèles de messages --------------------------------------------

if ($action === 'messages' && $method === 'GET') {
    respond(['messages' => readMessages()]);
}

if ($action === 'save-messages' && $method === 'POST') {
    $list = jsonInput()['messages'] ?? null;
    if (!is_array($list) || count($list) > 30) {
        fail('Requête illisible.');
    }
    $messages = [];
    foreach ($list as $message) {
        if (!is_array($message)) {
            continue;
        }
        $titre = text($message['titre'] ?? '', 120);
        if ($titre === '') {
            fail('Donne un nom à chaque message.');
        }
        $messages[] = [
            'id' => isId($message['id'] ?? null) ? $message['id'] : newId(),
            'titre' => $titre,
            'objet' => str_replace(["\r", "\n"], ' ', text($message['objet'] ?? '', 150)),
            'texte' => text($message['texte'] ?? '', 20000),
        ];
    }
    writeSealed(messagesFile(), json_encode($messages, JSON_UNESCAPED_UNICODE));
    respond(['messages' => $messages]);
}

// ---- Envoyer par e-mail ---------------------------------------------------

// Un essai, à Florie elle-même, avant d'envoyer au groupe.
if ($action === 'essai' && $method === 'POST') {
    [$objet, $texte] = messageInput(jsonInput());
    $to = settings()['notify'] ?? SENDER_EMAIL;
    $self = ['prenom' => 'Florie', 'nom' => SENDER_NAME];
    $body = rtrim(personalize($texte, $self))
        . "\n\n-- \nPour ne plus recevoir mes e-mails : (le lien de chaque personne s'ajoute ici)\n";
    if (!$to || !deliver($to, '[Essai] ' . personalize($objet, $self), $body, null)) {
        fail('L’essai n’est pas parti. Réessaie dans un moment.', 503);
    }
    respond(['envoye' => $to]);
}

if ($action === 'envoyer' && $method === 'POST') {
    $input = jsonInput();
    [$objet, $texte] = messageInput($input);
    $ids = $input['ids'] ?? null;
    if (!is_array($ids) || $ids === [] || count($ids) > MAX_PER_REQUEST) {
        fail('Requête illisible.');
    }
    $motif = (string) ($input['motif'] ?? '');

    $sent = [];
    $skipped = [];
    foreach (array_unique(array_filter($ids, 'isId')) as $id) {
        $dir = clientDir($id);
        $fiche = $dir === null ? null : readFiche($dir);
        if ($fiche === null) {
            continue;
        }
        $reason = match (true) {
            $fiche['desinscrit'] !== '' => 'ne veut plus recevoir tes e-mails',
            $fiche['email'] === '' || !validEmail($fiche['email']) => 'pas d’adresse e-mail',
            default => null,
        };
        if ($reason !== null) {
            $skipped[] = ['id' => $id, 'nom' => $fiche['nom'], 'raison' => $reason];
            continue;
        }
        $unsubscribe = unsubscribeUrl($id);
        if (!deliver($fiche['email'], personalize($objet, $fiche), emailBody(personalize($texte, $fiche), $unsubscribe), $unsubscribe)) {
            $skipped[] = ['id' => $id, 'nom' => $fiche['nom'], 'raison' => 'l’e-mail n’est pas parti, réessaie plus tard'];
            continue;
        }
        writeFiche($dir, addRelance($fiche, $motif, 'email'));
        $sent[] = $id;
    }
    respond(['envoyes' => $sent, 'ignores' => $skipped]);
}

// ---- WhatsApp : le message part du téléphone de Florie, on en garde la trace ----

if ($action === 'whatsapp' && $method === 'POST') {
    $input = jsonInput();
    [$dir, $fiche] = ficheOrFail($input['id'] ?? '');
    writeFiche($dir, addRelance($fiche, (string) ($input['motif'] ?? ''), 'whatsapp'));
    respond(['client' => ficheSummary(readFiche($dir))]);
}

fail('Action inconnue.', 404);
