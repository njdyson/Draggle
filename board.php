<?php
header('Content-Type: application/json');
require_once __DIR__ . '/db.php';
require_once __DIR__ . '/sync_lib.php';

$method = $_SERVER['REQUEST_METHOD'] ?? 'GET';
$db = getDb();
// Use a dedicated table name to avoid clashing with any legacy schema
$table = 'boards_app';
$templatesTable = 'panel_templates';
$archiveTable = 'panel_archives';

if (!draggleSchemaChecked('board-v2')) {
    ensureUsersTable($db);
    ensureUsersColumns($db);
    ensureSessionsTable($db);
    ensureBoardsTable($db, $table);
    ensureBoardsColumns($db, $table);
    ensureLocksTable($db);
    ensureTemplatesTable($db, $templatesTable);
    ensureTemplatesColumns($db, $templatesTable);
    ensureArchiveTable($db, $archiveTable);
    ensureArchiveColumns($db, $archiveTable);
    ensureSharesTable($db);
    ensureSyncSchema($db);
    draggleMarkSchemaChecked('board-v2');
}

// Handle lightweight lock API before board CRUD
$action = $_GET['action'] ?? '';
if (in_array($action, ['lock', 'unlock', 'locks'], true)) {
    handleLockAction($action, $method, $db, $table);
    exit;
}
if ($action === 'shares') {
    handleSharesAction($method, $db, $table);
    exit;
}
if ($action === 'templates') {
    handleTemplatesAction($method, $db, $templatesTable);
    exit;
}
if ($action === 'archive') {
    handleArchiveAction($method, $db, $archiveTable, $table);
    exit;
}

function columnExists(PDO $db, $table, $column)
{
    $sql = "SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = :table AND COLUMN_NAME = :column LIMIT 1";
    $stmt = $db->prepare($sql);
    $stmt->execute([':table' => $table, ':column' => $column]);
    return (bool) $stmt->fetchColumn();
}

function sanitizeBoardId($value, $allowEmpty = false)
{
    $clean = trim((string) $value);
    if ($clean === '') {
        return $allowEmpty ? '' : null;
    }
    // Accept UUIDs or short alphanumeric ids up to 64 chars
    if (!preg_match('/^[a-zA-Z0-9-]{8,64}$/', $clean)) {
        return null;
    }
    return $clean;
}

function sanitizePanelId($value)
{
    $clean = trim((string) $value);
    if ($clean === '')
        return '';
    return substr($clean, 0, 180);
}

function sanitizeSessionId($value)
{
    $clean = trim((string) $value);
    if ($clean === '') {
        return '';
    }
    $clean = preg_replace('/[^a-zA-Z0-9_-]/', '', $clean);
    return substr($clean, 0, 128);
}

function clampNumber($value, $min, $max)
{
    if ($value === null || $value === '')
        return null;
    if (!is_numeric($value))
        return null;
    return max($min, min($max, (float) $value));
}

function sanitizeString($value, $maxLength = 255)
{
    if ($value === null)
        return null;
    $str = trim((string) $value);
    if ($str === '')
        return '';
    if (function_exists('mb_substr')) {
        return mb_substr($str, 0, $maxLength);
    }
    return substr($str, 0, $maxLength);
}

function sanitizeBackground($value)
{
    if (!$value)
        return null;
    return basename((string) $value);
}

function normalizeEmail($value)
{
    $email = strtolower(trim((string) $value));
    if ($email === '') {
        return '';
    }
    if (!filter_var($email, FILTER_VALIDATE_EMAIL)) {
        return '';
    }
    return $email;
}

function normalizeWhitespace($value)
{
    $text = trim((string) $value);
    if ($text === '') {
        return '';
    }
    $text = preg_replace('/\s+/u', ' ', $text);
    return trim($text);
}

function extractPlainText($value)
{
    if ($value === null) return '';
    if (is_string($value) || is_numeric($value)) {
        $text = (string) $value;
    } else {
        return '';
    }
    $text = strip_tags($text);
    $text = html_entity_decode($text, ENT_QUOTES | ENT_HTML5, 'UTF-8');
    $text = str_replace("\xC2\xA0", ' ', $text);
    return normalizeWhitespace($text);
}

function appendText(&$parts, $value)
{
    $text = extractPlainText($value);
    if ($text !== '') {
        $parts[] = $text;
    }
}

// Text of a note saved by the new app's editor (a tree of nodes with "text").
function extractDocText($node)
{
    if (!is_array($node)) return '';
    $out = isset($node['text']) && is_string($node['text']) ? $node['text'] : '';
    if (is_array($node['content'] ?? null)) {
        foreach ($node['content'] as $child) {
            $t = extractDocText($child);
            if ($t !== '') $out .= ($out === '' ? '' : ' ') . $t;
        }
    }
    return $out;
}

function extractBoardSearchText(array $payload)
{
    $parts = [];
    if (!empty($payload['boardTitle'])) {
        $parts[] = extractPlainText($payload['boardTitle']);
    }
    $items = $payload['items'] ?? [];
    if (!is_array($items)) {
        return '';
    }
    foreach ($items as $item) {
        if (!is_array($item)) continue;
        appendText($parts, $item['title'] ?? '');
        $type = $item['type'] ?? '';
        if ($type === 'note') {
            appendText($parts, $item['content'] ?? '');
            if (is_array($item['doc'] ?? null)) {
                appendText($parts, extractDocText($item['doc']));
            }
        } elseif ($type === 'table') {
            appendText($parts, $item['content'] ?? '');
            foreach (['columns', 'rows'] as $key) {
                if (is_array($item[$key] ?? null)) {
                    array_walk_recursive($item[$key], function ($v, $k) use (&$parts) {
                        if (is_string($v) && $k !== 'id') appendText($parts, $v);
                    });
                }
            }
        } elseif ($type === 'checklist' || $type === 'list') {
            $todos = $item['todos'] ?? [];
            if (is_array($todos)) {
                foreach ($todos as $todo) {
                    if (!is_array($todo)) continue;
                    appendText($parts, $todo['text'] ?? '');
                    appendText($parts, $todo['description'] ?? '');
                    appendText($parts, $todo['time'] ?? '');
                    $subs = $todo['subtasks'] ?? [];
                    if (is_array($subs)) {
                        foreach ($subs as $sub) {
                            if (!is_array($sub)) continue;
                            appendText($parts, $sub['text'] ?? '');
                            appendText($parts, $sub['description'] ?? '');
                        }
                    } else {
                        appendText($parts, $subs);
                    }
                }
            }
        } elseif ($type === 'process') {
            $steps = $item['steps'] ?? [];
            if (is_array($steps)) {
                foreach ($steps as $step) {
                    if (!is_array($step)) continue;
                    appendText($parts, $step['text'] ?? '');
                    appendText($parts, $step['description'] ?? '');
                    appendText($parts, $step['time'] ?? '');
                }
            }
        } elseif ($type === 'qna') {
            $qaItems = $item['qa'] ?? [];
            if (is_array($qaItems)) {
                foreach ($qaItems as $entry) {
                    if (!is_array($entry)) continue;
                    appendText($parts, $entry['question'] ?? '');
                    appendText($parts, $entry['answer'] ?? '');
                }
            }
        } elseif ($type === 'links') {
            $links = $item['links'] ?? [];
            if (is_array($links)) {
                foreach ($links as $link) {
                    if (!is_array($link)) continue;
                    appendText($parts, $link['title'] ?? '');
                    appendText($parts, $link['url'] ?? '');
                }
            }
        } elseif ($type === 'shelf') {
            $entries = $item['items'] ?? ($item['notes'] ?? []);
            if (is_array($entries)) {
                foreach ($entries as $entry) {
                    if (!is_array($entry)) continue;
                    appendText($parts, $entry['title'] ?? '');
                    if (!empty($entry['note']) && is_array($entry['note'])) {
                        appendText($parts, $entry['note']['title'] ?? '');
                        appendText($parts, $entry['note']['content'] ?? '');
                    }
                    if (!empty($entry['process']) && is_array($entry['process'])) {
                        appendText($parts, $entry['process']['title'] ?? '');
                        $steps = $entry['process']['steps'] ?? [];
                        if (is_array($steps)) {
                            foreach ($steps as $step) {
                                if (!is_array($step)) continue;
                                appendText($parts, $step['text'] ?? '');
                                appendText($parts, $step['description'] ?? '');
                                appendText($parts, $step['time'] ?? '');
                            }
                        }
                    }
                    if (!empty($entry['panel']) && is_array($entry['panel'])) {
                        appendText($parts, $entry['panel']['title'] ?? '');
                        appendText($parts, $entry['panel']['html'] ?? '');
                    }
                }
            }
        }
    }
    $text = normalizeWhitespace(implode(' ', $parts));
    if (function_exists('mb_substr')) {
        return mb_substr($text, 0, 8000);
    }
    return substr($text, 0, 8000);
}

