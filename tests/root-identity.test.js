'use strict';

// Тесты миграции ROOT на постоянный Player ID (7178277).
// Проверяется реальное поведение цепочки авторизации:
// resolveCurrentPlayerId(pageWin) -> SecurityContext.isRoot(playerId)
// Код извлекается из основного файла и выполняется в изолированном vm-контексте.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const SCRIPT_PATH = path.join(__dirname, '..', 'AI MyWay DeN.user.js');
const SOURCE = fs.readFileSync(SCRIPT_PATH, 'utf8');

function extractSection(source, startMarker, endMarker) {
    const start = source.indexOf(startMarker);
    if (start < 0) throw new Error(`Секция не найдена: ${startMarker}`);
    const end = source.indexOf(endMarker, start);
    if (end < 0) throw new Error(`Конец секции не найден: ${endMarker}`);
    return source.slice(start, end);
}

const SECURITY_CODE = extractSection(SOURCE, 'const SecurityContext = (function() {', 'const ADMIN = SecurityContext;');
const RESOLVER_CODE = extractSection(SOURCE, '/* === IDENTITY RESOLVER:start === */', '/* === IDENTITY RESOLVER:end === */');

function makeStorage() {
    const map = new Map();
    return {
        getItem: (key) => (map.has(key) ? map.get(key) : null),
        setItem: (key, value) => { map.set(key, String(value)); },
        removeItem: (key) => { map.delete(key); },
        clear: () => { map.clear(); },
    };
}

// options: { cookies, playerObject, ajaxPlayer, fetchImpl, domPlayerLinks }
function createAuthContext(options = {}) {
    const storage = makeStorage();
    const context = {
        localStorage: storage,
        sessionStorage: makeStorage(),
        console: { log: () => {}, warn: () => {}, error: () => {} },
        setTimeout: (fn, ms) => setTimeout(fn, ms),
        clearTimeout: (id) => clearTimeout(id),
        fetch: options.fetchImpl || (() => Promise.resolve({ ok: false, status: 404 })),
        document: {
            // DOM-ссылки на профили — НЕ источник авторизации.
            // Resolver не должен их читать; если прочитает — тесты это выявят.
            querySelector: (selector) => {
                if (/player/.test(selector) && options.domPlayerLinks) {
                    return { getAttribute: () => options.domPlayerLinks[0] };
                }
                return null;
            },
            querySelectorAll: () => [],
            cookie: options.cookies || '',
        },
    };
    context.window = context;
    context.global = context;

    const pageWin = {};
    if (options.playerObject !== undefined) pageWin.player = options.playerObject;
    if (options.ajaxPlayer !== undefined) pageWin.AngryAjax = { player: options.ajaxPlayer };
    context.pageWin = pageWin;

    vm.createContext(context);
    const wrapper = `(function() {
        ${SECURITY_CODE}
        ${RESOLVER_CODE}
        return { SecurityContext, resolveCurrentPlayerId, normalizePlayerId, pageWin };
    })();`;
    return vm.runInContext(wrapper, context);
}

// Полная цепочка авторизации, как в checkSecurity: resolve -> isRoot
async function authorize(options) {
    const ctx = createAuthContext(options);
    const playerId = await ctx.resolveCurrentPlayerId(ctx.pageWin);
    return { playerId, isRoot: ctx.SecurityContext.isRoot(playerId) };
}

const ROOT_ID = '7178277';
const OTHER_ID = '9999999';

test('Player ID 7178277 с ником DEN — ROOT', async () => {
    const r = await authorize({ playerObject: { id: ROOT_ID, nickname: 'DEN' } });
    assert.equal(r.playerId, ROOT_ID);
    assert.equal(r.isRoot, true);
});

test('Player ID 7178277 с ником Фемида_в_кружеваХ — ROOT (смена ника не влияет)', async () => {
    const r = await authorize({ playerObject: { id: ROOT_ID, nickname: 'Фемида_в_кружеваХ' } });
    assert.equal(r.isRoot, true);
});

test('Player ID 7178277 с любым другим ником — ROOT', async () => {
    const r = await authorize({ playerObject: { id: ROOT_ID, nickname: 'СовершенноДругойНик' } });
    assert.equal(r.isRoot, true);
});

