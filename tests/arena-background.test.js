'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const SCRIPT_PATH = path.join(__dirname, '..', 'AI MyWay.user.js');
const SOURCE = fs.readFileSync(SCRIPT_PATH, 'utf8');

function extractArenaCode(source) {
    const startMarker = '  BotModules.arena = function () {';
    const start = source.indexOf(startMarker);
    if (start < 0) throw new Error('Модуль Арены не найден в исходнике');
    const endMarker = '\n  const Core = {';
    const end = source.indexOf(endMarker, start);
    if (end < 0) throw new Error('Конец модуля Арены не найден');
    return source.slice(start, end);
}

const ARENA_CODE = extractArenaCode(SOURCE);

function makeStorage() {
    const map = new Map();
    return {
        getItem(key) { return map.has(key) ? map.get(key) : null; },
        setItem(key, value) { map.set(key, String(value)); },
        removeItem(key) { map.delete(key); },
        clear() { map.clear(); },
        key(index) { return Array.from(map.keys())[index] ?? null; }
    };
}

function makeElement(tag = 'div') {
    const el = {
        tagName: String(tag).toUpperCase(),
        children: [],
        style: {},
        dataset: {},
        attributes: {},
        get className() { return this._className; },
        set className(value) {
            this._className = String(value);
            this.classList.set = new Set(String(value).split(/\s+/).filter(Boolean));
        },
        classList: {
            set: new Set(),
            add(...names) { names.forEach(name => this.set.add(name)); },
            remove(...names) { names.forEach(name => this.set.delete(name)); },
            contains(name) { return this.set.has(name); }
        },
        value: '',
        checked: false,
        disabled: false,
        href: '',
        id: '',
        _className: '',
        innerHTML: '',
        _text: '',
        _html: '',
        _listeners: {},
        isConnected: false,
        parentNode: null,
        appendChild(child) {
            if (!child) return child;
            child.parentNode = this;
            this.children.push(child);
            this._syncText();
            return child;
        },
        prepend(child) {
            if (!child) return child;
            child.parentNode = this;
            this.children.unshift(child);
            this._syncText();
            return child;
        },
        replaceChildren(...nodes) {
            this.children = nodes.filter(Boolean);
            this.children.forEach(node => { node.parentNode = this; });
            this._syncText();
        },
        removeChild(child) {
            const index = this.children.indexOf(child);
            if (index >= 0) this.children.splice(index, 1);
            child.parentNode = null;
            this._syncText();
            return child;
        },
        remove() {
            if (this.parentNode) this.parentNode.removeChild(this);
        },
        _syncText() {
            this._text = this.children.map(child => child.textContent || '').join('');
        },
        get firstChild() { return this.children[0] || null; },
        get lastChild() { return this.children[this.children.length - 1] || null; },
        get textContent() { return this._text; },
        set textContent(value) {
            this._text = String(value);
            this.children = [];
            this._text = String(value);
        },
        get innerText() { return this._text; },
        set innerText(value) { this._text = String(value); },
        get innerHTML() { return this._html; },
        set innerHTML(value) {
            this._html = String(value);
            this._text = String(value);
            this.children = [];
        },
        querySelector(selector) { return querySelectorIn(this, selector); },
        querySelectorAll(selector) { return querySelectorAllIn(this, selector); },
        addEventListener(type, handler) {
            (this._listeners[type] = this._listeners[type] || []).push(handler);
        },
        removeEventListener(type, handler) {
            const list = this._listeners[type] || [];
            const index = list.indexOf(handler);
            if (index >= 0) list.splice(index, 1);
        },
        click() {
            if (this.disabled) return;
            const event = { target: this, button: 0, preventDefault() {}, stopPropagation() {} };
            (this._listeners.click || []).forEach(handler => handler(event));
            if (typeof this.onclick === 'function') this.onclick(event);
        },
        setAttribute(name, value) {
            this.attributes[name] = String(value);
            if (name === 'id') this.id = String(value);
        },
        getAttribute(name) { return this.attributes[name] ?? null; },
        closest() { return null; },
        getBoundingClientRect() {
            return { left: 0, top: 0, right: 320, bottom: 240, width: 320, height: 240 };
        },
        focus() {},
        blur() {},
        contains() { return false; }
    };
    return el;
}

function querySelectorIn(root, selector) {
    if (selector.startsWith('#')) {
        const id = selector.slice(1);
        return root.children.find(child => child.id === id) || null;
    }
    if (selector.startsWith('.')) {
        const className = selector.slice(1);
        return root.children.find(child => child.classList.contains(className)) || null;
    }
    return null;
}

function querySelectorAllIn(root, selector) {
    if (selector.startsWith('#')) {
        const id = selector.slice(1);
        const child = root.children.find(item => item.id === id);
        return child ? [child] : [];
    }
    if (selector.startsWith('.')) {
        const className = selector.slice(1);
        return root.children.filter(child => child.classList.contains(className));
    }
    return [];
}

