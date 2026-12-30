<?php
// Sync endpoint for the new app.
//
// GET  sync.php?board=ID            -> whole board
// GET  sync.php?board=ID&since=REV  -> panels changed and deleted since REV
//                                       (or the whole board if REV is too old)
// POST sync.php?board=ID  {ops:[...]} -> apply operations in one locked
//                                       transaction; each op has a unique opId
//                                       so a retry is never applied twice.
//
// Every panel carries _rev (last change), _crev (content), _lrev (layout) and
// _frev (per content field). Layout changes never conflict (last write wins).
// A content change based on an old revision that would overwrite a newer
// edit of the same field still applies, and the overwritten version is kept
// as a "(conflicting copy)" panel beside it.
//
// POST sync.php?board=ID&action=upgrade {baseRev, items}
//                                     -> replace every panel with its format 2
//                                        shape in one step, after keeping a
//                                        snapshot of the board
// GET  sync.php?board=ID&action=snapshots      -> snapshots of this board
// POST sync.php?board=ID&action=restore {snapshotId} -> put a snapshot back
require_once __DIR__ . '/db.php';
require_once __DIR__ . '/sync_lib.php';

$db = getDb();
if (!draggleSchemaChecked('sync-v2')) {
    ensureSyncSchema($db);
    draggleMarkSchemaChecked('sync-v2');
}

$method = $_SERVER['REQUEST_METHOD'] ?? 'GET';
$boardId = $_GET['board'] ?? '';
if (!syncValidBoardId($boardId)) {
    syncRespond(400, ['error' => 'Invalid board id']);
}

$action = $_GET['action'] ?? '';
if ($method === 'GET' && $action === 'snapshots') {
    syncHandleSnapshots($db, $boardId);
} elseif ($method === 'GET') {
    syncHandleGet($db, $boardId);
} elseif ($method === 'POST' && $action === 'upgrade') {
    syncHandleUpgrade($db, $boardId);
} elseif ($method === 'POST' && $action === 'restore') {
    syncHandleRestore($db, $boardId);
} elseif ($method === 'POST') {
    syncHandlePost($db, $boardId);
}
syncRespond(405, ['error' => 'Method not allowed']);

function syncLoadRow(PDO $db, $boardId, $forUpdate = false)
{
    $sql = "SELECT id, title, user_id, is_public, is_default, data, rev, reset_rev FROM boards_app WHERE id = :id LIMIT 1";
    if ($forUpdate) {
        $sql .= " FOR UPDATE";
    }
    $stmt = $db->prepare($sql);
    $stmt->execute([':id' => $boardId]);
    return $stmt->fetch() ?: null;
}

function syncDecode(array $row)
{
    $data = json_decode($row['data'] ?? '', true);
    if (!is_array($data)) {
        $data = [];
    }
    if (!isset($data['items']) || !is_array($data['items'])) {
        $data['items'] = [];
    }
    $data['items'] = array_values(array_filter($data['items'], 'is_array'));
    if (!isset($data['settings']) || !is_array($data['settings'])) {
        $data['settings'] = [];
    }
    return $data;
}

function syncBoardMeta(array $row, array $data, array $access)
{
    $settings = $data['settings'];
    $settings['isPublic'] = (int) ($row['is_public'] ?? 0) === 1;
    $settings['isDefault'] = (int) ($row['is_default'] ?? 0) === 1;
    return [
        'title' => (string) ($data['boardTitle'] ?? $row['title'] ?? ''),
        'settings' => $settings,
        'access' => ['edit' => $access['edit'], 'owner' => $access['owner']],
    ];
}

function syncHandleGet(PDO $db, $boardId)
{
    $row = syncLoadRow($db, $boardId);
    if (!$row) {
        syncRespond(404, ['error' => 'Board not found']);
    }
    $user = syncUser($db);
    $access = syncAccess($db, $row, $user);
    if (!$access['view']) {
        syncRespond($user ? 403 : 401, ['error' => 'Board is private']);
    }
    $data = syncDecode($row);
    $rev = (int) $row['rev'];
    $resetRev = (int) $row['reset_rev'];
    $since = isset($_GET['since']) && is_numeric($_GET['since']) ? (int) $_GET['since'] : null;
    $meta = syncBoardMeta($row, $data, $access);

    if ($since === null || $since < $resetRev || $since > $rev) {
        if ($user && $since === null) {
            $db->prepare("UPDATE users SET last_board_id = :b WHERE id = :u")->execute([':b' => $boardId, ':u' => $user['id']]);
        }
        syncRespond(200, array_merge($meta, [
            'full' => true,
            'boardId' => $boardId,
            'rev' => $rev,
            'items' => $data['items'],
        ]));
    }

    $panels = [];
    foreach ($data['items'] as $item) {
        if ((int) ($item['_rev'] ?? 0) > $since) {
            $panels[] = $item;
        }
    }
    $stmt = $db->prepare("SELECT panel_id FROM panel_tombstones WHERE board_id = :b AND rev > :r");
    $stmt->execute([':b' => $boardId, ':r' => $since]);
    $deleted = array_column($stmt->fetchAll(), 'panel_id');
    syncRespond(200, array_merge($meta, [
        'full' => false,
        'boardId' => $boardId,
        'rev' => $rev,
        'panels' => $panels,
        'deleted' => $deleted,
    ]));
}

