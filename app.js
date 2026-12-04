// ===== 初期値 =====
// 初回起動時と「やること」を全部消した時の参考用。実際の設定は設定タブで変えられる。
const DEFAULT_TASKS = [
  { min: 10, text: "炭の状態チェック（火力・灰）" },
  { min: 20, text: "炭の交換" },
  { min: 30, text: "ヘッドの交換・確認" },
  { min: 40, text: "お客様への声かけ" },
];
const DEFAULT_SEAT_COUNT = 6;
const STORAGE_KEY = "shisha-timer-v1"; // 旧バージョンのデータもこのキーのまま移行する

// ===== 状態 =====
const timerView = document.getElementById("timer-view");
const settingsView = document.getElementById("settings-view");
const taskListEl = document.getElementById("task-list");
const seatListEl = document.getElementById("seat-list");

// 席ごとに「今表示中のやること(ID列)」を覚えておき、変化したときだけ再描画する
const dueSignature = new Map();
let state = loadState();
let audioCtx = null;
let wakeLock = null;

function newId() {
  return Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
}

function newSeat(id) {
  // startedAt: シーシャを出した時刻(ms)。null は空席
  // dismissed: タップで消した「やること」のIDの一覧
  return { id, name: `席 ${id}`, startedAt: null, dismissed: [] };
}

function defaultState() {
  return {
    seats: Array.from({ length: DEFAULT_SEAT_COUNT }, (_, i) => newSeat(i + 1)),
    nextId: DEFAULT_SEAT_COUNT + 1,
    tasks: DEFAULT_TASKS.map((t) => ({ id: newId(), min: t.min, text: t.text })),
  };
}

function loadState() {
  let saved = null;
  try {
    saved = JSON.parse(localStorage.getItem(STORAGE_KEY));
  } catch (_) {
    // 壊れたデータは無視して初期化
  }
  if (!saved || !Array.isArray(saved.seats) || typeof saved.nextId !== "number") {
    return defaultState();
  }

  // 旧バージョン(やること未保存)の移行: 既存の「消した記録」は分数で持っていたのでIDに変換する
  if (!Array.isArray(saved.tasks)) {
    saved.tasks = DEFAULT_TASKS.map((t) => ({ id: newId(), min: t.min, text: t.text }));
  }
  for (const seat of saved.seats) {
    seat.name = seat.name || `席 ${seat.id}`;
    seat.dismissed = (seat.dismissed || [])
      .map((d) => (typeof d === "number" ? saved.tasks.find((t) => t.min === d)?.id : d))
      .filter(Boolean);
  }
  return saved;
}

function saveState() {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
}

function findSeat(id) {
  return state.seats.find((s) => s.id === id);
}

function findTask(id) {
  return state.tasks.find((t) => t.id === id);
}

// ===== 計算 =====
// 経過時間は「開始時刻との差」で毎回計算するので、
// タブが裏に回っても・リロードしても・スリープしても時間はずれない
function elapsedSec(seat) {
  return seat.startedAt === null ? 0 : Math.floor((Date.now() - seat.startedAt) / 1000);
}

function sortedTasks() {
  return state.tasks.slice().sort((a, b) => a.min - b.min);
}

function dueTasks(seat) {
  const sec = elapsedSec(seat);
  return sortedTasks().filter((t) => sec >= t.min * 60 && !seat.dismissed.includes(t.id));
}

function nextTask(seat) {
  const sec = elapsedSec(seat);
  return sortedTasks().find((t) => sec < t.min * 60);
}

function formatTime(sec) {
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = sec % 60;
  const mm = String(m).padStart(2, "0");
  const ss = String(s).padStart(2, "0");
  return h > 0 ? `${h}:${mm}:${ss}` : `${mm}:${ss}`;
}

function esc(s) {
  return String(s).replace(/[&<>"']/g, (c) => (
    { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]
  ));
}