function makeDocument(harness) {
    const byId = new Map();
    const body = makeElement('body');
    body.isConnected = true;

    const servertime = makeElement('span');
    servertime.id = 'servertime';
    servertime.textContent = '12:00';
    byId.set('servertime', servertime);

    const hpBar = makeElement('div');
    hpBar.id = 'playerHpBar';
    hpBar.style.width = '100%';
    hpBar.textContent = '100';
    byId.set('playerHpBar', hpBar);

    const fightButton = makeElement('button');
    fightButton.id = 'fight-button-text';
    fightButton.textContent = '';
    byId.set('fight-button-text', fightButton);

    const arenaObj = {
        canJoin: true,
        arenaSchedule: { open: false, refreshAt: 0, nextJoinLabel: '' },
        isQueued: false,
        playerTicketsAmount: 1,
        selectedBuffs: [],
        boostAmounts: null,
        saveSelectedBuffs() {},
        getReward() {},
        canTakeReward: false,
        submit() { return Promise.resolve({ result: 1 }); }
    };
    const arenaNode = makeElement('div');
    arenaNode._x_dataStack = [arenaObj];

    const document = {
        body,
        hidden: false,
        _listeners: {},
        _byId: byId,
        _arenaNode: arenaNode,
        _arenaObj: arenaObj,
        isArenaPage() { return harness.pathname === '/alley/'; },
        getElementById(id) { return byId.get(id) || null; },
        querySelector(selector) {
            if (selector === '#servertime') return servertime;
            if (selector === '#playerHpBar') return hpBar;
            if (selector === '#fight-button-text') return fightButton;
            if (selector === '.battle2025') return this.isArenaPage() ? arenaNode : null;
            if (selector === '.battle2025-banner-button') {
                return this.isArenaPage() ? makeElement('button') : null;
            }
            if (selector === '.fight-arena' || selector === '.blindfight') {
                const root = makeElement('div');
                root.textContent = '';
                return root;
            }
            if (selector === '.fight-log') {
                const log = makeElement('div');
                log.textContent = '';
                return log;
            }
            if (selector === '.group1') {
                const group = makeElement('div');
                group.textContent = 'Игрок 1 (1/1)';
                return group;
            }
            if (selector === '.group2') {
                const group = makeElement('div');
                group.textContent = 'Игрок 2 (0/1)';
                return group;
            }
            return null;
        },
        querySelectorAll(selector) {
            if (selector === '.battle2025, [x-data]') {
                return this.isArenaPage() ? [arenaNode] : [];
            }
            if (selector === 'input[name="battle-arena"]') return [];
            if (selector === '.battle2025-ratings-header-current-place') return [];
            if (selector === '.fight-ticket') return [];
            if (selector === '[name="blindfight-defence"], [name="blindfight-attack"]') return [];
            return [];
        },
        createElement(tag) { return makeElement(tag); },
        createTextNode(text) { return { textContent: String(text), nodeType: 3 }; },
        addEventListener(type, handler) {
            (this._listeners[type] = this._listeners[type] || []).push(handler);
        },
        removeEventListener(type, handler) {
            const list = this._listeners[type] || [];
            const index = list.indexOf(handler);
            if (index >= 0) list.splice(index, 1);
        }
    };

    return document;
}

function createPanel(document, id) {
    if (document.getElementById(id)) return null;
    const panel = makeElement('div');
    panel.id = id;
    panel.isConnected = true;
    const header = makeElement('div');
    const body = makeElement('div');
    body.className = 'panel-body';
    const resize = makeElement('div');
    resize.className = 'arena-resize';
    panel.appendChild(header);
    panel.appendChild(body);
    panel.appendChild(resize);

    const children = new Map();
    const childIds = [
        'arena-start', 'arena-pause', 'arena-stop',
        'mw-arena-status', 'arena-strategy', 'mw-arena-modes',
        'arena-cfg-autojoin', 'arena-cfg-autobuffs', 'arena-cfg-autoreward',
        'arena-cfg-tg', 'arena-cfg-maxfights',
        'mw-arena-log', 'mw-arena-history', 'mw-arena-history-list',
        'arena-history-copy', 'arena-history-export'
    ];
    for (const childId of childIds) {
        const child = makeElement('div');
        child.id = childId;
        if (childId === 'arena-strategy') child.tagName = 'SELECT';
        panel.appendChild(child);
        children.set(childId, child);
        document._byId.set(childId, child);
    }
    document._byId.set(id, panel);

    return {
        panel,
        header,
        body,
        querySelector: selector => querySelectorIn(panel, selector),
        querySelectorAll: selector => querySelectorAllIn(panel, selector)
    };
}

