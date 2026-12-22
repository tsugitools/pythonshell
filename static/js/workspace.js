/**
 * PythonShell workspace model + localStorage persistence.
 *
 * Each file is its own key: pythonshell_file_hello.py. The file list is those keys.
 * The editor strip is written to sessionStorage and localStorage on every
 * change. This tab reads sessionStorage. A new tab, with an empty session,
 * reads localStorage, which holds whichever strip was saved last.
 *
 * Exposed as window.PythonShellWorkspace.
 */
(function (global) {
    'use strict';

    var SCHEMA = 'pythonshell-workspace';
    var VERSION = 1;
    var FILE_PREFIX = 'pythonshell_file_';
    var OPEN_TABS_KEY = 'pythonshell_open_tabs';
    var BARE_OPEN_TABS_KEY = 'open_tabs';
    var DEFAULT_HELLO = 'print("hello py4e")\n';
    var DEFAULT_MAIN =
        "# Welcome to PythonShell — edit, Run, or type: python main.py\n" +
        "name = input('What is your name? ')\n" +
        "print('Hello', name)\n";
    var DEFAULT_SEED_FILES = [
        { name: 'about.txt', url: 'static/files/about.txt' },
        { name: 'romeo.txt', url: 'static/files/romeo.txt' },
        { name: 'words.txt', url: 'static/files/words.txt' },
        { name: 'clown.txt', url: 'static/files/clown.txt' },
        { name: 'mbox-short.txt', url: 'static/files/mbox-short.txt' }
    ];

    function defaultPythonFiles() {
        return {
            'hello.py': DEFAULT_HELLO,
            'main.py': DEFAULT_MAIN
        };
    }

    function emptyDefaultWorkspace() {
        return {
            schema: SCHEMA,
            version: VERSION,
            files: defaultPythonFiles(),
            activeFile: 'hello.py',
            openTabs: ['hello.py', 'main.py'],
            cwd: '.',
            stdin: '',
            updatedAt: new Date().toISOString()
        };
    }

    function isSafeFilename(name) {
        if (!name || typeof name !== 'string') return false;
        name = name.replace(/\\/g, '/').trim();
        if (!name || name.charAt(0) === '/' || name.indexOf('..') >= 0) return false;
        if (name === 'result.py') return false;
        return /^[A-Za-z0-9._][A-Za-z0-9._-]*$/.test(name);
    }

    function createWorkspace(options) {
        options = options || {};
        var legacyKey = options.storageKey || 'pythonshell-workspace-v1';
        var maxFiles = typeof options.maxFiles === 'number' ? options.maxFiles : 40;
        var maxFileBytes =
            typeof options.maxFileBytes === 'number' ? options.maxFileBytes : 200000;
        var seedFiles = Array.isArray(options.seedFiles) ? options.seedFiles : DEFAULT_SEED_FILES;
        var onChange = typeof options.onChange === 'function' ? options.onChange : function () {};
        var onExternal = typeof options.onExternal === 'function' ? options.onExternal : function () {};
        var onWarning = typeof options.onWarning === 'function' ? options.onWarning : function () {};

        var state = emptyDefaultWorkspace();

        function fetchSeedFiles() {
            if (!seedFiles.length) return Promise.resolve([]);
            return Promise.all(
                seedFiles.map(function (f) {
                    if (!f || !f.name || !f.url || !isSafeFilename(f.name)) {
                        return Promise.reject(new Error('Invalid seed file declaration'));
                    }
                    return fetch(f.url, { credentials: 'same-origin' }).then(function (resp) {
                        if (!resp.ok) {
                            throw new Error('Missing seed file: ' + f.url + ' (' + resp.status + ')');
                        }
                        return resp.text().then(function (text) {
                            if (byteLength(text) > maxFileBytes) {
                                throw new Error('Seed file too large: ' + f.name);
                            }
                            return { name: f.name, text: text };
                        });
                    });
                })
            );
        }

        function buildDefaultWorkspace() {
            return fetchSeedFiles().then(function (seeds) {
                var files = defaultPythonFiles();
                for (var i = 0; i < seeds.length; i++) {
                    files[seeds[i].name] = seeds[i].text;
                }
                return {
                    schema: SCHEMA,
                    version: VERSION,
                    files: files,
                    activeFile: 'hello.py',
                    openTabs: ['hello.py', 'main.py'],
                    cwd: '.',
                    stdin: '',
                    updatedAt: new Date().toISOString()
                };
            });
        }

        function cloneState() {
            return JSON.parse(JSON.stringify(state));
        }

        function notify() {
            onChange(cloneState());
        }

        function byteLength(text) {
            try {
                return new Blob([text || '']).size;
            } catch (e) {
                return String(text || '').length;
            }
        }

        function storageKeys() {
            var keys = [];
            try {
                for (var i = 0; i < localStorage.length; i++) keys.push(localStorage.key(i));
            } catch (e) { /* ignore */ }
            return keys;
        }

        function fileStorageKey(name) {
            return FILE_PREFIX + name;
        }

        function nameFromFileKey(key) {
            if (!key || key.indexOf(FILE_PREFIX) !== 0) return null;
            var name = key.slice(FILE_PREFIX.length);
            return isSafeFilename(name) ? name : null;
        }

        function readFileMap() {
            var files = {};
            var keys = storageKeys();
            for (var i = 0; i < keys.length; i++) {
                var name = nameFromFileKey(keys[i]);
                if (!name) continue;
                var content;
                try {
                    content = localStorage.getItem(keys[i]);
                } catch (e) {
                    continue;
                }
                if (content == null) continue;
                if (byteLength(content) > maxFileBytes) {
                    onWarning('Skipped oversized file: ' + name);
                    continue;
                }
                files[name] = String(content);
                if (Object.keys(files).length >= maxFiles) break;
            }
            return files;
        }

        function hasFileKeys() {
            var keys = storageKeys();
            for (var i = 0; i < keys.length; i++) {
                if (nameFromFileKey(keys[i])) return true;
            }
            return false;
        }

        function writeFileKey(name, content) {
            try {
                localStorage.setItem(fileStorageKey(name), content == null ? '' : String(content));
                return true;
            } catch (e) {
                onWarning('Could not save ' + name + ' to localStorage (quota or private mode).');
                return false;
            }
        }

        function removeFileKey(name) {
            try {
                localStorage.removeItem(fileStorageKey(name));
            } catch (e) { /* ignore */ }
        }

        function removeFileKeysExcept(keep) {
            var keys = storageKeys();
            for (var i = 0; i < keys.length; i++) {
                var name = nameFromFileKey(keys[i]);
                if (!name || (keep && keep[name] != null)) continue;
                try { localStorage.removeItem(keys[i]); } catch (e) { /* ignore */ }
            }
        }

        function removeLegacyBlob() {
            try { localStorage.removeItem(legacyKey); } catch (e) { /* ignore */ }
        }

        function tabStore(which) {
            try {
                if (which === 'session') {
                    if (typeof sessionStorage === 'undefined') return null;
                    return sessionStorage;
                }
                return localStorage;
            } catch (e) {
                return null;
            }
        }

        function openTabsPayload() {
            var openTabs = [];
            for (var i = 0; i < state.openTabs.length; i++) {
                if (state.files[state.openTabs[i]] != null && openTabs.indexOf(state.openTabs[i]) < 0) {
                    openTabs.push(state.openTabs[i]);
                }
            }
            var active = state.files[state.activeFile] != null ? state.activeFile : (openTabs[0] || '');
            return JSON.stringify({
                activeFile: active,
                openTabs: openTabs
            });
        }

        function writeTabsTo(store, warn) {
            if (!store) return;
            try {
                store.setItem(OPEN_TABS_KEY, openTabsPayload());
            } catch (e) {
                if (warn) onWarning('Could not save open tabs (quota or private mode).');
            }
        }

        function looksLikeOurTabs(raw) {
            try {
                var parsed = JSON.parse(raw);
                return !!(parsed && typeof parsed.activeFile === 'string' && Array.isArray(parsed.openTabs));
            } catch (e) {
                return false;
            }
        }

        function retireBareOpenTabsKey(store) {
            if (!store) return;
            var raw;
            try {
                raw = store.getItem(BARE_OPEN_TABS_KEY);
            } catch (e) {
                return;
            }
            if (!raw || !looksLikeOurTabs(raw)) return;
            try {
                if (!store.getItem(OPEN_TABS_KEY)) store.setItem(OPEN_TABS_KEY, raw);
                store.removeItem(BARE_OPEN_TABS_KEY);
            } catch (e2) { /* ignore */ }
        }

        function writeOpenTabs() {
            var warned = false;
            var stores = [tabStore('session'), tabStore('local')];
            for (var s = 0; s < stores.length; s++) {
                if (!stores[s]) continue;
                writeTabsTo(stores[s], !warned);
                retireBareOpenTabsKey(stores[s]);
                warned = true;
            }
        }

        function rememberSessionTabs() {
            writeTabsTo(tabStore('session'), false);
        }

        function readOpenTabsFrom(store, files) {
            if (!store) return null;
            var raw;
            try {
                raw = store.getItem(OPEN_TABS_KEY);
            } catch (e) {
                return null;
            }
            if (!raw) return null;
            try {
                var parsed = JSON.parse(raw);
                if (!parsed || !Array.isArray(parsed.openTabs)) return null;
                var openTabs = [];
                for (var i = 0; i < parsed.openTabs.length; i++) {
                    var name = parsed.openTabs[i];
                    if (files[name] != null && openTabs.indexOf(name) < 0) openTabs.push(name);
                }
                var active = files[parsed.activeFile] != null ? parsed.activeFile : null;
                if (!openTabs.length && active) openTabs.push(active);
                if (!openTabs.length) return null;
                if (!active || openTabs.indexOf(active) < 0) active = openTabs[0];
                return { activeFile: active, openTabs: openTabs };
            } catch (e2) {
                return null;
            }
        }

        function readOpenTabs(files) {
            return readOpenTabsFrom(tabStore('session'), files) || readOpenTabsFrom(tabStore('local'), files);
        }

        function fallbackTabs(files) {
            var names = Object.keys(files).sort();
            var openTabs = [];
            if (files['hello.py'] != null) openTabs.push('hello.py');
            if (files['main.py'] != null) openTabs.push('main.py');
            if (!openTabs.length && names.length) openTabs.push(names[0]);
            var active = files['hello.py'] != null ? 'hello.py' : openTabs[0];
            return { activeFile: active, openTabs: openTabs };
        }

        function adoptFiles(files, tabs) {
            if (!tabs) tabs = fallbackTabs(files);
            var openTabs = [];
            var requested = tabs.openTabs || [];
            for (var i = 0; i < requested.length; i++) {
                var name = requested[i];
                if (files[name] != null && openTabs.indexOf(name) < 0) openTabs.push(name);
            }
            var active = files[tabs.activeFile] != null ? tabs.activeFile : null;
            if (!openTabs.length) {
                var fallback = fallbackTabs(files);
                openTabs = fallback.openTabs;
                active = fallback.activeFile;
            }
            if (!active || openTabs.indexOf(active) < 0) active = openTabs[0] || '';
            state = {
                schema: SCHEMA,
                version: VERSION,
                files: files,
                activeFile: active,
                openTabs: openTabs,
                cwd: '.',
                stdin: state.stdin || '',
                updatedAt: new Date().toISOString()
            };
        }

        function writeAllFiles(files) {
            var names = Object.keys(files);
            for (var i = 0; i < names.length; i++) {
                writeFileKey(names[i], files[names[i]]);
            }
        }

        function migrateLegacyBlob() {
            var raw;
            try {
                raw = localStorage.getItem(legacyKey);
            } catch (e) {
                return;
            }
            if (!raw) return;
            if (!hasFileKeys()) {
                try {
                    var parsed = JSON.parse(raw);
                    if (parsed && parsed.files && typeof parsed.files === 'object') {
                        var names = Object.keys(parsed.files);
                        var files = {};
                        for (var i = 0; i < names.length; i++) {
                            if (!isSafeFilename(names[i])) continue;
                            var text = parsed.files[names[i]] == null ? '' : String(parsed.files[names[i]]);
                            if (byteLength(text) > maxFileBytes) continue;
                            files[names[i]] = text;
                            if (Object.keys(files).length >= maxFiles) break;
                        }
                        writeAllFiles(files);
                        if (!localStorage.getItem(OPEN_TABS_KEY) && parsed.openTabs) {
                            localStorage.setItem(OPEN_TABS_KEY, JSON.stringify({
                                activeFile: parsed.activeFile,
                                openTabs: parsed.openTabs
                            }));
                        }
                    }
                } catch (e2) { /* drop the unreadable blob */ }
            }
            removeLegacyBlob();
        }

        function repairOpenTabs() {
            state.openTabs = state.openTabs.filter(function (name) {
                return state.files[name] != null;
            });
            if (state.files[state.activeFile] == null) {
                state.activeFile = state.openTabs[0] || Object.keys(state.files).sort()[0] || '';
            }
            if (state.activeFile && state.openTabs.indexOf(state.activeFile) < 0) {
                state.openTabs.unshift(state.activeFile);
            }
        }

        function installWorkspace(ws) {
            adoptFiles(ws.files, { activeFile: ws.activeFile, openTabs: ws.openTabs });
            writeAllFiles(state.files);
            removeFileKeysExcept(state.files);
            removeLegacyBlob();
            writeOpenTabs();
            notify();
            return state;
        }

        function applyDefaultWorkspace() {
            return buildDefaultWorkspace()
                .then(function (ws) {
                    return installWorkspace(ws);
                })
                .catch(function (err) {
                    onWarning((err && err.message) || 'Could not load seed files; using main.py only.');
                    return installWorkspace(emptyDefaultWorkspace());
                });
        }

        function load() {
            try {
                migrateLegacyBlob();
                retireBareOpenTabsKey(tabStore('session'));
                retireBareOpenTabsKey(tabStore('local'));
                var files = readFileMap();
                if (Object.keys(files).length) {
                    adoptFiles(files, readOpenTabs(files) || fallbackTabs(files));
                    rememberSessionTabs();
                    notify();
                    return Promise.resolve(state);
                }
            } catch (e) {
                onWarning('Could not read localStorage; restored defaults.');
            }
            return applyDefaultWorkspace();
        }

        function reset() {
            return applyDefaultWorkspace();
        }

        function getState() {
            return cloneState();
        }

        function listFiles() {
            return Object.keys(state.files).sort();
        }

        function getFile(name) {
            return state.files[name] != null ? state.files[name] : null;
        }

        function setFileContent(name, content) {
            if (!isSafeFilename(name)) {
                return { ok: false, error: 'Invalid filename: ' + name };
            }
            if (!(name in state.files)) {
                return { ok: false, error: 'File not found: ' + name };
            }
            content = content == null ? '' : String(content);
            if (byteLength(content) > maxFileBytes) {
                return {
                    ok: false,
                    error: 'File exceeds size limit (' + maxFileBytes + ' bytes): ' + name
                };
            }
            if (state.files[name] === content) return { ok: true };
            state.files[name] = content;
            writeFileKey(name, content);
            notify();
            return { ok: true };
        }

        function createFile(name, content) {
            name = (name || '').trim();
            if (!isSafeFilename(name)) {
                return { ok: false, error: 'Invalid filename. Use letters, numbers, ., _, -' };
            }
            if (name in state.files) {
                return { ok: false, error: 'File already exists: ' + name };
            }
            if (Object.keys(state.files).length >= maxFiles) {
                return { ok: false, error: 'Too many files (max ' + maxFiles + ')' };
            }
            content = content == null ? '' : String(content);
            if (byteLength(content) > maxFileBytes) {
                return { ok: false, error: 'File exceeds size limit' };
            }
            state.files[name] = content;
            if (state.openTabs.indexOf(name) < 0) state.openTabs.push(name);
            state.activeFile = name;
            writeFileKey(name, content);
            writeOpenTabs();
            notify();
            return { ok: true, name: name };
        }

        /** Create or overwrite a file (used by upload). */
        function putFile(name, content, options) {
            options = options || {};
            name = (name || '').trim();
            if (!isSafeFilename(name)) {
                return { ok: false, error: 'Invalid filename. Use letters, numbers, ., _, -' };
            }
            content = content == null ? '' : String(content);
            if (byteLength(content) > maxFileBytes) {
                return {
                    ok: false,
                    error: 'File exceeds size limit (' + maxFileBytes + ' bytes): ' + name
                };
            }
            var existed = name in state.files;
            if (!existed && Object.keys(state.files).length >= maxFiles) {
                return { ok: false, error: 'Too many files (max ' + maxFiles + ')' };
            }
            var tabsBefore = state.openTabs.slice();
            var activeBefore = state.activeFile;
            state.files[name] = content;
            if (options.activate !== false) {
                if (state.openTabs.indexOf(name) < 0) state.openTabs.push(name);
                state.activeFile = name;
            }
            writeFileKey(name, content);
            if (activeBefore !== state.activeFile || tabsBefore.length !== state.openTabs.length) {
                writeOpenTabs();
            }
            notify();
            return { ok: true, name: name, overwritten: existed };
        }

        function deleteFile(name) {
            if (!(name in state.files)) {
                return { ok: false, error: 'File not found: ' + name };
            }
            if (Object.keys(state.files).length <= 1) {
                return { ok: false, error: 'Cannot delete the last file' };
            }
            delete state.files[name];
            state.openTabs = state.openTabs.filter(function (t) {
                return t !== name;
            });
            if (state.activeFile === name) {
                state.activeFile = state.openTabs[0] || Object.keys(state.files).sort()[0];
                if (state.openTabs.indexOf(state.activeFile) < 0) {
                    state.openTabs.push(state.activeFile);
                }
            }
            removeFileKey(name);
            writeOpenTabs();
            notify();
            return { ok: true };
        }

        function renameFile(oldName, newName) {
            newName = (newName || '').trim();
            if (!(oldName in state.files)) {
                return { ok: false, error: 'File not found: ' + oldName };
            }
            if (!isSafeFilename(newName)) {
                return { ok: false, error: 'Invalid filename' };
            }
            if (newName !== oldName && newName in state.files) {
                return { ok: false, error: 'File already exists: ' + newName };
            }
            if (newName === oldName) return { ok: true, name: newName };
            state.files[newName] = state.files[oldName];
            delete state.files[oldName];
            state.openTabs = state.openTabs.map(function (t) {
                return t === oldName ? newName : t;
            });
            if (state.activeFile === oldName) state.activeFile = newName;
            writeFileKey(newName, state.files[newName]);
            removeFileKey(oldName);
            writeOpenTabs();
            notify();
            return { ok: true, name: newName };
        }

        function setActiveFile(name) {
            if (!(name in state.files)) {
                return { ok: false, error: 'File not found: ' + name };
            }
            state.activeFile = name;
            if (state.openTabs.indexOf(name) < 0) state.openTabs.push(name);
            writeOpenTabs();
            notify();
            return { ok: true };
        }

        function closeTab(name) {
            if (state.openTabs.length <= 1 && state.openTabs[0] === name) {
                return { ok: false, error: 'Cannot close the last tab' };
            }
            var idx = state.openTabs.indexOf(name);
            if (idx < 0) return { ok: true };
            state.openTabs.splice(idx, 1);
            if (state.activeFile === name) {
                state.activeFile = state.openTabs[Math.max(0, idx - 1)];
            }
            writeOpenTabs();
            notify();
            return { ok: true };
        }

        function setStdin(text) {
            state.stdin = text == null ? '' : String(text);
            notify();
        }

        function getStdin() {
            return state.stdin || '';
        }

        function getCwd() {
            return '.';
        }

        function resolvePath(path) {
            path = (path == null || path === '') ? '.' : String(path).trim();
            if (path === '.' || path === './' || path === '') return '.';
            path = path.replace(/^\.\//, '');
            if (path.charAt(0) === '/' || path.indexOf('..') >= 0 || path.indexOf('/') >= 0) {
                return null;
            }
            return path;
        }

        function mergeHarvested(harvested) {
            if (!harvested || typeof harvested !== 'object') return [];
            var merged = [];
            var names = Object.keys(harvested);
            for (var i = 0; i < names.length; i++) {
                var name = names[i];
                if (!isSafeFilename(name)) continue;
                var content = harvested[name] == null ? '' : String(harvested[name]);
                if (byteLength(content) > maxFileBytes) {
                    onWarning('Skipped oversized harvested file: ' + name);
                    continue;
                }
                if (!(name in state.files)) {
                    if (Object.keys(state.files).length >= maxFiles) {
                        onWarning('Workspace full; could not add ' + name);
                        continue;
                    }
                    state.files[name] = content;
                    writeFileKey(name, content);
                    merged.push(name);
                } else if (state.files[name] !== content) {
                    state.files[name] = content;
                    writeFileKey(name, content);
                    merged.push(name);
                }
            }
            if (merged.length) notify();
            return merged;
        }

        function publishExternal() {
            onExternal(cloneState());
            return true;
        }

        /**
         * Another tab wrote one localStorage key. File keys update this tab.
         * open_tabs is ignored here; it is read only when a browser tab loads.
         */
        function applyStorageEvent(key, newValue) {
            if (!key || key === OPEN_TABS_KEY || key === legacyKey) return false;
            var name = nameFromFileKey(key);
            if (!name) return false;
            if (newValue == null) {
                if (!(name in state.files)) return false;
                delete state.files[name];
                repairOpenTabs();
                return publishExternal();
            }
            var content = String(newValue);
            if (byteLength(content) > maxFileBytes) {
                onWarning('Skipped oversized file: ' + name);
                return false;
            }
            if (!(name in state.files) && Object.keys(state.files).length >= maxFiles) {
                onWarning('Workspace full; could not add ' + name);
                return false;
            }
            if (state.files[name] === content) return false;
            state.files[name] = content;
            return publishExternal();
        }

        /** Catch up file keys after a missed storage event. Does not read open_tabs. */
        function refreshFilesFromStorage() {
            var files = readFileMap();
            var oldNames = Object.keys(state.files);
            var newNames = Object.keys(files);
            var changed = oldNames.length !== newNames.length;
            if (!changed) {
                for (var i = 0; i < oldNames.length; i++) {
                    if (files[oldNames[i]] !== state.files[oldNames[i]]) {
                        changed = true;
                        break;
                    }
                }
            }
            if (!changed) return false;
            state.files = files;
            repairOpenTabs();
            return publishExternal();
        }

        function flushPersist() {
            if (state.activeFile && state.files[state.activeFile] != null) {
                writeFileKey(state.activeFile, state.files[state.activeFile]);
            }
        }

        return {
            load: load,
            reset: reset,
            getState: getState,
            listFiles: listFiles,
            getFile: getFile,
            setFileContent: setFileContent,
            createFile: createFile,
            putFile: putFile,
            deleteFile: deleteFile,
            renameFile: renameFile,
            setActiveFile: setActiveFile,
            closeTab: closeTab,
            setStdin: setStdin,
            getStdin: getStdin,
            getCwd: getCwd,
            resolvePath: resolvePath,
            mergeHarvested: mergeHarvested,
            flushPersist: flushPersist,
            applyStorageEvent: applyStorageEvent,
            refreshFilesFromStorage: refreshFilesFromStorage,
            isSafeFilename: isSafeFilename
        };
    }

    global.PythonShellWorkspace = {
        create: createWorkspace,
        isSafeFilename: isSafeFilename,
        SCHEMA: SCHEMA,
        VERSION: VERSION,
        FILE_PREFIX: FILE_PREFIX,
        OPEN_TABS_KEY: OPEN_TABS_KEY
    };
})(typeof window !== 'undefined' ? window : self);