test('Чужой Player ID с ником DEN — НЕ ROOT (подмена ника не даёт полномочия)', async () => {
    const r = await authorize({ playerObject: { id: OTHER_ID, nickname: 'DEN' } });
    assert.equal(r.isRoot, false);
});

test('Чужой Player ID с ником Фемида_в_кружеваХ — НЕ ROOT', async () => {
    const r = await authorize({ playerObject: { id: OTHER_ID, nickname: 'Фемида_в_кружеваХ' } });
    assert.equal(r.isRoot, false);
});

test('Player ID отсутствует — НЕ ROOT', async () => {
    const r = await authorize({ playerObject: { nickname: 'DEN' } });
    assert.equal(r.playerId, null);
    assert.equal(r.isRoot, false);
});

test('Найдена только DOM-ссылка /player/7178277/ без подтверждения сессии — НЕ ROOT', async () => {
    const r = await authorize({
        domPlayerLinks: ['/player/7178277/'],
        fetchImpl: () => Promise.resolve({ ok: false, status: 404 }),
    });
    assert.equal(r.playerId, null);
    assert.equal(r.isRoot, false);
});

test('Cookie player_id=7178277 без игровых данных и сервера — НЕ ROOT (cookie не источник авторизации)', async () => {
    const r = await authorize({
        cookies: 'player_id=7178277',
        fetchImpl: () => Promise.reject(new Error('network')),
    });
    assert.equal(r.isRoot, false);
});

test('ID клана 22487 вместо ID игрока — НЕ ROOT', async () => {
    const r = await authorize({ fetchImpl: () => Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve({ id: 22487 }) }) });
    assert.equal(r.playerId, '22487');
    assert.equal(r.isRoot, false);
});

test('Серверный /player/json/ подтверждает 7178277 — ROOT', async () => {
    const r = await authorize({
        fetchImpl: (url) => {
            assert.equal(url, '/player/json/');
            return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve({ id: 7178277 }) });
        },
    });
    assert.equal(r.playerId, ROOT_ID);
    assert.equal(r.isRoot, true);
});

test('Ошибка/мусор от сервера — НЕ ROOT, полномочия не выдаются', async () => {
    const r1 = await authorize({ fetchImpl: () => Promise.reject(new Error('boom')) });
    assert.equal(r1.isRoot, false);
    const r2 = await authorize({ fetchImpl: () => Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve({ id: '7178277abc' }) }) });
    assert.equal(r2.playerId, null);
    assert.equal(r2.isRoot, false);
    const r3 = await authorize({ fetchImpl: () => Promise.resolve({ ok: false, status: 500 }) });
    assert.equal(r3.isRoot, false);
});

test('AngryAjax.player.id как резервный игровой источник', async () => {
    const r = await authorize({ ajaxPlayer: { id: ROOT_ID, nickname: 'Фемида_в_кружеваХ' } });
    assert.equal(r.playerId, ROOT_ID);
    assert.equal(r.isRoot, true);
});

test('Числовой ID из игрового объекта нормализуется в строку', async () => {
    const r = await authorize({ playerObject: { id: 7178277 } });
    assert.equal(r.playerId, ROOT_ID);
    assert.equal(r.isRoot, true);
});

test('isRoot не выдаёт полномочия на границах: null, undefined, пустая строка, мусор', () => {
    const { SecurityContext } = createAuthContext({});
    for (const bad of [null, undefined, '', '   ', 'abc', '7178277x', 'x7178277', {}, [], NaN]) {
        assert.equal(SecurityContext.isRoot(bad), false, `isRoot(${JSON.stringify(bad)}) должен быть false`);
    }
    assert.equal(SecurityContext.isRoot(ROOT_ID), true);
    assert.equal(SecurityContext.isRoot(7178277), true);
});

test('normalizePlayerId отклоняет некорректные значения', () => {
    const { normalizePlayerId } = createAuthContext({});
    assert.equal(normalizePlayerId(null), null);
    assert.equal(normalizePlayerId(undefined), null);
    assert.equal(normalizePlayerId(''), null);
    assert.equal(normalizePlayerId('12a'), null);
    assert.equal(normalizePlayerId(' 7178277 '), ROOT_ID);
    assert.equal(normalizePlayerId(7178277), ROOT_ID);
});
