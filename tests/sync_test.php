<?php
// Tests for sync.php and the board.php revision bump.
// Needs a scratch MySQL/MariaDB database and PHP's built-in server:
//
//   DB_HOST=127.0.0.1 DB_NAME=draggle_test DB_USER=... DB_PASS=... \
//     php -S 127.0.0.1:8099 -t . &
//   DB_HOST=127.0.0.1 DB_NAME=draggle_test DB_USER=... DB_PASS=... \
//     BASE_URL=http://127.0.0.1:8099 php tests/sync_test.php
//
// It wipes the tables it uses, so never point it at the real database.

$base = getenv('BASE_URL') ?: 'http://127.0.0.1:8099';
$dbName = getenv('DB_NAME');
if (!$dbName || stripos($dbName, 'test') === false) {
    fwrite(STDERR, "DB_NAME must be a scratch database with 'test' in its name\n");
    exit(1);
}
$pdo = new PDO('mysql:host=' . (getenv('DB_HOST') ?: '127.0.0.1') . ";dbname=$dbName;charset=utf8mb4",
    getenv('DB_USER'), getenv('DB_PASS'), [PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION, PDO::ATTR_DEFAULT_FETCH_MODE => PDO::FETCH_ASSOC]);

// Fresh schema: drop tables and the schema markers, then let the endpoints recreate them.
foreach (['sync_ops', 'panel_tombstones', 'board_snapshots', 'board_shares', 'board_locks', 'boards_app', 'sessions', 'users', 'panel_templates', 'panel_archives', 'login_attempts'] as $t) {
    $pdo->exec("DROP TABLE IF EXISTS $t");
}
foreach (glob(dirname(__DIR__, 2) . '/draggle-state/schema-*') as $f) {
    unlink($f);
}

$failures = 0;
$count = 0;
function check($cond, $label)
{
    global $failures, $count;
    $count++;
    if ($cond) {
        echo "  ok   $label\n";
    } else {
        $failures++;
        echo "  FAIL $label\n";
    }
}

function http($method, $url, $token = null, $body = null)
{
    $headers = ["Content-Type: application/json"];
    if ($token) {
        $headers[] = "Authorization: Bearer $token";
    }
    $ctx = stream_context_create(['http' => [
        'method' => $method,
        'header' => implode("\r\n", $headers),
        'content' => $body === null ? '' : json_encode($body),
        'ignore_errors' => true,
    ]]);
    $raw = file_get_contents($url, false, $ctx);
    preg_match('#HTTP/\S+ (\d+)#', $http_response_header[0] ?? '', $m);
    return ['status' => (int) ($m[1] ?? 0), 'body' => json_decode($raw, true), 'raw' => $raw];
}

function uuid()
{
    $d = random_bytes(16);
    $d[6] = chr(ord($d[6]) & 0x0f | 0x40);
    $d[8] = chr(ord($d[8]) & 0x3f | 0x80);
    return vsprintf('%s%s-%s-%s-%s-%s%s%s', str_split(bin2hex($d), 4));
}

$opSeq = 0;
function op($type, array $fields = [])
{
    global $opSeq;
    $opSeq++;
    return array_merge(['opId' => 'op-' . getmypid() . '-' . $opSeq, 'type' => $type], $fields);
}

function panel($id, $type = 'checklist', array $extra = [])
{
    return array_merge([
        'id' => $id,
        'type' => $type,
        'title' => "Panel $id",
        'todos' => [],
        'layoutDesktop' => ['left' => 100, 'top' => 100, 'width' => 400, 'height' => 300, 'zIndex' => 5],
    ], $extra);
}

function findPanel($items, $id)
{
    foreach ($items as $p) {
        if (($p['id'] ?? null) === $id) {
            return $p;
        }
    }
    return null;
}

// Schema via the old endpoints.
http('GET', "$base/auth.php?action=me");
http('GET', "$base/board.php?list=1");

// Users and sessions.
function makeUser(PDO $pdo, $email)
{
    $id = uuid();
    $token = bin2hex(random_bytes(32));
    $pdo->prepare("INSERT INTO users (id, email, password_hash) VALUES (?, ?, 'x')")->execute([$id, $email]);
    $pdo->prepare("INSERT INTO sessions (token, user_id) VALUES (?, ?)")->execute([$token, $id]);
    return ['id' => $id, 'token' => $token];
}
$alice = makeUser($pdo, 'alice@test.invalid');
$bob = makeUser($pdo, 'bob@test.invalid');
$carol = makeUser($pdo, 'carol@test.invalid');