function syncHandlePost(PDO $db, $boardId)
{
    $user = syncUser($db);
    if (!$user) {
        syncRespond(401, ['error' => 'Authentication required']);
    }
    $body = json_decode(file_get_contents('php://input'), true);
    if (!is_array($body) || !isset($body['ops']) || !is_array($body['ops'])) {
        syncRespond(400, ['error' => 'Expected {ops: [...]}']);
    }
    $ops = array_values($body['ops']);
    if (count($ops) === 0 || count($ops) > SYNC_MAX_OPS) {
        syncRespond(400, ['error' => 'Send between 1 and ' . SYNC_MAX_OPS . ' operations']);
    }
    foreach ($ops as $op) {
        if (!is_array($op) || !syncValidId($op['opId'] ?? null, 64) || !is_string($op['type'] ?? null)) {
            syncRespond(400, ['error' => 'Every operation needs an opId and a type']);
        }
    }

    // Prune the applied-operation log now and then.
    if (random_int(1, 50) === 1) {
        $db->exec("DELETE FROM sync_ops WHERE created_at < NOW() - INTERVAL 30 DAY");
        $db->exec("DELETE FROM panel_tombstones WHERE deleted_at < NOW() - INTERVAL 90 DAY");
    }

    $db->beginTransaction();
    try {
        $row = syncLoadRow($db, $boardId, true);
        if (!$row) {
            $db->rollBack();
            syncRespond(404, ['error' => 'Board not found']);
        }
        $access = syncAccess($db, $row, $user);
        if (!$access['edit']) {
            $db->rollBack();
            syncRespond(403, ['error' => 'You can view this board but not edit it']);
        }

        $opIds = array_map(function ($op) { return $op['opId']; }, $ops);
        $placeholders = implode(',', array_fill(0, count($opIds), '?'));
        $stmt = $db->prepare("SELECT op_id, rev, status FROM sync_ops WHERE op_id IN ($placeholders)");
        $stmt->execute($opIds);
        $seen = [];
        foreach ($stmt->fetchAll() as $r) {
            $seen[$r['op_id']] = $r;
        }

        $data = syncDecode($row);
        $rev = (int) $row['rev'];
        $newRev = $rev + 1;
        $clientId = isset($body['clientId']) && syncValidId($body['clientId'], 64) ? $body['clientId'] : '';
        $ctx = [
            'clientId' => $clientId,
            'db' => $db,
            'boardId' => $boardId,
            'user' => $user,
            'access' => $access,
            'rev' => $newRev,
            'columns' => [],
            'changedIds' => [],
            'deletedIds' => [],
            'tombstones' => [],
            'untombstone' => [],
            'otherBoards' => [],
        ];
        $results = [];
        $changed = false;
        $logged = [];

        foreach ($ops as $op) {
            $opId = $op['opId'];
            if (isset($seen[$opId]) || isset($logged[$opId])) {
                $prev = $seen[$opId] ?? $logged[$opId];
                $results[] = ['opId' => $opId, 'status' => 'duplicate', 'original' => $prev['status'], 'rev' => (int) $prev['rev']];
                continue;
            }
            $result = syncApplyOp($data, $op, $ctx);
            $result['opId'] = $opId;
            if ($result['status'] === 'applied' || $result['status'] === 'conflict') {
                $changed = true;
                $result['rev'] = $newRev;
            }
            $results[] = $result;
            $logged[$opId] = ['rev' => $changed ? $newRev : $rev, 'status' => $result['status']];
        }

        $finalRev = $changed ? $newRev : $rev;
        if ($changed) {
            $json = json_encode($data);
            if ($json === false) {
                throw new RuntimeException('Could not encode board');
            }
            if (strlen($json) > SYNC_MAX_BOARD_BYTES) {
                $db->rollBack();
                syncRespond(413, ['error' => 'Board is too large']);
            }
            $sets = ['data = :data', 'rev = :rev', 'updated_at = NOW()'];
            $params = [':data' => $json, ':rev' => $newRev, ':id' => $boardId];
            foreach ($ctx['columns'] as $col => $value) {
                $sets[] = "$col = :c_$col";
                $params[":c_$col"] = $value;
            }
            $db->prepare("UPDATE boards_app SET " . implode(', ', $sets) . " WHERE id = :id")->execute($params);
            if (!empty($ctx['columns']['is_default']) && !empty($row['user_id'])) {
                $db->prepare("UPDATE boards_app SET is_default = 0 WHERE user_id = :u AND id <> :id")
                    ->execute([':u' => $row['user_id'], ':id' => $boardId]);
            }
            if ($ctx['untombstone']) {
                $del = $db->prepare("DELETE FROM panel_tombstones WHERE board_id = :b AND panel_id = :p");
                foreach (array_keys($ctx['untombstone']) as $pid) {
                    $del->execute([':b' => $boardId, ':p' => $pid]);
                }
            }
            if ($ctx['tombstones']) {
                $ins = $db->prepare("REPLACE INTO panel_tombstones (board_id, panel_id, rev, deleted_at) VALUES (:b, :p, :r, NOW())");
                foreach (array_keys($ctx['tombstones']) as $pid) {
                    $ins->execute([':b' => $boardId, ':p' => $pid, ':r' => $newRev]);
                }
            }
            foreach ($ctx['otherBoards'] as $otherId => $other) {
                $db->prepare("UPDATE boards_app SET data = :data, rev = :rev, updated_at = NOW() WHERE id = :id")
                    ->execute([':data' => json_encode($other['data']), ':rev' => $other['rev'], ':id' => $otherId]);
            }
        }
        if ($logged) {
            $log = $db->prepare("INSERT INTO sync_ops (op_id, board_id, rev, status) VALUES (:o, :b, :r, :s)");
            foreach ($logged as $opId => $entry) {
                $log->execute([':o' => $opId, ':b' => $boardId, ':r' => $finalRev, ':s' => $entry['status']]);
            }
        }
        $db->commit();
    } catch (Throwable $e) {
        if ($db->inTransaction()) {
            $db->rollBack();
        }
        syncRespond(500, ['error' => 'Save failed', 'detail' => $e->getMessage()]);
    }

    $panels = [];
    foreach ($data['items'] as $item) {
        if (isset($ctx['changedIds'][$item['id'] ?? ''])) {
            $panels[] = $item;
        }
    }
    syncRespond(200, [
        'rev' => $finalRev,
        'results' => $results,
        'panels' => $panels,
        'deleted' => array_keys($ctx['deletedIds']),
    ]);
}