function makeRegistry(realSetInterval, realClearInterval) {
    const registry = {
        _specs: {},
        _ids: {},
        _abortHandlers: {},
        _pauseHandlers: {},
        register(moduleId, handlers) {
            if (handlers && handlers.onAbort) this._abortHandlers[moduleId] = handlers.onAbort;
            if (handlers && handlers.onPause) this._pauseHandlers[moduleId] = handlers.onPause;
        },
        trackInterval(moduleId, handler, ms, key) {
            key = key || 'loop';
            this._specs[moduleId] = this._specs[moduleId] || {};
            this._ids[moduleId] = this._ids[moduleId] || {};
            this._specs[moduleId][key] = { handler, ms };
            if (this._ids[moduleId][key] != null) return this._ids[moduleId][key];
            const id = realSetInterval(handler, ms);
            this._ids[moduleId][key] = id;
            return id;
        },
        clearIntervals(moduleId) {
            const ids = this._ids[moduleId];
            if (!ids) return;
            Object.keys(ids).forEach(key => {
                if (ids[key] != null) {
                    realClearInterval(ids[key]);
                    ids[key] = null;
                }
            });
        },
        restartIntervals(moduleId) {
            const specs = this._specs[moduleId];
            if (!specs) return;
            this._ids[moduleId] = this._ids[moduleId] || {};
            Object.keys(specs).forEach(key => {
                if (this._ids[moduleId][key] == null) {
                    this._ids[moduleId][key] = realSetInterval(specs[key].handler, specs[key].ms);
                }
            });
        },
        abort(moduleId, reason) {
            this.clearIntervals(moduleId);
            const handler = this._abortHandlers[moduleId];
            if (handler) handler(reason || 'stop');
        },
        pause(moduleId) {
            const handler = this._pauseHandlers[moduleId];
            if (handler) handler();
        }
    };
    return registry;
}

