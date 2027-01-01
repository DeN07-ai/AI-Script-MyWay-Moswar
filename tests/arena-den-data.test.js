'use strict';

// Тесты целостности данных DEN (Этап 1, P1):
// - дельта-учёт наблюдений из боевого лога;
// - идемпотентность повторной обработки одного и того же состояния лога;
// - корректность счётчиков профилей противников;
// - восстановление памяти после перезагрузки модуля.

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
    let code = source.slice(start, end);
    // Только для тестов: доступ к внутреннему DEN для проверки журнала решений
    code = code.replace(/\n  \};\s*$/, "\n  if (typeof globalThis !== 'undefined') globalThis.__DEN_TEST = { DEN, BattleTelemetry, stepReconciliation, scanLog, rememberTurn, A }; \n  };\n");
    return code;
}

const ARENA_CODE = extractArenaCode(SOURCE);

const LS_DEN = 'MYWAY_ARENA_DEN_V1';
const LS_LIVE = 'MYWAY_ARENA_LIVE_V1';
const LS_CFG = 'MYWAY_ARENA_CFG_V1';

function makeStorage() {
    const map = new Map();
    return {
        getItem(key) { return map.has(key) ? map.get(key) : null; },
        setItem(key, value) { map.set(key, String(value)); },
        removeItem(key) { map.delete(key); },
        clear() { map.clear(); }
    };
}

function makeElement(tag) {
    const el = {
        tagName: String(tag || 'div').toUpperCase(),
        children: [],
        style: {},
        dataset: {},
        attributes: {},
        value: '',
        checked: false,
        disabled: false,
        id: '',
        innerHTML: '',
        _text: '',
        _listeners: {},
        appendChild(child) { this.children.push(child); return child; },
        prepend(child) { this.children.unshift(child); return child; },
        replaceChildren(...nodes) { this.children = nodes.filter(Boolean); },
        insertBefore(node) { this.children.unshift(node); return node; },
        removeChild(child) {
            const i = this.children.indexOf(child);
            if (i >= 0) this.children.splice(i, 1);
            return child;
        },
        remove() {},
        get textContent() { return this._text; },
        set textContent(value) { this._text = String(value); },
        get innerText() { return this._text; },
        set innerText(value) { this._text = String(value); },
        get classList() {
            const self = this;
            const current = () => (self.className || '').split(/\s+/).filter(Boolean);
            return {
                add(...names) {
                    const cur = current();
                    names.forEach(n => { if (n && !cur.includes(n)) cur.push(n); });
                    self.className = cur.join(' ');
                },
                remove(...names) {
                    self.className = current().filter(n => !names.includes(n)).join(' ');
                },
                contains(name) { return current().includes(name); },
                toggle(name, force) {
                    const has = current().includes(name);
                    const want = force === undefined ? !has : !!force;
                    if (want) this.add(name); else this.remove(name);
                    return want;
                }
            };
        },
        querySelector() { return null; },
        querySelectorAll() { return []; },
        addEventListener(type, handler) {
            (this._listeners[type] = this._listeners[type] || []).push(handler);
        },
        removeEventListener() {},
        setAttribute(name, value) { this.attributes[name] = String(value); if (name === 'id') this.id = String(value); },
        getAttribute(name) { return this.attributes[name] ?? null; },
        closest() { return null; },
        getBoundingClientRect() { return { left: 0, top: 0, right: 320, bottom: 240, width: 320, height: 240 }; },
        focus() {},
        blur() {},
        contains() { return false; },
        dispatchEvent() { return true; },
        click() {}
    };
    return el;
}

const ZONE_NAMES = { 1: 'defence_1', 2: 'defence_2', 3: 'defence_3', 4: 'defence_4' };