echo "Old app create and save bump revisions\n";
$boardId = uuid();
$r = http('POST', "$base/board.php", $alice['token'], ['boardId' => $boardId, 'boardTitle' => 'Test', 'settings' => [], 'items' => [panel('a'), panel('b'), ['id' => 'shelf1', 'type' => 'shelf', 'title' => 'Shelf', 'items' => []]]]);
check($r['status'] === 200, 'old app creates a board');
$row = $pdo->query("SELECT rev, reset_rev FROM boards_app WHERE id = '$boardId'")->fetch();
check((int) $row['rev'] === 1 && (int) $row['reset_rev'] === 1, 'new board starts at rev 1');

echo "Full load\n";
$r = http('GET', "$base/sync.php?board=$boardId", $alice['token']);
check($r['status'] === 200 && $r['body']['full'] === true && count($r['body']['items']) === 3, 'full load returns all panels');
check($r['body']['access']['edit'] === true && $r['body']['access']['owner'] === true, 'owner can edit');
$rev = $r['body']['rev'];

echo "Access\n";
check(http('GET', "$base/sync.php?board=$boardId")['status'] === 401, 'private board needs login');
check(http('GET', "$base/sync.php?board=$boardId", $bob['token'])['status'] === 403, 'other user cannot view private board');
check(http('POST', "$base/sync.php?board=$boardId", $bob['token'], ['ops' => [op('delete_panel', ['panelId' => 'a'])]])['status'] === 403, 'other user cannot edit');
$pdo->prepare("INSERT INTO board_shares (board_id, user_id, created_at) VALUES (?, ?, NOW())")->execute([$boardId, $bob['id']]);
check(http('GET', "$base/sync.php?board=$boardId", $bob['token'])['body']['access']['edit'] === true, 'shared user can edit');
$pdo->exec("UPDATE boards_app SET is_public = 1 WHERE id = '$boardId'");
$r = http('GET', "$base/sync.php?board=$boardId", $carol['token']);
check($r['status'] === 200 && $r['body']['access']['edit'] === false, 'public board is view-only for others');
check(http('POST', "$base/sync.php?board=$boardId", $carol['token'], ['ops' => [op('delete_panel', ['panelId' => 'a'])]])['status'] === 403, 'public viewer cannot edit');

echo "Create, update, layout\n";
$create = op('create_panel', ['panel' => panel('c', 'note', ['content' => '<p>hi</p>'])]);
$r = http('POST', "$base/sync.php?board=$boardId", $alice['token'], ['ops' => [$create]]);
check($r['status'] === 200 && $r['body']['results'][0]['status'] === 'applied', 'create panel applies');
check($r['body']['rev'] === $rev + 1, 'board rev goes up by one');
$rev = $r['body']['rev'];
$r = http('POST', "$base/sync.php?board=$boardId", $alice['token'], ['ops' => [$create]]);
check($r['body']['results'][0]['status'] === 'duplicate' && $r['body']['rev'] === $rev, 'retried op is not applied twice');
$r = http('POST', "$base/sync.php?board=$boardId", $alice['token'], ['ops' => [op('create_panel', ['panel' => panel('c')])]]);
check($r['body']['results'][0]['reason'] === 'exists', 'creating an existing id is rejected');

$r = http('POST', "$base/sync.php?board=$boardId", $alice['token'], ['ops' => [op('update_content', ['panelId' => 'a', 'baseRev' => $rev, 'fields' => ['title' => 'Renamed', 'layoutDesktop' => ['left' => 9999], '_rev' => 999]])]]);
check($r['body']['results'][0]['status'] === 'applied', 'content update applies');
$p = findPanel($r['body']['panels'], 'a');
check($p['title'] === 'Renamed' && $p['layoutDesktop']['left'] === 100 && $p['_rev'] === $r['body']['rev'], 'content update ignores layout and metadata fields');
$rev = $r['body']['rev'];

$r = http('POST', "$base/sync.php?board=$boardId", $alice['token'], ['ops' => [op('update_layout', ['panelId' => 'a', 'layout' => ['left' => 250, 'top' => -50, 'width' => 500]])]]);
$p = findPanel($r['body']['panels'], 'a');
check($p['layoutDesktop']['left'] === 250 && $p['layoutDesktop']['top'] === 0 && $p['size']['width'] === 500 && $p['location']['left'] === 250, 'layout update writes every layout field the old app reads, clamped');
$rev = $r['body']['rev'];

