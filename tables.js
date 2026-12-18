/* Tables module: Handles table cell editing and context menu for add/remove rows/cols
   Provides Tables.init() to attach delegated event handlers (namespaced '.tables')
*/
(function(window, $) {
    var Tables = {};
    function isReadOnly() {
        return !!(window.isBoardReadOnly && window.isBoardReadOnly());
    }

    Tables.init = function() {
        // Remove any previous handlers in this namespace to avoid duplicates
        $(document).off('.tables');

        function isTextClick(e, cellEl) {
            // If user has text selected inside the cell, let the native menu handle it
            var selection = window.getSelection ? window.getSelection() : null;
            if (selection && !selection.isCollapsed && $(selection.anchorNode).closest(cellEl).length) {
                return true;
            }

            // Detect clicks directly on text nodes (to preserve spellcheck/context menu)
            var range = null;
            if (document.caretRangeFromPoint) {
                range = document.caretRangeFromPoint(e.clientX, e.clientY);
            } else if (document.caretPositionFromPoint) {
                var pos = document.caretPositionFromPoint(e.clientX, e.clientY);
                if (pos) {
                    range = document.createRange();
                    range.setStart(pos.offsetNode, pos.offset);
                    range.collapse(true);
                }
            }
            if (range && range.startContainer && range.startContainer.nodeType === Node.TEXT_NODE) {
                if ($(range.startContainer).closest(cellEl).length && (range.startContainer.textContent || '').trim().length) {
                    return true;
                }
            }

            return false;
        }

        // Click to edit (single-line input that doesn't resize cell)
        $(document).on('click.tables', '.editable-table th, .editable-table td', async function() {
            if (isReadOnly()) return;
            var $cell = $(this);
            var $panel = $cell.closest('.table-panel');
            var panelId = $panel.attr('id');
            if ($panel.hasClass('locked-by-other')) {
                alert('This table is being edited by someone else right now.');
                return;
            }
            if (window.Locks && typeof window.Locks.ensureLock === 'function' && panelId) {
                var granted = await window.Locks.ensureLock(panelId);
                if (!granted) return;
            }
            if (!$cell.is('.editing')) {
                var cellText = $cell.text();
                $cell.addClass('editing').html('<input type="text" class="cell-editor" value="' + cellText + '">').find('input.cell-editor').focus();
            }
        });

        // Save on blur
        $(document).on('blur.tables', '.editable-table input.cell-editor', function() {
            var $input = $(this);
            var $cell = $input.closest('th,td');
            var $panel = $cell.closest('.table-panel');
            var newText = $input.val();
            $cell.removeClass('editing').html(newText);
            var panelId = $panel.attr('id');
            if (window.Locks && typeof window.Locks.release === 'function' && panelId) {
                window.Locks.release(panelId);
            }
        });

        // Enter to commit
        $(document).on('keypress.tables', '.editable-table input.cell-editor', function(e) {
            if (e.which == 13) { $(this).blur(); }
        });

        // Context menu on table cells
        $(document).on('contextmenu.tables', '.editable-table th, .editable-table td', async function(e) {
            if (isReadOnly()) return;
            var $cell = $(this);

            if (isTextClick(e, $cell[0])) {
                $('.table-context-menu').remove();
                return; // allow native spellcheck/context menu on text
            }

            e.preventDefault();
            $('.table-context-menu').remove();

            var $panel = $cell.closest('.table-panel');
            if ($panel.hasClass('locked-by-other')) {
                alert('This table is being edited by someone else right now.');
                return;
            }
            var panelId = $panel.attr('id');
            if (window.Locks && typeof window.Locks.ensureLock === 'function' && panelId) {
                var ok = await window.Locks.ensureLock(panelId);
                if (!ok) return;
            }
            var menu = $('<div class="table-context-menu"></div>');
            menu.append('<div class="tcmi" data-action="add-row">Add row below</div>');
            menu.append('<div class="tcmi" data-action="delete-row">Delete row</div>');
            menu.append('<div class="tcmi" data-action="add-col">Add column to right</div>');
            menu.append('<div class="tcmi" data-action="delete-col">Delete column</div>');

            $('body').append(menu);
            menu.css({ top: e.pageY + 'px', left: e.pageX + 'px' });
            menu.data('cell', $cell);
        });

        // Menu actions
        $(document).on('click.tables', '.table-context-menu .tcmi', function() {
            if (isReadOnly()) return;
            var action = $(this).data('action');
            var menu = $(this).closest('.table-context-menu');
            var $cell = menu.data('cell');
            var $table = $cell.closest('table');
            var $row = $cell.closest('tr');
            var colIndex = $cell.index();

            if (action === 'add-row') {
                var newRow = $('<tr></tr>');
                $row.children('th,td').each(function() { newRow.append('<td></td>'); });
                $row.after(newRow);
            }
            else if (action === 'delete-row') {
                if ($table.find('tr').length <= 1) { alert('Cannot delete the last row.'); }
                else { $row.remove(); }
            }
            else if (action === 'add-col') {
                $table.find('tr').each(function() {
                    var $cells = $(this).children('th,td');
                    if ($cells.length <= colIndex) { $(this).append('<td></td>'); }
                    else {
                        var cellTag = $cells.eq(colIndex).prop('tagName').toLowerCase();
                        var newCell = (cellTag === 'th') ? '<th></th>' : '<td></td>';
                        $cells.eq(colIndex).after(newCell);
                    }
                });
            }
            else if (action === 'delete-col') {
                var firstRowCells = $table.find('tr:first').children('th,td').length;
                if (firstRowCells <= 1) { alert('Cannot delete the last column.'); }
                else { $table.find('tr').each(function() { $(this).children('th,td').eq(colIndex).remove(); }); }
            }

            $('.table-context-menu').remove();
        });

        // Close menu on outside click
        $(document).on('click.tables', function(e) {
            if (!$(e.target).closest('.table-context-menu').length) { $('.table-context-menu').remove(); }
        });
    };

    // Expose
    window.Tables = Tables;
})(window, jQuery);