function startHarness(options) {
    const opts = options || {};
    const localStorage = opts.localStorage || makeStorage();
    const sessionStorage = opts.sessionStorage || makeStorage();

    localStorage.setItem(LS_CFG, JSON.stringify({
        strategy: 'plain',
        autoJoin: true,
        autoBuffs: false,
        autoReward: false,
        tgNotify: false,
        maxFightsWeek: 50,
        battlesPerDay: 50,
        scheduleTime: '00:00',
        soapAutoExchange: false
    }));
    localStorage.setItem('MYWAY_ARENA_RUN_V1', 'run');
    sessionStorage.setItem('MYWAY_ARENA_RUN_V1', 'run');

    // Боевой лог и элементы страницы боя
    const logEl = makeElement('div');
    const group1 = makeElement('div');
    group1.innerText = 'Боец (1/1)';
    const group2 = makeElement('div');
    group2.innerText = 'Враг (0/1)';
    const fightButton = makeElement('button');
    fightButton.id = 'fight-button-text';
    fightButton.innerText = 'Выбери зону атаки и защиты';
    const servertime = makeElement('span');
    servertime.id = 'servertime';
    servertime.textContent = '12:00';

    // Зоны выбора (input blindfight-attack / blindfight-defence)
    const inputs = [];
    for (let z = 1; z <= 4; z++) {
        const atk = makeElement('input');
        atk._name = 'blindfight-attack';
        atk._value = 'attack_' + z;
        inputs.push(atk);
        const def = makeElement('input');
        def._name = 'blindfight-defence';
        def._value = 'defence_' + z;
        inputs.push(def);
    }

    const byId = new Map();
    byId.set('servertime', servertime);
    byId.set('fight-button-text', fightButton);

    function querySelectorIn(root, selector) {
        if (selector.startsWith('#')) {
            const id = selector.slice(1);
            return root.children.find(child => child.id === id) || null;
        }
        if (selector.startsWith('.')) {
            const className = selector.slice(1);
            return root.children.find(child => (child.className || '').split(/\s+/).includes(className)) || null;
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
            return root.children.filter(child => (child.className || '').split(/\s+/).includes(className));
        }
        return [];
    }

    // Панель создаётся самим модулем через Utils.createPanel (как в боевом скрипте)
    const PANEL_CHILD_IDS = [
        'arena-start', 'arena-pause', 'arena-stop',
        'mw-arena-status', 'arena-strategy', 'mw-arena-modes',
        'arena-cfg-autojoin', 'arena-cfg-autobuffs', 'arena-cfg-autoreward',
        'arena-cfg-tg', 'arena-cfg-maxfights',
        'mw-arena-log', 'mw-arena-history', 'mw-arena-history-list',
        'arena-history-copy', 'arena-history-export'
    ];

    function createPanel(docId) {
        if (byId.get(docId)) return null;
        const panel = makeElement('div');
        panel.id = docId;
        panel.className = 'mw-panel';
        const header = makeElement('div');
        header.className = 'mw-panel-head';
        const body = makeElement('div');
        body.className = 'panel-body';
        const resize = makeElement('div');
        resize.className = 'arena-resize';
        panel.appendChild(header);
        panel.appendChild(body);
        panel.appendChild(resize);
        for (const childId of PANEL_CHILD_IDS) {
            const child = makeElement('div');
            child.id = childId;
            if (childId === 'arena-strategy') child.tagName = 'SELECT';
            panel.appendChild(child);
            byId.set(childId, child);
        }
        panel.querySelector = selector => querySelectorIn(panel, selector);
        panel.querySelectorAll = selector => querySelectorAllIn(panel, selector);
        byId.set(docId, panel);
        return {
            panel,
            header,
            body,
            querySelector: selector => querySelectorIn(panel, selector),
            querySelectorAll: selector => querySelectorAllIn(panel, selector)
        };
    }

    const document = {
        body: makeElement('body'),
        hidden: false,
        _listeners: {},
        getElementById(id) { return byId.get(id) || null; },
        querySelector(selector) {
            if (selector === '.fight-log') return logEl;
            if (selector === '.group1') return group1;
            if (selector === '.group2') return group2;
            if (selector === '#fight-button-text') return fightButton;
            if (selector === '#servertime') return servertime;
            const m = String(selector).match(/^input\[name="(blindfight-(?:attack|defence))"\]\[value="([^"]+)"\]$/);
            if (m) {
                return inputs.find(el => el._name === m[1] && el._value === m[2]) || null;
            }
            return null;
        },
        querySelectorAll(selector) {
            const sel = String(selector);
            if (sel === '[name="blindfight-defence"], [name="blindfight-attack"]') return inputs;
            const checked = sel.match(/^\[name="(blindfight-(?:attack|defence))"\]:checked$/);
            if (checked) return inputs.filter(el => el._name === checked[1] && el.checked);
            return [];
        },
        createElement(tag) { return makeElement(tag); },
        createTextNode(text) { return { textContent: String(text), nodeType: 3 }; },
        addEventListener(type, handler) {
            (this._listeners[type] = this._listeners[type] || []).push(handler);
        },
        removeEventListener() {}
    };

    const location = { pathname: '/fight/123/' };

    const registry = {
        _specs: {},
        _handlers: {},
        register(moduleId, handlers) { this._handlers[moduleId] = handlers || {}; },
        trackInterval(moduleId, handler, ms, key) {
            key = key || 'loop';
            this._specs[moduleId] = this._specs[moduleId] || {};
            this._specs[moduleId][key] = { handler, ms };
            return key;
        },
        clearIntervals() {},
        restartIntervals() {},
        abort() {},
        pause() {}
    };

    const window = {
        innerWidth: 1200,
        innerHeight: 800,
        addEventListener() {},
        removeEventListener() {}
    };

    const sandbox = {
        BotModules: {},
        Utils: {
            createPanel: (id) => createPanel(id),
            sendTelegram: async () => {}
        },
        ModuleSessionRegistry: registry,
        MoswarLib: { Navigation: { lock() {}, unlock() {} } },
        localStorage,
        sessionStorage,
        location,
        document,
        window,
        fetch: async () => ({ ok: true, status: 200, json: async () => ({}), text: async () => '{}' }),
        MutationObserver: class {
            constructor() {}
            observe() {}
            disconnect() {}
            takeRecords() { return []; }
        },
        setTimeout,
        clearTimeout,
        setInterval: () => 0,
        clearInterval,
        console: { log() {}, warn() {}, error() {} },
        URLSearchParams,
        Blob,
        URL,
        navigator: { clipboard: { writeText: async () => {} } },
        requestAnimationFrame: callback => setTimeout(() => callback(Date.now()), 0),
        cancelAnimationFrame: id => clearTimeout(id),
        AbortController: class {
            constructor() { this.signal = { aborted: false }; }
            abort() { this.signal.aborted = true; }
        },
        Event: class {
            constructor(type, init) { this.type = type; this.bubbles = !!(init && init.bubbles); }
        },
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
        Set,
        Map,
        isFinite,
        isNaN,
        parseInt,
        parseFloat,
        Intl
    };

    vm.createContext(sandbox);
    vm.runInContext(ARENA_CODE, sandbox, { filename: 'arena-module.js' });
    sandbox.BotModules.arena();

    const harness = {
        sandbox,
        localStorage,
        sessionStorage,
        registry,
        setLog(text) { logEl.innerText = text; },
        readLog() { return logEl.innerText; },
        logElRef() { return logEl; },
        sbLogEl() { return h.sandbox.document.querySelector('.fight-log'); },
        denMemory() {
            try { return JSON.parse(localStorage.getItem(LS_DEN) || 'null'); } catch (e) { return null; }
        },
        live() {
            try { return JSON.parse(sessionStorage.getItem(LS_LIVE) || 'null'); } catch (e) { return null; }
        },
        profile(name) {
            const mem = harness.denMemory();
            return mem && mem.opponents ? mem.opponents[name] || null : null;
        },
        _primed: false,
        async tick() {
            const spec = registry._specs.arena && registry._specs.arena.main;
            assert.ok(spec, 'главный интервал модуля должен быть зарегистрирован');
            await spec.handler();
            await new Promise(resolve => setTimeout(resolve, 150));
        },
        reinit() {
            // Имитация перезагрузки страницы: панель removed, модуль инициализируется заново
            byId.delete('mw-arena-panel');
            sandbox.BotModules.arena();
        },
        stop() {}
    };

    return harness;
}

const OPP = 'Враг';