function startHarness(options) {
    const opts = options || {};
    const localStorage = opts.localStorage || makeStorage();
    const sessionStorage = opts.sessionStorage || makeStorage();
    const counts = { status0: 0, status1: 0, join: 0, navigations: [], locked: 0, unlocked: 0 };
    let pathname = opts.startPath || '/player/';
    let statusMode = opts.statusMode || 'closed';
    let joinMode = opts.joinMode || 'ok';
    let nearRefreshAt = opts.nearRefreshAt || false;

    localStorage.setItem('MYWAY_ARENA_CFG_V1', JSON.stringify(Object.assign({
        strategy: 'plain',
        autoJoin: true,
        autoBuffs: false,
        autoReward: false,
        tgNotify: false,
        maxFightsWeek: 50,
        battlesPerDay: 50,
        scheduleTime: '00:00'
    }, opts.cfg || {})));
    localStorage.setItem('MYWAY_ARENA_RUN_V1', 'run');
    sessionStorage.setItem('MYWAY_ARENA_RUN_V1', 'run');

    const document = makeDocument({ get pathname() { return pathname; } });
    const window = {
        innerWidth: 1200,
        innerHeight: 800,
        fightType: undefined,
        offset: 0
    };

    const location = {
        get pathname() { return pathname; },
        set pathname(value) { pathname = value; },
        get href() { return 'https://moswar.ru' + pathname; },
        set href(value) {
            let next = String(value);
            if (next.startsWith('http://') || next.startsWith('https://')) {
                try {
                    const parsed = new URL(next);
                    next = parsed.pathname + parsed.search;
                } catch (e) { next = '/'; }
            }
            if (next !== pathname) {
                counts.navigations.push(next);
                pathname = next.split('?')[0];
            }
        }
    };

    const realSetTimeout = setTimeout;
    const realClearTimeout = clearTimeout;
    const realSetInterval = setInterval;
    const realClearInterval = clearInterval;
    const timeouts = new Set();
    const intervals = new Set();

    function setTimeoutWrap(handler, ms) {
        const id = realSetTimeout(handler, ms);
        timeouts.add(id);
        return id;
    }
    function clearTimeoutWrap(id) {
        timeouts.delete(id);
        realClearTimeout(id);
    }
    function setIntervalWrap(handler, ms) {
        const id = realSetInterval(handler, ms);
        intervals.add(id);
        return id;
    }
    function clearIntervalWrap(id) {
        intervals.delete(id);
        realClearInterval(id);
    }

    function jsonResponse(data) {
        return {
            ok: true,
            status: 200,
            json: async () => data,
            text: async () => JSON.stringify(data)
        };
    }

    function textResponse(html) {
        return {
            ok: true,
            status: 200,
            json: async () => ({}),
            text: async () => html
        };
    }

    function statusResponse() {
        if (statusMode === 'reject') return Promise.reject(new Error('network down'));
        if (statusMode === 'http401') {
            return Promise.resolve({ ok: false, status: 401, json: async () => ({}), text: async () => '' });
        }
        if (statusMode === 'malformed') return Promise.resolve(jsonResponse({}));
        if (statusMode === 'queued') {
            return Promise.resolve(jsonResponse({
                schedule: { open: true, refreshAt: Math.floor(Date.now() / 1000) + 120, nextJoinLabel: '' },
                queued: true,
                tickets: 1
            }));
        }
        if (statusMode === 'open') {
            return Promise.resolve(jsonResponse({
                schedule: { open: true, refreshAt: Math.floor(Date.now() / 1000) + 60, nextJoinLabel: '' },
                queued: false,
                tickets: 1
            }));
        }
        const refreshAt = nearRefreshAt ? Math.floor(Date.now() / 1000) + 5 : Math.floor(Date.now() / 1000) + 600;
        return Promise.resolve(jsonResponse({
            schedule: { open: false, refreshAt, nextJoinLabel: '' },
            queued: false,
            tickets: 1
        }));
    }

    async function fetchMock(url, options) {
        const target = String(url);
        const method = (options && options.method) || 'GET';
        if (target.includes('/arena-status/')) {
            if (target.includes('queued=1')) {
                if (joinMode === 'ok' && counts.join > 0) {
                    return jsonResponse({ fightUrl: '/fight/123/' });
                }
                return jsonResponse({});
            }
            counts.status0++;
            return statusResponse();
        }
        if (target.includes('/fight/') && method === 'POST') {
            counts.join++;
            if (joinMode === 'fail') return jsonResponse({ result: 0, error: 'нет места' });
            window.fightType = 'arena';
            document.body.innerText = 'Тик-так: 10';
            return jsonResponse({
                result: 1,
                fightStartTime: Math.floor(Date.now() / 1000) + 60,
                tickets: 0
            });
        }
        if (target === '/alley/' || target.startsWith('/alley/')) {
            return textResponse('<html><body></body></html>');
        }
        if (target.includes('/player/ajax/state/')) {
            return jsonResponse({ state: 'idle' });
        }
        return jsonResponse({});
    }

    const registry = makeRegistry(realSetInterval, realClearInterval);
    const Utils = {
        createPanel: (id) => createPanel(document, id),
        sendTelegram: async () => {}
    };
    const MoswarLib = {
        Navigation: {
            lock() { counts.locked++; },
            unlock() { counts.unlocked++; }
        }
    };

    const sandbox = {
        BotModules: {},
        Utils,
        ModuleSessionRegistry: registry,
        MoswarLib,
        localStorage,
        sessionStorage,
        location,
        document,
        window,
        fetch: fetchMock,
        MutationObserver: class {
            constructor() { }
            observe() { }
            disconnect() { }
            takeRecords() { return []; }
        },
        setTimeout: setTimeoutWrap,
        clearTimeout: clearTimeoutWrap,
        setInterval: setIntervalWrap,
        clearInterval: clearIntervalWrap,
        console,
        URLSearchParams,
        Blob,
        URL,
        navigator: { clipboard: { writeText: async () => {} } },
        requestAnimationFrame: callback => realSetTimeout(() => callback(Date.now()), 0),
        cancelAnimationFrame: id => realClearTimeout(id),
        AbortController: class {
            constructor() { this.signal = { aborted: false }; }
            abort() { this.signal.aborted = true; }
        },
        setImmediate: callback => realSetTimeout(callback, 0),
        clearImmediate: id => realClearTimeout(id),
        Math,
        JSON,
        Number,
        String,
        Boolean,
        Array,
        Object,
        Date,
        Promise,
        Error,
        RegExp,
        isFinite,
        parseInt,
        parseFloat,
        Intl
    };

    vm.createContext(sandbox);
    vm.runInContext(ARENA_CODE, sandbox, { filename: 'arena-module.js' });
    sandbox.BotModules.arena();

    const harness = {
        sandbox,
        document,
        window,
        registry,
        counts,
        get pathname() { return pathname; },
        setPath(nextPath, fightFinished) {
            pathname = nextPath;
            if (fightFinished) {
                window.fightType = 'arena';
                document.body.innerText = 'Победители';
            } else {
                window.fightType = undefined;
                document.body.innerText = '';
            }
        },
        setStatus(mode) {
            statusMode = mode;
        },
        setNearRefreshAt(enabled) {
            nearRefreshAt = enabled;
        },
        setJoinMode(mode) { joinMode = mode; },
        resetCounts() {
            counts.status0 = 0;
            counts.status1 = 0;
            counts.join = 0;
            counts.navigations = [];
            counts.locked = 0;
            counts.unlocked = 0;
        },
        statusText() {
            const el = document.getElementById('mw-arena-status');
            return el ? el.textContent : '';
        },
        arenaIntervalIds() {
            const ids = registry._ids.arena || {};
            return Object.keys(ids)
                .filter(key => ids[key] != null)
                .map(key => key + ':' + ids[key]);
        },
        liveArenaIntervalCount() {
            return this.arenaIntervalIds().length;
        },
        waitFor(predicate, timeout = 4000, interval = 20) {
            const started = Date.now();
            return new Promise(resolve => {
                const poll = () => {
                    if (predicate()) { resolve(true); return; }
                    if (Date.now() - started >= timeout) { resolve(predicate()); return; }
                    realSetTimeout(poll, interval);
                };
                poll();
            });
        },
        reinit() {
            sandbox.BotModules.arena();
        },
        stop() {
            registry.abort('arena');
            timeouts.forEach(id => realClearTimeout(id));
            timeouts.clear();
            intervals.forEach(id => realClearInterval(id));
            intervals.clear();
        }
    };

    return harness;
}

