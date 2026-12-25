<?php
// Configuration d'ESSAI, utilisée seulement par `npm run bo`. Le mot de passe
// local est « test » ; le faux GitHub est servi par tools/local-server.php et
// écrit directement dans src/content/blog, sans jamais toucher au vrai dépôt.
return [
    'password_hash' => password_hash('test', PASSWORD_DEFAULT),
    'github_token' => 'local',
    'github_repo' => 'local/natureetdietetique',
    'github_branch' => 'main',
    'github_api' => 'http://localhost:' . (getenv('BO_PORT') ?: '4400') . '/mock-github',
    // Les bilans d'essai, leur clé et l'e-mail d'alerte restent dans le
    // dossier temporaire : aucun e-mail ne part pour de vrai.
    'bilans_dir' => sys_get_temp_dir() . '/nd-bilans',
    'bilans_key_file' => sys_get_temp_dir() . '/nd-bilans-cle.php',
    'bilans_notify' => 'florie@example.test',
    'bilans_mail_log' => sys_get_temp_dir() . '/nd-bilans-mails.txt',
    // Une connexion de site d'essai : le bouton Zina redirige vers une
    // adresse locale qui n'existe pas, jamais vers le vrai Spot.
    'lespot_membre_id' => 'membre-essai',
    'lespot_site_id' => 'site_essai',
    'lespot_site_secret' => 'secret-essai-local',
    'lespot_url' => 'http://localhost:' . (getenv('BO_PORT') ?: '4400') . '/faux-spot',
];
