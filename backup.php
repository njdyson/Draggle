<?php
// Database backup endpoint, called nightly by .github/workflows/backup.yml.
// Writes a gzipped SQL dump to ~/backups (outside the web root) and returns
// only a summary. Needs DRAGGLE_BACKUP_TOKEN in config.php; without it, or
// with a wrong token, it behaves as if it does not exist.
require_once __DIR__ . '/db.php';

header('Content-Type: application/json');
header('Cache-Control: no-store');

$expected = draggleConfig('BACKUP_TOKEN');
$given = $_SERVER['HTTP_X_BACKUP_TOKEN'] ?? '';
if ($_SERVER['REQUEST_METHOD'] !== 'POST' || $expected === '' || !hash_equals($expected, $given)) {
    http_response_code(404);
    echo json_encode(['error' => 'Not found']);
    exit;
}

@set_time_limit(230);
$keepDays = 30;
$dir = dirname(__DIR__) . '/backups';
if (!is_dir($dir) && !mkdir($dir, 0700, true)) {
    http_response_code(500);
    echo json_encode(['error' => 'Cannot create backup folder']);
    exit;
}

$db = getDb();
$name = 'draggle-' . gmdate('Ymd-His') . '.sql.gz';
$tmp = $dir . '/.' . $name . '.part';
$gz = gzopen($tmp, 'wb6');
if (!$gz) {
    http_response_code(500);
    echo json_encode(['error' => 'Cannot open backup file']);
    exit;
}

$out = function ($s) use ($gz) { gzwrite($gz, $s); };
$dbName = $db->query('SELECT DATABASE()')->fetchColumn();
$out("-- Draggle database backup\n-- Database: {$dbName}\n-- Created: " . gmdate('c') . "\n\n");
$out("SET NAMES utf8mb4;\nSET FOREIGN_KEY_CHECKS=0;\n\n");

$tables = $db->query("SHOW FULL TABLES WHERE Table_type = 'BASE TABLE'")->fetchAll(PDO::FETCH_NUM);
$summary = [];
try {
    $db->exec('SET SESSION TRANSACTION ISOLATION LEVEL REPEATABLE READ');
    $db->beginTransaction();
    foreach ($tables as $t) {
        $table = $t[0];
        $q = '`' . str_replace('`', '``', $table) . '`';
        $create = $db->query("SHOW CREATE TABLE {$q}")->fetch(PDO::FETCH_NUM)[1];
        $out("DROP TABLE IF EXISTS {$q};\n{$create};\n\n");
        $rows = 0;
        $stmt = $db->query("SELECT * FROM {$q}", PDO::FETCH_ASSOC);
        $batch = [];
        $cols = null;
        foreach ($stmt as $row) {
            if ($cols === null) {
                $cols = '(' . implode(',', array_map(function ($c) { return '`' . str_replace('`', '``', $c) . '`'; }, array_keys($row))) . ')';
            }
            $vals = array_map(function ($v) use ($db) { return $v === null ? 'NULL' : $db->quote((string) $v); }, array_values($row));
            $batch[] = '(' . implode(',', $vals) . ')';
            $rows++;
            if (count($batch) >= 100) {
                $out("INSERT INTO {$q} {$cols} VALUES\n" . implode(",\n", $batch) . ";\n");
                $batch = [];
            }
        }
        if ($batch) {
            $out("INSERT INTO {$q} {$cols} VALUES\n" . implode(",\n", $batch) . ";\n");
        }
        $out("\n");
        $summary[$table] = $rows;
    }
    $db->commit();
} catch (Throwable $e) {
    if ($db->inTransaction()) {
        $db->rollBack();
    }
    gzclose($gz);
    @unlink($tmp);
    http_response_code(500);
    echo json_encode(['error' => 'Backup failed']);
    exit;
}
$out("SET FOREIGN_KEY_CHECKS=1;\n-- End of backup\n");
gzclose($gz);
chmod($tmp, 0600);
rename($tmp, $dir . '/' . $name);

$pruned = 0;
foreach (glob($dir . '/draggle-*.sql.gz') as $f) {
    if (filemtime($f) < time() - $keepDays * 86400 && @unlink($f)) {
        $pruned++;
    }
}

echo json_encode([
    'file' => $name,
    'bytes' => filesize($dir . '/' . $name),
    'tables' => $summary,
    'pruned' => $pruned,
]);