function turnLines(oppZone, ourZone, ourOutcome) {
    const outcomeRu = { hit: 'ПОПАДАНИЕ', block: 'БЛОК', miss: 'МИМО' }[ourOutcome];
    const zoneRu = { 1: 'Голова', 2: 'Торс', 3: 'Пах', 4: 'Ноги' }[ourZone];
    const oppZoneRu = { 1: 'Голова', 2: 'Торс', 3: 'Пах', 4: 'Ноги' }[oppZone];
    return 'Враг → Боец : ' + oppZoneRu + '\nБоец → Враг : ' + zoneRu + ' — ' + outcomeRu;
}

test('первый ход: дельта учитывается ровно один раз', async (t) => {
    const h = startHarness();
    t.after(() => h.stop());

    h.setLog(turnLines(1, 2, 'hit'));

    await h.tick();

    const prof = h.profile(OPP);
    assert.ok(prof, 'профиль оппонента должен быть создан');
    assert.equal(prof.zoneAttacks[1], 1, 'атака оппонента в Голову: ровно +1');
    assert.equal(prof.zoneAttacks[2], 0);
    assert.equal(prof.zoneAttacks[3], 0);
    assert.equal(prof.zoneAttacks[4], 0);
    assert.equal(prof.zoneDefends[2], 0, 'блокировки не было');
    assert.equal(prof.ourAttacksByZone[2].hit, 1, 'наша атака в Торс: hit +1');
    assert.equal(prof.ourAttacksByZone[2].block, 0);
    assert.equal(prof.ourAttackResults.hit, 1);
    assert.equal(h.denMemory().state.formulaStats.turnsTotal, 1, 'один засчитанный ход');
    assert.equal(prof.fights, 1, 'бой засчитан один раз');

    const live = h.live();
    assert.ok(live, 'live-состояние должно сохраняться');
    assert.equal(live.oppSeqLen, 1);
    assert.equal(live.ourMatchesLen, 1);
    assert.equal(live.turnNumber, 1);
    assert.equal(live.opp[1], 1);
    assert.equal(live.attackCount[2], 1);
});

test('повторные тики на том же состоянии лога не меняют статистику', async (t) => {
    const h = startHarness();
    t.after(() => h.stop());

    h.setLog(turnLines(1, 2, 'hit'));

    await h.tick();

    const before = h.profile(OPP);
    const beforeLive = h.live();

    // Многократный повтор на том же логе (имитация повторных тиков/ретраев)
    await h.tick();
    await h.tick();
    await h.tick();

    const after = h.profile(OPP);
    const afterLive = h.live();

    assert.equal(after.zoneAttacks[1], before.zoneAttacks[1], 'атаки оппонента не задвоены');
    assert.equal(after.zoneDefends[1], before.zoneDefends[1]);
    assert.deepEqual(after.ourAttacksByZone, before.ourAttacksByZone, 'наши атаки не задвоены');
    assert.deepEqual(after.ourAttackResults, before.ourAttackResults);
    assert.deepEqual(after.zoneMetrics, before.zoneMetrics, 'zoneMetrics не задвоены');
    assert.equal(h.denMemory().state.formulaStats.turnsTotal, 1, 'turnsTotal остался равным 1');
    assert.equal(afterLive.oppSeqLen, beforeLive.oppSeqLen);
    assert.equal(afterLive.ourMatchesLen, beforeLive.ourMatchesLen);
    assert.equal(afterLive.turnNumber, beforeLive.turnNumber, 'номер хода не растёт без новых событий');
    assert.equal(after.fights, 1, 'fights не растёт при повторном collect того же боя');
});

test('второй ход добавляет ровно новые события', async (t) => {
    const h = startHarness();
    t.after(() => h.stop());

    h.setLog(turnLines(1, 2, 'hit'));

    await h.tick();
    h.setLog(turnLines(1, 2, 'hit') + '\n' + turnLines(4, 1, 'block'));
    await h.tick();

    const prof = h.profile(OPP);
    assert.equal(prof.zoneAttacks[1], 1, 'первый ход: атака в Голову');
    assert.equal(prof.zoneAttacks[4], 1, 'второй ход: атака в Ноги +1');
    assert.equal(prof.zoneDefends[1], 1, 'второй ход: наш удар в Голову заблокирован');
    assert.equal(prof.ourAttacksByZone[2].hit, 1);
    assert.equal(prof.ourAttacksByZone[1].block, 1);
    assert.equal(h.denMemory().state.formulaStats.turnsTotal, 2);
    assert.equal(h.denMemory().state.formulaStats.turnBlocks, 1);

    const live = h.live();
    assert.equal(live.oppSeqLen, 2);
    assert.equal(live.ourMatchesLen, 2);
    assert.equal(live.turnNumber, 2);
    assert.deepEqual(live.oppRecentAttacks.slice(-2), [1, 4], 'последовательность атак оппонента');
});

test('задержка результата: атака оппонента и наш исход в разные тики', async (t) => {
    const h = startHarness();
    t.after(() => h.stop());

    // Сначала появляется только атака оппонента (результат нашего удара ещё не в логе)
    h.setLog('Враг → Боец : Торс');
    await h.tick();

    let prof = h.profile(OPP);
    assert.equal(prof.zoneAttacks[2], 1, 'атака оппонента учтена сразу');
    assert.equal(h.denMemory().state.formulaStats.turnsTotal, 0, 'наших ходов ещё не засчитано');
    assert.equal(prof.ourAttacksByZone[3].hit, 0);

    // Затем результат нашего удара приходит с задержкой
    h.setLog('Враг → Боец : Торс\nБоец → Враг : Пах — ПОПАДАНИЕ');
    await h.tick();

    prof = h.profile(OPP);
    assert.equal(prof.zoneAttacks[2], 1, 'атака оппонента не пересчитана');
    assert.equal(prof.ourAttacksByZone[3].hit, 1, 'поздний результат засчитан один раз');
    assert.equal(h.denMemory().state.formulaStats.turnsTotal, 1);

    const live = h.live();
    assert.equal(live.oppSeqLen, 1);
    assert.equal(live.ourMatchesLen, 1);
});

