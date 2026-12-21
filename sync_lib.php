<?php
// Shared helpers for the sync endpoint (sync.php) and the schema it needs.
// board.php also calls ensureSyncSchema() so the old app bumps revisions too.

const SYNC_LAYOUT_KEYS = ['layoutDesktop', 'location', 'size', 'zIndex', 'layout'];
const SYNC_MAX_PANEL_BYTES = 524288;      // 512 KB per panel
const SYNC_MAX_BOARD_BYTES = 8388608;     // 8 MB per board
const SYNC_MAX_OPS = 200;                 // per request

function syncColumnExists(PDO $db, $table, $column)
{
    $stmt = $db->prepare("SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = :t AND COLUMN_NAME = :c");
    $stmt->execute([':t' => $table, ':c' => $column]);
    return (int) $stmt->fetchColumn() > 0;
}

// Board revision columns, the applied-operation log and delete markers.
function ensureSyncSchema(PDO $db)
{
    if (!syncColumnExists($db, 'boards_app', 'rev')) {
        $db->exec("ALTER TABLE boards_app ADD COLUMN rev BIGINT NOT NULL DEFAULT 0");
    }
    // The revision at which the whole board was last replaced (old app save,
    // import). A client that has only seen older revisions reloads the board.
    if (!syncColumnExists($db, 'boards_app', 'reset_rev')) {
        $db->exec("ALTER TABLE boards_app ADD COLUMN reset_rev BIGINT NOT NULL DEFAULT 0");
    }
    $db->exec("CREATE TABLE IF NOT EXISTS sync_ops (
        op_id VARCHAR(64) NOT NULL PRIMARY KEY,
        board_id CHAR(36) NOT NULL,
        rev BIGINT NOT NULL,
        status VARCHAR(16) NOT NULL,
        created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
        INDEX idx_sync_ops_created (created_at)
    ) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci");
    // A copy of the whole board taken just before a format upgrade, so the
    // upgrade can be undone.
    $db->exec("CREATE TABLE IF NOT EXISTS board_snapshots (
        id CHAR(36) NOT NULL PRIMARY KEY,
        board_id CHAR(36) NOT NULL,
        user_id CHAR(36) NULL,
        reason VARCHAR(32) NOT NULL,
        rev BIGINT NOT NULL,
        data LONGTEXT NOT NULL,
        created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
        INDEX idx_snapshots_board (board_id, created_at)
    ) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci");
    $db->exec("CREATE TABLE IF NOT EXISTS panel_tombstones (
        board_id CHAR(36) NOT NULL,
        panel_id VARCHAR(128) NOT NULL,
        rev BIGINT NOT NULL,
        deleted_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
        PRIMARY KEY (board_id, panel_id),
        INDEX idx_tombstones_rev (board_id, rev)
    ) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci");
}

function syncBearerToken()
{
    $header = null;
    if (isset($_SERVER['HTTP_AUTHORIZATION'])) {
        $header = trim($_SERVER['HTTP_AUTHORIZATION']);
    } elseif (isset($_SERVER['Authorization'])) {
        $header = trim($_SERVER['Authorization']);
    } elseif (isset($_SERVER['HTTP_X_AUTH_TOKEN'])) {
        $header = 'Bearer ' . trim($_SERVER['HTTP_X_AUTH_TOKEN']);
    }
    if ($header && preg_match('/Bearer\s(\S+)/', $header, $m)) {
        return $m[1];
    }
    return null;
}

function syncUser(PDO $db)
{
    $token = syncBearerToken();
    if (!$token) {
        return null;
    }
    $stmt = $db->prepare("SELECT u.id, u.email FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token = :t AND (s.expires_at IS NULL OR s.expires_at > NOW()) LIMIT 1");
    $stmt->execute([':t' => $token]);
    return $stmt->fetch() ?: null;
}

function syncIsShared(PDO $db, $boardId, $userId)
{
    $stmt = $db->prepare("SELECT 1 FROM board_shares WHERE board_id = :b AND user_id = :u LIMIT 1");
    $stmt->execute([':b' => $boardId, ':u' => $userId]);
    return (bool) $stmt->fetchColumn();
}

// Returns ['view' => bool, 'edit' => bool, 'owner' => bool, 'shared' => bool].
function syncAccess(PDO $db, array $row, $user)
{
    $owner = $user && !empty($row['user_id']) && $row['user_id'] === $user['id'];
    $shared = $user && !$owner ? syncIsShared($db, $row['id'], $user['id']) : false;
    $public = (int) ($row['is_public'] ?? 0) === 1;
    return [
        'view' => $owner || $shared || $public,
        'edit' => $owner || $shared,
        'owner' => $owner,
        'shared' => $shared,
    ];
}

function syncRespond($status, array $payload)
{
    http_response_code($status);
    header('Content-Type: application/json');
    header('Cache-Control: no-store');
    echo json_encode($payload);
    exit;
}

function syncValidId($value, $max = 128)
{
    return is_string($value) && $value !== '' && strlen($value) <= $max && preg_match('/^[A-Za-z0-9_\-:.]+$/', $value);
}

