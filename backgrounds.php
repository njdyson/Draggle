<?php
header('Content-Type: application/json');

$dir = __DIR__ . '/Backgrounds';
$allowed = ['jpg', 'jpeg', 'png', 'gif', 'webp'];
$items = [];

if (is_dir($dir)) {
    $files = scandir($dir);
    foreach ($files as $file) {
        if ($file === '.' || $file === '..') continue;
        $ext = strtolower(pathinfo($file, PATHINFO_EXTENSION));
        if (!in_array($ext, $allowed, true)) continue;
        $label = pathinfo($file, PATHINFO_FILENAME);
        $items[] = [
            'file' => $file,
            'label' => $label
        ];
    }
}

usort($items, function($a, $b) {
    return strcasecmp($a['label'], $b['label']);
});

echo json_encode(['backgrounds' => $items]);