test('перезагрузка модуля: память DEN и live восстанавливаются, статистика не дублируется', async (t) => {
    const h = startHarness();
    t.after(() => h.stop());

    h.setLog(turnLines(1, 2, 'hit') + '\n' + turnLines(4, 1, 'block'));
    await h.tick();

    const before = h.profile(OPP);
    const beforeFights = before.fights;
    const beforeLive = h.live();

    // Перезагрузка: панель удалена, модуль инициализируется заново,
    // DEN загружает память из localStorage, live — из sessionStorage.
    h.reinit();
    await h.tick();
    await h.tick();

    const after = h.profile(OPP);
    assert.ok(after, 'профиль должен восстановиться из памяти');
    assert.equal(after.zoneAttacks[1], before.zoneAttacks[1], 'атаки оппонента не задвоены после перезагрузки');
    assert.equal(after.zoneAttacks[4], before.zoneAttacks[4]);
    assert.equal(after.zoneDefends[1], before.zoneDefends[1]);
    assert.deepEqual(after.ourAttacksByZone, before.ourAttacksByZone, 'наши атаки не задвоены после перезагрузки');
    assert.deepEqual(after.zoneMetrics, before.zoneMetrics);
    assert.equal(h.denMemory().state.formulaStats.turnsTotal, 2, 'turnsTotal не изменился после перезагрузки');
    assert.equal(after.fights, beforeFights, 'fights не увеличился повторно при том же fightId');

    const afterLive = h.live();
    assert.equal(afterLive.oppSeqLen, beforeLive.oppSeqLen, 'счётчики обработанных событий восстановлены');
    assert.equal(afterLive.ourMatchesLen, beforeLive.ourMatchesLen);
});

test('баффы боя фиксируются один раз за бой', async (t) => {
    const h = startHarness();
    t.after(() => h.stop());

    // Баффы попадают в live через savePicked (LS_BUFFS); эмулируем через live-состояние:
    // подставляем buffs в сохранённое live-состояние до первого тика.
    h.sessionStorage.setItem('MYWAY_ARENA_BUFFS_V1', JSON.stringify({ buffs: ['arena_item1', 'arena_item3'], plan: 'plain' }));
    h.setLog(turnLines(1, 2, 'hit'));

    await h.tick();
    await h.tick();

    const prof = h.profile(OPP);
    assert.equal(prof.buffsUsed[1], 1, 'бафф учтён один раз, несмотря на несколько тиков');
    assert.equal(prof.buffsUsed[3], 1);
});

test('журнал: одно решение на ход, повторный тик не создаёт дубль', async (t) => {
    const h = startHarness();
    t.after(() => h.stop());

    h.setLog(turnLines(1, 2, 'hit'));
    await h.tick();

    let decisions = h.denMemory().state.decisions || [];
    assert.ok(decisions.length >= 1, 'должна быть запись о решении');
    const d = decisions[decisions.length - 1];
    assert.equal(d.fightId, '123');
    assert.equal(d.status, 'open', 'результат этого хода ещё не закрыт следующим тиком');
    assert.equal(d.schemaVersion, 2);
    assert.ok(d.recAtk >= 1 && d.recAtk <= 4, 'есть рекомендованная атака');
    assert.ok(Array.isArray(d.recDef) && d.recDef.length === 2, 'есть рекомендованная защита');
    assert.ok(d.actAtk >= 1 && d.actAtk <= 4, 'есть фактическая атака');
    assert.ok(Array.isArray(d.actDef) && d.actDef.length === 2, 'есть фактическая защита');
    assert.equal(d.source, 'heuristic', 'по умолчанию trust=false -> эвристика');
    assert.ok(d.ts > 0);

    const before = decisions.length;
    await h.tick(); // тот же лог, новых событий нет
    decisions = h.denMemory().state.decisions || [];
    assert.equal(decisions.length, before, 'повторный тик не создаёт дубль решения');
    const keys = new Set(decisions.filter(d => d.fightId === '123').map(d => d.turn));
    assert.equal(keys.size, decisions.filter(d => d.fightId === '123').length, 'ключ (fightId,turn) уникален');
});

test('журнал: результат закрывает ровно одно решение по зоне (отложенный результат)', async (t) => {
    const h = startHarness();
    t.after(() => h.stop());
    const DEN = h.sandbox.__DEN_TEST.DEN;

    DEN.logDecision('123', 0, { atk: 2, def: [1, 3], source: 'DEN', confidence: 0.6 }, { atk: 2, def: [1, 3], style: 'den' }, null, 'DEN');
    DEN.logDecision('123', 1, { atk: 4, def: [2, 4], source: 'DEN', confidence: 0.6 }, { atk: 4, def: [2, 4], style: 'den' }, null, 'DEN');
    let decisions = h.denMemory().state.decisions;
    assert.equal(decisions.length, 2);

    // Результат привязан по decisionId к конкретному решению turn 1
    const turn1 = decisions.find(d => d.turn === 1);
    assert.equal(DEN.closeTurnResults('123', [{ zone: 4, outcome: 'block', decisionId: turn1.decisionId }]), 1);
    decisions = h.denMemory().state.decisions;
    assert.equal(decisions.find(d => d.turn === 1).status, 'closed');
    assert.equal(decisions.find(d => d.turn === 1).outcome, 'block');
    assert.equal(decisions.find(d => d.turn === 1).resultTurn, 1);
    assert.equal(decisions.find(d => d.turn === 0).status, 'open', 'результат не должен закрывать соседнее решение');

    // Результат по зоне 2 закрывает только связанное решение turn 0
    const turn0 = decisions.find(d => d.turn === 0);
    assert.equal(DEN.closeTurnResults('123', [{ zone: 2, outcome: 'hit', decisionId: turn0.decisionId }]), 1);
    decisions = h.denMemory().state.decisions;
    assert.equal(decisions.find(d => d.turn === 0).status, 'closed');
    assert.equal(decisions.find(d => d.turn === 0).outcome, 'hit');

    // Повторный тот же результат не закрывает ничего повторно
    assert.equal(DEN.closeTurnResults('123', [{ zone: 2, outcome: 'hit', decisionId: turn0.decisionId }]), 0);
});