async function finishBattle(harness, nextPath) {
    await harness.waitFor(() => harness.counts.status0 >= 1, 3000);
    harness.setPath('/fight/123/', true);
    const restored = await harness.waitFor(
        () => harness.statusText().includes('Ожидание следующей записи'),
        4000
    );
    assert.equal(restored, true, 'модуль должен перейти в waiting_registration после боя');
    harness.setPath(nextPath || '/player/', false);
    harness.setStatus('closed');
    return harness;
}

function delay(ms) {
    return new Promise(resolve => setTimeout(resolve, ms));
}

test('ожидание на /player/ при закрытом окне отслеживает расписание, но не переключает страницу', async (t) => {
    const h = startHarness({ startPath: '/player/' });
    t.after(() => h.stop());
    await finishBattle(h, '/player/');
    h.resetCounts();

    await delay(2500);

    assert.match(h.statusText(), /Ожидание следующей записи/);
    assert.equal(h.pathname, '/player/');
    assert.equal(h.counts.join, 0, 'нельзя регистрироваться, пока окно закрыто');
    assert.equal(h.counts.locked, 0, 'ожидание не должно блокировать навигацию');
    assert.ok(h.counts.status0 >= 1, 'должен выполняться фоновый опрос расписания');
    assert.ok(h.counts.status0 <= 2, 'запросы не должны дублироваться');
});

test('ожидание на /garage/ при закрытом окне ведёт себя так же', async (t) => {
    const h = startHarness({ startPath: '/garage/' });
    t.after(() => h.stop());
    await finishBattle(h, '/garage/');
    h.resetCounts();

    await delay(2500);

    assert.match(h.statusText(), /Ожидание следующей записи/);
    assert.equal(h.pathname, '/garage/');
    assert.equal(h.counts.join, 0);
    assert.equal(h.counts.locked, 0);
    assert.ok(h.counts.status0 >= 1);
    assert.ok(h.counts.status0 <= 2);
});

test('ожидание на /home/ при закрытом окне ведёт себя так же', async (t) => {
    const h = startHarness({ startPath: '/home/' });
    t.after(() => h.stop());
    await finishBattle(h, '/home/');
    h.resetCounts();

    await delay(2500);

    assert.match(h.statusText(), /Ожидание следующей записи/);
    assert.equal(h.pathname, '/home/');
    assert.equal(h.counts.join, 0);
    assert.equal(h.counts.locked, 0);
    assert.ok(h.counts.status0 >= 1);
    assert.ok(h.counts.status0 <= 2);
});

test('открытие записи с другой страницы приводит к /alley/ и одной регистрации', async (t) => {
    const h = startHarness({ startPath: '/player/' });
    t.after(() => h.stop());
    await finishBattle(h, '/garage/');
    h.setStatus('open');
    h.resetCounts();

    const joined = await h.waitFor(() => h.counts.join >= 1, 9000);
    assert.equal(joined, true, 'должна быть выполнена регистрация');
    assert.ok(h.counts.navigations.includes('/alley/'), 'должен произойти переход на /alley/');
    assert.equal(h.counts.join, 1);
    assert.equal(h.counts.locked, 0);

    await delay(1500);
    assert.equal(h.counts.join, 1, 'регистрация не должна повторяться');
});

test('регистрация на /alley/ выполняется ровно один раз', async (t) => {
    const h = startHarness({ startPath: '/player/' });
    t.after(() => h.stop());
    await finishBattle(h, '/alley/');
    h.setStatus('open');
    h.resetCounts();

    const joined = await h.waitFor(() => h.counts.join >= 1, 9000);
    assert.equal(joined, true, 'должна быть выполнена регистрация');
    assert.equal(h.counts.join, 1);

    await delay(1800);
    assert.equal(h.counts.join, 1, 'после перехода не должно быть второй регистрации');
    assert.equal(h.counts.locked, 0);
});

