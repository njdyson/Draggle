/* Panels module: handles creating panels, draggable/resizable behaviour and inter-panel interactions */
(function(window, $) {
    var Panels = {};
    function isNumber(value) {
        return typeof value === 'number' && !isNaN(value);
    }

    function resolveGridSize(app, fallback) {
        if (app && isNumber(app.grid_size)) return app.grid_size;
        return isNumber(fallback) ? fallback : 0;
    }

    function resolveSnapTolerance(app, fallback) {
        if (app && isNumber(app.snap_tolerance)) return app.snap_tolerance;
        return isNumber(fallback) ? fallback : 0;
    }

    function resolveSnapGap(app, fallback) {
        if (app && isNumber(app.snap_gap)) return app.snap_gap;
        return isNumber(fallback) ? fallback : 0;
    }

    function buildSnapTargets($panel) {
        var xTargets = [];
        var yTargets = [];
        $('.panel').each(function() {
            if (this === $panel[0]) return;
            var $other = $(this);
            if ($other.hasClass('shelf-drag-helper')) return;
            var pos = $other.position();
            var w = $other.outerWidth();
            var h = $other.outerHeight();
            var left = pos.left;
            var top = pos.top;
            xTargets.push(
                { pos: left, edge: 'left' },
                { pos: left + w, edge: 'right' },
                { pos: left + w / 2, edge: 'center' }
            );
            yTargets.push(
                { pos: top, edge: 'top' },
                { pos: top + h, edge: 'bottom' },
                { pos: top + h / 2, edge: 'center' }
            );
        });
        return { x: xTargets, y: yTargets };
    }

    function getDesiredTargetPos(target, offsetEdge, axis, gap) {
        var desired = target.pos;
        if (!gap || gap <= 0) return desired;
        if (offsetEdge === 'center' || target.edge === 'center') return desired;
        if (axis === 'x') {
            if (offsetEdge === 'left' && target.edge === 'right') return desired + gap;
            if (offsetEdge === 'right' && target.edge === 'left') return desired - gap;
            return desired;
        }
        if (axis === 'y') {
            if (offsetEdge === 'top' && target.edge === 'bottom') return desired + gap;
            if (offsetEdge === 'bottom' && target.edge === 'top') return desired - gap;
            return desired;
        }
        return desired;
    }

    function findBestSnap(current, offsets, targets, tolerance, gap, axis) {
        var bestDiff = null;
        for (var i = 0; i < offsets.length; i++) {
            var offset = offsets[i];
            var point = current + offset.value;
            for (var j = 0; j < targets.length; j++) {
                var target = targets[j];
                var desired = getDesiredTargetPos(target, offset.edge, axis, gap);
                var diff = desired - point;
                if (Math.abs(diff) <= tolerance && (bestDiff === null || Math.abs(diff) < Math.abs(bestDiff))) {
                    bestDiff = diff;
                }
            }
        }
        return bestDiff;
    }

    function findBestSnapEdge(current, targets, tolerance, gap, axis, edge) {
        return findBestSnap(current, [{ edge: edge, value: 0 }], targets, tolerance, gap, axis);
    }

    function applySmartSnap($panel, ui, targets, tolerance, gap) {
        if (!targets || !targets.x || !targets.y) return;
        if (!tolerance || tolerance <= 0) return;

        var width = $panel.outerWidth();
        var height = $panel.outerHeight();
        var left = ui.position.left;
        var top = ui.position.top;
        var xOffsets = [
            { edge: 'left', value: 0 },
            { edge: 'right', value: width },
            { edge: 'center', value: width / 2 }
        ];
        var yOffsets = [
            { edge: 'top', value: 0 },
            { edge: 'bottom', value: height },
            { edge: 'center', value: height / 2 }
        ];

        var bestX = findBestSnap(left, xOffsets, targets.x, tolerance, gap, 'x');
        if (bestX !== null) left += bestX;
        var bestY = findBestSnap(top, yOffsets, targets.y, tolerance, gap, 'y');
        if (bestY !== null) top += bestY;

        ui.position.left = left;
        ui.position.top = top;
    }

    function clampPositionToCanvas($panel, position, gap) {
        if (!$panel || !$panel.length || !position) return;
        if (!document.documentElement.contains($panel[0])) return;
        var $canvas = $('#canvas');
        if (!$canvas.length) return;
        var width = $panel.outerWidth();
        var height = $panel.outerHeight();
        var edgeGap = Math.max(0, gap || 0);
        var minLeft = edgeGap;
        var minTop = edgeGap;
        var maxLeft = Math.max(minLeft, $canvas.width() - width - edgeGap);
        var maxTop = Math.max(minTop, $canvas.height() - height - edgeGap);
        position.left = Math.min(maxLeft, Math.max(minLeft, position.left));
        position.top = Math.min(maxTop, Math.max(minTop, position.top));
    }

    function clampPanelToCanvas($panel, gap) {
        if (!$panel || !$panel.length) return;
        if (!document.documentElement.contains($panel[0])) return;
        var left = parseFloat($panel.css('left')) || 0;
        var top = parseFloat($panel.css('top')) || 0;
        var position = { left: left, top: top };
        clampPositionToCanvas($panel, position, gap);
        if (position.left !== left || position.top !== top) {
            $panel.css({ left: position.left, top: position.top });
        }
    }

    function clampResizeToCanvas($panel, ui, gap, axis) {
        if (!$panel || !$panel.length || !ui) return;
        if (!document.documentElement.contains($panel[0])) return;
        var $canvas = $('#canvas');
        if (!$canvas.length) return;
        var edgeGap = Math.max(0, gap || 0);
        var minLeft = edgeGap;
        var minTop = edgeGap;
        var maxRight = $canvas.width() - edgeGap;
        var maxBottom = $canvas.height() - edgeGap;
        var axisStr = axis || '';

        var left = ui.position.left;
        var top = ui.position.top;
        var width = ui.size.width;
        var height = ui.size.height;
        var right = left + width;
        var bottom = top + height;

        var maxWidth = Math.max(0, maxRight - minLeft);
        var maxHeight = Math.max(0, maxBottom - minTop);
        if (width > maxWidth) {
            width = maxWidth;
            left = axisStr.indexOf('w') !== -1 ? maxRight - width : minLeft;
        }
        if (height > maxHeight) {
            height = maxHeight;
            top = axisStr.indexOf('n') !== -1 ? maxBottom - height : minTop;
        }

        if (axisStr.indexOf('w') !== -1) {
            if (left < minLeft) {
                left = minLeft;
                width = right - left;
            }
        } else {
            left = Math.max(left, minLeft);
        }

        if (axisStr.indexOf('n') !== -1) {
            if (top < minTop) {
                top = minTop;
                height = bottom - top;
            }
        } else {
            top = Math.max(top, minTop);
        }

        right = left + width;
        bottom = top + height;

        if (axisStr.indexOf('e') !== -1) {
            if (right > maxRight) {
                width = maxRight - left;
            }
        } else if (right > maxRight) {
            left = maxRight - width;
        }

        if (axisStr.indexOf('s') !== -1) {
            if (bottom > maxBottom) {
                height = maxBottom - top;
            }
        } else if (bottom > maxBottom) {
            top = maxBottom - height;
        }

        ui.position.left = left;
        ui.position.top = top;
        ui.size.width = Math.max(0, width);
        ui.size.height = Math.max(0, height);
    }

    function applySmartResizeSnap($panel, ui, targets, tolerance, gap, axis, minSize) {
        if (!targets || !targets.x || !targets.y) return;
        if (!tolerance || tolerance <= 0) return;

        var axisStr = axis || '';
        if (!axisStr) return;

        var left = ui.position.left;
        var top = ui.position.top;
        var width = ui.size.width;
        var height = ui.size.height;
        var fixedRight = left + width;
        var fixedBottom = top + height;
        var minWidth = (minSize && isNumber(minSize.width)) ? minSize.width : 0;
        var minHeight = (minSize && isNumber(minSize.height)) ? minSize.height : 0;

        if (axisStr.indexOf('e') !== -1) {
            var diffRight = findBestSnapEdge(fixedRight, targets.x, tolerance, gap, 'x', 'right');
            if (diffRight !== null) {
                width += diffRight;
            }
        }
        if (axisStr.indexOf('w') !== -1) {
            var diffLeft = findBestSnapEdge(left, targets.x, tolerance, gap, 'x', 'left');
            if (diffLeft !== null) {
                left += diffLeft;
                width = fixedRight - left;
            }
        }
        if (minWidth > 0 && width < minWidth) {
            if (axisStr.indexOf('w') !== -1) {
                left = fixedRight - minWidth;
            }
            width = minWidth;
        }

        if (axisStr.indexOf('s') !== -1) {
            var diffBottom = findBestSnapEdge(fixedBottom, targets.y, tolerance, gap, 'y', 'bottom');
            if (diffBottom !== null) {
                height += diffBottom;
            }
        }
        if (axisStr.indexOf('n') !== -1) {
            var diffTop = findBestSnapEdge(top, targets.y, tolerance, gap, 'y', 'top');
            if (diffTop !== null) {
                top += diffTop;
                height = fixedBottom - top;
            }
        }
        if (minHeight > 0 && height < minHeight) {
            if (axisStr.indexOf('n') !== -1) {
                top = fixedBottom - minHeight;
            }
            height = minHeight;
        }

        ui.position.left = left;
        ui.position.top = top;
        ui.size.width = width;
        ui.size.height = height;
    }

    Panels.createPanel = function(panelHtml, panelId) {
        var App = window.App || {};

        $('#canvas').append(panelHtml);

        var $panel = $('#' + panelId);
        var parsedWidth = parseFloat($panel[0].style.width) || parseFloat($panel.css('width'));
        var parsedHeight = parseFloat($panel[0].style.height) || parseFloat($panel.css('height'));
        var parsedZIndex = parseInt($panel[0].style.zIndex, 10);
        if (isNaN(parsedZIndex)) parsedZIndex = parseInt($panel.css('zIndex'), 10);
        var baseZIndex = (window.App && window.App.highestZIndex) || 100;
        var useZIndex = (!isNaN(parsedZIndex) && parsedZIndex > 0)
            ? parsedZIndex
            : (window.App.highestZIndex = baseZIndex + 1);
        if (useZIndex > (window.App.highestZIndex || baseZIndex)) {
            window.App.highestZIndex = useZIndex;
        }
        $panel.css({
            minWidth: 250,
            minHeight: App.panel_min_height || 240,
            width: parsedWidth || App.panel_width || 400,
            height: parsedHeight || App.panel_height || 240,
            zIndex: useZIndex
        });
        if ($panel.hasClass('image-panel')) {
            if (typeof window.applyImagePanelOpacity === 'function') {
                window.applyImagePanelOpacity($panel, App.panel_opacity);
            } else {
                $panel.css('opacity', 1);
            }
        } else if (typeof App.panel_opacity === 'number' && !isNaN(App.panel_opacity)) {
            $panel.css('opacity', App.panel_opacity);
        }

        Panels.makePanelInteractive($panel);
        Panels.makePanelsInterconnected();
        if (typeof window.applyMobilePanelEnhancements === 'function') {
            window.applyMobilePanelEnhancements($panel);
        }
    };

    Panels.makePanelInteractive = function($panel) {
        var App = window.App || {};
        var gridSize = resolveGridSize(App, 0);
        var snapTolerance = resolveSnapTolerance(App, 18);
        var snapGap = resolveSnapGap(App, 2);
        var edgeGap = snapGap;

        var dragOptions = {
            handle: ".handle",
            cancel: ".panel-title, .editable",
            start: function() {
                $(this).css('zIndex', ++App.highestZIndex);
                $(this).data('drag-origin-layout', {
                    left: parseFloat($(this).css('left')) || 0,
                    top: parseFloat($(this).css('top')) || 0,
                    width: $(this).outerWidth(),
                    height: $(this).outerHeight()
                });
                if (snapTolerance > 0) {
                    $(this).data('snapTargets', buildSnapTargets($(this)));
                }
            },
            drag: function(event, ui) {
                var targets = $(this).data('snapTargets');
                if (targets) {
                    applySmartSnap($(this), ui, targets, snapTolerance, snapGap);
                }
            },
            stop: function() {
                $(this).removeData('snapTargets');
                $(this).removeData('drag-origin-layout');
                clampPanelToCanvas($(this), edgeGap);
                if ($(this).hasClass('minimized')) {
                    var viewportHeight = $(window).height() - 60;
                    var panelBottom = $(this).offset().top + $(this).outerHeight();
                    if (panelBottom >= viewportHeight) {
                        alert('Minimized Panel ID: ' + $(this).attr('id') + ' is touching the bottom of the screen.');
                    }
                }
                if (typeof window.requestImmediateSave === 'function') {
                    window.requestImmediateSave();
                } else if (typeof window.scheduleAutosave === 'function') {
                    window.scheduleAutosave();
                }
            }
        };
        if (gridSize > 0) {
            dragOptions.grid = [gridSize, gridSize];
        }

        var resizeOptions = {
            minHeight: App.panel_min_height || 240,
            minWidth: 250,
            snapTolerance: snapTolerance,
            handles: 'n,e,s,w,se,sw,ne,nw',
            start: function(event, ui) {
                var resizable = $(this).data('ui-resizable');
                var axis = resizable ? resizable.axis : '';
                $(this).data('resizeAxis', axis);
                if (snapTolerance > 0) {
                    $(this).data('resizeTargets', buildSnapTargets($(this)));
                }
                $(this).data('resizeMin', {
                    width: resizable ? resizable.options.minWidth : 0,
                    height: resizable ? resizable.options.minHeight : 0
                });
            },
            resize: function(event, ui) {
                var targets = $(this).data('resizeTargets');
                var axis = $(this).data('resizeAxis');
                var minSize = $(this).data('resizeMin');
                if (targets) {
                    applySmartResizeSnap($(this), ui, targets, snapTolerance, snapGap, axis, minSize);
                }
                clampResizeToCanvas($(this), ui, edgeGap, axis);
            },
            stop: function() {
                $(this).removeData('resizeTargets');
                $(this).removeData('resizeAxis');
                $(this).removeData('resizeMin');
                if (typeof window.requestImmediateSave === 'function') {
                    window.requestImmediateSave();
                } else if (typeof window.scheduleAutosave === 'function') {
                    window.scheduleAutosave();
                }
            }
        };
        if (gridSize > 0) {
            resizeOptions.grid = [gridSize, gridSize];
        }

        $panel.draggable(dragOptions).resizable(resizeOptions);

        function makePanelSortable(panelId, listClass) {
            $('#' + panelId + ' .' + listClass).sortable({
                placeholder: "sortable-placeholder",
                update: function(event, ui) {
                    if (typeof window.updateProcessNumbers === 'function') {
                        updateProcessNumbers(panelId);
                    }
                }
            }).disableSelection();
        }

        var panelId = $panel.attr('id');
        makePanelSortable(panelId, 'process-list');
        makePanelSortable(panelId, 'qa-list');
        makePanelSortable(panelId, 'todo-list');
    };

    Panels.makePanelsInterconnected = function() {
        $('.todo-list').sortable({
            connectWith: ".todo-list",
            placeholder: "sortable-placeholder",
            helper: 'clone',
            appendTo: 'body',
            start: function(event, ui) { ui.item.addClass('being-dragged'); },
            stop: function(event, ui) { ui.item.removeClass('being-dragged'); }
        }).disableSelection();
    };

    Panels.init = function() {
        // Remove previous handlers to prevent duplicates
        $(document).off('.panels');

        // Delete panel
        $(document).on('click.panels', '.delete-panel', function() {
            if (confirm('Are you sure you want to delete this panel/note?')) {
                var $panel = $(this).closest('.panel');
                var pid = $panel.attr('id');
                if (typeof window.closeMobilePanel === 'function' && typeof window.mobileState !== 'undefined') {
                    var ms = window.mobileState || {};
                    if (ms.currentPanelId === pid) window.closeMobilePanel();
                }
                $panel.remove();
                if (typeof window.handlePanelDeleted === 'function') {
                    window.handlePanelDeleted(pid);
                }
                if (typeof window.requestImmediateSave === 'function') {
                    window.requestImmediateSave();
                } else if (typeof window.scheduleAutosave === 'function') {
                    window.scheduleAutosave();
                }
            }
        });

        // If panels already exist on the page, ensure they are interactive
        $('.panel').each(function() { Panels.makePanelInteractive($(this)); });
        Panels.makePanelsInterconnected();
    };

    window.Panels = Panels;
})(window, jQuery);