test('журнал: ограничение размера, незавершённые записи не удаляются', async (t) => {
    const h = startHarness();
    t.after(() => h.stop());
    const DEN = h.sandbox.__DEN_TEST.DEN;

    for (let i = 0; i < 1000; i++) {
        const d = DEN.logDecision('123', i, { atk: 1, def: [1, 2], source: 'DEN', confidence: 0.5 }, { atk: 1, def: [1, 2], style: 'den' }, null, 'DEN');
        DEN.closeTurnResults('123', [{ zone: 1, outcome: 'hit', decisionId: d.decisionId }]);
    }
    for (let i = 1000; i < 1005; i++) {
        DEN.logDecision('123', i, { atk: 1, def: [1, 2], source: 'DEN', confidence: 0.5 }, { atk: 1, def: [1, 2], style: 'den' }, null, 'DEN');
    }

    const decisions = h.denMemory().state.decisions;
    assert.ok(decisions.length <= 1000, 'журнал ограничен размером');
    assert.equal(decisions.filter(d => d.status === 'open').length, 5, 'незавершённые сохранены');
    assert.equal(decisions[decisions.length - 1].turn, 1004);
});

test('журнал: незавершённое решение переживает перезагрузку и не дублируется', async (t) => {
    const h = startHarness();
    t.after(() => h.stop());
    const DEN = h.sandbox.__DEN_TEST.DEN;

    DEN.logDecision('123', 0, { atk: 2, def: [1, 3], source: 'DEN', confidence: 0.6 }, { atk: 2, def: [1, 3], style: 'den' }, null, 'DEN');
    let decisions = h.denMemory().state.decisions;
    assert.equal(decisions.length, 1);
    assert.equal(decisions[0].status, 'open');
    assert.equal(decisions[0].actAtk, 2);

    h.reinit();

    decisions = h.denMemory().state.decisions || [];
    assert.ok(decisions.some(d => d.fightId === '123' && d.turn === 0 && d.status === 'open' && d.actAtk === 2), 'после перезагрузки запись восстановлена');

    // Повторная обработка того же лога не должна создавать дубль по (fightId,turn)
    h.setLog(turnLines(1, 2, 'hit'));
    await h.tick();
    decisions = h.denMemory().state.decisions || [];
    const keys = decisions.filter(d => d.fightId === '123').map(d => d.turn);
    assert.equal(new Set(keys).size, keys.length, 'после перезагрузки ключи (fightId,turn) уникальны');
});

function assertWeightsEqual(actual, expected, msg) {
  assert.deepStrictEqual(Object.keys(actual).sort(), Object.keys(expected).sort(), msg + ': набор ключей');
  for (const k of Object.keys(expected)) {
    assert.strictEqual(actual[k], expected[k], `${msg}: ${k}`);
  }
}

test('P2: recordActualPick не меняет formulaWeights (нет обучения на совпадении)', async (t) => {
    const h = startHarness();
    t.after(() => h.stop());
    const DEN = h.sandbox.__DEN_TEST.DEN;

    DEN.state.currentFightId = '123';
    DEN.state.currentOpponent = 'Враг';
    DEN.state.lastRecommendation = { atk: 2, def: [1, 3], source: 'DEN', confidence: 0.6, turn: 0 };
    const before = JSON.parse(JSON.stringify(DEN.state.formulaWeights));

    // Совпадение рекомендации с фактом (раньше давало +0.02 к hitWeight)
    DEN.recordActualPick({ atk: 2, def: [1, 3], style: 'den' }, { outcomes: ['hit'], attacks: [2] });
    assertWeightsEqual(DEN.state.formulaWeights, before, 'совпадение не должно менять веса');

    // Несовпадение + последний исход hit (раньше давало -0.02)
    DEN.state.lastRecommendation = { atk: 4, def: [2, 4], source: 'DEN', confidence: 0.6, turn: 1 };
    DEN.recordActualPick({ atk: 2, def: [1, 3], style: 'den' }, { outcomes: ['hit'], attacks: [4] });
    assertWeightsEqual(DEN.state.formulaWeights, before, 'несовпадение + hit не должно менять веса');
});

test('P6: по умолчанию долгосрочные коррекции и аудит-сравнения не меняют formulaWeights', async (t) => {
    const h = startHarness();
    t.after(() => h.stop());
    const DEN = h.sandbox.__DEN_TEST.DEN;

    DEN.state.longTermWeightAdjust = false;
    DEN.state.formulaStats = { totalFights: 100, wins: 10, losses: 90, winRate: 0.1 };
    DEN.state.currentFightComparisons = Array.from({ length: 10 }, (_, i) => ({ turn: i, matchAtk: true }));
    const before = JSON.parse(JSON.stringify(DEN.state.formulaWeights));

    DEN.regressWeights();
    DEN.trainFormulaWeights();
    DEN.settleFightComparisons();

    assertWeightsEqual(DEN.state.formulaWeights, before, 'по умолчанию веса не меняются');
    assert.equal(DEN.state.currentFightComparisons.length, 0, 'сравнения очищаются, но не участвуют в весах');
});

test('P6: updateWeightsOnline — активный владелец; долгосрочные коррекции доступны только по флагу A/B', async (t) => {
    const h = startHarness();
    t.after(() => h.stop());
    const DEN = h.sandbox.__DEN_TEST.DEN;

    DEN.state.longTermWeightAdjust = false;
    const before = JSON.parse(JSON.stringify(DEN.state.formulaWeights));
    DEN.updateWeightsOnline(2, 'hit', null);
    assert.notDeepEqual(DEN.state.formulaWeights, before, 'online-контур обновляет веса');

    // A/B: при явном включении регрессия доступна (код не удалён), но по умолчанию выключена
    DEN.state.formulaStats = { totalFights: 100, wins: 10, losses: 90, winRate: 0.1 };
    const mid = JSON.parse(JSON.stringify(DEN.state.formulaWeights));
    DEN.state.longTermWeightAdjust = true;
    DEN.regressWeights();
    assert.notDeepEqual(DEN.state.formulaWeights, mid, 'регрессия доступна при явном включении (A/B)');
    DEN.state.longTermWeightAdjust = false;
});

