// When the document is ready, execute this function
$(document).ready(function () {
    $(document).on('mousedown touchstart keydown input', function (e) {
        hasUserInteraction = true;
        // Don't re-render banner when clicking the take-control link (destroys the target)
        if (e.target && e.target.closest && e.target.closest('.take-control-link')) return;
        if (authUser && boardID && canEditBoardAccess() && !boardLockState.held) {
            ensureBoardLock();
        }
    });

    var BOARD_API_URL = 'board.php';
    var TEMPLATE_API_URL = BOARD_API_URL + '?action=templates';
    var ARCHIVE_API_URL = BOARD_API_URL + '?action=archive';
    var AUTH_API_URL = 'auth.php';
    var AUTOSAVE_DELAY = 2000;
    var autosaveTimer = null;
    var isSaving = false;
    var pendingAutosave = false;
    var isLoadingBoard = false;
    var authToken = '';
    var authUser = null;
    var isReadOnly = false;
    var boardRevision = '';
    var boardAccess = { isOwner: false, isShared: false, isPublic: false };
    var hasPendingChanges = false;
    var hasUserInteraction = false;
    var hasLoadedBoard = false;
    var suppressMutationsUntil = 0;
    var boardSessionId = 0;
    var saveRequestId = 0;
    var saveState = { inFlight: false, session: 0, requestId: 0, boardId: '' };
    var activeSavePromise = null;
    var lastSaveError = null;
    var BOARD_LOCK_PANEL_ID = '__board__';
    var clientSessionId = getClientSessionId();
    var boardLockState = {
        boardId: '',
        held: false,
        pending: false,
        lockedBy: null,
        expiresAt: null,
        renewTimer: null,
        retryTimer: null,
        stolenByOwnSession: false
    };

    // BroadcastChannel for instant cross-tab lock notification
    var lockChannel = null;
    try {
        if (typeof BroadcastChannel === 'function') {
            lockChannel = new BroadcastChannel('draggle-board-lock');
            lockChannel.onmessage = function (ev) {
                var msg = ev.data;
                if (!msg || msg.type !== 'lock-stolen') return;
                if (msg.sessionId === clientSessionId) return;
                if (msg.boardId === boardID && boardLockState.held) {
                    clearBoardLockTimers();
                    boardLockState.held = false;
                    boardLockState.stolenByOwnSession = true;
                    boardLockState.lockedBy = msg.lockedBy || null;
                    updateReadOnlyFromLock();
                }
            };
        }
    } catch (e) { }

    function getClientSessionId() {
        var key = 'draggleSessionId';
        var existing = '';
        try {
            existing = sessionStorage.getItem(key) || '';
        } catch (e) {
            existing = '';
        }
        if (existing) return existing;
        var id = '';
        if (window.crypto && typeof window.crypto.randomUUID === 'function') {
            id = window.crypto.randomUUID();
        } else {
            id = 'sess-' + Date.now().toString(16) + '-' + Math.random().toString(16).slice(2);
        }
        try {
            sessionStorage.setItem(key, id);
        } catch (e) {
            // Ignore storage failures; fall back to in-memory id.
        }
        return id;
    }

    function beginBoardSession() {
        boardSessionId += 1;
        saveState.inFlight = false;
        saveState.session = boardSessionId;
        saveState.requestId = 0;
        saveState.boardId = '';
        isSaving = false;
        pendingAutosave = false;
        if (autosaveTimer) {
            clearTimeout(autosaveTimer);
            autosaveTimer = null;
        }
        releaseBoardLock({ silent: true });
    }

    function setBoardRevision(value) {
        boardRevision = value || '';
        window.boardRevision = boardRevision;
    }
    setBoardRevision('');
    window.setBoardRevision = setBoardRevision;

    function markDirty() {
        hasPendingChanges = true;
        if (typeof updateSaveStatus === 'function') updateSaveStatus();
    }
    window.markDirty = markDirty;

    function noteUserInteraction() {
        hasUserInteraction = true;
    }
    window.noteUserInteraction = noteUserInteraction;

    function getBoardIdFromUrl() {
        var params = new URLSearchParams(window.location.search);
        return params.get('boardId');
    }

    function setBoardIdInUrl(id) {
        var params = new URLSearchParams(window.location.search);
        if (id) {
            params.set('boardId', id);
        } else {
            params.delete('boardId');
        }
        var newUrl = window.location.pathname + (params.toString() ? '?' + params.toString() : '');
        window.history.replaceState({}, '', newUrl);
    }

    function setAuthMessage(message) {
        var el = document.getElementById('auth-message');
        if (!el) return;
        el.textContent = message || '';
    }

    function showAuthScreen(message) {
        document.body.classList.add('auth-active');
        setAuthMessage(message || '');
    }

    function hideAuthScreen() {
        document.body.classList.remove('auth-active');
        setAuthMessage('');
    }

    function setReadOnlyMode(readOnly, options) {
        var opts = options || {};
        isReadOnly = !!readOnly;
        document.body.classList.toggle('read-only', isReadOnly);
        applyReadOnlyState();
        if (typeof updateSaveStatus === 'function') updateSaveStatus();
        var banner = document.getElementById('public-banner');
        if (banner) {
            if (!isReadOnly) {
                banner.hidden = true;
            } else if (opts.reason === 'locked') {
                banner.innerHTML = '';
                var ownerLabel = opts.sameUser
                    ? 'Open in another window.'
                    : (opts.ownerEmail ? ('Editing by ' + opts.ownerEmail + '.') : 'Another session is editing this board.');
                banner.appendChild(document.createTextNode('Read-only: ' + ownerLabel + ' '));
                if (opts.sameUser) {
                    var takeBtn = document.createElement('a');
                    takeBtn.href = '#';
                    takeBtn.textContent = 'Edit here instead';
                    takeBtn.className = 'take-control-link';
                    takeBtn.style.cssText = 'color:inherit;text-decoration:underline;cursor:pointer;font-weight:bold;';
                    banner.appendChild(takeBtn);
                }
                banner.hidden = false;
            } else if (opts.reason === 'checking') {
                banner.textContent = 'Checking editor lock...';
                banner.hidden = false;
            } else {
                var isPublicBoard = !!(window.App && window.App.isPublic);
                if (isPublicBoard) {
                    banner.textContent = 'Viewing mode only. Log in or switch accounts to edit.';
                } else if (!authUser) {
                    banner.textContent = 'Private board. Log in to access it.';
                } else {
                    banner.textContent = 'Private board. Ask the owner to share it with your account to edit.';
                }
                banner.hidden = !isReadOnly;
            }
        }
        updateBoardMenuVisibility();
    }
    window.isBoardReadOnly = function () {
        return isReadOnly;
    };

    // Delegated handler so the link survives banner DOM rebuilds from mousedown
    $(document).on('click', '.take-control-link', function (e) {
        e.preventDefault();
        boardLockState.stolenByOwnSession = false;
        acquireBoardLock({ steal: true });
    });

    function applyReadOnlyState() {
        var readOnly = !!isReadOnly;
        var $scope = $('#canvas, #mobile-shell');
        if (readOnly) {
            $('.context-menu').remove();
            $('.overlay-panel').remove();
            $('.panel-lock-badge').remove();
            $('.panel').removeClass('locked-by-other locked-by-me');
        }
        $scope.find('[contenteditable]').each(function () {
            var $el = $(this);
            if (readOnly) {
                if ($el.data('readonly-original') === undefined) {
                    $el.data('readonly-original', $el.attr('contenteditable'));
                }
                $el.attr('contenteditable', 'false');
            } else if ($el.data('readonly-original') !== undefined) {
                var original = $el.data('readonly-original');
                if (original === null || original === '') {
                    $el.removeAttr('contenteditable');
                } else {
                    $el.attr('contenteditable', original);
                }
                $el.removeData('readonly-original');
            }
        });

        $scope.find('input, textarea, select').each(function () {
            var $el = $(this);
            if (readOnly) {
                if ($el.data('readonly-input') === undefined) {
                    $el.data('readonly-input', $el.prop('readonly'));
                }
                if ($el.data('readonly-disabled') === undefined) {
                    $el.data('readonly-disabled', $el.prop('disabled'));
                }
                var type = ($el.attr('type') || '').toLowerCase();
                if (type === 'checkbox' || type === 'radio') {
                    $el.prop('disabled', true);
                } else {
                    $el.prop('readonly', true);
                }
            } else {
                if ($el.data('readonly-input') !== undefined) {
                    $el.prop('readonly', $el.data('readonly-input'));
                    $el.removeData('readonly-input');
                }
                if ($el.data('readonly-disabled') !== undefined) {
                    $el.prop('disabled', $el.data('readonly-disabled'));
                    $el.removeData('readonly-disabled');
                }
            }
        });
        toggleListInteractions(!readOnly);

        var mobileActive = (typeof mobileState !== 'undefined' && mobileState.active);
        if (readOnly) {
            if (typeof disablePanelInteractions === 'function') {
                disablePanelInteractions();
            }
        } else if (!mobileActive) {
            if (typeof enablePanelInteractions === 'function') {
                enablePanelInteractions();
            }
        }
    }

    function updateMenuButtons() {
        var isOwner = !!boardAccess.isOwner;
        $('#settings').toggle(isOwner);
        $('#shareBoard').toggle(isOwner);
        $('#deleteBoard').toggle(isOwner);
        updateBoardMenuVisibility();
    }

    function updateBoardMenuVisibility() {
        var $panel = $('#boardMenuPanel');
        if (!$panel.length) return;
        if (isReadOnly) {
            $panel.find('button').hide();
            $panel.find('#logout').show();
        } else {
            $panel.find('button').show();
            $('#settings').toggle(!!boardAccess.isOwner);
            $('#shareBoard').toggle(!!boardAccess.isOwner);
            $('#deleteBoard').toggle(!!boardAccess.isOwner);
        }
    }
    updateMenuButtons();

    function updateBoardAccess(meta) {
        var next = meta || {};
        boardAccess = {
            isOwner: (typeof next.isOwner !== 'undefined') ? !!next.isOwner : boardAccess.isOwner,
            isShared: (typeof next.isShared !== 'undefined') ? !!next.isShared : boardAccess.isShared,
            isPublic: (typeof next.isPublic !== 'undefined') ? !!next.isPublic : boardAccess.isPublic
        };
        updateMenuButtons();
    }

    function canEditBoardAccess() {
        return !!(boardAccess.isOwner || boardAccess.isShared);
    }

    function canEditBoard() {
        if (!canEditBoardAccess()) return false;
        if (boardLockState.lockedBy && !boardLockState.held) return false;
        return true;
    }
    window.updateBoardAccess = updateBoardAccess;
    window.canEditBoard = canEditBoard;

    function setAuthState(user, token) {
        var previousUser = authUser;
        var previousToken = authToken;
        if (!user && previousUser && typeof releaseAllLocks === 'function') {
            releaseAllLocks();
        }
        if (!user && previousUser && typeof releaseBoardLock === 'function') {
            releaseBoardLock({ silent: true });
        }
        authUser = user || null;
        authToken = token || '';
        if (authToken) {
            localStorage.setItem('authToken', authToken);
        } else {
            localStorage.removeItem('authToken');
        }
        var userLabel = document.getElementById('boardUser');
        if (userLabel) {
            userLabel.textContent = authUser ? ('Signed in as ' + authUser.email) : '';
        }
        if (authUser) {
            hideAuthScreen();
        } else {
            showAuthScreen('');
            updateBoardAccess({ isOwner: false, isShared: false, isPublic: false });
        }
        if (!authUser && typeof stopLockPolling === 'function') {
            stopLockPolling();
        }
        if (mobileState.active) {
            renderMobilePanelList();
            updateMobileHeaderButtons();
        }
        if (typeof updateMobileMode === 'function') {
            // Re-evaluate mobile shell visibility when auth state changes
            setTimeout(updateMobileMode, 0);
        }
        if (typeof updateSaveStatus === 'function') updateSaveStatus();
    }

    function handleAuthSuccess(data) {
        var user = { id: data.userId, email: data.email };
        var token = data.token || authToken || '';
        setAuthState(user, token);
        setReadOnlyMode(false);
        lastBoardId = data.lastBoardId || getStoredLastBoardId() || '';
    }

    function authFetch(url, options) {
        var opts = options || {};
        opts.headers = opts.headers || {};
        if (authToken) {
            opts.headers['Authorization'] = 'Bearer ' + authToken;
            opts.headers['X-Auth-Token'] = authToken;
        }
        if (!opts.credentials) opts.credentials = 'include';
        // Fallback: also pass token in query string for environments that strip auth headers
        if (authToken && typeof url === 'string' && url.indexOf('token=') === -1) {
            var separator = url.indexOf('?') === -1 ? '?' : '&';
            url = url + separator + 'token=' + encodeURIComponent(authToken);
        }
        return fetch(url, opts);
    }
    window.authFetch = authFetch;

    // Active board ID (from URL if present)
    var boardID = getBoardIdFromUrl() || '';
    var lastBoardId = '';
    var isNewBoard = !boardID;
    var lastSavedBoardId = boardID || '';

    function resolveActiveBoardId() {
        var candidate = window.boardID || boardID || getBoardIdFromUrl();
        return candidate || '';
    }

    // Handle browser back/forward navigation
    window.addEventListener('popstate', function () {
        var urlId = getBoardIdFromUrl();
        // If the URL ID differs from our current state, reload to sync
        if (urlId !== boardID) {
            if (urlId) {
                loadBoardFromServer(urlId);
            } else {
                newBoard();
            }
        }
    });

    // Declare vaiables
    var grid_size = 0;
    var snap_tolerance = 12;
    var snap_gap = 5;
    var panel_width = 640; // Default panel width (slightly reduced)
    var panel_height = 400; // Default panel height
    var panel_min_height = 200; // Minimum panel height
    var initial_pos_x = 0;
    var initial_pos_y = 0;
    var highestZIndex = 100; // Set the initial z-index for panels
    var backgrounds = [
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

    function getGridSize(fallback) {
        if (window.App && typeof window.App.grid_size === 'number') return window.App.grid_size;
        if (typeof grid_size === 'number') return grid_size;
        return typeof fallback === 'number' ? fallback : 0;
    }

    // Expose shared app config for modules
    window.App = window.App || {};
    window.App.grid_size = grid_size;
    window.App.snap_tolerance = snap_tolerance;
    window.App.snap_gap = snap_gap;
    window.App.panel_width = panel_width;
    window.App.panel_height = panel_height;
    window.App.panel_min_height = panel_min_height;
    window.App.initial_pos_x = initial_pos_x;
    window.App.initial_pos_y = initial_pos_y;
    window.App.highestZIndex = highestZIndex;
    window.App.backgrounds = backgrounds;
    window.App.isPublic = false;
    window.App.isDefault = false;
    window.App.theme = 'dark';
    if (typeof window.applyBoardTheme === 'function') {
        window.applyBoardTheme(window.App.theme);
    }
    // Expose boardID globally for helpers
    window.boardID = boardID;

    function clearBoardLockTimers() {
        if (boardLockState.renewTimer) {
            clearTimeout(boardLockState.renewTimer);
            boardLockState.renewTimer = null;
        }
        if (boardLockState.retryTimer) {
            clearTimeout(boardLockState.retryTimer);
            boardLockState.retryTimer = null;
        }
    }

    function resetBoardLockState() {
        clearBoardLockTimers();
        boardLockState.boardId = '';
        boardLockState.held = false;
        boardLockState.pending = false;
        boardLockState.lockedBy = null;
        boardLockState.expiresAt = null;
        boardLockState.stolenByOwnSession = false;
    }

    function scheduleBoardLockRetry() {
        if (boardLockState.retryTimer) return;
        boardLockState.retryTimer = setTimeout(function () {
            boardLockState.retryTimer = null;
            acquireBoardLock();
        }, 10000);
    }

    function scheduleBoardLockRenewal(expiresAt) {
        if (boardLockState.renewTimer) {
            clearTimeout(boardLockState.renewTimer);
            boardLockState.renewTimer = null;
        }
        // Renew every 30s so stolen locks are detected quickly cross-device,
        // but no later than 5s before expiry
        var expiryMs = expiresAt ? new Date(expiresAt).getTime() : (Date.now() + 180000);
        var beforeExpiry = expiryMs - Date.now() - 5000;
        var renewIn = Math.max(10000, Math.min(30000, beforeExpiry));
        boardLockState.renewTimer = setTimeout(function () {
            boardLockState.renewTimer = null;
            acquireBoardLock();
        }, renewIn);
    }

    function updateReadOnlyFromLock() {
        var hasAccess = canEditBoardAccess();
        var lockedByOther = !!(boardLockState.lockedBy && !boardLockState.held);
        var pending = !!boardLockState.pending && hasAccess;
        var opts = null;
        if (lockedByOther) {
            opts = {
                reason: 'locked',
                ownerEmail: (boardLockState.lockedBy && boardLockState.lockedBy.email) ? boardLockState.lockedBy.email : '',
                sameUser: !!boardLockState.stolenByOwnSession
            };
        } else if (pending) {
            opts = { reason: 'checking' };
        }
        setReadOnlyMode(!hasAccess || lockedByOther || pending, opts);
    }

    async function acquireBoardLock(options) {
        var opts = options || {};
        var silent = !!opts.silent;
        var steal = !!opts.steal;
        if (!authUser || !boardID || !canEditBoardAccess()) {
            resetBoardLockState();
            if (!silent) {
                updateReadOnlyFromLock();
            }
            return false;
        }
        var targetBoardId = boardID;
        if (boardLockState.held && boardLockState.boardId === targetBoardId && !steal) {
            boardLockState.pending = false;
            if (!silent) {
                updateReadOnlyFromLock();
            }
            scheduleBoardLockRenewal(boardLockState.expiresAt);
            return true;
        }
        if (!silent) {
            boardLockState.pending = true;
            updateReadOnlyFromLock();
        } else {
            boardLockState.pending = false;
        }
        try {
            var lockPayload = { boardId: targetBoardId, panelId: BOARD_LOCK_PANEL_ID, sessionId: clientSessionId };
            if (steal) lockPayload.steal = true;
            var res = await authFetch('board.php?action=lock', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(lockPayload)
            });
            var data = await res.json();
            if (targetBoardId !== boardID) return false;
            if (res.status === 409 || data.locked === false) {
                boardLockState.boardId = targetBoardId;
                boardLockState.held = false;
                boardLockState.pending = false;
                boardLockState.lockedBy = data.lockedBy || null;
                boardLockState.expiresAt = data.expiresAt || null;
                boardLockState.stolenByOwnSession = !!data.sameUser;
                if (!silent || (boardLockState.lockedBy && !boardLockState.held)) {
                    updateReadOnlyFromLock();
                }
                // Don't auto-retry if same user on different session (prevents ping-pong)
                if (!data.sameUser) {
                    scheduleBoardLockRetry();
                }
                return false;
            }
            if (!res.ok) {
                throw new Error((data && data.error) ? data.error : 'Board lock failed');
            }
            boardLockState.boardId = targetBoardId;
            boardLockState.held = true;
            boardLockState.pending = false;
            boardLockState.stolenByOwnSession = false;
            boardLockState.lockedBy = authUser ? { id: authUser.id, email: authUser.email } : null;
            boardLockState.expiresAt = data.expiresAt || null;
            scheduleBoardLockRenewal(boardLockState.expiresAt);
            if (!silent) {
                updateReadOnlyFromLock();
            }
            // Notify other tabs in this browser that we took the lock
            try {
                if (lockChannel) {
                    lockChannel.postMessage({
                        type: 'lock-stolen',
                        boardId: targetBoardId,
                        sessionId: clientSessionId,
                        lockedBy: { id: authUser.id, email: authUser.email }
                    });
                }
            } catch (e) { }
            return true;
        } catch (err) {
            if (targetBoardId !== boardID) return false;
            boardLockState.held = false;
            boardLockState.pending = false;
            if (!silent) {
                updateReadOnlyFromLock();
            }
            scheduleBoardLockRetry();
            return false;
        }
    }

    async function releaseBoardLock(options) {
        var opts = options || {};
        clearBoardLockTimers();
        if (!boardLockState.held || !boardLockState.boardId) {
            resetBoardLockState();
            return;
        }
        var releaseId = boardLockState.boardId;
        resetBoardLockState();
        if (!authUser) return;
        try {
            await authFetch('board.php?action=unlock', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ boardId: releaseId, panelId: BOARD_LOCK_PANEL_ID, sessionId: clientSessionId }),
                keepalive: true
            });
        } catch (err) { }
    }

    function ensureBoardLock() {
        if (!authUser || !boardID || !canEditBoardAccess()) {
            boardLockState.pending = false;
            updateReadOnlyFromLock();
            return;
        }
        if (boardLockState.lockedBy && !boardLockState.held) {
            boardLockState.pending = false;
            updateReadOnlyFromLock();
            return;
        }
        if (boardLockState.held && boardLockState.boardId === boardID) {
            boardLockState.pending = false;
            updateReadOnlyFromLock();
            scheduleBoardLockRenewal(boardLockState.expiresAt);
            return;
        }
        if (boardLockState.pending) return;
        boardLockState.pending = true;
        updateReadOnlyFromLock();
        // First acquisition steals from other sessions of the same user
        acquireBoardLock({ steal: true });
    }

    // Basic lock manager for panels (used primarily for tables)
    var lockState = {
        active: {},
        held: {},
        pollTimer: null,
        renewTimers: {}
    };
    async function loadInitialBoardAfterAuth() {
        var targetBoard = boardID || lastBoardId || '';
        if (!targetBoard) {
            targetBoard = await resolveInitialBoardId();
        }
        if (targetBoard) {
            loadBoardFromServer(targetBoard);
        } else {
            newBoard();
        }
    }

    async function ensureDemoBoard() {
        var items = [
            {
                id: 'demo-image',
                title: 'Pancakes',
                panelBg: '',
                type: 'image',
                url: 'https://images.unsplash.com/photo-1598214886806-c87b84b7078b?q=80&w=1450&auto=format&fit=crop&ixlib=rb-4.1.0&ixid=M3wxMjA3fDB8MHxwaG90by1wYWdlfHx8fGVufDB8fHx8fA%3D%3D',
                hideUrl: true,
                caption: 'Fluffy pancakes with berries and maple syrup.',
                hideCaption: false,
                layoutDesktop: {
                    left: 20,
                    top: 80,
                    width: 736,
                    height: 696,
                    zIndex: 101
                },
                location: {
                    top: 80,
                    left: 20
                },
                size: {
                    width: 736,
                    height: 696
                },
                zIndex: 101
            },
            {
                id: 'demo-checklist',
                title: 'Ingredient Checklist',
                panelBg: '',
                type: 'checklist',
                todos: [
                    {
                        id: 'demo-ingredient-1',
                        text: 'All-purpose flour',
                        checked: true,
                        description: '',
                        date: '',
                        subtasks: []
                    },
                    {
                        id: 'demo-ingredient-2',
                        text: 'Baking powder + salt',
                        checked: false,
                        description: '',
                        date: '',
                        subtasks: []
                    },
                    {
                        id: 'demo-ingredient-3',
                        text: 'Milk + egg',
                        checked: false,
                        description: '',
                        date: '',
                        subtasks: []
                    },
                    {
                        id: 'demo-ingredient-4',
                        text: 'Butter (melted)',
                        checked: false,
                        description: '',
                        date: '',
                        subtasks: []
                    },
                    {
                        id: 'demo-ingredient-5',
                        text: 'Fruit toppings',
                        checked: false,
                        description: '',
                        date: '',
                        subtasks: [
                            {
                                id: 'demo-ingredient-5a',
                                text: 'Strawberries',
                                checked: false,
                                dueDate: '',
                                description: ''
                            },
                            {
                                id: 'demo-ingredient-5b',
                                text: 'Blueberries',
                                checked: false,
                                dueDate: '',
                                description: ''
                            }
                        ]
                    }
                ],
                layoutDesktop: {
                    left: 1302,
                    top: 468,
                    width: 559,
                    height: 587,
                    zIndex: 191
                },
                location: {
                    top: 468,
                    left: 1302
                },
                size: {
                    width: 559,
                    height: 587
                },
                zIndex: 191
            },
            {
                id: 'demo-note-description',
                title: 'Recipe Description',
                panelBg: '',
                type: 'note',
                content: '<p>A classic, fluffy pancake stack with crisp edges and soft centres.</p><p>Use fresh berries and a drizzle of maple syrup for the finishing touch.</p>',
                layoutDesktop: {
                    left: 761,
                    top: 80,
                    width: 536,
                    height: 386,
                    zIndex: 164
                },
                location: {
                    top: 80,
                    left: 761
                },
                size: {
                    width: 536,
                    height: 386
                },
                zIndex: 164
            },
            {
                id: 'demo-process',
                title: 'Cooking Method',
                panelBg: '',
                type: 'process',
                showNumbers: true,
                steps: [
                    {
                        id: 'demo-step-1',
                        text: 'Preheat the pan',
                        description: 'Medium heat, lightly buttered',
                        time: '2 min'
                    },
                    {
                        id: 'demo-step-2',
                        text: 'Mix dry ingredients',
                        description: 'Flour, baking powder, salt',
                        time: ''
                    },
                    {
                        id: 'demo-step-3',
                        text: 'Whisk wet ingredients',
                        description: 'Milk, egg, melted butter',
                        time: ''
                    },
                    {
                        id: 'demo-step-4',
                        text: 'Combine',
                        description: 'Stir until just mixed',
                        time: ''
                    },
                    {
                        id: 'demo-step-5',
                        text: 'Cook each side',
                        description: 'Pour batter, flip when bubbly',
                        time: '2-3 min'
                    },
                    {
                        id: 'demo-step-6',
                        text: 'Serve',
                        description: 'Top with fruit and syrup',
                        time: ''
                    }
                ],
                layoutDesktop: {
                    left: 761,
                    top: 468,
                    width: 536,
                    height: 587,
                    zIndex: 185
                },
                location: {
                    top: 468,
                    left: 761
                },
                size: {
                    width: 536,
                    height: 587
                },
                zIndex: 185
            },
            {
                id: 'demo-table',
                title: 'Nutrition (per serving)',
                panelBg: '',
                type: 'table',
                content: '<tbody><tr><th>Item</th><th>Amount</th></tr><tr><td>Calories</td><td>320</td></tr><tr><td>Protein</td><td>9g</td></tr><tr><td>Carbs</td><td>45g</td></tr><tr><td>Fat</td><td>12g</td></tr></tbody>',
                layoutDesktop: {
                    left: 1302,
                    top: 80,
                    width: 559,
                    height: 383,
                    zIndex: 189
                },
                location: {
                    top: 80,
                    left: 1302
                },
                size: {
                    width: 559,
                    height: 383
                },
                zIndex: 189
            },
            {
                id: 'demo-list',
                title: 'Serving Ideas',
                panelBg: '',
                type: 'list',
                listStyle: 'unordered',
                todos: [
                    {
                        id: 'demo-list-1',
                        text: 'Greek yogurt + honey',
                        checked: false,
                        description: '',
                        date: '',
                        subtasks: []
                    },
                    {
                        id: 'demo-list-2',
                        text: 'Banana + peanut butter',
                        checked: false,
                        description: '',
                        date: '',
                        subtasks: []
                    },
                    {
                        id: 'demo-list-3',
                        text: 'Chocolate chips + whipped cream',
                        checked: false,
                        description: '',
                        date: '',
                        subtasks: []
                    }
                ],
                layoutDesktop: {
                    left: 20,
                    top: 781,
                    width: 736,
                    height: 274,
                    zIndex: 163
                },
                location: {
                    top: 781,
                    left: 20
                },
                size: {
                    width: 736,
                    height: 274
                },
                zIndex: 163
            },
            {
                id: 'demo-shelf',
                title: 'Draggle.app',
                panelBg: '',
                type: 'shelf',
                items: [
                    {
                        kind: 'note',
                        note: {
                            id: 'note-1767960749648-0fd8',
                            title: 'Click Here',
                            content: '<p>Draggle is a planning app designed to be simple yet flexible.</p><p><br></p><p><strong>Boards</strong> are a visual blank canvas where you can arrange <strong>Panels</strong> of various types to create custom layouts to suit your project workflow. You may have multiple boards, and use the Board picker to switch between them.</p><p><br></p><p><strong>Panels</strong> are elements used to display different types of information. To create a Panel, right click on the Board Canvas. This will bring up a list of available panel types.</p><p><br></p><p>Shelves are a special type of panel, which can be used to store panels within a board (like the one this note was stored on).</p><p><br></p><p>Board appearance can be customised using the Board Settings option on the main menu, including background, font size, and colour scheme.</p><p><br></p><p>You can share boards with other users, to allow collaboration on projects. Simply allow access using the option in the main menu.</p><p><br></p><p>To return this Note to the shelf, simply drag it back to the shelf it came from (or use the \'Tidy Shelf\' option on the Draggle.app Shelf).</p>',
                            size: {
                                width: 1814,
                                height: 975
                            },
                            panelBg: '',
                            position: {
                                x: 20,
                                y: 80
                            },
                            contentLocked: false,
                            lastShelfId: 'demo-shelf'
                        },
                        title: 'Click Here'
                    },
                    {
                        kind: 'panel',
                        panel: {
                            id: 'qna-1767960736363-6gdq',
                            type: 'Q&A',
                            title: 'FAQs',
                            html: `<div class="panel qa-panel" id="qna-1767960736363-6gdq" style="left: 1522.8px; top: 654px; width: 1100.49px; height: 974.618px; min-width: 250px; min-height: 200px; z-index: 214; opacity: 0.95;">
            <div class="handle ui-draggable-handle"></div>
            <div class="corner-buttons" style="display: flex; visibility: visible; opacity: 1;">
                <button class="panel-settings" aria-label="Panel settings">Settings</button>
            </div>
            <input type="text" class="panel-title" value="Q&amp;A 1">
            <ol class="qa-list ui-sortable"><li>
                <div class="qa-row">
                    <span class="qa-question" id="qa-60217955">What is a template?</span>
                <button type="button" class="mobile-item-menu" aria-label="Item menu">⋮</button></div>
                <div class="qa-answer">A template is a saved Panel which can be reused, for example a weekly checklist. To create a template, click on the menu on the top right of any panel (exc. Shelves and Images) and click 'Save as Template'. To use (or delete) the template, right click on the board canvas and select 'Use Template'.</div>
            </li><li>
                <div class="qa-row">
                    <span class="qa-question" id="qa-60370266">What is the Archive?</span>
                <button type="button" class="mobile-item-menu" aria-label="Item menu">⋮</button></div>
                <div class="qa-answer">The archive can be used to store panels which don't need to be displayed on a board. Click on the 'Archive' option in the panel menu to remove the panel from the board. If you would like to re-add the panel to any board, you can click on the 'Search Archive' option in the main menu. The will show a list of recently archived panels. Search for the panel you need, and click 'Restore'. This will add the panel to the active Board. Note: Archived Panels are never deleted, unless you use the Delete option.</div>
            </li><li class="" style="position: relative; left: 0px; top: 0px;">
                <div class="qa-row">
                    <span class="qa-question" id="qa-60601049">What is the Lock Content feature?</span>
                <button type="button" class="mobile-item-menu" aria-label="Item menu">⋮</button></div>
                <div class="qa-answer">This feature can be used to password protect sensitive content. The Panels content will be hidden, until you unlock it using your account password.</div>
            </li></ol>
            <input type="text" class="qa-input" placeholder="Add a question">
        </div>`,
                            layout: {
                                left: 761,
                                top: 80,
                                width: 1100,
                                height: 975
                            },
                            contentLocked: false,
                            lastShelfId: 'demo-shelf'
                        },
                        title: 'FAQs'
                    }
                ],
                layoutDesktop: {
                    left: 1867,
                    top: 468,
                    width: 413,
                    height: 587,
                    zIndex: 199
                },
                location: {
                    top: 468,
                    left: 1867
                },
                size: {
                    width: 413,
                    height: 587
                },
                zIndex: 199
            },
            {
                id: 'demo-1767959890356-f6zi',
                title: 'Helpful Links',
                panelBg: '',
                type: 'links',
                links: [
                    {
                        id: 'demo-link-1',
                        title: 'Pancake technique tips',
                        url: 'https://www.seriouseats.com/light-and-fluffy-pancakes-recipe',
                        newTab: true
                    },
                    {
                        id: 'demo-link-2',
                        title: 'Photo credit (Unsplash)',
                        url: 'https://unsplash.com/photos/food-on-white-ceramic-plate-c87b84b7078b',
                        newTab: true
                    }
                ],
                layoutDesktop: {
                    left: 1867,
                    top: 80,
                    width: 413,
                    height: 383,
                    zIndex: 198
                },
                location: {
                    top: 80,
                    left: 1867
                },
                size: {
                    width: 413,
                    height: 383
                },
                zIndex: 198
            }
        ];

        var payload = {
            boardTitle: 'Demo Board',
            settings: {
                backgroundMode: 'image',
                background: 'Jagged.jpg',
                backgroundColor: '#303030',
                opacity: 0.95,
                fontSize: 17,
                showTitle: true,
                isPublic: false,
                isDefault: false,
                theme: 'dark'
            },
            items: items
        };

        try {
            var res = await authFetch(BOARD_API_URL, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(payload)
            });
            if (!res.ok) return '';
            var data = await res.json();
            return data.boardId || '';
        } catch (e) {
            console.warn('Unable to create demo board', e);
            return '';
        }
    }

    function clearLockRenewal(panelId) {
        if (lockState.renewTimers[panelId]) {
            clearTimeout(lockState.renewTimers[panelId]);
            delete lockState.renewTimers[panelId];
        }
    }

    function applyLockStyles(locks) {
        lockState.active = {};
        $('.panel-lock-badge').remove();
        $('.panel').removeClass('locked-by-other locked-by-me');
        (locks || []).forEach(function (lock) {
            if (!lock || !lock.panelId) return;
            lockState.active[lock.panelId] = lock;
            var $panel = $('#' + lock.panelId);
            if (!$panel.length) return;
            var label = lock.userEmail || 'In use';
            if (lock.isMine) {
                $panel.addClass('locked-by-me');
                return;
            }
            $panel.addClass('locked-by-other');
            if ($panel.hasClass('table-panel')) {
                var $badge = $('<div class="panel-lock-badge"></div>').text('Editing: ' + label);
                $panel.append($badge);
            }
        });
    }

    async function refreshLocks() {
        if (!authUser || !boardID) return;
        try {
            var res = await authFetch('board.php?action=locks&boardId=' + encodeURIComponent(boardID));
            if (!res.ok) throw new Error('Lock fetch failed');
            var data = await res.json();
            applyLockStyles((data && data.locks) || []);
        } catch (err) {
            console.warn('Lock poll failed', err);
        }
    }

    function startLockPolling() {
        stopLockPolling();
        if (!authUser || !boardID || !canEditBoard()) return;
        refreshLocks();
        lockState.pollTimer = setInterval(refreshLocks, 15000);
    }

    function stopLockPolling() {
        releaseAllLocks();
        if (lockState.pollTimer) {
            clearInterval(lockState.pollTimer);
            lockState.pollTimer = null;
        }
        Object.keys(lockState.renewTimers || {}).forEach(clearLockRenewal);
        lockState.active = {};
        lockState.held = {};
        $('.panel-lock-badge').remove();
        $('.panel').removeClass('locked-by-other locked-by-me');
    }

    async function acquirePanelLock(panelId) {
        if (!panelId || !authUser || !boardID || !canEditBoard()) return false;
        if (lockState.held[panelId]) return true;
        try {
            var res = await authFetch('board.php?action=lock', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ boardId: boardID, panelId: panelId })
            });
            var data = await res.json();
            if (res.status === 409 || data.locked === false) {
                var owner = (data.lockedBy && data.lockedBy.email) ? data.lockedBy.email : 'another user';
                applyLockStyles((data && data.lockedBy) ? [{
                    panelId: panelId,
                    userId: data.lockedBy.id,
                    userEmail: data.lockedBy.email,
                    isMine: false
                }] : []);
                alert('This panel is currently being edited by ' + owner + '. Try again in a moment.');
                return false;
            }
            if (!res.ok) {
                throw new Error((data && data.error) ? data.error : 'Lock request failed');
            }
            lockState.held[panelId] = true;
            var expiryMs = data.expiresAt ? new Date(data.expiresAt).getTime() : (Date.now() + 45000);
            var renewIn = Math.max(10000, expiryMs - Date.now() - 5000);
            clearLockRenewal(panelId);
            lockState.renewTimers[panelId] = setTimeout(function () {
                acquirePanelLock(panelId);
            }, renewIn);
            refreshLocks();
            return true;
        } catch (err) {
            console.warn('Unable to acquire lock for panel', panelId, err);
            return false;
        }
    }

    async function releasePanelLock(panelId) {
        if (!panelId || !lockState.held[panelId]) return;
        clearLockRenewal(panelId);
        delete lockState.held[panelId];
        if (!authUser || !boardID) return;
        try {
            await authFetch('board.php?action=unlock', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ boardId: boardID, panelId: panelId }),
                keepalive: true
            });
            refreshLocks();
        } catch (err) {
            console.warn('Failed to release lock', err);
        }
    }

    function releaseAllLocks() {
        var held = Object.keys(lockState.held || {});
        if (held.length) {
            held.forEach(function (pid) { releasePanelLock(pid); });
        }
        if (typeof releaseBoardLock === 'function') {
            releaseBoardLock({ silent: true });
        }
    }

    var unloadFlushDone = false;
    function flushPendingSaveOnUnload() {
        // Fire a keepalive fetch so pending edits survive tab close / reload / navigation
        if (unloadFlushDone) return;
        try {
            if (isLoadingBoard) return;
            if (!hasPendingChanges && !pendingAutosave && !autosaveTimer) return;
            if (!hasLoadedBoard || !hasUserInteraction) return;
            if (!authUser || isReadOnly) return;
            var activeBoardId = resolveActiveBoardId();
            if (!activeBoardId && !isNewBoard && $('.panel').length > 0) return; // zombie state
            if (!activeBoardId && $('.panel').length === 0) {
                var currentTitle = (window.App && window.App.boardTitle) || $('#canvasTitle').text() || '';
                if (!currentTitle || currentTitle === 'New Board') return;
            }
            if (typeof window.collectBoardData !== 'function') return;
            var payload = window.collectBoardData();
            if (boardRevision) payload.revision = boardRevision;
            if (activeBoardId && !payload.boardId) payload.boardId = activeBoardId;
            payload.sessionId = clientSessionId;
            var url = BOARD_API_URL + (activeBoardId ? ('?id=' + encodeURIComponent(activeBoardId)) : '');
            if (authToken && url.indexOf('token=') === -1) {
                url += (url.indexOf('?') === -1 ? '?' : '&') + 'token=' + encodeURIComponent(authToken);
            }
            var body = JSON.stringify(payload);
            // Prefer fetch(keepalive) so PUT works; fall back to sendBeacon (POST) for new boards.
            try {
                fetch(url, {
                    method: activeBoardId ? 'PUT' : 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: body,
                    credentials: 'include',
                    keepalive: true
                });
                unloadFlushDone = true;
                return;
            } catch (e) { /* fall through to sendBeacon */ }
            if (!activeBoardId && navigator && typeof navigator.sendBeacon === 'function') {
                navigator.sendBeacon(url, new Blob([body], { type: 'application/json' }));
                unloadFlushDone = true;
            }
        } catch (e) { /* best-effort; swallow */ }
    }

    window.addEventListener('pagehide', flushPendingSaveOnUnload);
    window.addEventListener('beforeunload', flushPendingSaveOnUnload);
    window.addEventListener('beforeunload', releaseAllLocks);

    window.Locks = {
        ensureLock: acquirePanelLock,
        release: releasePanelLock,
        start: startLockPolling,
        stop: stopLockPolling,
        isLockedByOther: function (panelId) {
            var lock = lockState.active[panelId];
            return !!(lock && !lock.isMine);
        }
    };

    // Mobile UI helpers/state
    var mobileBreakpoint = 800;
    var mobileState = {
        active: false,
        currentPanelId: null
    };

    function applyBoardTitleChange(newTitle) {
        if (isReadOnly) return;
        var title = (newTitle || '').trim();
        if (!title) title = 'Untitled Board';
        $('#canvasTitle').text(title);
        window.App = window.App || {};
        window.App.boardTitle = title;
        $('#mobile-board-title').text(title);
        if (mobileState.active && typeof renderMobilePanelList === 'function') {
            renderMobilePanelList();
        }
        if (typeof scheduleAutosave === 'function') {
            scheduleAutosave();
        }
    }
    window.applyBoardTitleChange = applyBoardTitleChange;

    function applyPanelContentLock($panel, locked, options) {
        if (!$panel || !$panel.length) return;
        var shouldLock = !!locked;
        var current = !!$panel.data('content-locked');
        $panel.data('content-locked', shouldLock);
        if (shouldLock) {
            if (!$panel.data('content-lock-prev')) {
                $panel.data('content-lock-prev', {
                    panelBg: $panel.data('panel-bg') || '',
                    inlineBg: $panel[0].style.backgroundColor || ''
                });
            }
            $panel.addClass('content-locked');
            if (!$panel.find('.content-lock-overlay').length) {
                var $overlay = $('<div class="content-lock-overlay"><button type="button" class="content-unlock-btn">View Content</button></div>');
                $panel.append($overlay);
            }
        } else {
            $panel.removeClass('content-locked');
            $panel.find('.content-lock-overlay').remove();
            var prev = $panel.data('content-lock-prev');
            if (prev) {
                if (prev.panelBg) {
                    $panel.css('background-color', prev.panelBg);
                    $panel.data('panel-bg', prev.panelBg);
                } else if (prev.inlineBg) {
                    $panel.css('background-color', prev.inlineBg);
                    $panel.removeData('panel-bg');
                } else {
                    $panel.css('background-color', '');
                    $panel.removeData('panel-bg');
                }
                $panel.removeData('content-lock-prev');
            }
        }
        if (!options || !options.silent) {
            if (current !== shouldLock) {
                if (typeof window.noteUserInteraction === 'function') {
                    window.noteUserInteraction();
                }
                if (typeof window.requestImmediateSave === 'function') {
                    window.requestImmediateSave();
                } else if (typeof window.scheduleAutosave === 'function') {
                    window.scheduleAutosave();
                }
            }
        }
        if ($panel.hasClass('image-panel') && typeof window.applyImagePanelOpacity === 'function') {
            window.applyImagePanelOpacity($panel);
        }
    }
    window.applyPanelContentLock = applyPanelContentLock;

    async function verifyCurrentPassword(password) {
        if (!authUser) return false;
        try {
            var res = await authFetch(AUTH_API_URL + '?action=verify_password', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ password: password })
            });
            if (res.status === 401) {
                setAuthState(null, '');
                showAuthScreen('Session expired. Log in again.');
                return false;
            }
            var data = null;
            try { data = await res.json(); } catch (e) { data = null; }
            if (!res.ok) return false;
            return !!(data && data.verified);
        } catch (err) {
            console.warn('Password verification failed', err);
            return false;
        }
    }

    async function requestPanelContentUnlock($panel) {
        if (isReadOnly) {
            alert('This board is read-only.');
            return false;
        }
        if (!authUser) {
            showAuthScreen('Log in to unlock panel content.');
            return false;
        }
        var password = prompt('Enter your password to view content.');
        if (password === null) return false;
        if (!password) {
            alert('Password required.');
            return false;
        }
        var verified = await verifyCurrentPassword(password);
        if (!verified) {
            alert('Incorrect password.');
            return false;
        }
        applyPanelContentLock($panel, false);
        return true;
    }

    async function togglePanelContentLock(panelId) {
        if (isReadOnly) return;
        if (!panelId) return;
        var $panel = $('#' + panelId);
        if (!$panel.length) return;
        var locked = !!$panel.data('content-locked');
        if (locked) {
            await requestPanelContentUnlock($panel);
        } else {
            applyPanelContentLock($panel, true);
        }
    }
    window.togglePanelContentLock = togglePanelContentLock;

    function updateMobileHeaderButtons() {
        var loggedIn = !!authUser;
        var $boardBtn = $('#mobile-switch-board');
        var $archiveBtn = $('#mobile-archive-btn');
        var $loginBtn = $('#mobile-login-btn');
        var $logoutBtn = $('#mobile-logout-btn');
        if (loggedIn) {
            $boardBtn.removeAttr('hidden').show();
            if ($archiveBtn.length) $archiveBtn.removeAttr('hidden').show();
            $loginBtn.attr('hidden', 'hidden').hide();
            if ($logoutBtn.length) $logoutBtn.removeAttr('hidden').show();
        } else {
            $boardBtn.attr('hidden', 'hidden').hide();
            if ($archiveBtn.length) $archiveBtn.attr('hidden', 'hidden').hide();
            $loginBtn.removeAttr('hidden').show();
            if ($logoutBtn.length) $logoutBtn.attr('hidden', 'hidden').hide();
        }
    }

    function ensureCornerButtonsVisible() {
        $('.panel').each(function () {
            var $panel = $(this);
            var $corner = $panel.find('.corner-buttons');
            if (!$corner.length) {
                $corner = $('<div class="corner-buttons"><button class="panel-settings" aria-label="Panel settings">Settings</button></div>');
                $panel.prepend($corner);
            }
            $corner.css({ display: 'flex', visibility: 'visible', opacity: 1 });
        });
    }

    function attachMobileItemMenus() {
        $('.panel .todo-item').each(function () {
            var $todo = $(this);
            if ($todo.find('.mobile-item-menu').length) return;
            var $menuBtn = $('<button type="button" class="mobile-item-menu" aria-label="Item menu">⋮</button>');
            var $content = $todo.find('.todo-content').first();
            if (!$content.length) {
                $todo.append($menuBtn);
            } else {
                $content.append($menuBtn);
            }
        });

        // Subtasks
        $('.panel .subtask').each(function () {
            var $sub = $(this);
            if ($sub.find('.mobile-item-menu').length) return;
            var $menuBtn = $('<button type="button" class="mobile-item-menu" aria-label="Item menu">⋮</button>');
            $sub.append($menuBtn);
        });
        $('.panel .process-item').each(function () {
            var $proc = $(this);
            var $li = $proc.closest('li');
            if ($li.find('.mobile-item-menu').length) return;
            var $menuBtn = $('<button type="button" class="mobile-item-menu" aria-label="Item menu">⋮</button>');
            var $row = $li.find('.process-row').first();
            if ($row.length) {
                $row.append($menuBtn);
            } else {
                var $desc = $li.find('.process-description').first();
                if ($desc.length) {
                    $menuBtn.insertBefore($desc);
                } else {
                    $li.append($menuBtn);
                }
            }
        });
        $('.panel .qa-question').each(function () {
            var $qa = $(this);
            var $li = $qa.closest('li');
            if ($li.find('.mobile-item-menu').length) return;
            var $menuBtn = $('<button type="button" class="mobile-item-menu" aria-label="Item menu">⋮</button>');
            var $row = $li.find('.qa-row').first();
            if ($row.length) {
                $row.append($menuBtn);
            } else {
                var $answer = $li.find('.qa-answer').first();
                if ($answer.length) {
                    $menuBtn.insertBefore($answer);
                } else {
                    $li.append($menuBtn);
                }
            }
        });
        ensureCornerButtonsVisible();
    }

    function openTodoContextMenu($todo, triggerOffset) {
        if (isReadOnly) return;
        if (!$todo || !$todo.length) return;
        var todoId = $todo.attr('id');
        if (!todoId) return;
        $('.context-menu').remove();
        var $menu = $('<div id="contextMenu" class="context-menu"></div>');
        $menu.append('<ul><li class="context-menu-item" data-action="edit" data-todo-id="' + todoId + '">Edit</li>' +
            '<li class="context-menu-item" data-action="delete" data-todo-id="' + todoId + '">Delete</li>' +
            '<li class="context-menu-item" data-action="add-subtask" data-todo-id="' + todoId + '">Add Subitem</li></ul>');
        $('body').append($menu);
        var top = triggerOffset ? (triggerOffset.top + (triggerOffset.height || 0)) : $todo.offset().top;
        var left = triggerOffset ? triggerOffset.left : $todo.offset().left;
        var menuWidth = $menu.outerWidth();
        var viewportWidth = $(window).width();
        // Keep menu on-screen for mobile button on the right
        var adjustedLeft = Math.min(left, Math.max(8, viewportWidth - menuWidth - 8));
        $menu.css({ top: top + 'px', left: adjustedLeft + 'px' });
    }

    function getLastBoardKey() {
        return authUser ? ('lastBoardId:' + authUser.id) : '';
    }

    function setLastBoardId(id) {
        var key = getLastBoardKey();
        if (!key || !id) return;
        localStorage.setItem(key, id);
    }

    async function resolveDefaultBoardId() {
        var boards = await fetchBoardsList();
        if (!boards.length) {
            var demoId = await ensureDemoBoard();
            if (demoId) return demoId;
        }
        var defaultBoard = boards.find(function (b) { return b && (b.is_default === 1 || b.is_default === true); });
        if (defaultBoard && defaultBoard.id) return defaultBoard.id;
        if (lastBoardId) {
            var exists = boards.some(function (b) { return b && b.id === lastBoardId; });
            if (exists) return lastBoardId;
        }
        return (boards[0] && boards[0].id) || '';
    }

    async function goToDefaultBoard() {
        try {
            var target = await resolveDefaultBoardId();
            if (!target) {
                alert('No boards found.');
                return;
            }
            await loadBoardFromServer(target);
        } catch (e) {
            console.error('Failed to load default board', e);
            alert('Unable to open default board: ' + (e && e.message ? e.message : e));
        }
    }

    function getStoredLastBoardId() {
        var key = getLastBoardKey();
        if (!key) return '';
        return localStorage.getItem(key) || '';
    }

    async function fetchBoardsList() {
        try {
            var res = await authFetch(BOARD_API_URL + '?list=1');
            if (!res.ok) return [];
            var data = await res.json();
            return (data && data.boards) || [];
        } catch (e) {
            return [];
        }
    }

    async function resolveInitialBoardId() {
        if (boardID) return boardID;
        var boards = await fetchBoardsList();
        if (!boards.length) {
            var demoId = await ensureDemoBoard();
            if (demoId) return demoId;
        }
        if (lastBoardId) {
            var exists = boards.some(function (b) { return b && b.id === lastBoardId; });
            if (exists) return lastBoardId;
        }
        var defaultBoard = boards.find(function (b) { return b && (b.is_default === 1 || b.is_default === true); });
        if (defaultBoard && defaultBoard.id) return defaultBoard.id;
        return (boards[0] && boards[0].id) || '';
    }

    makeSubtasksSortable();
    // Initialize modules when available
    if (window.Tables && typeof Tables.init === 'function') Tables.init();
    if (window.Panels && typeof Panels.init === 'function') Panels.init();
    if (window.ContextMenus && typeof ContextMenus.init === 'function') ContextMenus.init();
    if (window.UI && typeof UI.init === 'function') UI.init();
    attachMobileItemMenus();

    function initAuthUi() {
        var loginForm = document.getElementById('login-form');
        var registerForm = document.getElementById('register-form');
        var showLogin = document.getElementById('show-login');
        var showRegister = document.getElementById('show-register');

        if (showLogin && showRegister) {
            showLogin.addEventListener('click', function () {
                showLogin.classList.add('active');
                showRegister.classList.remove('active');
                if (loginForm) loginForm.hidden = false;
                if (registerForm) registerForm.hidden = true;
                setAuthMessage('');
            });
            showRegister.addEventListener('click', function () {
                showRegister.classList.add('active');
                showLogin.classList.remove('active');
                if (loginForm) loginForm.hidden = true;
                if (registerForm) registerForm.hidden = false;
                setAuthMessage('');
            });
        }
        if (loginForm && registerForm && showLogin && showRegister) {
            loginForm.hidden = !showLogin.classList.contains('active');
            registerForm.hidden = !showRegister.classList.contains('active');
        }

        if (loginForm) {
            loginForm.addEventListener('submit', async function (e) {
                e.preventDefault();
                var email = (document.getElementById('login-email') || {}).value || '';
                var password = (document.getElementById('login-password') || {}).value || '';
                if (!email || !password) {
                    setAuthMessage('Enter email and password.');
                    return;
                }
                try {
                    var response = await fetch(AUTH_API_URL + '?action=login', {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({ email: email, password: password }),
                        credentials: 'include'
                    });
                    var raw = await response.text();
                    var data = {};
                    try { data = JSON.parse(raw || '{}'); } catch (e) { }
                    if (!response.ok) {
                        throw new Error((data && data.error) ? data.error : (raw || 'Login failed'));
                    }
                    handleAuthSuccess(data);
                    await loadInitialBoardAfterAuth();
                } catch (err) {
                    setAuthMessage(err.message || 'Login failed.');
                }
            });
        }

        if (registerForm) {
            registerForm.addEventListener('submit', async function (e) {
                e.preventDefault();
                var email = (document.getElementById('register-email') || {}).value || '';
                var password = (document.getElementById('register-password') || {}).value || '';
                var confirm = (document.getElementById('register-password-confirm') || {}).value || '';
                if (!email || !password || !confirm) {
                    setAuthMessage('Enter email and both passwords.');
                    return;
                }
                if (password !== confirm) {
                    setAuthMessage('Passwords do not match.');
                    return;
                }
                try {
                    var response = await fetch(AUTH_API_URL + '?action=register', {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({ email: email, password: password }),
                        credentials: 'include'
                    });
                    var raw = await response.text();
                    var data = {};
                    try { data = JSON.parse(raw || '{}'); } catch (e) { }
                    if (!response.ok) {
                        throw new Error((data && data.error) ? data.error : (raw || 'Registration failed'));
                    }
                    handleAuthSuccess(data);
                    await loadInitialBoardAfterAuth();
                } catch (err) {
                    setAuthMessage(err.message || 'Registration failed.');
                }
            });
        }
    }

    function bootstrapInitialBackground() {
        var storedMode = null;
        var storedColor = null;
        var storedImage = null;
        try {
            storedMode = localStorage.getItem('lastBackgroundMode');
            storedColor = localStorage.getItem('lastBackgroundColor');
            storedImage = localStorage.getItem('lastBackground');
        } catch (e) { }

        if (storedMode || storedImage || storedColor) {
            applyBoardBackground({
                backgroundMode: storedMode || (storedImage ? 'image' : 'color'),
                background: storedImage || '',
                backgroundColor: storedColor || '#303030'
            });
        } else {
            $('body').attr('data-background-mode', 'image');
            $('body').attr('data-background-color', '#303030');
        }
    }

    bootstrapInitialBackground();

    async function bootstrapAuth() {
        initAuthUi();
        setReadOnlyMode(false);
        authToken = localStorage.getItem('authToken') || '';
        if (authToken) {
            try {
                var response = await authFetch(AUTH_API_URL + '?action=me', { method: 'POST' });
                if (!response.ok) {
                    throw new Error('Session expired');
                }
                var data = await response.json();
                handleAuthSuccess(data);
                lastBoardId = data.lastBoardId || getStoredLastBoardId();
            } catch (err) {
                authToken = '';
                setAuthState(null, '');
            }
        } else {
            setAuthState(null, '');
        }

        if (authUser) {
            var initialBoard = await resolveInitialBoardId();
            if (initialBoard) {
                loadBoardFromServer(initialBoard);
            } else {
                newBoard();
            }
        } else if (boardID) {
            loadBoardFromServer(boardID);
        } else {
            showAuthScreen('');
        }
    }

    function maybeAutosaveBeforeBoardChange() {
        if (isLoadingBoard) return Promise.resolve();
        // If a save is already in flight, wait for it so nav doesn't race the PUT
        if (isSaving) {
            return activeSavePromise || Promise.resolve();
        }
        if (!hasPendingChanges && !pendingAutosave && !autosaveTimer) return Promise.resolve();
        return requestImmediateSave();
    }

    //Function to create a new board
    async function newBoard(options) {
        var opts = options || {};
        if (!opts.skipAutosave) {
            await maybeAutosaveBeforeBoardChange();
        }
        beginBoardSession();
        isLoadingBoard = true;
        hasLoadedBoard = false;
        if (autosaveTimer) {
            clearTimeout(autosaveTimer);
            autosaveTimer = null;
            pendingAutosave = false;
        }
        // Clear existing panels and notes
        stopLockPolling();
        $('.panel').remove();
        if (mobileState.active) {
            closeMobilePanel();
            renderMobilePanelList();
        }

        boardID = '';
        window.boardID = '';
        setBoardRevision('');
        setBoardIdInUrl(null);
        if (authUser) {
            localStorage.removeItem(getLastBoardKey());
        }
        window.App.isPublic = false;
        window.App.isDefault = false;
        isNewBoard = true;
        lastSavedBoardId = '';
        hasPendingChanges = false;
        suppressMutationsUntil = Date.now() + 500;
        updateBoardAccess({ isOwner: true, isShared: false, isPublic: false });
        setReadOnlyMode(false);

        // Set the board title
        $("#canvasTitle").text("New Board");
        window.App = window.App || {};
        window.App.boardTitle = 'New Board';
        hasUserInteraction = false;
        hasLoadedBoard = true;
        setTimeout(function () { isLoadingBoard = false; }, 0);
    }

    async function loadBoardFromServer(id, options) {
        if (!id) return;
        var opts = options || {};
        if (!opts.skipAutosave) {
            await maybeAutosaveBeforeBoardChange();
        }
        beginBoardSession();
        stopLockPolling();
        isLoadingBoard = true;
        hasLoadedBoard = false;
        try {
            var response = await authFetch(BOARD_API_URL + '?id=' + encodeURIComponent(id));
            if (!response.ok) {
                if (response.status === 401) {
                    setAuthState(null, '');
                    showAuthScreen('Please log in to access this board.');
                    return;
                }
                if (response.status === 403) {
                    if (authUser) {
                        alert('You do not have access to this board.');
                    } else {
                        showAuthScreen('This board is private. Log in to access it.');
                    }
                    return;
                }
                throw new Error('Load failed with status ' + response.status);
            }
            var text = await response.text();
            var data;
            try {
                data = JSON.parse(text);
            } catch (e) {
                throw new Error('Invalid JSON from server: ' + text.slice(0, 200));
            }
            var isPublicBoard = !!(data.settings && data.settings.isPublic);
            var isOwner = !!data.isOwner;
            var isShared = !!data.isShared;
            updateBoardAccess({ isOwner: isOwner, isShared: isShared, isPublic: isPublicBoard });
            window.boardID = data.boardId || id;
            boardID = window.boardID;
            isNewBoard = false;
            lastSavedBoardId = window.boardID;
            setBoardRevision(data.revision || '');
            setBoardIdInUrl(window.boardID);
            if (window.boardID && authUser) {
                setLastBoardId(window.boardID);
            }
            updateReadOnlyFromLock();
            if (!authUser) {
                hideAuthScreen();
            }
            ensureBoardLock();
            loadBoardFromData(data);
            if (isReadOnly) {
                applyReadOnlyState();
            }
            hasPendingChanges = false;
            hasUserInteraction = false;
            hasLoadedBoard = true;
            suppressMutationsUntil = Date.now() + 500;
            lastSaveError = null;
            updateSaveStatus();
            startLockPolling();
            if (mobileState.active) {
                renderMobilePanelList();
            }
            attachMobileItemMenus();
        } catch (err) {
            console.error('Error loading board', err);
            alert('Unable to load board: ' + err.message);
        } finally {
            isLoadingBoard = false;
        }
    }

    function scheduleAutosave(options) {
        var opts = options || {};
        if (!hasLoadedBoard) return;
        if (!hasUserInteraction) return;
        if (opts.markDirty !== false && !hasPendingChanges) {
            markDirty();
        }
        if (!hasPendingChanges) return;
        if (isLoadingBoard) return;
        if (!authUser || isReadOnly) return;
        // Don't autosave an untouched empty board (but do save if title was changed)
        if (!window.boardID && $('.panel').length === 0) {
            var currentTitle = (window.App && window.App.boardTitle) || $('#canvasTitle').text() || '';
            if (!currentTitle || currentTitle === 'New Board') return;
        }
        if (isSaving) { pendingAutosave = true; return; }
        pendingAutosave = true;
        if (autosaveTimer) clearTimeout(autosaveTimer);
        autosaveTimer = setTimeout(function () {
            autosaveTimer = null;
            pendingAutosave = false;
            activeSavePromise = saveBoardToServer({ silent: true });
        }, AUTOSAVE_DELAY);
        if (typeof updateSaveStatus === 'function') updateSaveStatus();
    }
    window.scheduleAutosave = scheduleAutosave;

    function requestImmediateSave() {
        if (!hasLoadedBoard) return Promise.resolve();
        if (!hasUserInteraction) return Promise.resolve();
        markDirty();
        if (!hasPendingChanges) return Promise.resolve();
        if (isLoadingBoard) return Promise.resolve();
        if (!authUser || isReadOnly) return Promise.resolve();
        if (!window.boardID && $('.panel').length === 0) {
            var currentTitle = (window.App && window.App.boardTitle) || $('#canvasTitle').text() || '';
            if (!currentTitle || currentTitle === 'New Board') return Promise.resolve();
        }
        if (autosaveTimer) {
            clearTimeout(autosaveTimer);
            autosaveTimer = null;
            pendingAutosave = false;
        }
        activeSavePromise = saveBoardToServer({ silent: true });
        return activeSavePromise;
    }
    window.requestImmediateSave = requestImmediateSave;

    // Manual save: bypasses the "no pending changes" gate so the user can always
    // force a save from the status button even if tracking got out of sync.
    function forceSaveNow() {
        if (!authUser || isReadOnly) return Promise.resolve();
        if (!hasLoadedBoard) return Promise.resolve();
        if (isLoadingBoard) return Promise.resolve();
        hasUserInteraction = true;
        markDirty();
        lastSaveError = null;
        if (autosaveTimer) {
            clearTimeout(autosaveTimer);
            autosaveTimer = null;
            pendingAutosave = false;
        }
        updateSaveStatus();
        activeSavePromise = saveBoardToServer({ silent: true });
        return activeSavePromise;
    }
    window.forceSaveNow = forceSaveNow;

    function updateSaveStatus() {
        var btn = document.getElementById('save-status');
        if (!btn) return;
        var shouldShow = !!(authUser && !isReadOnly && hasLoadedBoard);
        var displayNow = btn.style.display;
        var wantDisplay = shouldShow ? '' : 'none';
        if (displayNow !== wantDisplay) btn.style.display = wantDisplay;
        if (!shouldShow) return;
        var state, label, title;
        if (isSaving) {
            state = 'saving'; label = 'Saving…'; title = 'Saving…';
        } else if (lastSaveError) {
            state = 'error'; label = 'Retry save'; title = 'Last save failed: ' + lastSaveError + '. Click to retry.';
        } else if (hasPendingChanges || pendingAutosave || autosaveTimer) {
            state = 'dirty'; label = 'Save now'; title = 'Unsaved changes. Click to save immediately.';
        } else {
            state = 'saved'; label = 'Saved'; title = 'All changes saved.';
        }
        // Idempotent writes — avoid triggering MutationObservers or layout churn if state is unchanged.
        var desiredClass = 'save-status ' + state;
        if (btn.className !== desiredClass) btn.className = desiredClass;
        if (btn.textContent !== label) btn.textContent = label;
        if (btn.getAttribute('title') !== title) btn.setAttribute('title', title);
    }
    window.updateSaveStatus = updateSaveStatus;

    $(document).on('click', '#save-status', function (e) {
        e.preventDefault();
        if (!authUser) { showAuthScreen(''); return; }
        if (isReadOnly || isSaving) return;
        forceSaveNow();
    });

    async function saveBoardToServer(options) {
        var opts = options || {};
        var silent = !!opts.silent;
        var sessionId = boardSessionId;
        var requestId = 0;
        if (!authUser || isReadOnly) {
            if (!silent) {
                showAuthScreen('Log in to save boards.');
            }
            return;
        }
        try {
            if (saveState.inFlight && saveState.session === sessionId) {
                pendingAutosave = true;
                return;
            }
            // Restore board reference from URL if the in-memory id is missing
            var activeBoardId = resolveActiveBoardId();
            if (activeBoardId && !window.boardID) {
                window.boardID = activeBoardId;
                boardID = activeBoardId;
            }

            // CRITICAL PERSISTENCE SAFEGUARD:
            // If we have content (panels exist), and we are NOT explicitly a new board,
            // but we have NO ID, then we are in a "Zombie" state. Saving now would create a duplicate.
            if (!activeBoardId && !isNewBoard && $('.panel').length > 0) {
                console.warn('Persistence mismatch: Board ID lost but content exists. Preventing silent duplication.');
                if (!confirm('Connection to the board ID was lost. Saving now will create a COPY of this board.\n\nClick OK to create a copy.\nClick Cancel to abort and try refreshing (you may lose unsaved changes).')) {
                    return;
                }
                // If user proceeds, we allow the POST (copy creation)
            }

            requestId = ++saveRequestId;
            saveState.inFlight = true;
            saveState.session = sessionId;
            saveState.requestId = requestId;
            saveState.boardId = activeBoardId || '';
            isSaving = true;
            lastSaveError = null;
            if (typeof updateSaveStatus === 'function') updateSaveStatus();

            var payload = window.collectBoardData();
            if (boardRevision) {
                payload.revision = boardRevision;
            }
            if (activeBoardId && !payload.boardId) {
                payload.boardId = activeBoardId;
            }
            payload.sessionId = clientSessionId;

            var method = activeBoardId ? 'PUT' : 'POST';
            var url = BOARD_API_URL + (activeBoardId ? ('?id=' + encodeURIComponent(activeBoardId)) : '');

            var response = await authFetch(url, {
                method: method,
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(payload)
            });

            if (response.status === 401) {
                setAuthState(null, '');
                showAuthScreen('Session expired. Log in again.');
                return;
            }
            if (sessionId !== boardSessionId || saveState.requestId !== requestId) {
                return;
            }
            if (response.status === 403) {
                alert('You do not have permission to save this board.');
                return;
            }
            if (response.status === 404) {
                window.boardID = '';
                boardID = '';
                setBoardRevision('');
                setBoardIdInUrl(null);
                lastSavedBoardId = '';
                isNewBoard = false;
                if (!silent) {
                    alert('This board no longer exists on the server. Save again to create a copy.');
                }
                return;
            }
            // 409 used to mean "session lock missing" / "board has changed";
            // both are last-write-wins now server-side, so just fall through to
            // the generic !response.ok path if anything else returns 409.
            if (!response.ok) {
                var errorText = await response.text();
                throw new Error(errorText || ('Save failed with status ' + response.status));
            }

            var raw = await response.text();
            var data;
            try {
                data = JSON.parse(raw);
            } catch (e) {
                throw new Error('Invalid JSON from server: ' + raw.slice(0, 200));
            }
            if (sessionId !== boardSessionId || saveState.requestId !== requestId) {
                return;
            }
            if (data.boardId) {
                window.boardID = data.boardId;
                boardID = window.boardID;
                isNewBoard = false;
                lastSavedBoardId = window.boardID;
                setBoardIdInUrl(window.boardID);
                setLastBoardId(window.boardID);
                ensureBoardLock();
            }
            if (data.revision) {
                setBoardRevision(data.revision);
            }
            hasPendingChanges = false;
            if (!silent) {
                var shareUrl = window.boardID
                    ? window.location.origin + window.location.pathname + '?boardId=' + encodeURIComponent(window.boardID)
                    : window.location.href;
                alert('Board saved.\nOpen/share this link:\n' + shareUrl);
            }
        } catch (err) {
            console.error('Error saving board', err);
            lastSaveError = (err && err.message) ? err.message : 'Network error';
            if (!silent && sessionId === boardSessionId) {
                alert('Unable to save board: ' + err.message);
            }
        }
        finally {
            if (saveState.requestId === requestId && saveState.session === sessionId) {
                saveState.inFlight = false;
                isSaving = false;
                activeSavePromise = null;
                if (pendingAutosave) {
                    pendingAutosave = false;
                    scheduleAutosave();
                }
            }
            if (typeof updateSaveStatus === 'function') updateSaveStatus();
        }
    }

    function normalizePanelPosition(pos) {
        var x = initial_pos_x;
        var y = initial_pos_y;
        if (pos && typeof pos.x === 'number') x = Math.max(0, Math.round(pos.x));
        if (pos && typeof pos.y === 'number') y = Math.max(0, Math.round(pos.y));
        var grid = getGridSize(10);
        if (grid > 0) {
            x = Math.round(x / grid) * grid;
            y = Math.round(y / grid) * grid;
        }
        return { x: x, y: y };
    }

    function rememberDesktopLayout(panelId, layout) {
        if (!mobileState.active) return;
        var $panel = $('#' + panelId);
        if (!$panel.length) return;
        var fallback = layout || {};
        $panel.data('layout-desktop', {
            left: fallback.x != null ? fallback.x : parseFloat($panel.css('left')) || 0,
            top: fallback.y != null ? fallback.y : parseFloat($panel.css('top')) || 0,
            width: $panel.outerWidth(),
            height: $panel.outerHeight(),
            zIndex: parseInt($panel.css('z-index'), 10) || 0
        });
    }

    function createChecklistPanel(pos) {
        if (isReadOnly) return;
        var position = choosePanelPosition(pos, { width: panel_width, height: panel_height });
        var checklistCount = $('.checklist').length + 1;
        var panelId = 'checklist-' + checklistCount;
        var panelHtml = `<div class="panel checklist" id="${panelId}" style="left:${position.x}px; top:${position.y}px; width:${panel_width}px; height:${panel_height}px;">
        <div class="handle"></div>
        <div class="corner-buttons">
            <button class="panel-settings" aria-label="Panel settings">Settings</button>
        </div>
        <input type="text" class="panel-title" value="Checklist ${checklistCount}" onfocus="this.select()" onkeyup="if(event.keyCode==13) {this.blur();}">
        <ul class="todo-list"></ul>
        <input type="text" class="todo-input" placeholder="Add new todo"/>
        </div>`;

        Panels.createPanel(panelHtml, panelId);
        rememberDesktopLayout(panelId, { x: position.x, y: position.y });
        scheduleAutosave();
    }

    function createNotePanel(pos) {
        if (isReadOnly) return;
        var position = choosePanelPosition(pos, { width: panel_width, height: panel_height });
        var noteCount = $('.note').length + 1;
        var panelId = 'note-' + noteCount;

        var editorId = 'editor-' + noteCount;
        var panelHtml = `<div class="panel note" id="${panelId}" style="left:${position.x}px; top:${position.y}px; width:${panel_width}px; height:${panel_height}px;">
            <div class="handle"></div>
            <div class="corner-buttons">
                <button class="panel-settings" aria-label="Panel settings">Settings</button>
            </div>
            <input type="text" class="panel-title" value="Note ${noteCount}" onfocus="this.select()" onkeyup="if(event.keyCode==13) {this.blur();}">
            <div id="${editorId}" class="note-editor"></div>
        </div>`;

        Panels.createPanel(panelHtml, panelId);

        const toolbarOptions = [[{ 'header': 1 }, { 'header': 2 }, 'bold', 'italic', 'underline', 'strike', { 'color': [] }],
        [{ 'list': 'bullet' }, { 'list': 'ordered' }]];

        var quill = new Quill(`#${editorId}`, {
            modules: {
                toolbar: toolbarOptions,
            },
            placeholder: 'Content...',
            theme: 'snow'
        });
        var $panel = $('#' + panelId);
        $panel.removeClass('toolbar-hidden');
        $(`#${editorId}`).siblings('.ql-toolbar').show();
        rememberDesktopLayout(panelId, { x: position.x, y: position.y });
        scheduleAutosave();
    }

    function createTablePanel(pos) {
        if (isReadOnly) return;
        var position = choosePanelPosition(pos, { width: panel_width, height: panel_height });
        var tableCount = $('.table-panel').length + 1;
        var panelId = 'table-' + tableCount;

        var panelHtml = `<div class="panel table-panel" id="${panelId}" style="left:${position.x}px; top:${position.y}px; width:${panel_width}px; height:${panel_height}px;">
            <div class="handle"></div>
            <div class="corner-buttons">
                <button class="panel-settings" aria-label="Panel settings">Settings</button>
            </div>
            <input type="text" class="panel-title" value="Table ${tableCount}" onfocus="this.select()" onkeyup="if(event.keyCode==13) {this.blur();}">
            <div class="table-container">
                <table class="editable-table">
                    <tr><th></th><th></th></tr>
                    <tr><td></td><td></td></tr>
                </table>
            </div>
        </div>`;

        Panels.createPanel(panelHtml, panelId);
        if (window.Tables && typeof Tables.init === 'function') Tables.init();
        rememberDesktopLayout(panelId, { x: position.x, y: position.y });
        scheduleAutosave();
    }

    function createProcessPanel(pos) {
        if (isReadOnly) return;
        var position = choosePanelPosition(pos, { width: panel_width, height: panel_height });
        var processCount = $('.process-panel').length + 1;
        var panelId = 'process-' + processCount;

        var panelHtml = `<div class="panel process-panel" id="${panelId}" style="left:${position.x}px; top:${position.y}px; width:${panel_width}px; height:${panel_height}px;">
            <div class="handle"></div>
            <div class="corner-buttons">
                <button class="panel-settings" aria-label="Panel settings">Settings</button>
            </div>
            <input type="text" class="panel-title" value="Process ${processCount}">
            <ol class="process-list"></ol>
            <input type="text" class="process-input" placeholder="Add new step"/>
        </div>`;

        Panels.createPanel(panelHtml, panelId);
        rememberDesktopLayout(panelId, { x: position.x, y: position.y });
        scheduleAutosave();
    }

    function createQnaPanel(pos) {
        if (isReadOnly) return;
        var position = choosePanelPosition(pos, { width: panel_width, height: panel_height });
        var qnaCount = $('.qa-panel').length + 1;
        var panelId = 'qna-' + qnaCount;

        var panelHtml = `<div class="panel qa-panel" id="${panelId}" style="left:${position.x}px; top:${position.y}px; width:${panel_width}px; height:${panel_height}px;">
            <div class="handle"></div>
            <div class="corner-buttons">
                <button class="panel-settings" aria-label="Panel settings">Settings</button>
            </div>
            <input type="text" class="panel-title" value="Q&A ${qnaCount}">
            <ol class="qa-list"></ol>
            <input type="text" class="qa-input" placeholder="Add a question"/>
        </div>`;

        Panels.createPanel(panelHtml, panelId);
        rememberDesktopLayout(panelId, { x: position.x, y: position.y });
        scheduleAutosave();
    }


    // Links Module
    window.Links = window.Links || {};

    window.Links.initPanel = function ($panel) {
        if (!$panel || !$panel.length) return;
        var $list = $panel.find('.link-list');
        if (!$list.length || $list.data('ui-sortable')) return;

        $list.sortable({
            axis: 'y',
            items: '.link-item',
            containment: 'parent',
            tolerance: 'pointer',
            cursor: 'grabbing',
            update: function () {
                if (typeof window.requestImmediateSave === 'function') {
                    window.requestImmediateSave();
                } else if (typeof window.scheduleAutosave === 'function') {
                    window.scheduleAutosave();
                }
            }
        });
    };

    // Helper to check if a URL is internal (points to a board)
    function isInternalLink(url) {
        if (!url) return false;
        try {
            // Check if it's the same origin and has ?boardId=
            // Or just check if it contains ?boardId= if we want to be generous
            if (url.indexOf('?boardId=') !== -1) return true;
        } catch (e) { }
        return false;
    }

    function createLinksPanel(pos) {
        if (isReadOnly) return;
        var position = choosePanelPosition(pos, { width: panel_width, height: panel_height });
        var linksCount = $('.links').length + 1;
        var panelId = 'links-' + linksCount;

        var panelHtml = `<div class="panel links-panel" id="${panelId}" style="left:${position.x}px; top:${position.y}px; width:${panel_width}px; height:${panel_height}px;">
            <div class="handle"></div>
            <div class="corner-buttons">
                <button class="panel-settings" aria-label="Panel settings">Settings</button>
            </div>
            <input type="text" class="panel-title" value="Links ${linksCount}">
            <ol class="link-list"></ol>
            <button class="add-link-button">+</button>
        </div>`;

        Panels.createPanel(panelHtml, panelId);
        window.Links.initPanel($('#' + panelId)); // Initialize sortable
        rememberDesktopLayout(panelId, { x: position.x, y: position.y });
        scheduleAutosave();
    }

    function createImagePanel(pos) {
        if (isReadOnly) return;
        var position = choosePanelPosition(pos, { width: panel_width, height: panel_height });
        var imageCount = $('.image-panel').length + 1;
        var panelId = 'image-' + imageCount;
        var panelHtml = `<div class="panel image-panel" id="${panelId}" style="left:${position.x}px; top:${position.y}px; width:${panel_width}px; height:${panel_height}px;">
            <div class="handle"></div>
            <div class="corner-buttons">
                <button class="panel-settings" aria-label="Panel settings">Settings</button>
            </div>
            <input type="text" class="panel-title" value="Image ${imageCount}" onfocus="this.select()" onkeyup="if(event.keyCode==13) {this.blur();}">
            <div class="image-panel-controls">
                <input type="text" class="image-url-input" placeholder="Paste image URL">
                <button type="button" class="image-url-apply">Load</button>
            </div>
            <div class="image-panel-preview">
                <img class="image-preview" alt="Image preview">
                <div class="image-placeholder">Paste image URL</div>
            </div>
            <div class="image-caption" contenteditable="true" data-placeholder="Caption..." spellcheck="true"></div>
        </div>`;

        Panels.createPanel(panelHtml, panelId);
        rememberDesktopLayout(panelId, { x: position.x, y: position.y });
        scheduleAutosave();
    }

    // Export internal check helper
    window.Links = window.Links || {};
    window.Links.isInternal = isInternalLink;

    function createListPanel(pos) {
        if (isReadOnly) return;
        var position = choosePanelPosition(pos, { width: panel_width, height: panel_height });
        var listCount = $('.list-panel').length + 1;
        var panelId = 'list-' + listCount;

        var panelHtml = `<div class="panel list-panel" id="${panelId}" style="left:${position.x}px; top:${position.y}px; width:${panel_width}px; height:${panel_height}px;">
            <div class="handle"></div>
            <div class="corner-buttons">
                <button class="panel-settings" aria-label="Panel settings">Settings</button>
            </div>
            <input type="text" class="panel-title" value="List ${listCount}" onfocus="this.select()" onkeyup="if(event.keyCode==13) {this.blur();}">
            <ol class="todo-list"></ol>
            <input type="text" class="todo-input" placeholder="Add new item"/>
        </div>`;

        Panels.createPanel(panelHtml, panelId);
        rememberDesktopLayout(panelId, { x: position.x, y: position.y });
        scheduleAutosave();
    }

    function createShelfPanel(pos) {
        if (isReadOnly) return;
        var shelfWidth = Math.round(((panel_width || 600) * 0.75));
        var shelfHeight = Math.round(((panel_height || 400) * 1.3));
        var position = choosePanelPosition(pos, { width: shelfWidth, height: shelfHeight });
        var shelfCount = $('.shelf-panel').length + 1;
        var panelId = 'shelf-' + shelfCount;

        var panelHtml = `<div class="panel shelf-panel" id="${panelId}" style="left:${position.x}px; top:${position.y}px; width:${shelfWidth}px; height:${shelfHeight}px;">
            <div class="handle"></div>
            <div class="corner-buttons">
                <button class="panel-settings" aria-label="Panel settings">Settings</button>
            </div>
            <input type="text" class="panel-title" value="Shelf ${shelfCount}" onfocus="this.select()" onkeyup="if(event.keyCode==13) {this.blur();}">
            <ol class="shelf-list"></ol>
        </div>`;

        Panels.createPanel(panelHtml, panelId);
        if (window.Shelf && typeof window.Shelf.initPanel === 'function') {
            window.Shelf.initPanel($('#' + panelId));
        }
        rememberDesktopLayout(panelId, { x: position.x, y: position.y });
        scheduleAutosave();
    }

    window.createChecklistPanel = createChecklistPanel;
    window.createNotePanel = createNotePanel;
    window.createTablePanel = createTablePanel;
    window.createProcessPanel = createProcessPanel;
    window.createQnaPanel = createQnaPanel;
    window.createLinksPanel = createLinksPanel;
    window.createImagePanel = createImagePanel;
    window.createListPanel = createListPanel;
    window.createShelfPanel = createShelfPanel;

    // Event handlers for adding panels (if toolbar buttons are present)

    //Add the panel to the canvas
    // Panels.createPanel has been moved to `panels.js` to reduce file size and improve modularity.
    // Use `Panels.createPanel(panelHtml, panelId)` to add new panels and `Panels.init()` to initialize behaviours.

    // Double-click to minimise panels has been disabled per user preference.
    // If you want to re-enable this behaviour, restore the dblclick handler here.

    function makePanelsInterconnected() {
        // Initialize sortable on all checklist todo lists and connect them
        $('.todo-list').sortable({
            connectWith: ".todo-list", // This allows dragging between all todo lists
            placeholder: "sortable-placeholder",
            helper: 'clone', // Use a clone as the helper that follows the mouse
            appendTo: 'body', // Append the helper to the body to ensure it's not confined
            start: function (event, ui) {
                ui.item.addClass('being-dragged');
                // Additional code as needed for when dragging starts
            },
            stop: function (event, ui) {
                ui.item.removeClass('being-dragged');
                // Additional code as needed for when dragging stops
            },
            receive: function (event, ui) {
                // Optional: code to execute when an item is received from another list
            },
            update: function (event, ui) {
                if (this === ui.item.parent()[0]) {
                    // Optional: code to execute to handle the update within the same list
                }
            }
        }).disableSelection();
    }

    // Event handler for adding a new todo item
    $(document).on('keypress', '.todo-input', function (e) {
        if (isReadOnly) return;
        if (e.which == 13) {
            var timestamp = new Date().getTime().toString().slice(-8);  // Get current timestamp
            var todoText = $(this).val();
            $(this).val('');
            var isListPanel = $(this).closest('.list-panel').length > 0;
            var checkboxHtml = isListPanel ? '' : '<input type="checkbox" class="todo-checkbox"/>';
            var subtaskContainer = isListPanel ? 'ol' : 'ul';
            var listItem = $(`<li class='todo-item' id='todo-${timestamp}'>
                                <div class="todo-content"> <!-- This div wraps the inline elements -->
                                    ${checkboxHtml}
                                    <span class="editable">${todoText}</span>
                                    <div class="due-by"></div> <!-- Placeholder for date -->
                                </div>
                                <${subtaskContainer} class='subtasks'></${subtaskContainer}>
                            </li>`);
            listItem.data('description', ''); // Store the description as part of the todo item's data
            listItem.data('date');
            $(this).siblings('.todo-list').append(listItem);
            attachMobileItemMenus();
            scheduleAutosave();

        }
    });

    // Event handler to add a new step to the process panel
    $(document).on('keypress', '.process-input', function (e) {
        if (isReadOnly) return;
        if (e.which == 13) { // Enter key pressed
            var timestamp = new Date().getTime().toString().slice(-8);  // Get current timestamp
            var stepText = $(this).val();
            $(this).val(''); // Clear the input field after adding the step
            var listItem = $(`<li data-time="">
                <div class="process-row">
                    <span class="process-item" id='process-${timestamp}'>${stepText}</span>
                    <div class="process-time"></div>
                </div>
                <div class="process-description"></div>
                </li>`);
            listItem.data('description', ''); // Store the description as part of the process item's data
            listItem.data('time', '');
            $(this).siblings('.process-list').append(listItem);
            attachMobileItemMenus();
            scheduleAutosave();
        }
    });

    // Event handler to add a new Q&A item
    $(document).on('keypress', '.qa-input', function (e) {
        if (isReadOnly) return;
        if (e.which == 13) {
            var timestamp = new Date().getTime().toString().slice(-8);
            var questionText = $(this).val();
            $(this).val('');
            var listItem = $(`<li>
                <div class="qa-row">
                    <span class="qa-question" id='qa-${timestamp}'>${questionText}</span>
                </div>
                <div class="qa-answer"></div>
            </li>`);
            $(this).siblings('.qa-list').append(listItem);
            attachMobileItemMenus();
            scheduleAutosave();
        }
    });

    // Event handler for setting image URLs
    $(document).on('click', '.image-url-apply', function () {
        if (isReadOnly) return;
        var $panel = $(this).closest('.image-panel');
        if (!$panel.length) return;
        var url = $panel.find('.image-url-input').val();
        setImagePanelUrl($panel, url);
    });

    $(document).on('keypress', '.image-url-input', function (e) {
        if (isReadOnly) return;
        if (e.which != 13) return;
        e.preventDefault();
        var $panel = $(this).closest('.image-panel');
        if (!$panel.length) return;
        setImagePanelUrl($panel, $(this).val());
        $(this).blur();
    });

    // Todo/process/subtask context menus moved to `context-menus.js` (ContextMenus.init())

    // Process and subtask context menu behaviour moved to `context-menus.js` (ContextMenus.init())
    // Call `ContextMenus.init()` where appropriate to attach behaviour.   

    // Event handler for pressing Enter on the .subtask .editable field
    $(document).on('keypress', '.subtask .editable', function (e) {
        if (e.which == 13) { // Enter key pressed
            e.preventDefault(); // Prevent the default action (inserting a new line)

            var todoId = $(this).closest('.todo-item').attr('id'); // Retrieve the todoId from the closest .todo-item element
            if (todoId) {
                addSubtask(todoId); // Call the addSubtask function with the todoId
            } else {
                console.error("Todo ID not found for subtask.");
            }
        }
    });

    // Allow backspace to delete an empty subitem without using context menu
    $(document).on('keydown', '.subtask .editable', function (e) {
        if (e.key !== 'Backspace') return;
        var $editable = $(this);
        var text = ($editable.text() || '').trim();
        if (text.length > 0) return;
        // Only delete if caret is at start
        var sel = window.getSelection();
        if (sel && sel.rangeCount) {
            var range = sel.getRangeAt(0);
            if (range.startOffset !== 0 || range.endOffset !== 0) return;
        }
        var $li = $editable.closest('.subtask');
        var $list = $li.closest('.subtasks');
        $li.remove();
        e.preventDefault();
        // Focus previous subtask if any
        var $prev = $list.find('.subtask').last();
        if ($prev.length) {
            $prev.find('.editable').focus();
        }
        if (typeof scheduleAutosave === 'function') scheduleAutosave();
    });

    function addSubtask(todoId) {
        var subtasksList = $('#' + todoId).find('.subtasks');
        var uniqueSubtaskId = 'subtask-' + Date.now();
        var isListPanel = $('#' + todoId).closest('.list-panel').length > 0;
        var checkboxHtml = isListPanel ? '' : '<input type="checkbox" class="todo-checkbox"/>';
        subtasksList.append('<li class="subtask" id="' + uniqueSubtaskId + '" data-due-date="">' + checkboxHtml + '<span class="editable" contenteditable="true" tabindex="-1"></span></li>');
        makeSubtasksSortable();

        // Focus on the newly created .editable field
        $('#' + uniqueSubtaskId + ' .editable').focus();

        attachMobileItemMenus(); // Attach menu to new subtask

        $('#contextMenu').remove();
    }
    // Expose for context menus that call addSubtask on right-click
    window.addSubtask = addSubtask;

    function isPastDate(value) {
        if (!value) return false;
        var parts = value.split('-');
        if (parts.length !== 3) return false;
        var day = parseInt(parts[0], 10);
        var month = parseInt(parts[1], 10) - 1;
        var year = parseInt(parts[2], 10);
        if (isNaN(day) || isNaN(month) || isNaN(year)) return false;
        var due = new Date(year, month, day);
        due.setHours(0, 0, 0, 0);
        var today = new Date();
        today.setHours(0, 0, 0, 0);
        return due < today;
    }

    function updateTodoDueDisplay($el) {
        if (!$el || !$el.length) return;
        var isSub = $el.hasClass('subtask');
        var dateValue = isSub ? ($el.data('due-date') || '') : ($el.data('date') || '');
        var isChecked = isSub ? $el.find('.todo-checkbox').is(':checked') : $el.find('.todo-content:first .todo-checkbox').is(':checked');

        var $due = isSub ? $el.find('.due-by') : $el.find('.todo-content:first .due-by');
        if ($due.length) {
            $due.text(dateValue || '');
            $due.toggleClass('overdue', !!dateValue && !isChecked && isPastDate(dateValue));
        }
    }

    function refreshAllDueDates() {
        $('.todo-item').each(function () { updateTodoDueDisplay($(this)); });
        $('.subtask').each(function () { updateTodoDueDisplay($(this)); });
    }
    window.refreshAllDueDates = refreshAllDueDates;

    function makeId(prefix) {
        return (prefix || 'item') + '-' + Date.now() + '-' + Math.random().toString(36).slice(2, 6);
    }

    function getPanelTypeLabel($panel) {
        if ($panel.hasClass('note')) return 'Note';
        if ($panel.hasClass('process-panel')) return 'Process';
        if ($panel.hasClass('qa-panel')) return 'Q&A';
        if ($panel.hasClass('checklist')) return 'Checklist';
        if ($panel.hasClass('table-panel')) return 'Table';
        if ($panel.hasClass('links-panel')) return 'Links';
        if ($panel.hasClass('image-panel')) return 'Image';
        if ($panel.hasClass('list-panel')) return 'List';
        if ($panel.hasClass('shelf-panel')) return 'Shelf';
        return 'Panel';
    }

    function escapeHtmlSafe(value) {
        return String(value || '')
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;');
    }

    function escapeAttrSafe(value) {
        return escapeHtmlSafe(value).replace(/"/g, '&quot;').replace(/'/g, '&#39;');
    }

    function parseColorToRgb(value) {
        if (!value) return [48, 48, 48];
        var trimmed = value.toString().trim();
        var rgbMatch = trimmed.match(/(\d+),\s*(\d+),\s*(\d+)/);
        if (rgbMatch) {
            return [
                Math.min(255, Math.max(0, parseInt(rgbMatch[1], 10))),
                Math.min(255, Math.max(0, parseInt(rgbMatch[2], 10))),
                Math.min(255, Math.max(0, parseInt(rgbMatch[3], 10)))
            ];
        }
        if (trimmed[0] !== '#') trimmed = '#' + trimmed;
        if (trimmed.length === 4) {
            var r = parseInt(trimmed[1] + trimmed[1], 16);
            var g = parseInt(trimmed[2] + trimmed[2], 16);
            var b = parseInt(trimmed[3] + trimmed[3], 16);
            if (isNaN(r) || isNaN(g) || isNaN(b)) return [48, 48, 48];
            return [r, g, b];
        }
        if (trimmed.length >= 7) {
            var rr = parseInt(trimmed.slice(1, 3), 16);
            var gg = parseInt(trimmed.slice(3, 5), 16);
            var bb = parseInt(trimmed.slice(5, 7), 16);
            if (isNaN(rr) || isNaN(gg) || isNaN(bb)) return [48, 48, 48];
            return [rr, gg, bb];
        }
        return [48, 48, 48];
    }

    function applyImagePanelOpacity($panel, opacity) {
        if (!$panel || !$panel.length) return;
        var value = (typeof opacity === 'number' && !isNaN(opacity))
            ? opacity
            : ((window.App && typeof window.App.panel_opacity === 'number') ? window.App.panel_opacity : 0.9);
        value = Math.max(0, Math.min(1, value));
        var baseColor = $panel.data('panel-bg') || $panel.attr('data-panel-bg') || $panel.css('background-color') || '#303030';
        var rgb = parseColorToRgb(baseColor);
        $panel.css('opacity', 1);
        $panel.css('--panel-opacity', value);
        $panel.css('background-color', 'rgba(' + rgb.join(',') + ',' + value + ')');
    }
    window.applyImagePanelOpacity = applyImagePanelOpacity;

    function applyPanelOpacity(value) {
        var opacityValue = parseFloat(value);
        if (isNaN(opacityValue)) return;
        if (window.App) window.App.panel_opacity = opacityValue;
        $('.panel').each(function () {
            var $panel = $(this);
            if ($panel.hasClass('image-panel')) {
                applyImagePanelOpacity($panel, opacityValue);
            } else {
                $panel.css('opacity', opacityValue);
            }
        });
    }
    window.applyPanelOpacity = applyPanelOpacity;

    function getImagePanelUrl($panel) {
        if (!$panel || !$panel.length) return '';
        var stored = $panel.data('image-url') || $panel.attr('data-image-url') || '';
        if (stored) return String(stored).trim();
        var inputVal = $panel.find('.image-url-input').val() || '';
        if (inputVal) return String(inputVal).trim();
        var imgSrc = $panel.find('.image-preview').attr('src') || '';
        return String(imgSrc).trim();
    }

    function setImagePanelUrl($panel, url, options) {
        if (!$panel || !$panel.length) return;
        var opts = options || {};
        var $input = $panel.find('.image-url-input');
        var $img = $panel.find('.image-preview');
        var $placeholder = $panel.find('.image-placeholder');
        var cleaned = String(url || '').trim();
        var defaultPlaceholder = 'Paste image URL';

        $img.off('.image');

        if (!cleaned) {
            $panel.removeClass('has-image image-error image-loading');
            $panel.removeData('image-url').removeAttr('data-image-url');
            $img.removeAttr('src');
            if (!opts.skipInputUpdate && $input.length) $input.val('');
            if ($placeholder.length) $placeholder.text(defaultPlaceholder);
            if (!opts.silent) {
                if (typeof window.noteUserInteraction === 'function') window.noteUserInteraction();
                if (typeof window.requestImmediateSave === 'function') {
                    window.requestImmediateSave();
                } else if (typeof window.scheduleAutosave === 'function') {
                    window.scheduleAutosave();
                }
            }
            return;
        }

        $panel.addClass('image-loading').removeClass('image-error');
        if ($placeholder.length) $placeholder.text('Loading...');
        $panel.data('image-url', cleaned).attr('data-image-url', cleaned);
        if (!opts.skipInputUpdate && $input.length) $input.val(cleaned);

        $img.on('load.image', function () {
            $panel.removeClass('image-loading').addClass('has-image').removeClass('image-error');
            if ($placeholder.length) $placeholder.text(defaultPlaceholder);
        });
        $img.on('error.image', function () {
            $panel.removeClass('image-loading has-image').addClass('image-error');
            if ($placeholder.length) $placeholder.text('Unable to load image.');
        });
        $img.attr('src', cleaned);

        if (!opts.silent) {
            if (typeof window.noteUserInteraction === 'function') window.noteUserInteraction();
            if (typeof window.requestImmediateSave === 'function') {
                window.requestImmediateSave();
            } else if (typeof window.scheduleAutosave === 'function') {
                window.scheduleAutosave();
            }
        }
    }
    window.setImagePanelUrl = setImagePanelUrl;

    function setImagePanelControlsHidden($panel, hidden, options) {
        if (!$panel || !$panel.length) return;
        var opts = options || {};
        var shouldHide = !!hidden;
        $panel.data('image-controls-hidden', shouldHide);
        $panel.toggleClass('image-controls-hidden', shouldHide);
        if (shouldHide) {
            $panel.attr('data-image-controls-hidden', 'true');
        } else {
            $panel.removeAttr('data-image-controls-hidden');
        }
        if (!opts.silent) {
            if (typeof window.noteUserInteraction === 'function') window.noteUserInteraction();
            if (typeof window.requestImmediateSave === 'function') {
                window.requestImmediateSave();
            } else if (typeof window.scheduleAutosave === 'function') {
                window.scheduleAutosave();
            }
        }
    }
    window.setImagePanelControlsHidden = setImagePanelControlsHidden;

    function setImagePanelCaptionHidden($panel, hidden, options) {
        if (!$panel || !$panel.length) return;
        var opts = options || {};
        var shouldHide = !!hidden;
        $panel.data('image-caption-hidden', shouldHide);
        $panel.toggleClass('image-caption-hidden', shouldHide);
        if (shouldHide) {
            $panel.attr('data-image-caption-hidden', 'true');
        } else {
            $panel.removeAttr('data-image-caption-hidden');
        }
        if (!opts.silent) {
            if (typeof window.noteUserInteraction === 'function') window.noteUserInteraction();
            if (typeof window.requestImmediateSave === 'function') {
                window.requestImmediateSave();
            } else if (typeof window.scheduleAutosave === 'function') {
                window.scheduleAutosave();
            }
        }
    }
    window.setImagePanelCaptionHidden = setImagePanelCaptionHidden;

    function extractNoteData($note) {
        var noteId = $note.attr('id') || makeId('note');
        var title = $note.find('.panel-title').val() || 'Note';
        var content = $note.find('.ql-editor').html() || '';
        var size = {
            width: $note.outerWidth(),
            height: $note.outerHeight()
        };
        var position = {
            x: parseFloat($note.css('left')) || 0,
            y: parseFloat($note.css('top')) || 0
        };
        return {
            id: noteId,
            title: title,
            content: content,
            size: size,
            panelBg: $note.data('panel-bg') || '',
            position: position,
            contentLocked: !!$note.data('content-locked')
        };
    }

    function extractProcessData($panel) {
        var processId = $panel.attr('id') || makeId('process');
        var title = getPanelTitle($panel) || 'Process';
        var size = {
            width: $panel.outerWidth(),
            height: $panel.outerHeight()
        };
        var position = {
            x: parseFloat($panel.css('left')) || 0,
            y: parseFloat($panel.css('top')) || 0
        };
        var steps = [];
        $panel.find('.process-list > li').each(function () {
            var $li = $(this);
            var text = $li.find('.process-item').first().text() || '';
            var description = $li.find('.process-description').first().text() || '';
            var time = $li.data('time') || $li.find('.process-time').first().text() || '';
            steps.push({
                text: text,
                description: description,
                time: time
            });
        });
        return {
            id: processId,
            title: title,
            size: size,
            steps: steps,
            panelBg: $panel.data('panel-bg') || '',
            position: position,
            contentLocked: !!$panel.data('content-locked')
        };
    }

    function createNoteFromData(noteData, position) {
        var pos = normalizePanelPosition(position || (noteData && noteData.position) || {});
        var noteId = noteData.id || makeId('note');
        var editorId = noteId + '-editor';
        var size = noteData.size || {};
        var width = size.width || (window.App && window.App.panel_width) || 400;
        var height = size.height || (window.App && window.App.panel_height) || 300;
        var panelHtml = `<div class="panel note" id="${noteId}" style="left:${pos.x}px; top:${pos.y}px; width:${width}px; height:${height}px;">
            <div class="handle"></div>
            <div class="corner-buttons">
                <button class="panel-settings" aria-label="Panel settings">Settings</button>
            </div>
            <input type="text" class="panel-title" value="${noteData.title || 'Note'}" onfocus="this.select()" onkeyup="if(event.keyCode==13) {this.blur();}">
            <div id="${editorId}" class="note-editor">${noteData.content || ''}</div>
        </div>`;

        Panels.createPanel(panelHtml, noteId);
        var $panel = $('#' + noteId);
        if (noteData.panelBg) {
            $panel.css('background-color', noteData.panelBg).data('panel-bg', noteData.panelBg);
        }
        if (noteData.contentLocked) {
            applyPanelContentLock($panel, true, { silent: true });
        }
        if (noteData.lastShelfId) {
            $panel.data('last-shelf-id', noteData.lastShelfId);
        }

        if (window.Quill) {
            var toolbarOptions = [[{ 'header': 1 }, { 'header': 2 }, 'bold', 'italic', 'underline', 'strike', { 'color': [] }],
            [{ 'list': 'bullet' }, { 'list': 'ordered' }]];
            var quill = new Quill('#' + editorId, {
                modules: { toolbar: toolbarOptions },
                placeholder: 'Content...',
                theme: 'snow'
            });
            if (noteData.content) {
                quill.clipboard.dangerouslyPasteHTML(noteData.content);
            }
        }
        return noteId;
    }

    function createProcessFromData(processData, position) {
        if (!processData) return;
        var pos = normalizePanelPosition(position || processData.position || {});
        var processId = processData.id || makeId('process');
        var size = processData.size || {};
        var width = size.width || panel_width || 600;
        var height = size.height || panel_height || 400;
        var title = processData.title || 'Process';
        var panelHtml = `<div class="panel process-panel" id="${processId}" style="left:${pos.x}px; top:${pos.y}px; width:${width}px; height:${height}px;">
            <div class="handle"></div>
            <div class="corner-buttons">
                <button class="panel-settings" aria-label="Panel settings">Settings</button>
            </div>
            <input type="text" class="panel-title" value="${escapeAttrSafe(title)}">
            <ol class="process-list"></ol>
            <input type="text" class="process-input" placeholder="Add new step"/>
        </div>`;

        Panels.createPanel(panelHtml, processId);

        var $panel = $('#' + processId);
        var $list = $panel.find('.process-list');
        (processData.steps || []).forEach(function (step) {
            var $li = $('<li></li>');
            var $row = $('<div class="process-row"></div>');
            var $item = $('<span class="process-item"></span>').attr('id', makeId('process')).text(step.text || '');
            var $time = $('<div class="process-time"></div>').text(step.time || '');
            $row.append($item).append($time);
            $li.append($row);
            $li.append($('<div class="process-description"></div>').text(step.description || ''));
            if (step.time) {
                $li.attr('data-time', step.time);
                $li.data('time', step.time);
            }
            if (step.description) {
                $li.data('description', step.description);
            }
            $list.append($li);
        });

        if (processData.panelBg) {
            $panel.css('background-color', processData.panelBg).data('panel-bg', processData.panelBg);
        }
        if (processData.contentLocked) {
            applyPanelContentLock($panel, true, { silent: true });
        }
        if (processData.lastShelfId) {
            $panel.data('last-shelf-id', processData.lastShelfId);
        }

        rememberDesktopLayout(processId, { x: pos.x, y: pos.y });
        return processId;
    }

    function restorePanelFromShelf(panelData, position) {
        if (!panelData || !panelData.html || !panelData.id) return;
        $('#' + panelData.id).remove();
        $('#canvas').append(panelData.html);
        var $panel = $('#' + panelData.id);
        if (!$panel.length) return;
        var boardOpacity = (window.App && typeof window.App.panel_opacity === 'number') ? window.App.panel_opacity : null;
        var layout = panelData.layout || null;
        if (panelData.title) {
            var $title = $panel.find('.panel-title').first();
            if ($title.length) {
                if ($title.is('input, textarea')) {
                    $title.val(panelData.title);
                } else {
                    $title.text(panelData.title);
                }
            }
        }
        if ($panel.hasClass('image-panel') && !$panel.find('.image-caption').length) {
            $panel.append('<div class="image-caption" contenteditable="true" data-placeholder="Caption..." spellcheck="true"></div>');
        }
        if (!position && layout && typeof layout.left === 'number' && typeof layout.top === 'number') {
            position = { x: layout.left, y: layout.top };
        }
        if (position) {
            $panel.css({ left: position.x, top: position.y });
        }
        if (layout) {
            if (typeof layout.width === 'number') $panel.css('width', layout.width);
            if (typeof layout.height === 'number') $panel.css('height', layout.height);
        }
        if ($panel.hasClass('image-panel') && typeof window.applyImagePanelOpacity === 'function') {
            var imageOpacity = (boardOpacity != null && !isNaN(boardOpacity)) ? boardOpacity : undefined;
            window.applyImagePanelOpacity($panel, imageOpacity);
        } else if (boardOpacity != null && !isNaN(boardOpacity)) {
            $panel.css('opacity', boardOpacity);
        }
        if (window.App) {
            window.App.highestZIndex = (window.App.highestZIndex || 100) + 1;
            $panel.css('zIndex', window.App.highestZIndex);
        }
        if (panelData.lastShelfId) {
            $panel.data('last-shelf-id', panelData.lastShelfId);
        }
        if (panelData.contentLocked) {
            applyPanelContentLock($panel, true, { silent: true });
        }
        if ($panel.hasClass('image-panel') && typeof window.setImagePanelUrl === 'function') {
            var imageUrl = panelData.imageUrl || getImagePanelUrl($panel);
            window.setImagePanelUrl($panel, imageUrl, { silent: true });
        }
        if ($panel.hasClass('image-panel') && typeof panelData.hideUrl !== 'undefined' && typeof window.setImagePanelControlsHidden === 'function') {
            window.setImagePanelControlsHidden($panel, !!panelData.hideUrl, { silent: true });
        }
        if ($panel.hasClass('image-panel') && typeof panelData.hideCaption !== 'undefined' && typeof window.setImagePanelCaptionHidden === 'function') {
            window.setImagePanelCaptionHidden($panel, !!panelData.hideCaption, { silent: true });
        }
        if (window.Panels && typeof window.Panels.makePanelInteractive === 'function') {
            window.Panels.makePanelInteractive($panel);
            if (typeof window.Panels.makePanelsInterconnected === 'function') {
                window.Panels.makePanelsInterconnected();
            }
        }
        if (typeof window.applyMobilePanelEnhancements === 'function') {
            window.applyMobilePanelEnhancements($panel);
        }
        if (typeof window.rememberDesktopLayout === 'function') {
            var pos = {
                x: parseFloat($panel.css('left')) || 0,
                y: parseFloat($panel.css('top')) || 0
            };
            window.rememberDesktopLayout(panelData.id, pos);
        }
    }


    window.Shelf = window.Shelf || {};
    function getShelfItemTitle($item) {
        if (!$item || !$item.length) return '';
        var stored = $item.data('shelf-title');
        if (stored) return String(stored).trim();
        var $title = $item.find('.shelf-item-title');
        if ($title.length) return $title.text().trim();
        return $item.text().trim();
    }

    function applyShelfItemDisplay($item, title, incompleteCount) {
        if (!$item || !$item.length) return;
        var safeTitle = String(title || '').trim() || 'Panel';
        $item.data('shelf-title', safeTitle);
        $item.empty();
        $item.append($('<span class="shelf-item-title"></span>').text(safeTitle));
        if (typeof incompleteCount === 'number' && incompleteCount > 0) {
            $item.data('shelf-incomplete', incompleteCount);
            $item.append($('<span class="shelf-item-badge"></span>').text(incompleteCount));
        } else {
            $item.removeData('shelf-incomplete');
        }
    }

    function countIncompleteChecklistItems($panel) {
        if (!$panel || !$panel.length || !$panel.hasClass('checklist')) return 0;
        var count = 0;
        $panel.find('.todo-checkbox').each(function () {
            if (!this.checked) count += 1;
        });
        return count;
    }

    function countIncompleteChecklistFromHtml(html) {
        if (!html) return 0;
        var $wrapper = $('<div></div>').html(html);
        var $checklist = $wrapper.find('.checklist').first();
        if (!$checklist.length && $wrapper.hasClass('checklist')) {
            $checklist = $wrapper;
        }
        if (!$checklist.length) return 0;
        var count = 0;
        $checklist.find('.todo-checkbox').each(function () {
            if (!this.checked) count += 1;
        });
        return count;
    }

    function getChecklistIncompleteCount(panelData) {
        if (!panelData) return 0;
        if (typeof panelData.incompleteCount === 'number' && !isNaN(panelData.incompleteCount)) {
            return panelData.incompleteCount;
        }
        var type = (panelData.type || '').toString().toLowerCase();
        if (type && type !== 'checklist') return 0;
        if (panelData.html) return countIncompleteChecklistFromHtml(panelData.html);
        return 0;
    }

    window.Shelf.getItemTitle = getShelfItemTitle;
    window.Shelf.applyItemDisplay = applyShelfItemDisplay;
    window.Shelf.getChecklistIncompleteCount = getChecklistIncompleteCount;
    function findSmartPosition(startX, startY, width, height) {
        var grid = getGridSize(10);
        var snap = grid > 0 ? function (val) { return Math.round(val / grid) * grid; } : function (val) { return val; };

        var gap = snap(20);
        var canvasW = $('#canvas').width() || $(window).width();
        var canvasH = $('#canvas').height() || $(window).height();
        var maxX = Math.max(0, canvasW - width - gap);
        var maxY = Math.max(0, canvasH - height - gap);

        var originX = Math.min(Math.max(0, snap(startX)), maxX);
        var originY = Math.min(Math.max(0, snap(startY)), maxY);
        var x = originX;
        var y = originY;
        var maxIter = 20; // Keep search local to avoid off-screen placements

        // Helper to check collision with any existing panel
        function collides(testRect) {
            var collision = false;
            $('.panel').each(function () {
                var $p = $(this);
                if ($p.hasClass('shelf-drag-helper')) return;
                var pPos = $p.position();
                var pw = $p.outerWidth();
                var ph = $p.outerHeight();

                var otherRect = {
                    left: pPos.left,
                    top: pPos.top,
                    right: pPos.left + pw,
                    bottom: pPos.top + ph
                };

                if (!(testRect.right < otherRect.left ||
                    testRect.left > otherRect.right ||
                    testRect.bottom < otherRect.top ||
                    testRect.top > otherRect.bottom)) {
                    collision = true;
                    return false; // break loop
                }
            });
            return collision;
        }

        for (var i = 0; i < maxIter; i++) {
            var rect = {
                left: x,
                top: y,
                right: x + width,
                bottom: y + height
            };

            if (!collides(rect)) {
                return { x: x, y: y };
            }

            // Move right within the canvas; if we run out of room, drop to the next row
            x = Math.min(maxX, x + snap(width + gap));
            if (x >= maxX || x > originX + (width * 2)) {
                x = originX;
                y = Math.min(maxY, y + snap(height + gap));
            }

            // If we've hit the edge of the visible canvas, stop searching and fall back
            if (y >= maxY || y > originY + (height * 2)) break;
        }

        // Fallback: use the origin (even if it overlaps) to keep the panel on-screen
        return { x: originX, y: originY };
    }

    function getShelfSpawnPosition($item) {
        var $shelf = $item.closest('.shelf-panel');
        if (!$shelf.length) return null;

        var shelfPos = $shelf.position() || { left: 0, top: 0 };
        var shelfWidth = $shelf.outerWidth() || 0;

        // Determine approximate size of the new panel to check for gaps
        var defaultW = (window.App && window.App.panel_width) || 600;
        var defaultH = (window.App && window.App.panel_height) || 400;

        var w = defaultW;
        var h = defaultH;

        // Try to refine size based on item data
        var noteData = $item.data('note');
        var processData = $item.data('process');
        var panelData = $item.data('panel'); // might be a serialized panel

        if (noteData && noteData.size) {
            w = noteData.size.width || w;
            h = noteData.size.height || h;
        } else if (processData && processData.size) {
            w = processData.size.width || w;
            h = processData.size.height || h;
        } else if (panelData) {
            // Can't easily know size without restoring, but we can guess or parse
            // If we really wanted to be precise we'd need to parse separate size fields if stored
        }

        // Start looking immediately to the right of the shelf
        var startX = shelfPos.left + shelfWidth + 20;
        var startY = shelfPos.top;

        return findSmartPosition(startX, startY, w, h);
    }

    function choosePanelPosition(pos, defaultSize) {
        if (pos && typeof pos.x === 'number' && typeof pos.y === 'number') {
            return normalizePanelPosition(pos);
        }
        if (mobileState.active) {
            var grid = getGridSize(10);
            var margin = grid > 0 ? Math.round(20 / grid) * grid : 20;
            var startY = grid > 0 ? Math.round(80 / grid) * grid : 80;

            var w = (defaultSize && defaultSize.width) || (window.App && window.App.panel_width) || 600;
            var h = (defaultSize && defaultSize.height) || (window.App && window.App.panel_height) || 400;

            return findSmartPosition(margin, startY, w, h, 1920);
        }
        return normalizePanelPosition(pos);
    }

    function collectShelfIds() {
        var ids = new Set();
        $('.shelf-item').each(function () {
            var noteData = $(this).data('note');
            var processData = $(this).data('process');
            var panelData = $(this).data('panel');
            if (noteData && noteData.id) ids.add(noteData.id);
            if (processData && processData.id) ids.add(processData.id);
            if (panelData && panelData.id) ids.add(panelData.id);
        });
        $('.panel').each(function () {
            var pid = $(this).attr('id');
            if (pid) ids.add(pid);
        });
        return ids;
    }

    function ensureUniqueShelfId(baseId, prefix) {
        var used = collectShelfIds();
        var candidate = baseId;
        while (!candidate || used.has(candidate)) {
            candidate = makeId(prefix || 'item');
        }
        return candidate;
    }

    function storePanelInShelf($panel, $shelf) {
        if (isReadOnly) return false;
        if (!$panel || !$panel.length || !$shelf || !$shelf.length) return false;
        if ($panel.hasClass('shelf-panel')) return false;
        var $list = $shelf.find('.shelf-list');
        if (!$list.length) return false;
        var shelfId = $shelf.attr('id') || '';
        var originLayout = $panel.data('drag-origin-layout') || null;
        var layout = {
            left: Math.max(0, Math.round((originLayout && originLayout.left) || parseFloat($panel.css('left')) || 0)),
            top: Math.max(0, Math.round((originLayout && originLayout.top) || parseFloat($panel.css('top')) || 0)),
            width: Math.max(0, Math.round((originLayout && originLayout.width) || $panel.outerWidth())),
            height: Math.max(0, Math.round((originLayout && originLayout.height) || $panel.outerHeight()))
        };

        var panelId = $panel.attr('id') || makeId('panel');
        var incompleteCount = $panel.hasClass('checklist') ? countIncompleteChecklistItems($panel) : 0;
        $panel.attr('id', panelId);
        if (mobileState && mobileState.currentPanelId === panelId) {
            closeMobilePanel();
        }

        var $item = $('<li class="shelf-item"></li>');
        var itemTitle = 'Panel';

        if ($panel.hasClass('note')) {
            var noteData = extractNoteData($panel);
            noteData.position = { x: layout.left, y: layout.top };
            noteData.size = { width: layout.width, height: layout.height };
            noteData.id = ensureUniqueShelfId(noteData.id, 'note');
            if (shelfId) noteData.lastShelfId = shelfId;
            itemTitle = noteData.title || 'Note';
            $item.data('note', noteData);
        } else if ($panel.hasClass('process-panel')) {
            var processData = extractProcessData($panel);
            processData.position = { x: layout.left, y: layout.top };
            processData.size = { width: layout.width, height: layout.height };
            processData.id = ensureUniqueShelfId(processData.id, 'process');
            if (shelfId) processData.lastShelfId = shelfId;
            itemTitle = processData.title || 'Process';
            $item.data('process', processData);
        } else {
            var $clone = $panel.clone();
            $clone.removeClass('ui-draggable ui-draggable-dragging ui-resizable ui-resizable-resizing');
            $clone.find('.ui-resizable-handle').remove();
            var storedId = ensureUniqueShelfId(panelId, panelId && panelId.split('-')[0] ? panelId.split('-')[0] : 'panel');
            $clone.attr('id', storedId);
            var panelData = {
                id: storedId,
                type: getPanelTypeLabel($panel),
                title: getPanelTitle($panel) || getPanelTypeLabel($panel),
                html: $('<div>').append($clone).html(),
                layout: layout,
                contentLocked: !!$panel.data('content-locked')
            };
            if ($panel.hasClass('image-panel')) {
                panelData.imageUrl = getImagePanelUrl($panel);
                panelData.caption = $panel.find('.image-caption').html() || '';
                panelData.hideUrl = !!($panel.data('image-controls-hidden') || $panel.hasClass('image-controls-hidden') || $panel.attr('data-image-controls-hidden') === 'true');
                panelData.hideCaption = !!($panel.data('image-caption-hidden') || $panel.hasClass('image-caption-hidden') || $panel.attr('data-image-caption-hidden') === 'true');
            }
            if ($panel.hasClass('checklist')) {
                panelData.incompleteCount = incompleteCount;
            }
            if (shelfId) panelData.lastShelfId = shelfId;
            itemTitle = panelData.title || panelData.type || 'Panel';
            $item.data('panel', panelData);
        }

        applyShelfItemDisplay($item, itemTitle, incompleteCount);
        $panel.remove();
        $list.append($item);
        window.Shelf.makeItemDraggable($item);
        if (typeof window.requestImmediateSave === 'function') {
            window.requestImmediateSave();
        } else if (typeof window.scheduleAutosave === 'function') {
            window.scheduleAutosave();
        }
        if (mobileState && mobileState.active) renderMobilePanelList();
        return true;
    }

    function undockShelfItem($item) {
        if (isReadOnly) return false;
        if (!$item || !$item.length) return false;
        var noteData = $item.data('note');
        var processData = $item.data('process');
        var panelData = $item.data('panel');
        if (!noteData && !processData && !panelData) return false;

        if (noteData && noteData.lastShelfId) delete noteData.lastShelfId;
        if (processData && processData.lastShelfId) delete processData.lastShelfId;
        if (panelData && panelData.lastShelfId) delete panelData.lastShelfId;

        var spawnPos = getShelfSpawnPosition($item);
        if (noteData) {
            var restorePos = noteData.position || spawnPos;
            createNoteFromData(noteData, restorePos);
        } else if (processData) {
            var processPos = processData.position || spawnPos;
            createProcessFromData(processData, processPos);
        } else if (panelData) {
            var panelPos = (panelData.layout && typeof panelData.layout.left === 'number' && typeof panelData.layout.top === 'number')
                ? { x: panelData.layout.left, y: panelData.layout.top }
                : spawnPos;
            restorePanelFromShelf(panelData, panelPos);
        }

        $item.remove();
        if (mobileState && mobileState.active) renderMobilePanelList();
        if (typeof window.requestImmediateSave === 'function') {
            window.requestImmediateSave();
        } else if (typeof window.scheduleAutosave === 'function') {
            window.scheduleAutosave();
        }
        return true;
    }

    window.Shelf.initPanel = function ($panel) {
        if (!$panel || !$panel.length) return;
        var $list = $panel.find('.shelf-list');
        if (!$list.length) return;

        if (!$panel.data('shelf-droppable')) {
            $panel.droppable({
                accept: '.panel:not(.shelf-panel)',
                tolerance: 'pointer',
                drop: function (event, ui) {
                    if (isReadOnly) return;
                    var $draggedPanel = ui.draggable.closest('.panel');
                    if (!$draggedPanel.length) return;
                    storePanelInShelf($draggedPanel, $panel);
                }
            });
            $panel.data('shelf-droppable', true);
        }

        // Initialize sortable for reordering
        if (!$list.data('ui-sortable')) {
            $list.sortable({
                items: '.shelf-item',
                helper: 'clone', // clone is needed for dragging out visual
                appendTo: 'body', // escape overflow:hidden
                zIndex: 20000,
                cursor: 'grabbing',
                start: function (event, ui) {
                    ui.item.addClass('shelf-drag-active');
                    ui.helper.addClass('shelf-drag-helper');
                },
                stop: function (event, ui) {
                    ui.item.removeClass('shelf-drag-active');
                    if (typeof window.requestImmediateSave === 'function') {
                        window.requestImmediateSave(); // Save new order
                    }
                }
            }).disableSelection();
        }
    };

    window.Shelf.makeItemDraggable = function ($item) {
        if (!$item || !$item.length) return;
        var $list = $item.closest('.shelf-list');
        if ($list.length && $list.data('ui-sortable')) {
            $list.sortable('refresh');
        }
    };
    window.Shelf.undockItem = undockShelfItem;

    if (!$('#canvas').data('shelf-canvas-droppable')) {
        $('#canvas').droppable({
            accept: '.shelf-item',
            tolerance: 'pointer',
            drop: function (event, ui) {
                if (isReadOnly) return;
                var $item = ui.draggable;
                var noteData = $item.data('note');
                var processData = $item.data('process');
                var panelData = $item.data('panel');
                if (!noteData && !processData && !panelData) return;
                var shelfId = $item.closest('.shelf-panel').attr('id') || '';
                if (shelfId) {
                    if (noteData && !noteData.lastShelfId) noteData.lastShelfId = shelfId;
                    if (processData && !processData.lastShelfId) processData.lastShelfId = shelfId;
                    if (panelData && !panelData.lastShelfId) panelData.lastShelfId = shelfId;
                }

                var clientX = event.originalEvent.clientX;
                var clientY = event.originalEvent.clientY;
                var targetEl = document.elementFromPoint(clientX, clientY);
                if (targetEl && $(targetEl).closest('.shelf-panel').length) return;

                var canvasOffset = $('#canvas').offset() || { left: 0, top: 0 };
                var pos = { x: event.pageX - canvasOffset.left, y: event.pageY - canvasOffset.top };
                $item.remove();
                if (panelData) {
                    restorePanelFromShelf(panelData, pos);
                } else if (processData) {
                    createProcessFromData(processData, pos);
                } else {
                    createNoteFromData(noteData, pos);
                }
                if (typeof window.requestImmediateSave === 'function') {
                    window.requestImmediateSave();
                } else if (typeof window.scheduleAutosave === 'function') {
                    window.scheduleAutosave();
                }
            }
        });
        $('#canvas').data('shelf-canvas-droppable', true);
    }

    $(document).on('click', '.shelf-item', function (e) {
        if (isReadOnly) return;
        var $item = $(this);
        var noteData = $item.data('note');
        var processData = $item.data('process');
        var panelData = $item.data('panel');
        var spawnPos = getShelfSpawnPosition($item);
        var shelfId = $item.closest('.shelf-panel').attr('id') || '';
        if (shelfId) {
            if (noteData && !noteData.lastShelfId) noteData.lastShelfId = shelfId;
            if (processData && !processData.lastShelfId) processData.lastShelfId = shelfId;
            if (panelData && !panelData.lastShelfId) panelData.lastShelfId = shelfId;
        }

        if (noteData) {
            var restorePos = noteData.position || spawnPos;
            createNoteFromData(noteData, restorePos);
            $item.remove();
        } else if (processData) {
            var processPos = processData.position || spawnPos;
            createProcessFromData(processData, processPos);
            $item.remove();
        } else if (panelData) {
            var panelPos = (panelData.layout && typeof panelData.layout.left === 'number' && typeof panelData.layout.top === 'number')
                ? { x: panelData.layout.left, y: panelData.layout.top }
                : spawnPos;
            restorePanelFromShelf(panelData, panelPos);
            $item.remove();
        }

        if (noteData || processData || panelData) {
            if (mobileState && mobileState.active) renderMobilePanelList();
            if (typeof window.requestImmediateSave === 'function') {
                window.requestImmediateSave();
            } else if (typeof window.scheduleAutosave === 'function') {
                window.scheduleAutosave();
            }
        }
    });

    // Function to make subtasks sortable
    function makeSubtasksSortable() {
        $(".subtasks").sortable({
            items: "li.subtask", // Only make the li.subtask elements sortable
            containment: "parent", // Constrain sorting to within the parent ul.subtasks element
            axis: "y", // Constrain movement to the y-axis
            update: function (event, ui) {
                // Optional: Callback function that runs when the order changes.
                // Use this if you need to save the order persistently.
            }
        }).disableSelection(); // Prevent text selection during dragging
    }

    // Subtask context menu behaviour moved to `context-menus.js` (ContextMenus.init())


    // Subtask context menu behaviour moved to `context-menus.js` (ContextMenus.init())


    // Overlay behaviour moved to `ui.js` (createOverlayPanel/createProcessOverlayPanel/toggleSettingsOverlay/makeTitleEditable)

    // Process overlay behaviour moved to `ui.js` (createProcessOverlayPanel)


    // Event handler for making todo item text editable
    $(document).on('click', '.editable', function () {
        if (isReadOnly) return;
        var $editable = $(this);
        $editable.attr('contenteditable', 'true').focus(); // Make the text editable and focus on it

        // Enable cursor movement and text selection
        $editable.on('mousedown', function (e) {
            e.stopPropagation();
        }).on('keydown', function (e) {
            e.stopPropagation();
        }).on('mouseup', function (e) {
            e.stopPropagation();
        }).on('selectstart', function (e) {
            e.stopPropagation();
        });
    });

    // Table behaviours have been moved to `tables.js` (Tables.init())
    // Tables.init() is called on startup if available. Delegated handlers in tables.js
    // will handle future table elements dynamically.

    $(document).on('click', '.edit-process-btn', function () {
        if (isReadOnly) return;
        var processId = $(this).attr('data-process-id');
        createProcessOverlayPanel(processId);
    });

    // Links: open link on click
    $(document).off('click.link-open').on('click.link-open', '.link-item', function (e) {
        var url = $(this).data('url');
        var newTab = !!$(this).data('newTab');
        if (!url) return;
        if (newTab) { window.open(url, '_blank'); }
        else { window.location.href = url; }
    });

    // Links: add new link via overlay
    $(document).off('click.link-add').on('click.link-add', '.add-link-button', function (e) {
        e.preventDefault();
        if (isReadOnly) return;
        var panelId = $(this).closest('.links-panel').attr('id');
        if (typeof window.createLinkOverlay === 'function') {
            createLinkOverlay(panelId);
        }
    });

    // Event handler for updating todo item text
    $(document).on('blur', '.editable[contenteditable="true"]', function () {
        $(this).attr('contenteditable', 'false'); // Disable editing
        var updatedText = $(this).text(); // Get the updated text
    });

    // Event handler for marking a todo item as completed
    $(document).on('click', '.todo-checkbox', function () {
        if (isReadOnly) return;
        $(this).parent().toggleClass('completed');
        updateTodoDueDisplay($(this).closest('.todo-item'));
        scheduleAutosave();
    });

    function removeCompletedChecklistItems(panelId) {
        if (!panelId) return;
        var $panel = $('#' + panelId);
        if (!$panel.length || !$panel.hasClass('checklist')) return;
        var removed = 0;
        $panel.find('.todo-item').each(function () {
            var $todo = $(this);
            var $todoCheckbox = $todo.find('.todo-content .todo-checkbox').first();
            if (!$todoCheckbox.length || !$todoCheckbox.is(':checked')) return;
            var $subs = $todo.find('.subtask');
            var hasIncompleteSub = $subs.filter(function () {
                var $cb = $(this).find('.todo-checkbox').first();
                return !$cb.length || !$cb.is(':checked');
            }).length > 0;
            if (hasIncompleteSub) return;
            $todo.remove();
            removed += 1;
        });
        if (removed) scheduleAutosave();
    }
    window.removeCompletedChecklistItems = removeCompletedChecklistItems;

    // Panel-level edit lock helpers (applies to all panels)
    function isPanelLockedByOther($panel) {
        var pid = $panel && $panel.attr('id');
        if (!pid || !window.Locks || typeof window.Locks.isLockedByOther !== 'function') return false;
        return window.Locks.isLockedByOther(pid);
    }

    async function ensurePanelLock($panel, $input) {
        if (!$panel || !$panel.length || !window.Locks) return false;
        var panelId = $panel.attr('id');
        if (!panelId) return false;
        if (isPanelLockedByOther($panel)) {
            alert('This panel is currently being edited by someone else.');
            if ($input && $input.length) $input.blur();
            return false;
        }
        if ($panel.data('hasLock')) return true;
        var ok = await window.Locks.ensureLock(panelId);
        if (ok) {
            $panel.data('hasLock', true);
            $panel.addClass('locked-by-me');
        } else if ($input && $input.length) {
            $input.blur();
        }
        return ok;
    }

    function releasePanelLockIfIdle($panel) {
        if (!$panel || !$panel.length || !window.Locks) return;
        var panelId = $panel.attr('id');
        if (!panelId) return;
        setTimeout(function () {
            var active = document.activeElement;
            if ($panel.is(active) || $panel.has(active).length) {
                return;
            }
            $panel.removeData('hasLock');
            $panel.removeClass('locked-by-me');
            window.Locks.release(panelId);
        }, 10);
    }

    $(document).on('focusin', '.panel input, .panel textarea, .panel [contenteditable="true"], .panel .ql-editor', function () {
        var $panel = $(this).closest('.panel');
        ensurePanelLock($panel, $(this));
    });

    $(document).on('focusout', '.panel input, .panel textarea, .panel [contenteditable="true"], .panel .ql-editor', function () {
        var $panel = $(this).closest('.panel');
        releasePanelLockIfIdle($panel);
    });

    // Event handler for saving the board to the server
    // Event handler for clearing the board when the newBoard button is pressed
    $('#newBoard').click(function () {
        newBoard();
    });
    $('#homeBoard').click(function () {
        goToDefaultBoard();
    });
    $('#boardsQuickToggle').click(function () {
        openBoardsOverlay();
    });

    // Title editing moved to `ui.js` (makeTitleEditable)

    // Export current board to JSON (delegates to persistence.js helper)
    function exportBoard() {
        if (typeof window.saveTextFile === 'function') {
            window.saveTextFile();
        } else {
            var data = collectBoardData();
            data.settings = data.settings || {};
            data.settings.isDefault = false; // Never let exported files override the user's default
            var text = JSON.stringify(data, null, 2);
            var filename = $("#canvasTitle").text() + ".json";
            var blob = new Blob([text], { type: "application/json;charset=utf-8" });
            var url = URL.createObjectURL(blob);
            var a = document.createElement("a");
            a.href = url; a.download = filename;
            document.body.appendChild(a); a.click(); document.body.removeChild(a);
            URL.revokeObjectURL(url);
        }
    }

    function handleImportFile(file) {
        if (!file) return;
        var reader = new FileReader();
        reader.onload = function (evt) {
            try {
                var data = JSON.parse(evt.target.result);
                if (!data || typeof data !== 'object') throw new Error('Invalid file');
                beginBoardSession();
                // Drop existing board id so a new one is generated on save
                delete data.boardId;
                data.settings = data.settings || {};
                data.settings.isDefault = false; // Avoid clobbering the user's default when importing
                window.App.isDefault = false;
                stopLockPolling();
                isLoadingBoard = true;
                hasLoadedBoard = false;
                if (autosaveTimer) {
                    clearTimeout(autosaveTimer);
                    autosaveTimer = null;
                }
                pendingAutosave = false;
                hasPendingChanges = false;
                boardID = '';
                window.boardID = '';
                lastSavedBoardId = '';
                isNewBoard = true;
                setBoardRevision('');
                setBoardIdInUrl(null);
                if (authUser) {
                    localStorage.removeItem(getLastBoardKey());
                }
                if (data.boardTitle) $("#canvasTitle").text(data.boardTitle);
                loadBoardFromData(data);
                hasPendingChanges = true;
                hasUserInteraction = true;
                hasLoadedBoard = true;
                suppressMutationsUntil = Date.now() + 500;
                isLoadingBoard = false;
                if (typeof window.requestImmediateSave === 'function') {
                    window.requestImmediateSave();
                } else {
                    scheduleAutosave();
                }
                alert('Board imported. It will save automatically as a new board.');
            } catch (err) {
                console.error('Import failed', err);
                alert('Unable to import board: ' + err.message);
            }
        };
        reader.readAsText(file, 'utf-8');
    }

    // Settings button (guarded and namespaced to avoid duplicate bindings)
    $(document).off('click.board-settings').on('click.board-settings', '#settings', function (e) {
        e.preventDefault();
        if (isReadOnly) return;
        if (typeof window.toggleSettingsOverlay === 'function') {
            window.toggleSettingsOverlay();
        } else {
            console.error('toggleSettingsOverlay is not available');
        }
    });

    // Share board button (owner only)
    $(document).off('click.board-share').on('click.board-share', '#shareBoard', function (e) {
        e.preventDefault();
        if (isReadOnly) return;
        if (typeof window.toggleShareOverlay === 'function') {
            window.toggleShareOverlay();
        } else {
            console.error('toggleShareOverlay is not available');
        }
    });

    async function deleteBoardFromServer() {
        if (!authUser || isReadOnly) {
            showAuthScreen('Log in to delete boards.');
            return;
        }
        if (!window.boardID) {
            alert('No saved board to delete. Starting a new board instead.');
            newBoard({ skipAutosave: true });
            return;
        }
        try {
            if (autosaveTimer) {
                clearTimeout(autosaveTimer);
                autosaveTimer = null;
            }
            pendingAutosave = false;
            var response = await authFetch(BOARD_API_URL + '?id=' + encodeURIComponent(window.boardID), { method: 'DELETE' });
            if (!response.ok) {
                var errorText = await response.text();
                throw new Error(errorText || ('Delete failed with status ' + response.status));
            }
            alert('Board deleted.');
            if (authUser) {
                localStorage.removeItem(getLastBoardKey());
            }
            if (autosaveTimer) {
                clearTimeout(autosaveTimer);
                autosaveTimer = null;
            }
            pendingAutosave = false;
            hasPendingChanges = false;
            hasUserInteraction = false;
            hasLoadedBoard = false;
            suppressMutationsUntil = Date.now() + 500;
            // Clear current board references so we don't attempt to reload the deleted board
            boardID = '';
            window.boardID = '';
            setBoardRevision('');
            lastSavedBoardId = '';
            setBoardIdInUrl(null);
            var nextId = await resolveInitialBoardId();
            if (nextId) {
                loadBoardFromServer(nextId, { skipAutosave: true });
            } else {
                newBoard({ skipAutosave: true });
            }
        } catch (err) {
            console.error('Error deleting board', err);
            alert('Unable to delete board: ' + err.message);
        }
    }

    // Delete board button
    $(document).off('click.delete-board').on('click.delete-board', '#deleteBoard', function (e) {
        e.preventDefault();
        if (isReadOnly) return;
        var boardTitle = ($('#canvasTitle').text() || '').trim() || 'Untitled Board';
        var confirmDelete = confirm('Delete this board permanently?\n\n"' + boardTitle + '"\n\nThis cannot be undone.');
        if (confirmDelete) {
            deleteBoardFromServer();
        }
    });

    $(document).off('click.logout').on('click.logout', '#logout, #mobile-logout-btn', async function (e) {
        e.preventDefault();
        try {
            await authFetch(AUTH_API_URL + '?action=logout', { method: 'POST' });
        } catch (err) { }
        setAuthState(null, '');
        setReadOnlyMode(false);
        newBoard();
    });

    // Export/import buttons
    $(document).off('click.export-board').on('click.export-board', '#exportBoard', function (e) {
        e.preventDefault();
        exportBoard();
    });

    $(document).off('click.import-board').on('click.import-board', '#importBoard', function (e) {
        e.preventDefault();
        $('#import-file-input').val('').trigger('click');
    });

    $('#import-file-input').off('change.import-board').on('change.import-board', function (e) {
        var file = e.target.files && e.target.files[0];
        handleImportFile(file);
    });

    function showOverlayBackdrop() {
        $('.overlay-backdrop').remove();
        var $backdrop = $('<div class="overlay-backdrop"></div>');
        $('body').append($backdrop);
        return $backdrop;
    }

    async function openBoardsOverlay() {
        $('.boards-overlay').remove();
        var $backdrop = showOverlayBackdrop();
        var overlay = $('<div class="boards-overlay"><div class="boards-header"><span>Boards</span><div class="boards-actions"><button id="boards-new" class="overlay-button" style="margin-right:6px;">New</button><button id="close-boards" class="overlay-button" style="margin:0;">Close</button></div></div><div class="boards-search"><input type="text" id="boardsSearchInput" placeholder="Search boards..."></div><ul class="boards-list"></ul></div>');
        $('body').append(overlay);

        function closeOverlay() {
            overlay.remove();
            if ($backdrop && $backdrop.length) $backdrop.remove();
        }

        $('#close-boards').on('click', function () { closeOverlay(); });
        overlay.on('click', '#boards-new', function () {
            closeOverlay();
            newBoard();
            if (mobileState.active) renderMobilePanelList();
        });

        function buildSnippet(text, query, maxLen) {
            if (!text || !query) return '';
            var source = text.toString();
            var lower = source.toLowerCase();
            var idx = lower.indexOf(query);
            if (idx === -1) return '';
            var sliceLen = maxLen || 90;
            var start = Math.max(0, idx - Math.floor(sliceLen / 3));
            var end = Math.min(source.length, idx + query.length + Math.floor(sliceLen / 2));
            var snippet = source.slice(start, end).trim();
            if (start > 0) snippet = '…' + snippet;
            if (end < source.length) snippet = snippet + '…';
            return snippet;
        }

        function escapeRegExp(value) {
            return String(value || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        }

        function buildSnippetHtml(text, query, maxLen) {
            if (!text || !query) return '';
            var source = text.toString();
            var lower = source.toLowerCase();
            var idx = lower.indexOf(query);
            if (idx === -1) return '';
            var sliceLen = maxLen || 70;
            var start = Math.max(0, idx - Math.floor(sliceLen * 0.45));
            var end = Math.min(source.length, idx + query.length + Math.floor(sliceLen * 0.55));
            var snippet = source.slice(start, end).trim();
            if (!snippet) return '';
            var prefix = start > 0 ? '...' : '';
            var suffix = end < source.length ? '...' : '';
            var regex = new RegExp(escapeRegExp(query), 'ig');
            var result = '';
            var lastIndex = 0;
            var match;
            while ((match = regex.exec(snippet)) !== null) {
                result += escapeHtmlSafe(snippet.slice(lastIndex, match.index));
                result += '<strong>' + escapeHtmlSafe(match[0]) + '</strong>';
                lastIndex = match.index + match[0].length;
                if (regex.lastIndex === match.index) {
                    regex.lastIndex++;
                }
            }
            result += escapeHtmlSafe(snippet.slice(lastIndex));
            return prefix + result + suffix;
        }

        try {
            if (!authUser) {
                overlay.find('.boards-list').replaceWith('<div class="boards-empty">Log in to see your boards.<br><button class="overlay-button" id="boards-login-btn">Login</button></div>');
                return;
            }
            var response = await authFetch(BOARD_API_URL + '?list=1&include=content');
            if (!response.ok) {
                var errText = '';
                try { errText = await response.text(); } catch (e) { }
                throw new Error('List failed with status ' + response.status + (errText ? ' - ' + errText : ''));
            }
            var raw = await response.text();
            var data = {};
            try {
                data = JSON.parse(raw);
            } catch (e) {
                throw new Error('Invalid response JSON');
            }
            var boards = (data && data.boards) || [];
            var $list = overlay.find('.boards-list');
            if (!boards.length) {
                $list.replaceWith('<div class="boards-empty">No boards found.</div>');
                return;
            }
            overlay.find('#boardsSearchInput').on('input', function () {
                var query = ($(this).val() || '').toLowerCase().trim();
                $list.find('.boards-item').each(function () {
                    var $item = $(this);
                    var searchText = ($item.data('searchText') || '').toString();
                    var contentText = ($item.data('contentText') || '').toString();
                    var $snippet = $item.find('.board-snippet');
                    var $meta = $item.find('.board-meta');
                    if (!query) {
                        $item.show();
                        $snippet.html('').hide();
                        $meta.show();
                        return;
                    }
                    if (searchText.indexOf(query) === -1) {
                        $item.hide();
                        return;
                    }
                    $item.show();
                    $meta.hide();
                    var snippet = buildSnippetHtml(contentText, query, 70);
                    if (snippet) {
                        $snippet.html(snippet).show();
                    } else {
                        $snippet.html('').hide();
                    }
                });
            });
            boards.forEach(function (b) {
                var title = b.title || '(Untitled)';
                var id = b.id;
                var contentText = (b.content || '').toString();
                var searchText = (title + ' ' + contentText).toLowerCase();
                var updated = '';
                if (b.updated_at) {
                    var d = new Date(b.updated_at);
                    updated = d.toLocaleDateString();
                }
                var sharedFlag = b.is_shared ? ' (Shared)' : '';
                var defaultFlag = b.is_default ? '<span class="board-default" title="Default board">*</span>' : '';
                var metaLabel = updated ? ('Updated: ' + updated) : '';
                if (sharedFlag) {
                    metaLabel += (metaLabel ? ' ' : '') + sharedFlag;
                }
                var $item = $('<li class="boards-item"></li>');
                $item.append('<span class="board-title">' + title + (defaultFlag ? ' ' + defaultFlag : '') + '</span>');
                $item.append('<span class="board-meta">' + metaLabel + '</span>');
                $item.append('<span class="board-snippet" style="display:none;"></span>');
                $item.data('searchText', searchText);
                $item.data('contentText', contentText);
                $item.on('click', function (e) {
                    e.preventDefault();
                    e.stopPropagation();
                    closeOverlay();
                    loadBoardFromServer(id).then(function () {
                        if (mobileState.active) {
                            renderMobilePanelList();
                        }
                    }).catch(function (err) {
                        console.error('Failed to load board', err);
                        alert('Unable to open board: ' + (err && err.message ? err.message : err));
                    });
                });
                $list.append($item);
            });
        } catch (err) {
            console.error('Unable to fetch boards list', err);
            overlay.find('.boards-list').replaceWith('<div class="boards-empty">Failed to load boards: ' + err.message + (authUser ? '' : '<br><button class="overlay-button" id="boards-login-btn">Login</button>') + '</div>');
        }
    }

    function openBoardSearchOverlay() {
        $('.board-search-overlay').remove();
        var $backdrop = showOverlayBackdrop();
        var overlay = $('<div class="boards-overlay board-search-overlay"><div class="boards-header"><span>Search Board</span><div class="boards-actions"><button id="close-board-search" class="overlay-button" style="margin:0;">Close</button></div></div><div class="boards-search"><input type="text" id="boardSearchInput" placeholder="Search this board..."></div><ul class="boards-list"></ul></div>');
        $('body').append(overlay);

        function closeOverlay() {
            overlay.remove();
            if ($backdrop && $backdrop.length) $backdrop.remove();
        }

        overlay.on('click', '#close-board-search', function () { closeOverlay(); });
        if ($backdrop && $backdrop.length) {
            $backdrop.on('click', function () { closeOverlay(); });
        }

        function stripHtmlText(html) {
            if (!html) return '';
            return $('<div></div>').html(html).text();
        }

        function collectPanelText($panel) {
            if (!$panel || !$panel.length) return '';
            if ($panel.hasClass('checklist') || $panel.hasClass('list-panel')) {
                var items = [];
                $panel.find('.todo-item .todo-content .editable, .subtask .editable').each(function () {
                    var text = $(this).text().trim();
                    if (text) items.push(text);
                });
                return items.join(' ');
            }
            if ($panel.hasClass('note')) {
                return ($panel.find('.ql-editor').text() || $panel.find('.note-body').text() || '').trim();
            }
            if ($panel.hasClass('process-panel')) {
                return $panel.find('.process-item, .process-description, .process-time').map(function () {
                    return $(this).text().trim();
                }).get().filter(Boolean).join(' ');
            }
            if ($panel.hasClass('qa-panel')) {
                return $panel.find('.qa-question, .qa-answer').map(function () {
                    return $(this).text().trim();
                }).get().filter(Boolean).join(' ');
            }
            if ($panel.hasClass('links-panel')) {
                var linkText = $panel.find('.link-item').map(function () {
                    var $link = $(this);
                    var title = $link.text().trim();
                    var url = ($link.data('url') || '').toString().trim();
                    return (title + ' ' + url).trim();
                }).get().filter(Boolean);
                return linkText.join(' ');
            }
            if ($panel.hasClass('image-panel')) {
                var imageUrl = getImagePanelUrl($panel);
                var captionText = ($panel.find('.image-caption').text() || '').trim();
                return [captionText, imageUrl].filter(Boolean).join(' ').trim();
            }
            if ($panel.hasClass('table-panel')) {
                return ($panel.find('table').text() || '').trim();
            }
            return ($panel.text() || '').trim();
        }

        function collectShelfItemEntry($shelf, $item, shelfTitle) {
            var noteData = $item.data('note');
            var processData = $item.data('process');
            var panelData = $item.data('panel');
            if (!noteData && !processData && !panelData) return null;

            var itemTitle = (window.Shelf && typeof window.Shelf.getItemTitle === 'function')
                ? window.Shelf.getItemTitle($item)
                : ($item.text() || '').trim();
            var typeLabel = 'Panel';
            var contentText = '';
            var itemKey = '';
            if (noteData) {
                typeLabel = 'Note';
                itemKey = noteData.id || '';
                contentText = stripHtmlText(noteData.content || '');
                if (!itemTitle) itemTitle = noteData.title || 'Note';
            } else if (processData) {
                typeLabel = 'Process';
                itemKey = processData.id || '';
                var steps = (processData.steps || []).map(function (step) {
                    return [step.text, step.description, step.time].filter(Boolean).join(' ');
                }).join(' ');
                contentText = steps;
                if (!itemTitle) itemTitle = processData.title || 'Process';
            } else if (panelData) {
                typeLabel = panelData.type || 'Panel';
                itemKey = panelData.id || '';
                contentText = stripHtmlText(panelData.html || '');
                if (panelData.caption) {
                    contentText = (contentText + ' ' + stripHtmlText(panelData.caption)).trim();
                }
                if (panelData.imageUrl) {
                    contentText = (contentText + ' ' + panelData.imageUrl).trim();
                }
                if (!itemTitle) itemTitle = panelData.title || panelData.type || 'Panel';
            }
            var locationLabel = shelfTitle ? ('Shelf: ' + shelfTitle) : 'Shelf';
            var searchText = (itemTitle + ' ' + typeLabel + ' ' + locationLabel + ' ' + contentText).toLowerCase();
            return {
                kind: 'shelf-item',
                title: itemTitle,
                type: typeLabel,
                text: contentText,
                location: locationLabel,
                shelfId: $shelf.attr('id') || '',
                itemKey: itemKey,
                itemIndex: $item.index(),
                searchText: searchText
            };
        }

        function collectBoardSearchEntries() {
            var entries = [];
            $('.panel').each(function () {
                var $panel = $(this);
                var panelId = $panel.attr('id');
                if (!panelId) return;
                var title = getPanelTitle($panel);
                var typeLabel = getPanelTypeLabel($panel);
                if ($panel.hasClass('shelf-panel')) {
                    var shelfTitle = title;
                    $panel.find('.shelf-item').each(function () {
                        var entry = collectShelfItemEntry($panel, $(this), shelfTitle);
                        if (entry) entries.push(entry);
                    });
                    return;
                }
                var contentText = collectPanelText($panel);
                var searchText = (title + ' ' + typeLabel + ' ' + contentText).toLowerCase();
                entries.push({
                    kind: 'panel',
                    panelId: panelId,
                    title: title,
                    type: typeLabel,
                    text: contentText,
                    location: 'On board',
                    searchText: searchText
                });
            });
            return entries;
        }

        function escapeRegExp(value) {
            return String(value || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        }

        function buildSnippetHtml(text, query, maxLen) {
            if (!text || !query) return '';
            var source = text.toString();
            var lower = source.toLowerCase();
            var idx = lower.indexOf(query);
            if (idx === -1) return '';
            var sliceLen = maxLen || 80;
            var start = Math.max(0, idx - Math.floor(sliceLen * 0.45));
            var end = Math.min(source.length, idx + query.length + Math.floor(sliceLen * 0.55));
            var snippet = source.slice(start, end).trim();
            if (!snippet) return '';
            var prefix = start > 0 ? '...' : '';
            var suffix = end < source.length ? '...' : '';
            var regex = new RegExp(escapeRegExp(query), 'ig');
            var result = '';
            var lastIndex = 0;
            var match;
            while ((match = regex.exec(snippet)) !== null) {
                result += escapeHtmlSafe(snippet.slice(lastIndex, match.index));
                result += '<strong>' + escapeHtmlSafe(match[0]) + '</strong>';
                lastIndex = match.index + match[0].length;
                if (regex.lastIndex === match.index) {
                    regex.lastIndex++;
                }
            }
            result += escapeHtmlSafe(snippet.slice(lastIndex));
            return prefix + result + suffix;
        }

        function flashSearchHit($el) {
            if (!$el || !$el.length) return;
            $el.addClass('search-hit');
            var existing = $el.data('searchHitTimer');
            if (existing) clearTimeout(existing);
            var timer = setTimeout(function () {
                $el.removeClass('search-hit');
                $el.removeData('searchHitTimer');
            }, 1500);
            $el.data('searchHitTimer', timer);
        }

        function bringPanelToFront($panel) {
            if (!$panel || !$panel.length) return;
            if (window.App) {
                window.App.highestZIndex = (window.App.highestZIndex || 100) + 1;
                $panel.css('zIndex', window.App.highestZIndex);
            }
        }

        function focusPanel(panelId) {
            var $panel = $('#' + panelId);
            if (!$panel.length) return;
            bringPanelToFront($panel);
            flashSearchHit($panel);
        }

        function findShelfItem($shelf, entry) {
            if (!$shelf || !$shelf.length) return $();
            var key = entry.itemKey || '';
            if (key) {
                var $match = $shelf.find('.shelf-item').filter(function () {
                    var $item = $(this);
                    var noteData = $item.data('note');
                    var processData = $item.data('process');
                    var panelData = $item.data('panel');
                    if (noteData && noteData.id === key) return true;
                    if (processData && processData.id === key) return true;
                    if (panelData && panelData.id === key) return true;
                    return false;
                }).first();
                if ($match.length) return $match;
            }
            if (typeof entry.itemIndex === 'number') {
                return $shelf.find('.shelf-item').eq(entry.itemIndex);
            }
            return $();
        }

        function focusShelfItem(entry) {
            if (!entry || !entry.shelfId) return;
            var $shelf = $('#' + entry.shelfId);
            if (!$shelf.length) return;
            bringPanelToFront($shelf);
            var $item = findShelfItem($shelf, entry);
            if ($item.length) {
                flashSearchHit($item);
            } else {
                flashSearchHit($shelf);
            }
        }

        var entries = collectBoardSearchEntries();
        var $input = overlay.find('#boardSearchInput');
        var $list = overlay.find('.boards-list');

        function renderResults(query) {
            var q = (query || '').toLowerCase().trim();
            $list.empty();
            var results = entries.filter(function (entry) {
                if (!q) return true;
                return entry.searchText.indexOf(q) !== -1;
            });
            if (!results.length) {
                $list.html('<li class="boards-empty">No matches found.</li>');
                return;
            }
            results.forEach(function (entry) {
                var title = entry.title || 'Untitled';
                var meta = [entry.type, entry.location].filter(Boolean).join(' · ');
                var $item = $('<li class="boards-item board-search-item"></li>');
                $item.append('<span class="board-title">' + escapeHtmlSafe(title) + '</span>');
                $item.append('<span class="board-meta">' + escapeHtmlSafe(meta) + '</span>');
                var snippet = q ? buildSnippetHtml(entry.text || '', q, 80) : '';
                $item.append('<span class="board-snippet" style="' + (snippet ? '' : 'display:none;') + '">' + snippet + '</span>');
                $item.on('click', function (e) {
                    e.preventDefault();
                    e.stopPropagation();
                    closeOverlay();
                    if (entry.kind === 'shelf-item') {
                        focusShelfItem(entry);
                    } else {
                        focusPanel(entry.panelId);
                    }
                });
                $list.append($item);
            });
        }

        $input.on('input', function () {
            renderResults($(this).val());
        });
        $input.on('keydown', function (e) {
            if (e.key === 'Escape') {
                e.preventDefault();
                closeOverlay();
            }
        });

        renderResults('');
        setTimeout(function () { $input.trigger('focus'); }, 0);
    }

    async function fetchTemplateList(includeData) {
        if (!authUser) return [];
        var url = TEMPLATE_API_URL + (includeData ? '&include=data' : '');
        try {
            var res = await authFetch(url);
            if (!res.ok) return [];
            var data = await res.json();
            return (data && data.templates) || [];
        } catch (e) {
            return [];
        }
    }

    function cloneTemplateData(template) {
        if (!template) return null;
        try {
            return JSON.parse(JSON.stringify(template));
        } catch (e) {
            return null;
        }
    }

    async function savePanelTemplate(panelId) {
        if (!authUser) {
            showAuthScreen('Log in to save templates.');
            return;
        }
        var $panel = panelId ? $('#' + panelId) : $();
        if (!$panel.length) return;
        if ($panel.hasClass('shelf-panel')) {
            alert('Shelf panels cannot be saved as templates.');
            return;
        }
        if (typeof window.serializePanel !== 'function') {
            alert('Templates are not available yet.');
            return;
        }
        var panelData = window.serializePanel($panel);
        if (!panelData) return;
        var template = cloneTemplateData(panelData);
        if (!template) return;
        delete template.id;
        delete template.layoutDesktop;
        delete template.location;
        delete template.zIndex;

        var defaultName = getPanelTitle($panel);
        var name = prompt('Template name', defaultName);
        if (!name) return;
        name = name.trim();
        if (!name) return;
        try {
            var res = await authFetch(TEMPLATE_API_URL, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ name: name, template: template })
            });
            if (!res.ok) {
                var errText = '';
                try { errText = await res.text(); } catch (e) { }
                throw new Error(errText || 'Unable to save template');
            }
            alert('Template saved.');
        } catch (err) {
            console.error('Template save failed', err);
            alert('Unable to save template: ' + (err && err.message ? err.message : err));
        }
    }
    window.savePanelTemplate = savePanelTemplate;

    async function deleteTemplate(templateId, name) {
        if (!authUser) {
            showAuthScreen('Log in to manage templates.');
            return false;
        }
        if (!templateId) return false;
        var label = name ? '"' + name + '"' : 'this template';
        if (!confirm('Delete ' + label + '? This cannot be undone.')) return false;
        try {
            var res = await authFetch(TEMPLATE_API_URL + '&id=' + encodeURIComponent(templateId), {
                method: 'DELETE'
            });
            if (!res.ok) {
                var errText = '';
                try { errText = await res.text(); } catch (e) { }
                throw new Error(errText || 'Unable to delete template');
            }
            return true;
        } catch (err) {
            console.error('Template delete failed', err);
            alert('Unable to delete template: ' + (err && err.message ? err.message : err));
            return false;
        }
    }

    function applyTemplateToBoard(template, position) {
        if (isReadOnly) return;
        var item = cloneTemplateData(template);
        if (!item || !item.type) return;
        if (item.type === 'shelf') {
            alert('Shelf templates are not supported.');
            return;
        }
        delete item.id;
        delete item.layoutDesktop;
        delete item.location;
        delete item.zIndex;
        var size = item.size || {};
        var fallbackSize = {
            width: size.width || panel_width || 600,
            height: size.height || panel_height || 400
        };
        if (!item.size) item.size = fallbackSize;
        var pos = choosePanelPosition(position, fallbackSize);
        item.location = { left: pos.x, top: pos.y };
        if (typeof window.createPanelFromItem === 'function') {
            window.createPanelFromItem(item, {
                forceNewId: true,
                position: { left: pos.x, top: pos.y },
                size: item.size
            });
        }
        if (typeof window.noteUserInteraction === 'function') window.noteUserInteraction();
        if (typeof window.requestImmediateSave === 'function') {
            window.requestImmediateSave();
        } else if (typeof window.scheduleAutosave === 'function') {
            window.scheduleAutosave();
        }
    }

    async function openTemplatesOverlay(position) {
        if (isReadOnly) return;
        $('.templates-overlay').remove();
        var $backdrop = showOverlayBackdrop();
        var overlay = $('<div class="boards-overlay templates-overlay"><div class="boards-header"><span>Templates</span><div class="boards-actions"><button id="close-templates" class="overlay-button" style="margin:0;">Close</button></div></div><ul class="boards-list"></ul></div>');
        $('body').append(overlay);
        overlay.data('panelPos', position || {});

        function closeOverlay() {
            overlay.remove();
            if ($backdrop && $backdrop.length) $backdrop.remove();
        }

        overlay.on('click', '#close-templates', function () { closeOverlay(); });

        if (!authUser) {
            overlay.find('.boards-list').replaceWith('<div class="boards-empty">Log in to see your templates.<br><button class="overlay-button" id="boards-login-btn">Login</button></div>');
            return;
        }
        function renderTemplates(templates) {
            var $list = overlay.find('.boards-list');
            $list.empty();
            if (!templates.length) {
                $list.replaceWith('<div class="boards-empty">No templates yet.</div>');
                return;
            }
            templates.forEach(function (t) {
                var name = t.name || '(Untitled)';
                var typeLabel = t.type ? (t.type.charAt(0).toUpperCase() + t.type.slice(1)) : 'Panel';
                var $item = $('<li class="boards-item template-item"></li>');
                $item.append('<div class="template-row"><span class="board-title">' + escapeHtmlSafe(name) + '</span><button type="button" class="template-action template-danger" data-action="delete">Delete</button></div>');
                $item.append('<span class="board-meta">' + escapeHtmlSafe(typeLabel) + '</span>');
                $item.data('template', t.template || null);
                $item.data('templateId', t.id || '');
                $item.data('templateName', name);
                $item.on('click', function (e) {
                    if ($(e.target).closest('.template-action').length) return;
                    e.preventDefault();
                    e.stopPropagation();
                    var panelPos = overlay.data('panelPos') || {};
                    var template = $(this).data('template');
                    closeOverlay();
                    applyTemplateToBoard(template, panelPos);
                });
                $list.append($item);
            });
        }

        overlay.on('click', '.template-action', async function (e) {
            e.preventDefault();
            e.stopPropagation();
            var $item = $(this).closest('.template-item');
            var action = $(this).data('action');
            var templateId = $item.data('templateId') || '';
            var currentName = $item.data('templateName') || '';
            if (action === 'delete') {
                var deleted = await deleteTemplate(templateId, currentName);
                if (deleted) {
                    $item.remove();
                    if (!overlay.find('.template-item').length) {
                        overlay.find('.boards-list').replaceWith('<div class="boards-empty">No templates yet.</div>');
                    }
                }
            }
        });

        var templates = await fetchTemplateList(true);
        renderTemplates(templates);
    }
    window.openTemplatesOverlay = openTemplatesOverlay;

    async function openArchiveOverlay() {
        $('.archive-overlay').remove();
        var $backdrop = showOverlayBackdrop();
        var overlay = $('<div class="boards-overlay archive-overlay"><div class="boards-header"><span>Archive</span><div class="boards-actions"><button id="close-archive" class="overlay-button" style="margin:0;">Close</button></div></div><div class="boards-search"><input type="text" id="archiveSearchInput" placeholder="Search archive..."></div><ul class="boards-list"></ul></div>');
        $('body').append(overlay);

        function closeOverlay() {
            overlay.remove();
            if ($backdrop && $backdrop.length) $backdrop.remove();
        }

        overlay.on('click', '#close-archive', function () { closeOverlay(); });

        function escapeRegExp(value) {
            return String(value || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        }

        function buildSnippetHtml(text, query, maxLen) {
            if (!text || !query) return '';
            var source = text.toString();
            var lower = source.toLowerCase();
            var idx = lower.indexOf(query);
            if (idx === -1) return '';
            var sliceLen = maxLen || 70;
            var start = Math.max(0, idx - Math.floor(sliceLen * 0.45));
            var end = Math.min(source.length, idx + query.length + Math.floor(sliceLen * 0.55));
            var snippet = source.slice(start, end).trim();
            if (!snippet) return '';
            var prefix = start > 0 ? '...' : '';
            var suffix = end < source.length ? '...' : '';
            var regex = new RegExp(escapeRegExp(query), 'ig');
            var result = '';
            var lastIndex = 0;
            var match;
            while ((match = regex.exec(snippet)) !== null) {
                result += escapeHtmlSafe(snippet.slice(lastIndex, match.index));
                result += '<strong>' + escapeHtmlSafe(match[0]) + '</strong>';
                lastIndex = match.index + match[0].length;
                if (regex.lastIndex === match.index) {
                    regex.lastIndex++;
                }
            }
            result += escapeHtmlSafe(snippet.slice(lastIndex));
            return prefix + result + suffix;
        }

        try {
            if (!authUser) {
                overlay.find('.boards-list').replaceWith('<div class="boards-empty">Log in to view your archive.<br><button class="overlay-button" id="boards-login-btn">Login</button></div>');
                return;
            }
            var response = await authFetch(ARCHIVE_API_URL + '&list=1&include=content');
            if (!response.ok) {
                var errText = '';
                try { errText = await response.text(); } catch (e) { }
                throw new Error('Archive list failed with status ' + response.status + (errText ? ' - ' + errText : ''));
            }
            var data = null;
            try {
                data = await response.json();
            } catch (e) {
                throw new Error('Invalid response JSON');
            }
            var archives = (data && data.archives) || [];
            var $list = overlay.find('.boards-list');
            if (!archives.length) {
                $list.replaceWith('<div class="boards-empty">No archived panels yet.</div>');
                return;
            }

            overlay.find('#archiveSearchInput').on('input', function () {
                var query = ($(this).val() || '').toLowerCase().trim();
                $list.find('.archive-item').each(function () {
                    var $item = $(this);
                    var searchText = ($item.data('searchText') || '').toString();
                    var contentText = ($item.data('contentText') || '').toString();
                    var $snippet = $item.find('.board-snippet');
                    var $meta = $item.find('.board-meta');
                    if (!query) {
                        $item.show();
                        $snippet.hide();
                        $meta.show();
                        return;
                    }
                    if (searchText.indexOf(query) === -1) {
                        $item.hide();
                        return;
                    }
                    $item.show();
                    $meta.hide();
                    var snippet = buildSnippetHtml(contentText, query, 70);
                    if (snippet) {
                        $snippet.html(snippet).show();
                    } else {
                        $snippet.html('').hide();
                    }
                });
            });

            archives.forEach(function (entry) {
                var title = entry.panel_title || 'Untitled panel';
                var typeLabel = entry.panel_type ? (entry.panel_type.charAt(0).toUpperCase() + entry.panel_type.slice(1)) : 'Panel';
                var boardLabel = entry.board_title ? ('From: ' + entry.board_title) : '';
                var archivedLabel = '';
                if (entry.archived_at) {
                    var d = new Date(entry.archived_at);
                    if (!isNaN(d.getTime())) {
                        archivedLabel = 'Archived: ' + d.toLocaleDateString();
                    }
                }
                var metaLabel = [archivedLabel, boardLabel, typeLabel].filter(Boolean).join(' - ');
                var contentText = (entry.content || '').toString();
                var searchText = (title + ' ' + typeLabel + ' ' + boardLabel + ' ' + contentText).toLowerCase();
                var $item = $('<li class="boards-item archive-item"></li>');
                var row = '<div class="archive-row">' +
                    '<span class="board-title">' + escapeHtmlSafe(title) + '</span>' +
                    '<div class="archive-actions">' +
                    '<button type="button" class="archive-action" data-action="restore" data-archive-id="' + escapeAttrSafe(entry.id || '') + '">Restore</button>' +
                    '<button type="button" class="archive-action archive-danger" data-action="delete" data-archive-id="' + escapeAttrSafe(entry.id || '') + '">Delete</button>' +
                    '</div>' +
                    '</div>';
                $item.append(row);
                $item.append('<span class="board-meta">' + escapeHtmlSafe(metaLabel) + '</span>');
                $item.append('<span class="board-snippet" style="display:none;"></span>');
                $item.data('searchText', searchText);
                $item.data('contentText', contentText);
                $item.data('archiveId', entry.id || '');
                $list.append($item);
            });

            overlay.on('click', '.archive-action', async function (e) {
                e.preventDefault();
                e.stopPropagation();
                if (isReadOnly) return;
                var $btn = $(this);
                var action = ($btn.data('action') || $btn.attr('data-action') || 'restore').toString();
                var archiveId = $btn.data('archiveId') || $btn.attr('data-archive-id') || '';
                if (!archiveId) return;
                if (action === 'restore' && !window.boardID) {
                    alert('Save the board first to restore panels.');
                    return;
                }
                if (action === 'delete') {
                    if (!confirm('Delete this archived panel?')) return;
                }
                var originalText = $btn.text();
                $btn.prop('disabled', true).text(action === 'delete' ? 'Deleting...' : 'Restoring...');
                try {
                    if (action === 'delete') {
                        var deleteRes = await authFetch(ARCHIVE_API_URL, {
                            method: 'POST',
                            headers: { 'Content-Type': 'application/json' },
                            body: JSON.stringify({ delete: true, archiveId: archiveId })
                        });
                        var deletePayload = null;
                        try { deletePayload = await deleteRes.json(); } catch (err) { deletePayload = null; }
                        if (!deleteRes.ok) {
                            throw new Error((deletePayload && deletePayload.error) ? deletePayload.error : 'Delete failed');
                        }
                        $btn.closest('.archive-item').remove();
                        if (!$list.find('.archive-item').length) {
                            $list.replaceWith('<div class="boards-empty">No archived panels yet.</div>');
                        }
                        return;
                    }

                    var res = await authFetch(ARCHIVE_API_URL, {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({ restore: true, archiveId: archiveId, boardId: window.boardID })
                    });
                    var payload = null;
                    try { payload = await res.json(); } catch (err) { payload = null; }
                    if (!res.ok) {
                        throw new Error((payload && payload.error) ? payload.error : 'Restore failed');
                    }
                    var panel = payload && payload.panel ? payload.panel : null;
                    if (!panel || !panel.type) {
                        throw new Error('Invalid panel data');
                    }
                    if (panel.type === 'shelf') {
                        throw new Error('Shelf panels cannot be restored here');
                    }
                    var hasLayout = !!(panel.layoutDesktop || panel.location);
                    var restoreOptions = { forceNewId: true };
                    var nextZ = (window.App && window.App.highestZIndex) ? (window.App.highestZIndex + 1) : 101;
                    if (window.App) window.App.highestZIndex = nextZ;
                    restoreOptions.zIndex = nextZ;
                    if (!hasLayout) {
                        var size = panel.size || {};
                        var fallbackSize = {
                            width: size.width || panel_width || 600,
                            height: size.height || panel_height || 400
                        };
                        var pos = choosePanelPosition(null, fallbackSize);
                        restoreOptions.position = { left: pos.x, top: pos.y };
                        restoreOptions.size = fallbackSize;
                    }
                    if (typeof window.createPanelFromItem === 'function') {
                        window.createPanelFromItem(panel, restoreOptions);
                    }
                    if (typeof window.noteUserInteraction === 'function') window.noteUserInteraction();
                    if (typeof window.requestImmediateSave === 'function') {
                        window.requestImmediateSave();
                    } else if (typeof window.scheduleAutosave === 'function') {
                        window.scheduleAutosave();
                    }
                    if (mobileState.active) {
                        renderMobilePanelList();
                        attachMobileItemMenus();
                    }
                    closeOverlay();
                } catch (err) {
                    var label = action === 'delete' ? 'delete archived panel' : 'restore panel';
                    alert('Unable to ' + label + ': ' + (err && err.message ? err.message : err));
                } finally {
                    $btn.prop('disabled', false).text(originalText);
                }
            });
        } catch (err) {
            console.error('Unable to fetch archive list', err);
            overlay.find('.boards-list').replaceWith('<div class="boards-empty">Failed to load archive: ' + err.message + '</div>');
        }
    }
    window.openArchiveOverlay = openArchiveOverlay;

    $(document).off('click.list-boards').on('click.list-boards', '#listBoards', function (e) {
        e.preventDefault();
        openBoardsOverlay();
    });

    $(document).off('click.open-archive').on('click.open-archive', '#openArchive', function (e) {
        e.preventDefault();
        openArchiveOverlay();
    });

    $(document).off('click.search-board').on('click.search-board', '#searchBoard', function (e) {
        e.preventDefault();
        openBoardSearchOverlay();
    });

    function isTextInputTarget(target) {
        var $target = $(target);
        if ($target.is('input, textarea, select, [contenteditable="true"]')) return true;
        if ($target.closest('.ql-editor').length) return true;
        return false;
    }

    $(document).off('keydown.board-search').on('keydown.board-search', function (e) {
        if (!(e.ctrlKey || e.metaKey)) return;
        if (String(e.key || '').toLowerCase() !== 'k') return;
        if (isTextInputTarget(e.target)) return;
        e.preventDefault();
        openBoardSearchOverlay();
    });

    function debounce(fn, wait) {
        var t;
        return function () {
            var ctx = this;
            var args = arguments;
            clearTimeout(t);
            t = setTimeout(function () {
                fn.apply(ctx, args);
            }, wait);
        };
    }

    function ensureMobileShell() {
        if ($('#mobile-shell').length) return;
        $('body').append($('#mobile-shell'));
    }

    function isStandaloneApp() {
        return (window.matchMedia && window.matchMedia('(display-mode: standalone)').matches) || window.navigator.standalone;
    }

    function isMobileViewport() {
        return isStandaloneApp() || window.innerWidth <= mobileBreakpoint;
    }

    function getPanelTitle($panel) {
        var $title = $panel.find('.panel-title').first();
        if (!$title.length) return 'Panel';
        var titleText = $title.is('input, textarea') ? $title.val() : $title.text();
        titleText = (titleText || '').trim();
        return titleText || 'Panel';
    }

    function disablePanelInteractions() {
        $('.panel').each(function () {
            var $p = $(this);
            if ($p.data('ui-draggable')) $p.draggable('disable');
            if ($p.data('ui-resizable')) $p.resizable('disable');
        });
    }

    function enablePanelInteractions() {
        $('.panel').each(function () {
            var $p = $(this);
            if ($p.data('ui-draggable')) $p.draggable('enable');
            if ($p.data('ui-resizable')) $p.resizable('enable');
        });
    }

    function toggleListInteractions(enabled) {
        var action = enabled ? 'enable' : 'disable';
        $('.todo-list, .process-list, .qa-list, .link-list, .shelf-list, .subtasks').each(function () {
            var $list = $(this);
            if ($list.data('ui-sortable')) {
                $list.sortable(action);
            }
        });
        $('.shelf-panel, #canvas').each(function () {
            var $el = $(this);
            if ($el.data('ui-droppable')) {
                $el.droppable(action);
            }
        });
    }

    function renderMobilePanelList() {
        if (!mobileState.active) return;
        var titleText = ($('#canvasTitle').text() || '').trim();
        if (!titleText) {
            titleText = ($('.title-input').val() || '').trim();
        }
        if (!titleText && window.App && window.App.boardTitle) {
            titleText = window.App.boardTitle;
        }
        if (!titleText) titleText = 'Board';
        $('#mobile-board-title').text(titleText);
        var $list = $('#mobile-panel-list');
        if (!$list.length) return;
        $list.empty();
        updateMobileHeaderButtons();

        function getPanelBg($panel) {
            var panelBg = $panel.data('panel-bg');
            if (panelBg) return panelBg;
            return $('body').attr('data-background-color') || $('body').css('background-color') || '#303030';
        }

        $('.panel').each(function () {
            var $panel = $(this);
            var id = $panel.attr('id');
            if (!id) return;
            var title = getPanelTitle($panel);
            var type = 'Panel';
            if ($panel.hasClass('note')) type = 'Note';
            else if ($panel.hasClass('checklist')) type = 'Checklist';
            else if ($panel.hasClass('process-panel')) type = 'Process';
            else if ($panel.hasClass('qa-panel')) type = 'Q&A';
            else if ($panel.hasClass('table-panel')) type = 'Table';
            else if ($panel.hasClass('links-panel')) type = 'Links';
            else if ($panel.hasClass('image-panel')) type = 'Image';
            else if ($panel.hasClass('list-panel')) type = 'List';
            else if ($panel.hasClass('shelf-panel')) type = 'Shelf';

            var $item = $('<div class="mobile-panel-item" role="listitem"></div>');
            var $button = $('<button type="button" class="mobile-panel-button"></button>');
            var $menuBtn = $('<button type="button" class="mobile-panel-menu" aria-label="Panel menu">⋮</button>');
            var $header = $('<div class="mobile-panel-header"></div>');
            if (id) {
                $button.attr('data-panel-id', id);
                $menuBtn.attr('data-panel-id', id);
            }
            $button.append($('<div class="mobile-panel-name"></div>').text(title));
            $button.append($('<div class="mobile-panel-type"></div>').text(type));
            $header.append($button).append($menuBtn);

            if ($panel.hasClass('shelf-panel')) {
                $item.addClass('mobile-shelf');
                var $shelfItems = $('<div class="mobile-shelf-items"></div>');
                var shelfCount = 0;
                $panel.find('.shelf-item').each(function () {
                    var txt = (window.Shelf && typeof window.Shelf.getItemTitle === 'function')
                        ? window.Shelf.getItemTitle($(this))
                        : $(this).text().trim();
                    if (!txt) txt = 'Note';
                    var $entry = $('<div class="mobile-shelf-item"></div>').text(txt);
                    // Mirror panel background color; fall back to board background
                    var bg = getPanelBg($panel);
                    if (bg) $entry.css('background-color', bg);
                    var noteData = $(this).data('note');
                    if (noteData) $entry.data('note', noteData);
                    var processData = $(this).data('process');
                    if (processData) $entry.data('process', processData);
                    var panelData = $(this).data('panel');
                    if (panelData) $entry.data('panel', panelData);
                    $shelfItems.append($entry);
                    shelfCount++;
                });
                if (shelfCount === 0) {
                    $shelfItems.append('<div class="mobile-shelf-empty">No notes in shelf</div>');
                }
                $button.on('click', function () {
                    if ($button.data('suppressNextClick')) {
                        $button.removeData('suppressNextClick');
                        return;
                    }
                    $item.toggleClass('shelf-open');
                });
                $item.append($header).append($shelfItems);
            } else {
                $button.addClass('mobile-open-panel');
                $item.append($header);
            }
            $list.append($item);
        });

        if (!$list.children().length) {
            $list.append('<div class="mobile-empty">No panels yet. Add one below.</div>');
        }
    }

    function onPanelDeleted(panelId) {
        if (!mobileState.active) return;
        if (mobileState.currentPanelId && panelId && mobileState.currentPanelId === panelId) {
            closeMobilePanel();
        }
        renderMobilePanelList();
    }
    window.handlePanelDeleted = onPanelDeleted;

    async function archivePanelById(panelId) {
        if (isReadOnly) return;
        if (!panelId) return;
        var $panel = $('#' + panelId);
        if (!$panel.length) return;
        if ($panel.hasClass('shelf-panel')) {
            alert('Shelf panels cannot be archived.');
            return;
        }
        if (!authUser) {
            showAuthScreen('Log in to archive panels.');
            return;
        }
        if (typeof window.serializePanel !== 'function') {
            alert('Archive is not available yet.');
            return;
        }
        var panelData = window.serializePanel($panel);
        if (!panelData) return;
        var boardTitle = ($('#canvasTitle').text() || '').trim();
        try {
            var res = await authFetch(ARCHIVE_API_URL, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    boardId: window.boardID || '',
                    boardTitle: boardTitle,
                    panelData: panelData
                })
            });
            var data = null;
            try { data = await res.json(); } catch (e) { data = null; }
            if (!res.ok) {
                throw new Error((data && data.error) ? data.error : 'Archive failed');
            }
            if (window.Locks && typeof window.Locks.release === 'function') {
                window.Locks.release(panelId);
            }
            if (mobileState.currentPanelId === panelId) {
                closeMobilePanel();
            }
            $panel.remove();
            if (typeof window.handlePanelDeleted === 'function') {
                window.handlePanelDeleted(panelId);
            }
            if (typeof window.noteUserInteraction === 'function') {
                window.noteUserInteraction();
            }
            if (typeof window.requestImmediateSave === 'function') {
                window.requestImmediateSave();
            } else if (typeof window.scheduleAutosave === 'function') {
                window.scheduleAutosave();
            }
        } catch (err) {
            alert('Unable to archive panel: ' + (err && err.message ? err.message : err));
        }
    }
    window.archivePanelById = archivePanelById;

    function deletePanelById(panelId) {
        if (isReadOnly) return;
        if (!panelId) return;
        var $panel = $('#' + panelId);
        if (!$panel.length) return;
        if (mobileState.currentPanelId === panelId) {
            closeMobilePanel();
        }
        $panel.remove();
        if (typeof window.handlePanelDeleted === 'function') {
            window.handlePanelDeleted(panelId);
        }
        if (typeof window.requestImmediateSave === 'function') {
            window.requestImmediateSave();
        } else if (typeof window.scheduleAutosave === 'function') {
            window.scheduleAutosave();
        }
    }
    window.deletePanelById = deletePanelById;

    function closeMobilePanel() {
        if (!mobileState.currentPanelId) return;
        var $panel = $('#' + mobileState.currentPanelId);
        var restore = $panel.data('mobileRestore');
        if (restore && restore.placeholder && restore.placeholder.length) {
            $panel.insertBefore(restore.placeholder);
            restore.placeholder.remove();
        }
        if (restore && restore.style) {
            $panel.css(restore.style);
        }
        $panel.removeClass('mobile-fullscreen-panel');
        $panel.removeData('mobileRestore');
        mobileState.currentPanelId = null;
        $('#mobile-panel-view').hide();
        $('#mobile-panel-stage').empty();
        $('#mobile-list-view').show();
        renderMobilePanelList();
    }

    function openMobilePanel(panelId) {
        var $panel = $('#' + panelId);
        if (!$panel.length) return;
        closeMobilePanel();
        var placeholder = $('<div class="mobile-panel-placeholder" aria-hidden="true"></div>');
        placeholder.insertBefore($panel);
        var currentStyle = {
            position: $panel.css('position'),
            left: $panel.css('left'),
            top: $panel.css('top'),
            width: $panel.css('width'),
            height: $panel.css('height')
        };
        $panel.data('mobileRestore', { placeholder: placeholder, style: currentStyle });
        $('#mobile-panel-stage').append($panel);
        $panel.addClass('mobile-fullscreen-panel');
        // Keep panel background consistent with desktop setting or board color
        var panelBg = $panel.data('panel-bg') || $('body').attr('data-background-color') || $('body').css('background-color');
        if (panelBg) {
            $panel.css('background-color', panelBg);
        }
        $panel.css({ position: 'relative', left: '', top: '', width: '100%', height: 'auto' });
        $('#mobile-panel-title').text(getPanelTitle($panel));
        $('#mobile-list-view').hide();
        $('#mobile-panel-view').show();
        attachMobileItemMenus();
        mobileState.currentPanelId = panelId;
    }

    function enterMobileMode() {
        if (mobileState.active) return;
        ensureMobileShell();
        mobileState.active = true;
        $('body').addClass('mobile-ui');
        $('#mobile-shell').removeAttr('hidden');
        $('#mobile-panel-view').hide();
        $('#mobile-list-view').show();
        disablePanelInteractions();
        renderMobilePanelList();
        attachMobileItemMenus();
        updateMobileHeaderButtons();
        if (typeof window.getCurrentSettings === 'function' && typeof window.applyBoardBackground === 'function') {
            try { window.applyBoardBackground(window.getCurrentSettings()); } catch (e) { }
        }
    }

    function exitMobileMode() {
        if (!mobileState.active) return;
        closeMobilePanel();
        enablePanelInteractions();
        $('body').removeClass('mobile-ui');
        $('#mobile-shell').attr('hidden', 'hidden');
        $('#mobile-add-menu').attr('hidden', 'hidden');
        mobileState.active = false;
        if (typeof window.getCurrentSettings === 'function' && typeof window.applyBoardBackground === 'function') {
            try { window.applyBoardBackground(window.getCurrentSettings()); } catch (e) { }
        }
    }

    function updateMobileMode() {
        var shouldMobile = isMobileViewport();
        if ($('body').hasClass('auth-active')) {
            exitMobileMode();
            return;
        }
        if (shouldMobile && !mobileState.active) {
            enterMobileMode();
        } else if (!shouldMobile && mobileState.active) {
            exitMobileMode();
        } else if (shouldMobile && mobileState.active) {
            renderMobilePanelList();
        }
    }

    // Long-press to delete panels in mobile list view; short tap opens
    $(document).on('touchstart mousedown', '.mobile-panel-button', function () {
        if (!mobileState.active) return;
        var $btn = $(this);
        var pid = $btn.data('panel-id');
        if (!pid) return;
        var timer = setTimeout(function () {
            $btn.data('suppressNextClick', true);
            openMobilePanelActionSheet(pid);
        }, 650);
        $btn.data('pressTimer', timer);
    });
    $(document).on('touchend touchcancel mouseup mouseleave', '.mobile-panel-button', function () {
        var $btn = $(this);
        var t = $btn.data('pressTimer');
        if (t) {
            clearTimeout(t);
            $btn.removeData('pressTimer');
        }
    });

    $(document).on('click', '#mobile-panel-list .mobile-open-panel', function (e) {
        var $btn = $(this);
        if ($btn.data('suppressNextClick')) {
            $btn.removeData('suppressNextClick');
            e.preventDefault();
            e.stopPropagation();
            return;
        }
        var id = $btn.data('panel-id');
        openMobilePanel(id);
    });

    $(document).on('click', '.mobile-panel-menu', function (e) {
        e.preventDefault();
        e.stopPropagation();
        var pid = $(this).data('panel-id');
        if (!pid) return;
        openMobilePanelActionSheet(pid);
    });

    // Allow editing the board title from the mobile header
    $(document).on('click', '#mobile-board-title', function () {
        if (isReadOnly) return;
        if (!mobileState.active) return;
        var current = $('#canvasTitle').text() || '';
        var next = prompt('Board title', current);
        if (next === null) return;
        if (typeof applyBoardTitleChange === 'function') {
            applyBoardTitleChange(next);
        }
    });

    $(document).on('click', '#mobile-back', function () {
        closeMobilePanel();
    });

    function openMobileAddOverlay() {
        $('.mobile-add-overlay').remove();
        var $overlay = $('<div class="mobile-add-overlay"><div class="mobile-add-card"><div class="mobile-add-title">Add panel</div><div class="mobile-add-options"></div><button type="button" class="mobile-add-close">Cancel</button></div></div>');
        var $opts = $overlay.find('.mobile-add-options');
        [
            { type: 'note', label: 'Note' },
            { type: 'checklist', label: 'Checklist' },
            { type: 'process', label: 'Process' },
            { type: 'qna', label: 'Q&A' },
            { type: 'table', label: 'Table' },
            { type: 'image', label: 'Image' },
            { type: 'links', label: 'Links' },
            { type: 'list', label: 'List' },
            { type: 'shelf', label: 'Shelf' }
        ].forEach(function (btn) {
            var $b = $('<button type="button"></button>').text(btn.label).attr('data-panel-type', btn.type);
            $opts.append($b);
        });
        $('body').append($overlay);
    }

    $(document).on('click', '#mobile-add-panel', function () {
        if (isReadOnly) return;
        openMobileAddOverlay();
    });

    $(document).on('click', '.mobile-add-overlay .mobile-add-close', function () {
        $('.mobile-add-overlay').remove();
    });

    $(document).on('click', '.mobile-add-overlay', function (e) {
        if (e.target === this) $('.mobile-add-overlay').remove();
    });

    $(document).on('click', '.mobile-add-overlay [data-panel-type]', function () {
        if (isReadOnly) return;
        var type = ($(this).data('panel-type') || '').toString();
        var map = {
            note: window.createNotePanel,
            checklist: window.createChecklistPanel,
            process: window.createProcessPanel,
            qna: window.createQnaPanel,
            table: window.createTablePanel,
            image: window.createImagePanel,
            links: window.createLinksPanel,
            list: window.createListPanel,
            shelf: window.createShelfPanel
        };
        var creator = map[type] || window.createNotePanel;
        if (typeof creator === 'function') creator();
        $('.mobile-add-overlay').remove();
        renderMobilePanelList();
        attachMobileItemMenus();
    });

    $(document).on('click', '#mobile-switch-board', function () {
        if (typeof openBoardsOverlay === 'function') {
            openBoardsOverlay();
        }
    });

    $(document).on('click', '#mobile-archive-btn', function (e) {
        if (typeof openArchiveOverlay === 'function') {
            e.preventDefault();
            e.stopPropagation();
            openArchiveOverlay();
        }
    });

    $(document).on('click', '.mobile-shelf-item', function () {
        if (isReadOnly) return;
        var noteData = $(this).data('note');
        var processData = $(this).data('process');
        var panelData = $(this).data('panel');
        if (!noteData && !processData && !panelData) return;
        var $source = null;
        if (noteData && noteData.id) {
            $source = $('.shelf-item').filter(function () {
                var data = $(this).data('note') || {};
                return data.id === noteData.id;
            }).first();
            var shelfId = $source.closest('.shelf-panel').attr('id') || '';
            if (shelfId && !noteData.lastShelfId) noteData.lastShelfId = shelfId;
            var posNote = getShelfSpawnPosition($source);
            createNoteFromData(noteData, posNote);
            if ($source && $source.length) {
                $source.remove();
            } else {
                $(this).remove();
            }
        } else if (processData && processData.id) {
            $source = $('.shelf-item').filter(function () {
                var data = $(this).data('process') || {};
                return data.id === processData.id;
            }).first();
            var processShelfId = $source.closest('.shelf-panel').attr('id') || '';
            if (processShelfId && !processData.lastShelfId) processData.lastShelfId = processShelfId;
            var pos = getShelfSpawnPosition($source);
            createProcessFromData(processData, pos);
            if ($source && $source.length) {
                $source.remove();
            } else {
                $(this).remove();
            }
        } else if (panelData && panelData.id) {
            $source = $('.shelf-item').filter(function () {
                var data = $(this).data('panel') || {};
                return data.id === panelData.id;
            }).first();
            var panelShelfId = $source.closest('.shelf-panel').attr('id') || '';
            if (panelShelfId && !panelData.lastShelfId) panelData.lastShelfId = panelShelfId;
            var spawnPos = getShelfSpawnPosition($source);
            restorePanelFromShelf(panelData, spawnPos);
            if ($source && $source.length) {
                $source.remove();
            } else {
                $(this).remove();
            }
        }
        if (noteData || processData || panelData) {
            if (mobileState && mobileState.active) {
                renderMobilePanelList();
            }
            if (typeof window.requestImmediateSave === 'function') {
                window.requestImmediateSave();
            } else if (typeof window.scheduleAutosave === 'function') {
                window.scheduleAutosave();
            }
        }
    });

    $(document).on('click', '#mobile-login-btn', function () {
        showAuthScreen('Log in to view boards.');
    });

    $(document).on('click', '#boards-login-btn', function () {
        $('.boards-overlay').remove();
        $('.overlay-backdrop').remove();
        showAuthScreen('Log in to view boards.');
    });

    $(document).on('click', '.content-unlock-btn', function (e) {
        e.preventDefault();
        e.stopPropagation();
        var $panel = $(this).closest('.panel');
        if ($panel.length) {
            requestPanelContentUnlock($panel);
        }
    });

    // Keep mobile header title in sync when board title changes inline
    $(document).on('input blur', '#canvasTitle', function () {
        if (mobileState.active) renderMobilePanelList();
        if (typeof scheduleAutosave === 'function') {
            scheduleAutosave();
        }
    });

    // Refresh mobile list titles when a panel title changes in mobile mode
    $(document).on('input blur', '.panel-title', function () {
        if (mobileState.active) renderMobilePanelList();
    });

    $(document).on('contextmenu.mobile-ui', function (e) {
        if (!mobileState.active) return;
        var $target = $(e.target);
        var allow = $target.closest('.todo-content, .list-panel .todo-item, .process-item, .qa-question, .panel').length > 0;
        if (!allow) {
            e.preventDefault();
        }
    });

    function openMobilePanelActionSheet(panelId) {
        if (isReadOnly) return;
        var $panel = $('#' + panelId);
        if (!$panel.length) return;
        $('.mobile-actions-overlay').remove();
        var shelves = $('.shelf-panel').filter(function () { return this.id !== panelId; });
        var panelTitle = getPanelTitle($panel);
        var isShelf = $panel.hasClass('shelf-panel');
        var isContentLocked = !!$panel.data('content-locked');
        var actionsHtml = '<div class="mobile-actions-group">' +
            '<button type="button" class="mobile-action-btn" data-action="open">Open</button>';
        if (!isContentLocked) {
            actionsHtml += '<button type="button" class="mobile-action-btn" data-action="toggle-content-lock">Lock Content</button>';
        }
        if (!isShelf) {
            actionsHtml += '<button type="button" class="mobile-action-btn" data-action="archive">Archive</button>';
        }
        actionsHtml += '<button type="button" class="mobile-action-btn danger" data-action="delete">Delete</button>' +
            '</div>';
        var $overlay = $(`
            <div class="mobile-actions-overlay">
                <div class="mobile-actions-card">
                    <div class="mobile-actions-title">${escapeHtmlSafe(panelTitle)}</div>
                    ${actionsHtml}
                    <div class="mobile-actions-shelf"></div>
                    <button type="button" class="mobile-action-cancel" data-action="cancel">Cancel</button>
                </div>
            </div>
        `);

        var $shelfArea = $overlay.find('.mobile-actions-shelf');
        if ($panel.hasClass('shelf-panel')) {
            $shelfArea.append('<div class="mobile-actions-subtitle">Shelf options</div>');
            var $renameBtn = $('<button type="button" class="mobile-action-btn secondary" data-action="rename-shelf">Rename shelf</button>');
            $shelfArea.append($renameBtn);
        } else if (shelves.length) {
            $shelfArea.append('<div class="mobile-actions-subtitle">Add to shelf</div>');
            shelves.each(function () {
                var $shelf = $(this);
                var title = getPanelTitle($shelf);
                var $btn = $('<button type="button" class="mobile-action-btn secondary"></button>')
                    .text(title)
                    .data('shelf-id', $shelf.attr('id'));
                $shelfArea.append($btn);
            });
        } else {
            $shelfArea.append('<div class="mobile-actions-subtitle muted">No shelves available</div>');
        }

        $overlay.on('click', function (e) {
            if (e.target === this) $(this).remove();
        });

        $overlay.on('click', '.mobile-action-btn', function () {
            var action = $(this).data('action');
            if (action === 'open') {
                openMobilePanel(panelId);
                $overlay.remove();
                return;
            }
            if (action === 'delete') {
                var ok = confirm('Delete this panel?');
                if (ok) deletePanelById(panelId);
                $overlay.remove();
                return;
            }
            if (action === 'archive') {
                archivePanelById(panelId);
                $overlay.remove();
                return;
            }
            if (action === 'toggle-content-lock') {
                togglePanelContentLock(panelId);
                $overlay.remove();
                return;
            }
            if (action === 'rename-shelf') {
                var newName = prompt('Shelf name', getPanelTitle($panel));
                if (newName !== null) {
                    $panel.find('.panel-title').val(newName);
                    if (mobileState.active) renderMobilePanelList();
                    if (typeof window.requestImmediateSave === 'function') {
                        window.requestImmediateSave();
                    } else if (typeof window.scheduleAutosave === 'function') {
                        window.scheduleAutosave();
                    }
                }
                $overlay.remove();
                return;
            }
            var sid = $(this).data('shelf-id');
            if (sid) {
                var $shelf = $('#' + sid);
                if ($shelf.length) {
                    storePanelInShelf($panel, $shelf);
                    closeMobilePanel();
                }
                $overlay.remove();
            }
        });

        $overlay.on('click', '.mobile-action-cancel', function () {
            $overlay.remove();
        });

        $('body').append($overlay);
    }

    $(window).on('resize.mobile-ui orientationchange.mobile-ui', debounce(updateMobileMode, 200));
    updateMobileMode();

    window.applyMobilePanelEnhancements = function ($panel) {
        if (mobileState.active) {
            if ($panel.data('ui-draggable')) $panel.draggable('disable');
            if ($panel.data('ui-resizable')) $panel.resizable('disable');
            renderMobilePanelList();
        }
    };

    function autoLayoutPanels() {
        var $panels = $('.panel');
        if (!$panels.length) return;

        var grid = getGridSize(5);
        var snap = grid > 0 ? function (val) { return Math.round(val / grid) * grid; } : function (val) { return val; };

        var margin = snap(20);
        var gutter = snap(20);
        var canvasTop = snap(80);
        var viewportW = window.innerWidth || document.documentElement.clientWidth || 1920;
        var viewportH = window.innerHeight || document.documentElement.clientHeight || 1080;
        var minWidth = snap(240);
        var minHeight = snap(180);
        var maxWidth = Math.max(minWidth, viewportW - margin * 2);
        var maxHeight = Math.max(minHeight, viewportH - canvasTop - margin);
        var cursorX = margin;
        var cursorY = canvasTop;
        var rowHeight = 0;

        $panels.each(function () {
            var $panel = $(this);
            var measuredW = $panel.outerWidth();
            var measuredH = $panel.outerHeight();
            // Preserve original size when it fits; clamp only when too large
            var width = snap(Math.max(minWidth, measuredW));
            if (width > maxWidth) width = maxWidth;

            var height = snap(Math.max(minHeight, measuredH));
            if (height > maxHeight) height = maxHeight;

            // If this row is full, move to the next row
            if (cursorX + width > viewportW - margin) {
                cursorX = margin;
                cursorY += rowHeight + gutter;
                rowHeight = 0;
            }

            var left = snap(cursorX);
            var top = snap(cursorY);

            // If this panel would run off the bottom, trim height to fit where possible
            var availableHeight = (viewportH - margin) - top;
            if (availableHeight > 0 && height > availableHeight) {
                height = snap(Math.max(minHeight, availableHeight));
            }

            $panel.css({
                width: width + 'px',
                height: height + 'px',
                left: left + 'px',
                top: top + 'px'
            });

            cursorX = left + width + gutter;
            rowHeight = Math.max(rowHeight, height);
        });

        if (typeof window.requestImmediateSave === 'function') {
            window.requestImmediateSave();
        } else if (typeof window.scheduleAutosave === 'function') {
            window.scheduleAutosave();
        }
    }

    function tidyShelves() {
        if (isReadOnly) return;
        var moved = 0;
        var panels = $('.panel').not('.shelf-panel').toArray();
        panels.forEach(function (el) {
            var $panel = $(el);
            var shelfId = $panel.data('last-shelf-id') || '';
            if (!shelfId) return;
            var $shelf = $('#' + shelfId);
            if (!$shelf.length || !$shelf.hasClass('shelf-panel')) return;
            if (storePanelInShelf($panel, $shelf)) moved++;
        });
        if (moved && mobileState.active) renderMobilePanelList();
    }
    window.tidyShelves = tidyShelves;

    function tidyShelfById(shelfId) {
        if (isReadOnly) return;
        if (!shelfId) return;
        var $shelf = $('#' + shelfId);
        if (!$shelf.length || !$shelf.hasClass('shelf-panel')) return;
        var moved = 0;
        $('.panel').not('.shelf-panel').each(function () {
            var $panel = $(this);
            var lastShelfId = $panel.data('last-shelf-id') || '';
            if (lastShelfId !== shelfId) return;
            if (storePanelInShelf($panel, $shelf)) moved++;
        });
        if (moved && mobileState.active) renderMobilePanelList();
    }
    window.tidyShelfById = tidyShelfById;

    $(document).off('click.auto-layout').on('click.auto-layout', '#autoLayout', function (e) {
        e.preventDefault();
        autoLayoutPanels();
    });

    $(document).off('click.tidy-shelves').on('click.tidy-shelves', '#tidyShelves', function (e) {
        e.preventDefault();
        tidyShelves();
    });

    bootstrapAuth();

    // Mark changes for autosave on common input interactions (checkboxes, text edits)
    $(document).on('input change blur', '.todo-input, .process-input, .qa-input, .panel-title, .editable, .ql-editor, .item-line, .process-item, .process-description, .qa-question, .qa-answer, .todo-checkbox, .image-caption', function () {
        scheduleAutosave();
    });

    // Global autosave: watch for DOM changes within the canvas and debounce saves
    var canvasEl = document.getElementById('canvas');
    if (canvasEl && window.MutationObserver) {
        var observer = new MutationObserver(function (mutationsList) {
            // Ignore changes while loading
            if (isLoadingBoard) return;
            if (!hasUserInteraction) return;
            if (Date.now() < suppressMutationsUntil) return;
            // Skip context menu creation noise
            var relevant = mutationsList.some(function (m) {
                if (m.type === 'attributes' && m.attributeName === 'style') return true;
                if (m.type === 'characterData') return true;
                if (m.type === 'childList') return true;
                return false;
            });
            if (relevant) {
                markDirty();
                scheduleAutosave({ markDirty: false });
                attachMobileItemMenus();
                ensureCornerButtonsVisible();
            }
        });
        observer.observe(canvasEl, { attributes: true, childList: true, characterData: true, subtree: true });
    }

    refreshAllDueDates();

    // Settings overlay behaviour moved to `ui.js` (toggleSettingsOverlay)

    $(document).on('click', '.mobile-item-menu', function (e) {
        if (isReadOnly) return;
        e.stopPropagation();
        var $btn = $(this);
        var offset = $btn.offset();
        var $todo = $btn.closest('.todo-item');
        var $sub = $btn.closest('.subtask');
        var $qaItem = $btn.siblings('.qa-question').first();
        var $procItem = $btn.siblings('.process-item').first();
        var menuWidth = 200;
        var left = Math.min(offset.left, $(window).width() - menuWidth);
        var top = offset.top + $btn.outerHeight();
        if ($qaItem.length) {
            var qaEvent = $.Event('contextmenu', {
                pageX: left,
                pageY: top,
                target: $qaItem[0]
            });
            $qaItem.trigger(qaEvent);
        } else if ($procItem.length) {
            var event = $.Event('contextmenu', {
                pageX: left,
                pageY: top,
                target: $procItem[0]
            });
            $procItem.trigger(event);
        } else if ($sub.length) {
            // Handled separately by context-menus.js or we could handle it here
            // But context-menus.js already has a dedicated handler for .subtask .mobile-item-menu
            return;
        } else if ($todo.length) {
            openTodoContextMenu($todo, {
                top: top,
                left: left,
                height: $btn.outerHeight()
            });
        }
    });

    ensureCornerButtonsVisible();

});