// ===== タイマー画面の描画 =====
function seatHTML(seat) {
  const header = `<div class="seat-head"><h2>${esc(seat.name)}</h2></div>`;

  if (seat.startedAt === null) {
    return `${header}<button class="start" data-action="start">シーシャ提供（開始）</button>`;
  }

  const sec = elapsedSec(seat);
  const dueHTML = dueTasks(seat).map((t) => `
    <button class="task-due" data-action="done" data-task="${t.id}">
      <span class="task-min">${t.min}分経過</span>
      <span class="task-text">${esc(t.text)}</span>
      <span class="task-hint">やったらタップで消す</span>
    </button>`).join("");

  const next = nextTask(seat);
  const nextHTML = next
    ? `<div class="next">次: ${esc(next.text)}（${next.min}分まで <span data-next>${formatTime(next.min * 60 - sec)}</span>）</div>`
    : `<div class="next done">全タスクの時間を経過</div>`;

  return `${header}
    <div class="elapsed" data-elapsed>${formatTime(sec)}</div>
    <div class="minutes">経過 <span data-minutes>${Math.floor(sec / 60)}</span> 分</div>
    <div class="due-list">${dueHTML}</div>
    ${nextHTML}
    <button class="reset" data-action="reset">リセット（席を空ける）</button>`;
}

function makeSeatEl(seat) {
  const el = document.createElement("article");
  const due = dueTasks(seat);
  el.className = "seat"
    + (seat.startedAt !== null ? " active" : "")
    + (due.length ? " alert" : "");
  el.dataset.id = seat.id;
  el.innerHTML = seatHTML(seat);
  dueSignature.set(seat.id, due.map((t) => t.id).join(","));
  return el;
}

function renderAll() {
  timerView.replaceChildren(...state.seats.map(makeSeatEl));
}

function renderSeat(seat) {
  const old = timerView.querySelector(`[data-id="${seat.id}"]`);
  const el = makeSeatEl(seat);
  if (old) old.replaceWith(el);
}

// ===== 設定画面の描画 =====
function renderSettings() {
  taskListEl.innerHTML = state.tasks.map((t) => `
    <div class="row" data-task-id="${t.id}">
      <input class="min" type="number" inputmode="numeric" min="1" step="1" value="${t.min}" aria-label="経過分数">
      <span class="unit">分</span>
      <input class="text" type="text" value="${esc(t.text)}" placeholder="やること" aria-label="やること">
      <button class="del" data-action="del-task">削除</button>
    </div>`).join("") || `<p class="hint">やることはまだありません</p>`;

  seatListEl.innerHTML = state.seats.map((s) => `
    <div class="row" data-seat-id="${s.id}">
      <input class="text" type="text" value="${esc(s.name)}" placeholder="席の名前" aria-label="席の名前">
      <button class="del" data-action="del-seat">削除</button>
    </div>`).join("") || `<p class="hint">席はまだありません</p>`;
}

function showView(name) {
  timerView.hidden = name !== "timer";
  settingsView.hidden = name !== "settings";
  document.querySelectorAll(".tab").forEach((b) => {
    b.classList.toggle("active", b.dataset.view === name);
  });
  if (name === "timer") renderAll();
  else renderSettings();
}

// ===== タイマー画面の操作 =====
timerView.addEventListener("click", (e) => {
  const btn = e.target.closest("button[data-action]");
  if (!btn) return;
  onUserGesture();

  const seat = findSeat(Number(btn.closest("[data-id]").dataset.id));
  if (!seat) return;

  switch (btn.dataset.action) {
    case "start":
      seat.startedAt = Date.now();
      seat.dismissed = [];
      saveState();
      renderSeat(seat);
      break;

    case "done":
      seat.dismissed.push(btn.dataset.task);
      saveState();
      renderSeat(seat);
      break;

    case "reset":
      if (!confirm(`${seat.name} をリセットします。よろしいですか？`)) break;
      seat.startedAt = null;
      seat.dismissed = [];
      saveState();
      renderSeat(seat);
      break;
  }
});

// ===== 設定画面の操作 =====
document.getElementById("add-task").addEventListener("click", () => {
  onUserGesture();
  const maxMin = state.tasks.reduce((m, t) => Math.max(m, t.min), 0);
  state.tasks.push({ id: newId(), min: maxMin + 10, text: "" });
  saveState();
  renderSettings();
  taskListEl.querySelector(".row:last-child .text").focus();
});

document.getElementById("add-seat").addEventListener("click", () => {
  onUserGesture();
  state.seats.push(newSeat(state.nextId++));
  saveState();
  renderSettings();
});