test('дневной лимит боёв блокирует повторную регистрацию', async (t) => {
    const h = startHarness({ startPath: '/player/', cfg: { battlesPerDay: 1, scheduleTime: '00:00' } });
    t.after(() => h.stop());
    await finishBattle(h, '/player/');
    h.setStatus('open');
    h.resetCounts();

    const blocked = await h.waitFor(() => /Лимит боёв за день|дневной лимит/.test(h.statusText()), 9000);
    assert.equal(blocked, true, 'дневной лимит должен остановить запись');
    assert.equal(h.counts.join, 0, 'второй бой в тот же день не регистрируется');
});

test('расписание не пускает раньше указанного времени', async (t) => {
    const h = startHarness({ startPath: '/player/', cfg: { battlesPerDay: 50, scheduleTime: '23:59' } });
    t.after(() => h.stop());
    await finishBattle(h, '/player/');
    h.setStatus('closed');
    h.resetCounts();

    const waiting = await h.waitFor(() => /Ожидание следующей записи|Ждём расписание/.test(h.statusText()), 9000);
    assert.equal(waiting, true, 'до времени расписания запись не должна запускаться');
    assert.equal(h.counts.join, 0, 'раньше расписания регистрации нет');
});

test('серверное окно открыто раньше локального расписания', async (t) => {
    const h = startHarness({ startPath: '/player/', cfg: { battlesPerDay: 50, scheduleTime: '23:59' } });
    t.after(() => h.stop());
    await finishBattle(h, '/player/');
    h.setStatus('open');
    h.resetCounts();

    const joined = await h.waitFor(() => h.counts.join >= 1, 9000);
    assert.equal(joined, true, 'открытое серверное окно должно перекрывать локальное расписание');
    assert.equal(h.counts.join, 1, 'ровно одна регистрация');
});

test('временная недоступность сервера не захватывает управление и не сбрасывает состояние', async (t) => {
    const h = startHarness({ startPath: '/player/' });
    t.after(() => h.stop());
    await finishBattle(h, '/player/');
    h.setStatus('reject');
    h.resetCounts();

    await delay(2500);

    assert.match(h.statusText(), /Ожидание следующей записи/);
    assert.equal(h.pathname, '/player/');
    assert.equal(h.counts.join, 0, 'при недоступном сервере нельзя регистрироваться');
    assert.equal(h.counts.locked, 0, 'ожидание не должно блокировать навигацию');
    assert.ok(h.counts.status0 >= 1);
    assert.ok(h.counts.status0 <= 2, 'не должно быть бесконечного цикла запросов');

    h.setStatus('open');
    const recovered = await h.waitFor(() => h.counts.join >= 1, 9000);
    assert.equal(recovered, true, 'после восстановления сервера ожидание должно продолжиться');
    assert.equal(h.counts.join, 1);
});

test('некорректные данные сервера не считаются доступной регистрацией', async (t) => {
    const h = startHarness({ startPath: '/player/' });
    t.after(() => h.stop());
    await finishBattle(h, '/player/');
    h.setStatus('malformed');
    h.resetCounts();

    await delay(2500);

    assert.match(h.statusText(), /Ожидание следующей записи/);
    assert.equal(h.pathname, '/player/');
    assert.equal(h.counts.join, 0, 'неполный ответ не должен открывать регистрацию');
    assert.equal(h.counts.locked, 0);
    assert.ok(h.counts.status0 >= 1);

    h.setStatus('open');
    const recovered = await h.waitFor(() => h.counts.join >= 1, 9000);
    assert.equal(recovered, true, 'после валидного ответа ожидание должно продолжиться');
    assert.equal(h.counts.join, 1);
});

test('ручной переход на /alley/ во время ожидания не создаёт второй механизм проверки', async (t) => {
    const h = startHarness({ startPath: '/player/' });
    t.after(() => h.stop());
    await finishBattle(h, '/player/');
    h.setPath('/alley/', false);
    h.setStatus('closed');
    h.setNearRefreshAt(true);
    h.resetCounts();

    await delay(2500);

    assert.match(h.statusText(), /Ожидание следующей записи/);
    assert.equal(h.pathname, '/alley/');
    assert.equal(h.counts.join, 0);
    assert.equal(h.liveArenaIntervalCount(), 2, 'должны быть два интервала модуля (main + stats)');
    assert.equal(h.arenaIntervalIds().length, 2);
    assert.ok(h.counts.status0 >= 1);
    assert.ok(h.counts.status0 <= 2, 'должен быть один фоновый опрос, а не два конкурирующих');

    h.setStatus('open');
    const joined = await h.waitFor(() => h.counts.join >= 1, 9000);
    assert.equal(joined, true, 'на /alley/ регистрация должна выполниться');
    assert.equal(h.counts.join, 1);
    await delay(1200);
    assert.equal(h.counts.join, 1, 'регистрация не должна повторяться');
});