function extractPanelSearchText(array $panel)
{
    return extractBoardSearchText(['items' => [$panel]]);
}

switch ($method) {
    case 'GET':
        if (!empty($_GET['list'])) {
            try {
                $user = requireAuth($db);
                $hasUpdatedAt = columnExists($db, $table, 'updated_at');
                $selectUpdated = $hasUpdatedAt ? 'b.updated_at' : 'b.created_at AS updated_at';
                $orderBy = $hasUpdatedAt ? 'b.updated_at' : 'b.created_at';
                $include = $_GET['include'] ?? '';
                $includeContent = ($include === 'content');
                $selectData = $includeContent ? ', b.data' : '';
                $stmt = $db->prepare("SELECT b.id, b.title, {$selectUpdated}, b.is_public, b.is_default{$selectData},
                    CASE WHEN b.user_id = :uid_owner THEN 1 ELSE 0 END AS is_owner,
                    CASE WHEN s.user_id IS NULL THEN 0 ELSE 1 END AS is_shared
                    FROM {$table} b
                    LEFT JOIN board_shares s ON s.board_id = b.id AND s.user_id = :uid_shared
                    WHERE b.user_id = :uid_list OR s.user_id IS NOT NULL
                    ORDER BY {$orderBy} DESC LIMIT 200");
                $stmt->execute([
                    ':uid_owner' => $user['id'],
                    ':uid_shared' => $user['id'],
                    ':uid_list' => $user['id']
                ]);
                $rows = $stmt->fetchAll(PDO::FETCH_ASSOC);
                if ($includeContent) {
                    foreach ($rows as &$row) {
                        $payload = json_decode($row['data'] ?? '', true);
                        if (!is_array($payload)) $payload = [];
                        $row['content'] = extractBoardSearchText($payload);
                        unset($row['data']);
                    }
                }
                respond(200, ['boards' => $rows]);
            } catch (Exception $e) {
                respond(500, ['error' => 'Failed to list boards', 'detail' => $e->getMessage()]);
            }
        }
        $id = sanitizeBoardId($_GET['id'] ?? '', false);
        if (!$id) {
            respond(400, ['error' => 'Invalid board id']);
        }
        $stmt = $db->prepare("SELECT data, user_id, is_public, is_default, updated_at FROM {$table} WHERE id = :id LIMIT 1");
        $stmt->execute([':id' => $id]);
        $row = $stmt->fetch();
        if (!$row) {
            respond(404, ['error' => 'Board not found']);
        }
        $user = getAuthenticatedUser($db);
        $isOwner = $user && $row['user_id'] && $user['id'] === $row['user_id'];
        $isShared = $user ? isBoardSharedWithUser($db, $id, $user['id']) : false;
        $isPublic = (int) ($row['is_public'] ?? 0) === 1;
        if (!$isPublic && !$isOwner && !$isShared) {
            respond(403, ['error' => 'Board is private']);
        }
        $payload = json_decode($row['data'], true);
        if (!is_array($payload)) {
            $payload = [];
        }
        $payload['revision'] = $row['updated_at'] ?? null;
        $payload['settings'] = $payload['settings'] ?? [];
        $payload['settings']['isPublic'] = $isPublic;
        $payload['settings']['isDefault'] = (int) ($row['is_default'] ?? 0) === 1;
        $payload['isOwner'] = $isOwner;
        $payload['isShared'] = $isShared;
        if ($user) {
            updateLastBoardId($db, $user['id'], $id);
        }
        respond(200, $payload ?: []);
        break;

    case 'POST':
        $user = requireAuth($db);
        if (($_GET['action'] ?? '') === 'move_panel') {
            handleMovePanel($db, $table, $user);
            // handleMovePanel will exit
        }
        $payload = readJsonBody();
        $id = !empty($payload['boardId']) ? sanitizeBoardId($payload['boardId']) : '';
        if ($id === null) {
            respond(400, ['error' => 'Invalid board id']);
        }
        if ($id !== '') {
            $existing = getBoardMeta($db, $table, $id);
            if ($existing) {
                respond(409, ['error' => 'Board already exists. Use update instead.']);
            }
        }
        $id = $id !== '' ? $id : generateUuid();
        $payload['boardId'] = $id;
        persistBoard($db, $table, $id, $payload, false, $user);
        updateLastBoardId($db, $user['id'], $id);
        respond(200, ['boardId' => $id, 'revision' => getBoardRevision($db, $table, $id)]);
        break;

    case 'PUT':
        $user = requireAuth($db);
        $id = sanitizeBoardId($_GET['id'] ?? '', false);
        if (!$id) {
            respond(400, ['error' => 'Invalid board id']);
        }
        $payload = readJsonBody();
        $payload['boardId'] = $id;
        ensureBoardEditorForWrite($db, $table, $id, $user);
        refuseIfUpgraded($db, $table, $id);
        persistBoard($db, $table, $id, $payload, true, $user);
        updateLastBoardId($db, $user['id'], $id);
        respond(200, ['boardId' => $id, 'revision' => getBoardRevision($db, $table, $id)]);
        break;
    case 'DELETE':
        $user = requireAuth($db);
        $id = sanitizeBoardId($_GET['id'] ?? '', false);
        if (!$id) {
            respond(400, ['error' => 'Invalid board id']);
        }
        ensureBoardOwnerForWrite($db, $table, $id, $user);
        $db->beginTransaction();
        try {
            $stmt = $db->prepare("DELETE FROM {$table} WHERE id = :id");
            $stmt->execute([':id' => $id]);
            if ($stmt->rowCount() === 0) {
                $db->rollBack();
                respond(404, ['error' => 'Board not found']);
            }
            $locks = $db->prepare("DELETE FROM board_locks WHERE board_id = :id");
            $locks->execute([':id' => $id]);
            $shares = $db->prepare("DELETE FROM board_shares WHERE board_id = :id");
            $shares->execute([':id' => $id]);
            $db->commit();
        } catch (Exception $e) {
            $db->rollBack();
            throw $e;
        }
        respond(200, ['deleted' => true, 'boardId' => $id]);
        break;

    default:
        respond(405, ['error' => 'Method not allowed']);
}

function readJsonBody()
{
    $raw = file_get_contents('php://input');
    $data = json_decode($raw, true);
    if (json_last_error() !== JSON_ERROR_NONE) {
        respond(400, ['error' => 'Invalid JSON payload']);
    }
    return is_array($data) ? $data : [];
}

// Boards upgraded for the new app (format 2) hold panel shapes this app
// cannot show, so a whole-board save from it would wipe them.
function refuseIfUpgraded(PDO $db, $table, $id)
{
    $stmt = $db->prepare("SELECT data FROM {$table} WHERE id = :id LIMIT 1");
    $stmt->execute([':id' => $id]);
    $data = json_decode((string) $stmt->fetchColumn(), true);
    if (is_array($data) && (int) ($data['settings']['format'] ?? 1) >= 2) {
        respond(409, ['error' => 'This board has been upgraded for the new version of Draggle. Open it at draggle.app/next/ to edit it.', 'upgraded' => true]);
    }
}

function persistBoard(PDO $db, $table, $id, array $payload, $isUpdate, $user)
{
    $title = sanitizeString($payload['boardTitle'] ?? '', 255);
    $settings = $payload['settings'] ?? [];
    $background = sanitizeBackground($settings['background'] ?? null);
    $opacity = clampNumber($settings['opacity'] ?? null, 0, 1);
    $fontSize = clampNumber($settings['fontSize'] ?? null, 8, 72);
    $showTitle = isset($settings['showTitle']) ? (int) $settings['showTitle'] : null;
    $isPublicRequested = isset($settings['isPublic']) ? (int) (bool) $settings['isPublic'] : 0;
    $payloadForStorage = $payload;
    unset($payloadForStorage['sessionId']);
    $json = json_encode($payloadForStorage);
    if ($json === false) {
        respond(400, ['error' => 'Invalid board data']);
    }
    $ownerId = $user['id'];
    $existingDefault = 0;
    $existingPublic = 0;

    // Preserve the existing owner when a different user edits a public board
    $ownerStmt = $db->prepare("SELECT user_id, is_default, is_public FROM {$table} WHERE id = :id LIMIT 1");
    $ownerStmt->execute([':id' => $id]);
    $ownerRow = $ownerStmt->fetch();
    if ($ownerRow && isset($ownerRow['user_id'])) {
        $ownerId = $ownerRow['user_id'];
        $existingDefault = (int) ($ownerRow['is_default'] ?? 0);
        $existingPublic = (int) ($ownerRow['is_public'] ?? 0);
    }

    $isDefaultRequested = !empty($settings['isDefault']);
    $canChangeAccess = ($ownerId === $user['id']) || !$ownerRow;
    $isPublic = $canChangeAccess ? $isPublicRequested : $existingPublic;
    $isDefault = ($isDefaultRequested && $ownerId === $user['id']) ? 1 : 0;
    if ($existingDefault && $ownerId !== $user['id']) {
        $isDefault = $existingDefault; // keep owner's default flag when non-owner edits
    }

    $params = [
        ':id' => $id,
        ':title' => $title,
        ':background' => $background,
        ':opacity' => $opacity,
        ':font_size' => $fontSize,
        ':show_title' => $showTitle,
        ':user_id' => $ownerId,
        ':is_public' => $isPublic,
        ':is_default' => $isDefault,
        ':data' => $json,
    ];

    $db->beginTransaction();
    try {
        if ($isUpdate) {
            $sql = "UPDATE {$table} SET title = :title, background = :background, opacity = :opacity, font_size = :font_size, show_title = :show_title, user_id = :user_id, is_public = :is_public, is_default = :is_default, data = :data, updated_at = NOW(), reset_rev = rev + 1, rev = rev + 1 WHERE id = :id";
            $stmt = $db->prepare($sql);
            $stmt->execute($params);
        } else {
            $sql = "INSERT INTO {$table} (id, title, background, opacity, font_size, show_title, user_id, is_public, is_default, data, created_at, updated_at, rev, reset_rev) VALUES (:id, :title, :background, :opacity, :font_size, :show_title, :user_id, :is_public, :is_default, :data, NOW(), NOW(), 1, 1)";
            $stmt = $db->prepare($sql);
            $stmt->execute($params);
        }

        // If this board is set as default, clear the flag from other boards for this owner
        if ($isDefault && $ownerId) {
            $clear = $db->prepare("UPDATE {$table} SET is_default = 0 WHERE user_id = :uid AND id <> :id");
            $clear->execute([':uid' => $ownerId, ':id' => $id]);
        }
        $db->commit();
    } catch (PDOException $e) {
        $db->rollBack();
        if ($e->getCode() === '23000') {
            respond(409, ['error' => 'Board already exists. Use update instead.']);
        }
        throw $e;
    }
}

function ensureBoardsTable(PDO $db, $table)
{
    $db->exec("CREATE TABLE IF NOT EXISTS {$table} (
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

function ensureBoardsColumns(PDO $db, $table)
{
    if (!columnExists($db, $table, 'user_id')) {
        $db->exec("ALTER TABLE {$table} ADD COLUMN user_id CHAR(36) NULL");
    }
    if (!columnExists($db, $table, 'is_public')) {
        $db->exec("ALTER TABLE {$table} ADD COLUMN is_public TINYINT(1) NOT NULL DEFAULT 0");
    }
    if (!columnExists($db, $table, 'is_default')) {
        $db->exec("ALTER TABLE {$table} ADD COLUMN is_default TINYINT(1) NOT NULL DEFAULT 0");
    }
    if (!columnExists($db, $table, 'updated_at')) {
        $db->exec("ALTER TABLE {$table} ADD COLUMN updated_at TIMESTAMP NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP");
    }
    ensureIndex($db, $table, 'idx_boards_user', "CREATE INDEX idx_boards_user ON {$table}(user_id)");
    ensureIndex($db, $table, 'idx_boards_updated', "CREATE INDEX idx_boards_updated ON {$table}(updated_at)");
}

function ensureLocksTable(PDO $db)
{
    $db->exec("CREATE TABLE IF NOT EXISTS board_locks (
        board_id CHAR(36) NOT NULL,
        panel_id VARCHAR(190) NOT NULL,
        user_id CHAR(36) NOT NULL,
        session_id VARCHAR(128) NULL,
        locked_at TIMESTAMP NULL DEFAULT CURRENT_TIMESTAMP,
        expires_at TIMESTAMP NULL,
        PRIMARY KEY (board_id, panel_id),
        INDEX idx_board_locks_user (user_id),
        INDEX idx_board_locks_exp (expires_at)
    ) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci");
    if (!columnExists($db, 'board_locks', 'session_id')) {
        $db->exec("ALTER TABLE board_locks ADD COLUMN session_id VARCHAR(128) NULL");
    }
}

function ensureSharesTable(PDO $db)
{
    $db->exec("CREATE TABLE IF NOT EXISTS board_shares (
        board_id CHAR(36) NOT NULL,
        user_id CHAR(36) NOT NULL,
        added_by CHAR(36) NULL,
        created_at TIMESTAMP NULL DEFAULT CURRENT_TIMESTAMP,
        PRIMARY KEY (board_id, user_id),
        INDEX idx_board_shares_user (user_id),
        INDEX idx_board_shares_board (board_id)
    ) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci");
}

function ensureTemplatesTable(PDO $db, $table)
{
    $db->exec("CREATE TABLE IF NOT EXISTS {$table} (
        id CHAR(36) NOT NULL PRIMARY KEY,
        user_id CHAR(36) NOT NULL,
        name VARCHAR(255) NOT NULL,
        type VARCHAR(50) NOT NULL,
        data LONGTEXT NOT NULL,
        created_at TIMESTAMP NULL DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
    ) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci");
}

function ensureTemplatesColumns(PDO $db, $table)
{
    if (!columnExists($db, $table, 'user_id')) {
        $db->exec("ALTER TABLE {$table} ADD COLUMN user_id CHAR(36) NOT NULL");
    }
    if (!columnExists($db, $table, 'name')) {
        $db->exec("ALTER TABLE {$table} ADD COLUMN name VARCHAR(255) NOT NULL");
    }
    if (!columnExists($db, $table, 'type')) {
        $db->exec("ALTER TABLE {$table} ADD COLUMN type VARCHAR(50) NOT NULL");
    }
    if (!columnExists($db, $table, 'data')) {
        $db->exec("ALTER TABLE {$table} ADD COLUMN data LONGTEXT NOT NULL");
    }
    if (!columnExists($db, $table, 'updated_at')) {
        $db->exec("ALTER TABLE {$table} ADD COLUMN updated_at TIMESTAMP NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP");
    }
    ensureIndex($db, $table, 'idx_templates_user', "CREATE INDEX idx_templates_user ON {$table}(user_id)");
    ensureIndex($db, $table, 'idx_templates_updated', "CREATE INDEX idx_templates_updated ON {$table}(updated_at)");
}

function ensureArchiveTable(PDO $db, $table)
{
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

function ensureArchiveColumns(PDO $db, $table)
{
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

function expireStaleLocks(PDO $db)
{
    $stmt = $db->prepare("DELETE FROM board_locks WHERE expires_at IS NOT NULL AND expires_at < NOW()");
    $stmt->execute();
}

function getBoardMeta(PDO $db, $table, $id)
{
    $stmt = $db->prepare("SELECT id, title, user_id, is_public, updated_at FROM {$table} WHERE id = :id LIMIT 1");
    $stmt->execute([':id' => $id]);
    return $stmt->fetch();
}

function assertBoardEditable(PDO $db, $boardRow, $user)
{
    if (!$boardRow || empty($boardRow['id'])) {
        respond(404, ['error' => 'Board not found']);
    }
    if (!canUserEditBoard($db, $boardRow, $user)) {
        respond(403, ['error' => 'Board access denied']);
    }
}

function handleLockAction($action, $method, PDO $db, $table)
{
    $user = requireAuth($db);

    if ($action === 'locks') {
        $boardId = sanitizeBoardId($_GET['boardId'] ?? '', false);
        if (!$boardId)
            respond(400, ['error' => 'Missing board id']);
        $boardRow = getBoardMeta($db, $table, $boardId);
        assertBoardEditable($db, $boardRow, $user);
        expireStaleLocks($db);
        $stmt = $db->prepare("SELECT l.board_id, l.panel_id, l.user_id, l.expires_at, u.email FROM board_locks l LEFT JOIN users u ON u.id = l.user_id WHERE l.board_id = :bid AND (l.expires_at IS NULL OR l.expires_at > NOW())");
        $stmt->execute([':bid' => $boardId]);
        $locks = [];
        foreach ($stmt->fetchAll() as $row) {
            $locks[] = [
                'panelId' => $row['panel_id'],
                'userId' => $row['user_id'],
                'userEmail' => $row['email'] ?? '',
                'expiresAt' => $row['expires_at'],
                'isMine' => $user && $row['user_id'] === $user['id']
            ];
        }
        respond(200, ['locks' => $locks]);
    }

    $payload = readJsonBody();
    $boardId = sanitizeBoardId($payload['boardId'] ?? '', false);
    $panelId = sanitizePanelId($payload['panelId'] ?? '');
    $sessionId = sanitizeSessionId($payload['sessionId'] ?? '');
    $isBoardLock = ($panelId === '__board__');
    if (!$boardId || !$panelId) {
        respond(400, ['error' => 'Missing board or panel id']);
    }
    $boardRow = getBoardMeta($db, $table, $boardId);
    assertBoardEditable($db, $boardRow, $user);

    if ($action === 'lock') {
        if ($method !== 'POST')
            respond(405, ['error' => 'Method not allowed']);
        expireStaleLocks($db);

        $steal = !empty($payload['steal']);
        $stmt = $db->prepare("SELECT l.panel_id, l.user_id, l.session_id, l.expires_at, u.email FROM board_locks l LEFT JOIN users u ON u.id = l.user_id WHERE l.board_id = :bid AND l.panel_id = :pid AND (l.expires_at IS NULL OR l.expires_at > NOW()) LIMIT 1");
        $stmt->execute([':bid' => $boardId, ':pid' => $panelId]);
        $existing = $stmt->fetch();
        if ($existing) {
            $existingSession = $existing['session_id'] ?? '';
            $lockedByOther = false;
            $sameUser = ($existing['user_id'] === $user['id']);
            if ($isBoardLock) {
                if (!$sameUser) {
                    // Different user — always blocked
                    $lockedByOther = true;
                } elseif ($existingSession !== '' && $existingSession !== $sessionId) {
                    // Same user, different session — allow only with explicit steal
                    $lockedByOther = !$steal;
                }
            } else {
                $lockedByOther = !$sameUser;
            }
            if ($lockedByOther) {
                respond(409, [
                    'locked' => false,
                    'panelId' => $panelId,
                    'boardId' => $boardId,
                    'sameUser' => $sameUser,
                    'lockedBy' => [
                        'id' => $existing['user_id'],
                        'email' => $existing['email'] ?? ''
                    ],
                    'expiresAt' => $existing['expires_at']
                ]);
            }
        }

        $ttlSeconds = $isBoardLock ? 180 : 45;
        $expiresAt = date('Y-m-d H:i:s', time() + $ttlSeconds);
        $sql = "INSERT INTO board_locks (board_id, panel_id, user_id, session_id, locked_at, expires_at)
                VALUES (:bid, :pid, :uid, :sid, NOW(), :exp)
                ON DUPLICATE KEY UPDATE user_id = VALUES(user_id), session_id = VALUES(session_id), locked_at = VALUES(locked_at), expires_at = VALUES(expires_at)";
        $insert = $db->prepare($sql);
        $insert->execute([
            ':bid' => $boardId,
            ':pid' => $panelId,
            ':uid' => $user['id'],
            ':sid' => $sessionId ?: null,
            ':exp' => $expiresAt
        ]);

        respond(200, [
            'locked' => true,
            'panelId' => $panelId,
            'boardId' => $boardId,
            'expiresAt' => $expiresAt
        ]);
    }

    if ($action === 'unlock') {
        if ($method !== 'POST')
            respond(405, ['error' => 'Method not allowed']);
        if ($isBoardLock && $sessionId !== '') {
            $delete = $db->prepare("DELETE FROM board_locks WHERE board_id = :bid AND panel_id = :pid AND user_id = :uid AND session_id = :sid");
            $delete->execute([
                ':bid' => $boardId,
                ':pid' => $panelId,
                ':uid' => $user['id'],
                ':sid' => $sessionId
            ]);
        } else {
            $delete = $db->prepare("DELETE FROM board_locks WHERE board_id = :bid AND panel_id = :pid AND user_id = :uid");
            $delete->execute([
                ':bid' => $boardId,
                ':pid' => $panelId,
                ':uid' => $user['id']
            ]);
        }
        respond(200, ['released' => true, 'panelId' => $panelId]);
    }

    respond(400, ['error' => 'Unknown lock action']);
}

function findUserByEmail(PDO $db, $email)
{
    $stmt = $db->prepare("SELECT id, email FROM users WHERE LOWER(email) = LOWER(:email) LIMIT 1");
    $stmt->execute([':email' => $email]);
    return $stmt->fetch(PDO::FETCH_ASSOC);
}

function handleSharesAction($method, PDO $db, $table)
{
    $user = requireAuth($db);

    if ($method === 'GET') {
        $boardId = sanitizeBoardId($_GET['boardId'] ?? '', false);
        if (!$boardId) {
            respond(400, ['error' => 'Missing board id']);
        }
        ensureBoardOwnerForWrite($db, $table, $boardId, $user);
        $stmt = $db->prepare("SELECT s.user_id, s.created_at, u.email FROM board_shares s JOIN users u ON u.id = s.user_id WHERE s.board_id = :bid ORDER BY u.email");
        $stmt->execute([':bid' => $boardId]);
        $shares = [];
        foreach ($stmt->fetchAll(PDO::FETCH_ASSOC) as $row) {
            $shares[] = [
                'userId' => $row['user_id'],
                'email' => $row['email'] ?? '',
                'sharedAt' => $row['created_at']
            ];
        }
        respond(200, ['shares' => $shares]);
    }

    $payload = readJsonBody();
    $boardId = sanitizeBoardId($payload['boardId'] ?? '', false);
    if (!$boardId) {
        respond(400, ['error' => 'Missing board id']);
    }
    ensureBoardOwnerForWrite($db, $table, $boardId, $user);

    if ($method === 'POST') {
        $email = normalizeEmail($payload['email'] ?? '');
        if ($email === '') {
            respond(400, ['error' => 'Invalid email address']);
        }
        if (strtolower($user['email']) === strtolower($email)) {
            respond(400, ['error' => 'You already own this board']);
        }
        $target = findUserByEmail($db, $email);
        if (!$target) {
            respond(404, ['error' => 'No account found for that email yet. Ask them to sign up first.']);
        }
        if ($target['id'] === $user['id']) {
            respond(400, ['error' => 'You already own this board']);
        }
        $stmt = $db->prepare("INSERT INTO board_shares (board_id, user_id, added_by, created_at)
            VALUES (:bid, :uid, :aid, NOW())
            ON DUPLICATE KEY UPDATE added_by = VALUES(added_by)");
        $stmt->execute([
            ':bid' => $boardId,
            ':uid' => $target['id'],
            ':aid' => $user['id']
        ]);
        respond(200, [
            'shared' => [
                'userId' => $target['id'],
                'email' => $target['email']
            ]
        ]);
    }

    if ($method === 'DELETE') {
        $targetId = sanitizeBoardId($payload['userId'] ?? '', true);
        if ($targetId === '' && !empty($payload['email'])) {
            $email = normalizeEmail($payload['email'] ?? '');
            if ($email !== '') {
                $target = findUserByEmail($db, $email);
                if ($target) {
                    $targetId = $target['id'];
                }
            }
        }
        if ($targetId === '' || $targetId === null) {
            respond(400, ['error' => 'Missing shared user']);
        }
        if ($targetId === $user['id']) {
            respond(400, ['error' => 'Owner cannot be removed']);
        }
        $delete = $db->prepare("DELETE FROM board_shares WHERE board_id = :bid AND user_id = :uid");
        $delete->execute([
            ':bid' => $boardId,
            ':uid' => $targetId
        ]);
        respond(200, ['removed' => true, 'userId' => $targetId]);
    }

    respond(405, ['error' => 'Method not allowed']);
}

function handleTemplatesAction($method, PDO $db, $table)
{
    $user = requireAuth($db);
    if ($method === 'GET') {
        $id = sanitizeBoardId($_GET['id'] ?? '', true);
        $include = $_GET['include'] ?? '';
        $includeData = ($include === 'data');
        if ($id) {
            $stmt = $db->prepare("SELECT id, name, type, data, updated_at FROM {$table} WHERE id = :id AND user_id = :uid LIMIT 1");
            $stmt->execute([':id' => $id, ':uid' => $user['id']]);
            $row = $stmt->fetch(PDO::FETCH_ASSOC);
            if (!$row) {
                respond(404, ['error' => 'Template not found']);
            }
            $template = json_decode($row['data'] ?? '', true);
            if (!is_array($template)) $template = [];
            respond(200, [
                'id' => $row['id'],
                'name' => $row['name'],
                'type' => $row['type'],
                'updated_at' => $row['updated_at'],
                'template' => $template
            ]);
        }
        $selectData = $includeData ? ', data' : '';
        $stmt = $db->prepare("SELECT id, name, type, updated_at{$selectData} FROM {$table} WHERE user_id = :uid ORDER BY updated_at DESC LIMIT 200");
        $stmt->execute([':uid' => $user['id']]);
        $rows = $stmt->fetchAll(PDO::FETCH_ASSOC);
        if ($includeData) {
            foreach ($rows as &$row) {
                $template = json_decode($row['data'] ?? '', true);
                if (!is_array($template)) $template = [];
                $row['template'] = $template;
                unset($row['data']);
            }
        }
        respond(200, ['templates' => $rows]);
    }

    if ($method === 'POST') {
        $payload = readJsonBody();
        $template = $payload['template'] ?? null;
        if (!$template || !is_array($template)) {
            respond(400, ['error' => 'Invalid template payload']);
        }
        $type = sanitizeString($template['type'] ?? '', 50);
        if ($type === 'shelf') {
            respond(400, ['error' => 'Shelf panels cannot be templated']);
        }
        $name = sanitizeString($payload['name'] ?? '', 255);
        if ($name === '') {
            $name = $type ? ucfirst($type) . ' Template' : 'Template';
        }
        $json = json_encode($template);
        if ($json === false) {
            respond(400, ['error' => 'Invalid template data']);
        }
        $id = generateUuid();
        $stmt = $db->prepare("INSERT INTO {$table} (id, user_id, name, type, data, created_at, updated_at) VALUES (:id, :uid, :name, :type, :data, NOW(), NOW())");
        $stmt->execute([
            ':id' => $id,
            ':uid' => $user['id'],
            ':name' => $name,
            ':type' => $type,
            ':data' => $json
        ]);
        respond(200, ['templateId' => $id]);
    }

    if ($method === 'DELETE') {
        $id = sanitizeBoardId($_GET['id'] ?? '', false);
        if (!$id) {
            respond(400, ['error' => 'Missing template id']);
        }
        $stmt = $db->prepare("DELETE FROM {$table} WHERE id = :id AND user_id = :uid");
        $stmt->execute([':id' => $id, ':uid' => $user['id']]);
        if ($stmt->rowCount() === 0) {
            respond(404, ['error' => 'Template not found']);
        }
        respond(200, ['deleted' => true, 'templateId' => $id]);
    }

    if ($method === 'PUT') {
        $id = sanitizeBoardId($_GET['id'] ?? '', false);
        if (!$id) {
            respond(400, ['error' => 'Missing template id']);
        }
        $payload = readJsonBody();
        $name = sanitizeString($payload['name'] ?? '', 255);
        if ($name === '') {
            respond(400, ['error' => 'Template name is required']);
        }
        $stmt = $db->prepare("UPDATE {$table} SET name = :name, updated_at = NOW() WHERE id = :id AND user_id = :uid");
        $stmt->execute([':name' => $name, ':id' => $id, ':uid' => $user['id']]);
        if ($stmt->rowCount() === 0) {
            respond(404, ['error' => 'Template not found']);
        }
        respond(200, ['updated' => true, 'templateId' => $id, 'name' => $name]);
    }

    respond(405, ['error' => 'Method not allowed']);
}

function handleArchiveAction($method, PDO $db, $archiveTable, $boardsTable)
{
    $user = requireAuth($db);

    if ($method === 'GET') {
        if (empty($_GET['list'])) {
            respond(400, ['error' => 'Missing archive list flag']);
        }
        try {
            $include = $_GET['include'] ?? '';
            $includeContent = ($include === 'content');
            $selectContent = $includeContent ? ', a.search_text' : '';
            $stmt = $db->prepare("SELECT a.id, a.panel_title, a.panel_type, a.board_id, a.board_title, a.archived_at{$selectContent}
                FROM {$archiveTable} a
                WHERE a.user_id = :uid
                ORDER BY a.archived_at DESC
                LIMIT 200");
            $stmt->execute([':uid' => $user['id']]);
            $rows = $stmt->fetchAll(PDO::FETCH_ASSOC);
            if ($includeContent) {
                foreach ($rows as &$row) {
                    $row['content'] = $row['search_text'] ?? '';
                    unset($row['search_text']);
                }
            }
            respond(200, ['archives' => $rows]);
        } catch (Exception $e) {
            respond(500, ['error' => 'Failed to list archive', 'detail' => $e->getMessage()]);
        }
    }

    if ($method !== 'POST') {
        respond(405, ['error' => 'Method not allowed']);
    }

    $payload = readJsonBody();
    $isRestore = !empty($payload['restore']);
    $isDelete = !empty($payload['delete']);

    if ($isRestore) {
        $archiveId = sanitizeBoardId($payload['archiveId'] ?? '', false);
        if (!$archiveId) {
            respond(400, ['error' => 'Missing archive id']);
        }
        $boardId = sanitizeBoardId($payload['boardId'] ?? '', false);
        if (!$boardId) {
            respond(400, ['error' => 'Missing target board id']);
        }
        $boardRow = getBoardMeta($db, $boardsTable, $boardId);
        assertBoardEditable($db, $boardRow, $user);

        $db->beginTransaction();
        try {
            $stmt = $db->prepare("SELECT id, data, archived_at FROM {$archiveTable} WHERE id = :id AND user_id = :uid LIMIT 1 FOR UPDATE");
            $stmt->execute([':id' => $archiveId, ':uid' => $user['id']]);
            $row = $stmt->fetch(PDO::FETCH_ASSOC);
            if (!$row) {
                $db->rollBack();
                respond(404, ['error' => 'Archived panel not found']);
            }
            $panel = json_decode($row['data'] ?? '', true);
            if (!is_array($panel)) {
                $db->rollBack();
                respond(500, ['error' => 'Archived panel data is invalid']);
            }
            $delete = $db->prepare("DELETE FROM {$archiveTable} WHERE id = :id AND user_id = :uid");
            $delete->execute([':id' => $archiveId, ':uid' => $user['id']]);
            $db->commit();
        } catch (Exception $e) {
            $db->rollBack();
            throw $e;
        }

        respond(200, [
            'restored' => true,
            'archiveId' => $archiveId,
            'archivedAt' => $row['archived_at'] ?? null,
            'panel' => $panel
        ]);
    }

    if ($isDelete) {
        $archiveId = sanitizeBoardId($payload['archiveId'] ?? '', false);
        if (!$archiveId) {
            respond(400, ['error' => 'Missing archive id']);
        }
        $stmt = $db->prepare("DELETE FROM {$archiveTable} WHERE id = :id AND user_id = :uid");
        $stmt->execute([':id' => $archiveId, ':uid' => $user['id']]);
        if ($stmt->rowCount() === 0) {
            respond(404, ['error' => 'Archived panel not found']);
        }
        respond(200, ['deleted' => true, 'archiveId' => $archiveId]);
    }

    $panelData = $payload['panelData'] ?? null;
    if (!$panelData || !is_array($panelData)) {
        respond(400, ['error' => 'Missing or invalid panel data']);
    }

    $panelType = sanitizeString($panelData['type'] ?? '', 50);
    if ($panelType === 'shelf') {
        respond(400, ['error' => 'Shelf panels cannot be archived']);
    }

    $boardId = sanitizeBoardId($payload['boardId'] ?? '', true);
    if ($boardId === null) {
        respond(400, ['error' => 'Invalid board id']);
    }
    $boardTitle = sanitizeString($payload['boardTitle'] ?? '', 255);
    if ($boardId !== '') {
        $boardRow = getBoardMeta($db, $boardsTable, $boardId);
        assertBoardEditable($db, $boardRow, $user);
        if ($boardTitle === '' && !empty($boardRow['title'])) {
            $boardTitle = sanitizeString($boardRow['title'], 255);
        }
    }

    $panelTitle = sanitizeString($panelData['title'] ?? '', 255);
    $panelId = sanitizePanelId($panelData['id'] ?? '');
    $searchText = extractPanelSearchText($panelData);
    $json = json_encode($panelData);
    if ($json === false) {
        respond(400, ['error' => 'Invalid panel data']);
    }
    $archiveId = generateUuid();
    $stmt = $db->prepare("INSERT INTO {$archiveTable} (id, user_id, board_id, board_title, panel_id, panel_title, panel_type, search_text, data, archived_at)
        VALUES (:id, :uid, :bid, :btitle, :pid, :ptitle, :ptype, :search, :data, NOW())");
    $stmt->execute([
        ':id' => $archiveId,
        ':uid' => $user['id'],
        ':bid' => ($boardId !== '' ? $boardId : null),
        ':btitle' => ($boardTitle !== '' ? $boardTitle : null),
        ':pid' => ($panelId !== '' ? $panelId : null),
        ':ptitle' => ($panelTitle !== '' ? $panelTitle : null),
        ':ptype' => ($panelType !== '' ? $panelType : null),
        ':search' => ($searchText !== '' ? $searchText : null),
        ':data' => $json
    ]);

    respond(200, ['archiveId' => $archiveId]);
}

function getBoardRevision(PDO $db, $table, $id)
{
    $stmt = $db->prepare("SELECT updated_at FROM {$table} WHERE id = :id LIMIT 1");
    $stmt->execute([':id' => $id]);
    return $stmt->fetchColumn() ?: null;
}

function ensureUsersTable(PDO $db)
{
    $db->exec("CREATE TABLE IF NOT EXISTS users (
        id CHAR(36) NOT NULL PRIMARY KEY,
        email VARCHAR(255) NOT NULL UNIQUE,
        password_hash VARCHAR(255) NOT NULL,
        last_board_id CHAR(36) NULL,
        created_at TIMESTAMP NULL DEFAULT CURRENT_TIMESTAMP
    ) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci");
}

function ensureUsersColumns(PDO $db)
{
    if (!columnExists($db, 'users', 'last_board_id')) {
        $db->exec("ALTER TABLE users ADD COLUMN last_board_id CHAR(36) NULL");
    }
}

function ensureSessionsTable(PDO $db)
{
    $db->exec("CREATE TABLE IF NOT EXISTS sessions (
        token CHAR(64) NOT NULL PRIMARY KEY,
        user_id CHAR(36) NOT NULL,
        created_at TIMESTAMP NULL DEFAULT CURRENT_TIMESTAMP,
        expires_at TIMESTAMP NULL
    ) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci");
    ensureIndex($db, 'sessions', 'idx_sessions_user', 'CREATE INDEX idx_sessions_user ON sessions(user_id)');
}

function getAuthenticatedUser(PDO $db)
{
    $token = getBearerToken();
    if (!$token)
        return null;
    $stmt = $db->prepare("SELECT u.id, u.email FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token = :token AND (s.expires_at IS NULL OR s.expires_at > NOW()) LIMIT 1");
    $stmt->execute([':token' => $token]);
    return $stmt->fetch();
}

function requireAuth(PDO $db)
{
    $user = getAuthenticatedUser($db);
    if (!$user) {
        respond(401, ['error' => 'Authentication required']);
    }
    return $user;
}

function getAuthorizationHeader()
{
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

function ensureIndex(PDO $db, $table, $index, $sql)
{
    $stmt = $db->prepare("SELECT COUNT(*) FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = :table AND INDEX_NAME = :idx LIMIT 1");
    $stmt->execute([':table' => $table, ':idx' => $index]);
    if ((int) $stmt->fetchColumn() === 0) {
        $db->exec($sql);
    }
}

function getBearerToken()
{
    $header = getAuthorizationHeader();
    if ($header && preg_match('/Bearer\\s(\\S+)/', $header, $matches)) {
        return $matches[1];
    }
    return null;
}

function ensureBoardOwnerForWrite(PDO $db, $table, $id, $user)
{
    $stmt = $db->prepare("SELECT user_id, is_public FROM {$table} WHERE id = :id LIMIT 1");
    $stmt->execute([':id' => $id]);
    $row = $stmt->fetch();
    if (!$row) {
        respond(404, ['error' => 'Board not found']);
    }
    $ownerId = $row['user_id'];
    if ($ownerId !== $user['id']) {
        respond(403, ['error' => 'Board access denied']);
    }
}

function isBoardSharedWithUser(PDO $db, $boardId, $userId)
{
    if (!$boardId || !$userId) {
        return false;
    }
    $stmt = $db->prepare("SELECT 1 FROM board_shares WHERE board_id = :bid AND user_id = :uid LIMIT 1");
    $stmt->execute([':bid' => $boardId, ':uid' => $userId]);
    return (bool) $stmt->fetchColumn();
}

function ensureBoardEditorForWrite(PDO $db, $table, $id, $user)
{
    $stmt = $db->prepare("SELECT id, user_id FROM {$table} WHERE id = :id LIMIT 1");
    $stmt->execute([':id' => $id]);
    $row = $stmt->fetch();
    if (!$row) {
        respond(404, ['error' => 'Board not found']);
    }
    $ownerId = $row['user_id'];
    if ($ownerId === $user['id']) {
        return;
    }
    if (isBoardSharedWithUser($db, $id, $user['id'])) {
        return;
    }
    respond(403, ['error' => 'Board access denied']);
}

function canUserEditBoard(PDO $db, $boardRow, $user)
{
    if (!$boardRow || empty($boardRow['id']) || !$user) {
        return false;
    }
    if (!empty($boardRow['user_id']) && $boardRow['user_id'] === $user['id']) {
        return true;
    }
    return isBoardSharedWithUser($db, $boardRow['id'], $user['id']);
}

function canUserViewBoard(PDO $db, $boardRow, $user)
{
    if (!$boardRow || empty($boardRow['id'])) {
        return false;
    }
    $isPublic = (int) ($boardRow['is_public'] ?? 0) === 1;
    if ($isPublic) {
        return true;
    }
    return canUserEditBoard($db, $boardRow, $user);
}

function assertBoardSessionLock(PDO $db, $boardId, $user, $sessionId)
{
    $sessionId = sanitizeSessionId($sessionId);
    if ($sessionId === '') {
        respond(409, ['error' => 'Session lock missing; please reload.']);
    }
    expireStaleLocks($db);
    $stmt = $db->prepare("SELECT l.user_id, l.session_id, l.expires_at, u.email FROM board_locks l LEFT JOIN users u ON u.id = l.user_id WHERE l.board_id = :bid AND l.panel_id = '__board__' AND (l.expires_at IS NULL OR l.expires_at > NOW()) LIMIT 1");
    $stmt->execute([':bid' => $boardId]);
    $row = $stmt->fetch();
    if (!$row) {
        // No active lock — auto-acquire for this user/session so a legitimate save
        // (the caller has already passed ensureBoardEditorForWrite) doesn't fail
        // just because the initial lock POST raced with us or the lock expired.
        autoAcquireBoardLock($db, $boardId, $user['id'], $sessionId);
        return;
    }
    $lockSession = $row['session_id'] ?? '';
    $lockedByOther = false;
    if ($lockSession !== '') {
        $lockedByOther = ($lockSession !== $sessionId);
    } else {
        $lockedByOther = ($row['user_id'] !== $user['id']);
    }
    if ($lockedByOther) {
        // Same user, different session — take over silently. Prevents the common
        // case where a user's second tab (or a tab resumed from bfcache) keeps
        // erroring with "Board is being edited by another session".
        if ($row['user_id'] === $user['id']) {
            autoAcquireBoardLock($db, $boardId, $user['id'], $sessionId);
            return;
        }
        respond(409, [
            'error' => 'Board is being edited by another session.',
            'lockedBy' => [
                'id' => $row['user_id'],
                'email' => $row['email'] ?? ''
            ],
            'expiresAt' => $row['expires_at']
        ]);
    }
}

function autoAcquireBoardLock(PDO $db, $boardId, $userId, $sessionId)
{
    $expiresAt = date('Y-m-d H:i:s', time() + 180);
    $stmt = $db->prepare("INSERT INTO board_locks (board_id, panel_id, user_id, session_id, locked_at, expires_at)
        VALUES (:bid, '__board__', :uid, :sid, NOW(), :exp)
        ON DUPLICATE KEY UPDATE user_id = VALUES(user_id), session_id = VALUES(session_id), locked_at = VALUES(locked_at), expires_at = VALUES(expires_at)");
    $stmt->execute([':bid' => $boardId, ':uid' => $userId, ':sid' => $sessionId, ':exp' => $expiresAt]);
}

function updateLastBoardId(PDO $db, $userId, $boardId)
{
    $stmt = $db->prepare("UPDATE users SET last_board_id = :bid WHERE id = :uid");
    $stmt->execute([':bid' => $boardId, ':uid' => $userId]);
}


function generateUuid()
{
    $data = random_bytes(16);
    $data[6] = chr((ord($data[6]) & 0x0f) | 0x40);
    $data[8] = chr((ord($data[8]) & 0x3f) | 0x80);
    return vsprintf('%s%s-%s-%s-%s-%s%s%s', str_split(bin2hex($data), 4));
}

function respond($status, array $payload)
{
    http_response_code($status);
    echo json_encode($payload);
    exit;
}

function handleMovePanel(PDO $db, $table, $user)
{
    $payload = readJsonBody();
    $targetBoardId = sanitizeBoardId($payload['targetBoardId'] ?? '', false);
    $panelData = $payload['panelData'] ?? null;

    if (!$targetBoardId) {
        respond(400, ['error' => 'Missing target board id']);
    }
    if (!$panelData || !is_array($panelData)) {
        respond(400, ['error' => 'Missing or invalid panel data']);
    }

    $stmt = $db->prepare("SELECT id, user_id, is_public, data, is_default FROM {$table} WHERE id = :id LIMIT 1");
    $stmt->execute([':id' => $targetBoardId]);
    $row = $stmt->fetch();

    if (!$row) {
        respond(404, ['error' => 'Target board not found']);
    }

    ensureBoardEditorForWrite($db, $table, $targetBoardId, $user);
    refuseIfUpgraded($db, $table, $targetBoardId);

    // Regenerate IDs to prevent collisions
    regeneratePanelIds($panelData);

    $boardData = json_decode($row['data'], true);
    if (!is_array($boardData))
        $boardData = [];
    if (!isset($boardData['items']) || !is_array($boardData['items'])) {
        $boardData['items'] = [];
    }

    $boardData['items'][] = $panelData;

    $newData = json_encode($boardData);
    if ($newData === false) {
        respond(500, ['error' => 'Failed to encode board data']);
    }

    $update = $db->prepare("UPDATE {$table} SET data = :data, updated_at = NOW(), reset_rev = rev + 1, rev = rev + 1 WHERE id = :id");
    $update->execute([':data' => $newData, ':id' => $targetBoardId]);

    respond(200, ['success' => true]);
}

function regeneratePanelIds(&$item)
{
    if (!is_array($item))
        return;

    // Helper to generate unique ID
    $makeId = function ($prefix) {
        return $prefix . '-' . time() . '-' . substr(bin2hex(random_bytes(3)), 0, 5);
    };

    // Regenerate panel ID based on type
    if (isset($item['type']) && isset($item['id'])) {
        $prefix = $item['type'];
        if ($prefix === 'list')
            $prefix = 'list';
        elseif ($prefix === 'checklist')
            $prefix = 'checklist';
        elseif ($prefix === 'note')
            $prefix = 'note';
        elseif ($prefix === 'process')
            $prefix = 'process';
        elseif ($prefix === 'qna')
            $prefix = 'qna';
        elseif ($prefix === 'table')
            $prefix = 'table';
        elseif ($prefix === 'links')
            $prefix = 'links';
        elseif ($prefix === 'shelf')
            $prefix = 'shelf';

        $item['id'] = $makeId($prefix);
    }

    // Recursively regenerate child IDs
    if (isset($item['todos']) && is_array($item['todos'])) {
        foreach ($item['todos'] as &$todo) {
            if (isset($todo['id']))
                $todo['id'] = $makeId('todo');
            if (isset($todo['subtasks']) && is_array($todo['subtasks'])) {
                foreach ($todo['subtasks'] as &$sub) {
                    if (isset($sub['id']))
                        $sub['id'] = $makeId('subtask');
                }
            }
        }
    }

    if (isset($item['steps']) && is_array($item['steps'])) {
        foreach ($item['steps'] as &$step) {
            if (isset($step['id']))
                $step['id'] = $makeId('process');
        }
    }

    if (isset($item['qa']) && is_array($item['qa'])) {
        foreach ($item['qa'] as &$entry) {
            if (isset($entry['id']))
                $entry['id'] = $makeId('qa');
        }
    }

    if (isset($item['links']) && is_array($item['links'])) {
        foreach ($item['links'] as &$link) {
            if (isset($link['id']))
                $link['id'] = $makeId('link');
        }
    }

    if (isset($item['items']) && is_array($item['items'])) {
        foreach ($item['items'] as &$subItem) {
            // Shelf items have IDs too? 
            // Looking at persistence.js, shelf items don't seem to have explicit IDs in the serialized JSON structure shown in previous turns (just kind, etc.), 
            // but ui.js generates them. Better safe/check if they exist in serialized data. 
            // A quick check of persistence.js shows it pushes objects into 'items' array.
            // If they have IDs, we should regenerate them.
            if (isset($subItem['id']))
                $subItem['id'] = $makeId('shelf-item');
        }
    }
}