settingsView.addEventListener("click", (e) => {
  const btn = e.target.closest("button[data-action]");
  if (!btn) return;
  onUserGesture();

  if (btn.dataset.action === "del-task") {
    const id = btn.closest("[data-task-id]").dataset.taskId;
    const task = findTask(id);
    if (!task || !confirm(`「${task.text || "（無題）"}」を削除しますか？`)) return;
    state.tasks = state.tasks.filter((t) => t.id !== id);
    saveState();
    renderSettings();
  }

  if (btn.dataset.action === "del-seat") {
    const seat = findSeat(Number(btn.closest("[data-seat-id]").dataset.seatId));
    if (!seat) return;
    if (seat.startedAt !== null && !confirm(`${seat.name} はタイマー動作中です。削除しますか？`)) return;
    state.seats = state.seats.filter((s) => s.id !== seat.id);
    saveState();
    renderSettings();
  }
});

// 入力の確定(blur / Enter)で保存する。入力中に再描画すると打ちづらいので change だけ使う
settingsView.addEventListener("change", (e) => {
  const input = e.target;

  const taskRow = input.closest("[data-task-id]");
  if (taskRow) {
    const task = findTask(taskRow.dataset.taskId);
    if (!task) return;
    if (input.classList.contains("min")) {
      const v = Math.round(Number(input.value));
      if (v >= 1) task.min = v;
      input.value = task.min; // 不正な値は元に戻す
    } else if (input.classList.contains("text")) {
      task.text = input.value.trim() || "（無題）";
      input.value = task.text;
    }
    saveState();
    return;
  }

  const seatRow = input.closest("[data-seat-id]");
  if (seatRow) {
    const seat = findSeat(Number(seatRow.dataset.seatId));
    if (!seat) return;
    seat.name = input.value.trim() || `席 ${seat.id}`;
    input.value = seat.name;
    saveState();
  }
});

document.querySelector(".tabs").addEventListener("click", (e) => {
  const btn = e.target.closest(".tab");
  if (btn) showView(btn.dataset.view);
});

// ===== 定期更新 =====
// 0.5秒ごとに経過時間を書き換え、やることが増えたら該当の席だけ再描画する
function tick() {
  if (timerView.hidden) return;
  for (const seat of state.seats) {
    if (seat.startedAt === null) continue;
    const el = timerView.querySelector(`[data-id="${seat.id}"]`);
    if (!el) continue;

    const sec = elapsedSec(seat);
    const due = dueTasks(seat);
    const sig = due.map((t) => t.id).join(",");
    const prev = dueSignature.get(seat.id) ?? "";

    if (sig !== prev) {
      const prevIds = prev ? prev.split(",") : [];
      if (due.some((t) => !prevIds.includes(t.id))) alertUser();
      renderSeat(seat);
      continue;
    }

    el.querySelector("[data-elapsed]").textContent = formatTime(sec);
    el.querySelector("[data-minutes]").textContent = Math.floor(sec / 60);
    const next = nextTask(seat);
    const nextEl = el.querySelector("[data-next]");
    if (next && nextEl) nextEl.textContent = formatTime(next.min * 60 - sec);
  }
}

// ===== 通知(音・バイブ) =====
// 音はブラウザの仕様上、最初のタップの後でないと鳴らせない
function onUserGesture() {
  if (!audioCtx) {
    const Ctx = window.AudioContext || window.webkitAudioContext;
    if (Ctx) audioCtx = new Ctx();
  }
  if (audioCtx && audioCtx.state === "suspended") audioCtx.resume();
  keepScreenOn();
}

function alertUser() {
  if (navigator.vibrate) navigator.vibrate([200, 100, 200]);
  if (!audioCtx || audioCtx.state !== "running") return;
  const t = audioCtx.currentTime;
  const osc = audioCtx.createOscillator();
  const gain = audioCtx.createGain();
  osc.frequency.value = 880;
  gain.gain.setValueAtTime(0.25, t);
  gain.gain.exponentialRampToValueAtTime(0.001, t + 0.6);
  osc.connect(gain).connect(audioCtx.destination);
  osc.start(t);
  osc.stop(t + 0.6);
}

// ===== 画面スリープ防止 =====
// 対応ブラウザでは画面を点けたままにする(非対応なら何もしない)
async function keepScreenOn() {
  try {
    if ("wakeLock" in navigator && document.visibilityState === "visible" && !wakeLock) {
      wakeLock = await navigator.wakeLock.request("screen");
      wakeLock.addEventListener("release", () => { wakeLock = null; });
    }
  } catch (_) {
    // 取得できなくてもタイマー自体は動く
  }
}

document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible") {
    keepScreenOn();
    tick();
  }
});

// ===== 起動 =====
renderAll();
setInterval(tick, 500);
