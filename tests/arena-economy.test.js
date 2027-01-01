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

function extractFunction(name) {
    const match = ARENA_CODE.match(new RegExp('function\\s+' + name + '\\s*\\([^)]*\\)\\s*\\{'));
    if (!match) throw new Error('Функция ' + name + ' не найдена');
    let depth = 0;
    let index = match.index + match[0].length - 1;
    for (; index < ARENA_CODE.length; index++) {
        if (ARENA_CODE[index] === '{') depth++;
        else if (ARENA_CODE[index] === '}') {
            depth--;
            if (depth === 0) break;
        }
    }
    if (depth !== 0) throw new Error('Не удалось разобрать функцию ' + name);
    return ARENA_CODE.slice(match.index, index + 1);
}

function runFunction(names, sandbox) {
    const code = '(function(){\n' + names.map(extractFunction).join('\n') + '\nreturn ' + names[names.length - 1] + ';\n})();';
    return vm.runInNewContext(code, sandbox);
}

test('stepReconciliation: ожидание, подтверждение, повтор и ручной режим', () => {
    const stepReconciliation = runFunction(['stepReconciliation'], {
        STEP_CONFIRM_MS: 400,
        STEP_MAX_ATTEMPTS: 1
    });
    const base = {
        atk: 1,
        sentAt: 1000,
        attempts: 0,
        baseLog: 'old log',
        nextCheckAt: 0
    };
    assert.equal(stepReconciliation({
        pending: base,
        buttonText: 'Выбери',
        scanned: { ourAttackZone: 0, ourAttackOutcome: '', text: 'old log' },
        now: 1200
    }), 'wait');
    assert.equal(stepReconciliation({
        pending: base,
        buttonText: 'Выбери',
        scanned: { ourAttackZone: 1, ourAttackOutcome: 'hit', text: 'new log' },
        now: 1200
    }), 'confirmed');
    assert.equal(stepReconciliation({
        pending: base,
        buttonText: 'Ход готов — ударить',
        scanned: { ourAttackZone: 0, ourAttackOutcome: '', text: 'old log' },
        now: 1200
    }), 'confirmed');
    assert.equal(stepReconciliation({
        pending: base,
        buttonText: 'Выбери',
        scanned: { ourAttackZone: 0, ourAttackOutcome: '', text: 'old log' },
        now: 4000
    }), 'retry');
    assert.equal(stepReconciliation({
        pending: Object.assign({}, base, { attempts: 1 }),
        buttonText: 'Выбери',
        scanned: { ourAttackZone: 0, ourAttackOutcome: '', text: 'old log' },
        now: 4000
    }), 'manual');
    assert.equal(stepReconciliation({
        pending: base,
        buttonText: 'Выбери',
        scanned: { ourAttackZone: 0, ourAttackOutcome: '', text: 'new log' },
        now: 4000
    }), 'wait');
});

test('арена не содержит старую ошибку копирования результата', () => {
    assert.ok(!/'Результат: ' \|\| fight\.result/.test(SOURCE), 'копия истории должна использовать тернарный/логический fallback');
    assert.ok(SOURCE.includes("'Результат: ' + (fight.result || '—')"), 'исправленная строка копии истории должна присутствовать');
});

test('selectAndSend сохраняет pending и сверяет ход', () => {
    assert.ok(SOURCE.includes('function selectAndSend(forcedPick, attempt)'), 'новая отправка должна поддерживать повтор');
    assert.ok(SOURCE.includes('saveStepPending(pending)'), 'предстоящий ход должен сохраняться');
    assert.ok(SOURCE.includes('if (A.stepSent) { reconcileStep(); return; }'), 'повторный тик должен сверять ход');
    assert.ok(SOURCE.includes('A.manualRequired = true;'), 'неподтверждённый ход должен переходить в ручной режим');
});

test('панель и настройки экономики присутствуют', () => {
    assert.ok(SOURCE.includes('id="mw-arena-economy"'), 'секция экономики должна быть в панели');
    assert.ok(SOURCE.includes('id="arena-soap-amount"'), 'кусок мыла должен отображаться');
    assert.ok(SOURCE.includes('id="arena-box-amount"'), 'коробки должны отображаться');
    assert.ok(SOURCE.includes('id="arena-provider"'), 'поставщик должен отображаться');
    assert.ok(SOURCE.includes('id="arena-series"'), 'серия должна отображаться');
    assert.ok(SOURCE.includes('id="arena-soap-icon"'), 'иконка куска мыла должна быть в панели');
    assert.ok(SOURCE.includes('/@/images/obj/arena/soap.png'), 'иконка должна совпадать с данными игры');
    assert.ok(SOURCE.includes('Кусок мыла:'), 'подпись должна называть кусок мыла');
    assert.ok(!SOURCE.includes('5 кусков мыла = 1 коробка'), 'старая подсказка про мыло должна быть удалена');
    assert.ok(!SOURCE.includes('id="arena-cfg-bringer"'), 'кнопка поставщика должна быть удалена из панели');
    assert.ok(!SOURCE.includes('Поставщик 25 мёда'), 'кнопка поставщика должна быть удалена');
    assert.ok(!SOURCE.includes('id="arena-cfg-autoexchange"'), 'настройка автообмена должна быть удалена');
    assert.ok(!SOURCE.includes('id="arena-cfg-autoboxes"'), 'настройка автооткрытия должна быть удалена');
    assert.ok(!SOURCE.includes('Автообмен'), 'блок Автообмен должен быть удален из панели');
    assert.ok(SOURCE.includes('id="arena-cfg-battlesday"'), 'дневной лимит боёв должен быть настраиваемым');
    assert.ok(!SOURCE.includes('mw-arena-schedule-status'), 'статус расписания должен быть удален из панели');
});