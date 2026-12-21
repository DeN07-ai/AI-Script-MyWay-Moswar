'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const SCRIPT_PATH = path.join(__dirname, '..', 'AI MyWay DeN.user.js');
const SOURCE = fs.readFileSync(SCRIPT_PATH, 'utf8');

function extractModuleBody(source, name) {
    const marker = name + ': function() {';
    const start = source.indexOf(marker);
    if (start < 0) throw new Error('Module ' + name + ' not found');
    let i = source.indexOf('{', start + marker.length - 1);
    let depth = 0, end = -1, inStr = false, strChar = '', esc = false;
    for (; i < source.length; i++) {
        const ch = source[i];
        if (inStr) { if (esc) esc = false; else if (ch === '\\') esc = true; else if (ch === strChar) inStr = false; continue; }
        if (ch === '"' || ch === "'" || ch === '`') { inStr = true; strChar = ch; continue; }
        if (ch === '{') depth++;
        else if (ch === '}') { depth--; if (depth === 0) { end = i; break; } }
    }
    if (end < 0) throw new Error('Could not close module ' + name);
    return source.slice(start + marker.length, end);
}

class El {
    constructor() {
        this.style = {}; this.classList = { add: () => {}, remove: () => {}, contains: () => false };
        this._inner = ''; this._text = ''; this._attrs = {}; this._checked = false;
        this._value = ''; this._disabled = false; this.children = [];
        this.onclick = null; this.onchange = null; this.oninput = null;
    }
    set innerHTML(v) { this._inner = String(v); }
    get innerHTML() { return this._inner; }
    set textContent(v) { this._text = String(v); }
    get textContent() { return this._text; }
    setAttribute(k, v) { this._attrs[k] = String(v); }
    getAttribute(k) { return k in this._attrs ? this._attrs[k] : null; }
    removeAttribute(k) { delete this._attrs[k]; }
    set checked(v) { this._checked = !!v; }
    get checked() { return this._checked; }
    set value(v) { this._value = String(v); }
    get value() { return this._value; }
    set disabled(v) { this._disabled = !!v; }
    get disabled() { return this._disabled; }
    appendChild(c) { this.children.push(c); return c; }
    insertBefore(c, ref) { this.children.push(c); return c; }
    addEventListener() {}
    removeEventListener() {}
    querySelector() { return null; }
    querySelectorAll() { return []; }
    closest() { return null; }
    get offsetWidth() { return 0; }
    get offsetHeight() { return 0; }
    get offsetParent() { return null; }
    click() { if (typeof this.onclick === 'function') this.onclick(); }
}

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

function createGlobals() {
    const storage = makeStorage();
    const doc = {
        getElementById: (id) => (id === 'tcshop-panel' ? null : new El()),
        querySelector: () => null,
        querySelectorAll: () => [],
        createElement: () => new El(),
        head: new El(), body: new El(),
        addEventListener: () => {}, removeEventListener: () => {}
    };
    const location = { pathname: '/player/', href: 'https://www.moswar.ru/player/' };
    const registeredContracts = [];
    const MyWayModuleContract = function (cfg) {
        registeredContracts.push(cfg);
        return {
            start: async () => true, stop: async () => {},
            requestControl: async () => true, releaseControl: async () => true,
            getState: () => ({}), _handleError: () => {},
            trackInterval: () => {}, trackTimeout: () => {},
            trackAbortController: () => new AbortController(),
            _timers: [], _abortControllers: new Set()
        };
    };
    const CharacterControl = { register: (c) => registeredContracts.push({ __registered: c.moduleId }) };
    const MODULE_PRIORITY = { NORMAL: 1, LOW: 0, HIGH: 2 };
    const ModuleSessionRegistry = { register: () => {} };
    const MoswarLib = { Navigation: { goToUrl: () => {} } };
    const AngryAjax = { goToUrl: () => {} };
    const Utils = {
        createPanel: () => ({ panel: new El(), header: new El(), body: new El() }),
        createModuleSessionControl: (opts) => {
            const session = { running: false, aborted: false, paused: false };
            return {
                session,
                abort: (reason) => { session.aborted = true; session.running = false; session.paused = false; if (opts.onAbort) opts.onAbort(reason); },
                sleep: () => Promise.resolve(),
                isAborted: () => session.aborted,
                waitWhilePaused: async () => {},
                markRunning: (v) => { session.running = v !== false; },
                togglePause: () => { session.paused = !session.paused; if (opts.onPause) opts.onPause(session.paused); },
                clearAsync: () => {}
            };
        },
        sleep: () => Promise.resolve(),
        sendTelegram: async () => {},
        log: () => {}
    };
    const globals = {
        global: {}, window: {}, document: doc, localStorage: storage, sessionStorage: makeStorage(),
        location, Utils, MyWayModuleContract, CharacterControl, MODULE_PRIORITY,
        ModuleSessionRegistry, MoswarLib, AngryAjax, unsafeWindow: {},
        fetch: () => Promise.resolve(new Response(null)),
        DOMParser: class { parseFromString() { return { querySelectorAll: () => [], querySelector: () => null }; } },
        setTimeout, clearTimeout, setInterval, clearInterval, AbortController, Promise, Map, Set, Array, Object,
        String, Number, Boolean, Error, Date, Math, JSON, parseInt, parseFloat, isNaN, isFinite,
        console: { log: () => {}, warn: () => {}, error: () => {} }
    };
    globals.window = globals;
    globals.global = globals;
    return { globals, storage, registeredContracts };
}