echo "Conflicts\n";
// Phone and desktop both saw rev $rev. Phone changes todos, desktop changes the title: no conflict.
$base0 = $rev;
$r = http('POST', "$base/sync.php?board=$boardId", $bob['token'], ['ops' => [op('update_content', ['panelId' => 'a', 'baseRev' => $base0, 'fields' => ['todos' => [['id' => 't1', 'text' => 'phone']]]])]]);
check($r['body']['results'][0]['status'] === 'applied', 'phone edit applies');
$r = http('POST', "$base/sync.php?board=$boardId", $alice['token'], ['ops' => [op('update_content', ['panelId' => 'a', 'baseRev' => $base0, 'fields' => ['title' => 'Desktop title']])]]);
check($r['body']['results'][0]['status'] === 'applied', 'edits to different fields merge without a conflict');
$p = findPanel($r['body']['panels'], 'a');
check($p['title'] === 'Desktop title' && $p['todos'][0]['text'] === 'phone', 'both edits kept');
// Same field from a stale base: later save wins, earlier kept as a copy.
$r = http('POST', "$base/sync.php?board=$boardId", $alice['token'], ['ops' => [op('update_content', ['panelId' => 'a', 'baseRev' => $base0, 'fields' => ['todos' => [['id' => 't1', 'text' => 'desktop']]]])]]);
check($r['body']['results'][0]['status'] === 'conflict' && !empty($r['body']['results'][0]['copyId']), 'same field from a stale base is a conflict');
$copy = findPanel($r['body']['panels'], $r['body']['results'][0]['copyId']);
$p = findPanel($r['body']['panels'], 'a');
check($p['todos'][0]['text'] === 'desktop' && $copy && $copy['todos'][0]['text'] === 'phone' && str_ends_with($copy['title'], '(conflicting copy)'), 'later save wins and the earlier version is kept as a conflicting copy');
// Same value is not a conflict.
$r = http('POST', "$base/sync.php?board=$boardId", $alice['token'], ['ops' => [op('update_content', ['panelId' => 'a', 'baseRev' => $base0, 'fields' => ['todos' => [['id' => 't1', 'text' => 'desktop']]]])]]);
check($r['body']['results'][0]['status'] === 'applied', 'resending the same value is not a conflict');
$rev = $r['body']['rev'];

// One tab's own back-to-back edits from the same base never conflict.
$r = http('POST', "$base/sync.php?board=$boardId", $alice['token'], ['clientId' => 'tab-1', 'ops' => [
    op('update_content', ['panelId' => 'a', 'baseRev' => $rev, 'fields' => ['title' => 'First']]),
    op('update_content', ['panelId' => 'a', 'baseRev' => $rev, 'fields' => ['title' => 'Second']]),
]]);
check($r['body']['results'][1]['status'] === 'applied', 'two edits from one tab in a batch do not conflict');
$r = http('POST', "$base/sync.php?board=$boardId", $alice['token'], ['clientId' => 'tab-1', 'ops' => [op('update_content', ['panelId' => 'a', 'baseRev' => $rev, 'fields' => ['title' => 'Third']])]]);
check($r['body']['results'][0]['status'] === 'applied', 'a later edit from the same tab on an old base does not conflict');
$r = http('POST', "$base/sync.php?board=$boardId", $alice['token'], ['clientId' => 'tab-2', 'ops' => [op('update_content', ['panelId' => 'a', 'baseRev' => $rev, 'fields' => ['title' => 'Other tab']])]]);
check($r['body']['results'][0]['status'] === 'conflict', 'the same edit from another tab on an old base does conflict');
$rev = $r['body']['rev'];

