// ===== 設定 =====
// 経過時間(分)ごとにやることを書く。昇順で並べること。
// ※ 中身は仮置き。店の運用に合わせて書き換えてね。
const TASKS = [
  { min: 10, text: "炭の状態チェック（火力・灰）" },
  { min: 20, text: "炭の交換" },
  { min: 30, text: "ヘッドの交換・確認" },
  { min: 40, text: "お客様への声かけ" },
];

const DEFAULT_SEAT_COUNT = 6;
const STORAGE_KEY = "shisha-timer-v1";

// ===== 状態 =====
const seatsEl = document.getElementById("seats");
// 席ごとに「今表示中のやること(min)」を覚えておき、変化したときだけ再描画する
const dueSignature = new Map();
let state = loadState();
let audioCtx = null;
let wakeLock = null;

function newSeat(id) {
  // startedAt: シーシャを出した時刻(ms)。null は空席
  // dismissed: タップで消した「やること」の min の一覧
  return { id, startedAt: null, dismissed: [] };
}

function loadState() {
  try {
    const saved = JSON.parse(localStorage.getItem(STORAGE_KEY));
    if (saved && Array.isArray(saved.seats) && typeof saved.nextId === "number") {
      return saved;
    }
  } catch (_) {
    // 壊れたデータは無視して初期化
  }
  const seats = Array.from({ length: DEFAULT_SEAT_COUNT }, (_, i) => newSeat(i + 1));
  return { seats, nextId: DEFAULT_SEAT_COUNT + 1 };
}

function saveState() {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
}

function findSeat(id) {
  return state.seats.find((s) => s.id === id);
}

// ===== 計算 =====
// 経過時間は「開始時刻との差」で毎回計算するので、
// タブが裏に回っても・リロードしても・スリープしても時間はずれない
function elapsedSec(seat) {
  return seat.startedAt === null ? 0 : Math.floor((Date.now() - seat.startedAt) / 1000);
}

function dueTasks(seat) {
  const sec = elapsedSec(seat);
  return TASKS.filter((t) => sec >= t.min * 60 && !seat.dismissed.includes(t.min));
}

function nextTask(seat) {
  const sec = elapsedSec(seat);
  return TASKS.find((t) => sec < t.min * 60);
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

// ===== 描画 =====
function seatHTML(seat) {
  const header = `
    <div class="seat-head">
      <h2>席 ${seat.id}</h2>
      <button class="ghost" data-action="remove" aria-label="席を削除">削除</button>
    </div>`;

  if (seat.startedAt === null) {
    return `${header}<button class="start" data-action="start">シーシャ提供（開始）</button>`;
  }

  const sec = elapsedSec(seat);
  const dueHTML = dueTasks(seat).map((t) => `
    <button class="task-due" data-action="done" data-min="${t.min}">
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
  dueSignature.set(seat.id, due.map((t) => t.min).join(","));
  return el;
}

function renderAll() {
  seatsEl.replaceChildren(...state.seats.map(makeSeatEl));
}

function renderSeat(seat) {
  const old = seatsEl.querySelector(`[data-id="${seat.id}"]`);
  const el = makeSeatEl(seat);
  if (old) old.replaceWith(el);
}

// ===== 操作 =====
seatsEl.addEventListener("click", (e) => {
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
      seat.dismissed.push(Number(btn.dataset.min));
      saveState();
      renderSeat(seat);
      break;

    case "reset":
      if (!confirm(`席 ${seat.id} をリセットします。よろしいですか？`)) break;
      seat.startedAt = null;
      seat.dismissed = [];
      saveState();
      renderSeat(seat);
      break;

    case "remove":
      if (seat.startedAt !== null && !confirm(`席 ${seat.id} はタイマー動作中です。削除しますか？`)) break;
      state.seats = state.seats.filter((s) => s.id !== seat.id);
      saveState();
      renderAll();
      break;
  }
});

document.getElementById("add-seat").addEventListener("click", () => {
  onUserGesture();
  state.seats.push(newSeat(state.nextId++));
  saveState();
  renderAll();
});

// ===== 定期更新 =====
// 0.5秒ごとに経過時間を書き換え、やることが増えたら該当の席だけ再描画する
function tick() {
  for (const seat of state.seats) {
    if (seat.startedAt === null) continue;
    const el = seatsEl.querySelector(`[data-id="${seat.id}"]`);
    if (!el) continue;

    const sec = elapsedSec(seat);
    const due = dueTasks(seat);
    const sig = due.map((t) => t.min).join(",");
    const prev = dueSignature.get(seat.id) ?? "";

    if (sig !== prev) {
      const prevMins = prev ? prev.split(",").map(Number) : [];
      if (due.some((t) => !prevMins.includes(t.min))) alertUser();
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