function runTcshop(globals) {
    const vm = require('node:vm');
    vm.createContext(globals);
    const body = extractModuleBody(SOURCE, 'tcshop');
    const wrapper = `(function(Utils, MyWayModuleContract, CharacterControl, MODULE_PRIORITY, ModuleSessionRegistry, MoswarLib, AngryAjax, document, localStorage, location, fetch, DOMParser, Math, Date, setTimeout, clearTimeout, setInterval, clearInterval, AbortController, Promise, Array, Object, String, Number, Boolean, Error, console) { ${body} })`;
    const script = new vm.Script(wrapper);
    const fn = script.runInContext(globals);
    return fn(
        globals.Utils, globals.MyWayModuleContract, globals.CharacterControl, globals.MODULE_PRIORITY,
        globals.ModuleSessionRegistry, globals.MoswarLib, globals.AngryAjax, globals.document,
        globals.localStorage, globals.location, globals.fetch, globals.DOMParser, globals.Math,
        globals.Date, globals.setTimeout, globals.clearTimeout, globals.setInterval,
        globals.clearInterval, globals.AbortController, globals.Promise, globals.Array,
        globals.Object, globals.String, globals.Number, globals.Boolean, globals.Error,
        globals.console
    );
}

test('tcshop: модуль загружается без ошибок и регистрирует контракт координатора', () => {
    const { globals, registeredContracts } = createGlobals();
    assert.doesNotThrow(() => runTcshop(globals));
    const tcshopCfg = registeredContracts.find((c) => c && c.moduleId === 'tcshop');
    assert.ok(tcshopCfg, 'tcshop должен зарегистрировать MyWayModuleContract');
    assert.strictEqual(tcshopCfg.name, 'Закупка ТЦ');
    assert.strictEqual(tcshopCfg.coordinator, globals.CharacterControl);
    assert.strictEqual(tcshopCfg.priority, globals.MODULE_PRIORITY.NORMAL);
    assert.ok(Array.isArray(tcshopCfg.incompatibleWith), 'incompatibleWith должен быть массивом');
    assert.strictEqual(tcshopCfg.incompatibleWith.length, 0);
    assert.strictEqual(typeof tcshopCfg.onStart, 'function');
    assert.strictEqual(typeof tcshopCfg.onStop, 'function');
    assert.strictEqual(typeof tcshopCfg.onPause, 'function');
    assert.strictEqual(typeof tcshopCfg.getState, 'function');
});

test('tcshop: остановка/пауза через контракт не выбрасывают ошибки', () => {
    const { globals, registeredContracts } = createGlobals();
    assert.doesNotThrow(() => runTcshop(globals));
    const tcshopCfg = registeredContracts.find((c) => c && c.moduleId === 'tcshop');
    assert.ok(tcshopCfg);
    assert.doesNotThrow(() => tcshopCfg.onStop('user'));
    assert.doesNotThrow(() => tcshopCfg.onPause());
    assert.doesNotThrow(() => tcshopCfg.onResume());
});

test('tcshop: onStart с каталогом и qty создаёт очередь и завершается без ошибок', async () => {
    const { globals, storage, registeredContracts } = createGlobals();
    const catalog = { ts: Date.now(), items: {
        'pharmacy:101': { id: '101', section: 'pharmacy', kind: 'buy', name: 'Витамины', img: '', pay: 'tugriki', price: '50 тугр.', qty: '10', source: 'scan' },
        'pharmacy:102': { id: '102', section: 'pharmacy', kind: 'buy', name: 'Бинт', img: '', pay: 'tugriki', price: '20 тугр.', qty: '5', source: 'scan' },
    }};
    storage.setItem('mw_tcshop_catalog_v1', JSON.stringify(catalog));
    storage.setItem('mw_tcshop_qty_v1', JSON.stringify({ 'pharmacy:101': 3, 'pharmacy:102': 2 }));

    assert.doesNotThrow(() => runTcshop(globals));
    const tcshopCfg = registeredContracts.find((c) => c && c.moduleId === 'tcshop');
    assert.ok(tcshopCfg);

    await tcshopCfg.onStart();
    await new Promise(r => setTimeout(r, 0));
    const state = tcshopCfg.getState();
    assert.ok(typeof state.running === 'boolean', 'getState должен возвращать running');
    assert.ok(typeof state.jobs === 'number', 'getState должен возвращать jobs');
    assert.ok(typeof state.aborted === 'boolean', 'getState должен возвращать aborted');
    assert.ok(typeof state.paused === 'boolean', 'getState должен возвращать paused');
});