echo "Delete and catch-up\n";
$r = http('POST', "$base/sync.php?board=$boardId", $alice['token'], ['ops' => [op('delete_panel', ['panelId' => 'b'])]]);
check($r['body']['deleted'] === ['b'], 'delete reports the deleted id');
$r2 = http('POST', "$base/sync.php?board=$boardId", $bob['token'], ['ops' => [op('update_content', ['panelId' => 'b', 'baseRev' => 1, 'fields' => ['title' => 'stale']])]]);
check($r2['body']['results'][0]['reason'] === 'deleted', 'a stale tab cannot edit a deleted panel');
$r2 = http('POST', "$base/sync.php?board=$boardId", $bob['token'], ['ops' => [op('create_panel', ['panel' => panel('b')])]]);
check($r2['body']['results'][0]['reason'] === 'deleted', 'a stale tab cannot bring a deleted panel back');
$r = http('GET', "$base/sync.php?board=$boardId&since=$rev", $bob['token']);
check($r['body']['full'] === false && in_array('b', $r['body']['deleted'], true) && count($r['body']['panels']) === 0, 'catch-up lists the delete and no unchanged panels');
$r = http('GET', "$base/sync.php?board=$boardId&since=" . ($rev - 1), $bob['token']);
check(findPanel($r['body']['panels'], 'a') !== null, 'catch-up returns panels changed since the given rev');

echo "Shelves and list items\n";
$r = http('POST', "$base/sync.php?board=$boardId", $alice['token'], ['ops' => [op('move_to_shelf', ['panelId' => 'c', 'shelfId' => 'shelf1'])]]);
check($r['body']['results'][0]['status'] === 'applied' && in_array('c', $r['body']['deleted'], true), 'move to shelf removes the panel from the canvas');
$shelf = findPanel($r['body']['panels'], 'shelf1');
check(count($shelf['items']) === 1 && $shelf['items'][0]['panel']['item']['content'] === '<p>hi</p>' && !isset($shelf['items'][0]['panel']['item']['_rev']), 'shelf holds the whole panel, without sync metadata');
$restored = $shelf['items'][0]['panel']['item'];
$r = http('POST', "$base/sync.php?board=$boardId", $alice['token'], ['ops' => [op('move_from_shelf', ['shelfId' => 'shelf1', 'entryIndex' => 0, 'entryId' => 'c', 'panel' => $restored, 'layout' => ['left' => 600, 'top' => 50]])]]);
check($r['body']['results'][0]['status'] === 'applied', 'move from shelf applies');
$p = findPanel($r['body']['panels'], 'c');
$shelf = findPanel($r['body']['panels'], 'shelf1');
check($p && $p['layoutDesktop']['left'] === 600 && count($shelf['items']) === 0, 'panel is back on the canvas and gone from the shelf');
check((int) $pdo->query("SELECT COUNT(*) FROM panel_tombstones WHERE board_id = '$boardId' AND panel_id = 'c'")->fetchColumn() === 0, 'restored panel is no longer marked deleted');

http('POST', "$base/sync.php?board=$boardId", $alice['token'], ['ops' => [op('create_panel', ['panel' => panel('d', 'checklist', ['todos' => []])])]]);
$r = http('POST', "$base/sync.php?board=$boardId", $alice['token'], ['ops' => [op('move_item', ['fromPanelId' => 'a', 'toPanelId' => 'd', 'itemId' => 't1', 'toIndex' => 0])]]);
check($r['body']['results'][0]['status'] === 'applied', 'move item between lists applies');
check(count(findPanel($r['body']['panels'], 'a')['todos']) === 0 && findPanel($r['body']['panels'], 'd')['todos'][0]['id'] === 't1', 'item moved, not copied');
http('POST', "$base/sync.php?board=$boardId", $alice['token'], ['ops' => [op('create_panel', ['panel' => panel('nest', 'checklist', ['todos' => [
    ['id' => 'n1', 'text' => 'Parent', 'subtasks' => [['id' => 's1', 'text' => 'Own subitem']]],
    ['id' => 'n2', 'text' => 'Other', 'subtasks' => []],
]])])]]);
$r = http('POST', "$base/sync.php?board=$boardId", $alice['token'], ['ops' => [op('move_item', ['fromPanelId' => 'nest', 'toPanelId' => 'd', 'itemId' => 'n1', 'intoItemId' => 'gone'])]]);
check($r['body']['results'][0]['status'] === 'rejected', 'moving into an item that is gone is refused');
$r = http('GET', "$base/sync.php?board=$boardId", $alice['token']);
check(count(findPanel($r['body']['items'], 'nest')['todos']) === 2, 'a refused move leaves the item where it was');
$r = http('POST', "$base/sync.php?board=$boardId", $alice['token'], ['ops' => [op('move_item', ['fromPanelId' => 'nest', 'toPanelId' => 'd', 'itemId' => 'n1', 'intoItemId' => 't1'])]]);
$into = findPanel($r['body']['panels'], 'd')['todos'];
check($r['body']['results'][0]['status'] === 'applied' && count($into) === 1 && array_slice(array_column($into[0]['subtasks'], 'id'), -2) === ['n1', 's1'], 'item becomes a subitem, followed by its own subitems');
check(array_column(findPanel($r['body']['panels'], 'nest')['todos'], 'id') === ['n2'], 'nested item left its old list');