// Loads the board for a whole-board change (upgrade or restore) with the row
// locked, and checks the caller may edit it.
function syncLockForEdit(PDO $db, $boardId)
{
    $user = syncUser($db);
    if (!$user) {
        syncRespond(401, ['error' => 'Authentication required']);
    }
    $db->beginTransaction();
    $row = syncLoadRow($db, $boardId, true);
    if (!$row) {
        $db->rollBack();
        syncRespond(404, ['error' => 'Board not found']);
    }
    $access = syncAccess($db, $row, $user);
    if (!$access['edit']) {
        $db->rollBack();
        syncRespond(403, ['error' => 'You can view this board but not edit it']);
    }
    return [$user, $row, $access];
}

function syncSaveSnapshot(PDO $db, array $row, array $user, $reason)
{
    $id = syncUuid();
    $db->prepare("INSERT INTO board_snapshots (id, board_id, user_id, reason, rev, data) VALUES (:id, :b, :u, :r, :rev, :d)")
        ->execute([':id' => $id, ':b' => $row['id'], ':u' => $user['id'], ':r' => $reason, ':rev' => (int) $row['rev'], ':d' => $row['data'] ?? '']);
    // Keep the newest 5 per board.
    $stmt = $db->prepare("SELECT id FROM board_snapshots WHERE board_id = :b ORDER BY created_at DESC, rev DESC LIMIT 100 OFFSET 5");
    $stmt->execute([':b' => $row['id']]);
    $old = array_column($stmt->fetchAll(), 'id');
    if ($old) {
        $del = $db->prepare("DELETE FROM board_snapshots WHERE id = :id");
        foreach ($old as $oid) {
            $del->execute([':id' => $oid]);
        }
    }
    return $id;
}

// Replaces the whole board and makes every open copy reload it.
function syncWriteWhole(PDO $db, $boardId, array $data, $newRev)
{
    $json = json_encode($data);
    if ($json === false) {
        throw new RuntimeException('Could not encode board');
    }
    if (strlen($json) > SYNC_MAX_BOARD_BYTES) {
        $db->rollBack();
        syncRespond(413, ['error' => 'Board is too large']);
    }
    $db->prepare("UPDATE boards_app SET data = :data, rev = :rev, reset_rev = :rev2, updated_at = NOW() WHERE id = :id")
        ->execute([':data' => $json, ':rev' => $newRev, ':rev2' => $newRev, ':id' => $boardId]);
}