test('tcshop: onStop сбрасывает runState в ноль', () => {
    const { globals, registeredContracts } = createGlobals();
    assert.doesNotThrow(() => runTcshop(globals));
    const tcshopCfg = registeredContracts.find((c) => c && c.moduleId === 'tcshop');
    assert.ok(tcshopCfg);
    assert.doesNotThrow(() => tcshopCfg.onStop('user'));
    const state = tcshopCfg.getState();
    assert.strictEqual(state.running, false);
    assert.strictEqual(state.jobs, 0);
});

test('tcshop: пустой каталог — нет задач, onStart не падает', () => {
    const { globals, storage, registeredContracts } = createGlobals();
    storage.setItem('mw_tcshop_catalog_v1', JSON.stringify({ ts: Date.now(), items: {} }));
    storage.setItem('mw_tcshop_qty_v1', JSON.stringify({}));

    assert.doesNotThrow(() => runTcshop(globals));
    const tcshopCfg = registeredContracts.find((c) => c && c.moduleId === 'tcshop');
    assert.ok(tcshopCfg);
    assert.doesNotThrow(() => tcshopCfg.onStart());
});

test('tcshop: панель показывает капитал и итоговую стоимость', () => {
    const { globals, storage, registeredContracts } = createGlobals();
    const catalog = { ts: Date.now(), items: {
        'pharmacy:101': { id: '101', section: 'pharmacy', kind: 'buy', name: 'A', img: '', pay: 'tugriki', price: '2,500 тугр. + 10 руда', qty: '', source: 'scan' },
        'pharmacy:102': { id: '102', section: 'pharmacy', kind: 'buy', name: 'B', img: '', pay: 'ruda', price: '1,000 руда', qty: '', source: 'scan' }
    }};
    storage.setItem('mw_tcshop_catalog_v1', JSON.stringify(catalog));
    storage.setItem('mw_tcshop_qty_v1', JSON.stringify({ 'pharmacy:101': 2, 'pharmacy:102': 3 }));

    const byId = new Map();
    const walletLis = [
        { className: 'tugriki-block', getAttribute: () => 'Монет: 16612196979', querySelector: () => ({ textContent: '16,612,196,979' }) },
        { className: 'ruda-block', getAttribute: () => 'Руды: 145609812', querySelector: () => ({ textContent: '145,609,812' }) },
        { className: 'neft-block', getAttribute: () => 'Нефти: 193977346', querySelector: () => ({ textContent: '193,977,346' }) },
        { className: 'med-block', getAttribute: () => 'Меда: 594', querySelector: () => ({ textContent: '594' }) }
    ];
    globals.document.getElementById = (id) => {
        if (id === 'tcshop-panel') return null;
        if (!byId.has(id)) byId.set(id, new El());
        return byId.get(id);
    };
    globals.document.querySelectorAll = (sel) => (sel === 'ul.wallet li' ? walletLis : []);

    assert.doesNotThrow(() => runTcshop(globals));
    const cfg = registeredContracts.find((c) => c && c.moduleId === 'tcshop');
    assert.ok(cfg);

    const wallet = byId.get('tcshop-wallet').innerHTML;
    const total = byId.get('tcshop-total-cost').textContent;
    assert.ok(!/—/.test(wallet), 'капитал должен отображаться: ' + wallet);
    assert.ok(/Монеты/.test(wallet) && /Руда/.test(wallet) && /Нефть/.test(wallet) && /Мёд/.test(wallet), 'валюты капитала: ' + wallet);
    assert.ok(/5[\s\u00A0]000/.test(total), 'итог по тугр. 5000: ' + total);
    assert.ok(/3[\s\u00A0]020/.test(total), 'итог по руде 3020: ' + total);
    assert.ok(total.includes('тугр.') && total.includes('руда'), 'итог в нескольких валютах: ' + total);
});

test('tcshop: getState возвращает корректную форму до запуска', () => {
    const { globals, registeredContracts } = createGlobals();
    assert.doesNotThrow(() => runTcshop(globals));
    const tcshopCfg = registeredContracts.find((c) => c && c.moduleId === 'tcshop');
    assert.ok(tcshopCfg);
    const state = tcshopCfg.getState();
    assert.strictEqual(state.running, false);
    assert.strictEqual(state.paused, false);
    assert.strictEqual(state.aborted, false);
    assert.strictEqual(state.jobs, 0);
});
