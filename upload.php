<?php
// Image uploads for Image and Area panels.
//
// POST upload.php            multipart field "file" -> {url, bytes}
// GET  upload.php?f=NAME     -> the image
//
// Files are kept outside the web root (UPLOAD_DIR, default ../uploads), so an
// upload can never be run as code, and are served only through this script
// with a fixed image type. Names are 128-bit random, so only someone who has
// seen the board knows an image's address. Only JPEG, PNG, GIF and WebP are
// accepted (no SVG, which can carry script).
require_once __DIR__ . '/db.php';
require_once __DIR__ . '/sync_lib.php';

const UPLOAD_MAX_BYTES = 10485760;   // 10 MB per image
const UPLOAD_QUOTA_BYTES = 524288000; // 500 MB per user
const UPLOAD_TYPES = [
    'image/jpeg' => 'jpg',
    'image/png' => 'png',
    'image/gif' => 'gif',
    'image/webp' => 'webp',
];

function uploadDir()
{
    $dir = draggleConfig('UPLOAD_DIR', dirname(__DIR__) . '/uploads');
    if (!is_dir($dir)) {
        @mkdir($dir, 0755, true);
    }
    return rtrim($dir, '/');
}

function uploadServe($name)
{
    if (!is_string($name) || !preg_match('/^[a-f0-9]{32}\.(jpg|png|gif|webp)$/', $name, $m)) {
        http_response_code(404);
        exit;
    }
    $path = uploadDir() . '/' . $name;
    if (!is_file($path)) {
        http_response_code(404);
        exit;
    }
    $mime = array_search($m[1], UPLOAD_TYPES, true);
    header('Content-Type: ' . $mime);
    header('Content-Length: ' . filesize($path));
    header('Cache-Control: public, max-age=31536000, immutable');
    header('X-Content-Type-Options: nosniff');
    header("Content-Security-Policy: default-src 'none'; sandbox");
    header('Content-Disposition: inline');
    readfile($path);
    exit;
}

$method = $_SERVER['REQUEST_METHOD'] ?? 'GET';
if ($method === 'GET') {
    uploadServe($_GET['f'] ?? '');
}
if ($method !== 'POST') {
    syncRespond(405, ['error' => 'Method not allowed']);
}

$db = getDb();
if (!draggleSchemaChecked('uploads-v1')) {
    $db->exec("CREATE TABLE IF NOT EXISTS uploads (
        name VARCHAR(40) NOT NULL PRIMARY KEY,
        user_id CHAR(36) NOT NULL,
        mime VARCHAR(32) NOT NULL,
        bytes INT NOT NULL,
        created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
        INDEX idx_uploads_user (user_id)
    ) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci");
    draggleMarkSchemaChecked('uploads-v1');
}

$user = syncUser($db);
if (!$user) {
    syncRespond(401, ['error' => 'Sign in to upload images']);
}

$file = $_FILES['file'] ?? null;
if (!$file || !is_array($file) || is_array($file['error'])) {
    // An over-size POST arrives with no files at all.
    syncRespond(400, ['error' => 'No image received. Images can be up to 10 MB.']);
}
if ($file['error'] === UPLOAD_ERR_INI_SIZE || $file['error'] === UPLOAD_ERR_FORM_SIZE) {
    syncRespond(413, ['error' => 'That image is too big for the server.']);
}
if ($file['error'] !== UPLOAD_ERR_OK || !is_uploaded_file($file['tmp_name'])) {
    syncRespond(400, ['error' => 'The upload did not complete. Please try again.']);
}
$bytes = (int) filesize($file['tmp_name']);
if ($bytes <= 0 || $bytes > UPLOAD_MAX_BYTES) {
    syncRespond(413, ['error' => 'Images can be up to 10 MB.']);
}

// Check the content, not the name or the type the browser claims.
$info = @getimagesize($file['tmp_name']);
$mime = $info['mime'] ?? '';
if (function_exists('finfo_open')) {
    $f = finfo_open(FILEINFO_MIME_TYPE);
    $sniffed = finfo_file($f, $file['tmp_name']);
    finfo_close($f);
    if ($sniffed !== $mime) {
        $mime = '';
    }
}
if (!isset(UPLOAD_TYPES[$mime])) {
    syncRespond(415, ['error' => 'Only JPEG, PNG, GIF and WebP images can be uploaded.']);
}

$stmt = $db->prepare("SELECT COALESCE(SUM(bytes), 0) FROM uploads WHERE user_id = :u");
$stmt->execute([':u' => $user['id']]);
if ((int) $stmt->fetchColumn() + $bytes > UPLOAD_QUOTA_BYTES) {
    syncRespond(413, ['error' => 'You have used your 500 MB of image space.']);
}

$name = bin2hex(random_bytes(16)) . '.' . UPLOAD_TYPES[$mime];
$dest = uploadDir() . '/' . $name;
if (!move_uploaded_file($file['tmp_name'], $dest)) {
    syncRespond(500, ['error' => 'Could not save the image.']);
}
@chmod($dest, 0644);
$stmt = $db->prepare("INSERT INTO uploads (name, user_id, mime, bytes) VALUES (:n, :u, :m, :b)");
$stmt->execute([':n' => $name, ':u' => $user['id'], ':m' => $mime, ':b' => $bytes]);

syncRespond(200, ['url' => '/upload.php?f=' . $name, 'bytes' => $bytes]);