test('handleResult: скан лога передаётся в rememberTurn и DEN.audit (без undefined scanned)', () => {
    const start = SOURCE.indexOf('function handleResult()');
    assert.ok(start >= 0, 'handleResult не найден');
    let depth = 0;
    let end = -1;
    for (let i = SOURCE.indexOf('{', start); i < SOURCE.length; i++) {
        if (SOURCE[i] === '{') depth++;
        else if (SOURCE[i] === '}') {
            depth--;
            if (depth === 0) { end = i; break; }
        }
    }
    assert.ok(end > start, 'тело handleResult не найдено');
    const block = SOURCE.slice(start, end + 1);
    const scanIdx = block.indexOf('const scanned = scanLog(me, opp);');
    const remIdx = block.indexOf('rememberTurn(live, scanned)');
    const auditIdx = block.indexOf('DEN.audit(id, result, me, opp, live)');
    assert.ok(scanIdx >= 0, 'handleResult должен вычислять скан лога');
    assert.ok(remIdx > scanIdx, 'rememberTurn должен получать скан, а не undefined');
    assert.ok(auditIdx > remIdx, 'DEN.audit должен вызываться после учёта хода');
});

// ========== P7: офлайн-сравнение политик (этап 4) ==========
function stage4Decision(overrides) {
    const base = {
        fightId: '123',
        turn: 0,
        ts: Date.now(),
        recAtk: 1,
        recDef: [1, 2],
        recSource: 'DEN',
        recConfidence: 0.6,
        actAtk: 1,
        actDef: [1, 2],
        source: 'DEN',
        status: 'closed',
        outcome: 'hit',
        closedAt: Date.now(),
        resultTurn: 0,
        modelVersion: 1,
        schemaVersion: 1
    };
    return Object.assign({}, base, overrides || {});
}

function stage4Decisions(count) {
    const decisions = [];
    for (let i = 0; i < count; i++) {
        const outcome = i % 3 === 0 ? 'hit' : i % 3 === 1 ? 'block' : 'miss';
        decisions.push(stage4Decision({
            fightId: '123',
            turn: i,
            actAtk: (i % 4) + 1,
            outcome: outcome
        }));
    }
    return decisions;
}

test('P7: сравнение политик выключено по умолчанию и не меняет состояние', () => {
    const h = startHarness();
    const DEN = h.sandbox.__DEN_TEST.DEN;
    h.stop();

    DEN.state.decisions = stage4Decisions(30);
    const weightsBefore = JSON.parse(JSON.stringify(DEN.state.formulaWeights));
    const reportBefore = DEN.state.offlinePolicyReport;

    const result = DEN.comparePoliciesOffline();

    assert.equal(result.ran, false, 'выключено не должно запускать оценку');
    assert.equal(result.reason, 'disabled');
    assertWeightsEqual(DEN.state.formulaWeights, weightsBefore, 'веса не должны меняться');
    assert.equal(DEN.state.offlinePolicyReport, reportBefore, 'отчёт не должен создаваться');
    assert.equal(DEN.state.offlinePolicyCompare, false, 'флаг по умолчанию выключен');
});

test('P7: недостаточно данных — отчёт не создаётся и не затирается', () => {
    const h = startHarness();
    const DEN = h.sandbox.__DEN_TEST.DEN;
    h.stop();

    DEN.state.offlinePolicyCompare = true;
    DEN.state.decisions = stage4Decisions(10);
    DEN.state.offlinePolicyReport = { sentinel: true };
    const weightsBefore = JSON.parse(JSON.stringify(DEN.state.formulaWeights));

    const result = DEN.comparePoliciesOffline();

    assert.equal(result.ran, false);
    assert.equal(result.reason, 'insufficient_data');
    assert.equal(result.samples, 10);
    assertWeightsEqual(DEN.state.formulaWeights, weightsBefore);
    assert.deepEqual(DEN.state.offlinePolicyReport, { sentinel: true }, 'отчёт не должен перезаписываться при недостатке данных');
});

test('P7: включённая оценка использует только валидные закрытые записи и не меняет веса', () => {
    const h = startHarness();
    const DEN = h.sandbox.__DEN_TEST.DEN;
    h.stop();

    DEN.state.offlinePolicyCompare = true;
    const valid = stage4Decisions(24);
    const malformed = [
        stage4Decision({ turn: 100, status: 'open', outcome: 'hit', actAtk: 2 }),
        stage4Decision({ turn: 101, status: 'closed', outcome: null, actAtk: 3 }),
        stage4Decision({ turn: 102, status: 'closed', outcome: 'hit', actAtk: 0 }),
        stage4Decision({ turn: 103, status: 'closed', outcome: 'hit', actAtk: 5 }),
        stage4Decision({ turn: 104, status: 'closed', outcome: 'weird', actAtk: 4 }),
        null
    ];
    DEN.state.decisions = valid.concat(malformed);
    const decisionsBefore = JSON.stringify(DEN.state.decisions);
    const weightsBefore = JSON.parse(JSON.stringify(DEN.state.formulaWeights));

    const report = DEN.comparePoliciesOffline();

    assert.equal(report.ran, true);
    assert.equal(report.samples, 24, 'считаются только валидные закрытые записи');
    assert.equal(report.skipped, 6, 'malformed/open записи пропущены');
    assert.equal(report.dropped, 0);
    assert.equal(report.shadowOnly, true);
    assert.ok(report.best && report.policies.some(p => p.name === report.best.name));
    assert.ok(report.policies.some(p => p.name === 'current'));
    assert.ok(report.policies.some(p => p.name === 'default'));
    assertWeightsEqual(DEN.state.formulaWeights, weightsBefore, 'офлайн-оценка не должна менять formulaWeights');
    assert.equal(JSON.stringify(DEN.state.decisions), decisionsBefore, 'журнал решений не должен меняться');
    assert.ok(report.generatedAt > 0);
    assert.equal(DEN.state.offlinePolicyReport, report);
    assert.ok(DEN.state.offlinePolicyUpdatedAt > 0);

    [1, 2, 3, 4].forEach(z => {
        const st = report.zones[z];
        assert.deepEqual(Object.keys(st).sort(), ['block', 'blockRate', 'hit', 'hitRate', 'miss', 'n', 'protectChance'].sort(), 'структура статистики зоны');
        assert.equal(st.n, st.hit + st.block + st.miss, 'сумма исходов равна выборке зоны');
        assert.ok(st.n > 0, 'в каждой зоне должно быть наблюдение');
        assert.ok(st.hitRate >= 0 && st.hitRate <= 1);
        assert.ok(st.blockRate >= 0 && st.blockRate <= 1);
    });
});