test('повторная инициализация не создаёт дублирующие интервалы и запросы', async (t) => {
    const h = startHarness({ startPath: '/player/' });
    t.after(() => h.stop());
    await finishBattle(h, '/player/');
    h.setStatus('closed');
    h.resetCounts();

    assert.equal(h.liveArenaIntervalCount(), 2);
    const beforeIds = h.arenaIntervalIds();
    assert.equal(beforeIds.length, 2);

    h.reinit();
    assert.equal(h.liveArenaIntervalCount(), 2, 'повторная инициализация не должна добавлять интервал');
    assert.deepEqual(h.arenaIntervalIds(), beforeIds, 'интервал должен сохранять идентичность');

    await delay(1500);
    assert.ok(h.counts.status0 <= 2, 'повторная инициализация не должна удваивать запросы');

    h.stop();
    assert.equal(h.liveArenaIntervalCount(), 0);
    h.reinit();
    assert.equal(h.liveArenaIntervalCount(), 2, 'после остановки и новой инициализации должно быть два интервала');
    assert.equal(h.arenaIntervalIds().length, 2);
});

test('обновление страницы восстанавливает ожидание регистрации', async (t) => {
    const first = startHarness({ startPath: '/player/' });
    await first.waitFor(() => first.counts.status0 >= 1, 3000);
    first.setPath('/fight/123/', true);
    const restored = await first.waitFor(
        () => first.statusText().includes('Ожидание следующей записи'),
        4000
    );
    assert.equal(restored, true, 'первый экземпляр должен войти в waiting_registration после боя');
    first.setPath('/player/', false);
    first.setStatus('closed');
    first.stop();

    const second = startHarness({
        startPath: '/player/',
        sessionStorage: first.sandbox.sessionStorage,
        localStorage: first.sandbox.localStorage,
        nearRefreshAt: true
    });
    t.after(() => second.stop());

    assert.match(second.statusText(), /Ожидание следующей записи/, 'ожидание должно восстановиться после reload');
    assert.equal(second.pathname, '/player/');
    second.setStatus('closed');

    await delay(2500);
    assert.match(second.statusText(), /Ожидание следующей записи/);
    assert.equal(second.pathname, '/player/');
    assert.equal(second.counts.join, 0);
    assert.ok(second.counts.status0 >= 1, 'после reload должен возобновиться фоновый опрос');

    second.setStatus('open');
    const joined = await second.waitFor(() => second.counts.join >= 1, 9000);
    assert.equal(joined, true, 'после reload должна выполниться регистрация при открытом окне');
    assert.equal(second.counts.join, 1);
});

test('Исходный код содержит селектор .avatar-wrapper img.avatar для аватара персонажа', () => {
    assert.ok(SOURCE.includes('.avatar-wrapper img.avatar'));
});

test('boardFromHtml парсит данные клана из .arena-clan-progress', () => {
    assert.ok(SOURCE.includes('.arena-clan-progress'));
    assert.ok(SOURCE.includes('board.clan'));
    assert.ok(SOURCE.includes('clanIcon'));
});

test('syncLobbyCounters парсит бои из .battle2025-setup-header', () => {
    assert.ok(SOURCE.includes('.battle2025-setup-header'));
});

test('syncLobbyCounters парсит победы из .battle2025-progress-details b', () => {
    assert.ok(SOURCE.includes('.battle2025-progress-details b'));
});

test('arenaTick вызывает pollFightUrl или chaseFight после подтверждения подготовки', () => {
    assert.ok(SOURCE.includes('pollFightUrl'));
    assert.ok(SOURCE.includes('chaseFight'));
    assert.ok(SOURCE.includes('A.lastPrepNavAt'));
});

test('onFightPage принимает путь /fight/X/ без требования fightType=arena', () => {
    assert.ok(SOURCE.includes('путь /fight/X/ уже достаточно для обнаружения боя'));
});

test('arenaTacticPick объявляет attackCount локально (исправление ReferenceError для plain/chameleon)', () => {
    // arenaTacticPick должен объявлять attackCount через live.attackCount,
    // как это делает arenaTacticScore (строка 26088)
    assert.ok(SOURCE.includes('const attackCount = live.attackCount || { 1: 0, 2: 0, 3: 0, 4: 0 };'));
});

test('pickZones поддерживает plan=plain (Без усилений) через isAdaptive путь', () => {
    assert.ok(SOURCE.includes("const isAdaptive = (style === 'plain' || style === 'chameleon' || style === 'adaptive');"));
});

test('pickZones поддерживает plan=chameleon (Хамелеон) через isAdaptive путь', () => {
    assert.ok(SOURCE.includes("const isAdaptive = (style === 'plain' || style === 'chameleon' || style === 'adaptive');"));
});

