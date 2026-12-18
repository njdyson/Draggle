/* UI helpers: overlays, settings overlay, title editing */
(function (window, $) {
    var UI = {};
    function isReadOnly() {
        return !!(window.isBoardReadOnly && window.isBoardReadOnly());
    }

    // Create overlay to edit a todo item
    function getOverlayContainer() {
        if ($('body').hasClass('mobile-ui') && $('#mobile-shell').length) {
            return $('#mobile-shell');
        }
        return $('#canvas').length ? $('#canvas') : $('body');
    }


    // Updated createOverlayPanel for subtasks
    window.createOverlayPanel = function (itemId) {
        if (isReadOnly()) return;
        var $item = $('#' + itemId);
        if (!$item.length) return;
        var isSubtask = $item.hasClass('subtask');
        var text = $item.find('.editable').text();
        var description = $item.data('description') || '';
        var currentDate = $item.data('date') || $item.data('due-date') || '';

        var isMobile = $('body').hasClass('mobile-ui');
        var dateInputType = isMobile ? 'date' : 'text';

        // ... existing date helpers ...
        function toIsoDate(ddmmyyyy) {
            if (!ddmmyyyy || typeof ddmmyyyy !== 'string') return '';
            var parts = ddmmyyyy.split('-');
            if (parts.length !== 3) return ddmmyyyy;
            var day = parts[0], month = parts[1], year = parts[2];
            if (year.length === 2) year = '20' + year;
            if (day.length === 1) day = '0' + day;
            if (month.length === 1) month = '0' + month;
            return year + '-' + month + '-' + day;
        }

        function toDisplayDate(value) {
            if (!value || typeof value !== 'string') return '';
            if (/^\d{4}-\d{2}-\d{2}$/.test(value)) {
                var parts = value.split('-');
                return parts[2] + '-' + parts[1] + '-' + parts[0];
            }
            return value;
        }

        var overlay = $(`<div class="overlay-panel">
                    <div class="overlay-title" style='text-align:center;background-color:#202020;'>Edit ${isSubtask ? 'Subitem' : 'Item'}</div>
                        <div style="padding: 10px;">
                            <label for="item-line" style='color: #ffffff;'>Item</label><br>
                            <input type="text" id="item-line" class="item-line" value="${text}" onfocus="this.select()" onkeyup="if(event.keyCode==13) {this.blur();}">
                            <label for="todo-date" style='color: #ffffff;'>Due Date</label><br>
                            <input type="${dateInputType}" id="todo-date" class="date-picker" placeholder="DD-MM-YYYY" /><br>
                            <label for="note-body" style='color: #ffffff;'>Description</label>
                            <div class="note-body" contenteditable="true" style='padding:10px;opacity:0.6;'>${description}</div>
                            <div class="overlay-nav">
                                <button id='save-item' class="overlay-button">Save</button>
                                <button id='cancel-item' class="overlay-button">Cancel</button>
                            </div>
                    </div>
                </div>`);

        var panel = $item.closest('.panel');
        var $container = getOverlayContainer();
        // ... positioning logic ...
        if ($('body').hasClass('mobile-ui')) {
            overlay.css({ position: 'fixed', inset: 0, width: 'auto', height: 'auto', top: '0', left: '0', zIndex: (window.App.highestZIndex = (window.App.highestZIndex || 100) + 1) });
        } else {
            overlay.css({ width: panel.outerWidth(), height: panel.outerHeight(), top: panel.position().top, left: panel.position().left, zIndex: (window.App.highestZIndex = (window.App.highestZIndex || 100) + 1) });
        }
        $container.append(overlay);

        if (!isMobile && typeof overlay.find('.date-picker').datepicker === 'function') {
            overlay.find('.date-picker').datepicker({
                dateFormat: 'dd-mm-yy', onSelect: function (dateText) {
                    // Don't set directly, wait for save
                }
            });
            if (currentDate) overlay.find('.date-picker').datepicker('setDate', currentDate);
        } else if (currentDate) {
            overlay.find('.date-picker').val(/^\d{4}-\d{2}-\d{2}$/.test(currentDate) ? currentDate : toIsoDate(currentDate));
        }

        overlay.find('#cancel-item').on('click', function () { overlay.remove(); });

        overlay.find('#save-item').on('click', function () {
            var itemLine = overlay.find('#item-line').val();
            var description = overlay.find('.note-body').text();
            var rawDate = overlay.find('#todo-date').val();
            var todoDate = rawDate;
            if (/^\d{4}-\d{2}-\d{2}$/.test(rawDate)) {
                todoDate = toDisplayDate(rawDate);
            }

            if (isSubtask) {
                $item.find('.editable').text(itemLine);
                $item.data('description', description);
                if (description) $item.attr('data-description', description);
                else $item.removeAttr('data-description');

                $item.data('due-date', todoDate);
                if (todoDate) $item.attr('data-due-date', todoDate);
                else $item.removeAttr('data-due-date');

                var $due = $item.find('.due-by');
                if (!$due.length) {
                    $due = $('<div class="due-by"></div>');
                    // Subitems don't have a .todo-content wrapper, they are flat li elements with children
                    // So we append directly to the li (the $item)
                    $item.append($due);
                }
                $due.text(todoDate);
            } else {
                $item.find('.todo-content .editable').text(itemLine);
                $item.data('description', description);
                $item.data('date', todoDate);
                $item.find('.due-by').text(todoDate);
            }

            if (typeof window.refreshAllDueDates === 'function') window.refreshAllDueDates();
            // Trigger save
            if (typeof window.scheduleAutosave === 'function') window.scheduleAutosave();
            overlay.remove();
        });
    };

    // Create overlay to edit process item
    window.createProcessOverlayPanel = function (processId) {
        if (isReadOnly()) return;
        var processItem = $('#' + processId);
        var $li = processItem.closest('li');
        var processText = processItem.text();
        var processDescription = $li.find('.process-description').text() || '';
        var processTime = $li.data('time') || $li.find('.process-time').text() || '';
        var timeInputType = 'time';

        var overlay = $(`<div class="overlay-panel">
            <div class="overlay-title">Edit Process</div>
            <div style="padding:10px;">
                <label for="process-title" style='color:#ffffff;'>Title</label><br>
                <input type="text" id="process-title" class="item-line" value="${processText}" onfocus="this.select()">
                <label for="process-time" style='color:#ffffff;'>Time</label><br>
                <input type="${timeInputType}" id="process-time" class="item-line" value="${processTime}" placeholder="HH:MM">
                <label for="process-description" style='color:#ffffff;'>Subtext</label>
                <div id="process-description" class="note-body" contenteditable="true" style='padding:10px;opacity:0.7;'>${processDescription}</div>
                <div class="overlay-nav"><button id='save-process' class='overlay-button'>Save</button><button id='cancel-process' class='overlay-button'>Cancel</button></div>
            </div></div>`);

        var panel = processItem.closest('.panel');
        var $container = getOverlayContainer();
        if ($('body').hasClass('mobile-ui')) {
            overlay.css({
                position: 'fixed',
                inset: 0,
                width: 'auto',
                height: 'auto',
                top: '0',
                left: '0',
                zIndex: (window.App.highestZIndex = (window.App.highestZIndex || 100) + 1)
            });
        } else {
            overlay.css({ width: panel.outerWidth(), height: panel.outerHeight(), top: panel.position().top, left: panel.position().left, zIndex: (window.App.highestZIndex = (window.App.highestZIndex || 100) + 1) });
        }
        $container.append(overlay);

        overlay.find('#cancel-process').on('click', function () { overlay.remove(); });
        overlay.find('#save-process').on('click', function () {
            var newTitle = overlay.find('#process-title').val();
            var newDescription = overlay.find('#process-description').text();
            var newTime = (overlay.find('#process-time').val() || '').trim();
            if (newTime) {
                var timeParts = /^(\d{1,2}):(\d{2})$/.exec(newTime);
                if (!timeParts) { alert('Time must be in HH:MM format'); return; }
                var hours = parseInt(timeParts[1], 10);
                var minutes = parseInt(timeParts[2], 10);
                if (hours > 23 || minutes > 59) { alert('Time must be valid (00:00 to 23:59)'); return; }
                newTime = (hours < 10 ? '0' + hours : '' + hours) + ':' + (minutes < 10 ? '0' + minutes : '' + minutes);
            }
            processItem.text(newTitle);
            $li.find('.process-description').text(newDescription);
            var $row = $li.find('.process-row');
            if (!$row.length) {
                $row = $('<div class="process-row"></div>');
                $row.append(processItem);
                $li.prepend($row);
            }
            var $time = $row.find('.process-time');
            if (!$time.length) {
                $time = $('<div class="process-time"></div>').appendTo($row);
            }
            $li.data('time', newTime);
            if (newTime) {
                $li.attr('data-time', newTime);
            } else {
                $li.removeAttr('data-time');
            }
            $time.text(newTime);
            if (typeof window.scheduleAutosave === 'function') {
                window.scheduleAutosave();
            }
            overlay.remove();
        });
    };

    // Create overlay to edit Q&A item
    window.createQnaOverlayPanel = function (qaId) {
        if (isReadOnly()) return;
        var $question = $('#' + qaId);
        if (!$question.length) return;
        var $li = $question.closest('li');
        var questionText = $question.text();
        var answerText = $li.find('.qa-answer').text() || '';

        var overlay = $(`<div class="overlay-panel">
            <div class="overlay-title">Edit Q&A</div>
            <div style="padding:10px;">
                <label for="qa-question" style='color:#ffffff;'>Question</label><br>
                <input type="text" id="qa-question" class="item-line" value="${questionText}" onfocus="this.select()">
                <label for="qa-answer" style='color:#ffffff;'>Answer</label>
                <div id="qa-answer" class="note-body" contenteditable="true" style='padding:10px;opacity:0.85;'>${answerText}</div>
                <div class="overlay-nav"><button id='save-qa' class='overlay-button'>Save</button><button id='cancel-qa' class='overlay-button'>Cancel</button></div>
            </div></div>`);

        var panel = $question.closest('.panel');
        var $container = getOverlayContainer();
        if ($('body').hasClass('mobile-ui')) {
            overlay.css({
                position: 'fixed',
                inset: 0,
                width: 'auto',
                height: 'auto',
                top: '0',
                left: '0',
                zIndex: (window.App.highestZIndex = (window.App.highestZIndex || 100) + 1)
            });
        } else {
            overlay.css({ width: panel.outerWidth(), height: panel.outerHeight(), top: panel.position().top, left: panel.position().left, zIndex: (window.App.highestZIndex = (window.App.highestZIndex || 100) + 1) });
        }
        $container.append(overlay);

        overlay.find('#cancel-qa').on('click', function () { overlay.remove(); });
        overlay.find('#save-qa').on('click', function () {
            var newQuestion = overlay.find('#qa-question').val();
            var newAnswer = overlay.find('#qa-answer').text();
            $question.text(newQuestion);
            $li.find('.qa-answer').text(newAnswer);
            if (typeof window.scheduleAutosave === 'function') {
                window.scheduleAutosave();
            }
            overlay.remove();
        });
    };

    // Create overlay to add/edit a link
    window.createLinkOverlay = function (panelId, linkId) {
        var $panel = $('#' + panelId);
        if (!$panel.length) return;
        var $existing = linkId ? $('#' + linkId) : null;
        var currentTitle = $existing ? $existing.text() : '';
        var currentUrl = $existing ? ($existing.data('url') || '') : '';
        var currentNewTab = $existing ? !!$existing.data('newTab') : false;
        var currentBoardId = '';
        if (currentUrl) {
            try {
                var url = new URL(currentUrl, window.location.origin);
                if (url.pathname === window.location.pathname) {
                    currentBoardId = url.searchParams.get('boardId') || '';
                }
            } catch (e) { }
        }
        var overlay = $(`<div class="overlay-panel">
            <div class="overlay-title">Link</div>
            <div style="padding:10px;">
                <label for="link-title" style='color:#ffffff;'>Title</label><br>
                <input type="text" id="link-title" class="item-line" value="${currentTitle}" onfocus="this.select()">
                <label for="link-target" style='color:#ffffff;'>Link to</label><br>
                <select id="link-target" class="item-line"></select>
                <label for="link-url" style='color:#ffffff;'>URL</label><br>
                <input type="text" id="link-url" class="item-line" value="${currentUrl}" placeholder="https://example.com" onfocus="this.select()">
                <div style="margin-top:8px;">
                    <input type="checkbox" id="link-new-tab" ${currentNewTab ? 'checked' : ''}>
                    <label for="link-new-tab" style='color:#ffffff;'>Open in new tab</label>
                </div>
                <div class="overlay-nav"><button id='save-link' class='overlay-button'>Save</button><button id='cancel-link' class='overlay-button'>Cancel</button></div>
            </div>
        </div>`);

        var $container = getOverlayContainer();
        var isMobile = $('body').hasClass('mobile-ui');
        if (isMobile) {
            overlay.css({
                position: 'fixed',
                inset: 0,
                width: 'auto',
                height: 'auto',
                top: 0,
                left: 0,
                zIndex: (window.App.highestZIndex = (window.App.highestZIndex || 100) + 1)
            });
        } else {
            overlay.css({
                width: $panel.outerWidth(),
                height: $panel.outerHeight(),
                top: $panel.position().top,
                left: $panel.position().left,
                zIndex: (window.App.highestZIndex = (window.App.highestZIndex || 100) + 1)
            });
        }

        $container.append(overlay);

        var $target = overlay.find('#link-target');
        var $urlInput = overlay.find('#link-url');
        var $titleInput = overlay.find('#link-title');
        $target.append('<option value="__external__">External URL</option>');

        function setUrlForBoard(boardId) {
            if (!boardId) return;
            var link = window.location.origin + window.location.pathname + '?boardId=' + encodeURIComponent(boardId);
            $urlInput.val(link);
        }

        function setTitleIfEmpty(boardId) {
            if (!boardId) return;
            var current = ($titleInput.val() || '').trim();
            if (current) return;
            var label = $target.find('option[value="' + boardId + '"]').text() || $('#canvasTitle').text() || 'Board';
            $titleInput.val(label);
        }

        function updateUrlMode(mode) {
            if (mode === '__external__') {
                $urlInput.prop('readonly', false);
                if (currentBoardId) $urlInput.val(currentUrl || '');
            } else {
                $urlInput.prop('readonly', true);
                setUrlForBoard(mode);
                setTitleIfEmpty(mode);
            }
        }

        $target.on('change', function () {
            updateUrlMode($(this).val());
        });

        overlay.find('#cancel-link').on('click', function () { overlay.remove(); });
        overlay.find('#save-link').on('click', function () {
            var title = overlay.find('#link-title').val() || '';
            var url = overlay.find('#link-url').val() || '';
            var newTab = overlay.find('#link-new-tab').is(':checked');
            if (!title || !url) { alert('Please provide both title and URL'); return; }
            var $list = $panel.find('.link-list');
            if (!$list.length) $list = $('<ol class="link-list"></ol>').appendTo($panel);
            if ($existing && $existing.length) {
                $existing.text(title).data('url', url).data('newTab', newTab);
                if (window.Links && window.Links.isInternal && window.Links.isInternal(url)) {
                    $existing.addClass('internal-link');
                } else {
                    $existing.removeClass('internal-link');
                }
            } else {
                var newId = 'link-' + Date.now() + '-' + Math.random().toString(36).slice(2, 5);
                var $item = $('<li class="link-item" id="' + newId + '" data-url="' + url + '"></li>').text(title);
                if (newTab) $item.data('newTab', true);
                if (window.Links && window.Links.isInternal && window.Links.isInternal(url)) {
                    $item.addClass('internal-link');
                }
                $list.append($item);
            }
            overlay.remove();
            if (typeof window.requestImmediateSave === 'function') {
                window.requestImmediateSave(); // Ensure new link is saved
            } else if (typeof window.scheduleAutosave === 'function') {
                window.scheduleAutosave();
            }
        });

        var listFetch = window.authFetch ? window.authFetch('board.php?list=1') : fetch('board.php?list=1');
        listFetch.then(function (response) {
            if (!response.ok) throw new Error('Failed to load boards');
            return response.json();
        }).then(function (data) {
            var boards = (data && data.boards) || [];
            boards.forEach(function (b) {
                if (!b || !b.id) return;
                var label = b.title || '(Untitled)';
                var selected = (currentBoardId && b.id === currentBoardId) ? ' selected' : '';
                $target.append('<option value="' + b.id + '"' + selected + '>' + label + '</option>');
            });
            if (currentBoardId) {
                $target.val(currentBoardId);
                updateUrlMode(currentBoardId);
                setTitleIfEmpty(currentBoardId);
            } else {
                $target.val('__external__');
                updateUrlMode('__external__');
            }
        }).catch(function () {
            $target.val('__external__');
            updateUrlMode('__external__');
        });
    };

    var backgroundListCache = null;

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

    async function fetchBackgroundList() {
        if (backgroundListCache) return backgroundListCache;
        try {
            var res = await fetch('backgrounds.php');
            if (!res.ok) throw new Error('Failed to load backgrounds');
            var data = await res.json();
            backgroundListCache = (data && data.backgrounds) ? data.backgrounds.map(function (item) {
                if (typeof item === 'string') {
                    return { file: item, label: item.replace(/\.[^/.]+$/, '') };
                }
                return {
                    file: item.file,
                    label: item.label || (item.file || '').replace(/\.[^/.]+$/, '')
                };
            }) : [];
        } catch (err) {
            var defaults = (window.App && window.App.backgrounds) || [];
            backgroundListCache = defaults.map(function (name) {
                return { file: name, label: name.replace(/\.[^/.]+$/, '') };
            });
        }
        return backgroundListCache;
    }

    // Toggle settings overlay
    window.toggleSettingsOverlay = async function () {
        if (isReadOnly()) return;
        try {
            if ($('.settings-overlay').length === 0) {
                var currentBackgroundUrl = $('body').css('background-image');
                var match = /"([^"]+)"\)/.exec(currentBackgroundUrl) || /'([^']+)'/.exec(currentBackgroundUrl);
                var currentBackground = match ? match[1].split('/').pop() : "";
                var currentBackgroundMode = $('body').attr('data-background-mode') || (currentBackground ? 'image' : 'color');
                var currentBackgroundColor = (typeof window.getCurrentSettings === 'function')
                    ? window.getCurrentSettings().backgroundColor
                    : ($('body').attr('data-background-color') || '#303030');
                var isBoardTitleVisible = $('.editable-title').is(':visible');
                var isDefaultBoard = !!(window.App && window.App.isDefault);
                var isLightTheme = (window.App && window.App.theme === 'light') || $('body').hasClass('theme-light');
                var ownerLabel = '';
                var ownerText = $('#boardUser').text().trim();
                if (ownerText) {
                    ownerLabel = ownerText.replace(/^Signed in as\s*/i, '');
                }
                if (!ownerLabel) {
                    ownerLabel = 'Owner only';
                }
                var backgrounds = await fetchBackgroundList();
                var currentFontSize = parseInt(getComputedStyle(document.body).fontSize, 10) || 15;
                if (currentFontSize < 15) currentFontSize = 15;
                if (currentFontSize > 19) currentFontSize = 19;
                var backgroundOptions = backgrounds.map(function (bg) {
                    if (!bg || !bg.file) return '';
                    var label = bg.label || bg.file.replace(/\.[^/.]+$/, '');
                    return '<option value="' + bg.file + '">' + label + '</option>';
                }).join('');
                var hasCurrent = backgrounds.some(function (bg) { return bg && bg.file === currentBackground; });
                if (currentBackground && !hasCurrent) {
                    var currentLabel = currentBackground.replace(/\.[^/.]+$/, '');
                    backgroundOptions = '<option value="' + currentBackground + '">' + currentLabel + '</option>' + backgroundOptions;
                }
                backgroundOptions = '<option value="__color__">Solid Colour</option>' + backgroundOptions;
                var colorValue = normalizeHexColor(currentBackgroundColor || '#303030');
                var currentOpacity = (window.App && typeof window.App.panel_opacity === 'number')
                    ? window.App.panel_opacity
                    : (parseFloat($('.panel').not('.image-panel').first().css('opacity')) || 0.9);
                var overlayHtml = `<div class="settings-overlay"><div class="overlay-title">Board Settings</div><div style="padding: 18px;">` +
                    `<label for="board-id">Board ID:</label><span class="board-id">${window.boardID || ''}</span><br>` +
                    `<div class="background-row" id="background-image-row">` +
                    `<label for="background-selector">Background:</label><select id="background-selector" class="overlay-select">${backgroundOptions}</select>` +
                    `</div>` +
                    `<div class="background-row" id="background-color-row">` +
                    `<label for="background-color-input">Colour:</label><input type="color" id="background-color-input" class="overlay-input" value="${colorValue}" style="height: 34px;">` +
                    `</div>` +
                    `<label for="opacity-slider">Panel Opacity:</label><input type="range" id="opacity-slider" class="overlay-slider" min="0.8" max="1" step="0.05" value="${currentOpacity}"><br>` +
                    `<label for="font-size-slider">Text Size:</label><input type="range" id="font-size-slider" class="overlay-slider" min="15" max="19" step="1" value="${currentFontSize}"><span id="font-size-value"></span><br>` +
                    `<div class="toggle-row">` +
                    `<label for="toggle-board-theme">Light theme:</label>` +
                    `<input type="checkbox" id="toggle-board-theme" class="overlay-checkbox" ${isLightTheme ? 'checked' : ''}>` +
                    `</div>` +
                    `<div class="toggle-row">` +
                    `<label for="toggle-board-title">Show Board Title:</label>` +
                    `<input type="checkbox" id="toggle-board-title" class="overlay-checkbox" ${isBoardTitleVisible ? 'checked' : ''}>` +
                    `</div>` +
                    `<div class="toggle-row">` +
                    `<label for="toggle-board-default">Default Board:</label>` +
                    `<input type="checkbox" id="toggle-board-default" class="overlay-checkbox" ${isDefaultBoard ? 'checked' : ''}>` +
                    `</div>` +
                    `<div class="toggle-row owner-row">` +
                    `<label>Board owner:</label>` +
                    `<span class="owner-value">${ownerLabel}</span>` +
                    `</div></div>` +
                    `<div class="overlay-nav"><button id='close-overlay' class="overlay-button">Close</button></div></div>`;

                $('#canvas').append(overlayHtml);
                var firstBg = backgrounds[0] && backgrounds[0].file ? backgrounds[0].file : '';
                var initialBackgroundValue = currentBackgroundMode === 'color' ? '__color__' : (currentBackground || firstBg || '');
                $('#background-selector').val(initialBackgroundValue);
                var $defaultToggle = $('#toggle-board-default');
                $defaultToggle.prop('disabled', false).removeAttr('disabled').css({
                    pointerEvents: 'auto',
                    opacity: 1
                });
                function toggleBackgroundRows(mode) {
                    $('#background-image-row').show();
                    $('#background-color-row').show();
                }
                toggleBackgroundRows(currentBackgroundMode);
                $('#close-overlay').click(function () { $('.settings-overlay').remove(); });
                $('#background-selector').change(function () {
                    var selectedBackground = $(this).val();
                    if (selectedBackground === '__color__') {
                        toggleBackgroundRows('color');
                        applyBoardBackground({
                            backgroundMode: 'color',
                            backgroundColor: $('#background-color-input').val()
                        });
                    } else {
                        toggleBackgroundRows('image');
                        applyBoardBackground({
                            backgroundMode: 'image',
                            background: selectedBackground,
                            backgroundColor: $('#background-color-input').val()
                        });
                    }
                });
                $('#background-color-input').on('input', function () {
                    var val = $(this).val() || '#303030';
                    var selectedBackground = $('#background-selector').val();
                    if (selectedBackground && selectedBackground !== '__color__') {
                        applyBoardBackground({
                            backgroundMode: 'image',
                            background: selectedBackground,
                            backgroundColor: val
                        });
                    } else {
                        applyBoardBackground({
                            backgroundMode: 'color',
                            backgroundColor: val
                        });
                    }
                });
                $('#opacity-slider').on('input', function () {
                    var opacityValue = parseFloat($(this).val());
                    if (typeof window.applyPanelOpacity === 'function') {
                        window.applyPanelOpacity(opacityValue);
                    } else {
                        if (window.App) window.App.panel_opacity = opacityValue;
                        $('.panel').css('opacity', opacityValue);
                    }
                });
                function fontSizeLabel(size) {
                    var value = parseInt(size, 10) || 15;
                    if (value <= 15) return 'Smaller';
                    if (value === 16) return 'Small';
                    if (value === 17) return 'Medium';
                    if (value === 18) return 'Large';
                    return 'Larger';
                }

                function applyFontSize(size) {
                    var value = parseInt(size, 10) || 15;
                    document.documentElement.style.setProperty('--body-font-size', value + 'px');
                    $('#font-size-value').text(fontSizeLabel(value));
                }

                applyFontSize(currentFontSize);
                $('#font-size-slider').on('input', function () {
                    applyFontSize($(this).val());
                });
                $('#toggle-board-theme').change(function () {
                    var isLight = $(this).is(':checked');
                    if (typeof window.applyBoardTheme === 'function') {
                        window.applyBoardTheme(isLight ? 'light' : 'dark');
                    }
                    if (typeof window.noteUserInteraction === 'function') {
                        window.noteUserInteraction();
                    }
                    if (typeof window.scheduleAutosave === 'function') {
                        window.scheduleAutosave();
                    }
                });
                $('#toggle-board-title').change(function () { var isBoardTitleVisible = $(this).is(':checked'); $('.editable-title').toggle(isBoardTitleVisible); });
                $('#toggle-board-default').change(function () {
                    window.App = window.App || {};
                    window.App.isDefault = $(this).is(':checked');
                    if (typeof window.scheduleAutosave === 'function') {
                        window.scheduleAutosave();
                    }
                });
            } else {
                $('.settings-overlay').remove();
            }
        } catch (err) {
            console.error('Failed to toggle settings overlay', err);
        }
    };

    // Toggle share overlay
    window.toggleShareOverlay = function () {
        if (isReadOnly()) return;
        try {
            if ($('.share-overlay').length) {
                $('.share-overlay').remove();
                return;
            }
            var boardId = window.boardID || '';
            if (!boardId) {
                alert('Save the board first to share it.');
                return;
            }
            var overlayHtml = `<div class="share-overlay"><div class="overlay-title">Share Board</div>` +
                `<div class="share-body">` +
                `<div class="share-row">` +
                `<label for="share-email">Invite by email:</label>` +
                `<input type="email" id="share-email" class="overlay-input" placeholder="name@example.com">` +
                `<button type="button" id="share-add" class="overlay-button">Add</button>` +
                `</div>` +
                `<div class="share-help">Only existing accounts can be added.</div>` +
                `<div class="share-list"></div>` +
                `</div>` +
                `<div class="overlay-nav"><button id="share-close" class="overlay-button">Close</button></div>` +
                `</div>`;

            var $container = getOverlayContainer();
            $container.append(overlayHtml);
            var $overlay = $('.share-overlay');
            var $list = $overlay.find('.share-list');
            var $input = $overlay.find('#share-email');
            var $add = $overlay.find('#share-add');

            function renderShares(shares) {
                $list.empty();
                if (!shares.length) {
                    $list.append('<div class="share-empty">Not shared with anyone yet.</div>');
                    return;
                }
                shares.forEach(function (share) {
                    var email = share.email || 'Unknown user';
                    var item = `<div class="share-item" data-user-id="${share.userId}">` +
                        `<span class="share-email">${email}</span>` +
                        `<button type="button" class="overlay-button share-remove">Remove</button>` +
                        `</div>`;
                    $list.append(item);
                });
            }

            async function fetchShares() {
                var res = await (window.authFetch || fetch)('board.php?action=shares&boardId=' + encodeURIComponent(boardId));
                var data = null;
                try { data = await res.json(); } catch (e) { data = null; }
                if (!res.ok) {
                    throw new Error((data && data.error) ? data.error : 'Failed to load share list.');
                }
                renderShares((data && data.shares) || []);
            }

            async function addShare(email) {
                var res = await (window.authFetch || fetch)('board.php?action=shares', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ boardId: boardId, email: email })
                });
                var data = null;
                try { data = await res.json(); } catch (e) { data = null; }
                if (!res.ok) {
                    throw new Error((data && data.error) ? data.error : 'Unable to share board.');
                }
                await fetchShares();
            }

            async function removeShare(userId) {
                var res = await (window.authFetch || fetch)('board.php?action=shares', {
                    method: 'DELETE',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ boardId: boardId, userId: userId })
                });
                var data = null;
                try { data = await res.json(); } catch (e) { data = null; }
                if (!res.ok) {
                    throw new Error((data && data.error) ? data.error : 'Unable to remove share.');
                }
                await fetchShares();
            }

            $overlay.on('click', '#share-close', function () {
                $overlay.remove();
            });

            $add.on('click', async function () {
                var email = ($input.val() || '').trim();
                if (!email) {
                    alert('Enter an email address.');
                    return;
                }
                $add.prop('disabled', true);
                try {
                    await addShare(email);
                    $input.val('');
                } catch (e) {
                    alert(e.message || 'Unable to share board.');
                } finally {
                    $add.prop('disabled', false);
                }
            });

            $input.on('keydown', function (e) {
                if (e.key === 'Enter') {
                    e.preventDefault();
                    $add.trigger('click');
                }
            });

            $overlay.on('click', '.share-remove', async function () {
                var userId = $(this).closest('.share-item').data('userId');
                if (!userId) return;
                if (!confirm('Remove this user from the board?')) return;
                $(this).prop('disabled', true);
                try {
                    await removeShare(userId);
                } catch (e) {
                    alert(e.message || 'Unable to remove share.');
                }
            });

            fetchShares().catch(function (e) {
                $list.html('<div class="share-empty">Failed to load shared users.</div>');
                console.error('Share list error', e);
            });
        } catch (err) {
            console.error('Failed to toggle share overlay', err);
        }
    };

    // Make canvas title editable
    window.makeTitleEditable = function () {
        if (isReadOnly()) return;
        $('#canvasTitle').one('click', function () {
            var currentTitle = $(this).text();
            var $editInput = $('<input type="text" class="title-input">').val(currentTitle);
            $(this).replaceWith($editInput);
            setTimeout(function () { $editInput.focus(); $editInput.select(); }, 0);
            $editInput.on('blur keyup', function (e) {
                if (e.type === 'blur' || e.key === 'Enter') {
                    var newTitle = $editInput.val();
                    var $titleEl = $('<div id="canvasTitle" class="editable-title"></div>');
                    $editInput.replaceWith($titleEl);
                    if (typeof window.applyBoardTitleChange === 'function') {
                        window.applyBoardTitleChange(newTitle);
                    } else {
                        $titleEl.text(newTitle);
                    }
                    makeTitleEditable();
                }
            });
        });
    };

    // Create overlay to move a panel
    window.createMovePanelOverlay = function (panelId) {
        if (isReadOnly()) return;
        var $panel = $('#' + panelId);
        if (!$panel.length) return;
        var panelTitle = $panel.find('.panel-title').val() || 'Untitled Panel';

        var overlay = $(`<div class="overlay-panel" style="color:#ffffff;">
            <div class="overlay-title">Move Panel</div>
            <div style="padding:10px;">
                <p class="move-prompt" style="margin-bottom:10px;"></p>
                <label for="move-target" style='color:#ffffff;display:block;margin-bottom:5px;'>Target Board</label>
                <select id="move-target" class="item-line" style="margin-bottom:10px;"></select>
                
                <div style="margin-bottom:15px; display:flex; align-items:center; gap:5px;">
                    <input type="checkbox" id="move-copy-check" style="margin:0;">
                    <label for="move-copy-check" style="color:#ffffff; margin:0; cursor:pointer;">Copy (keep original)</label>
                </div>

                <div class="overlay-nav"><button id='confirm-move' class='overlay-button'>Move</button><button id='cancel-move' class='overlay-button'>Cancel</button></div>
            </div>
        </div>`);

        overlay.find('.move-prompt').html('Move "<strong></strong>" to another board?');
        overlay.find('strong').text(panelTitle);

        var $container = getOverlayContainer();
        var isMobile = $('body').hasClass('mobile-ui');
        if (isMobile) {
            overlay.css({
                position: 'fixed', inset: 0, width: 'auto', height: 'auto', top: 0, left: 0,
                zIndex: (window.App.highestZIndex = (window.App.highestZIndex || 100) + 1)
            });
        } else {
            overlay.css({
                width: $panel.outerWidth(),
                height: $panel.outerHeight(),
                top: $panel.position().top,
                left: $panel.position().left,
                zIndex: (window.App.highestZIndex = (window.App.highestZIndex || 100) + 1)
            });
        }

        $container.append(overlay);

        var $target = overlay.find('#move-target');
        var $btn = overlay.find('#confirm-move');
        var $checkbox = overlay.find('#move-copy-check');

        $checkbox.on('change', function () {
            if ($(this).is(':checked')) {
                $btn.text('Copy');
                overlay.find('.overlay-title').text('Copy Panel');
                overlay.find('.move-prompt').html('Copy "<strong></strong>" to another board?');
            } else {
                $btn.text('Move');
                overlay.find('.overlay-title').text('Move Panel');
                overlay.find('.move-prompt').html('Move "<strong></strong>" to another board?');
            }
            overlay.find('strong').text(panelTitle);
        });

        $target.append('<option disabled selected>Loading boards...</option>');

        var listFetch = window.authFetch ? window.authFetch('board.php?list=1') : fetch('board.php?list=1');
        listFetch.then(function (res) {
            if (!res.ok) throw new Error('Failed to load boards');
            return res.json();
        }).then(function (data) {
            $target.empty();
            var boards = (data && data.boards) || [];
            var currentId = window.boardID || '';
            var count = 0;
            boards.forEach(function (b) {
                if (!b || !b.id) return;
                if (b.id === currentId) return; // Don't move to same board
                var label = b.title || '(Untitled)';
                $target.append('<option value="' + b.id + '">' + label + '</option>');
                count++;
            });
            if (count === 0) {
                $target.append('<option disabled>No other boards found</option>');
                $btn.prop('disabled', true);
            }
        }).catch(function () {
            $target.empty().append('<option disabled>Error loading boards</option>');
        });

        overlay.find('#cancel-move').on('click', function () { overlay.remove(); });
        $btn.on('click', async function () {
            var targetBoardId = $target.val();
            if (!targetBoardId) return;

            var isCopy = $checkbox.is(':checked');
            var originalText = $btn.text();

            $btn.text(isCopy ? 'Copying...' : 'Moving...').prop('disabled', true);

            try {
                var panelData = window.serializePanel($panel);
                if (!panelData) throw new Error('Failed to serialize panel');

                var res = await (window.authFetch || fetch)('board.php?action=move_panel', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ targetBoardId: targetBoardId, panelData: panelData })
                });

                if (!res.ok) {
                    var err = await res.json();
                    throw new Error(err.error || 'Operation failed');
                }

                if (!isCopy) {
                    $panel.remove();
                    if (typeof window.requestImmediateSave === 'function') {
                        window.requestImmediateSave();
                    } else if (typeof window.scheduleAutosave === 'function') {
                        window.scheduleAutosave();
                    }
                }

                overlay.remove();
                alert(isCopy ? 'Panel copied successfully.' : 'Panel moved successfully.');
            } catch (e) {
                alert('Error: ' + e.message);
                $btn.text(originalText).prop('disabled', false);
            }
        });
    };

    UI.init = function () {
        // Ensure functions are available and attach any initial behaviours
        makeTitleEditable();

        var $menu = $('#board-menu');
        var $toggle = $('#boardMenuToggle');
        var $panel = $('#boardMenuPanel');
        if ($menu.length && $toggle.length && $panel.length) {
            $toggle.off('click.board-menu').on('click.board-menu', function (e) {
                e.preventDefault();
                e.stopPropagation();
                var isOpen = $menu.toggleClass('open').hasClass('open');
                $toggle.attr('aria-expanded', isOpen ? 'true' : 'false');
                $panel.attr('aria-hidden', isOpen ? 'false' : 'true');
            });

            $(document).off('click.board-menu').on('click.board-menu', function (e) {
                if ($(e.target).closest('#board-menu').length) return;
                $menu.removeClass('open');
                $toggle.attr('aria-expanded', 'false');
                $panel.attr('aria-hidden', 'true');
            });

            $(document).off('keydown.board-menu').on('keydown.board-menu', function (e) {
                if (e.key === 'Escape') {
                    $menu.removeClass('open');
                    $toggle.attr('aria-expanded', 'false');
                    $panel.attr('aria-hidden', 'true');
                }
            });

            $panel.off('click.board-menu').on('click.board-menu', 'button', function () {
                $menu.removeClass('open');
                $toggle.attr('aria-expanded', 'false');
                $panel.attr('aria-hidden', 'true');
            });
        }

        function applyMobilePanelEnhancements($panel) {
            if (!$panel || !$panel.length) return;
        }

        window.applyMobilePanelEnhancements = applyMobilePanelEnhancements;

        function setPanelInteractivity(isMobile) {
            $('.panel').each(function () {
                var $panel = $(this);
                applyMobilePanelEnhancements($panel);
                if (isMobile && !$panel.data('desktop-layout')) {
                    $panel.data('desktop-layout', {
                        left: $panel[0].style.left || '',
                        top: $panel[0].style.top || '',
                        width: $panel[0].style.width || '',
                        height: $panel[0].style.height || '',
                        zIndex: $panel[0].style.zIndex || ''
                    });
                }
                if (!isMobile) {
                    var saved = $panel.data('desktop-layout');
                    if (saved) {
                        $panel.css({
                            left: saved.left,
                            top: saved.top,
                            width: saved.width,
                            height: saved.height,
                            zIndex: saved.zIndex
                        });
                        $panel.removeData('desktop-layout');
                    }
                }
                if ($panel.data('ui-draggable')) {
                    try { $panel.draggable(isMobile ? 'disable' : 'enable'); } catch (e) { }
                }
                if ($panel.data('ui-resizable')) {
                    try { $panel.resizable(isMobile ? 'disable' : 'enable'); } catch (e) { }
                }
            });
        }

        // Legacy stacking mobile mode is disabled in favor of the new mobile shell (handled in script.js)
        function updateMobileMode() {
            if ($('body').hasClass('mobile-ui')) return;
            $('body, html').removeClass('mobile');
            $('.panel').removeClass('panel-open');
            $('body').removeClass('panel-open-active');
            setPanelInteractivity(false);
        }

        $(window).off('resize.mobile-mode').on('resize.mobile-mode', function () {
            updateMobileMode();
        });

        updateMobileMode();
    };

    window.UI = UI;
})(window, jQuery);