test('P7: повторный запуск идемпотентен и оставляет веса неизменными', () => {
    const h = startHarness();
    const DEN = h.sandbox.__DEN_TEST.DEN;
    h.stop();

    DEN.state.offlinePolicyCompare = true;
    DEN.state.decisions = stage4Decisions(30);
    const weightsBefore = JSON.parse(JSON.stringify(DEN.state.formulaWeights));

    const first = DEN.comparePoliciesOffline();
    const second = DEN.comparePoliciesOffline();

    assert.equal(first.ran, true);
    assert.equal(second.ran, true);
    assert.equal(second.samples, first.samples);
    assertWeightsEqual(DEN.state.formulaWeights, weightsBefore, 'повторный запуск не должен менять веса');
    assert.deepEqual(second.policies, first.policies, 'политики и метрики должны быть детерминированы');
});

test('P7: отчёт и флаг сохраняются в памяти DEN', () => {
    const h = startHarness();
    const DEN = h.sandbox.__DEN_TEST.DEN;
    h.stop();

    DEN.state.offlinePolicyCompare = true;
    DEN.state.decisions = stage4Decisions(30);
    const report = DEN.comparePoliciesOffline();

    assert.equal(report.ran, true);
    const mem = h.denMemory();
    assert.ok(mem, 'память DEN должна быть сохранена');
    assert.equal(mem.state.offlinePolicyCompare, true);
    assert.ok(mem.state.offlinePolicyReport, 'отчёт должен сохраняться');
    assert.equal(mem.state.offlinePolicyReport.samples, 30);
    assert.ok(mem.state.offlinePolicyUpdatedAt > 0);
});

test('P1/P3: неоднозначный результат не закрывается и не обучает', () => {
    const h = startHarness();
    const DEN = h.sandbox.__DEN_TEST.DEN;
    h.stop();

    const d = DEN.logDecision('123', 0, null, { atk: 2, def: [1, 3], style: 'plain' }, null, 'heuristic');
    const weightBefore = JSON.parse(JSON.stringify(DEN.state.formulaWeights));
    const matches = [{ zone: 2, outcome: 'hit' }];

    assert.equal(DEN.closeTurnResults('123', matches), 0);
    assert.equal(matches[0].ambiguous, true);
    assert.equal(DEN.state.decisions.find(x => x.decisionId === d.decisionId).status, 'open');
    assertWeightsEqual(DEN.state.formulaWeights, weightBefore, 'неоднозначное событие не обучает');
});

test('P1: обратный порядок закрывается только по точному decisionId', () => {
    const h = startHarness();
    const DEN = h.sandbox.__DEN_TEST.DEN;
    h.stop();

    const d0 = DEN.logDecision('123', 0, null, { atk: 2, def: [1, 3], style: 'plain' }, null, 'heuristic');
    const d1 = DEN.logDecision('123', 1, null, { atk: 4, def: [1, 2], style: 'plain' }, null, 'heuristic');

    const matches = [{ zone: 4, outcome: 'block', decisionId: d1.decisionId }, { zone: 2, outcome: 'hit', decisionId: d0.decisionId }];
    assert.equal(DEN.closeTurnResults('123', matches), 2);
    assert.equal(DEN.state.decisions.find(x => x.decisionId === d1.decisionId).outcome, 'block');
    assert.equal(DEN.state.decisions.find(x => x.decisionId === d0.decisionId).outcome, 'hit');
});

test('P3: повторный collect с тем же learningEventId не меняет веса повторно', () => {
    const h = startHarness();
    const DEN = h.sandbox.__DEN_TEST.DEN;
    h.stop();

    const d = DEN.logDecision('123', 0, null, { atk: 2, def: [1, 3], style: 'plain' }, null, 'heuristic');
    const matches = [{ zone: 2, outcome: 'hit', decisionId: d.decisionId }];
    DEN.closeTurnResults('123', matches);
    const weightBefore = JSON.parse(JSON.stringify(DEN.state.formulaWeights));

    DEN.collect('123', null, 'Враг', { turnNumber: 1, buffs: [] }, { oppHits: {1:0,2:0,3:0,4:0}, blocked: {1:0,2:0,3:0,4:0}, oppSeq: [], ourMatches: matches });
    const weightOnce = JSON.parse(JSON.stringify(DEN.state.formulaWeights));
    assert.notDeepEqual(weightOnce, weightBefore);

    DEN.collect('123', null, 'Враг', { turnNumber: 1, buffs: [] }, { oppHits: {1:0,2:0,3:0,4:0}, blocked: {1:0,2:0,3:0,4:0}, oppSeq: [], ourMatches: matches });
    assertWeightsEqual(DEN.state.formulaWeights, weightOnce, 'повторный collect не должен повторно менять веса');
});

test('P5: миграция и загрузка памяти сохраняют memoryVersion и санитизируют журнал', () => {
    const h = startHarness();
    const DEN = h.sandbox.__DEN_TEST.DEN;
    h.stop();

    h.localStorage.setItem(LS_DEN, JSON.stringify({
        version: '1.0.0',
        memoryVersion: 1,
        state: {
            memoryVersion: 1,
            decisions: [
                null,
                { fightId: 'old', turn: 0, actAtk: 99, status: 'open' },
                { fightId: 'old', turn: 0, actAtk: 2, status: 'open' },
                { fightId: 'old', turn: 1, actAtk: 3, status: 'closed', outcome: 'hit' }
            ]
        },
        opponents: {}
    }));

    DEN.load();
    assert.equal(DEN.memoryVersion, 3);
    assert.equal(DEN.state.memoryVersion, 3);
    assert.ok(DEN.state.decisions.every(d => d.decisionId && d.schemaVersion === 2));
    assert.equal(DEN.state.decisions.filter(d => d.turn === 0).length, 1, 'дубликаты решений удаляются');
});