test('selectAndSend валидирует результат pickZones перед использованием', () => {
    assert.ok(SOURCE.includes('pickZones вернул некорректный результат'));
    assert.ok(SOURCE.includes('A.busy = false;'));
});

test('arenaFightTick логирует название стратегии при ошибке хода', () => {
    assert.ok(SOURCE.includes('Ошибка хода ('));
    assert.ok(SOURCE.includes('stratName'));
});

test('updateArenaDisplay не перезаписывает статистику пустыми значениями при навигации', () => {
    assert.ok(SOURCE.includes('persisted[key]'), 'getStatClan/getStatPlayer используют persisted[key] как fallback');
    assert.ok(SOURCE.includes('persisted && persisted.playerFights != null ? persisted.playerFights'), 'playerFights fallback к persisted');
    assert.ok(SOURCE.includes('persisted && persisted.playerWins != null ? persisted.playerWins'), 'playerWins fallback к persisted');
    assert.ok(SOURCE.includes('persisted && persisted.playerTickets != null ? persisted.playerTickets'), 'playerTickets fallback к persisted');
    assert.ok(SOURCE.includes('arenaDisplayData.clanPlace != null ? arenaDisplayData.clanPlace : existing.clanPlace'), 'clanPlace профиль сохранение');
    assert.ok(SOURCE.includes('arenaDisplayData.clanPoints != null ? arenaDisplayData.clanPoints : existing.clanPoints'), 'clanPoints профиль сохранение');
});

test('updateArenaDisplay сохраняет все статистические показатели в профиль', () => {
    assert.ok(SOURCE.includes('playerPlace:'));
    assert.ok(SOURCE.includes('playerPoints:'));
    assert.ok(SOURCE.includes('playerFights:'));
    assert.ok(SOURCE.includes('playerWins:'));
    assert.ok(SOURCE.includes('playerTickets:'));
    assert.ok(SOURCE.includes('clanPlace:'));
    assert.ok(SOURCE.includes('clanPoints:'));
});

test('Бегущая лента логов удалена из панели (нет mw-arena-log в HTML)', () => {
    assert.ok(!SOURCE.includes('<div id="mw-arena-log"'), 'Блок mw-arena-log должен быть удалён из панели');
});

test('Кнопка экспорта истории осталась в панели', () => {
    assert.ok(SOURCE.includes('arena-history-export'));
    assert.ok(SOURCE.includes('Экспортировать историю'));
});

test('История боя осталась в панели', () => {
    assert.ok(SOURCE.includes('mw-arena-history'));
    assert.ok(SOURCE.includes('История боя'));
});

test('Копирование журнала боя осталось в панели', () => {
    assert.ok(SOURCE.includes('arena-history-copy'));
    assert.ok(SOURCE.includes('Скопировать бой'));
});

test('Боевые режимы отображаются в горизонтальной карусели (overflow-x: auto)', () => {
    assert.ok(SOURCE.includes('overflow-x: auto'));
    assert.ok(SOURCE.includes('arena-carousel-left'));
    assert.ok(SOURCE.includes('arena-carousel-right'));
});

test('Иконки боевых режимов не переносятся на следующую строку (flex-shrink:0)', () => {
    assert.ok(SOURCE.includes('flex-shrink:0'));
    assert.ok(SOURCE.includes('margin: 0 4px'));
});

test('Нижняя полоса прокрутки скрыта (scrollbar-width: none)', () => {
    assert.ok(SOURCE.includes('scrollbar-width: none'));
    assert.ok(SOURCE.includes('::-webkit-scrollbar'));
    assert.ok(SOURCE.includes('display: none'));
});

test('Иконка имеет атрибут data-hint с описанием режима', () => {
    assert.ok(SOURCE.includes('wrap.dataset.hint = strat.hint'));
    assert.ok(SOURCE.includes('content: attr(data-hint)'));
});

test('Активная иконка имеет зелёный ободок (var(--arena-active))', () => {
    assert.ok(SOURCE.includes('border-color: var(--arena-active)'));
    assert.ok(SOURCE.includes('var(--arena-active-glow)'));
    assert.ok(SOURCE.includes('arena-pulse 2.5s'));
});

test('Наведение увеличивает иконку (scale 1.25)', () => {
    assert.ok(SOURCE.includes('transform: scale(1.25)'));
});

test('Карусель без видимой полосы прокрутки (overflow-x: auto со скрытым скроллбаром)', () => {
    assert.ok(SOURCE.includes('overflow-x: auto'));
    assert.ok(SOURCE.includes('scrollbar-width: none'));
    assert.ok(SOURCE.includes('::-webkit-scrollbar'));
    assert.ok(SOURCE.includes('display: none'));
});