echo "Board settings\n";
$r = http('POST', "$base/sync.php?board=$boardId", $bob['token'], ['ops' => [op('update_board', ['title' => 'Bob title', 'settings' => ['opacity' => 0.5, 'isPublic' => false]])]]);
check($r['body']['results'][0]['status'] === 'applied', 'shared user can change title and settings');
$row = $pdo->query("SELECT title, opacity, is_public FROM boards_app WHERE id = '$boardId'")->fetch();
check($row['title'] === 'Bob title' && (float) $row['opacity'] === 0.5 && (int) $row['is_public'] === 1, 'non-owner cannot change public access');

echo "Move to another board\n";
$board2 = uuid();
http('POST', "$base/board.php", $alice['token'], ['boardId' => $board2, 'boardTitle' => 'Second', 'settings' => [], 'items' => []]);
$r = http('POST', "$base/sync.php?board=$boardId", $alice['token'], ['ops' => [op('move_to_board', ['panelId' => 'd', 'targetBoardId' => $board2])]]);
check($r['body']['results'][0]['status'] === 'applied' && in_array('d', $r['body']['deleted'], true), 'move to board removes the panel here');
$r = http('GET', "$base/sync.php?board=$board2", $alice['token']);
check(findPanel($r['body']['items'], 'd') !== null && $r['body']['rev'] === 2, 'panel arrives on the other board, which gets a new rev');
$board3 = uuid();
http('POST', "$base/board.php", $carol['token'], ['boardId' => $board3, 'boardTitle' => 'Carol', 'settings' => [], 'items' => []]);
$r = http('POST', "$base/sync.php?board=$boardId", $alice['token'], ['ops' => [op('move_to_board', ['panelId' => 'a', 'targetBoardId' => $board3])]]);
check($r['body']['results'][0]['reason'] === 'target_denied', 'cannot move a panel to a board you cannot edit');

echo "Archive and restore\n";
http('POST', "$base/sync.php?board=$boardId", $alice['token'], ['ops' => [op('create_panel', ['panel' => panel('arch', 'note', ['title' => 'Archive me', 'content' => '<p>Findable words</p>'])])]]);
$r = http('POST', "$base/sync.php?board=$boardId", $alice['token'], ['ops' => [op('archive_panel', ['panelId' => 'arch'])]]);
$archiveId = $r['body']['results'][0]['archiveId'] ?? null;
check($r['body']['results'][0]['status'] === 'applied' && $archiveId && in_array('arch', $r['body']['deleted'], true), 'archive removes the panel and returns the archive id');
$row = $pdo->query("SELECT panel_title, search_text, board_id FROM panel_archives WHERE id = '$archiveId'")->fetch();
check($row && $row['panel_title'] === 'Archive me' && str_contains($row['search_text'], 'Findable words') && $row['board_id'] === $boardId, 'archive row has title, search text and board');
$r = http('POST', "$base/sync.php?board=$boardId", $bob['token'], ['ops' => [op('restore_archive', ['archiveId' => $archiveId])]]);
check($r['body']['results'][0]['reason'] === 'missing', "someone else cannot restore your archived panel");
$r = http('POST', "$base/sync.php?board=$boardId", $alice['token'], ['ops' => [op('restore_archive', ['archiveId' => $archiveId, 'layout' => ['left' => 700, 'top' => 20]])]]);
$p = findPanel($r['body']['panels'], 'arch');
check($r['body']['results'][0]['status'] === 'applied' && $p && $p['content'] === '<p>Findable words</p>' && $p['layoutDesktop']['left'] === 700, 'restore puts the panel back where asked');
check((int) $pdo->query("SELECT COUNT(*) FROM panel_archives WHERE id = '$archiveId'")->fetchColumn() === 0, 'restored panel leaves the archive');
check(http('POST', "$base/sync.php?board=$boardId", $alice['token'], ['ops' => [op('archive_panel', ['panelId' => 'shelf1'])]])['body']['results'][0]['reason'] === 'invalid', 'shelves cannot be archived');