function syncValidBoardId($value)
{
    return is_string($value) && preg_match('/^[a-f0-9\-]{36}$/i', $value);
}

function syncFindPanelIndex(array $items, $panelId)
{
    foreach ($items as $i => $item) {
        if (is_array($item) && ($item['id'] ?? null) === $panelId) {
            return $i;
        }
    }
    return -1;
}

function syncPanelSize(array $panel)
{
    return strlen(json_encode($panel));
}

// Applies the layout fields the old app reads (layoutDesktop, location, size, zIndex).
function syncApplyLayout(array &$panel, array $layout)
{
    $current = is_array($panel['layoutDesktop'] ?? null) ? $panel['layoutDesktop'] : [];
    $next = [];
    foreach (['left', 'top', 'width', 'height', 'zIndex'] as $k) {
        if (isset($layout[$k]) && is_numeric($layout[$k])) {
            $next[$k] = (int) round($layout[$k]);
        } elseif (isset($current[$k])) {
            $next[$k] = (int) $current[$k];
        } elseif ($k === 'left' || $k === 'top') {
            $next[$k] = (int) ($panel['location'][$k] ?? 0);
        } elseif ($k === 'width' || $k === 'height') {
            $next[$k] = (int) ($panel['size'][$k] ?? ($k === 'width' ? 400 : 300));
        } else {
            $next[$k] = (int) ($panel['zIndex'] ?? 0);
        }
    }
    $next['left'] = max(0, min(20000, $next['left']));
    $next['top'] = max(0, min(20000, $next['top']));
    $next['width'] = max(80, min(20000, $next['width']));
    $next['height'] = max(40, min(20000, $next['height']));
    $panel['layoutDesktop'] = $next;
    $panel['location'] = ['top' => $next['top'], 'left' => $next['left']];
    $panel['size'] = ['width' => $next['width'], 'height' => $next['height']];
    $panel['zIndex'] = $next['zIndex'];
}

// Content fields an update may touch: everything except ids, layout and sync metadata.
function syncContentFields(array $fields)
{
    $out = [];
    foreach ($fields as $k => $v) {
        if (!is_string($k) || $k === 'id' || $k === '' || $k[0] === '_' || in_array($k, SYNC_LAYOUT_KEYS, true)) {
            continue;
        }
        $out[$k] = $v;
    }
    return $out;
}

// $clientId records which browser tab last wrote each field, so a tab's own
// back-to-back edits never count as a conflict with each other.
function syncStamp(array &$panel, $rev, $kind, array $fields = [], $clientId = '')
{
    $panel['_rev'] = $rev;
    if ($kind === 'content' || $kind === 'all') {
        $panel['_crev'] = $rev;
        $frev = is_array($panel['_frev'] ?? null) ? $panel['_frev'] : [];
        $fby = is_array($panel['_fby'] ?? null) ? $panel['_fby'] : [];
        foreach ($fields as $f) {
            $frev[$f] = $rev;
            $fby[$f] = $clientId;
        }
        $panel['_frev'] = $frev;
        $panel['_fby'] = $fby;
    }
    if ($kind === 'layout' || $kind === 'all') {
        $panel['_lrev'] = $rev;
    }
}

function syncNewPanelId($type)
{
    $prefix = preg_replace('/[^a-z]/', '', strtolower((string) $type)) ?: 'panel';
    return $prefix . '-' . round(microtime(true) * 1000) . '-' . substr(bin2hex(random_bytes(3)), 0, 4);
}

// Plain text of every string in a panel (titles, items, notes), for archive search.
function syncPanelSearchText(array $panel)
{
    $parts = [];
    array_walk_recursive($panel, function ($v, $k) use (&$parts) {
        if (!is_string($v) || $v === '' || (is_string($k) && ($k === '' || $k[0] === '_' || in_array($k, ['id', 'type', 'url', 'panelBg', 'listStyle', 'style', 'lastShelfId', 'enc', 'html', 'marks', 'attrs', 'href', 'target', 'rel', 'class'], true)))) {
            return;
        }
        $text = trim(preg_replace('/\s+/u', ' ', html_entity_decode(strip_tags($v), ENT_QUOTES | ENT_HTML5, 'UTF-8')));
        if ($text !== '') {
            $parts[] = $text;
        }
    });
    return mb_substr(implode(' ', $parts), 0, 60000);
}

function syncUuid()
{
    $d = random_bytes(16);
    $d[6] = chr(ord($d[6]) & 0x0f | 0x40);
    $d[8] = chr(ord($d[8]) & 0x3f | 0x80);
    return vsprintf('%s%s-%s-%s-%s-%s%s%s', str_split(bin2hex($d), 4));
}

// The board formats the server knows. Format 2 stores one List panel type
// (style: checklist, bullets, numbers or process), notes as editor documents
// (doc) and tables as columns and rows.
const SYNC_BOARD_FORMAT = 2;
const SYNC_LAYOUT_FIELDS = ['layoutDesktop', 'layoutMobile', 'location', 'size', 'zIndex'];

