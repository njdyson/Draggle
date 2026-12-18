/* Context Menus module: todo/process/subtask context menus */
(function (window, $) {
    var ContextMenus = {};
    function isReadOnly() {
        return !!(window.isBoardReadOnly && window.isBoardReadOnly());
    }

    function guardReadOnly(e) {
        if (!isReadOnly()) return false;
        if (e) {
            e.preventDefault();
            e.stopPropagation();
        }
        $('.context-menu').remove();
        return true;
    }

    function positionContextMenu($menu, left, top, padding) {
        if (!$menu || !$menu.length) return;
        var pad = (typeof padding === 'number' && !isNaN(padding)) ? padding : 8;
        var menuWidth = $menu.outerWidth() || 0;
        var menuHeight = $menu.outerHeight() || 0;
        var $win = $(window);
        var viewportLeft = $win.scrollLeft();
        var viewportTop = $win.scrollTop();
        var viewportRight = viewportLeft + $win.width();
        var viewportBottom = viewportTop + $win.height();
        var minLeft = viewportLeft + pad;
        var minTop = viewportTop + pad;
        var maxLeft = viewportRight - menuWidth - pad;
        var maxTop = viewportBottom - menuHeight - pad;
        if (maxLeft < minLeft) maxLeft = minLeft;
        if (maxTop < minTop) maxTop = minTop;
        var clampedLeft = Math.min(maxLeft, Math.max(minLeft, left));
        var clampedTop = Math.min(maxTop, Math.max(minTop, top));
        $menu.css({ top: clampedTop + 'px', left: clampedLeft + 'px' });
    }

    function escapeHtml(value) {
        return String(value || '')
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;');
    }

    function escapeAttr(value) {
        return escapeHtml(value).replace(/"/g, '&quot;').replace(/'/g, '&#39;');
    }

    function makeId(prefix) {
        return (prefix || 'item') + '-' + Date.now() + '-' + Math.random().toString(36).slice(2, 6);
    }

    function applyPanelBackground($panel, color) {
        if (!color) {
            $panel.css('background-color', '');
            $panel.removeData('panel-bg');
            if ($panel.hasClass('image-panel') && typeof window.applyImagePanelOpacity === 'function') {
                window.applyImagePanelOpacity($panel);
            }
            if (typeof window.scheduleAutosave === 'function') window.scheduleAutosave();
            return;
        }
        $panel.css('background-color', color);
        $panel.data('panel-bg', color);
        if ($panel.hasClass('image-panel') && typeof window.applyImagePanelOpacity === 'function') {
            window.applyImagePanelOpacity($panel);
        }
        if (typeof window.scheduleAutosave === 'function') window.scheduleAutosave();
    }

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

    function getPanelColorValue($panel) {
        if (!$panel || !$panel.length) return '#303030';
        var stored = $panel.data('panel-bg') || '';
        var computed = $panel.css('background-color') || '';
        return normalizeHexColor(stored || computed || '#303030');
    }

    var colorPickerPresets = [
        // Row 1 — grays
        '#303030', '#4a4a4a', '#6b6b6b', '#8b8b8b', '#aaaaaa', '#cccccc', '#ffffff',
        // Row 2 — warm
        '#4a1a1a', '#8b2500', '#cc4400', '#e87830', '#f5a623', '#f7dc6f', '#fdf2c0',
        // Row 3 — cool
        '#1a2a4a', '#1e3a6e', '#2980b9', '#5dade2', '#76d7ea', '#a3e4d7', '#d5f5e3',
        // Row 4 — accents
        '#4a1a4a', '#7d3c98', '#a569bd', '#2e7d32', '#4caf50', '#80cbc4', '#f48fb1'
    ];

    function openPanelColorPicker($panel) {
        if (!$panel || !$panel.length) return;
        var panelId = $panel.attr('id');
        if (!panelId) return;
        closePanelColorPicker();

        var currentColor = getPanelColorValue($panel);
        var offset = $panel.offset() || { left: 0, top: 0 };
        var pWidth = $panel.outerWidth() || 0;
        var pHeight = $panel.outerHeight() || 0;
        var pickerW = 224;
        var pickerH = 210;
        var left = Math.round(offset.left + (pWidth / 2) - (pickerW / 2));
        var top = Math.round(offset.top + (pHeight / 2) - (pickerH / 2));
        // Keep on screen
        left = Math.max(8, Math.min(left, window.innerWidth - pickerW - 8));
        top = Math.max(8, Math.min(top, window.innerHeight - pickerH - 8));

        var swatchesHtml = colorPickerPresets.map(function (c) {
            var sel = (c.toLowerCase() === currentColor.toLowerCase()) ? ' panel-color-selected' : '';
            return '<div class="panel-color-swatch' + sel + '" data-color="' + c + '" style="background:' + c + '"></div>';
        }).join('');

        var $overlay = $('<div class="panel-color-picker-overlay" data-panel-id="' + panelId + '">' +
            '<div class="panel-color-swatches">' + swatchesHtml + '</div>' +
            '<div class="panel-color-custom">' +
                '<input type="text" class="panel-color-hex" value="' + currentColor + '" maxlength="7" spellcheck="false">' +
            '</div>' +
        '</div>');

        $overlay.css({ left: left + 'px', top: top + 'px' });
        $('body').append($overlay);
    }

    function closePanelColorPicker() {
        $('.panel-color-picker-overlay').remove();
    }

    // Swatch click
    $(document).on('click', '.panel-color-swatch', function (e) {
        e.stopPropagation();
        var color = $(this).data('color');
        var panelId = $(this).closest('.panel-color-picker-overlay').data('panelId');
        var $panel = panelId ? $('#' + panelId) : null;
        if ($panel && $panel.length) {
            applyPanelBackground($panel, color);
        }
        closePanelColorPicker();
    });

    // Hex input — apply on Enter
    $(document).on('keydown', '.panel-color-hex', function (e) {
        if (e.key === 'Enter') {
            e.preventDefault();
            var val = $(this).val().trim();
            if (val && !/^#/.test(val)) val = '#' + val;
            if (/^#[0-9a-fA-F]{3,6}$/.test(val)) {
                var panelId = $(this).closest('.panel-color-picker-overlay').data('panelId');
                var $panel = panelId ? $('#' + panelId) : null;
                if ($panel && $panel.length) {
                    applyPanelBackground($panel, val);
                }
            }
            closePanelColorPicker();
        } else if (e.key === 'Escape') {
            closePanelColorPicker();
        }
    });

    // Close picker when clicking outside
    $(document).on('mousedown', function (e) {
        if ($('.panel-color-picker-overlay').length && !$(e.target).closest('.panel-color-picker-overlay').length) {
            closePanelColorPicker();
        }
    });

    function htmlToMarkdown(html) {
        if (!html) return '';
        var parser = new DOMParser();
        var doc = parser.parseFromString(html, 'text/html');

        function normalizeText(text) {
            return text.replace(/\s+/g, ' ');
        }

        function serializeChildren(node, context) {
            var parts = [];
            node.childNodes.forEach(function (child) {
                parts.push(serializeNode(child, context));
            });
            return parts.join('');
        }

        function serializeList(node, context, ordered) {
            var index = 1;
            var out = '';
            node.childNodes.forEach(function (child) {
                if (!child.tagName || child.tagName.toLowerCase() !== 'li') return;
                var prefix = ordered ? (index + '. ') : '- ';
                var content = serializeChildren(child, { indent: (context.indent || '') + '  ' });
                content = content.replace(/\n+$/g, '');
                out += (context.indent || '') + prefix + content + '\n';
                index += 1;
            });
            return out + '\n';
        }

        function serializeNode(node, context) {
            context = context || {};
            if (node.nodeType === Node.TEXT_NODE) {
                return normalizeText(node.nodeValue || '');
            }
            if (node.nodeType !== Node.ELEMENT_NODE) return '';

            var tag = node.tagName.toLowerCase();
            switch (tag) {
                case 'strong':
                case 'b':
                    return '**' + serializeChildren(node, context).trim() + '**';
                case 'em':
                case 'i':
                    return '*' + serializeChildren(node, context).trim() + '*';
                case 'u':
                    return '__' + serializeChildren(node, context).trim() + '__';
                case 'code':
                    if (node.parentElement && node.parentElement.tagName.toLowerCase() === 'pre') {
                        return node.textContent || '';
                    }
                    return '`' + (node.textContent || '').trim() + '`';
                case 'pre':
                    return '```\n' + (node.textContent || '').replace(/\n+$/g, '') + '\n```\n\n';
                case 'h1':
                    return '# ' + serializeChildren(node, context).trim() + '\n\n';
                case 'h2':
                    return '## ' + serializeChildren(node, context).trim() + '\n\n';
                case 'h3':
                    return '### ' + serializeChildren(node, context).trim() + '\n\n';
                case 'blockquote':
                    var quote = serializeChildren(node, context).trim().split('\n').map(function (line) {
                        return '> ' + line;
                    }).join('\n');
                    return quote + '\n\n';
                case 'a':
                    var href = node.getAttribute('href') || '';
                    var text = serializeChildren(node, context).trim() || href;
                    return '[' + text + '](' + href + ')';
                case 'ul':
                    return serializeList(node, context, false);
                case 'ol':
                    return serializeList(node, context, true);
                case 'li':
                    return serializeChildren(node, context);
                case 'br':
                    return '\n';
                case 'p':
                    return serializeChildren(node, context).trim() + '\n\n';
                case 'div':
                    return serializeChildren(node, context) + '\n';
                default:
                    return serializeChildren(node, context);
            }
        }

        var output = serializeChildren(doc.body, { indent: '' });
        return output.replace(/\n{3,}/g, '\n\n').trim() + '\n';
    }

    function bindLongPress(selector, onTrigger) {
        $(document).on('touchstart.ctx', selector, function (e) {
            var touch = e.originalEvent.touches && e.originalEvent.touches[0];
            if (!touch) return;
            var $target = $(this);
            var existing = $target.data('longpressTimer');
            if (existing) clearTimeout(existing);
            $target.data('longpressFired', false);
            var timer = setTimeout(function () {
                $target.data('longpressFired', true);
                onTrigger($target[0], touch);
            }, 550);
            $target.data('longpressTimer', timer);
        });

        $(document).on('touchend.ctx touchmove.ctx touchcancel.ctx', selector, function (e) {
            var $target = $(this);
            var timer = $target.data('longpressTimer');
            if (timer) clearTimeout(timer);
            $target.removeData('longpressTimer');
            if ($target.data('longpressFired')) {
                e.preventDefault();
                e.stopPropagation();
                $target.data('longpressFired', false);
            }
        });
    }

    function duplicatePanel(panelId) {
        var $panel = $('#' + panelId);
        if (!$panel.length) return;

        var left = (parseFloat($panel.css('left')) || 0) + 10;
        var top = (parseFloat($panel.css('top')) || 0) + 10;
        var grid = (window.App && typeof window.App.grid_size === 'number') ? window.App.grid_size : 0;
        if (grid > 0) {
            left = Math.round(left / grid) * grid;
            top = Math.round(top / grid) * grid;
        }
        var width = $panel.outerWidth();
        var height = $panel.outerHeight();
        var panelBg = $panel.data('panel-bg') || '';
        var isContentLocked = !!$panel.data('content-locked');
        var title = $panel.find('.panel-title').val() || '';
        var panelHtml = '';
        var newId = '';
        var imageUrl = '';
        var isImageUrlHidden = false;
        var isImageCaptionHidden = false;

        if ($panel.hasClass('checklist')) {
            newId = makeId('checklist');
            var listItemsHtml = '';
            $panel.find('.todo-item').each(function () {
                var $todo = $(this);
                var todoId = makeId('todo');
                var todoText = escapeHtml($todo.find('.todo-content .editable').text());
                var todoDate = $todo.data('date') || $todo.find('.due-by').text() || '';
                var todoDescription = $todo.data('description') || '';
                var todoChecked = $todo.find('.todo-content .todo-checkbox').is(':checked');
                var todoCompletedClass = todoChecked ? ' completed' : '';
                var todoCheckedAttr = todoChecked ? 'checked' : '';

                var subtasksHtml = '';
                $todo.find('.subtask').each(function () {
                    var $sub = $(this);
                    var subId = makeId('subtask');
                    var subText = escapeHtml($sub.find('.editable').text());
                    var subChecked = $sub.find('.todo-checkbox').is(':checked');
                    var subCheckedAttr = subChecked ? 'checked' : '';
                    var subCompletedClass = subChecked ? ' completed' : '';
                    var subDue = $sub.data('due-date') || '';
                    subtasksHtml += `<li class="subtask${subCompletedClass}" id="${subId}" data-due-date="${escapeAttr(subDue)}">` +
                        `<input type="checkbox" class="todo-checkbox" ${subCheckedAttr}/>` +
                        `<span class="editable" contenteditable="true" tabindex="-1">${subText}</span></li>`;
                });

                listItemsHtml += `<li class='todo-item' id='${todoId}' data-description="${escapeAttr(todoDescription)}" data-date="${escapeAttr(todoDate)}">` +
                    `<div class="todo-content${todoCompletedClass}"><input type="checkbox" class="todo-checkbox" ${todoCheckedAttr}/>` +
                    `<span class="editable">${todoText}</span>` +
                    `<div class="due-by">${escapeHtml(todoDate)}</div></div>` +
                    `<ul class='subtasks'>${subtasksHtml}</ul></li>`;
            });

            panelHtml = `<div class="panel checklist" id="${newId}" style="left:${left}px; top:${top}px; width:${width}px; height:${height}px;">` +
                `<div class="handle"></div><div class="corner-buttons"><button class="panel-settings" aria-label="Panel settings">Settings</button></div>` +
                `<input type="text" class="panel-title" value="${escapeAttr(title)}" onfocus="this.select()" onkeyup="if(event.keyCode==13) {this.blur();}">` +
                `<ul class="todo-list">${listItemsHtml}</ul><input type="text" class="todo-input" placeholder="Add new todo"/></div>`;
        } else if ($panel.hasClass('list-panel')) {
            newId = makeId('list');
            var listUnordered = $panel.hasClass('list-unordered');
            var listItemsHtml = '';
            $panel.find('.todo-item').each(function () {
                var $todo = $(this);
                var todoId = makeId('todo');
                var todoText = escapeHtml($todo.find('.todo-content .editable').text());
                var todoDate = $todo.data('date') || $todo.find('.due-by').text() || '';
                var todoDescription = $todo.data('description') || '';
                var subtasksHtml = '';
                $todo.find('.subtask').each(function () {
                    var $sub = $(this);
                    var subId = makeId('subtask');
                    var subText = escapeHtml($sub.find('.editable').text());
                    var subDue = $sub.data('due-date') || '';
                    subtasksHtml += `<li class="subtask" id="${subId}" data-due-date="${escapeAttr(subDue)}">` +
                        `<span class="editable" contenteditable="true" tabindex="-1">${subText}</span></li>`;
                });

                listItemsHtml += `<li class='todo-item' id='${todoId}' data-description="${escapeAttr(todoDescription)}" data-date="${escapeAttr(todoDate)}">` +
                    `<div class="todo-content">` +
                    `<span class="editable">${todoText}</span>` +
                    `<div class="due-by">${escapeHtml(todoDate)}</div></div>` +
                    `<ol class='subtasks'>${subtasksHtml}</ol></li>`;
            });

            panelHtml = `<div class="panel list-panel${listUnordered ? ' list-unordered' : ''}" id="${newId}" style="left:${left}px; top:${top}px; width:${width}px; height:${height}px;">` +
                `<div class="handle"></div><div class="corner-buttons"><button class="panel-settings" aria-label="Panel settings">Settings</button></div>` +
                `<input type="text" class="panel-title" value="${escapeAttr(title)}" onfocus="this.select()" onkeyup="if(event.keyCode==13) {this.blur();}">` +
                `<ol class="todo-list">${listItemsHtml}</ol><input type="text" class="todo-input" placeholder="Add new item"/></div>`;
        } else if ($panel.hasClass('note')) {
            newId = makeId('note');
            var editorId = newId + '-editor';
            var content = $panel.find('.ql-editor').html() || '';
            panelHtml = `<div class="panel note" id="${newId}" style="left:${left}px; top:${top}px; width:${width}px; height:${height}px;">` +
                `<div class="handle"></div><div class="corner-buttons"><button class="panel-settings" aria-label="Panel settings">Settings</button></div>` +
                `<input type="text" class="panel-title" value="${escapeAttr(title)}" onfocus="this.select()" onkeyup="if(event.keyCode==13) {this.blur();}">` +
                `<div id="${editorId}" class="note-editor">${content}</div></div>`;
        } else if ($panel.hasClass('table-panel')) {
            newId = makeId('table');
            var tableHtml = $panel.find('table').html() || '<tr><th></th></tr>';
            panelHtml = `<div class="panel table-panel" id="${newId}" style="left:${left}px; top:${top}px; width:${width}px; height:${height}px;">` +
                `<div class="handle"></div><div class="corner-buttons"><button class="panel-settings" aria-label="Panel settings">Settings</button></div>` +
                `<input type="text" class="panel-title" value="${escapeAttr(title)}" onfocus="this.select()" onkeyup="if(event.keyCode==13) {this.blur();}">` +
                `<div class="table-container"><table class="editable-table">${tableHtml}</table></div></div>`;
        } else if ($panel.hasClass('process-panel')) {
            newId = makeId('process');
            var stepsHtml = '';
            $panel.find('.process-list li').each(function () {
                var $li = $(this);
                var stepText = escapeHtml($li.find('.process-item').text());
                var stepDescription = escapeHtml($li.find('.process-description').text());
                var stepTime = $li.data('time') || $li.find('.process-time').text() || '';
                var stepId = makeId('process');
                stepsHtml += `<li data-time="${escapeAttr(stepTime)}"><div class="process-row"><span class="process-item" id="${stepId}">${stepText}</span><div class="process-time">${escapeHtml(stepTime)}</div></div><div class="process-description">${stepDescription}</div></li>`;
            });
            var processClasses = 'panel process-panel' + ($panel.hasClass('process-hide-numbers') ? ' process-hide-numbers' : '');
            panelHtml = `<div class="${processClasses}" id="${newId}" style="left:${left}px; top:${top}px; width:${width}px; height:${height}px;">` +
                `<div class="handle"></div><div class="corner-buttons"><button class="panel-settings" aria-label="Panel settings">Settings</button></div>` +
                `<input type="text" class="panel-title" value="${escapeAttr(title)}" onfocus="this.select()" onkeyup="if(event.keyCode==13) {this.blur();}">` +
                `<ol class="process-list">${stepsHtml}</ol>` +
                `<input type="text" class="process-input" placeholder="Add new step"/></div>`;
        } else if ($panel.hasClass('qa-panel')) {
            newId = makeId('qna');
            var qaHtml = '';
            $panel.find('.qa-list li').each(function () {
                var $li = $(this);
                var questionText = escapeHtml($li.find('.qa-question').text());
                var answerText = escapeHtml($li.find('.qa-answer').text());
                var qaId = makeId('qa');
                qaHtml += `<li><div class="qa-row"><span class="qa-question" id="${qaId}">${questionText}</span></div><div class="qa-answer">${answerText}</div></li>`;
            });
            panelHtml = `<div class="panel qa-panel" id="${newId}" style="left:${left}px; top:${top}px; width:${width}px; height:${height}px;">` +
                `<div class="handle"></div><div class="corner-buttons"><button class="panel-settings" aria-label="Panel settings">Settings</button></div>` +
                `<input type="text" class="panel-title" value="${escapeAttr(title)}" onfocus="this.select()" onkeyup="if(event.keyCode==13) {this.blur();}">` +
                `<ol class="qa-list">${qaHtml}</ol>` +
                `<input type="text" class="qa-input" placeholder="Add a question"/></div>`;
        } else if ($panel.hasClass('links-panel')) {
            newId = makeId('links');
            var linksHtml = '';
            $panel.find('.link-item').each(function () {
                var $link = $(this);
                var linkId = makeId('link');
                var linkTitle = escapeHtml($link.text());
                var linkUrl = escapeAttr($link.data('url') || '');
                var newTab = $link.data('newTab') ? 'data-new-tab="true"' : '';
                linksHtml += `<li class="link-item" id="${linkId}" data-url="${linkUrl}" ${newTab}>${linkTitle}</li>`;
            });
            panelHtml = `<div class="panel links-panel" id="${newId}" style="left:${left}px; top:${top}px; width:${width}px; height:${height}px;">` +
                `<div class="handle"></div><div class="corner-buttons"><button class="panel-settings" aria-label="Panel settings">Settings</button></div>` +
                `<input type="text" class="panel-title" value="${escapeAttr(title)}" onfocus="this.select()" onkeyup="if(event.keyCode==13) {this.blur();}">` +
                `<ol class="link-list">${linksHtml}</ol>` +
                `<button class="add-link-button">+</button>` +
                `</div>`;
        } else if ($panel.hasClass('image-panel')) {
            newId = makeId('image');
            imageUrl = ($panel.data('image-url') || $panel.attr('data-image-url') || $panel.find('.image-url-input').val() || $panel.find('.image-preview').attr('src') || '').toString().trim();
            isImageUrlHidden = !!($panel.data('image-controls-hidden') || $panel.hasClass('image-controls-hidden') || $panel.attr('data-image-controls-hidden') === 'true');
            isImageCaptionHidden = !!($panel.data('image-caption-hidden') || $panel.hasClass('image-caption-hidden') || $panel.attr('data-image-caption-hidden') === 'true');
            var captionHtml = $panel.find('.image-caption').html() || '';
            var safeUrl = escapeAttr(imageUrl);
            var urlAttr = safeUrl ? ` data-image-url="${safeUrl}"` : '';
            var hiddenAttr = isImageUrlHidden ? ' data-image-controls-hidden="true"' : '';
            var hiddenClass = isImageUrlHidden ? ' image-controls-hidden' : '';
            var captionHiddenAttr = isImageCaptionHidden ? ' data-image-caption-hidden="true"' : '';
            var captionHiddenClass = isImageCaptionHidden ? ' image-caption-hidden' : '';
            var imgAttr = safeUrl ? ` src="${safeUrl}"` : '';
            var inputValue = safeUrl ? ` value="${safeUrl}"` : '';
            panelHtml = `<div class="panel image-panel${hiddenClass}${captionHiddenClass}" id="${newId}"${urlAttr}${hiddenAttr}${captionHiddenAttr} style="left:${left}px; top:${top}px; width:${width}px; height:${height}px;">` +
                `<div class="handle"></div><div class="corner-buttons"><button class="panel-settings" aria-label="Panel settings">Settings</button></div>` +
                `<input type="text" class="panel-title" value="${escapeAttr(title)}" onfocus="this.select()" onkeyup="if(event.keyCode==13) {this.blur();}">` +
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
        } else if ($panel.hasClass('shelf-panel')) {
            newId = makeId('shelf');
            var shelfItemsHtml = '';
            $panel.find('.shelf-item').each(function () {
                var $item = $(this);
                var noteData = $item.data('note');
                var processData = $item.data('process');
                var panelData = $item.data('panel');
                var itemId = makeId('shelf-item');
                var itemTitle = '';
                if (window.Shelf && typeof window.Shelf.getItemTitle === 'function') {
                    itemTitle = window.Shelf.getItemTitle($item);
                }
                if (!itemTitle) {
                    itemTitle = (noteData && noteData.title) ||
                        (processData && processData.title) ||
                        (panelData && (panelData.title || panelData.type)) ||
                        $item.text() ||
                        'Note';
                }
                shelfItemsHtml += `<li class="shelf-item" id="${itemId}">${escapeHtml(itemTitle)}</li>`;
            });
            panelHtml = `<div class="panel shelf-panel" id="${newId}" style="left:${left}px; top:${top}px; width:${width}px; height:${height}px;">` +
                `<div class="handle"></div><div class="corner-buttons"><button class="panel-settings" aria-label="Panel settings">Settings</button></div>` +
                `<input type="text" class="panel-title" value="${escapeAttr(title)}" onfocus="this.select()" onkeyup="if(event.keyCode==13) {this.blur();}">` +
                `<ol class="shelf-list">${shelfItemsHtml}</ol>` +
                `</div>`;
        }

        if (panelHtml && window.Panels && typeof Panels.createPanel === 'function') {
            Panels.createPanel(panelHtml, newId);
            var $newPanel = $('#' + newId);
            if (panelBg) applyPanelBackground($newPanel, panelBg);
            if (isContentLocked && typeof window.applyPanelContentLock === 'function') {
                window.applyPanelContentLock($newPanel, true, { silent: true });
            } else if (isContentLocked && $newPanel && $newPanel.length) {
                $newPanel.data('content-locked', true).addClass('content-locked');
            }

            if ($panel.hasClass('note') && window.Quill) {
                var selector = '#' + newId + '-editor';
                if ($(selector).length) {
                    var toolbarOptions = [[{ 'header': 1 }, { 'header': 2 }, 'bold', 'italic', 'underline', 'strike', { 'color': [] }],
                    [{ 'list': 'bullet' }, { 'list': 'ordered' }], ['code-block', 'link']];
                    var quill = new Quill(selector, {
                        modules: { toolbar: toolbarOptions },
                        placeholder: 'Content...',
                        theme: 'snow'
                    });
                    var existing = $panel.find('.ql-editor').html();
                    if (existing) quill.clipboard.dangerouslyPasteHTML(existing);
                }
            }
            if ($panel.hasClass('image-panel') && typeof window.setImagePanelUrl === 'function') {
                window.setImagePanelUrl($newPanel, imageUrl, { silent: true, skipInputUpdate: true });
            }
            if ($panel.hasClass('image-panel') && typeof window.setImagePanelControlsHidden === 'function') {
                window.setImagePanelControlsHidden($newPanel, !!isImageUrlHidden, { silent: true });
            }
            if ($panel.hasClass('image-panel') && typeof window.setImagePanelCaptionHidden === 'function') {
                window.setImagePanelCaptionHidden($newPanel, !!isImageCaptionHidden, { silent: true });
            }

            $newPanel.find('.todo-item').each(function () {
                var $todo = $(this);
                var desc = $todo.attr('data-description') || '';
                var date = $todo.attr('data-date') || '';
                $todo.data('description', desc);
                $todo.data('date', date);
            });

            if ($newPanel.hasClass('process-panel')) {
                $newPanel.find('.process-list li').each(function () {
                    var $li = $(this);
                    var timeVal = $li.attr('data-time') || '';
                    $li.data('time', timeVal);
                });
            }

            if ($panel.hasClass('shelf-panel') && window.Shelf && typeof window.Shelf.initPanel === 'function') {
                $newPanel.find('.shelf-item').each(function () {
                    var original = $panel.find('.shelf-item').eq($(this).index());
                    if (original.length) {
                        var noteData = original.data('note');
                        var processData = original.data('process');
                        var panelData = original.data('panel');
                        if (noteData) $(this).data('note', noteData);
                        if (processData) $(this).data('process', processData);
                        if (panelData) $(this).data('panel', panelData);
                        var itemTitle = (window.Shelf && typeof window.Shelf.getItemTitle === 'function')
                            ? window.Shelf.getItemTitle(original)
                            : original.text();
                        var incompleteCount = 0;
                        if (panelData && window.Shelf && typeof window.Shelf.getChecklistIncompleteCount === 'function') {
                            incompleteCount = window.Shelf.getChecklistIncompleteCount(panelData);
                        }
                        if (window.Shelf && typeof window.Shelf.applyItemDisplay === 'function') {
                            window.Shelf.applyItemDisplay($(this), itemTitle, incompleteCount);
                        } else {
                            $(this).text(itemTitle);
                        }
                    }
                });
                window.Shelf.initPanel($newPanel);
            }
        }
    }

    ContextMenus.init = function () {
        $(document).off('.ctx');
        $(document).on('click.ctx', '.context-menu-item', function (e) {
            if (isReadOnly()) {
                e.preventDefault();
                e.stopPropagation();
                $('.context-menu').remove();
            }
        });

        // Board context menu (add panels)
        $(document).on('contextmenu.ctx', '#canvas', function (e) {
            if (guardReadOnly(e)) return;
            if ($(e.target).closest('.panel, .context-menu').length) return;
            e.preventDefault();
            $('.context-menu').remove();

            var $menu = $('<div class="board-context-menu context-menu"></div>');
            $menu.append('<ul>' +
                '<li class="context-menu-item" data-action="add-checklist">Add Checklist</li>' +
                '<li class="context-menu-item" data-action="add-list">Add List</li>' +
                '<li class="context-menu-item" data-action="add-note">Add Note</li>' +
                '<li class="context-menu-item" data-action="add-table">Add Table</li>' +
                '<li class="context-menu-item" data-action="add-image">Add Image</li>' +
                '<li class="context-menu-item" data-action="add-process">Add Process</li>' +
                '<li class="context-menu-item" data-action="add-qna">Add Q&A</li>' +
                '<li class="context-menu-item" data-action="add-links">Add Links</li>' +
                '<li class="context-menu-item" data-action="add-shelf">Add Shelf</li>' +
                '<li class="context-menu-item" data-action="add-template">Use Template...</li>' +
                '</ul>');
            $('body').append($menu);
            positionContextMenu($menu, e.pageX, e.pageY);

            var canvasOffset = $('#canvas').offset() || { left: 0, top: 0 };
            $menu.data('panelPos', {
                x: e.pageX - canvasOffset.left,
                y: e.pageY - canvasOffset.top
            });
        });

        bindLongPress('#canvas', function (target, touch) {
            if ($(touch.target).closest('.panel, .context-menu').length) return;
            var event = $.Event('contextmenu', {
                pageX: touch.pageX,
                pageY: touch.pageY,
                target: target
            });
            $(target).trigger(event);
        });

        $(document).on('click.ctx', '.board-context-menu [data-action="add-checklist"]', function (e) {
            if (guardReadOnly(e)) return;
            e.stopPropagation();
            var pos = $(this).closest('.board-context-menu').data('panelPos') || {};
            if (typeof window.createChecklistPanel === 'function') createChecklistPanel(pos);
            $('.board-context-menu').remove();
        });

        $(document).on('click.ctx', '.board-context-menu [data-action="add-note"]', function (e) {
            if (guardReadOnly(e)) return;
            e.stopPropagation();
            var pos = $(this).closest('.board-context-menu').data('panelPos') || {};
            if (typeof window.createNotePanel === 'function') createNotePanel(pos);
            $('.board-context-menu').remove();
        });

        $(document).on('click.ctx', '.board-context-menu [data-action="add-list"]', function (e) {
            if (guardReadOnly(e)) return;
            e.stopPropagation();
            var pos = $(this).closest('.board-context-menu').data('panelPos') || {};
            if (typeof window.createListPanel === 'function') createListPanel(pos);
            $('.board-context-menu').remove();
        });

        $(document).on('click.ctx', '.board-context-menu [data-action="add-shelf"]', function (e) {
            if (guardReadOnly(e)) return;
            e.stopPropagation();
            var pos = $(this).closest('.board-context-menu').data('panelPos') || {};
            if (typeof window.createShelfPanel === 'function') createShelfPanel(pos);
            $('.board-context-menu').remove();
        });

        // Allow native spellcheck menus inside overlays without triggering board menu
        $(document).on('contextmenu.ctx', '.overlay-panel', function (e) {
            e.stopPropagation();
        });

        $(document).on('click.ctx', '.board-context-menu [data-action="add-table"]', function (e) {
            if (guardReadOnly(e)) return;
            e.stopPropagation();
            var pos = $(this).closest('.board-context-menu').data('panelPos') || {};
            if (typeof window.createTablePanel === 'function') createTablePanel(pos);
            $('.board-context-menu').remove();
        });

        $(document).on('click.ctx', '.board-context-menu [data-action="add-image"]', function (e) {
            if (guardReadOnly(e)) return;
            e.stopPropagation();
            var pos = $(this).closest('.board-context-menu').data('panelPos') || {};
            if (typeof window.createImagePanel === 'function') createImagePanel(pos);
            $('.board-context-menu').remove();
        });

        $(document).on('click.ctx', '.board-context-menu [data-action="add-process"]', function (e) {
            if (guardReadOnly(e)) return;
            e.stopPropagation();
            var pos = $(this).closest('.board-context-menu').data('panelPos') || {};
            if (typeof window.createProcessPanel === 'function') createProcessPanel(pos);
            $('.board-context-menu').remove();
        });

        $(document).on('click.ctx', '.board-context-menu [data-action="add-qna"]', function (e) {
            if (guardReadOnly(e)) return;
            e.stopPropagation();
            var pos = $(this).closest('.board-context-menu').data('panelPos') || {};
            if (typeof window.createQnaPanel === 'function') createQnaPanel(pos);
            $('.board-context-menu').remove();
        });

        $(document).on('click.ctx', '.board-context-menu [data-action="add-links"]', function (e) {
            if (guardReadOnly(e)) return;
            e.stopPropagation();
            var pos = $(this).closest('.board-context-menu').data('panelPos') || {};
            if (typeof window.createLinksPanel === 'function') createLinksPanel(pos);
            $('.board-context-menu').remove();
        });

        $(document).on('click.ctx', '.board-context-menu [data-action="add-template"]', function (e) {
            if (guardReadOnly(e)) return;
            e.stopPropagation();
            var pos = $(this).closest('.board-context-menu').data('panelPos') || {};
            if (typeof window.openTemplatesOverlay === 'function') {
                window.openTemplatesOverlay(pos);
            }
            $('.board-context-menu').remove();
        });

        // Panel settings menu
        $(document).on('click.ctx', '.panel-settings', function (e) {
            if (guardReadOnly(e)) return;
            e.preventDefault();
            e.stopPropagation();
            $('.context-menu').remove();
            var $panel = $(this).closest('.panel');
            var panelId = $panel.attr('id');
            if (!panelId) return;

            var isList = $panel.hasClass('list-panel');
            var isShelf = $panel.hasClass('shelf-panel');
            var isNote = $panel.hasClass('note');
            var isProcess = $panel.hasClass('process-panel');
            var isImage = $panel.hasClass('image-panel');
            var imageUrlHidden = isImage && !!($panel.data('image-controls-hidden') || $panel.hasClass('image-controls-hidden') || $panel.attr('data-image-controls-hidden') === 'true');
            var imageCaptionHidden = isImage && !!($panel.data('image-caption-hidden') || $panel.hasClass('image-caption-hidden') || $panel.attr('data-image-caption-hidden') === 'true');
            var listLabel = isList && $panel.hasClass('list-unordered') ? 'Numbered' : 'Bulleted';
            var processLabel = isProcess && $panel.hasClass('process-hide-numbers') ? 'Show Numbers' : 'Hide Numbers';
            var hasPanelColor = !!$panel.data('panel-bg');
            var isContentLocked = !!$panel.data('content-locked');
            var menuHtml = '<ul>';
            if (isList) {
                menuHtml += '<li class="context-menu-item" data-action="toggle-list-style">' + listLabel + '</li>';
            }
            if (isProcess) {
                menuHtml += '<li class="context-menu-item" data-action="toggle-process-numbers">' + processLabel + '</li>';
            }
            if (!isShelf) {
                menuHtml += '<li class="context-menu-item" data-action="duplicate-panel">Duplicate</li>';
                if (!isImage) {
                    menuHtml += '<li class="context-menu-item" data-action="save-template">Save as Template</li>';
                }
            }
            if (!isContentLocked) {
                if (isNote) {
                menuHtml += '<li class="context-menu-item" data-action="export-note">Export as MD</li>';
                }
                if ($panel.hasClass('checklist')) {
                    menuHtml += '<li class="context-menu-item" data-action="export-checklist">Export as MD</li>';
                }
                if ($panel.hasClass('list-panel')) {
                    menuHtml += '<li class="context-menu-item" data-action="export-list">Export as MD</li>';
                }
                if ($panel.hasClass('process-panel')) {
                    menuHtml += '<li class="context-menu-item" data-action="export-process">Export as MD</li>';
                }
                if ($panel.hasClass('qa-panel')) {
                    menuHtml += '<li class="context-menu-item" data-action="export-qa">Export as MD</li>';
                }
                if ($panel.hasClass('checklist')) {
                    menuHtml += '<li class="context-menu-item" data-action="remove-completed">Remove Completed</li>';
                }
            }
            if (isShelf) {
                menuHtml += '<li class="context-menu-item" data-action="tidy-shelf">Tidy Shelf</li>';
            }
            if (isImage) {
                var imageLabel = imageUrlHidden ? 'Show URL' : 'Hide URL';
                menuHtml += '<li class="context-menu-item" data-action="toggle-image-url">' + imageLabel + '</li>';
                var captionLabel = imageCaptionHidden ? 'Show Caption' : 'Hide Caption';
                menuHtml += '<li class="context-menu-item" data-action="toggle-image-caption">' + captionLabel + '</li>';
            }
            menuHtml += '<li class="context-menu-item" data-action="panel-background">Colour</li>';
            if (hasPanelColor) {
                menuHtml += '<li class="context-menu-item" data-action="panel-background-reset">Reset Colour</li>';
            }
            if (!isContentLocked) {
                menuHtml += '<li class="context-menu-item" data-action="toggle-content-lock">Lock Content</li>';
            }
            menuHtml +=
                (!isShelf ? '<li class="context-menu-item" data-action="archive-panel">Archive</li>' : '') +
                '<li class="context-menu-item" data-action="move-panel">Move to...</li>' +
                '<li class="context-menu-item" data-action="delete-panel">Delete</li>' +
                '</ul>';

            var $menu = $('<div class="panel-context-menu context-menu"></div>').html(menuHtml);
            $menu.data('panelId', panelId);
            $('body').append($menu);

            var offset = $(this).offset() || { left: e.pageX, top: e.pageY };
            positionContextMenu($menu, offset.left, offset.top + $(this).outerHeight());
        });

        $(document).on('click.ctx', '.panel-context-menu [data-action="move-panel"]', function (e) {
            if (guardReadOnly(e)) return;
            e.stopPropagation();
            var panelId = $(this).closest('.panel-context-menu').data('panelId');
            if (panelId && typeof window.createMovePanelOverlay === 'function') {
                window.createMovePanelOverlay(panelId);
            }
            $('.panel-context-menu').remove();
        });

        $(document).on('click.ctx', '.panel-context-menu [data-action="tidy-shelf"]', function (e) {
            if (guardReadOnly(e)) return;
            e.stopPropagation();
            var panelId = $(this).closest('.panel-context-menu').data('panelId');
            if (panelId && typeof window.tidyShelfById === 'function') {
                window.tidyShelfById(panelId);
            }
            $('.panel-context-menu').remove();
        });

        $(document).on('click.ctx', '.panel-context-menu [data-action="archive-panel"]', function (e) {
            if (guardReadOnly(e)) return;
            e.stopPropagation();
            var panelId = $(this).closest('.panel-context-menu').data('panelId');
            if (panelId && typeof window.archivePanelById === 'function') {
                window.archivePanelById(panelId);
            }
            $('.panel-context-menu').remove();
        });

        $(document).on('click.ctx', '.panel-context-menu [data-action="delete-panel"]', function (e) {
            if (guardReadOnly(e)) return;
            e.stopPropagation();
            var panelId = $(this).closest('.panel-context-menu').data('panelId');
            if (panelId && confirm('Are you sure you want to delete this panel?')) {
                if (typeof window.closeMobilePanel === 'function' && window.mobileState && window.mobileState.currentPanelId === panelId) {
                    window.closeMobilePanel();
                }
                $('#' + panelId).remove();
                if (typeof window.handlePanelDeleted === 'function') {
                    window.handlePanelDeleted(panelId);
                }
                if (typeof window.requestImmediateSave === 'function') {
                    window.requestImmediateSave();
                } else if (typeof window.scheduleAutosave === 'function') {
                    window.scheduleAutosave();
                }
            }
            $('.panel-context-menu').remove();
        });

        $(document).on('click.ctx', '.panel-context-menu [data-action="duplicate-panel"]', function (e) {
            if (guardReadOnly(e)) return;
            e.stopPropagation();
            var panelId = $(this).closest('.panel-context-menu').data('panelId');
            if (panelId) {
                duplicatePanel(panelId);
                if (typeof window.requestImmediateSave === 'function') {
                    window.requestImmediateSave();
                } else if (typeof window.scheduleAutosave === 'function') {
                    window.scheduleAutosave();
                }
            }
            $('.panel-context-menu').remove();
        });

        $(document).on('click.ctx', '.panel-context-menu [data-action="panel-background"]', function (e) {
            if (guardReadOnly(e)) return;
            e.stopPropagation();
            var panelId = $(this).closest('.panel-context-menu').data('panelId');
            var $panel = panelId ? $('#' + panelId) : null;
            if ($panel && $panel.length) {
                openPanelColorPicker($panel);
            }
            $('.panel-context-menu').remove();
        });

        $(document).on('click.ctx', '.panel-context-menu [data-action="toggle-image-url"]', function (e) {
            if (guardReadOnly(e)) return;
            e.stopPropagation();
            var panelId = $(this).closest('.panel-context-menu').data('panelId');
            var $panel = panelId ? $('#' + panelId) : null;
            if ($panel && $panel.length && $panel.hasClass('image-panel') && typeof window.setImagePanelControlsHidden === 'function') {
                var hidden = !!($panel.data('image-controls-hidden') || $panel.hasClass('image-controls-hidden') || $panel.attr('data-image-controls-hidden') === 'true');
                window.setImagePanelControlsHidden($panel, !hidden);
            }
            $('.panel-context-menu').remove();
        });

        $(document).on('click.ctx', '.panel-context-menu [data-action="toggle-image-caption"]', function (e) {
            if (guardReadOnly(e)) return;
            e.stopPropagation();
            var panelId = $(this).closest('.panel-context-menu').data('panelId');
            var $panel = panelId ? $('#' + panelId) : null;
            if ($panel && $panel.length && $panel.hasClass('image-panel') && typeof window.setImagePanelCaptionHidden === 'function') {
                var hidden = !!($panel.data('image-caption-hidden') || $panel.hasClass('image-caption-hidden') || $panel.attr('data-image-caption-hidden') === 'true');
                window.setImagePanelCaptionHidden($panel, !hidden);
            }
            $('.panel-context-menu').remove();
        });

        $(document).on('click.ctx', '.panel-context-menu [data-action="save-template"]', function (e) {
            if (guardReadOnly(e)) return;
            e.stopPropagation();
            var panelId = $(this).closest('.panel-context-menu').data('panelId');
            if (panelId && typeof window.savePanelTemplate === 'function') {
                window.savePanelTemplate(panelId);
            }
            $('.panel-context-menu').remove();
        });

        $(document).on('click.ctx', '.panel-context-menu [data-action="panel-background-reset"]', function (e) {
            if (guardReadOnly(e)) return;
            e.stopPropagation();
            var panelId = $(this).closest('.panel-context-menu').data('panelId');
            var $panel = panelId ? $('#' + panelId) : null;
            if ($panel && $panel.length) {
                applyPanelBackground($panel, '');
            }
            $('.panel-context-menu').remove();
        });

        $(document).on('click.ctx', '.panel-context-menu [data-action="toggle-content-lock"]', function (e) {
            if (guardReadOnly(e)) return;
            e.stopPropagation();
            var panelId = $(this).closest('.panel-context-menu').data('panelId');
            if (panelId && typeof window.togglePanelContentLock === 'function') {
                window.togglePanelContentLock(panelId);
            }
            $('.panel-context-menu').remove();
        });

        $(document).on('click.ctx', '.panel-context-menu [data-action="remove-completed"]', function (e) {
            if (guardReadOnly(e)) return;
            e.stopPropagation();
            var panelId = $(this).closest('.panel-context-menu').data('panelId');
            if (panelId && typeof window.removeCompletedChecklistItems === 'function') {
                window.removeCompletedChecklistItems(panelId);
            }
            $('.panel-context-menu').remove();
        });

        $(document).on('click.ctx', '.panel-context-menu [data-action="toggle-list-style"]', function (e) {
            if (guardReadOnly(e)) return;
            e.stopPropagation();
            var panelId = $(this).closest('.panel-context-menu').data('panelId');
            if (panelId) {
                $('#' + panelId).toggleClass('list-unordered');
                if (typeof window.noteUserInteraction === 'function') window.noteUserInteraction();
                if (typeof window.scheduleAutosave === 'function') window.scheduleAutosave();
            }
            $('.panel-context-menu').remove();
        });

        $(document).on('click.ctx', '.panel-context-menu [data-action="toggle-process-numbers"]', function (e) {
            if (guardReadOnly(e)) return;
            e.stopPropagation();
            var panelId = $(this).closest('.panel-context-menu').data('panelId');
            if (panelId) {
                $('#' + panelId).toggleClass('process-hide-numbers');
                if (typeof window.noteUserInteraction === 'function') window.noteUserInteraction();
                if (typeof window.scheduleAutosave === 'function') window.scheduleAutosave();
            }
            $('.panel-context-menu').remove();
        });

        $(document).on('click.ctx', '.panel-context-menu [data-action="export-note"]', function (e) {
            e.stopPropagation();
            var panelId = $(this).closest('.panel-context-menu').data('panelId');
            var $panel = panelId ? $('#' + panelId) : null;
            if (!$panel || !$panel.length) {
                $('.panel-context-menu').remove();
                return;
            }
            var title = $panel.find('.panel-title').val() || 'note';
            var contentHtml = $panel.find('.ql-editor').html() || '';
            var data = '';
            try {
                data = htmlToMarkdown(contentHtml || '');
            } catch (err) {
                data = $panel.find('.ql-editor').text() || '';
            }
            var blob = new Blob([data], { type: 'text/markdown;charset=utf-8' });
            var url = URL.createObjectURL(blob);
            var a = document.createElement('a');
            a.href = url;
            a.download = title + '.md';
            document.body.appendChild(a);
            a.click();
            document.body.removeChild(a);
            URL.revokeObjectURL(url);
            $('.panel-context-menu').remove();
        });

        $(document).on('click.ctx', '.panel-context-menu [data-action="export-checklist"]', function (e) {
            e.stopPropagation();
            var panelId = $(this).closest('.panel-context-menu').data('panelId');
            var $panel = panelId ? $('#' + panelId) : null;
            if (!$panel || !$panel.length) {
                $('.panel-context-menu').remove();
                return;
            }
            var title = $panel.find('.panel-title').val() || 'checklist';
            var lines = [];
            $panel.find('.todo-item').each(function () {
                var $todo = $(this);
                var checked = $todo.find('.todo-content .todo-checkbox').is(':checked');
                var text = $todo.find('.todo-content .editable').text().trim();
                var date = $todo.data('date') || '';
                var line = '- [' + (checked ? 'x' : ' ') + '] ' + text;
                if (date) line += ' (' + date + ')';
                lines.push(line);
                $todo.find('.subtask').each(function () {
                    var $sub = $(this);
                    var subChecked = $sub.find('.todo-checkbox').is(':checked');
                    var subText = $sub.find('.editable').text().trim();
                    var subLine = '  - [' + (subChecked ? 'x' : ' ') + '] ' + subText;
                    lines.push(subLine);
                });
            });
            var data = lines.join('\n') + '\n';
            var blob = new Blob([data], { type: 'text/markdown;charset=utf-8' });
            var url = URL.createObjectURL(blob);
            var a = document.createElement('a');
            a.href = url;
            a.download = title + '.md';
            document.body.appendChild(a);
            a.click();
            document.body.removeChild(a);
            URL.revokeObjectURL(url);
            $('.panel-context-menu').remove();
        });

        $(document).on('click.ctx', '.panel-context-menu [data-action="export-list"]', function (e) {
            e.stopPropagation();
            var panelId = $(this).closest('.panel-context-menu').data('panelId');
            var $panel = panelId ? $('#' + panelId) : null;
            if (!$panel || !$panel.length) {
                $('.panel-context-menu').remove();
                return;
            }
            var title = $panel.find('.panel-title').val() || 'list';
            var ordered = !$panel.hasClass('list-unordered');
            var lines = [];
            var index = 1;
            $panel.find('.todo-item').each(function () {
                var $todo = $(this);
                var text = $todo.find('.todo-content .editable').text().trim();
                var date = $todo.data('date') || '';
                var prefix = ordered ? (index + '. ') : '- ';
                var line = prefix + text;
                if (date) line += ' (' + date + ')';
                lines.push(line);
                var subIndex = 1;
                $todo.find('.subtask').each(function () {
                    var $sub = $(this);
                    var subText = $sub.find('.editable').text().trim();
                    var subPrefix = ordered ? ('  ' + subIndex + '. ') : '  - ';
                    lines.push(subPrefix + subText);
                    subIndex += 1;
                });
                index += 1;
            });
            var data = lines.join('\n') + '\n';
            var blob = new Blob([data], { type: 'text/markdown;charset=utf-8' });
            var url = URL.createObjectURL(blob);
            var a = document.createElement('a');
            a.href = url;
            a.download = title + '.md';
            document.body.appendChild(a);
            a.click();
            document.body.removeChild(a);
            URL.revokeObjectURL(url);
            $('.panel-context-menu').remove();
        });

        $(document).on('click.ctx', '.panel-context-menu [data-action="export-process"]', function (e) {
            e.stopPropagation();
            var panelId = $(this).closest('.panel-context-menu').data('panelId');
            var $panel = panelId ? $('#' + panelId) : null;
            if (!$panel || !$panel.length) {
                $('.panel-context-menu').remove();
                return;
            }
            var title = $panel.find('.panel-title').val() || 'process';
            var lines = [];
            var index = 1;
            $panel.find('.process-list li').each(function () {
                var $li = $(this);
                var text = $li.find('.process-item').text().trim();
                var time = $li.data('time') || $li.find('.process-time').text().trim();
                var desc = $li.find('.process-description').text().trim();
                var line = index + '. ' + text;
                if (time) line += ' (' + time + ')';
                lines.push(line);
                if (desc) lines.push('   - ' + desc);
                index += 1;
            });
            var data = lines.join('\n') + '\n';
            var blob = new Blob([data], { type: 'text/markdown;charset=utf-8' });
            var url = URL.createObjectURL(blob);
            var a = document.createElement('a');
            a.href = url;
            a.download = title + '.md';
            document.body.appendChild(a);
            a.click();
            document.body.removeChild(a);
            URL.revokeObjectURL(url);
            $('.panel-context-menu').remove();
        });

        $(document).on('click.ctx', '.panel-context-menu [data-action="export-qa"]', function (e) {
            e.stopPropagation();
            var panelId = $(this).closest('.panel-context-menu').data('panelId');
            var $panel = panelId ? $('#' + panelId) : null;
            if (!$panel || !$panel.length) {
                $('.panel-context-menu').remove();
                return;
            }
            var title = $panel.find('.panel-title').val() || 'qna';
            var lines = [];
            var index = 1;
            $panel.find('.qa-list li').each(function () {
                var $li = $(this);
                var question = $li.find('.qa-question').text().trim();
                var answer = $li.find('.qa-answer').text().trim();
                var line = index + '. ' + question;
                lines.push(line);
                if (answer) lines.push('   - ' + answer);
                index += 1;
            });
            var data = lines.join('\n') + '\n';
            var blob = new Blob([data], { type: 'text/markdown;charset=utf-8' });
            var url = URL.createObjectURL(blob);
            var a = document.createElement('a');
            a.href = url;
            a.download = title + '.md';
            document.body.appendChild(a);
            a.click();
            document.body.removeChild(a);
            URL.revokeObjectURL(url);
            $('.panel-context-menu').remove();
        });

        // Todo item menu
        $(document).on('contextmenu.ctx', '.todo-content', function (e) {
            if (!e.isTrigger) return;
            if (guardReadOnly(e)) return;
            e.preventDefault();
            $('.context-menu').remove();
            var todoId = $(this).closest('.todo-item').attr('id');
            var $menu = $('<div id="contextMenu" class="context-menu"></div>');
            $menu.append('<ul><li class="context-menu-item" data-action="edit" data-todo-id="' + todoId + '">Edit</li>' +
                '<li class="context-menu-item" data-action="delete" data-todo-id="' + todoId + '">Delete</li>' +
                '<li class="context-menu-item" data-action="add-subtask" data-todo-id="' + todoId + '">Add Subitem</li></ul>');
            $('body').append($menu);
            positionContextMenu($menu, e.pageX, e.pageY);
        });

        bindLongPress('.todo-content', function (target, touch) {
            if ($(touch.target).closest('.editable').length) return;
            var event = $.Event('contextmenu', {
                pageX: touch.pageX,
                pageY: touch.pageY,
                target: target
            });
            $(target).trigger(event);
        });

        // List item menu (include list marker/left gutter)
        $(document).on('contextmenu.ctx', '.list-panel .todo-item', function (e) {
            if (!e.isTrigger) return;
            if (guardReadOnly(e)) return;
            if ($(e.target).closest('.todo-content').length) return;
            e.preventDefault();
            $('.context-menu').remove();
            var todoId = $(this).attr('id');
            var $menu = $('<div id="contextMenu" class="context-menu"></div>');
            $menu.append('<ul><li class="context-menu-item" data-action="edit" data-todo-id="' + todoId + '">Edit</li>' +
                '<li class="context-menu-item" data-action="delete" data-todo-id="' + todoId + '">Delete</li>' +
                '<li class="context-menu-item" data-action="add-subtask" data-todo-id="' + todoId + '">Add Subitem</li></ul>');
            $('body').append($menu);
            positionContextMenu($menu, e.pageX, e.pageY);
        });

        bindLongPress('.list-panel .todo-item', function (target, touch) {
            if ($(touch.target).closest('.todo-content').length) return;
            var event = $.Event('contextmenu', {
                pageX: touch.pageX,
                pageY: touch.pageY,
                target: target
            });
            $(target).trigger(event);
        });

        // Todo menu actions
        $(document).on('click.ctx', '#contextMenu [data-action="edit"]', function (e) {
            if (guardReadOnly(e)) return;
            e.stopPropagation();
            var todoId = $(this).data('todo-id');
            if (typeof window.createOverlayPanel === 'function') createOverlayPanel(todoId);
            $('#contextMenu').remove();
        });

        $(document).on('click.ctx', '#contextMenu [data-action="delete"]', function (e) {
            if (guardReadOnly(e)) return;
            e.stopPropagation();
            var todoId = $(this).data('todo-id');
            $('#' + todoId).remove();
            $('#contextMenu').remove();
        });

        $(document).on('click.ctx', '#contextMenu [data-action="add-subtask"]', function (e) {
            if (guardReadOnly(e)) return;
            e.stopPropagation();
            var todoId = $(this).data('todo-id');
            if (typeof window.addSubtask === 'function') addSubtask(todoId);
            $('#contextMenu').remove();
        });

        // Process item menu
        $(document).on('contextmenu.ctx', '.process-item', function (e) {
            if (!e.isTrigger) return;
            if (guardReadOnly(e)) return;
            e.preventDefault();
            $('.process-context-menu').remove();
            var processId = $(this).attr('id');
            var $menu = $('<div id="process-context-menu" class="context-menu"></div>');
            $menu.append('<ul><li class="context-menu-item" data-action="edit" data-process-id="' + processId + '">Edit</li>' +
                '<li class="context-menu-item" data-action="delete" data-process-id="' + processId + '">Delete</li></ul>');
            $('body').append($menu);
            positionContextMenu($menu, e.pageX, e.pageY);
        });

        bindLongPress('.process-item', function (target, touch) {
            var event = $.Event('contextmenu', {
                pageX: touch.pageX,
                pageY: touch.pageY,
                target: target
            });
            $(target).trigger(event);
        });

        $(document).on('click.ctx', '#process-context-menu [data-action="edit"]', function (e) {
            if (guardReadOnly(e)) return;
            e.stopPropagation();
            var processId = $(this).data('process-id');
            if (typeof window.createProcessOverlayPanel === 'function') createProcessOverlayPanel(processId);
            $('#process-context-menu').remove();
        });

        $(document).on('click.ctx', '#process-context-menu [data-action="delete"]', function (e) {
            if (guardReadOnly(e)) return;
            e.stopPropagation();
            var processId = $(this).data('process-id');
            $('#' + processId).closest('li').remove();
            $('#process-context-menu').remove();
        });

        // Q&A item menu
        $(document).on('contextmenu.ctx', '.qa-question', function (e) {
            if (!e.isTrigger) return;
            if (guardReadOnly(e)) return;
            e.preventDefault();
            $('.qa-context-menu').remove();
            var qaId = $(this).attr('id');
            var $menu = $('<div id="qa-context-menu" class="context-menu"></div>');
            $menu.append('<ul><li class="context-menu-item" data-action="edit" data-qa-id="' + qaId + '">Edit</li>' +
                '<li class="context-menu-item" data-action="delete" data-qa-id="' + qaId + '">Delete</li></ul>');
            $('body').append($menu);
            positionContextMenu($menu, e.pageX, e.pageY);
        });

        bindLongPress('.qa-question', function (target, touch) {
            var event = $.Event('contextmenu', {
                pageX: touch.pageX,
                pageY: touch.pageY,
                target: target
            });
            $(target).trigger(event);
        });

        $(document).on('click.ctx', '#qa-context-menu [data-action="edit"]', function (e) {
            if (guardReadOnly(e)) return;
            e.stopPropagation();
            var qaId = $(this).data('qa-id');
            if (typeof window.createQnaOverlayPanel === 'function') createQnaOverlayPanel(qaId);
            $('#qa-context-menu').remove();
        });

        $(document).on('click.ctx', '#qa-context-menu [data-action="delete"]', function (e) {
            if (guardReadOnly(e)) return;
            e.stopPropagation();
            var qaId = $(this).data('qa-id');
            $('#' + qaId).closest('li').remove();
            $('#qa-context-menu').remove();
        });

        // Subtask menu
        $(document).on('contextmenu.ctx', '.subtask', function (e) {
            if (!e.isTrigger) return;
            if (guardReadOnly(e)) return;
            e.preventDefault();
            e.stopPropagation();
            $('.subtask-contextMenu').remove();
            var subtaskId = $(this).attr('id');
            var $menu = $('<div class="subtask-contextMenu context-menu"></div>');
            $menu.append('<ul>' +
                '<li class="context-menu-item" data-action="edit-subtask" data-subtask-id="' + subtaskId + '">Edit</li>' +
                '<li class="context-menu-item" data-action="delete-subtask" data-subtask-id="' + subtaskId + '">Delete</li>' +
                '</ul>');
            $('body').append($menu);
            positionContextMenu($menu, e.pageX, e.pageY);
        });

        bindLongPress('.subtask', function (target, touch) {
            var event = $.Event('contextmenu', {
                pageX: touch.pageX,
                pageY: touch.pageY,
                target: target
            });
            $(target).trigger(event);
        });

        $(document).on('click.ctx', '.subtask-contextMenu [data-action="delete-subtask"]', function (e) {
            if (guardReadOnly(e)) return;
            e.stopPropagation();
            var subtaskId = $(this).data('subtask-id');
            $('#' + subtaskId).remove();
            if (typeof window.scheduleAutosave === 'function') {
                window.scheduleAutosave();
            }
            $('.subtask-contextMenu').remove();
        });

        $(document).on('click.ctx', '.subtask-contextMenu [data-action="edit-subtask"]', function (e) {
            if (guardReadOnly(e)) return;
            e.stopPropagation();
            var subtaskId = $(this).data('subtask-id');
            if (typeof window.createOverlayPanel === 'function') {
                window.createOverlayPanel(subtaskId); // This should now work with the updated ui.js
            }
            $('.subtask-contextMenu').remove();
        });

        // Shelf item menu
        $(document).on('contextmenu.ctx', '.shelf-item', function (e) {
            if (guardReadOnly(e)) return;
            if ($(this).hasClass('shelf-drag-helper')) return;
            e.preventDefault();
            e.stopPropagation();
            $('.context-menu').remove();

            var $menu = $('<div class="shelf-item-context-menu context-menu"></div>');
            $menu.append('<ul><li class="context-menu-item" data-action="undock-shelf-item">Undock</li></ul>');
            $('body').append($menu);
            $menu.data('shelfItemEl', this);
            positionContextMenu($menu, e.pageX, e.pageY);
        });

        $(document).on('click.ctx', '.shelf-item-context-menu [data-action="undock-shelf-item"]', function (e) {
            if (guardReadOnly(e)) return;
            e.stopPropagation();
            var $menu = $(this).closest('.shelf-item-context-menu');
            var itemEl = $menu.data('shelfItemEl');
            if (itemEl && window.Shelf && typeof window.Shelf.undockItem === 'function') {
                window.Shelf.undockItem($(itemEl));
            }
            $menu.remove();
        });

        // Subtask menu trigger via button
        $(document).on('click.ctx', '.subtask .mobile-item-menu', function (e) {
            if (guardReadOnly(e)) return;
            e.preventDefault();
            e.stopPropagation();
            $('.subtask-contextMenu').remove();

            var $target = $(this).closest('.subtask');
            var subtaskId = $target.attr('id');
            var $menu = $('<div class="subtask-contextMenu context-menu"></div>');
            $menu.append('<ul>' +
                '<li class="context-menu-item" data-action="edit-subtask" data-subtask-id="' + subtaskId + '">Edit</li>' +
                '<li class="context-menu-item" data-action="delete-subtask" data-subtask-id="' + subtaskId + '">Delete</li>' +
                '</ul>');
            $('body').append($menu);
            var offset = $(this).offset();
            positionContextMenu($menu, offset.left - 80, offset.top + 20);
        });

        // Link item menu
        $(document).on('contextmenu.ctx', '.link-item', function (e) {
            if (!e.isTrigger) return;
            if (guardReadOnly(e)) return;
            e.preventDefault();
            $('.link-context-menu').remove();
            var linkId = $(this).attr('id');
            var panelId = $(this).closest('.links-panel').attr('id');
            var $menu = $('<div class="link-context-menu context-menu"></div>');
            $menu.append('<ul>' +
                '<li class="context-menu-item" data-action="edit-link" data-link-id="' + linkId + '" data-panel-id="' + panelId + '">Edit</li>' +
                '<li class="context-menu-item" data-action="delete-link" data-link-id="' + linkId + '">Delete</li>' +
                '</ul>');
            $('body').append($menu);
            positionContextMenu($menu, e.pageX, e.pageY);
        });

        bindLongPress('.link-item', function (target, touch) {
            var event = $.Event('contextmenu', {
                pageX: touch.pageX,
                pageY: touch.pageY,
                target: target
            });
            $(target).trigger(event);
        });

        $(document).on('click.ctx', '.link-context-menu [data-action="edit-link"]', function (e) {
            if (guardReadOnly(e)) return;
            e.stopPropagation();
            var linkId = $(this).data('link-id');
            var panelId = $(this).data('panel-id');
            if (typeof window.createLinkOverlay === 'function') {
                createLinkOverlay(panelId, linkId);
            }
            $('.link-context-menu').remove();
        });

        $(document).on('click.ctx', '.link-context-menu [data-action="delete-link"]', function (e) {
            if (guardReadOnly(e)) return;
            e.stopPropagation();
            var linkId = $(this).data('link-id');
            $('#' + linkId).remove();
            $('.link-context-menu').remove();
            if (typeof window.requestImmediateSave === 'function') {
                window.requestImmediateSave();
            } else if (typeof window.scheduleAutosave === 'function') {
                window.scheduleAutosave();
            }
        });

        // Close any menu on outside click
        $(document).on('click.ctx', function (e) {
            if (!$(e.target).closest('.context-menu').length) $('.context-menu').remove();
        });
    };

    window.ContextMenus = ContextMenus;
})(window, jQuery);
