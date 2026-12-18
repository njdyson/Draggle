/* Persistence module: save/load board data */
(function (window, $) {
    function normalizeHexColor(value) {
        if (!value) return '#303030';
        var trimmed = value.toString().trim();
        if (/^rgb/i.test(trimmed)) {
            var parts = trimmed.match(/(\d+),\s*(\d+),\s*(\d+)/);
            if (parts && parts.length === 4) {
                return '#' + [parts[1], parts[2], parts[3]].map(function (num) {
                    var hex = parseInt(num, 10).toString(16);
                    return hex.length === 1 ? '0' + hex : hex;
                }).join('');
            }
        }
        if (!/^#/.test(trimmed)) trimmed = '#' + trimmed;
        return trimmed;
    }

    function clampNumber(value, min, max, fallback) {
        var num = parseFloat(value);
        if (isNaN(num)) return fallback;
        return Math.min(max, Math.max(min, num));
    }

    function ensureId(value, prefix) {
        if (value) return value;
        return (prefix || 'id') + '-' + Date.now() + '-' + Math.random().toString(36).slice(2, 8);
    }

    function escapeAttr(value) {
        return String(value == null ? '' : value).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
    }

    function serializeSubtasks($todo) {
        var subtasks = [];
        $todo.find('.subtask').each(function () {
            var sub = $(this);
            subtasks.push({
                id: sub.attr('id'),
                text: sub.find('.editable').text(), // Changed to .text() to avoid html encoding issues, or keep .html() if rich text needed. Let's keep existing pattern but ensure we capture the data.
                // Wait, original was .html(). Let's stick to .html() for consistency unless we want plain text. 
                // The issue is duplication. Let's look at original again.
                // text: sub.find('.editable').html(),
                text: sub.find('.editable').html(),
                checked: sub.find('.todo-checkbox').is(':checked'),
                dueDate: sub.data('due-date') || '',
                description: sub.data('description') || ''
            });
        });
        return subtasks;
    }

    function serializeTodos($panel) {
        var todoItems = [];
        $panel.find('.todo-item').each(function () {
            var todoItem = $(this);
            todoItems.push({
                id: todoItem.attr('id'),
                text: todoItem.find('.todo-content .editable').html(),
                checked: todoItem.find('.todo-content .todo-checkbox').is(':checked'),
                description: todoItem.data('description') || '',
                date: todoItem.data('date') || '',
                subtasks: serializeSubtasks(todoItem)
            });
        });
        return todoItems;
    }

    function getCurrentSettings() {
        var mode = $('body').attr('data-background-mode') || 'image';
        var currentBackgroundUrl = $('body').css('background-image') || '';
        var backgroundAttr = $('body').attr('data-background-file') || '';
        var match = /\"([^"]+)\"|\(([^)]+)\)/.exec(currentBackgroundUrl);
        var backgroundPath = backgroundAttr || (match && (match[1] || match[2])) || '';
        var backgroundFile = backgroundPath.split('/').pop().replace(/["')]/g, '');
        var opacity = (window.App && typeof window.App.panel_opacity === 'number')
            ? window.App.panel_opacity
            : (parseFloat($('.panel').not('.image-panel').first().css('opacity')) || 0.9);
        var fontSize = parseInt(getComputedStyle(document.body).fontSize, 10) || 15;
        var $title = $('.editable-title');
        var showTitle = $title.length ? $title.is(':visible') : true;
        if ($('.title-input').length) {
            showTitle = true;
        }
        // On mobile the title can be visually hidden; default to showing it when saving to avoid persisting "hidden"
        if ($('body').hasClass('mobile-ui')) {
            showTitle = true;
        }
        var backgroundColor = normalizeHexColor($('body').attr('data-background-color') || $('body').css('background-color'));
        var isPublic = !!(window.App && window.App.isPublic);
        var isDefault = !!(window.App && window.App.isDefault);
        var theme = (window.App && window.App.theme) || $('body').attr('data-theme') || 'dark';
        return {
            backgroundMode: mode,
            background: backgroundFile || '',
            backgroundColor: backgroundColor,
            opacity: opacity,
            fontSize: fontSize,
            showTitle: !!showTitle,
            isPublic: isPublic,
            isDefault: isDefault,
            theme: theme
        };
    }

    // Expose current settings helper for other modules
    window.getCurrentSettings = getCurrentSettings;

    function getPanelLayout($panel) {
        var left = Math.max(0, Math.round(parseFloat($panel.css('left')) || 0));
        var top = Math.max(0, Math.round(parseFloat($panel.css('top')) || 0));
        var width = Math.max(0, Math.round($panel.outerWidth()));
        var height = Math.max(0, Math.round($panel.outerHeight()));
        var zIndex = parseInt($panel.css('z-index'), 10) || 0;
        return {
            left: left,
            top: top,
            width: width,
            height: height,
            zIndex: zIndex
        };
    }

    function setLayoutsForItem(item, $panel, layout) {
        var storedDesktop = $panel ? ($panel.data('layout-desktop') || null) : null;
        var isMobileUi = $('body').hasClass('mobile-ui');
        var primary = layout;
        if (isMobileUi && storedDesktop) {
            primary = storedDesktop;
        } else if ($panel) {
            $panel.data('layout-desktop', layout);
        }

        item.layoutDesktop = primary;
        item.location = { top: primary.top, left: primary.left };
        item.size = { width: primary.width, height: primary.height };
        item.zIndex = primary.zIndex;
    }

    function getItemLayoutForMode(item) {
        var fallback = {
            top: (item.location && item.location.top) || 0,
            left: (item.location && item.location.left) || 0,
            width: (item.size && item.size.width) || 400,
            height: (item.size && item.size.height) || 300,
            zIndex: item.zIndex || 0
        };
        if (item.layoutDesktop) {
            return normalizeLayout(item.layoutDesktop, fallback);
        }
        return fallback;
    }

    function normalizeLayout(layout, fallback) {
        if (!layout) return fallback;
        return {
            top: layout.top != null ? layout.top : fallback.top,
            left: layout.left != null ? layout.left : fallback.left,
            width: layout.width != null ? layout.width : fallback.width,
            height: layout.height != null ? layout.height : fallback.height,
            zIndex: layout.zIndex != null ? layout.zIndex : fallback.zIndex
        };
    }

    // Centralized background applier so UI/load/save stay in sync
    window.applyBoardBackground = function (settings) {
        var opts = settings || {};
        var mode = opts.backgroundMode === 'color' ? 'color' : 'image';
        var color = normalizeHexColor(opts.backgroundColor || $('body').attr('data-background-color') || '#303030');
        var background = opts.background || '';
        var $body = $('body');
        var isMobileUI = $body.hasClass('mobile-ui');
        var allowImages = !isMobileUI;
        var effectiveMode = allowImages ? mode : 'color';

        if (effectiveMode === 'color') {
            $body.css({
                'background-image': 'none',
                'background-color': color
            });
            document.documentElement.style.setProperty('--initial-background', 'none');
            document.documentElement.style.setProperty('--background-color', color);
            try {
                localStorage.setItem('lastBackgroundMode', 'color');
                localStorage.setItem('lastBackgroundColor', color);
                localStorage.removeItem('lastBackground');
            } catch (e) { }
        } else {
            if (background && allowImages) {
                var url = 'url("Backgrounds/' + background + '")';
                $body.css({ 'background-image': url, 'background-color': color });
                document.documentElement.style.setProperty('--initial-background', url);
                try { localStorage.setItem('lastBackground', background); } catch (e) { }
            } else {
                $body.css({ 'background-image': 'none', 'background-color': color });
                document.documentElement.style.removeProperty('--initial-background');
            }
            document.documentElement.style.setProperty('--background-color', color);
            try {
                localStorage.setItem('lastBackgroundMode', 'image');
                localStorage.setItem('lastBackgroundColor', color);
            } catch (e) { }
        }

        $body.attr('data-background-mode', mode);
        $body.attr('data-background-color', color);
        $body.attr('data-background-file', background || '');

        // Keep mobile shell in sync with the background color (mobile uses color-only)
        try {
            var $mobileShell = $('#mobile-shell');
            if ($mobileShell.length) {
                $mobileShell.css({
                    'background-color': color,
                    'background-image': 'none'
                });
            }
        } catch (e) { }
    };

    window.applyBoardTheme = function (theme) {
        var value = theme === 'light' ? 'light' : 'dark';
        var $body = $('body');
        $body.removeClass('theme-light theme-dark').addClass('theme-' + value);
        $body.attr('data-theme', value);
        window.App = window.App || {};
        window.App.theme = value;
    };

    // Helper to serialize a single panel element
    function serializePanelInner($panel) {
        if (!$panel || !$panel.length) return null;
        var layout = getPanelLayout($panel);
        var item = {
            id: $panel.attr('id'),
            title: $panel.find('.panel-title').val(),
            panelBg: $panel.data('panel-bg') || ''
        };
        var lastShelfId = $panel.data('last-shelf-id');
        if (lastShelfId && !$panel.hasClass('shelf-panel')) {
            item.lastShelfId = lastShelfId;
        }
        var contentLocked = !!$panel.data('content-locked');
        if (contentLocked) {
            item.contentLocked = true;
        }

        if ($panel.hasClass('checklist')) {
            item.type = 'checklist';
            item.todos = serializeTodos($panel);
        } else if ($panel.hasClass('list-panel')) {
            item.type = 'list';
            item.listStyle = $panel.hasClass('list-unordered') ? 'unordered' : 'ordered';
            item.todos = serializeTodos($panel);
        } else if ($panel.hasClass('note')) {
            item.type = 'note';
            item.content = $panel.find('.ql-editor').html() || $panel.find('.note-body').html() || '';
        } else if ($panel.hasClass('table-panel')) {
            item.type = 'table';
            item.content = $panel.find('table').html();
        } else if ($panel.hasClass('process-panel')) {
            item.type = 'process';
            item.showNumbers = !$panel.hasClass('process-hide-numbers');
            var steps = [];
            $panel.find('.process-list li').each(function () {
                steps.push({
                    id: $(this).find('.process-item').attr('id') || '',
                    text: $(this).find('.process-item').text() || '',
                    description: $(this).find('.process-description').text() || '',
                    time: $(this).data('time') || $(this).find('.process-time').text() || ''
                });
            });
            item.steps = steps;
        } else if ($panel.hasClass('qa-panel')) {
            item.type = 'qna';
            var qaItems = [];
            $panel.find('.qa-list li').each(function () {
                qaItems.push({
                    id: $(this).find('.qa-question').attr('id') || '',
                    question: $(this).find('.qa-question').text() || '',
                    answer: $(this).find('.qa-answer').text() || ''
                });
            });
            item.qa = qaItems;
        } else if ($panel.hasClass('links-panel')) {
            item.type = 'links';
            var links = [];
            $panel.find('.link-item').each(function () {
                links.push({
                    id: $(this).attr('id'),
                    title: $(this).text(),
                    url: $(this).data('url') || '',
                    newTab: !!$(this).data('newTab')
                });
            });
            item.links = links;
        } else if ($panel.hasClass('image-panel')) {
            item.type = 'image';
            var imageUrl = ($panel.data('image-url') || $panel.attr('data-image-url') || $panel.find('.image-url-input').val() || $panel.find('.image-preview').attr('src') || '').toString().trim();
            item.url = imageUrl;
            item.hideUrl = !!($panel.data('image-controls-hidden') || $panel.hasClass('image-controls-hidden') || $panel.attr('data-image-controls-hidden') === 'true');
            item.caption = $panel.find('.image-caption').html() || '';
            item.hideCaption = !!($panel.data('image-caption-hidden') || $panel.hasClass('image-caption-hidden') || $panel.attr('data-image-caption-hidden') === 'true');
        } else if ($panel.hasClass('shelf-panel')) {
            item.type = 'shelf';
            var items = [];
            $panel.find('.shelf-item').each(function () {
                var $li = $(this);
                var noteData = $li.data('note');
                var processData = $li.data('process');
                var panelData = $li.data('panel');
                if (panelData) {
                    items.push({ kind: 'panel', panel: panelData, title: panelData.title || panelData.type || 'Panel' });
                } else if (processData) {
                    items.push({ kind: 'process', process: processData, title: processData.title || 'Process' });
                } else if (noteData) {
                    items.push({ kind: 'note', note: noteData, title: noteData.title || 'Note' });
                }
            });
            item.items = items;
        } else {
            return null;
        }

        setLayoutsForItem(item, $panel, layout);
        return item;
    }

    window.serializePanel = serializePanelInner;

    // Collect board data and return an object
    window.collectBoardData = function () {
        var titleText = ($("#canvasTitle").text() || '').trim();
        if (!titleText) {
            titleText = ($('.title-input').val() || '').trim();
        }
        window.App = window.App || {};
        var cachedTitle = (window.App.boardTitle || '').toString().trim();
        var safeTitle = titleText || cachedTitle || 'Board';
        window.App.boardTitle = safeTitle;
        var boardData = {
            boardTitle: safeTitle,
            boardId: window.boardID || '',
            settings: getCurrentSettings(),
            items: []
        };

        // Iterate over all panels
        $('.panel').each(function () {
            var item = serializePanelInner($(this));
            if (item) {
                boardData.items.push(item);
            }
        });

        return boardData;
    };

    // JSON string helper for download flow
    window.collectBoardDataJson = function () {
        return JSON.stringify(collectBoardData(), null, 2);
    };

    // Save to file
    window.saveTextFile = function () {
        var data = collectBoardData();
        data.settings = data.settings || {};
        data.settings.isDefault = false; // Exports should never force-import a default board
        var text = JSON.stringify(data, null, 2);
        var filename = $("#canvasTitle").text() + ".json";
        localStorage.setItem('lastLoadedBoard', filename);
        var blob = new Blob([text], { type: "application/json;charset=utf-8" });
        var url = URL.createObjectURL(blob);
        var a = document.createElement("a");
        a.href = url; a.download = filename;
        document.body.appendChild(a); a.click(); document.body.removeChild(a);
        URL.revokeObjectURL(url);
    };

    // Stored panel data is turned into HTML by string templates below, so clean it
    // first: HTML fragments go through DOMPurify (keeps formatting, drops scripts and
    // event handlers), and values that end up inside attributes lose quote and angle
    // characters so they cannot break out of the attribute.
    var ATTR_KEYS = /^(id|.*Id|dueDate|due|time|panelBg|bg|color|colour|url|href|src|listStyle|type|kind|mode)$/;
    function cleanString(key, value) {
        if (typeof value !== 'string') return value;
        if (key && ATTR_KEYS.test(key)) {
            return value.replace(/["'<>`]/g, '');
        }
        if (/<[a-z!\/]/i.test(value) && window.DOMPurify) {
            return purifyHtml(value);
        }
        return value;
    }
    var PURIFY_OPTS = { ADD_ATTR: ['contenteditable', 'tabindex', 'spellcheck'] };
    function purifyHtml(html) {
        // Table rows parsed on their own lose their <tr>/<td> tags, so parse them
        // inside a <table> and hand back just the table's contents.
        if (/^\s*<(tbody|thead|tfoot|tr|td|th|colgroup|col|caption)\b/i.test(html)) {
            var frag = window.DOMPurify.sanitize('<table>' + html + '</table>',
                Object.assign({ RETURN_DOM_FRAGMENT: true }, PURIFY_OPTS));
            var table = frag.querySelector('table');
            return table ? table.innerHTML : '';
        }
        return window.DOMPurify.sanitize(html, PURIFY_OPTS);
    }
    function sanitizeItemData(obj, depth) {
        if (!obj || typeof obj !== 'object' || (depth || 0) > 12) return obj;
        Object.keys(obj).forEach(function (key) {
            var v = obj[key];
            if (typeof v === 'string') {
                obj[key] = cleanString(Array.isArray(obj) ? '' : key, v);
            } else if (v && typeof v === 'object') {
                sanitizeItemData(v, (depth || 0) + 1);
            }
        });
        return obj;
    }
    window.sanitizeItemData = sanitizeItemData;

    function createPanelFromItem(item, options) {
        if (!item || !item.type) return '';
        sanitizeItemData(item);
        var opts = options || {};
        var panelHtml = '';
        var panelId = opts.forceNewId ? ensureId('', item.type || 'panel') : ensureId(item.id, item.type || 'panel');
        item.id = panelId;
        var layout = getItemLayoutForMode(item);
        var left = clampNumber(layout.left, 0, 20000, 0);
        var top = clampNumber(layout.top, 0, 20000, 0);
        var width = clampNumber(layout.width, 200, 4000, 400);
        var height = clampNumber(layout.height, 150, 3000, 300);
        var zIndex = parseInt(layout.zIndex, 10) || 0;
        var posOverride = opts.position || null;
        if (posOverride) {
            var posLeft = (typeof posOverride.left === 'number') ? posOverride.left : posOverride.x;
            var posTop = (typeof posOverride.top === 'number') ? posOverride.top : posOverride.y;
            if (typeof posLeft === 'number') left = clampNumber(posLeft, 0, 20000, 0);
            if (typeof posTop === 'number') top = clampNumber(posTop, 0, 20000, 0);
        }
        if (opts.size) {
            if (typeof opts.size.width === 'number') width = clampNumber(opts.size.width, 200, 4000, 400);
            if (typeof opts.size.height === 'number') height = clampNumber(opts.size.height, 150, 3000, 300);
        }
        if (typeof opts.zIndex === 'number') {
            zIndex = opts.zIndex;
        }
        layout = { left: left, top: top, width: width, height: height, zIndex: zIndex };

        if (item.type === 'checklist') {
            var listItemsHtml = '';
            (item.todos || []).forEach(function (todo) {
                var tid = ensureId(todo.id, 'todo');
                var todoCheckedAttr = todo.checked ? 'checked' : '';
                var todoCompletedClass = todo.checked ? ' completed' : '';
                var subtasksHtml = '';
                if (Array.isArray(todo.subtasks)) {
                    todo.subtasks.forEach(function (sub) {
                        var sid = ensureId(sub.id, 'subtask');
                        var subCheckedAttr = sub.checked ? 'checked' : '';
                        var subCompletedClass = sub.checked ? ' completed' : '';
                        var dueAttr = sub.dueDate ? ` data-due-date="${sub.dueDate}"` : ' data-due-date=""';
                        subtasksHtml += `<li class="subtask${subCompletedClass}" id="${sid}"${dueAttr}><input type="checkbox" class="todo-checkbox" ${subCheckedAttr}/><span class="editable" contenteditable="true" tabindex="-1">${sub.text || ''}</span></li>`;
                    });
                } else if (typeof todo.subtasks === 'string') {
                    subtasksHtml = todo.subtasks;
                }
                listItemsHtml += `<li class='todo-item' id='${tid}'>` +
                    `<div class="todo-content${todoCompletedClass}"><input type="checkbox" class="todo-checkbox" ${todoCheckedAttr}/>` +
                    `<span class="editable">${todo.text || ''}</span>` +
                    `<div class="due-by">${todo.date || ''}</div></div>` +
                    `<ul class='subtasks'>${subtasksHtml}</ul></li>`;
            });
            panelHtml = `<div class="panel checklist" id="${panelId}" style="left:${left}px; top:${top}px; width:${width}px; height:${height}px;${zIndex ? ' z-index:' + zIndex + ';' : ''}">` +
                `<div class="handle"></div><div class="corner-buttons"><button class="panel-settings" aria-label="Panel settings">Settings</button></div>` +
                `<input type="text" class="panel-title" value="${item.title || ''}" onfocus="this.select()" onkeyup="if(event.keyCode==13) {this.blur();}">` +
                `<ul class="todo-list">${listItemsHtml}</ul><input type="text" class="todo-input" placeholder="Add new todo"/></div>`;
        } else if (item.type === 'list') {
            var listItemsHtml = '';
            (item.todos || []).forEach(function (todo) {
                var tid = ensureId(todo.id, 'todo');
                var subtasksHtml = '';
                if (Array.isArray(todo.subtasks)) {
                    todo.subtasks.forEach(function (sub) {
                        var sid = ensureId(sub.id, 'subtask');
                        var dueAttr = sub.dueDate ? ` data-due-date="${sub.dueDate}"` : ' data-due-date=""';
                        subtasksHtml += `<li class="subtask" id="${sid}"${dueAttr}><span class="editable" contenteditable="true" tabindex="-1">${sub.text || ''}</span></li>`;
                    });
                } else if (typeof todo.subtasks === 'string') {
                    subtasksHtml = todo.subtasks;
                }
                listItemsHtml += `<li class='todo-item' id='${tid}'>` +
                    `<div class="todo-content">` +
                    `<span class="editable">${todo.text || ''}</span>` +
                    `<div class="due-by">${todo.date || ''}</div></div>` +
                    `<ol class='subtasks'>${subtasksHtml}</ol></li>`;
            });
            panelHtml = `<div class="panel list-panel" id="${panelId}" style="left:${left}px; top:${top}px; width:${width}px; height:${height}px;${zIndex ? ' z-index:' + zIndex + ';' : ''}">` +
                `<div class="handle"></div><div class="corner-buttons"><button class="panel-settings" aria-label="Panel settings">Settings</button></div>` +
                `<input type="text" class="panel-title" value="${item.title || ''}" onfocus="this.select()" onkeyup="if(event.keyCode==13) {this.blur();}">` +
                `<ol class="todo-list">${listItemsHtml}</ol><input type="text" class="todo-input" placeholder="Add new item"/></div>`;
        } else if (item.type === 'note') {
            var editorId = (panelId || 'note') + '-editor';
            panelHtml = `<div class="panel note" id="${panelId}" style="left:${left}px; top:${top}px; width:${width}px; height:${height}px;${zIndex ? ' z-index:' + zIndex + ';' : ''}">` +
                `<div class="handle"></div><div class="corner-buttons"><button class="panel-settings" aria-label="Panel settings">Settings</button></div>` +
                `<input type="text" class="panel-title" value="${item.title || ''}" onfocus="this.select()" onkeyup="if(event.keyCode==13) {this.blur();}">` +
                `<div id="${editorId}" class="note-editor">${item.content || ''}</div></div>`;
        } else if (item.type === 'table') {
            panelHtml = `<div class="panel table-panel" id="${panelId}" style="left:${left}px; top:${top}px; width:${width}px; height:${height}px;${zIndex ? ' z-index:' + zIndex + ';' : ''}">` +
                `<div class="handle"></div><div class="corner-buttons"><button class="panel-settings" aria-label="Panel settings">Settings</button></div>` +
                `<input type="text" class="panel-title" value="${item.title || ''}" onfocus="this.select()" onkeyup="if(event.keyCode==13) {this.blur();}">` +
                `<div class="table-container"><table class="editable-table">${item.content || '<tr><th></th></tr>'}</table></div></div>`;
        } else if (item.type === 'links') {
            var linksHtml = '';
            (item.links || []).forEach(function (link) {
                var lid = ensureId(link.id, 'link');
                var newTabAttr = link.newTab ? 'data-new-tab="true"' : '';
                var isInternal = false;
                if (window.Links && window.Links.isInternal && window.Links.isInternal(link.url)) isInternal = true;
                var internalClass = isInternal ? ' internal-link' : '';
                linksHtml += `<li class="link-item${internalClass}" id="${lid}" data-url="${link.url || ''}" ${newTabAttr}>${link.title || ''}</li>`;
            });
            panelHtml = `<div class="panel links-panel" id="${panelId}" style="left:${left}px; top:${top}px; width:${width}px; height:${height}px;${zIndex ? ' z-index:' + zIndex + ';' : ''}">` +
                `<div class="handle"></div><div class="corner-buttons"><button class="panel-settings" aria-label="Panel settings">Settings</button></div>` +
                `<input type="text" class="panel-title" value="${item.title || ''}" onfocus="this.select()" onkeyup="if(event.keyCode==13) {this.blur();}">` +
                `<ol class="link-list">${linksHtml}</ol>` +
                `<button class="add-link-button">+</button>` +
                `</div>`;
        } else if (item.type === 'image') {
            var imageUrl = item.url || '';
            var safeUrl = escapeAttr(imageUrl);
            var urlAttr = safeUrl ? ` data-image-url="${safeUrl}"` : '';
            var hiddenAttr = item.hideUrl ? ' data-image-controls-hidden="true"' : '';
            var hiddenClass = item.hideUrl ? ' image-controls-hidden' : '';
            var captionHiddenAttr = item.hideCaption ? ' data-image-caption-hidden="true"' : '';
            var captionHiddenClass = item.hideCaption ? ' image-caption-hidden' : '';
            var imgAttr = safeUrl ? ` src="${safeUrl}"` : '';
            var inputValue = safeUrl ? ` value="${safeUrl}"` : '';
            var captionHtml = item.caption || '';
            panelHtml = `<div class="panel image-panel${hiddenClass}${captionHiddenClass}" id="${panelId}"${urlAttr}${hiddenAttr}${captionHiddenAttr} style="left:${left}px; top:${top}px; width:${width}px; height:${height}px;${zIndex ? ' z-index:' + zIndex + ';' : ''}">` +
                `<div class="handle"></div><div class="corner-buttons"><button class="panel-settings" aria-label="Panel settings">Settings</button></div>` +
                `<input type="text" class="panel-title" value="${item.title || ''}" onfocus="this.select()" onkeyup="if(event.keyCode==13) {this.blur();}">` +
                `<div class="image-panel-controls">` +
                `<input type="text" class="image-url-input" placeholder="Paste image URL"${inputValue}>` +
                `<button type="button" class="image-url-apply">Load</button>` +
                `</div>` +
                `<div class="image-panel-preview">` +
                `<img class="image-preview" alt="Image preview"${imgAttr}>` +
                `<div class="image-placeholder">Paste image URL</div>` +
                `</div>` +
                `<div class="image-caption" contenteditable="true" data-placeholder="Caption..." spellcheck="true">${captionHtml}</div>` +
                `</div>`;
        } else if (item.type === 'shelf') {
            panelHtml = `<div class="panel shelf-panel" id="${panelId}" style="left:${left}px; top:${top}px; width:${width}px; height:${height}px;${zIndex ? ' z-index:' + zIndex + ';' : ''}">` +
                `<div class="handle"></div><div class="corner-buttons"><button class="panel-settings" aria-label="Panel settings">Settings</button></div>` +
                `<input type="text" class="panel-title" value="${item.title || ''}" onfocus="this.select()" onkeyup="if(event.keyCode==13) {this.blur();}">` +
                `<ol class="shelf-list"></ol>` +
                `</div>`;
        } else if (item.type === 'process') {
            var stepsHtml = '';
            (item.steps || []).forEach(function (step) {
                var sid = ensureId(step.id, 'process');
                var stepTime = step.time || '';
                stepsHtml += `<li data-time="${escapeAttr(stepTime)}"><div class="process-row"><span class="process-item" id="${sid}">${step.text || ''}</span><div class="process-time">${stepTime}</div></div><div class="process-description">${step.description || ''}</div></li>`;
            });
            var processClasses = 'panel process-panel' + (item.showNumbers === false ? ' process-hide-numbers' : '');
            panelHtml = `<div class="${processClasses}" id="${panelId}" style="left:${left}px; top:${top}px; width:${width}px; height:${height}px;${zIndex ? ' z-index:' + zIndex + ';' : ''}">` +
                `<div class="handle"></div><div class="corner-buttons"><button class="panel-settings" aria-label="Panel settings">Settings</button></div>` +
                `<input type="text" class="panel-title" value="${item.title || ''}" onfocus="this.select()" onkeyup="if(event.keyCode==13) {this.blur();}">` +
                `<ol class="process-list">${stepsHtml}</ol>` +
                `<input type="text" class="process-input" placeholder="Add new step"/>` +
                `</div>`;
        } else if (item.type === 'qna') {
            var qaHtml = '';
            (item.qa || []).forEach(function (entry) {
                var qid = ensureId(entry.id, 'qa');
                qaHtml += `<li><div class="qa-row"><span class="qa-question" id="${qid}">${entry.question || ''}</span></div><div class="qa-answer">${entry.answer || ''}</div></li>`;
            });
            panelHtml = `<div class="panel qa-panel" id="${panelId}" style="left:${left}px; top:${top}px; width:${width}px; height:${height}px;${zIndex ? ' z-index:' + zIndex + ';' : ''}">` +
                `<div class="handle"></div><div class="corner-buttons"><button class="panel-settings" aria-label="Panel settings">Settings</button></div>` +
                `<input type="text" class="panel-title" value="${item.title || ''}" onfocus="this.select()" onkeyup="if(event.keyCode==13) {this.blur();}">` +
                `<ol class="qa-list">${qaHtml}</ol>` +
                `<input type="text" class="qa-input" placeholder="Add a question"/>` +
                `</div>`;
        }

        if (panelHtml && window.Panels && typeof Panels.createPanel === 'function') {
            Panels.createPanel(panelHtml, panelId);
            var $panel = $('#' + panelId);
            if ($panel.length) {
                $panel.data('layout-desktop', layout);
                if (item.lastShelfId) {
                    $panel.data('last-shelf-id', item.lastShelfId);
                }
                if (item.contentLocked) {
                    if (typeof window.applyPanelContentLock === 'function') {
                        window.applyPanelContentLock($panel, true, { silent: true });
                    } else {
                        $panel.data('content-locked', true).addClass('content-locked');
                    }
                }
                if (item.type === 'image' && typeof window.setImagePanelUrl === 'function') {
                    window.setImagePanelUrl($panel, item.url || '', { silent: true, skipInputUpdate: true });
                }
                if (item.type === 'image' && typeof window.setImagePanelControlsHidden === 'function') {
                    window.setImagePanelControlsHidden($panel, !!item.hideUrl, { silent: true });
                }
                if (item.type === 'image' && typeof window.setImagePanelCaptionHidden === 'function') {
                    window.setImagePanelCaptionHidden($panel, !!item.hideCaption, { silent: true });
                }
            }
        }

        if (item.type === 'checklist') {
            (item.todos || []).forEach(function (todo) {
                var tid = todo.id;
                if (!tid) return;
                var $todo = $('#' + tid);
                $todo.data('description', todo.description || '');
                $todo.data('date', todo.date || '');
                if (Array.isArray(todo.subtasks)) {
                    todo.subtasks.forEach(function (sub) {
                        if (!sub.id) return;
                        var $s = $('#' + sub.id);
                        if (sub.dueDate) {
                            $s.data('due-date', sub.dueDate);
                            if (!$s.find('.due-by').length) $s.append('<div class="due-by">' + sub.dueDate + '</div>');
                        }
                        if (sub.description) $s.data('description', sub.description).attr('data-description', sub.description);
                    });
                }
            });
        } else if (item.type === 'list') {
            (item.todos || []).forEach(function (todo) {
                var tid = todo.id;
                if (!tid) return;
                var $todo = $('#' + tid);
                $todo.data('description', todo.description || '');
                $todo.data('date', todo.date || '');
                if (Array.isArray(todo.subtasks)) {
                    todo.subtasks.forEach(function (sub) {
                        if (!sub.id) return;
                        var $s = $('#' + sub.id);
                        if (sub.dueDate) {
                            $s.data('due-date', sub.dueDate);
                            if (!$s.find('.due-by').length) $s.append('<div class="due-by">' + sub.dueDate + '</div>');
                        }
                        if (sub.description) $s.data('description', sub.description).attr('data-description', sub.description);
                    });
                }
            });
        } else if (item.type === 'note') {
            var eid = (item.id || 'note') + '-editor';
            var selector = '#' + eid;
            if (window.Quill && $(selector).length) {
                var toolbarOptions = [[{ 'header': 1 }, { 'header': 2 }, 'bold', 'italic', 'underline', 'strike', { 'color': [] }],
                [{ 'list': 'bullet' }, { 'list': 'ordered' }]];
                var quill = new Quill(selector, {
                    modules: { toolbar: toolbarOptions },
                    placeholder: 'Content...',
                    theme: 'snow'
                });
                if (item.content) {
                    quill.clipboard.dangerouslyPasteHTML(item.content);
                }
            }
        } else if (item.type === 'process') {
            (item.steps || []).forEach(function (step) {
                var sid = step.id;
                if (!sid) return;
                var $li = $('#' + sid).closest('li');
                if (!$li.length) return;
                var timeVal = step.time || '';
                $li.data('time', timeVal);
                if (timeVal) {
                    $li.attr('data-time', timeVal);
                } else {
                    $li.removeAttr('data-time');
                }
                var $row = $li.find('.process-row');
                if (!$row.length) {
                    $row = $('<div class="process-row"></div>');
                    var $item = $li.find('.process-item').first();
                    if ($item.length) {
                        $row.append($item);
                    }
                    var $existingTime = $li.find('.process-time').first();
                    if ($existingTime.length) {
                        $row.append($existingTime);
                    }
                    $li.prepend($row);
                }
                var $time = $row.find('.process-time');
                if (!$time.length) {
                    $time = $('<div class="process-time"></div>').appendTo($row);
                }
                $time.text(timeVal);
            });
        } else if (item.type === 'shelf') {
            var $shelf = $('#' + item.id);
            var $list = $shelf.find('.shelf-list');
            var shelfItems = item.items || item.notes || [];
            shelfItems.forEach(function (entry) {
                var kind = entry && entry.kind;
                var noteData = entry && (entry.note || (kind === 'note' ? entry : null));
                var processData = entry && (entry.process || (kind === 'process' ? entry : null));
                var panelData = entry && (entry.panel || (kind === 'panel' ? entry : null));
                var title = (entry && entry.title) ||
                    (noteData && noteData.title) ||
                    (processData && processData.title) ||
                    (panelData && (panelData.title || panelData.type)) ||
                    'Panel';
                var $li = $('<li class="shelf-item"></li>');
                if (noteData) $li.data('note', noteData);
                if (processData) $li.data('process', processData);
                if (panelData) $li.data('panel', panelData);
                var incompleteCount = 0;
                if (panelData && window.Shelf && typeof window.Shelf.getChecklistIncompleteCount === 'function') {
                    incompleteCount = window.Shelf.getChecklistIncompleteCount(panelData);
                }
                if (window.Shelf && typeof window.Shelf.applyItemDisplay === 'function') {
                    window.Shelf.applyItemDisplay($li, title, incompleteCount);
                } else {
                    $li.text(title);
                }
                $list.append($li);
            });
            if (window.Shelf && typeof window.Shelf.initPanel === 'function') {
                window.Shelf.initPanel($shelf);
            }
        } else if (item.type === 'links' && window.Links && typeof window.Links.initPanel === 'function') {
            var $linksPanel = $('#' + panelId);
            window.Links.initPanel($linksPanel);
        }

        if (item.panelBg) {
            var $bgPanel = $('#' + item.id);
            $bgPanel.css('background-color', item.panelBg).data('panel-bg', item.panelBg);
            if ($bgPanel.hasClass('image-panel') && typeof window.applyImagePanelOpacity === 'function') {
                window.applyImagePanelOpacity($bgPanel);
            }
        }
        if (item.type === 'list' && item.listStyle === 'unordered') {
            $('#' + item.id).addClass('list-unordered');
        }

        return panelId;
    }

    window.createPanelFromItem = createPanelFromItem;

    // Load board data
    window.loadBoardFromData = function (boardData) {
        if (!boardData) return;

        // Clear existing panels
        $('.panel').remove();

        if (boardData.boardTitle) $("#canvasTitle").text(boardData.boardTitle);
        window.App = window.App || {};
        if (boardData.boardTitle) {
            window.App.boardTitle = boardData.boardTitle;
        } else {
            window.App.boardTitle = ($("#canvasTitle").text() || '').trim() || window.App.boardTitle || '';
        }
        if (typeof window.isNewBoard !== 'undefined') {
            window.isNewBoard = !boardData.boardId;
        }
        if (typeof window.lastSavedBoardId !== 'undefined' && boardData.boardId) {
            window.lastSavedBoardId = boardData.boardId;
        }
        if (boardData.revision && typeof window.boardRevision !== 'undefined') {
            if (typeof window.setBoardRevision === 'function') {
                window.setBoardRevision(boardData.revision);
            } else {
                window.boardRevision = boardData.revision;
            }
        }
        if (boardData.settings && typeof boardData.settings.isDefault === 'boolean') {
            window.App = window.App || {};
            window.App.isDefault = !!boardData.settings.isDefault;
        } else {
            window.App = window.App || {};
            if (typeof window.App.isDefault === 'undefined') window.App.isDefault = false;
        }
        if (typeof window.updateBoardAccess === 'function') {
            var accessMeta = {};
            if (typeof boardData.isOwner !== 'undefined') {
                accessMeta.isOwner = !!boardData.isOwner;
            }
            if (typeof boardData.isShared !== 'undefined') {
                accessMeta.isShared = !!boardData.isShared;
            }
            if (boardData.settings && typeof boardData.settings.isPublic !== 'undefined') {
                accessMeta.isPublic = !!boardData.settings.isPublic;
            }
            if (Object.keys(accessMeta).length) {
                window.updateBoardAccess(accessMeta);
            }
        }

        // Apply settings if present
        var panelOpacity = null;
        if (boardData.settings) {
            if (typeof window.applyBoardTheme === 'function') {
                window.applyBoardTheme(boardData.settings.theme || 'dark');
            }
            applyBoardBackground({
                backgroundMode: boardData.settings.backgroundMode,
                background: boardData.settings.background,
                backgroundColor: boardData.settings.backgroundColor
            });
            if (typeof boardData.settings.opacity === 'number') {
                panelOpacity = boardData.settings.opacity;
            }
            if (boardData.settings.fontSize) {
                document.documentElement.style.setProperty('--body-font-size', boardData.settings.fontSize + 'px');
            }
            var showTitle = true;
            if (typeof boardData.settings.showTitle === 'boolean') {
                showTitle = boardData.settings.showTitle;
            }
            $('.editable-title').toggle(showTitle);
            window.App = window.App || {};
            if (typeof boardData.settings.isPublic === 'boolean') {
                window.App.isPublic = boardData.settings.isPublic;
            }
        } else {
            window.App = window.App || {};
            window.App.isPublic = false;
            if (typeof window.applyBoardTheme === 'function') {
                window.applyBoardTheme('dark');
            }
        }

        var items = boardData.items || [];
        items.forEach(function (item) {
            createPanelFromItem(item);
        });

        if (typeof panelOpacity === 'number') {
            if (typeof window.applyPanelOpacity === 'function') {
                window.applyPanelOpacity(panelOpacity);
            } else {
                $('.panel').css('opacity', panelOpacity);
                window.App = window.App || {};
                window.App.panel_opacity = panelOpacity;
            }
        }

        // Sync completed styling for restored checked boxes (supports both new and legacy data)
        $('.todo-checkbox:checked').each(function () {
            $(this).parent().addClass('completed');
        });

        // Update backgrounds list in case new options were added at runtime
        window.App = window.App || {};
        if (window.App.backgrounds) {
            window.App.backgrounds = [
                'Auora.jpg',
                'Bridge.jpg',
                'Jagged.jpg',
                'Mist.jpg',
                'Rice.jpg',
                'Road.jpg',
                'Storm.jpg',
                'Valley.jpg',
                'Yosemite.jpg'
            ];
        }

        // Re-init behaviours
        if (window.Panels && typeof Panels.init === 'function') Panels.init();
        if (window.Tables && typeof Tables.init === 'function') Tables.init();
        if (window.ContextMenus && typeof ContextMenus.init === 'function') ContextMenus.init();
        if (window.UI && typeof UI.init === 'function') UI.init();
        if (typeof window.refreshAllDueDates === 'function') window.refreshAllDueDates();
    };

})(window, jQuery);