// The client converts each panel (it has the HTML parser and the note
// editor's schema) and sends the result; the server checks that exactly the
// same panels come back, keeps their positions, and stores the lot in one
// step after taking a snapshot.
function syncHandleUpgrade(PDO $db, $boardId)
{
    $body = json_decode(file_get_contents('php://input'), true);
    if (!is_array($body) || !isset($body['items']) || !is_array($body['items']) || !isset($body['baseRev'])) {
        syncRespond(400, ['error' => 'Expected {baseRev, items}']);
    }
    try {
        [$user, $row, $access] = syncLockForEdit($db, $boardId);
        $rev = (int) $row['rev'];
        if ((int) $body['baseRev'] !== $rev) {
            $db->rollBack();
            syncRespond(409, ['error' => 'The board changed; reload and try again', 'rev' => $rev]);
        }
        $data = syncDecode($row);
        if ((int) ($data['settings']['format'] ?? 1) >= SYNC_BOARD_FORMAT) {
            $db->rollBack();
            syncRespond(409, ['error' => 'This board is already upgraded', 'rev' => $rev]);
        }
        $current = [];
        foreach ($data['items'] as $item) {
            $current[(string) ($item['id'] ?? '')] = $item;
        }
        $incoming = array_values($body['items']);
        $seen = [];
        $newRev = $rev + 1;
        $next = [];
        foreach ($incoming as $item) {
            $id = is_array($item) ? ($item['id'] ?? null) : null;
            if (!syncValidId($id) || !isset($current[$id]) || isset($seen[$id]) || !is_string($item['type'] ?? null)) {
                $db->rollBack();
                syncRespond(400, ['error' => 'The upgraded board must have exactly the same panels']);
            }
            $seen[$id] = true;
            $item = syncCleanPanel($item);
            foreach (SYNC_LAYOUT_FIELDS as $k) {
                unset($item[$k]);
                if (array_key_exists($k, $current[$id])) {
                    $item[$k] = $current[$id][$k];
                }
            }
            if (strlen(json_encode($item)) > SYNC_MAX_PANEL_BYTES) {
                $db->rollBack();
                syncRespond(413, ['error' => 'A panel is too large']);
            }
            syncStamp($item, $newRev, 'all', array_keys(syncContentFields($item)));
            $next[] = $item;
        }
        if (count($seen) !== count($current)) {
            $db->rollBack();
            syncRespond(400, ['error' => 'The upgraded board must have exactly the same panels']);
        }
        $snapshotId = syncSaveSnapshot($db, $row, $user, 'upgrade');
        $data['items'] = $next;
        $data['settings']['format'] = SYNC_BOARD_FORMAT;
        syncWriteWhole($db, $boardId, $data, $newRev);
        $db->commit();
    } catch (Throwable $e) {
        if ($db->inTransaction()) {
            $db->rollBack();
        }
        syncRespond(500, ['error' => 'Upgrade failed', 'detail' => $e->getMessage()]);
    }
    syncRespond(200, ['rev' => $newRev, 'snapshotId' => $snapshotId]);
}

function syncHandleSnapshots(PDO $db, $boardId)
{
    $user = syncUser($db);
    if (!$user) {
        syncRespond(401, ['error' => 'Authentication required']);
    }
    $row = syncLoadRow($db, $boardId);
    if (!$row || !syncAccess($db, $row, $user)['edit']) {
        syncRespond(404, ['error' => 'Board not found']);
    }
    $stmt = $db->prepare("SELECT id, reason, rev, created_at FROM board_snapshots WHERE board_id = :b ORDER BY created_at DESC, rev DESC");
    $stmt->execute([':b' => $boardId]);
    syncRespond(200, ['snapshots' => array_map(function ($r) {
        return ['id' => $r['id'], 'reason' => $r['reason'], 'rev' => (int) $r['rev'], 'createdAt' => $r['created_at']];
    }, $stmt->fetchAll())]);
}

// Puts a snapshot back. The board as it is now becomes a snapshot itself,
// so a restore can be undone too.
function syncHandleRestore(PDO $db, $boardId)
{
    $body = json_decode(file_get_contents('php://input'), true);
    $snapshotId = is_array($body) ? ($body['snapshotId'] ?? null) : null;
    if (!syncValidBoardId($snapshotId)) {
        syncRespond(400, ['error' => 'Expected {snapshotId}']);
    }
    try {
        [$user, $row] = syncLockForEdit($db, $boardId);
        $stmt = $db->prepare("SELECT data FROM board_snapshots WHERE id = :id AND board_id = :b LIMIT 1");
        $stmt->execute([':id' => $snapshotId, ':b' => $boardId]);
        $json = $stmt->fetchColumn();
        $snap = is_string($json) ? json_decode($json, true) : null;
        if (!is_array($snap)) {
            $db->rollBack();
            syncRespond(404, ['error' => 'Snapshot not found']);
        }
        $newRev = (int) $row['rev'] + 1;
        $undoId = syncSaveSnapshot($db, $row, $user, 'before-restore');
        $snap['items'] = array_values(array_filter(is_array($snap['items'] ?? null) ? $snap['items'] : [], 'is_array'));
        foreach ($snap['items'] as &$item) {
            syncStamp($item, $newRev, 'all', array_keys(syncContentFields($item)));
        }
        unset($item);
        syncWriteWhole($db, $boardId, $snap, $newRev);
        $db->prepare("DELETE FROM board_snapshots WHERE id = :id")->execute([':id' => $snapshotId]);
        $db->commit();
    } catch (Throwable $e) {
        if ($db->inTransaction()) {
            $db->rollBack();
        }
        syncRespond(500, ['error' => 'Restore failed', 'detail' => $e->getMessage()]);
    }
    syncRespond(200, ['rev' => $newRev, 'snapshotId' => $undoId]);
}

