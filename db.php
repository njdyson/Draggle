<?php
// Simple PDO connection helper. Settings come from environment variables
// (DB_HOST, DB_NAME, DB_USER, DB_PASS) or from config.php next to this file
// (copy config.sample.php; config.php is never committed).
if (is_file(__DIR__ . '/config.php')) {
    require_once __DIR__ . '/config.php';
}

function draggleConfig($name, $default = '') {
    $env = getenv($name);
    if ($env !== false && $env !== '') {
        return $env;
    }
    $const = 'DRAGGLE_' . $name;
    return defined($const) ? constant($const) : $default;
}

function getDb() {
    static $pdo = null;
    if ($pdo) {
        return $pdo;
    }

    $host = draggleConfig('DB_HOST', '127.0.0.1');
    $db   = draggleConfig('DB_NAME', 'draggleapp');
    $user = draggleConfig('DB_USER');
    $pass = draggleConfig('DB_PASS');
    $charset = 'utf8mb4';

    $dsn = "mysql:host=$host;dbname=$db;charset=$charset";
    $options = [
        PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION,
        PDO::ATTR_DEFAULT_FETCH_MODE => PDO::FETCH_ASSOC,
        PDO::ATTR_EMULATE_PREPARES => false,
    ];

    try {
        $pdo = new PDO($dsn, $user, $pass, $options);
    } catch (PDOException $e) {
        http_response_code(500);
        echo json_encode(['error' => 'Database connection failed', 'detail' => $e->getMessage()]);
        exit;
    }

    return $pdo;
}

// Schema checks (CREATE TABLE / ALTER TABLE) used to run on every request.
// They now run once per schema version; a marker file outside the web root
// records that a version has been checked. Bump the version string at the
// call site whenever a schema change is added.
function draggleStateDir() {
    $dir = dirname(__DIR__) . '/draggle-state';
    if (!is_dir($dir)) {
        @mkdir($dir, 0700, true);
    }
    return $dir;
}

function draggleSchemaChecked($key) {
    return is_file(draggleStateDir() . '/schema-' . preg_replace('/[^a-z0-9_-]/i', '', $key));
}

function draggleMarkSchemaChecked($key) {
    @file_put_contents(draggleStateDir() . '/schema-' . preg_replace('/[^a-z0-9_-]/i', '', $key), gmdate('c') . "\n");
}