echo "Old app save forces a reload\n";
$r = http('GET', "$base/sync.php?board=$boardId", $alice['token']);
$before = $r['body']['rev'];
$items = $r['body']['items'];
$r = http('PUT', "$base/board.php?id=$boardId", $alice['token'], ['boardTitle' => 'Old app', 'settings' => [], 'items' => $items]);
check($r['status'] === 200, 'old app save works');
$r = http('GET', "$base/sync.php?board=$boardId&since=$before", $alice['token']);
check($r['body']['full'] === true && $r['body']['rev'] === $before + 1, 'a client behind an old-app save gets the whole board');
$r2 = http('GET', "$base/sync.php?board=$boardId&since=" . $r['body']['rev'], $alice['token']);
check($r2['body']['full'] === false, 'an up-to-date client gets a delta again');

echo "A rejected op does not block the rest of the batch\n";
$r = http('GET', "$base/sync.php?board=$boardId", $alice['token']);
$revBefore = $r['body']['rev'];
$big = str_repeat('x', 600000);
$r = http('POST', "$base/sync.php?board=$boardId", $alice['token'], ['ops' => [
    op('update_content', ['panelId' => 'a', 'baseRev' => $revBefore, 'fields' => ['title' => 'In batch']]),
    op('update_content', ['panelId' => 'a', 'baseRev' => $revBefore, 'fields' => ['content' => $big]]),
]]);
check($r['body']['results'][0]['status'] === 'applied' && $r['body']['results'][1]['reason'] === 'too_large', 'an oversized panel is rejected');
check($r['body']['rev'] === $revBefore + 1, 'the rest of the batch still applies in one revision');

echo "Concurrent saves never interleave\n";
$r = http('GET', "$base/sync.php?board=$boardId", $alice['token']);
$start = $r['body']['rev'];
$mh = curl_multi_init();
$handles = [];
for ($i = 0; $i < 8; $i++) {
    $ch = curl_init("$base/sync.php?board=$boardId");
    curl_setopt_array($ch, [
        CURLOPT_POST => true,
        CURLOPT_RETURNTRANSFER => true,
        CURLOPT_HTTPHEADER => ['Content-Type: application/json', 'Authorization: Bearer ' . $alice['token']],
        CURLOPT_POSTFIELDS => json_encode(['ops' => [op('create_panel', ['panel' => panel("par$i")])]]),
    ]);
    curl_multi_add_handle($mh, $ch);
    $handles[] = $ch;
}
do {
    curl_multi_exec($mh, $running);
    curl_multi_select($mh);
} while ($running);
$revs = [];
foreach ($handles as $ch) {
    $revs[] = json_decode(curl_multi_getcontent($ch), true)['rev'] ?? null;
}
sort($revs);
check($revs === range($start + 1, $start + 8), 'eight parallel saves get eight distinct revisions');
$r = http('GET', "$base/sync.php?board=$boardId", $alice['token']);
$found = 0;
for ($i = 0; $i < 8; $i++) {
    $found += findPanel($r['body']['items'], "par$i") ? 1 : 0;
}
check($found === 8, 'no parallel save was lost');