function syncReject($reason)
{
    return ['status' => 'rejected', 'reason' => $reason];
}

function syncIsTombstoned(array $ctx, $panelId)
{
    if (isset($ctx['tombstones'][$panelId])) {
        return true;
    }
    if (isset($ctx['untombstone'][$panelId])) {
        return false;
    }
    $stmt = $ctx['db']->prepare("SELECT 1 FROM panel_tombstones WHERE board_id = :b AND panel_id = :p LIMIT 1");
    $stmt->execute([':b' => $ctx['boardId'], ':p' => $panelId]);
    return (bool) $stmt->fetchColumn();
}

function syncMarkChanged(array &$ctx, $panelId)
{
    $ctx['changedIds'][$panelId] = true;
    unset($ctx['deletedIds'][$panelId]);
}

function syncMarkDeleted(array &$ctx, $panelId)
{
    $ctx['tombstones'][$panelId] = true;
    unset($ctx['untombstone'][$panelId]);
    $ctx['deletedIds'][$panelId] = true;
    unset($ctx['changedIds'][$panelId]);
}

function syncCleanPanel(array $panel)
{
    foreach (array_keys($panel) as $k) {
        if (is_string($k) && $k !== '' && $k[0] === '_') {
            unset($panel[$k]);
        }
    }
    return $panel;
}

