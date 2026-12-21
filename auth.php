<?php
header('Content-Type: application/json');
require_once __DIR__ . '/db.php';

define('ADMIN_EMAIL', draggleConfig('ADMIN_EMAIL'));

$db = getDb();
if (!draggleSchemaChecked('auth-v2')) {
    ensureUsersTable($db);
    ensureSessionsTable($db);
    ensureUsersColumns($db);
    ensureLoginAttemptsTable($db);
    draggleMarkSchemaChecked('auth-v2');
}

$method = $_SERVER['REQUEST_METHOD'] ?? 'GET';

if ($method !== 'POST') {
    respond(405, ['error' => 'Method not allowed']);
}

$payload = readJsonBody();
$action = $_GET['action'] ?? ($payload['action'] ?? '');
$email = trim($payload['email'] ?? '');
$password = $payload['password'] ?? '';

if (!$action) {
    respond(400, ['error' => 'Missing action']);
}

switch ($action) {
    case 'register':
        if (!filter_var($email, FILTER_VALIDATE_EMAIL)) {
            respond(400, ['error' => 'Invalid email']);
        }
        if (strlen($password) < 6) {
            respond(400, ['error' => 'Password must be at least 6 characters']);
        }
        // check existing
        $stmt = $db->prepare("SELECT id FROM users WHERE email = :email LIMIT 1");
        $stmt->execute([':email' => $email]);
        if ($stmt->fetch()) {
            respond(409, ['error' => 'User already exists']);
        }
        $userId = generateUuid();
        $hash = password_hash($password, PASSWORD_DEFAULT);
        $db->prepare("INSERT INTO users (id, email, password_hash, created_at, last_login_at) VALUES (:id, :email, :hash, NOW(), NOW())")
            ->execute([':id' => $userId, ':email' => $email, ':hash' => $hash]);
        $token = createSession($db, $userId);
        respond(200, ['token' => $token, 'email' => $email, 'userId' => $userId, 'lastBoardId' => null]);
        break;
    case 'login':
        if (tooManyLoginFailures($db, $email)) {
            respond(429, ['error' => 'Too many failed attempts. Try again in 15 minutes.']);
        }
        $stmt = $db->prepare("SELECT id, password_hash FROM users WHERE email = :email LIMIT 1");
        $stmt->execute([':email' => $email]);
        $user = $stmt->fetch();
        if (!$user || !password_verify($password, $user['password_hash'])) {
            recordLoginFailure($db, $email);
            respond(401, ['error' => 'Invalid credentials']);
        }
        clearLoginFailures($db, $email);
        $db->prepare("UPDATE users SET last_login_at = NOW() WHERE id = :id")
            ->execute([':id' => $user['id']]);
        $token = createSession($db, $user['id']);
        $lastBoardId = getUserLastBoardId($db, $user['id']);
        respond(200, ['token' => $token, 'email' => $email, 'userId' => $user['id'], 'lastBoardId' => $lastBoardId]);
        break;
    case 'logout':
        $token = getBearerToken();
        if ($token) {
            $db->prepare("DELETE FROM sessions WHERE token = :token")->execute([':token' => $token]);
        }
        respond(200, ['loggedOut' => true]);
        break;
    case 'me':
        $token = getBearerToken();
        if (!$token) {
            respond(401, ['error' => 'Missing token']);
        }
        $user = getUserByToken($db, $token);
        if (!$user) {
            respond(401, ['error' => 'Invalid or expired session']);
        }
        respond(200, [
            'email' => $user['email'],
            'userId' => $user['id'],
            'lastBoardId' => $user['last_board_id'] ?? null
        ]);
        break;
    case 'verify_password':
        $user = requireAuth($db);
        $pass = (string) ($payload['password'] ?? '');
        if ($pass === '') {
            respond(400, ['error' => 'Missing password']);
        }
        $stmt = $db->prepare("SELECT password_hash FROM users WHERE id = :id LIMIT 1");
        $stmt->execute([':id' => $user['id']]);
        $row = $stmt->fetch();
        if (!$row || !password_verify($pass, $row['password_hash'])) {
            respond(401, ['error' => 'Invalid password']);
        }
        respond(200, ['verified' => true]);
        break;
    case 'admin_list_users':
        $admin = requireAdmin($db);
        ensureBoardsTable($db);
        ensureBoardsColumns($db);
        ensureTemplatesTable($db);
        ensureArchiveTable($db, 'panel_archives');
        ensureArchiveColumns($db, 'panel_archives');
        $stmt = $db->prepare("SELECT u.id, u.email, u.created_at, u.last_board_id,
            (SELECT COUNT(*) FROM boards_app b WHERE b.user_id = u.id) AS board_count,
            (SELECT COUNT(*) FROM panel_templates t WHERE t.user_id = u.id) AS template_count,
            (SELECT COUNT(*) FROM panel_archives a WHERE a.user_id = u.id) AS archive_count,
            u.last_login_at
            FROM users u ORDER BY u.created_at DESC LIMIT 500");
        $stmt->execute();
        $rows = $stmt->fetchAll(PDO::FETCH_ASSOC);
        foreach ($rows as &$row) {
            $row['is_admin'] = isAdminEmail($row['email']);
        }
        respond(200, ['users' => $rows]);
        break;
    case 'admin_reset_password':
        $admin = requireAdmin($db);
        $targetId = sanitizeUserId($payload['userId'] ?? '');
        if (!$targetId) {
            respond(400, ['error' => 'Missing user id']);
        }
        $newPassword = trim((string) ($payload['password'] ?? ''));
        if ($newPassword === '') {
            $newPassword = generateAdminPassword();
        }
        if (strlen($newPassword) < 6) {
            respond(400, ['error' => 'Password must be at least 6 characters']);
        }
        $hash = password_hash($newPassword, PASSWORD_DEFAULT);
        $stmt = $db->prepare("UPDATE users SET password_hash = :hash WHERE id = :id");
        $stmt->execute([':hash' => $hash, ':id' => $targetId]);
        if ($stmt->rowCount() === 0) {
            respond(404, ['error' => 'User not found']);
        }
        $db->prepare("DELETE FROM sessions WHERE user_id = :uid")->execute([':uid' => $targetId]);
        respond(200, ['userId' => $targetId, 'password' => $newPassword]);
        break;
    case 'admin_delete_user':
        $admin = requireAdmin($db);
        $targetId = sanitizeUserId($payload['userId'] ?? '');
        if (!$targetId) {
            respond(400, ['error' => 'Missing user id']);
        }
        ensureBoardsTable($db);
        ensureBoardsColumns($db);
        ensureTemplatesTable($db);
        ensureLocksTable($db);
        $db->beginTransaction();
        try {
            $boardsStmt = $db->prepare("SELECT id FROM boards_app WHERE user_id = :uid");
            $boardsStmt->execute([':uid' => $targetId]);
            $boardIds = $boardsStmt->fetchAll(PDO::FETCH_COLUMN);

            $boardsDelete = $db->prepare("DELETE FROM boards_app WHERE user_id = :uid");
            $boardsDelete->execute([':uid' => $targetId]);
            $boardsDeleted = $boardsDelete->rowCount();

            $templatesDelete = $db->prepare("DELETE FROM panel_templates WHERE user_id = :uid");
            $templatesDelete->execute([':uid' => $targetId]);
            $templatesDeleted = $templatesDelete->rowCount();

            $locksDeleted = 0;
            $locksDelete = $db->prepare("DELETE FROM board_locks WHERE user_id = :uid");
            $locksDelete->execute([':uid' => $targetId]);
            $locksDeleted += $locksDelete->rowCount();

            if (!empty($boardIds)) {
                $placeholders = implode(',', array_fill(0, count($boardIds), '?'));
                $stmt = $db->prepare("DELETE FROM board_locks WHERE board_id IN ({$placeholders})");
                $stmt->execute($boardIds);
                $locksDeleted += $stmt->rowCount();
            }

            $sessionsDelete = $db->prepare("DELETE FROM sessions WHERE user_id = :uid");
            $sessionsDelete->execute([':uid' => $targetId]);
            $sessionsDeleted = $sessionsDelete->rowCount();

            $userDelete = $db->prepare("DELETE FROM users WHERE id = :id");
            $userDelete->execute([':id' => $targetId]);
            if ($userDelete->rowCount() === 0) {
                $db->rollBack();
                respond(404, ['error' => 'User not found']);
            }

            $db->commit();
            respond(200, [
                'deleted' => true,
                'userId' => $targetId,
                'counts' => [
                    'boards' => $boardsDeleted,
                    'templates' => $templatesDeleted,
                    'locks' => $locksDeleted,
                    'sessions' => $sessionsDeleted
                ]
            ]);
        } catch (Exception $e) {
            $db->rollBack();
            respond(500, ['error' => 'Failed to delete user', 'detail' => $e->getMessage()]);
        }
        break;
    default:
        respond(400, ['error' => 'Unknown action']);
}

function readJsonBody() {
    $raw = file_get_contents('php://input');
    $data = json_decode($raw, true);
    return is_array($data) ? $data : [];
}

function getAuthorizationHeader() {
    if (isset($_SERVER['Authorization'])) {
        return trim($_SERVER["Authorization"]);
    }
    if (isset($_SERVER['HTTP_AUTHORIZATION'])) {
        return trim($_SERVER["HTTP_AUTHORIZATION"]);
    }
    if (isset($_SERVER['HTTP_X_AUTH_TOKEN'])) {
        return 'Bearer ' . trim($_SERVER['HTTP_X_AUTH_TOKEN']);
    }
    return null;
}

function getBearerToken() {
    $header = getAuthorizationHeader();
    if ($header && preg_match('/Bearer\\s(\\S+)/', $header, $matches)) {
        return $matches[1];
    }
    return null;
}

function requireAuth(PDO $db) {
    $token = getBearerToken();
    if (!$token) {
        respond(401, ['error' => 'Missing token']);
    }
    $user = getUserByToken($db, $token);
    if (!$user) {
        respond(401, ['error' => 'Invalid or expired session']);
    }
    return $user;
}

function requireAdmin(PDO $db) {
    $token = getBearerToken();
    if (!$token) {
        respond(401, ['error' => 'Missing token']);
    }
    $user = getUserByToken($db, $token);
    if (!$user) {
        respond(401, ['error' => 'Invalid or expired session']);
    }
    if (!isAdminEmail($user['email'])) {
        respond(403, ['error' => 'Admin access required']);
    }
    return $user;
}

function isAdminEmail($email) {
    return ADMIN_EMAIL !== '' && strtolower((string) $email) === strtolower(ADMIN_EMAIL);
}

function sanitizeUserId($value) {
    $clean = trim((string) $value);
    if ($clean === '') return null;
    if (!preg_match('/^[a-zA-Z0-9-]{8,64}$/', $clean)) {
        return null;
    }
    return $clean;
}

function generateAdminPassword() {
    $raw = bin2hex(random_bytes(6));
    return substr($raw, 0, 12);
}

function createSession(PDO $db, $userId) {
    $token = bin2hex(random_bytes(32));
    $db->prepare("INSERT INTO sessions (token, user_id, created_at, expires_at) VALUES (:token, :uid, NOW(), DATE_ADD(NOW(), INTERVAL 30 DAY))")
        ->execute([':token' => $token, ':uid' => $userId]);
    return $token;
}

function ensureUsersTable(PDO $db) {
    $db->exec("CREATE TABLE IF NOT EXISTS users (
        id CHAR(36) NOT NULL PRIMARY KEY,
        email VARCHAR(255) NOT NULL UNIQUE,
        password_hash VARCHAR(255) NOT NULL,
        last_board_id CHAR(36) NULL,
        last_login_at TIMESTAMP NULL DEFAULT NULL,
        created_at TIMESTAMP NULL DEFAULT CURRENT_TIMESTAMP
    ) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci");
}

function ensureBoardsTable(PDO $db) {
    $db->exec("CREATE TABLE IF NOT EXISTS boards_app (
        id CHAR(36) NOT NULL PRIMARY KEY,
        title TEXT,
        background VARCHAR(255),
        opacity DECIMAL(3,2),
        font_size INT,
        show_title TINYINT(1),
        user_id CHAR(36) NULL,
        is_public TINYINT(1) NOT NULL DEFAULT 0,
        is_default TINYINT(1) NOT NULL DEFAULT 0,
        data LONGTEXT NOT NULL,
        created_at TIMESTAMP NULL DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
    ) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci");
}

function ensureBoardsColumns(PDO $db) {
    if (!columnExists($db, 'boards_app', 'user_id')) {
        $db->exec("ALTER TABLE boards_app ADD COLUMN user_id CHAR(36) NULL");
    }
    if (!columnExists($db, 'boards_app', 'is_public')) {
        $db->exec("ALTER TABLE boards_app ADD COLUMN is_public TINYINT(1) NOT NULL DEFAULT 0");
    }
    if (!columnExists($db, 'boards_app', 'is_default')) {
        $db->exec("ALTER TABLE boards_app ADD COLUMN is_default TINYINT(1) NOT NULL DEFAULT 0");
    }
    if (!columnExists($db, 'boards_app', 'updated_at')) {
        $db->exec("ALTER TABLE boards_app ADD COLUMN updated_at TIMESTAMP NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP");
    }
}

function ensureTemplatesTable(PDO $db) {
    $db->exec("CREATE TABLE IF NOT EXISTS panel_templates (
        id CHAR(36) NOT NULL PRIMARY KEY,
        user_id CHAR(36) NOT NULL,
        name VARCHAR(255) NOT NULL,
        type VARCHAR(50) NOT NULL,
        data LONGTEXT NOT NULL,
        created_at TIMESTAMP NULL DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
    ) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci");
}

function ensureArchiveTable(PDO $db, $table) {
    $db->exec("CREATE TABLE IF NOT EXISTS {$table} (
        id CHAR(36) NOT NULL PRIMARY KEY,
        user_id CHAR(36) NOT NULL,
        board_id CHAR(36) NULL,
        board_title VARCHAR(255) NULL,
        panel_id VARCHAR(190) NULL,
        panel_title VARCHAR(255) NULL,
        panel_type VARCHAR(50) NULL,
        search_text TEXT NULL,
        data LONGTEXT NOT NULL,
        archived_at TIMESTAMP NULL DEFAULT CURRENT_TIMESTAMP
    ) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci");
}

function ensureArchiveColumns(PDO $db, $table) {
    if (!columnExists($db, $table, 'user_id')) {
        $db->exec("ALTER TABLE {$table} ADD COLUMN user_id CHAR(36) NOT NULL");
    }
    if (!columnExists($db, $table, 'board_id')) {
        $db->exec("ALTER TABLE {$table} ADD COLUMN board_id CHAR(36) NULL");
    }
    if (!columnExists($db, $table, 'board_title')) {
        $db->exec("ALTER TABLE {$table} ADD COLUMN board_title VARCHAR(255) NULL");
    }
    if (!columnExists($db, $table, 'panel_id')) {
        $db->exec("ALTER TABLE {$table} ADD COLUMN panel_id VARCHAR(190) NULL");
    }
    if (!columnExists($db, $table, 'panel_title')) {
        $db->exec("ALTER TABLE {$table} ADD COLUMN panel_title VARCHAR(255) NULL");
    }
    if (!columnExists($db, $table, 'panel_type')) {
        $db->exec("ALTER TABLE {$table} ADD COLUMN panel_type VARCHAR(50) NULL");
    }
    if (!columnExists($db, $table, 'search_text')) {
        $db->exec("ALTER TABLE {$table} ADD COLUMN search_text TEXT NULL");
    }
    if (!columnExists($db, $table, 'data')) {
        $db->exec("ALTER TABLE {$table} ADD COLUMN data LONGTEXT NOT NULL");
    }
    if (!columnExists($db, $table, 'archived_at')) {
        $db->exec("ALTER TABLE {$table} ADD COLUMN archived_at TIMESTAMP NULL DEFAULT CURRENT_TIMESTAMP");
    }
    ensureIndex($db, $table, 'idx_archive_user', "CREATE INDEX idx_archive_user ON {$table}(user_id)");
    ensureIndex($db, $table, 'idx_archive_board', "CREATE INDEX idx_archive_board ON {$table}(board_id)");
    ensureIndex($db, $table, 'idx_archive_archived', "CREATE INDEX idx_archive_archived ON {$table}(archived_at)");
}

function ensureLocksTable(PDO $db) {
    $db->exec("CREATE TABLE IF NOT EXISTS board_locks (
        board_id CHAR(36) NOT NULL,
        panel_id VARCHAR(190) NOT NULL,
        user_id CHAR(36) NOT NULL,
        locked_at TIMESTAMP NULL DEFAULT CURRENT_TIMESTAMP,
        expires_at TIMESTAMP NULL,
        PRIMARY KEY (board_id, panel_id)
    ) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci");
}

function ensureUsersColumns(PDO $db) {
    if (!columnExists($db, 'users', 'last_board_id')) {
        $db->exec("ALTER TABLE users ADD COLUMN last_board_id CHAR(36) NULL");
    }
    if (!columnExists($db, 'users', 'last_login_at')) {
        $db->exec("ALTER TABLE users ADD COLUMN last_login_at TIMESTAMP NULL DEFAULT NULL");
    }
}

function ensureSessionsTable(PDO $db) {
    $db->exec("CREATE TABLE IF NOT EXISTS sessions (
        token CHAR(64) NOT NULL PRIMARY KEY,
        user_id CHAR(36) NOT NULL,
        created_at TIMESTAMP NULL DEFAULT CURRENT_TIMESTAMP,
        expires_at TIMESTAMP NULL
    ) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci");
    ensureIndex($db, 'sessions', 'idx_sessions_user', 'CREATE INDEX idx_sessions_user ON sessions(user_id)');
}

function columnExists(PDO $db, $table, $column) {
    $sql = "SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = :table AND COLUMN_NAME = :column LIMIT 1";
    $stmt = $db->prepare($sql);
    $stmt->execute([':table' => $table, ':column' => $column]);
    return (bool)$stmt->fetchColumn();
}

function ensureIndex(PDO $db, $table, $index, $sql) {
    $stmt = $db->prepare("SELECT COUNT(*) FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = :table AND INDEX_NAME = :idx LIMIT 1");
    $stmt->execute([':table' => $table, ':idx' => $index]);
    if ((int)$stmt->fetchColumn() === 0) {
        $db->exec($sql);
    }
}

function getUserByToken(PDO $db, $token) {
    $stmt = $db->prepare("SELECT u.id, u.email, u.last_board_id FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token = :token AND (s.expires_at IS NULL OR s.expires_at > NOW()) LIMIT 1");
    $stmt->execute([':token' => $token]);
    return $stmt->fetch();
}

function getUserLastBoardId(PDO $db, $userId) {
    $stmt = $db->prepare("SELECT last_board_id FROM users WHERE id = :id LIMIT 1");
    $stmt->execute([':id' => $userId]);
    $row = $stmt->fetch();
    return $row ? $row['last_board_id'] : null;
}


function generateUuid() {
    $data = random_bytes(16);
    $data[6] = chr((ord($data[6]) & 0x0f) | 0x40);
    $data[8] = chr((ord($data[8]) & 0x3f) | 0x80);
    return vsprintf('%s%s-%s-%s-%s-%s%s%s', str_split(bin2hex($data), 4));
}

function respond($status, array $payload) {
    http_response_code($status);
    echo json_encode($payload);
    exit;
}

// Login rate limiting: at most 8 failed attempts per email, and 30 per IP
// address, in any 15 minute window.
function ensureLoginAttemptsTable(PDO $db) {
    $db->exec("CREATE TABLE IF NOT EXISTS login_attempts (
        id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
        email VARCHAR(190) NOT NULL,
        ip VARCHAR(64) NOT NULL,
        attempted_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
        INDEX idx_login_email (email, attempted_at),
        INDEX idx_login_ip (ip, attempted_at)
    ) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci");
}

function clientIp() {
    return substr((string) ($_SERVER['REMOTE_ADDR'] ?? ''), 0, 64);
}

function tooManyLoginFailures(PDO $db, $email) {
    $db->exec("DELETE FROM login_attempts WHERE attempted_at < NOW() - INTERVAL 1 DAY");
    $stmt = $db->prepare("SELECT
        SUM(email = :email) AS by_email,
        SUM(ip = :ip) AS by_ip
        FROM login_attempts WHERE attempted_at > NOW() - INTERVAL 15 MINUTE");
    $stmt->execute([':email' => strtolower(substr($email, 0, 190)), ':ip' => clientIp()]);
    $row = $stmt->fetch();
    return ((int) ($row['by_email'] ?? 0)) >= 8 || ((int) ($row['by_ip'] ?? 0)) >= 30;
}

function recordLoginFailure(PDO $db, $email) {
    $db->prepare("INSERT INTO login_attempts (email, ip) VALUES (:email, :ip)")
        ->execute([':email' => strtolower(substr($email, 0, 190)), ':ip' => clientIp()]);
}

function clearLoginFailures(PDO $db, $email) {
    $db->prepare("DELETE FROM login_attempts WHERE email = :email")
        ->execute([':email' => strtolower(substr($email, 0, 190))]);
}