echo "Format upgrade and undo\n";
$upId = uuid();
http('POST', "$base/board.php", $alice['token'], ['boardId' => $upId, 'boardTitle' => 'Upgrade', 'settings' => [], 'items' => [
    panel('u1', 'checklist', ['todos' => [['id' => 't1', 'text' => 'One', 'checked' => true]]]),
    panel('u2', 'note', ['content' => '<p>Hello <b>world</b></p>']),
]]);
$r = http('GET', "$base/sync.php?board=$upId", $alice['token']);
$rev0 = $r['body']['rev'];
$up = [
    ['id' => 'u1', 'type' => 'list', 'title' => 'Panel u1', 'style' => 'checklist', 'todos' => [['id' => 't1', 'text' => 'One', 'checked' => true]], 'layoutDesktop' => ['left' => 9999, 'top' => 9999, 'width' => 1, 'height' => 1, 'zIndex' => 1]],
    ['id' => 'u2', 'type' => 'note', 'title' => 'Panel u2', 'doc' => ['type' => 'doc', 'content' => [['type' => 'paragraph', 'content' => [['type' => 'text', 'text' => 'Hello world']]]]]],
];
check(http('POST', "$base/sync.php?board=$upId&action=upgrade", $alice['token'], ['baseRev' => $rev0 - 1, 'items' => $up])['status'] === 409, 'an upgrade based on an old revision is refused');
check(http('POST', "$base/sync.php?board=$upId&action=upgrade", $alice['token'], ['baseRev' => $rev0, 'items' => [$up[0]]])['status'] === 400, 'an upgrade that drops a panel is refused');
check(http('POST', "$base/sync.php?board=$upId&action=upgrade", $alice['token'], ['baseRev' => $rev0, 'items' => [$up[0], $up[0]]])['status'] === 400, 'an upgrade that repeats a panel is refused');
$extra = $up;
$extra[] = panel('u3');
check(http('POST', "$base/sync.php?board=$upId&action=upgrade", $alice['token'], ['baseRev' => $rev0, 'items' => $extra])['status'] === 400, 'an upgrade that adds a panel is refused');
check(http('POST', "$base/sync.php?board=$upId&action=upgrade", $carol['token'], ['baseRev' => $rev0, 'items' => $up])['status'] === 403, 'someone who cannot edit cannot upgrade');
$r = http('POST', "$base/sync.php?board=$upId&action=upgrade", $alice['token'], ['baseRev' => $rev0, 'items' => $up]);
check($r['status'] === 200 && $r['body']['rev'] === $rev0 + 1 && !empty($r['body']['snapshotId']), 'the upgrade applies and keeps a snapshot');
$g = http('GET', "$base/sync.php?board=$upId", $alice['token']);
$u1 = findPanel($g['body']['items'], 'u1');
check($u1['type'] === 'list' && $u1['style'] === 'checklist' && ($u1['layoutDesktop']['left'] ?? null) === 100, 'panels take the new shape but keep their positions');
check(($g['body']['settings']['format'] ?? null) === 2, 'the board is marked as format 2');
check(http('GET', "$base/sync.php?board=$upId&since=$rev0", $alice['token'])['body']['full'] === true, 'other devices reload the whole board');
check(http('POST', "$base/sync.php?board=$upId&action=upgrade", $alice['token'], ['baseRev' => $rev0 + 1, 'items' => $up])['status'] === 409, 'a board is only upgraded once');
$r = http('PUT', "$base/board.php?id=$upId", $alice['token'], ['boardTitle' => 'Upgrade', 'settings' => [], 'items' => []]);
check($r['status'] === 409 && !empty($r['body']['upgraded']), 'the old app cannot overwrite an upgraded board');
check(count(http('GET', "$base/sync.php?board=$upId", $alice['token'])['body']['items']) === 2, 'the upgraded panels are still there');
$l = http('GET', "$base/board.php?list=1&include=content", $alice['token']);
$content = '';
foreach ($l['body']['boards'] as $b) {
    if ($b['id'] === $upId) $content = $b['content'];
}
check(strpos($content, 'Hello world') !== false, 'search reads the new note format');
$snaps = http('GET', "$base/sync.php?board=$upId&action=snapshots", $alice['token'])['body']['snapshots'];
check(count($snaps) === 1 && $snaps[0]['reason'] === 'upgrade', 'the snapshot is listed');
check(http('GET', "$base/sync.php?board=$upId&action=snapshots", $carol['token'])['status'] === 404, 'other people cannot list snapshots');
$r = http('POST', "$base/sync.php?board=$upId&action=restore", $alice['token'], ['snapshotId' => $snaps[0]['id']]);
check($r['status'] === 200 && !empty($r['body']['snapshotId']), 'the upgrade can be undone');
$g = http('GET', "$base/sync.php?board=$upId", $alice['token']);
check(findPanel($g['body']['items'], 'u1')['type'] === 'checklist' && empty($g['body']['settings']['format']), 'undo puts the old panels back');
check(findPanel($g['body']['items'], 'u2')['content'] === '<p>Hello <b>world</b></p>', 'undo keeps old content exactly');
$snaps = http('GET', "$base/sync.php?board=$upId&action=snapshots", $alice['token'])['body']['snapshots'];
check(count($snaps) === 1 && $snaps[0]['reason'] === 'before-restore', 'the undo can itself be undone');
check(http('POST', "$base/sync.php?board=$boardId&action=restore", $alice['token'], ['snapshotId' => $snaps[0]['id']])['status'] === 404, "a snapshot cannot be put on a different board");

echo "\n$count checks, $failures failed\n";
exit($failures ? 1 : 0);