function syncApplyOp(array &$data, array $op, array &$ctx)
{
    $rev = $ctx['rev'];
    switch ($op['type']) {
        case 'create_panel':
            $panel = $op['panel'] ?? null;
            if (!is_array($panel) || !syncValidId($panel['id'] ?? null) || !is_string($panel['type'] ?? null)) {
                return syncReject('invalid_panel');
            }
            if (syncFindPanelIndex($data['items'], $panel['id']) >= 0) {
                return syncReject('exists');
            }
            if (syncIsTombstoned($ctx, $panel['id'])) {
                return syncReject('deleted');
            }
            $panel = syncCleanPanel($panel);
            syncApplyLayout($panel, is_array($op['layout'] ?? null) ? $op['layout'] : ($panel['layoutDesktop'] ?? []));
            if (syncPanelSize($panel) > SYNC_MAX_PANEL_BYTES) {
                return syncReject('too_large');
            }
            syncStamp($panel, $rev, 'all', array_keys(syncContentFields($panel)), $ctx['clientId']);
            $data['items'][] = $panel;
            syncMarkChanged($ctx, $panel['id']);
            return ['status' => 'applied'];

        case 'update_content':
            $panelId = $op['panelId'] ?? null;
            $fields = is_array($op['fields'] ?? null) ? syncContentFields($op['fields']) : [];
            if (!syncValidId($panelId) || !$fields) {
                return syncReject('invalid');
            }
            $idx = syncFindPanelIndex($data['items'], $panelId);
            if ($idx < 0) {
                return syncReject(syncIsTombstoned($ctx, $panelId) ? 'deleted' : 'missing');
            }
            $panel = $data['items'][$idx];
            $baseRev = (int) ($op['baseRev'] ?? 0);
            $frev = is_array($panel['_frev'] ?? null) ? $panel['_frev'] : [];
            $fby = is_array($panel['_fby'] ?? null) ? $panel['_fby'] : [];
            $fallback = (int) ($panel['_crev'] ?? 0);
            $conflict = false;
            foreach ($fields as $k => $v) {
                $fieldRev = isset($frev[$k]) ? (int) $frev[$k] : $fallback;
                $sameWriter = $ctx['clientId'] !== '' && ($fby[$k] ?? null) === $ctx['clientId'];
                if ($fieldRev > $baseRev && !$sameWriter && array_key_exists($k, $panel) && json_encode($panel[$k]) !== json_encode($v)) {
                    $conflict = true;
                    break;
                }
            }
            $result = ['status' => 'applied'];
            if ($conflict) {
                $copy = syncCleanPanel($panel);
                $copy['id'] = syncNewPanelId($panel['type'] ?? 'panel');
                $copy['title'] = trim((string) ($panel['title'] ?? '')) . ' (conflicting copy)';
                $layout = $panel['layoutDesktop'] ?? [];
                $layout['left'] = (int) ($layout['left'] ?? 0) + 30;
                $layout['top'] = (int) ($layout['top'] ?? 0) + 30;
                syncApplyLayout($copy, $layout);
                syncStamp($copy, $rev, 'all', array_keys(syncContentFields($copy)), $ctx['clientId']);
                $data['items'][] = $copy;
                syncMarkChanged($ctx, $copy['id']);
                $result = ['status' => 'conflict', 'copyId' => $copy['id']];
            }
            foreach ($fields as $k => $v) {
                // null removes a field (a panel changing shape, e.g. steps -> todos).
                if ($v === null) {
                    unset($panel[$k]);
                } else {
                    $panel[$k] = $v;
                }
            }
            if (($panel['type'] ?? '') === '' || !is_string($panel['type'])) {
                return syncReject('invalid');
            }
            if (syncPanelSize($panel) > SYNC_MAX_PANEL_BYTES) {
                return syncReject('too_large');
            }
            syncStamp($panel, $rev, 'content', array_keys($fields), $ctx['clientId']);
            $data['items'][$idx] = $panel;
            syncMarkChanged($ctx, $panelId);
            return $result;

        case 'update_layout':
            $panelId = $op['panelId'] ?? null;
            if (!syncValidId($panelId) || !is_array($op['layout'] ?? null)) {
                return syncReject('invalid');
            }
            $idx = syncFindPanelIndex($data['items'], $panelId);
            if ($idx < 0) {
                return syncReject(syncIsTombstoned($ctx, $panelId) ? 'deleted' : 'missing');
            }
            syncApplyLayout($data['items'][$idx], $op['layout']);
            syncStamp($data['items'][$idx], $rev, 'layout');
            syncMarkChanged($ctx, $panelId);
            return ['status' => 'applied'];

        case 'delete_panel':
            $panelId = $op['panelId'] ?? null;
            if (!syncValidId($panelId)) {
                return syncReject('invalid');
            }
            $idx = syncFindPanelIndex($data['items'], $panelId);
            if ($idx >= 0) {
                array_splice($data['items'], $idx, 1);
            }
            syncMarkDeleted($ctx, $panelId);
            return ['status' => 'applied'];

        case 'update_board':
            $did = false;
            if (isset($op['title']) && is_string($op['title'])) {
                $title = mb_substr(trim($op['title']), 0, 255);
                $data['boardTitle'] = $title;
                $ctx['columns']['title'] = $title;
                $did = true;
            }
            if (isset($op['settings']) && is_array($op['settings'])) {
                $allowed = ['backgroundMode', 'background', 'backgroundColor', 'opacity', 'fontSize', 'showTitle', 'theme', 'isPublic', 'isDefault', 'aiBrief'];
                foreach ($op['settings'] as $k => $v) {
                    if (!in_array($k, $allowed, true) || is_array($v)) {
                        continue;
                    }
                    if ($k === 'aiBrief') {
                        $v = mb_substr((string) $v, 0, 20000); // the board brief sent with AI requests
                    }
                    if (($k === 'isPublic' || $k === 'isDefault') && !$ctx['access']['owner']) {
                        continue;
                    }
                    $data['settings'][$k] = $v;
                    $did = true;
                    if ($k === 'background') {
                        $ctx['columns']['background'] = mb_substr(basename((string) $v), 0, 255);
                    } elseif ($k === 'opacity' && is_numeric($v)) {
                        $ctx['columns']['opacity'] = max(0, min(1, (float) $v));
                    } elseif ($k === 'fontSize' && is_numeric($v)) {
                        $ctx['columns']['font_size'] = max(8, min(72, (int) $v));
                    } elseif ($k === 'showTitle') {
                        $ctx['columns']['show_title'] = $v ? 1 : 0;
                    } elseif ($k === 'isPublic') {
                        $ctx['columns']['is_public'] = $v ? 1 : 0;
                    } elseif ($k === 'isDefault') {
                        $ctx['columns']['is_default'] = $v ? 1 : 0;
                    }
                }
            }
            return $did ? ['status' => 'applied'] : syncReject('invalid');

        case 'move_to_shelf':
            $panelId = $op['panelId'] ?? null;
            $shelfId = $op['shelfId'] ?? null;
            if (!syncValidId($panelId) || !syncValidId($shelfId) || $panelId === $shelfId) {
                return syncReject('invalid');
            }
            $pIdx = syncFindPanelIndex($data['items'], $panelId);
            $sIdx = syncFindPanelIndex($data['items'], $shelfId);
            if ($pIdx < 0 || $sIdx < 0) {
                return syncReject('missing');
            }
            $panel = $data['items'][$pIdx];
            if (($data['items'][$sIdx]['type'] ?? '') !== 'shelf' || ($panel['type'] ?? '') === 'shelf') {
                return syncReject('invalid');
            }
            $item = syncCleanPanel($panel);
            $item['lastShelfId'] = $shelfId;
            $entry = [
                'kind' => 'panel',
                'title' => (string) ($panel['title'] ?? $panel['type'] ?? 'Panel'),
                'panel' => [
                    'id' => $panelId,
                    'type' => $panel['type'] ?? '',
                    'title' => (string) ($panel['title'] ?? ''),
                    'layout' => $panel['layoutDesktop'] ?? null,
                    'item' => $item,
                ],
            ];
            $shelf = $data['items'][$sIdx];
            $entries = is_array($shelf['items'] ?? null) ? $shelf['items'] : [];
            $entries[] = $entry;
            $shelf['items'] = $entries;
            syncStamp($shelf, $rev, 'content', ['items'], $ctx['clientId']);
            $data['items'][$sIdx] = $shelf;
            array_splice($data['items'], $pIdx, 1);
            syncMarkDeleted($ctx, $panelId);
            syncMarkChanged($ctx, $shelfId);
            return ['status' => 'applied'];

        case 'move_from_shelf':
            $shelfId = $op['shelfId'] ?? null;
            $entryIndex = $op['entryIndex'] ?? null;
            $panel = $op['panel'] ?? null;
            if (!syncValidId($shelfId) || !is_int($entryIndex) || !is_array($panel)
                || !syncValidId($panel['id'] ?? null) || !is_string($panel['type'] ?? null)) {
                return syncReject('invalid');
            }
            $sIdx = syncFindPanelIndex($data['items'], $shelfId);
            if ($sIdx < 0) {
                return syncReject('missing');
            }
            $shelf = $data['items'][$sIdx];
            $entries = is_array($shelf['items'] ?? null) ? array_values($shelf['items']) : [];
            $entry = $entries[$entryIndex] ?? null;
            $entryPanelId = is_array($entry) ? (($entry['panel']['id'] ?? null) ?: ($entry['note']['id'] ?? null) ?: ($entry['process']['id'] ?? null)) : null;
            if (!$entry || (isset($op['entryId']) && $op['entryId'] !== $entryPanelId)) {
                return syncReject('missing');
            }
            if (syncFindPanelIndex($data['items'], $panel['id']) >= 0) {
                return syncReject('exists');
            }
            array_splice($entries, $entryIndex, 1);
            $shelf['items'] = $entries;
            syncStamp($shelf, $rev, 'content', ['items'], $ctx['clientId']);
            $data['items'][$sIdx] = $shelf;
            $panel = syncCleanPanel($panel);
            syncApplyLayout($panel, is_array($op['layout'] ?? null) ? $op['layout'] : ($panel['layoutDesktop'] ?? []));
            syncStamp($panel, $rev, 'all', array_keys(syncContentFields($panel)), $ctx['clientId']);
            $data['items'][] = $panel;
            $ctx['untombstone'][$panel['id']] = true;
            unset($ctx['tombstones'][$panel['id']]);
            syncMarkChanged($ctx, $shelfId);
            syncMarkChanged($ctx, $panel['id']);
            return ['status' => 'applied'];

        case 'move_item':
            $fromId = $op['fromPanelId'] ?? null;
            $toId = $op['toPanelId'] ?? null;
            $itemId = $op['itemId'] ?? null;
            if (!syncValidId($fromId) || !syncValidId($toId) || !syncValidId($itemId)) {
                return syncReject('invalid');
            }
            $fIdx = syncFindPanelIndex($data['items'], $fromId);
            $tIdx = syncFindPanelIndex($data['items'], $toId);
            if ($fIdx < 0 || $tIdx < 0) {
                return syncReject('missing');
            }
            $fromTodos = is_array($data['items'][$fIdx]['todos'] ?? null) ? array_values($data['items'][$fIdx]['todos']) : null;
            if ($fromTodos === null || !is_array($data['items'][$tIdx]['todos'] ?? null)) {
                return syncReject('invalid');
            }
            $pos = -1;
            foreach ($fromTodos as $i => $t) {
                if (($t['id'] ?? null) === $itemId) {
                    $pos = $i;
                    break;
                }
            }
            if ($pos < 0) {
                return syncReject('missing');
            }
            $moved = $fromTodos[$pos];
            array_splice($fromTodos, $pos, 1);
            $toTodos = $fIdx === $tIdx ? $fromTodos : array_values($data['items'][$tIdx]['todos']);
            if (isset($op['intoItemId'])) {
                // The item becomes a subitem. Lists are two levels deep, so
                // its own subitems follow it (nestTodo in app/src/board.ts).
                $into = -1;
                foreach ($toTodos as $i => $t) {
                    if (($t['id'] ?? null) === $op['intoItemId']) {
                        $into = $i;
                        break;
                    }
                }
                if ($into < 0) {
                    return syncReject('missing');
                }
                $movedSubs = is_array($moved['subtasks'] ?? null) ? array_values($moved['subtasks']) : [];
                unset($moved['subtasks']);
                $intoSubs = is_array($toTodos[$into]['subtasks'] ?? null) ? array_values($toTodos[$into]['subtasks']) : [];
                $toTodos[$into]['subtasks'] = array_merge($intoSubs, [$moved], $movedSubs);
            } else {
                $at = isset($op['toIndex']) && is_int($op['toIndex']) ? max(0, min(count($toTodos), $op['toIndex'])) : count($toTodos);
                array_splice($toTodos, $at, 0, [$moved]);
            }
            $data['items'][$fIdx]['todos'] = $fromTodos;
            $data['items'][$tIdx]['todos'] = $toTodos;
            syncStamp($data['items'][$fIdx], $rev, 'content', ['todos'], $ctx['clientId']);
            syncStamp($data['items'][$tIdx], $rev, 'content', ['todos'], $ctx['clientId']);
            syncMarkChanged($ctx, $fromId);
            syncMarkChanged($ctx, $toId);
            return ['status' => 'applied'];

        case 'move_to_board':
            $panelId = $op['panelId'] ?? null;
            $targetId = $op['targetBoardId'] ?? null;
            if (!syncValidId($panelId) || !syncValidBoardId($targetId) || $targetId === $ctx['boardId']) {
                return syncReject('invalid');
            }
            $idx = syncFindPanelIndex($data['items'], $panelId);
            if ($idx < 0) {
                return syncReject('missing');
            }
            if (!isset($ctx['otherBoards'][$targetId])) {
                $target = syncLoadRow($ctx['db'], $targetId, true);
                if (!$target) {
                    return syncReject('target_missing');
                }
                $tAccess = syncAccess($ctx['db'], $target, $ctx['user']);
                if (!$tAccess['edit']) {
                    return syncReject('target_denied');
                }
                $ctx['otherBoards'][$targetId] = ['data' => syncDecode($target), 'rev' => (int) $target['rev'] + 1];
            }
            $panel = syncCleanPanel($data['items'][$idx]);
            unset($panel['lastShelfId']);
            if (syncFindPanelIndex($ctx['otherBoards'][$targetId]['data']['items'], $panelId) >= 0) {
                $panel['id'] = syncNewPanelId($panel['type'] ?? 'panel');
            }
            syncStamp($panel, $ctx['otherBoards'][$targetId]['rev'], 'all', array_keys(syncContentFields($panel)), $ctx['clientId']);
            $ctx['otherBoards'][$targetId]['data']['items'][] = $panel;
            array_splice($data['items'], $idx, 1);
            syncMarkDeleted($ctx, $panelId);
            return ['status' => 'applied', 'targetPanelId' => $panel['id']];

        case 'archive_panel':
            // Archive and removal happen in the same transaction.
            $panelId = $op['panelId'] ?? null;
            if (!syncValidId($panelId)) {
                return syncReject('invalid');
            }
            $idx = syncFindPanelIndex($data['items'], $panelId);
            if ($idx < 0) {
                return syncReject(syncIsTombstoned($ctx, $panelId) ? 'deleted' : 'missing');
            }
            $panel = syncCleanPanel($data['items'][$idx]);
            if (($panel['type'] ?? '') === 'shelf') {
                return syncReject('invalid');
            }
            $archiveId = syncUuid();
            $ctx['db']->prepare("INSERT INTO panel_archives (id, user_id, board_id, board_title, panel_id, panel_title, panel_type, search_text, data, archived_at)
                VALUES (:id, :uid, :bid, :btitle, :pid, :ptitle, :ptype, :search, :data, NOW())")->execute([
                ':id' => $archiveId,
                ':uid' => $ctx['user']['id'],
                ':bid' => $ctx['boardId'],
                ':btitle' => mb_substr((string) ($data['boardTitle'] ?? ''), 0, 255) ?: null,
                ':pid' => mb_substr($panelId, 0, 190),
                ':ptitle' => mb_substr((string) ($panel['title'] ?? ''), 0, 255) ?: null,
                ':ptype' => mb_substr((string) ($panel['type'] ?? ''), 0, 50) ?: null,
                ':search' => syncPanelSearchText($panel) ?: null,
                ':data' => json_encode($panel),
            ]);
            array_splice($data['items'], $idx, 1);
            syncMarkDeleted($ctx, $panelId);
            return ['status' => 'applied', 'archiveId' => $archiveId];

        case 'restore_archive':
            $archiveId = $op['archiveId'] ?? null;
            if (!syncValidBoardId($archiveId)) {
                return syncReject('invalid');
            }
            $stmt = $ctx['db']->prepare("SELECT data FROM panel_archives WHERE id = :id AND user_id = :uid LIMIT 1 FOR UPDATE");
            $stmt->execute([':id' => $archiveId, ':uid' => $ctx['user']['id']]);
            $row = $stmt->fetch();
            if (!$row) {
                return syncReject('missing');
            }
            $panel = json_decode($row['data'] ?? '', true);
            if (!is_array($panel) || !is_string($panel['type'] ?? null)) {
                return syncReject('invalid');
            }
            $panel = syncCleanPanel($panel);
            if (!syncValidId($panel['id'] ?? null) || syncFindPanelIndex($data['items'], $panel['id']) >= 0) {
                $panel['id'] = syncNewPanelId($panel['type']);
            }
            unset($panel['lastShelfId']);
            syncApplyLayout($panel, is_array($op['layout'] ?? null) ? $op['layout'] : ($panel['layoutDesktop'] ?? []));
            syncStamp($panel, $rev, 'all', array_keys(syncContentFields($panel)), $ctx['clientId']);
            $data['items'][] = $panel;
            $ctx['untombstone'][$panel['id']] = true;
            unset($ctx['tombstones'][$panel['id']]);
            $ctx['db']->prepare("DELETE FROM panel_archives WHERE id = :id AND user_id = :uid")->execute([':id' => $archiveId, ':uid' => $ctx['user']['id']]);
            syncMarkChanged($ctx, $panel['id']);
            return ['status' => 'applied', 'panelId' => $panel['id']];
    }
    return syncReject('unknown_type');
}
