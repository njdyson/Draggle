<?php
// Copy to config.php on the server and fill in. config.php is git-ignored.
define('DRAGGLE_DB_HOST', 'your-mysql-host');
define('DRAGGLE_DB_NAME', 'draggleapp');
define('DRAGGLE_DB_USER', 'your-db-user');
define('DRAGGLE_DB_PASS', 'your-db-password');
// Email of the admin / legacy board owner account.
define('DRAGGLE_ADMIN_EMAIL', 'you@example.com');
// Long random string. Lets the nightly GitHub workflow call backup.php.
define('DRAGGLE_BACKUP_TOKEN', 'replace-with-a-long-random-string');
