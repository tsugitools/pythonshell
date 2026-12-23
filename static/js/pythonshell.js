/**
 * PythonShell UI — file tree, Ace editor, shell wiring.
 */
(function () {
    'use strict';

    var cfg = window.PYTHONSHELL || {};
    var workspace = null;
    var shell = null;
    var runtime = null;
    var editor = null;
    var ignoreAceChange = false;
    var editorLoadedFile = null;
    var editorLoadGen = 0;
    var LARGE_FILE_BYTES = 200000;
    var busy = false;
    var awaitingInput = false;
    var inputPrompt = '';
    var programRunning = false;
    var aborting = false;
    var sawStderr = false;
    var shellFollow = true;
    var pagerWaiting = false;
    var pendingStdinPrompt = null;
    var PAGE_STORE_KEY = 'pythonshell-shell-page';
    var maximizedPane = null;
    var history = [];
    var historyIndex = 0;
    var historyDraft = '';
    var HISTORY_MAX = 200;
    var saveStatusTimer = null;
    var a11yPreview = false;
    var a11ySpeak = true;
    var a11yPreviewLog = null;
    var announceQueue = [];
    var announceTimer = null;
    var outFirstSpoken = false;
    var outExtraLines = 0;

    function $(sel) {
        return document.querySelector(sel);
    }

    function isA11yPreviewEnabled() {
        try {
            var params = new URLSearchParams(window.location.search);
            var v = params.get('a11y');
            return v === '1' || v === 'true';
        } catch (e) {
            return /(?:^\?|&)a11y=(?:1|true)(?:&|$)/i.test(window.location.search || '');
        }
    }

    function speakAnnouncement(text, assertive) {
        if (!a11yPreview || !a11ySpeak || !text) return;
        if (!window.speechSynthesis || typeof window.SpeechSynthesisUtterance === 'undefined') {
            return;
        }
        try {
            // Assertive cuts the queue; polite messages append so first-line +
            // "N more lines" + "Finished" can all be heard in ?a11y=1 mode.
            if (assertive) window.speechSynthesis.cancel();
            var utter = new SpeechSynthesisUtterance(text);
            utter.rate = 1.05;
            window.speechSynthesis.speak(utter);
        } catch (e) {
            /* speech optional */
        }
    }

    function previewAnnouncement(text, assertive) {
        if (!a11yPreview || !text) return;
        if (a11yPreviewLog) {
            var row = document.createElement('div');
            row.className = 'a11y-preview-row' + (assertive ? ' is-assertive' : '');
            var stamp = new Date().toLocaleTimeString();
            row.textContent = stamp + ' · ' + (assertive ? 'alert' : 'status') + ' · ' + text;
            a11yPreviewLog.insertBefore(row, a11yPreviewLog.firstChild);
            while (a11yPreviewLog.children.length > 40) {
                a11yPreviewLog.removeChild(a11yPreviewLog.lastChild);
            }
        }
        speakAnnouncement(text, assertive);
    }

    function initA11yPreview() {
        a11yPreview = isA11yPreviewEnabled();
        if (!a11yPreview) return;

        document.documentElement.classList.add('a11y-preview');
        var panel = document.createElement('aside');
        panel.id = 'a11y-preview';
        panel.setAttribute('aria-hidden', 'true');
        panel.innerHTML =
            '<div class="a11y-preview-head">' +
            '<strong>A11y preview</strong>' +
            '<span class="a11y-preview-actions">' +
            '<button type="button" id="a11y-preview-mute" title="Toggle speech">Mute</button>' +
            '<button type="button" id="a11y-preview-clear" title="Clear log">Clear</button>' +
            '</span>' +
            '</div>' +
            '<div class="a11y-preview-log" id="a11y-preview-log"></div>' +
            '<div class="a11y-preview-hint">?a11y=1 — browser speech + log (no screen reader needed)</div>';
        document.body.appendChild(panel);
        a11yPreviewLog = $('#a11y-preview-log');

        var muteBtn = $('#a11y-preview-mute');
        if (muteBtn) {
            muteBtn.addEventListener('click', function () {
                a11ySpeak = !a11ySpeak;
                muteBtn.textContent = a11ySpeak ? 'Mute' : 'Unmute';
                if (!a11ySpeak && window.speechSynthesis) {
                    try { window.speechSynthesis.cancel(); } catch (e) { /* ignore */ }
                }
            });
        }
        var clearBtn = $('#a11y-preview-clear');
        if (clearBtn) {
            clearBtn.addEventListener('click', function () {
                if (a11yPreviewLog) a11yPreviewLog.innerHTML = '';
            });
        }

        // Chromium often blocks speech until a user gesture.
        var unlock = function () {
            if (!window.speechSynthesis) return;
            try {
                window.speechSynthesis.resume();
            } catch (e) { /* ignore */ }
            document.removeEventListener('click', unlock, true);
            document.removeEventListener('keydown', unlock, true);
        };
        document.addEventListener('click', unlock, true);
        document.addEventListener('keydown', unlock, true);
    }

    function deliverAnnouncement(text, assertive) {
        var el = $(assertive ? '#a11y-alert' : '#a11y-status');
        if (!el) return;
        // Clear first so identical consecutive messages are still spoken.
        el.textContent = '';
        window.setTimeout(function () {
            el.textContent = text;
            previewAnnouncement(text, assertive);
        }, 20);
    }

    function pumpAnnounceQueue() {
        if (announceTimer || !announceQueue.length) return;
        var item = announceQueue.shift();
        deliverAnnouncement(item.text, item.assertive);
        // Leave time for polite live regions / TTS before the next line.
        var gap = item.assertive ? 120 : 550;
        announceTimer = window.setTimeout(function () {
            announceTimer = null;
            pumpAnnounceQueue();
        }, gap);
    }

    function announce(msg, opts) {
        opts = opts || {};
        var assertive = !!opts.assertive;
        var text = msg == null ? '' : String(msg);
        if (!text) return;
        if (assertive) {
            // Errors jump ahead of pending status chatter.
            announceQueue = announceQueue.filter(function (item) {
                return item.assertive;
            });
        }
        announceQueue.push({ text: text, assertive: assertive });
        pumpAnnounceQueue();
    }

    function splitOutputLines(text) {
        if (text == null || text === '') return [];
        var lines = String(text).replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n');
        if (lines.length && lines[lines.length - 1] === '') lines.pop();
        return lines;
    }

    function clipAnnounceLine(line) {
        line = line == null ? '' : String(line);
        if (line.length <= 220) return line;
        return line.slice(0, 217) + '…';
    }

    function resetOutputAnnounce() {
        outFirstSpoken = false;
        outExtraLines = 0;
    }

    function flushOutputAnnounceExtras() {
        if (outExtraLines <= 0) return;
        var n = outExtraLines;
        outExtraLines = 0;
        announce(n === 1 ? '1 more line of output' : n + ' more lines of output');
    }

    /** Speak first print line; tally the rest for a later "N more lines" summary. */
    function ingestStdoutForAnnounce(text) {
        var lines = splitOutputLines(text);
        if (!lines.length) return;
        var start = 0;
        if (!outFirstSpoken) {
            announce(clipAnnounceLine(lines[0]));
            outFirstSpoken = true;
            start = 1;
        }
        outExtraLines += lines.length - start;
    }

    /** One-shot summary for non-run shell output (help, ls, …). */
    function announceOutputBlock(text) {
        var lines = splitOutputLines(text);
        if (!lines.length) return;
        if (lines.length === 1) {
            announce(clipAnnounceLine(lines[0]));
            return;
        }
        announce(
            clipAnnounceLine(lines[0]) +
                '. ' +
                (lines.length - 1) +
                ' more lines of output'
        );
    }

    function setStatus(kind, text, announceText) {
        var el = $('#runtime-status');
        if (!el) return;
        el.textContent = text;
        el.className = 'status' + (kind ? ' is-' + kind : '');
        // Visible status is not a live region — announce once via #a11y-status / #a11y-alert.
        if (announceText) announce(announceText, { assertive: kind === 'error' });
    }

    function setShellPrompt(text) {
        var el = $('#shell-prompt');
        if (el) el.textContent = text;
    }

    function setShellInputLabel(text) {
        var label = $('#shell-input-label');
        var input = $('#shell-input');
        if (label) label.textContent = text;
        if (input) input.setAttribute('aria-label', text);
    }

    function pagingOn() {
        var box = $('#shell-page');
        return !!(box && box.checked);
    }

    function pagerHasMoreBelow() {
        var out = $('#shell-output');
        if (!out) return false;
        return out.scrollHeight - out.scrollTop - out.clientHeight >= 24;
    }

    function hidePagerPrompt() {
        var prompt = $('#shell-pager-prompt');
        if (prompt) prompt.hidden = true;
    }

    function showPagerPrompt() {
        var prompt = $('#shell-pager-prompt');
        if (prompt) prompt.hidden = false;
    }

    function releasePagerHold() {
        pagerWaiting = false;
        hidePagerPrompt();
        if (runtime && runtime.isAwaitingPager()) {
            runtime.continuePager();
        }
        if (pendingStdinPrompt != null && !(runtime && runtime.isAwaitingPager())) {
            var prompt = pendingStdinPrompt;
            pendingStdinPrompt = null;
            enterInputMode(prompt);
        }
    }

    function scrollPagerToLatestCommand() {
        var out = $('#shell-output');
        if (!out || !out.lastElementChild) return;
        var cmd = out.lastElementChild;
        out.scrollTop += cmd.getBoundingClientRect().top - out.getBoundingClientRect().top;
    }

    function maybeStartPager() {
        if (!pagingOn()) return;
        shellFollow = false;
        if (pagerHasMoreBelow()) {
            pagerWaiting = true;
            showPagerPrompt();
            setStatus('running', 'Paging…', 'Paging output');
            var shellInput = $('#shell-input');
            if (shellInput) shellInput.disabled = true;
            return;
        }
        if (runtime && runtime.isAwaitingPager()) {
            runtime.continuePager();
        }
    }

    function pagerSpace() {
        if (!pagingOn()) return;
        hidePagerPrompt();
        var out = $('#shell-output');
        if (out) out.scrollTop = out.scrollTop + out.clientHeight;
        if (pagerHasMoreBelow()) {
            pagerWaiting = true;
            showPagerPrompt();
            return;
        }
        releasePagerHold();
    }

    function pagerQuit() {
        if (!pagingOn() && !pagerWaiting) return;
        hidePagerPrompt();
        pagerWaiting = false;
        pendingStdinPrompt = null;
        if (programRunning) {
            abortProgram();
            return;
        }
        setBusy(false);
        setStatus('ready', 'Ready');
    }

    function enterInputMode(prompt) {
        awaitingInput = true;
        inputPrompt = prompt == null ? '' : String(prompt);
        // Summarize prints that arrived before this input() prompt.
        flushOutputAnnounceExtras();
        setShellPrompt(inputPrompt);
        setStatus('running', 'Waiting for input…');
        var label = inputPrompt
            ? 'Python input: ' + inputPrompt
            : 'Python input';
        setShellInputLabel(label);
        announce(label); // richer than status text; includes the Python prompt
        var shellInput = $('#shell-input');
        if (shellInput) {
            shellInput.disabled = false;
            shellInput.placeholder = '';
            shellInput.focus();
        }
        var runBtn = $('#btn-run');
        if (runBtn) runBtn.disabled = true;
        updateAbortButton();
    }

    function exitInputMode() {
        awaitingInput = false;
        inputPrompt = '';
        setShellPrompt('$');
        setShellInputLabel('Shell command');
        var shellInput = $('#shell-input');
        if (shellInput) {
            shellInput.placeholder = '';
        }
    }

    function isPythonFile(name) {
        return /\.py$/i.test(name || '');
    }

    function updateRunButtonVisibility() {
        var runBtn = $('#btn-run');
        if (!runBtn || !workspace) return;
        var active = workspace.getState().activeFile;
        var show = isPythonFile(active);
        runBtn.hidden = !show;
        if (!show) {
            runBtn.disabled = true;
            runBtn.removeAttribute('aria-label');
        } else {
            runBtn.disabled = busy || !(runtime && runtime.isReady());
            runBtn.setAttribute('aria-label', 'Run ' + active);
        }
        updateAbortButton();
    }

    function updateAbortButton() {
        var stopBtn = $('#btn-stop');
        if (!stopBtn) return;
        stopBtn.hidden = !programRunning;
        stopBtn.disabled = !programRunning || aborting;
    }

    function setBusy(isBusy) {
        busy = !!isBusy;
        var restartBtn = $('#btn-restart');
        var shellInput = $('#shell-input');
        updateRunButtonVisibility();
        // Restart stays available so a stuck input()/run can be killed.
        if (restartBtn) restartBtn.disabled = !runtime;
        if (shellInput) shellInput.disabled = pagerWaiting || (busy && !awaitingInput);
        updateAbortButton();
    }

    function hasCopySelection() {
        var sel = window.getSelection && window.getSelection();
        if (sel && String(sel).length) return true;
        var el = document.activeElement;
        if (
            el &&
            (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA') &&
            typeof el.selectionStart === 'number' &&
            el.selectionStart !== el.selectionEnd
        ) {
            return true;
        }
        if (editor && typeof editor.getSelectedText === 'function' && editor.getSelectedText()) {
            return true;
        }
        return false;
    }

    function submitStdinLine(line) {
        var shellInput = $('#shell-input');
        if (shellInput) shellInput.value = '';
        appendShell((inputPrompt || '') + line, 'line-cmd');
        exitInputMode();
        setBusy(true);
        setStatus('running', 'Running…');
        if (!runtime.respondStdin(line)) {
            appendShell('shell: no program is waiting for input', 'line-err');
            programRunning = false;
            setBusy(false);
            setStatus('ready', 'Ready', 'Ready');
        }
    }

    function submitStdinEof() {
        var shellInput = $('#shell-input');
        var line = shellInput ? shellInput.value : '';
        if (line) {
            submitStdinLine(line);
            return;
        }
        if (shellInput) shellInput.value = '';
        appendShell(inputPrompt || '', 'line-cmd');
        exitInputMode();
        setBusy(true);
        setStatus('running', 'Running…');
        if (!runtime.respondEof()) {
            appendShell('shell: no program is waiting for input', 'line-err');
            programRunning = false;
            setBusy(false);
            setStatus('ready', 'Ready', 'Ready');
        }
    }

    function abortProgram() {
        if (!programRunning || aborting || !runtime) return;
        aborting = true;
        updateAbortButton();
        var shellInput = $('#shell-input');
        if (awaitingInput || runtime.isAwaitingStdin()) {
            var typed = shellInput ? shellInput.value : '';
            if (shellInput) shellInput.value = '';
            appendShell((inputPrompt || '') + typed + '^C', 'line-cmd');
            exitInputMode();
            setBusy(true);
            setStatus('running', 'Running…');
            if (!runtime.interruptStdin()) {
                runtime.abort();
            }
            aborting = false;
            updateAbortButton();
            return;
        }
        appendShell('^C', 'line-cmd');
        setStatus('running', 'Stopping…', 'Stopping program');
        Promise.resolve(runtime.abort())
            .catch(function () { /* runEntry presents the abort */ })
            .then(function () {
                aborting = false;
                updateAbortButton();
            });
    }

    function shellNearBottom(out) {
        return out.scrollHeight - out.scrollTop - out.clientHeight < 24;
    }

    function jumpShellTop() {
        var out = $('#shell-output');
        if (!out) return;
        shellFollow = false;
        out.scrollTop = 0;
    }

    function jumpShellEnd() {
        var out = $('#shell-output');
        if (!out) return;
        shellFollow = true;
        out.scrollTop = out.scrollHeight;
    }

    function appendShell(text, className) {
        var out = $('#shell-output');
        if (!out || text == null || text === '') return;
        var div = document.createElement('div');
        div.className = className || 'line-out';
        div.textContent = text;
        out.appendChild(div);
        if (pagingOn()) {
            shellFollow = false;
        } else if (shellFollow) {
            out.scrollTop = out.scrollHeight;
        }
        if (className === 'line-err') {
            // Short polite summary; full text remains in the log for review.
            var summary = String(text).split('\n')[0];
            if (summary.length > 160) summary = summary.slice(0, 157) + '…';
            announce(summary, { assertive: true });
        }
    }

    function clearShell() {
        var out = $('#shell-output');
        if (out) out.innerHTML = '';
        shellFollow = true;
        pagerWaiting = false;
        pendingStdinPrompt = null;
    }

    function formatException(exc) {
        if (!exc) return '';
        var parts = [];
        if (exc.traceback) parts.push(exc.traceback);
        else {
            parts.push((exc.type || 'Error') + ': ' + (exc.message || ''));
        }
        return parts.join('\n');
    }

    function flushEditorToWorkspace() {
        var st = workspace.getState();
        var name = st.activeFile;
        if (editorLoadedFile && editorLoadedFile !== name) return;
        var content;
        if (editor) {
            content = editor.getValue();
        } else {
            var ta = $('#source-fallback');
            content = ta ? ta.value : '';
        }
        workspace.setFileContent(name, content);
        workspace.flushPersist();
    }

    function persistOnLeave() {
        try {
            if (workspace) flushEditorToWorkspace();
            persistShellHistory();
        } catch (e) {
            /* closing */
        }
    }

    function isSaveShortcut(ev) {
        if (!ev || ev.altKey || ev.shiftKey) return false;
        if (ev.key !== 's' && ev.key !== 'S') return false;
        // Command-S on Mac, Control-S on Windows. Either modifier saves, so the
        // browser does not open its own Save Page dialog.
        return !!(ev.metaKey || ev.ctrlKey);
    }

    function saveActiveFile() {
        if (!workspace) return;
        flushEditorToWorkspace();
        var name = workspace.getState().activeFile;
        if (!name) return;
        if (busy) {
            announce('Saved ' + name);
            return;
        }
        setStatus('ready', 'Saved ' + name, 'Saved ' + name);
        if (saveStatusTimer) clearTimeout(saveStatusTimer);
        saveStatusTimer = setTimeout(function () {
            saveStatusTimer = null;
            if (busy) return;
            var el = $('#runtime-status');
            if (!el || el.textContent.indexOf('Saved ') !== 0) return;
            setStatus('ready', 'Ready');
        }, 1200);
    }

    function bindSaveShortcut() {
        document.addEventListener('keydown', function (ev) {
            if (!isSaveShortcut(ev)) return;
            ev.preventDefault();
            ev.stopPropagation();
            saveActiveFile();
        }, true);
    }

    function bindAbortShortcuts() {
        document.addEventListener('keydown', function (ev) {
            if (ev.metaKey || ev.altKey || !ev.ctrlKey) return;
            var key = ev.key;
            if (key === 'c' || key === 'C') {
                if (!programRunning) return;
                if (hasCopySelection()) return;
                ev.preventDefault();
                abortProgram();
                return;
            }
            if (key === 'd' || key === 'D') {
                if (!awaitingInput && !(runtime && runtime.isAwaitingStdin())) return;
                ev.preventDefault();
                submitStdinEof();
            }
        }, true);
    }

    function bindPagerKeys() {
        document.addEventListener('keydown', function (ev) {
            if (!pagingOn() || awaitingInput) return;
            if (ev.metaKey || ev.ctrlKey || ev.altKey) return;
            var key = ev.key;
            if (key === ' ' || key === 'Spacebar') {
                if (!pagerWaiting && !pagerHasMoreBelow()) return;
                ev.preventDefault();
                pagerSpace();
                return;
            }
            if (key === 'q' || key === 'Q') {
                if (!pagerWaiting && !pagerHasMoreBelow() && !programRunning) return;
                if (hasCopySelection()) return;
                ev.preventDefault();
                pagerQuit();
            }
        }, true);
    }

    function isElectronApp() {
        // Desktop wrapper only: it already shows a native Save dialog for <a download>.
        // Do not key off the Electron user-agent — Chromium embeds (and this
        // in-page browser) also include it, and they need the overwrite picker.
        return location.protocol === 'pythonshell:';
    }

    // Website tabs share one localStorage. The Mac and Windows store apps are a
    // single window on pythonshell:// and must not listen for other tabs.
    function crossTabSyncEnabled() {
        return !isElectronApp();
    }

    function applyElectronCopy() {
        if (!isElectronApp()) return;
        var note = $('.storage-note');
        if (note) {
            note.textContent = 'Experiment freely.';
        }
        // Upload/download still use the file picker, but in the desktop app
        // those actions are Import and Export.
        var upload = $('#btn-upload-file');
        if (upload) {
            upload.title = 'Import';
            upload.setAttribute('aria-label', 'Import');
        }
        var download = $('#btn-download-file');
        if (download) {
            download.title = 'Export';
            download.setAttribute('aria-label', 'Export');
        }
    }

    // Electron does not implement window.prompt(), so New file uses a dialog.
    function askNewFileName() {
        var dlg = $('#new-file-dialog');
        var input = $('#new-file-name');
        if (!dlg || !input || typeof dlg.showModal !== 'function') {
            return Promise.resolve(window.prompt('New file name', 'script.py') || '');
        }
        input.value = 'script.py';
        return new Promise(function (resolve) {
            function onClose() {
                dlg.removeEventListener('close', onClose);
                var name = dlg.returnValue === 'ok' ? String(input.value || '').trim() : '';
                resolve(name);
            }
            dlg.addEventListener('close', onClose);
            dlg.showModal();
            input.focus();
            input.select();
        });
    }

    function pickerTypesFor(name) {
        var ext = '';
        var dot = String(name || '').lastIndexOf('.');
        if (dot > 0) ext = String(name).slice(dot).toLowerCase();
        if (!ext || ext === '.') return null;
        var mime = 'text/plain';
        if (ext === '.json') mime = 'application/json';
        else if (ext === '.html' || ext === '.htm') mime = 'text/html';
        else if (ext === '.css') mime = 'text/css';
        else if (ext === '.js' || ext === '.mjs') mime = 'text/javascript';
        var accept = {};
        accept[mime] = [ext];
        return [{ description: ext.slice(1).toUpperCase() + ' file', accept: accept }];
    }

    function downloadWithAnchor(name, content) {
        var blob = new Blob([content], { type: 'text/plain;charset=utf-8' });
        var url = URL.createObjectURL(blob);
        var a = document.createElement('a');
        a.href = url;
        a.download = name;
        a.style.display = 'none';
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        setTimeout(function () {
            URL.revokeObjectURL(url);
        }, 1000);
        announce('Downloaded ' + name);
        return { ok: true };
    }

    function downloadWithSavePicker(name, content) {
        var opts = { suggestedName: name };
        var types = pickerTypesFor(name);
        if (types) opts.types = types;
        return window.showSaveFilePicker(opts).then(function (handle) {
            return handle.createWritable().then(function (writable) {
                return writable.write(content).then(function () {
                    return writable.close();
                });
            });
        }).then(function () {
            announce('Downloaded ' + name);
            return { ok: true };
        });
    }

    function downloadWorkspaceFile(name) {
        flushEditorToWorkspace();
        if (!name || workspace.getFile(name) == null) {
            return Promise.resolve({ ok: false, error: 'File not found: ' + name });
        }
        var content = workspace.getFile(name);
        // Electron already shows a native Save dialog for <a download>.
        // In Chrome/Edge, that path silently uniquifies to "file (2).py".
        if (typeof window.showSaveFilePicker === 'function' && !isElectronApp()) {
            return downloadWithSavePicker(name, content).catch(function (err) {
                if (err && err.name === 'AbortError') {
                    return { ok: false, cancelled: true, error: 'Cancelled' };
                }
                if (err && (err.name === 'SecurityError' || err.name === 'NotAllowedError')) {
                    return downloadWithAnchor(name, content);
                }
                return { ok: false, error: (err && err.message) || 'Could not save file' };
            });
        }
        return Promise.resolve(downloadWithAnchor(name, content));
    }

    function basenameFromUpload(path) {
        var name = String(path || '').replace(/\\/g, '/');
        var slash = name.lastIndexOf('/');
        if (slash >= 0) name = name.slice(slash + 1);
        return name;
    }

    function readUploadedFile(file) {
        return new Promise(function (resolve, reject) {
            var reader = new FileReader();
            reader.onload = function () {
                resolve(reader.result == null ? '' : String(reader.result));
            };
            reader.onerror = function () {
                reject(new Error('Could not read ' + (file && file.name)));
            };
            reader.readAsText(file);
        });
    }

    function uploadFiles(fileList) {
        var files = Array.prototype.slice.call(fileList || []);
        if (!files.length) return Promise.resolve([]);

        flushEditorToWorkspace();

        var results = [];
        var chain = Promise.resolve();
        files.forEach(function (file) {
            chain = chain.then(function () {
                var name = basenameFromUpload(file.name);
                if (!workspace.isSafeFilename(name)) {
                    results.push({ ok: false, name: name || file.name, error: 'Invalid filename' });
                    return;
                }
                if (workspace.getFile(name) != null) {
                    if (!window.confirm('Replace existing file "' + name + '"?')) {
                        results.push({ ok: false, name: name, error: 'Skipped' });
                        return;
                    }
                }
                return readUploadedFile(file).then(function (text) {
                    var res = workspace.putFile(name, text, { activate: true });
                    if (!res.ok) {
                        results.push({ ok: false, name: name, error: res.error });
                    } else {
                        results.push({
                            ok: true,
                            name: name,
                            overwritten: !!res.overwritten
                        });
                    }
                });
            });
        });

        return chain.then(function () {
            loadActiveIntoEditor();
            renderFiles();
            renderTabs();
            return results;
        });
    }

    function openUploadPicker() {
        var input = $('#file-upload-input');
        if (!input) return;
        input.value = '';
        input.click();
    }

    function fileByteLength(text) {
        try {
            return new Blob([text || '']).size;
        } catch (e) {
            return String(text || '').length;
        }
    }

    function setEditorLoading(on, name) {
        var el = $('#editor-loading');
        var label = $('#editor-loading-text');
        if (!el) return;
        el.hidden = !on;
        if (label) {
            label.textContent = on && name ? 'Loading ' + name + '…' : 'Loading…';
        }
    }

    function fillEditor(content, name) {
        ignoreAceChange = true;
        if (editor) {
            editor.setValue(content, -1);
            editor.session.setMode(
                isPythonFile(name) ? 'ace/mode/python' : 'ace/mode/text'
            );
            editor.clearSelection();
        }
        var ta = $('#source-fallback');
        if (ta) ta.value = content;
        ignoreAceChange = false;
        editorLoadedFile = name;
        updateRunButtonVisibility();
    }

    function loadActiveIntoEditor(opts) {
        opts = opts || {};
        var st = workspace.getState();
        var name = st.activeFile;
        var content = workspace.getFile(name) || '';
        var gen = ++editorLoadGen;
        var huge = fileByteLength(content) > LARGE_FILE_BYTES;
        if (!huge) {
            setEditorLoading(false);
            fillEditor(content, name);
            return;
        }
        setEditorLoading(true, name);
        if (!opts.silent) announce('Loading ' + name);
        setTimeout(function () {
            if (gen !== editorLoadGen) return;
            fillEditor(content, name);
            if (gen !== editorLoadGen) return;
            setEditorLoading(false);
            if (!opts.silent) announce('Loaded ' + name);
        }, 50);
    }

    function restoreEditorCursor(cursor, scroll) {
        if (!editor || !cursor) return;
        ignoreAceChange = true;
        var maxRow = Math.max(0, editor.session.getLength() - 1);
        var row = Math.min(cursor.row, maxRow);
        var maxCol = editor.session.getLine(row).length;
        editor.moveCursorTo(row, Math.min(cursor.column, maxCol));
        editor.clearSelection();
        editor.session.setScrollTop(scroll || 0);
        ignoreAceChange = false;
    }

    /** Another tab wrote the workspace. Refresh the screen without announcing. */
    function showStoredWorkspace() {
        var st = workspace.getState();
        renderFiles();
        renderTabs();
        var name = st.activeFile;
        var content = workspace.getFile(name) || '';
        var sameFile = editorLoadedFile === name;
        if (editor) {
            if (sameFile && editor.getValue() === content) return;
            var cursor = sameFile ? editor.getCursorPosition() : null;
            var scroll = sameFile ? editor.session.getScrollTop() : 0;
            loadActiveIntoEditor({ silent: true });
            if (cursor && fileByteLength(content) <= LARGE_FILE_BYTES) {
                restoreEditorCursor(cursor, scroll);
            }
            return;
        }
        var ta = $('#source-fallback');
        if (ta && sameFile && ta.value === content) return;
        var start = ta && sameFile ? ta.selectionStart : null;
        var end = ta && sameFile ? ta.selectionEnd : null;
        loadActiveIntoEditor({ silent: true });
        if (ta && start != null) {
            try {
                ta.selectionStart = Math.min(start, ta.value.length);
                ta.selectionEnd = Math.min(end, ta.value.length);
            } catch (e) { /* ignore */ }
        }
    }

    function workspaceStorageKey() {
        return cfg.storageKey || 'pythonshell-workspace-v1';
    }

    function onStorageEvent(ev) {
        if (!crossTabSyncEnabled() || !workspace || !ev) return;
        try {
            if (ev.storageArea === window.sessionStorage) return;
        } catch (e) { /* ignore */ }
        // pythonshell_open_tabs is read only when a browser tab loads. A
        // pythonshell_file_ key is the workspace: add, edit, and delete show up here.
        try {
            var value = ev.key ? localStorage.getItem(ev.key) : null;
            workspace.applyStorageEvent(ev.key, value);
        } catch (e2) { /* ignore */ }
    }

    function pullStorageIfVisible() {
        if (!crossTabSyncEnabled() || !workspace || document.visibilityState !== 'visible') return;
        try {
            workspace.refreshFilesFromStorage();
        } catch (e) { /* ignore */ }
    }

    function renderFiles() {
        var st = workspace.getState();
        var list = $('#file-list');
        if (!list) return;
        list.innerHTML = '';
        workspace.listFiles().forEach(function (name) {
            var li = document.createElement('li');
            var isActive = name === st.activeFile;
            if (isActive) li.className = 'active';
            var btn = document.createElement('button');
            btn.type = 'button';
            btn.className = 'file-item';
            btn.textContent = name;
            if (isActive) btn.setAttribute('aria-current', 'true');
            btn.addEventListener('click', function () {
                flushEditorToWorkspace();
                workspace.setActiveFile(name);
                loadActiveIntoEditor();
                renderFiles();
                renderTabs();
                announce('Editing ' + name);
            });
            li.appendChild(btn);
            list.appendChild(li);
        });
    }

    function renderTabs() {
        var st = workspace.getState();
        var tabs = $('#tabs');
        if (!tabs) return;
        tabs.innerHTML = '';
        st.openTabs.forEach(function (name) {
            var selected = name === st.activeFile;
            var tab = document.createElement('div');
            tab.className = 'tab' + (selected ? ' active' : '');

            var openBtn = document.createElement('button');
            openBtn.type = 'button';
            openBtn.className = 'tab-open';
            openBtn.setAttribute('role', 'tab');
            openBtn.setAttribute('aria-selected', selected ? 'true' : 'false');
            openBtn.setAttribute('tabindex', selected ? '0' : '-1');
            openBtn.textContent = name;
            openBtn.addEventListener('click', function () {
                flushEditorToWorkspace();
                workspace.setActiveFile(name);
                loadActiveIntoEditor();
                renderFiles();
                renderTabs();
                announce('Editing ' + name);
            });

            var closeBtn = document.createElement('button');
            closeBtn.type = 'button';
            closeBtn.className = 'tab-close';
            closeBtn.setAttribute('aria-label', 'Close ' + name);
            closeBtn.setAttribute('tabindex', selected ? '0' : '-1');
            closeBtn.textContent = '×';
            closeBtn.addEventListener('click', function (ev) {
                ev.stopPropagation();
                flushEditorToWorkspace();
                var res = workspace.closeTab(name);
                if (!res.ok) {
                    appendShell(res.error, 'line-err');
                    return;
                }
                loadActiveIntoEditor();
                renderFiles();
                renderTabs();
                announce('Closed ' + name + ', editing ' + workspace.getState().activeFile);
            });

            tab.appendChild(openBtn);
            tab.appendChild(closeBtn);
            tabs.appendChild(tab);
        });
    }

    function bindTablistKeys() {
        var tabs = $('#tabs');
        if (!tabs || tabs.dataset.keysBound) return;
        tabs.dataset.keysBound = '1';
        tabs.addEventListener('keydown', function (ev) {
            if (ev.key !== 'ArrowLeft' && ev.key !== 'ArrowRight' && ev.key !== 'Home' && ev.key !== 'End') {
                return;
            }
            var tabBtns = Array.prototype.slice.call(tabs.querySelectorAll('[role="tab"]'));
            if (!tabBtns.length) return;
            var i = tabBtns.indexOf(document.activeElement);
            if (i < 0) {
                for (var t = 0; t < tabBtns.length; t++) {
                    if (tabBtns[t].getAttribute('aria-selected') === 'true') {
                        i = t;
                        break;
                    }
                }
            }
            if (i < 0) i = 0;
            var next = i;
            if (ev.key === 'ArrowLeft') next = (i - 1 + tabBtns.length) % tabBtns.length;
            if (ev.key === 'ArrowRight') next = (i + 1) % tabBtns.length;
            if (ev.key === 'Home') next = 0;
            if (ev.key === 'End') next = tabBtns.length - 1;
            ev.preventDefault();
            tabBtns[next].focus();
            tabBtns[next].click();
        });
    }

    function initEditor() {
        var ta = $('#source-fallback');
        var wrap = $('#editor-wrap');
        if (!ta || !wrap || typeof ace === 'undefined') return;
        if (window.matchMedia && window.matchMedia('(max-width: 480px)').matches) {
            return;
        }

        var host = document.createElement('div');
        host.id = 'ace-host';
        host.setAttribute('role', 'presentation');
        wrap.insertBefore(host, ta);

        ta.classList.add('ace-backed');
        ta.setAttribute('aria-hidden', 'true');
        ta.setAttribute('tabindex', '-1');

        ace.config.set('basePath', 'static/js/vendor/ace');
        editor = ace.edit(host);
        editor.setTheme('ace/theme/chrome');
        editor.session.setMode('ace/mode/python');
        editor.setShowPrintMargin(false);
        editor.session.setTabSize(4);
        editor.session.setUseSoftTabs(true);
        editor.session.setUseWorker(false);
        editor.setOptions({
            fontSize: '15px',
            fontFamily: 'IBM Plex Mono, Courier, monospace',
            showLineNumbers: true,
            highlightActiveLine: true,
            behavioursEnabled: true,
            wrap: false,
            // Lets Escape leave the editor; Tab is no longer a permanent trap.
            enableKeyboardAccessibility: true
        });
        editor.session.on('change', function () {
            if (ignoreAceChange) return;
            var st = workspace.getState();
            workspace.setFileContent(st.activeFile, editor.getValue());
        });
        // Escape: leave Ace and land on the shell (Tab alone can't escape Ace).
        editor.commands.addCommand({
            name: 'leaveEditorToShell',
            bindKey: { win: 'Esc', mac: 'Esc' },
            readOnly: true,
            exec: function (ed) {
                try { ed.blur(); } catch (e) { /* ignore */ }
                var shellInput = $('#shell-input');
                if (shellInput) {
                    shellInput.focus();
                    announce('Left code editor. Shell command');
                } else {
                    announce('Left code editor');
                }
            }
        });
        try {
            var aceInput = editor.textInput && editor.textInput.getElement
                ? editor.textInput.getElement()
                : null;
            if (aceInput) {
                aceInput.setAttribute('aria-label', 'Code editor');
                aceInput.setAttribute('aria-describedby', 'editor-a11y-hint');
            }
            if (editor.renderer && editor.renderer.scroller) {
                editor.renderer.scroller.setAttribute(
                    'aria-label',
                    'Code editor. Press Enter to edit'
                );
                editor.renderer.scroller.setAttribute(
                    'aria-describedby',
                    'editor-a11y-hint'
                );
            }
        } catch (e) { /* ignore */ }
        // First focus each visit: speak the Escape hint (aria-describedby alone
        // is easy to miss inside Ace's custom focus model).
        var editorHintSpoken = false;
        editor.on('focus', function () {
            if (editorHintSpoken) return;
            editorHintSpoken = true;
            announce('Code editor. Press Escape to leave');
        });
        editor.resize();
    }

    function harvestFromResult(msg) {
        if (!msg || !msg.harvested_files) return;
        var names = []
            .concat(msg.created_files || [])
            .concat(msg.changed_files || []);
        if (!names.length) return;

        var subset = {};
        for (var i = 0; i < names.length; i++) {
            var n = names[i];
            if (msg.harvested_files[n] != null) {
                subset[n] = msg.harvested_files[n];
            }
        }
        var st = workspace.getState();
        var active = st.activeFile;
        var merged = workspace.mergeHarvested(subset);
        if (!merged.length) return;

        if (merged.indexOf(active) >= 0) {
            loadActiveIntoEditor();
        }
        renderFiles();
        renderTabs();
        appendShell('Updated workspace files: ' + merged.join(', '), 'line-out');
    }

    function presentRunResult(msg) {
        if (msg.stdout) {
            var out = msg.stdout.replace(/\n$/, '');
            appendShell(out, 'line-out');
            ingestStdoutForAnnounce(out);
        }
        flushOutputAnnounceExtras();
        if (msg.stderr) appendShell(msg.stderr.replace(/\n$/, ''), 'line-err');
        if (msg.exception) appendShell(formatException(msg.exception), 'line-err');
        harvestFromResult(msg);
        maybeStartPager();
    }

    function runEntry(entry) {
        if (busy) {
            return Promise.reject(new Error('Already running'));
        }
        flushEditorToWorkspace();
        var files = workspace.getState().files;

        exitInputMode();
        resetOutputAnnounce();
        programRunning = true;
        aborting = false;
        sawStderr = false;
        pagerWaiting = false;
        pendingStdinPrompt = null;
        hidePagerPrompt();
        revealShellIfEditorMaximized();
        if (pagingOn()) {
            shellFollow = false;
            scrollPagerToLatestCommand();
        }
        setBusy(true);
        setStatus('running', 'Running…', 'Running ' + entry);

        var timeoutMs = cfg.defaultTimeoutMs || 5000;
        return runtime
            .run(files, entry, timeoutMs, pagingOn())
            .then(function (msg) {
                exitInputMode();
                presentRunResult(msg);
                var failed = !!(msg && (msg.exception || sawStderr || (msg.stderr && String(msg.stderr).trim())));
                if (failed) {
                    setStatus('ready', 'Ready', 'Finished ' + entry + ' with errors');
                } else {
                    setStatus('ready', 'Ready', 'Finished running ' + entry);
                }
                return msg;
            })
            .catch(function (err) {
                exitInputMode();
                flushOutputAnnounceExtras();
                if (err && err.code === 'timeout') {
                    appendShell(err.message || 'Timed out', 'line-err');
                    // line-err already alerts; keep status visual only.
                    setStatus('error', 'Timed out — runtime restarted');
                    if (err.recovered) {
                        return err.recovered.then(function () {
                            setStatus('ready', 'Ready', 'Runtime ready');
                            setBusy(false);
                        }).catch(function () {
                            setBusy(false);
                        });
                    }
                } else if (err && err.code === 'interrupt') {
                    appendShell('KeyboardInterrupt', 'line-err');
                    setStatus('ready', 'Ready', 'Program stopped');
                    if (err.recovered) {
                        return err.recovered.then(function () {
                            setStatus('ready', 'Ready', 'Program stopped');
                        });
                    }
                } else {
                    appendShell((err && err.message) || String(err), 'line-err');
                    setStatus('error', 'Error');
                }
                throw err;
            })
            .then(
                function (msg) {
                    programRunning = false;
                    aborting = false;
                    setBusy(false);
                    return msg;
                },
                function (err) {
                    programRunning = false;
                    aborting = false;
                    setBusy(false);
                    throw err;
                }
            );
    }

    function historyStorageKey() {
        return (cfg.storageKey || 'pythonshell-workspace-v1') + '-history';
    }

    function loadShellHistory() {
        try {
            var raw = localStorage.getItem(historyStorageKey());
            if (!raw) return;
            var parsed = JSON.parse(raw);
            if (!Array.isArray(parsed)) return;
            history = parsed
                .filter(function (line) {
                    return typeof line === 'string' && line.length > 0;
                })
                .slice(-HISTORY_MAX);
        } catch (e) {
            history = [];
        }
        historyIndex = history.length;
        historyDraft = '';
    }

    function persistShellHistory() {
        try {
            localStorage.setItem(historyStorageKey(), JSON.stringify(history));
        } catch (e) {
            /* quota */
        }
    }

    function pushShellHistory(line) {
        line = line == null ? '' : String(line).replace(/^\s+|\s+$/g, '');
        if (!line) return;
        if (history.length && history[history.length - 1] === line) {
            historyIndex = history.length;
            historyDraft = '';
            return;
        }
        history.push(line);
        if (history.length > HISTORY_MAX) {
            history = history.slice(-HISTORY_MAX);
        }
        historyIndex = history.length;
        historyDraft = '';
        persistShellHistory();
    }

    function setShellInputValue(input, value) {
        input.value = value == null ? '' : String(value);
        try {
            var len = input.value.length;
            input.setSelectionRange(len, len);
        } catch (e) {
            /* ignore */
        }
    }

    function historyUp(input) {
        if (!history.length) return;
        if (historyIndex === history.length) {
            historyDraft = input.value;
        }
        historyIndex = Math.max(0, historyIndex - 1);
        setShellInputValue(input, history[historyIndex] || '');
    }

    function historyDown(input) {
        if (!history.length) return;
        historyIndex = Math.min(history.length, historyIndex + 1);
        if (historyIndex >= history.length) {
            setShellInputValue(input, historyDraft);
        } else {
            setShellInputValue(input, history[historyIndex] || '');
        }
    }

    function onRunClick() {
        var st = workspace.getState();
        if (!isPythonFile(st.activeFile)) return;
        var cmd = 'python ' + st.activeFile;
        appendShell('$ ' + cmd, 'line-cmd');
        pushShellHistory(cmd);
        runEntry(st.activeFile).catch(function () { /* already displayed */ });
    }

    function execShellLine(line) {
        flushEditorToWorkspace();
        appendShell('$ ' + line, 'line-cmd');
        pushShellHistory(line);
        revealShellIfEditorMaximized();
        if (pagingOn()) {
            shellFollow = false;
            pagerWaiting = false;
            hidePagerPrompt();
            scrollPagerToLatestCommand();
        }

        var result = shell.exec(line);
        if (result.async && result.promise) {
            // runEntry owns busy/status; do not setBusy here or python sees "Already running".
            return result.promise.then(function (value) {
                if (value && typeof value.ok === 'boolean' && value.output) {
                    appendShell(value.output, value.ok ? 'line-out' : 'line-err');
                    if (value.ok) announceOutputBlock(value.output);
                    maybeStartPager();
                }
            }).catch(function (err) {
                if (err && err.message === 'Already running') {
                    appendShell(err.message, 'line-err');
                }
                // Other errors are presented inside runEntry.
            });
        }
        if (result.cleared) {
            announce('Shell cleared');
            return Promise.resolve();
        }
        if (result.output) {
            appendShell(result.output, result.ok ? 'line-out' : 'line-err');
            if (result.ok) announceOutputBlock(result.output);
            maybeStartPager();
        }
        return Promise.resolve();
    }

    function bindShellInput() {
        var input = $('#shell-input');
        if (!input) return;
        input.addEventListener('keydown', function (ev) {
            if (ev.key === 'Enter') {
                ev.preventDefault();
                var line = input.value;
                input.value = '';
                if (awaitingInput || (runtime && runtime.isAwaitingStdin())) {
                    submitStdinLine(line);
                    return;
                }
                execShellLine(line);
                return;
            }
            if (awaitingInput) return; // no command history while answering input()
            if (ev.key === 'ArrowUp' || (ev.ctrlKey && (ev.key === 'p' || ev.key === 'P'))) {
                ev.preventDefault();
                historyUp(input);
                return;
            }
            if (ev.key === 'ArrowDown' || (ev.ctrlKey && (ev.key === 'n' || ev.key === 'N'))) {
                ev.preventDefault();
                historyDown(input);
            }
        });
    }

    function bindPwaInstall() {
        var btn = $('#btn-install');
        if (!btn || isElectronApp()) return;
        try {
            if (window.matchMedia('(display-mode: standalone)').matches) return;
        } catch (e) {
            /* matchMedia optional */
        }

        var deferredPrompt = null;
        window.addEventListener('beforeinstallprompt', function (ev) {
            ev.preventDefault();
            deferredPrompt = ev;
            btn.hidden = false;
        });
        btn.addEventListener('click', function () {
            if (!deferredPrompt) return;
            deferredPrompt.prompt();
            Promise.resolve(deferredPrompt.userChoice).then(function () {
                deferredPrompt = null;
                btn.hidden = true;
            });
        });
        window.addEventListener('appinstalled', function () {
            deferredPrompt = null;
            btn.hidden = true;
        });
    }

    function bindOverflowMenu() {
        var btn = $('#btn-overflow');
        var menu = $('#overflow-menu');
        if (!btn || !menu) return;

        function isOpen() {
            return !menu.hidden;
        }

        function setOpen(open) {
            menu.hidden = !open;
            btn.setAttribute('aria-expanded', open ? 'true' : 'false');
        }

        btn.addEventListener('click', function (ev) {
            ev.stopPropagation();
            setOpen(!isOpen());
        });
        menu.addEventListener(
            'click',
            function (ev) {
                if (ev.target && ev.target.closest('[role="menuitem"]')) {
                    setOpen(false);
                }
            },
            true
        );
        document.addEventListener('click', function (ev) {
            if (!isOpen()) return;
            if (menu.contains(ev.target) || btn.contains(ev.target)) return;
            setOpen(false);
        });
        document.addEventListener('keydown', function (ev) {
            if (ev.key === 'Escape' && isOpen()) {
                setOpen(false);
                btn.focus();
            }
        });
    }

    function bindButtons() {
        var docsBtn = $('#btn-docs');
        if (docsBtn) {
            docsBtn.addEventListener('click', function () {
                var dlg = $('#docs-dialog');
                var browserDocs = $('#docs-browser');
                var electronDocs = $('#docs-electron');
                var installDocs = $('#docs-install');
                var electron = isElectronApp();
                if (browserDocs) browserDocs.hidden = electron;
                if (electronDocs) electronDocs.hidden = !electron;
                if (installDocs) installDocs.hidden = electron;
                if (dlg && typeof dlg.showModal === 'function') {
                    dlg.showModal();
                    return;
                }
                window.alert(
                    'PythonShell documentation is on https://www.py4e.com/pythonshell'
                );
            });
        }
        var aboutBtn = $('#btn-about');
        if (aboutBtn) {
            if (isElectronApp()) {
                aboutBtn.hidden = true;
            } else {
                aboutBtn.addEventListener('click', function () {
                    var dlg = $('#about-dialog');
                    if (dlg && typeof dlg.showModal === 'function') {
                        dlg.showModal();
                        return;
                    }
                    window.alert(
                        'PythonShell\n\nProvided free of charge by Python for Everybody (www.py4e.com)'
                    );
                });
            }
        }
        bindPwaInstall();
        bindOverflowMenu();
        $('#btn-run').addEventListener('click', onRunClick);
        var stopBtn = $('#btn-stop');
        if (stopBtn) stopBtn.addEventListener('click', abortProgram);
        var shellOut = $('#shell-output');
        if (shellOut) {
            shellOut.addEventListener('scroll', function () {
                shellFollow = shellNearBottom(shellOut);
            });
        }
        var clearBtn = $('#btn-shell-clear');
        if (clearBtn) clearBtn.addEventListener('click', clearShell);
        var topBtn = $('#btn-shell-top');
        if (topBtn) topBtn.addEventListener('click', jumpShellTop);
        var endBtn = $('#btn-shell-end');
        if (endBtn) endBtn.addEventListener('click', jumpShellEnd);
        $('#btn-restart').addEventListener('click', function () {
            exitInputMode();
            programRunning = false;
            aborting = false;
            setBusy(true);
            setStatus('loading', 'Restarting…', 'Restarting runtime');
            runtime
                .restart()
                .then(function () {
                    setStatus('ready', 'Ready', 'Runtime ready');
                    appendShell('Runtime restarted.', 'line-out');
                    setBusy(false);
                })
                .catch(function (err) {
                    setStatus('error', 'Restart failed');
                    appendShell((err && err.message) || String(err), 'line-err');
                    setBusy(false);
                });
        });
        $('#btn-reset').addEventListener('click', function () {
            var resetMsg = isElectronApp()
                ? 'Reset workspace? This clears files saved in this app.'
                : 'Reset workspace? This clears localStorage for PythonShell.';
            if (!window.confirm(resetMsg)) {
                return;
            }
            if (!window.confirm('Are you sure? All files in this workspace will be replaced with the defaults.')) {
                return;
            }
            exitInputMode();
            workspace.reset().then(function () {
                loadActiveIntoEditor();
                renderFiles();
                renderTabs();
                clearShell();
                appendShell('Workspace reset. Type help for commands.', 'line-out');
                announce('Workspace reset');
            });
        });
        var newFileDlg = $('#new-file-dialog');
        var newFileCancel = newFileDlg ? newFileDlg.querySelector('[value="cancel"]') : null;
        if (newFileDlg && newFileCancel) {
            newFileCancel.addEventListener('click', function () {
                newFileDlg.close('');
            });
        }
        $('#btn-new-file').addEventListener('click', function () {
            askNewFileName().then(function (name) {
                if (!name) return;
                flushEditorToWorkspace();
                var res = workspace.createFile(name, '# ' + name + '\n');
                if (!res.ok) {
                    window.alert(res.error);
                    return;
                }
                loadActiveIntoEditor();
                renderFiles();
                renderTabs();
                announce('Created ' + res.name);
            });
        });
        $('#btn-upload-file').addEventListener('click', function () {
            openUploadPicker();
        });
        var uploadInput = $('#file-upload-input');
        if (uploadInput) {
            uploadInput.addEventListener('change', function () {
                uploadFiles(uploadInput.files).then(function (results) {
                    var ok = results.filter(function (r) {
                        return r.ok;
                    });
                    var bad = results.filter(function (r) {
                        return !r.ok && r.error !== 'Skipped';
                    });
                    if (ok.length) {
                        appendShell(
                            'Uploaded: ' +
                                ok
                                    .map(function (r) {
                                        return r.name + (r.overwritten ? ' (replaced)' : '');
                                    })
                                    .join(', '),
                            'line-out'
                        );
                        announce('Uploaded ' + ok.length + ' file(s)');
                    }
                    bad.forEach(function (r) {
                        appendShell('Upload failed (' + r.name + '): ' + r.error, 'line-err');
                    });
                    uploadInput.value = '';
                });
            });
        }
        $('#btn-download-file').addEventListener('click', function () {
            var st = workspace.getState();
            downloadWorkspaceFile(st.activeFile).then(function (res) {
                if (!res.ok && !res.cancelled) window.alert(res.error);
            });
        });
        $('#btn-delete-file').addEventListener('click', function () {
            var st = workspace.getState();
            var doomed = st.activeFile;
            if (!window.confirm('Delete ' + doomed + '?')) return;
            var res = workspace.deleteFile(doomed);
            if (!res.ok) {
                window.alert(res.error);
                return;
            }
            loadActiveIntoEditor();
            renderFiles();
            renderTabs();
            announce('Deleted ' + doomed + ', editing ' + workspace.getState().activeFile);
        });

        var ta = $('#source-fallback');
        if (ta) {
            ta.addEventListener('input', function () {
                if (editor) return;
                var st = workspace.getState();
                workspace.setFileContent(st.activeFile, ta.value);
            });
        }
    }

    function shellSplitStorageKey() {
        return (cfg.storageKey || 'pythonshell-workspace-v1') + '-shell-height';
    }

    function paneForMaximize(which) {
        return which === 'shell' ? $('.shell-panel') : $('.editor-panel');
    }

    function maximizeButton(which) {
        return which === 'shell' ? $('#btn-shell-max') : $('#btn-editor-max');
    }

    function maximizeModLabel() {
        try {
            if (/Mac|iPhone|iPad|iPod/.test(navigator.platform || '')) return 'Cmd';
            if (/Mac OS X/.test(navigator.userAgent || '')) return 'Cmd';
        } catch (e) { /* ignore */ }
        return 'Ctrl';
    }

    function maximizeShortcutLabel(which) {
        return maximizeModLabel() + '-Shift-' + (which === 'shell' ? 'M' : 'E');
    }

    function setMaximizeButton(which, maximized) {
        var btn = maximizeButton(which);
        if (!btn) return;
        var label = which === 'shell' ? 'shell' : 'editor';
        var title = (maximized ? 'Restore ' : 'Maximize ') + label +
            ' (' + maximizeShortcutLabel(which) + ')';
        btn.setAttribute('aria-pressed', maximized ? 'true' : 'false');
        btn.title = title;
        btn.setAttribute('aria-label', title);
        var maxIcon = btn.querySelector('.icon-maximize');
        var restoreIcon = btn.querySelector('.icon-restore');
        if (maxIcon) maxIcon.hidden = !!maximized;
        if (restoreIcon) restoreIcon.hidden = !maximized;
    }

    function resizeAfterMaximize() {
        if (editor) editor.resize();
    }

    function restoreMaximize(silent) {
        if (!maximizedPane) return;
        var pane = paneForMaximize(maximizedPane);
        if (pane) pane.classList.remove('is-maximized');
        setMaximizeButton(maximizedPane, false);
        maximizedPane = null;
        var backdrop = $('#maximize-backdrop');
        if (backdrop) backdrop.hidden = true;
        document.body.classList.remove('is-maximized');
        resizeAfterMaximize();
        if (!silent) announce('Restored split view');
    }

    function maximizePane(which) {
        if (which !== 'editor' && which !== 'shell') return;
        if (maximizedPane === which) {
            restoreMaximize();
            return;
        }
        if (maximizedPane) restoreMaximize(true);
        var pane = paneForMaximize(which);
        var backdrop = $('#maximize-backdrop');
        if (!pane || !backdrop) return;
        maximizedPane = which;
        pane.classList.add('is-maximized');
        setMaximizeButton(which, true);
        backdrop.hidden = false;
        document.body.classList.add('is-maximized');
        resizeAfterMaximize();
        announce((which === 'shell' ? 'Shell' : 'Editor') + ' maximized');
        if (which === 'shell') {
            var shellInput = $('#shell-input');
            if (shellInput && !shellInput.disabled) shellInput.focus();
        } else if (editor) {
            try { editor.focus(); } catch (e) { /* ignore */ }
        }
    }

    function revealShellIfEditorMaximized() {
        if (maximizedPane === 'editor') restoreMaximize(true);
    }

    function bindMaximize() {
        var editorBtn = $('#btn-editor-max');
        var shellBtn = $('#btn-shell-max');
        var backdrop = $('#maximize-backdrop');
        if (editorBtn) {
            editorBtn.addEventListener('click', function () {
                maximizePane('editor');
            });
        }
        if (shellBtn) {
            shellBtn.addEventListener('click', function () {
                maximizePane('shell');
            });
        }
        setMaximizeButton('editor', false);
        setMaximizeButton('shell', false);
        if (backdrop) {
            backdrop.addEventListener('click', function () {
                restoreMaximize();
            });
        }
        document.addEventListener('keydown', function (ev) {
            if (ev.key !== 'Escape' || !maximizedPane) return;
            if (document.querySelector('dialog[open]')) return;
            var menu = $('#overflow-menu');
            if (menu && !menu.hidden) return;
            ev.preventDefault();
            ev.stopPropagation();
            restoreMaximize();
        }, true);
        var topbar = $('.topbar');
        if (topbar) {
            topbar.addEventListener('click', function (ev) {
                if (!maximizedPane) return;
                var btn = ev.target && ev.target.closest ? ev.target.closest('button') : null;
                if (!btn || !topbar.contains(btn)) return;
                // Run leaves a maximized shell open so the output stays in view.
                if (btn.id === 'btn-run' && maximizedPane === 'shell') return;
                restoreMaximize(true);
            }, true);
        }
        document.addEventListener('keydown', function (ev) {
            if (ev.altKey || !ev.shiftKey) return;
            if (!(ev.metaKey || ev.ctrlKey)) return;
            if (document.querySelector('dialog[open]')) return;
            var key = ev.key;
            if (key === 'e' || key === 'E') {
                ev.preventDefault();
                ev.stopPropagation();
                maximizePane('editor');
                return;
            }
            if (key === 'm' || key === 'M') {
                ev.preventDefault();
                ev.stopPropagation();
                maximizePane('shell');
            }
        }, true);
    }

    function bindShellSplit() {
        var handle = $('#shell-split');
        var workspaceEl = $('.workspace');
        var bottom = $('.bottom-row');
        if (!handle || !workspaceEl || !bottom) return;

        var MIN_SHELL = 120;
        var MIN_EDITOR = 100;
        var DEFAULT_RATIO = 0.32;

        function usableHeight() {
            return Math.max(0, workspaceEl.clientHeight - handle.offsetHeight);
        }

        function setShellHeightPx(px, persist) {
            var total = usableHeight();
            if (total < MIN_SHELL + MIN_EDITOR) return;
            px = Math.max(MIN_SHELL, Math.min(total - MIN_EDITOR, px));
            var ratio = px / total;
            bottom.style.height = px + 'px';
            handle.setAttribute('aria-valuenow', String(Math.round(ratio * 100)));
            if (persist !== false) {
                try {
                    localStorage.setItem(shellSplitStorageKey(), String(ratio));
                } catch (e) { /* quota */ }
            }
            if (editor) editor.resize();
        }

        function applyStoredOrDefault() {
            var ratio = DEFAULT_RATIO;
            try {
                var raw = localStorage.getItem(shellSplitStorageKey());
                if (raw != null) {
                    var n = parseFloat(raw);
                    if (!isNaN(n) && n > 0.1 && n < 0.9) ratio = n;
                }
            } catch (e) { /* ignore */ }
            setShellHeightPx(usableHeight() * ratio, false);
        }

        applyStoredOrDefault();

        var dragging = false;
        function onPointerDown(ev) {
            if (ev.button != null && ev.button !== 0) return;
            dragging = true;
            document.body.classList.add('is-splitting');
            try { handle.setPointerCapture(ev.pointerId); } catch (e) { /* ignore */ }
            ev.preventDefault();
        }
        function onPointerMove(ev) {
            if (!dragging) return;
            var rect = workspaceEl.getBoundingClientRect();
            var shellPx = rect.bottom - ev.clientY - handle.offsetHeight / 2;
            setShellHeightPx(shellPx);
        }
        function onPointerUp(ev) {
            if (!dragging) return;
            dragging = false;
            document.body.classList.remove('is-splitting');
            try { handle.releasePointerCapture(ev.pointerId); } catch (e) { /* ignore */ }
        }

        handle.addEventListener('pointerdown', onPointerDown);
        handle.addEventListener('pointermove', onPointerMove);
        handle.addEventListener('pointerup', onPointerUp);
        handle.addEventListener('pointercancel', onPointerUp);

        handle.addEventListener('keydown', function (ev) {
            var step = ev.shiftKey ? 48 : 16;
            if (ev.key === 'ArrowUp') {
                ev.preventDefault();
                setShellHeightPx(bottom.offsetHeight + step);
            } else if (ev.key === 'ArrowDown') {
                ev.preventDefault();
                setShellHeightPx(bottom.offsetHeight - step);
            } else if (ev.key === 'Home') {
                ev.preventDefault();
                setShellHeightPx(usableHeight() * 0.2);
            } else if (ev.key === 'End') {
                ev.preventDefault();
                setShellHeightPx(usableHeight() * 0.6);
            }
        });

        window.addEventListener('resize', function () {
            // Keep the same ratio when the window changes size.
            var total = usableHeight();
            if (!total) return;
            var ratio = bottom.offsetHeight / total;
            if (!(ratio > 0.1 && ratio < 0.9)) ratio = DEFAULT_RATIO;
            setShellHeightPx(total * ratio, false);
        });
    }

    function boot() {
        applyElectronCopy();
        initA11yPreview();

        workspace = window.PythonShellWorkspace.create({
            storageKey: workspaceStorageKey(),
            maxFiles: cfg.maxFiles || 40,
            maxFileBytes:
                isElectronApp() && cfg.maxFileBytesDesktop
                    ? cfg.maxFileBytesDesktop
                    : cfg.maxFileBytes || 200000,
            onExternal: function () {
                showStoredWorkspace();
            },
            onWarning: function (msg) {
                appendShell(msg, 'line-err');
            }
        });

        runtime = window.PythonShellRuntime.create({
            workerUrl: cfg.workerUrl || 'static/worker/pyodide-worker.js',
            onStatus: function (status, msg) {
                if (status === 'loading') {
                    setStatus('loading', (msg && msg.message) || 'Loading Python…');
                } else if (status === 'ready') {
                    exitInputMode();
                    setStatus('ready', 'Ready');
                    setBusy(false);
                } else if (status === 'running') {
                    if (!awaitingInput) setStatus('running', 'Running…');
                } else if (status === 'stdout') {
                    if (msg && msg.stdout) {
                        var chunk = String(msg.stdout).replace(/\n$/, '');
                        appendShell(chunk, 'line-out');
                        ingestStdoutForAnnounce(chunk);
                        maybeStartPager();
                    }
                } else if (status === 'stderr') {
                    if (msg && msg.stderr) {
                        sawStderr = true;
                        appendShell(String(msg.stderr).replace(/\n$/, ''), 'line-err');
                        maybeStartPager();
                    }
                } else if (status === 'pager') {
                    maybeStartPager();
                } else if (status === 'stdin') {
                    if (pagingOn() && (pagerWaiting || pagerHasMoreBelow() || (runtime && runtime.isAwaitingPager()))) {
                        pendingStdinPrompt = msg && msg.prompt;
                        maybeStartPager();
                    } else {
                        enterInputMode(msg && msg.prompt);
                    }
                } else if (status === 'timeout') {
                    exitInputMode();
                    setStatus('error', 'Timed out', 'Execution timed out');
                } else if (status === 'interrupt') {
                    exitInputMode();
                    setStatus('running', 'Stopping…', 'Stopping program');
                } else if (status === 'worker_error') {
                    exitInputMode();
                    setStatus('error', 'Runtime error', 'Runtime error');
                }
            }
        });

        shell = window.PythonShellShell.create({
            workspace: workspace,
            onClear: clearShell,
            onMutate: function () {
                loadActiveIntoEditor();
                renderFiles();
                renderTabs();
            },
            onDownload: function (name) {
                return downloadWorkspaceFile(name);
            },
            onUpload: function () {
                openUploadPicker();
                return { ok: true };
            },
            pythonVersion: cfg.pythonVersion || '3.12.7',
            runPython: function (entry) {
                return runEntry(entry);
            }
        });

        bindButtons();
        bindSaveShortcut();
        bindAbortShortcuts();
        bindPagerKeys();
        bindShellInput();
        var pageBox = $('#shell-page');
        if (pageBox) {
            try {
                pageBox.checked = localStorage.getItem(PAGE_STORE_KEY) === '1';
            } catch (e) {
                pageBox.checked = false;
            }
            pageBox.addEventListener('change', function () {
                try {
                    localStorage.setItem(PAGE_STORE_KEY, pageBox.checked ? '1' : '0');
                } catch (err) {
                    /* ignore quota / private mode */
                }
            });
        }
        bindTablistKeys();
        bindShellSplit();
        bindMaximize();
        loadShellHistory();
        setShellPrompt('$');
        setShellInputLabel('Shell command');

        clearShell();
        appendShell("Type 'help' for commands, or press Run.", 'line-out');

        setBusy(true);
        setStatus('loading', 'Loading…', 'Loading Python');

        Promise.all([workspace.load(), runtime.init()])
            .then(function () {
                initEditor();
                loadActiveIntoEditor();
                renderFiles();
                renderTabs();
                setStatus('ready', 'Ready', 'Python ready');
                setBusy(false);
            })
            .catch(function (err) {
                initEditor();
                loadActiveIntoEditor();
                renderFiles();
                renderTabs();
                setStatus('error', 'Failed to load');
                appendShell((err && err.message) || String(err), 'line-err');
                setBusy(false);
            });

        window.addEventListener('resize', function () {
            if (editor) editor.resize();
        });
        window.addEventListener('pagehide', persistOnLeave);
        window.addEventListener('beforeunload', persistOnLeave);
        if (crossTabSyncEnabled()) {
            window.addEventListener('storage', onStorageEvent);
            document.addEventListener('visibilitychange', pullStorageIfVisible);
        }
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', boot);
    } else {
        boot();
    }
})();
