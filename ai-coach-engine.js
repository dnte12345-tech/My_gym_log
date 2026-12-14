/* Lift Lab AI Coach — deterministic calculation core (v1.1, isolated preview).
 * No UI, network, storage, or automatic program mutation.
 * The caller supplies the current exercise coefficient map and equipment load steps.
 */
(function (root, factory) {
  'use strict';
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.LiftLabAICoachEngine = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  function validDateKey(value) {
    if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
    const d = new Date(value + 'T00:00:00.000Z');
    return Number.isFinite(d.getTime()) && d.toISOString().slice(0, 10) === value;
  }

  function validSet(row) {
    return !!row && typeof row === 'object' && !Array.isArray(row) &&
      typeof row.exercise === 'string' && row.exercise.trim().length > 0 &&
      validDateKey(row.dateStr) && row.weight !== undefined && row.weight !== null && row.weight !== '' &&
      Number.isFinite(Number(row.weight)) && Number(row.weight) >= 0 && row.reps !== undefined && row.reps !== null && row.reps !== '' &&
      Number.isInteger(Number(row.reps)) && Number(row.reps) > 0;
  }

  function normalizeRir(row) {
    const value = row && (row.rir !== undefined ? row.rir : row.RIR);
    if (value === undefined || value === null || value === '') return null;
    const n = Number(value);
    return Number.isFinite(n) && n >= 0 && n <= 10 ? n : null;
  }

  function analyzeHistory(logs, coefficients, options) {
    options = options || {};
    coefficients = coefficients || {};
    const rows = Array.isArray(logs) ? logs : [];
    const sessions = new Map();
    const exerciseNames = new Set();
    const diagnostics = { total: rows.length, valid: 0, work: 0, warmup: 0, unknownType: 0, invalid: 0, unmappedExercises: [] };
    const muscleVolume = {};
    const muscleVolumeByWeek = {};

    rows.forEach(row => {
      if (!validSet(row)) { diagnostics.invalid++; return; }
      diagnostics.valid++;
      const type = typeof row.setType === 'string' ? row.setType.toUpperCase() : '';
      if (type === 'WARMUP') { diagnostics.warmup++; return; }
      if (type !== 'WORK') { diagnostics.unknownType++; return; }
      diagnostics.work++;
      const name = row.exercise.trim();
      exerciseNames.add(name);
      if (!sessions.has(row.dateStr)) sessions.set(row.dateStr, new Map());
      const day = sessions.get(row.dateStr);
      if (!day.has(name)) day.set(name, []);
      day.get(name).push({ weight: Number(row.weight), reps: Number(row.reps), rir: normalizeRir(row) });

      const map = coefficients[name];
      if (!map || typeof map !== 'object') {
        if (!diagnostics.unmappedExercises.includes(name)) diagnostics.unmappedExercises.push(name);
      } else {
        const date = new Date(row.dateStr + 'T00:00:00.000Z');
        const day = (date.getUTCDay() + 6) % 7;
        date.setUTCDate(date.getUTCDate() - day);
        const weekStart = date.toISOString().slice(0, 10);
        if (!muscleVolumeByWeek[weekStart]) muscleVolumeByWeek[weekStart] = {};
        Object.entries(map).forEach(([muscle, coefficient]) => {
          const c = Number(coefficient);
          if (Number.isFinite(c) && c > 0 && c <= 1) {
            muscleVolume[muscle] = (muscleVolume[muscle] || 0) + c;
            muscleVolumeByWeek[weekStart][muscle] = (muscleVolumeByWeek[weekStart][muscle] || 0) + c;
          }
        });
      }
    });

    const sessionSummary = [...sessions.entries()].sort((a, b) => a[0].localeCompare(b[0])).map(([date, exercises]) => {
      let setCount = 0;
      exercises.forEach(sets => { setCount += sets.length; });
      return { date, exerciseCount: exercises.size, workSets: setCount };
    });
    const exerciseSummary = {};
    [...exerciseNames].sort().forEach(name => {
      const history = [];
      sessions.forEach((exercises, date) => {
        if (exercises.has(name)) history.push({ date, sets: exercises.get(name) });
      });
      history.sort((a, b) => a.date.localeCompare(b.date));
      exerciseSummary[name] = { sessions: history.length, workSets: history.reduce((n, x) => n + x.sets.length, 0), history };
    });

    diagnostics.unmappedExercises.sort();
    return {
      diagnostics,
      sessions: sessionSummary,
      exerciseSummary,
      muscleVolume: Object.fromEntries(Object.entries(muscleVolume).sort((a, b) => b[1] - a[1])),
      muscleVolumeByWeek
    };
  }

  function inferLoadStep(rows, exercise) {
    const values = [...new Set(rows.filter(r => validSet(r) && r.exercise === exercise && String(r.setType || '').toUpperCase() === 'WORK')
      .map(r => Number(r.weight)).filter(n => n > 0))].sort((a, b) => a - b);
    const diffs = [];
    for (let i = 1; i < values.length; i++) {
      const d = Math.round((values[i] - values[i - 1]) * 1000) / 1000;
      if (d > 0) diffs.push(d);
    }
    return diffs.length ? Math.min(...diffs) : null;
  }

  function recommendExercise(exercise, logs, options) {
    options = options || {};
    const rows = Array.isArray(logs) ? logs : [];
    const minReps = Number.isInteger(options.minReps) ? options.minReps : 8;
    const maxReps = Number.isInteger(options.maxReps) ? options.maxReps : 12;
    const minSets = Number.isInteger(options.minSetsPerSession) ? options.minSetsPerSession : 2;
    const validWork = rows.filter(r => validSet(r) && r.exercise === exercise && String(r.setType || '').toUpperCase() === 'WORK');
    const byDate = new Map();
    validWork.forEach(r => {
      if (!byDate.has(r.dateStr)) byDate.set(r.dateStr, []);
      byDate.get(r.dateStr).push({ weight: Number(r.weight), reps: Number(r.reps), rir: normalizeRir(r) });
    });
    const history = [...byDate.entries()].sort((a, b) => a[0].localeCompare(b[0])).map(([date, sets]) => ({ date, sets }));
    const recent = history.slice(-2);
    const base = { exercise, repRange: [minReps, maxReps], sessionsAvailable: history.length, recentSessions: recent.map(x => x.date) };

    if (recent.length < 2) return { ...base, status: 'insufficient_history', confidence: 'low', targetWeight: null,
      reason: 'Для осторожной оценки нужны как минимум две тренировки с этим упражнением и явно отмеченными рабочими подходами.' };
    if (recent.some(x => x.sets.length < minSets)) return { ...base, status: 'insufficient_sets', confidence: 'low', targetWeight: null,
      reason: `В каждой из двух последних тренировок нужно не менее ${minSets} рабочих подходов.` };

    const allAtTop = recent.every(session => session.sets.every(set => set.reps >= maxReps));
    if (!allAtTop) {
      const recentRepCounts = recent.map(session => ({ date: session.date, reps: session.sets.map(set => set.reps) }));
      const detail = recentRepCounts.map(session => `${session.date}: ${session.reps.join('/')}`).join(' · ');
      return { ...base, status: 'hold', confidence: 'medium', targetWeight: null, recentRepCounts,
        reason: `Повторы по двум последним занятиям (в порядке подходов): ${detail}. Цель — ${maxReps} повторений в каждом рабочем подходе. Пока добираем повторы с текущим весом; повышать его рано.` };
    }

    const allRirKnown = recent.every(session => session.sets.every(set => set.rir !== null));
    const rirSafe = allRirKnown && recent.every(session => session.sets.every(set => set.rir >= 1 && set.rir <= 3));
    if (allRirKnown && !rirSafe) return { ...base, status: 'hold', confidence: 'medium', targetWeight: null,
      reason: 'Повторы достигнуты, но запас повторений вне целевого диапазона 1–3. Вес пока не повышаем.' };

    const lastSets = recent[recent.length - 1].sets;
    const currentWeight = Math.max(...lastSets.map(s => s.weight));
    const configuredStep = Number(options.loadStep);
    const inferredStep = options.allowInferredStep === true ? inferLoadStep(rows, exercise) : null;
    const loadStep = Number.isFinite(configuredStep) && configuredStep > 0 ? configuredStep : inferredStep;
    if (!loadStep) return { ...base, status: 'needs_load_step', confidence: 'low', targetWeight: null,
      reason: 'Прогресс по повторам подтверждён, но шаг доступного оборудования не задан. Нельзя безопасно назвать следующий вес.' };

    const targetWeight = Math.round((currentWeight + loadStep) * 1000) / 1000;
    return { ...base, status: 'increase_load', confidence: allRirKnown ? 'medium' : 'low', currentWeight, loadStep,
      loadStepSource: Number.isFinite(configuredStep) && configuredStep > 0 ? 'configured' : 'inferred_from_history_assumption',
      targetWeight, reason: allRirKnown
        ? `Два занятия подряд все рабочие подходы выполнены по ${maxReps} повторений при RIR 1–3. Предлагается минимальный шаг оборудования.`
        : `Два занятия подряд все рабочие подходы достигли ${maxReps} повторений. RIR не записывается, поэтому уверенность низкая; предлагается только минимальный наблюдаемый шаг.` };
  }

  function analyzeBodyWeight(records) {
    const valid = (Array.isArray(records) ? records : []).filter(r => r && validDateKey(r.dateStr) && Number.isFinite(Number(r.weight)) && Number(r.weight) > 0)
      .map(r => ({ date: r.dateStr, weight: Number(r.weight) })).sort((a, b) => a.date.localeCompare(b.date));
    if (!valid.length) return { count: 0, latest: null, change: null, trend: 'insufficient_data' };
    const first = valid[0], latest = valid[valid.length - 1];
    return { count: valid.length, latest, change: Math.round((latest.weight - first.weight) * 100) / 100,
      trend: valid.length < 2 ? 'insufficient_data' : latest.weight < first.weight ? 'decreasing' : latest.weight > first.weight ? 'increasing' : 'stable' };
  }

  return { validDateKey, analyzeHistory, recommendExercise, analyzeBodyWeight };
});
