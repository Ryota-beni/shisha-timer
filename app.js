// ===== 初期値 =====
// 初回起動時の参考用。実際の設定は設定タブで変えられる。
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
const seatGridEl = document.getElementById("seat-grid");
const pendingEl = document.getElementById("pending");
const settingsView = document.getElementById("settings-view");
const taskListEl = document.getElementById("task-list");
const seatListEl = document.getElementById("seat-list");

// 席ごとに「今表示中のやること(ID列)」を覚えておき、変化したかを判定する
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

  // 旧バージョン(やること未保存)の移行: 消した記録は分数で持っていたのでIDに変換する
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

// 溜まっているやることは「設定の一覧の並び順」で表示する(分数順ではない)
function dueTasks(seat) {
  const sec = elapsedSec(seat);
  return state.tasks.filter((t) => sec >= t.min * 60 && !seat.dismissed.includes(t.id));
}

function nextTask(seat) {
  const sec = elapsedSec(seat);
  return sortedTasks().find((t) => sec < t.min * 60);
}

// 直前のやること〜次のやること の間を 0〜100% で返す(次の時間の進捗バー用)
function progressPercent(seat, next) {
  if (!next) return 100;
  const sorted = sortedTasks();
  const idx = sorted.indexOf(next);
  const startSec = idx > 0 ? sorted[idx - 1].min * 60 : 0;
  const endSec = next.min * 60;
  if (endSec <= startSec) return 100;
  const pct = ((elapsedSec(seat) - startSec) / (endSec - startSec)) * 100;
  return Math.min(100, Math.max(0, pct));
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
// カードの中身は「開始前」「動作中」で同じ高さの領域を使うので、開始しても広がらない
function activeHTML(seat, sec, next) {
  const nextHTML = next
    ? `<span class="next-label">NEXT</span>
       <span class="next-text">${esc(next.text)}</span>
       <span class="next-time" data-next>${formatTime(next.min * 60 - sec)}</span>`
    : `<span class="next-text done">すべて経過</span>`;

  return `
    <div class="seat-head">
      <h2>${esc(seat.name)}</h2>
      <button class="ghost" data-action="reset">リセット</button>
    </div>
    <div class="face"><div class="elapsed" data-elapsed>${formatTime(sec)}</div></div>
    <div class="next-line">${nextHTML}</div>
    <div class="next-bar"><span data-bar style="width:${progressPercent(seat, next)}%"></span></div>`;
}

function idleHTML(seat) {
  return `
    <div class="seat-head"><h2>${esc(seat.name)}</h2></div>
    <div class="face"><button class="start" data-action="start">スタート<small>シーシャ提供</small></button></div>
    <div class="next-line"><span class="next-text idle">空席</span></div>
    <div class="next-bar"></div>`;
}

function makeSeatEl(seat) {
  const active = seat.startedAt !== null;
  const due = dueTasks(seat);
  const el = document.createElement("article");
  el.className = "seat"
    + (active ? " active" : "")
    + (due.length ? " alert" : "");
  el.dataset.id = seat.id;
  el.innerHTML = active
    ? activeHTML(seat, elapsedSec(seat), nextTask(seat))
    : idleHTML(seat);
  dueSignature.set(seat.id, due.map((t) => t.id).join(","));
  return el;
}

function renderPending() {
  const items = [];
  for (const seat of state.seats) {
    if (seat.startedAt === null) continue;
    for (const task of dueTasks(seat)) items.push({ seat, task });
  }

  const listHTML = items.length
    ? `<p class="hint">やり終わったらタップで消す（席の時計部分をタップでも完了）</p>
       <div class="pending-list">${items.map(({ seat, task }) => `
         <button class="pending-item" data-action="done" data-seat="${seat.id}" data-task="${task.id}">
           <span class="p-seat">${esc(seat.name)}</span>
           <span class="p-text">${esc(task.text)}</span>
           <span class="p-min">${task.min}分</span>
         </button>`).join("")}
       </div>`
    : `<p class="hint">いまやることはありません</p>`;

  pendingEl.innerHTML = `
    <div class="pending-head">
      <h2>溜まっているやること</h2>
      <span class="count">${items.length}</span>
    </div>
    ${listHTML}`;
}

function renderAll() {
  seatGridEl.replaceChildren(...state.seats.map(makeSeatEl));
  renderPending();
}

// ===== 設定画面の描画 =====
function renderSettings() {
  taskListEl.innerHTML = state.tasks.map((t) => `
    <div class="row" data-task-id="${t.id}">
      <span class="handle" aria-label="ドラッグで並び替え" title="ドラッグで並び替え">⠿</span>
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
  if (!btn) {
    // 動作中の席の時計部分をタップ: その席で一番古く溜まっているやることを完了にする
    const face = e.target.closest(".seat.active .face");
    if (!face) return;
    const seat = findSeat(Number(face.closest("[data-id]").dataset.id));
    const due = seat ? dueTasks(seat) : [];
    if (!due.length) return;
    onUserGesture();
    seat.dismissed.push(due[0].id);
    saveState();
    renderAll();
    return;
  }
  onUserGesture();

  // 溜まっているやること(下のリスト)をタップして消す
  if (btn.dataset.action === "done") {
    const seat = findSeat(Number(btn.dataset.seat));
    if (!seat) return;
    seat.dismissed.push(btn.dataset.task);
    saveState();
    renderAll();
    return;
  }

  const seat = findSeat(Number(btn.closest("[data-id]").dataset.id));
  if (!seat) return;

  switch (btn.dataset.action) {
    case "start":
      seat.startedAt = Date.now();
      seat.dismissed = [];
      saveState();
      renderAll();
      break;

    case "reset":
      if (!confirm(`${seat.name} をリセットします。よろしいですか？`)) break;
      seat.startedAt = null;
      seat.dismissed = [];
      saveState();
      renderAll();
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

// やることの並び替え(ポインターイベントなのでマウスもタッチも同じ動き)
let drag = null;

taskListEl.addEventListener("pointerdown", (e) => {
  const handle = e.target.closest(".handle");
  if (!handle) return;
  const row = handle.closest("[data-task-id]");
  const rows = [...taskListEl.querySelectorAll("[data-task-id]")];
  const index = rows.indexOf(row);
  drag = { row, rows, index, toIndex: index, startY: e.clientY };
  handle.setPointerCapture(e.pointerId);
  row.classList.add("dragging");
  e.preventDefault();
});

taskListEl.addEventListener("pointermove", (e) => {
  if (!drag) return;
  const dy = e.clientY - drag.startY;
  drag.row.style.transform = `translateY(${dy}px)`;

  // ドラッグ中の行の中心が、他の行の中心を超えた数で挿入位置を決める
  const draggedRect = drag.row.getBoundingClientRect();
  const centerY = draggedRect.top + draggedRect.height / 2;
  let to = 0;
  for (const r of drag.rows) {
    if (r === drag.row) continue;
    const rect = r.getBoundingClientRect();
    if (rect.top + rect.height / 2 < centerY) to++;
  }
  drag.toIndex = to;
});

function endDrag() {
  if (!drag) return;
  const { row, index, toIndex } = drag;
  drag = null;
  row.style.transform = "";
  row.classList.remove("dragging");
  if (toIndex === index) return;

  const tasks = state.tasks.slice();
  const [moved] = tasks.splice(index, 1);
  tasks.splice(toIndex, 0, moved);
  state.tasks = tasks;
  saveState();
  renderSettings();
}
taskListEl.addEventListener("pointerup", endDrag);
taskListEl.addEventListener("pointercancel", endDrag);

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
// 0.5秒ごとに経過時間などの文字だけ書き換える。
// やることが増えた・消えたときだけ全体を描き直す
function tick() {
  if (timerView.hidden) return;

  let changed = false;
  let newlyDue = false;
  for (const seat of state.seats) {
    if (seat.startedAt === null) continue;
    const due = dueTasks(seat);
    const sig = due.map((t) => t.id).join(",");
    const prev = dueSignature.get(seat.id) ?? "";
    if (sig !== prev) {
      changed = true;
      const prevIds = prev ? prev.split(",") : [];
      if (due.some((t) => !prevIds.includes(t.id))) newlyDue = true;
    }
  }
  if (changed) {
    if (newlyDue) alertUser();
    renderAll();
    return;
  }

  for (const seat of state.seats) {
    if (seat.startedAt === null) continue;
    const el = seatGridEl.querySelector(`[data-id="${seat.id}"]`);
    if (!el) continue;

    const sec = elapsedSec(seat);
    const next = nextTask(seat);
    el.querySelector("[data-elapsed]").textContent = formatTime(sec);
    const nextTimeEl = el.querySelector("[data-next]");
    if (next && nextTimeEl) nextTimeEl.textContent = formatTime(next.min * 60 - sec);
    el.querySelector("[data-bar]").style.width = `${progressPercent(seat, next)}%`;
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
