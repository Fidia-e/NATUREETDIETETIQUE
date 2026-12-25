<?php
/*
  =========================================================================
   Le lien « Pour ne plus recevoir mes e-mails » de chaque invitation
   (invitations.php), comme l'exige la loi pour un envoi groupé.

   - Le lien porte l'identifiant de la fiche et une signature : sans la
     signature, personne ne peut désinscrire quelqu'un d'autre.
   - Ouvrir le lien ne désinscrit pas encore : certains logiciels de
     messagerie ouvrent tous les liens d'un e-mail pour les vérifier. La
     personne confirme d'un bouton. Le bouton « Se désabonner » de Gmail et
     d'Apple Mail envoie directement la confirmation (List-Unsubscribe-Post).
   - La page ne montre ni nom ni adresse.

   La fiche garde la date de la demande : Florie la voit dans le dossier, et
   aucun e-mail groupé ne part plus vers cette personne.
  =========================================================================
*/

declare(strict_types=1);

require_once __DIR__ . '/fiches.php';

header('Content-Type: text/html; charset=utf-8');
header('Referrer-Policy: no-referrer');
header("Content-Security-Policy: default-src 'none'; style-src 'unsafe-inline'; form-action 'self'");

/** Une page courte, aux couleurs neutres, pour la personne qui a cliqué. */
function page(string $title, string $message, string $form = '', int $status = 200): never
{
    http_response_code($status);
    echo '<!doctype html><html lang="fr"><head><meta charset="utf-8">'
        . '<meta name="viewport" content="width=device-width, initial-scale=1">'
        . '<meta name="robots" content="noindex, nofollow"><title>' . htmlspecialchars($title, ENT_QUOTES) . '</title></head>'
        . '<body style="font-family: system-ui, sans-serif; max-width: 32rem; margin: 3rem auto; padding: 0 1rem; line-height: 1.5; color: #1b2420">'
        . '<h1 style="font-size: 1.4rem">' . htmlspecialchars($title, ENT_QUOTES) . '</h1>'
        . '<p>' . htmlspecialchars($message, ENT_QUOTES) . '</p>'
        . $form
        . '<p><a href="/" style="color: #156839">Nature &amp; diététique</a></p></body></html>';
    exit;
}

$id = (string) ($_GET['c'] ?? '');
$token = (string) ($_GET['t'] ?? '');

if (!isId($id) || !hash_equals(unsubscribeToken($id), $token)) {
    page(
        'Ce lien n’est pas valable',
        'Pour ne plus recevoir mes e-mails, écrivez-moi à fdeternod@deternodf.ch.',
        '',
        404
    );
}

$dir = clientDir($id);
$fiche = $dir === null ? null : readFiche($dir);
$done = 'C’est noté : vous ne recevrez plus mes e-mails.';

// Une fiche supprimée ne reçoit déjà plus rien.
if ($fiche === null || $fiche['desinscrit'] !== '') {
    page('C’est fait', $done);
}

if (($_SERVER['REQUEST_METHOD'] ?? 'GET') === 'POST') {
    $fiche['desinscrit'] = date('Y-m-d');
    writeFiche($dir, $fiche);
    page('C’est fait', $done);
}

$action = htmlspecialchars('/api/desinscription.php?c=' . $id . '&t=' . $token, ENT_QUOTES);
page(
    'Ne plus recevoir mes e-mails',
    'Un clic sur le bouton, et vous ne recevrez plus les e-mails que j’envoie à mes clients.',
    '<form method="post" action="' . $action . '"><button type="submit" style="font: inherit; padding: .7rem 1.2rem; border: 0; border-radius: .5rem; background: #156839; color: #fff; cursor: pointer">Me désinscrire</button></form>'
);