test('P4: пустой и неполный лог не переводит pending в manual', () => {
    const h = startHarness();
    const T = h.sandbox.__DEN_TEST;
    h.stop();

    const pending = { atk: 2, sentAt: Date.now() - 60000, attempts: 1, baseLog: '' };
    const resultEmpty = T.stepReconciliation({ pending, buttonText: 'Выбери зону атаки и защиты', scanned: { text: '' }, now: Date.now() });
    assert.equal(resultEmpty, 'wait');

    const resultPartial = T.stepReconciliation({
        pending,
        buttonText: 'Выбери зону атаки и защиты',
        scanned: { text: 'Враг → Боец : Торс', ourAttackZone: 0, ourAttackOutcome: '' },
        now: Date.now()
    });
    assert.equal(resultPartial, 'wait');
});

test('Stage 5: BattleTelemetry queue is separate and survives without server', () => {
    const h = startHarness();
    const T = h.sandbox.__DEN_TEST.BattleTelemetry;
    h.stop();

    h.localStorage.setItem('MYWAY_ARENA_TELEMETRY_CFG_V1', JSON.stringify({
        endpoint: 'http://127.0.0.1:37123',
        token: ''
    }));
    const eventId = T.enqueue('123', 'Победа', { turnNumber: 3, oppRecentAttacks: [1, 4], outcomes: ['hit'] }, { text: 'objective battle log' });

    assert.match(eventId, /^bt-/);
    const queue = JSON.parse(h.localStorage.getItem('MYWAY_ARENA_TELEMETRY_QUEUE_V1'));
    assert.equal(queue.length, 1);
    assert.equal(queue[0].status, 'queued');
    assert.equal(queue[0].payload.schema, 'battle-telemetry/v1');
    assert.equal(queue[0].payload.turnCount, 3);
    assert.equal(Object.prototype.hasOwnProperty.call(queue[0].payload, 'decisionId'), false);
    assert.equal(Object.prototype.hasOwnProperty.call(queue[0].payload, 'formulaWeights'), false);

    h.reinit();
    const reloadedQueue = JSON.parse(h.localStorage.getItem('MYWAY_ARENA_TELEMETRY_QUEUE_V1'));
    assert.equal(reloadedQueue.length, 1, 'очередь переживает перезагрузку браузера');
});

test('Stage 5: BattleTelemetry removes queue only after server acknowledgement', () => {
    const h = startHarness();
    const T = h.sandbox.__DEN_TEST.BattleTelemetry;
    h.stop();

    h.localStorage.setItem('MYWAY_ARENA_TELEMETRY_CFG_V1', JSON.stringify({
        endpoint: 'http://127.0.0.1:37123',
        token: 'test-token'
    }));
    h.sandbox.GM_xmlhttpRequest = options => {
        const packet = JSON.parse(options.data);
        options.onload({ status: 201, responseText: JSON.stringify({ ok: true, status: 'received', eventId: packet.eventId }) });
    };
    const eventId = T.enqueue('123', 'Победа', { turnNumber: 2, oppRecentAttacks: [1], outcomes: ['hit'] }, { text: 'objective log' });

    const queue = JSON.parse(h.localStorage.getItem('MYWAY_ARENA_TELEMETRY_QUEUE_V1') || '[]');
    assert.equal(queue.length, 0, 'ack удаляет пакет из очереди');
    const ack = JSON.parse(h.localStorage.getItem('MYWAY_ARENA_TELEMETRY_ACK_V1') || '[]');
    assert.ok(ack.includes(eventId), 'ack сохраняется для дедупликации на клиенте');
});

test('Stage 5: BattleTelemetry keeps queue queued after unavailable server', () => {
    const h = startHarness();
    const T = h.sandbox.__DEN_TEST.BattleTelemetry;
    h.stop();

    h.localStorage.setItem('MYWAY_ARENA_TELEMETRY_CFG_V1', JSON.stringify({
        endpoint: 'http://127.0.0.1:37123',
        token: 'test-token'
    }));
    h.sandbox.GM_xmlhttpRequest = options => {
        options.onerror();
    };
    T.enqueue('123', 'Поражение', { turnNumber: 1, oppRecentAttacks: [2], outcomes: ['miss'] }, { text: 'objective log' });

    const queue = JSON.parse(h.localStorage.getItem('MYWAY_ARENA_TELEMETRY_QUEUE_V1') || '[]');
    assert.equal(queue.length, 1);
    assert.equal(queue[0].status, 'queued', 'недоступность сервера не удаляет пакет');
    assert.equal(queue[0].payload.schema, 'battle-telemetry/v1');
});

test('Stage 5: BattleTelemetry stable eventId and wrong ack do not clear queue', () => {
    const h = startHarness();
    const T = h.sandbox.__DEN_TEST.BattleTelemetry;
    h.stop();

    h.localStorage.setItem('MYWAY_ARENA_TELEMETRY_CFG_V1', JSON.stringify({
        endpoint: 'http://127.0.0.1:37123',
        token: 'test-token'
    }));
    const first = T.makeEventId('456');
    const second = T.makeEventId('456');
    assert.equal(first, second, 'один fightId должен сохранять один eventId');

    h.sandbox.GM_xmlhttpRequest = options => {
        options.onload({ status: 201, responseText: JSON.stringify({ ok: true, status: 'received', eventId: 'bt-wrong-event' }) });
    };
    T.enqueue('456', 'Победа', { turnNumber: 1, oppRecentAttacks: [1], outcomes: ['hit'] }, { text: 'objective log' });

    const queue = JSON.parse(h.localStorage.getItem('MYWAY_ARENA_TELEMETRY_QUEUE_V1') || '[]');
    assert.equal(queue.length, 1, 'ack с чужим eventId не должен подтверждать пакет');
});
