# Arena — полная стратегия развития и реализации

Статус: активный план после Stage 8.
Источник кода: `AI MyWay.user.js`.
Дата подготовки: 2027-01-02.

## 1. Цель

Сделать модуль Arena надёжной системой записи, подготовки, боя и восстановления:

- не ломать штатный боевой цикл;
- сохранять явную привязку действий и результатов;
- разделять фактическую телеметрии, решения DEN и обучение модели;
- не применять непроверенную модель автоматически;
- исключать repeat, reload и ambiguous-состояния;
- поддерживать ручное управление и безопасное восстановление.

## 2. Аудит текущего состояния

### 2.1 Реализовано и проверено

- [x] Единственный source-файл переименован в `AI MyWay.user.js`.
- [x] Legacy-bridge удалён из репозитория.
- [x] Версия userscript установлена в 5.3.1.
- [x] Версия модуля Arena установлена в 2.14.
- [x] Release-check заменён на проверку единственного source-файла.
- [x] Все тестовые ссылки переведены на `AI MyWay.user.js`.
- [x] Targeted Stage 5-8 тесты пройдены: 84/84.
- [x] `node --check`, release-check и `git diff --check` пройдены.
- [x] Секретный staged-scan не обнаружил приватных payloads.
- [x] Схема репликации Stage 5: objective BattleTelemetry separate.
- [x] Persistent queue с ack и retry.
- [x] DEN decisionId/decisionSeq.
- [x] Состояния open/closed/ambiguous/abandoned.
- [x] Идемпотентность обучения.
- [x] Загруженный recovery и sanitization memoryVersion.
- [x] Stage 6 role-токены и loopback-only server.
- [x] Stage 7 temporal validation and candidate reports.
- [x] Stage 8 manual activation, snapshot and rollback.

### 2.2 Требования к исправлению

- [ ] Уточнить и проверить все фазовые переходы Arena:
  idle → waiting_registration → registration_available → registering →
  registered → wait_fight → fighting → finished.
- [ ] Проверить защита от зависания `busy` при каждом exit-пути.
- [ ] Проверить повторную запись при неполном ответе сервера.
- [ ] Проверить восстановление pending после reload.
- [ ] Проверить обратный порядок результатов нескольких ходов.
- [ ] Проверить неоднозначные duplicate log/events.
- [ ] Проверить бой в нескольких вкладках/профилях.
- [ ] Проверить видимость и доступность UI-кнопок на живой DOM-разметке.
- [ ] Проверить реальный live fight parser и result parser.
- [ ] Проверить отсутствие утечки telemetry secrets в userscript, git и README.
- [ ] Проверить совместимость старых localStorage/ sessionStorage ключей.
- [ ] Проверить ограничение history/log/journal storage.

### 2.3 Найденные архитектурные риски

1. Боевой цикл и transport имеют несколько точек восстановления.
2. Парсинг логов зависит от текста DOM и названий противника.
3. Повторный идентификатор боя не всегда имеет доказательство повторного хода.
4. Network recovery и busy watchdog должны быть единым lifecycle-контуром.
5. Telemetry DNS/tunnel endpoint является runtime-настройкой и не должен попадать в git.
6. Browser-local localStorage является ненадёжным хранилищем при многовкладочности.
7. Manual mode должен восстанавливаться только после подтверждённых данных.
8. Активная модель должна быть версии v1 и иметь совместимый snapshot hash.

## 3. Стратегия развития

### Phase A — Stabilization

- Объединить инварианты lifecycle в единую матрицу состояний.
- Проверить все переходы и таймауты тестами.
- Устранить расхождение live DOM и saved state.
- Сохранить текущий fallback `pickZones`.

### Phase B — Evidence and telemetry

- Разделить objective BattleTelemetry и DEN Journal.
- Не обучать на эвристических/manual действиях.
- Сохранять queue до server ack.
- Не сохранять secret tokens и active model hashes в Git.

### Phase C — DEN quality

- Не использовать BattleTelemetry напрямую в decision journal.
- Использовать только closed и доказуемо уникальные решения.
- Сохранять model version и decisionSeq.
- Оставить active model under manual ROOT control.

### Phase D — Candidate governance

- Temporal folds и independent holdout.
- Top-1/Top-2, Brier, log-loss, calibration и stability.
- Candidate only manually activated.
- Snapshot and rollback required.

### Phase E — Real-world verification

- Live Arena smoke test.
- 1/10/50 fight soak test.
- Recovery after reload.
- Empty/incomplete logs.
- Server unavailable/recovered.
- Duplicate and reverse-order results.

## 4. Порядок реализации

1. [ ] Зафиксировать таблицу состояний Arena.
2. [ ] Добавить тесты для всех переходов и timeout branches.
3. [ ] Убрать ambiguity и duplicate pending paths.
4. [ ] Унифицировать DOM parsers для результата боя.
5. [ ] Усилить queue replay и ack status.
6. [ ] Добавить integrity-check активного model snapshot.
7. [ ] Добавить repeatable soak test.
8. [ ] Провести ручную live verification.
9. [ ] Обновить README и version.
10. [ ] Выполнить release merge и push.

## 5. Контракт данных

BattleTelemetry:

- содержит только фактические события боя;
- не содержит decisionId;
- не содержит formulaWeights;
- может собраться независимо от ROOT/DEMO trust;
- сохраняется и отправляется по eventId.

DEN Decision Journal:

- содержит только решения, принятые DEN;
- требует decisionId/decisionSeq;
- закрывается только по доказанному result;
- не смешивается с BattleTelemetry.

## 6. Запреты

- Не менять боевую механику Arena без доказанной необходимости.
- Не менять `pickZones` fallback.
- Не менять UI ROOT/DEMO ради телеметрии.
- Не включать remote port напрямую.
- Не хранить secret в userscript или git.
- Не активировать candidate автоматически.
- Не читать/изменять DM.

## 7. Проверки перед релизом

- [x] `node --check "AI MyWay.user.js"`.
- [ ] Полный test suite.
- [x] `git diff --check`.
- [ ] Secret scan staged diff.
- [x] Отсутствие bridge references в активном коде и документации.
- [x] DM unchanged.
- [ ] Manual Arena scenarios documented.
