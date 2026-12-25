/* ============================================================
   バスケ スコアシート アプリ本体
   - 入力 UI（試合情報 / 選手登録 / 記録 / 修正）
   - 公式シートは JBA 公式様式画像の上に canvas で記入を重ね描き
   - 音声入力・メンバー表 OCR・バックアップ・スリープ防止は
     MainActivity 側のブリッジ（AndroidVoice / AndroidOcr /
     AndroidSave / AndroidBackup / AndroidScreen）と連携する
   - データは localStorage に自動保存
   ============================================================ */
'use strict';

var APP_VERSION = '2.07';
var APP_VERSION_CODE = 112;

var STORE_KEY = 'minibas-scoresheet-v1';
var PRACTICE_KEY = 'minibas-scoresheet-practice-v1';
var ARCHIVE_KEY = 'minibas-scoresheet-archive-v1';
var PRACTICE_ARCHIVE_KEY = 'minibas-scoresheet-practice-archive-v1';
var MODE_KEY = 'minibas-scoresheet-mode-v1';
var GUIDE_DONE_KEY = 'minibas-scoresheet-guide-done-v1'; /* 初回案内を表示済みか */
function isPractice() {
  try { return localStorage.getItem(MODE_KEY) === 'practice'; } catch (e) { return false; }
}
function storeKey() { return isPractice() ? PRACTICE_KEY : STORE_KEY; }
function archiveKey() { return isPractice() ? PRACTICE_ARCHIVE_KEY : ARCHIVE_KEY; }

/* ---------- localStorage の読み書き（共通ヘルパー） ----------
   JSON 値の読み書きはここに集約する。読めない・壊れている場合は
   fallback を返し、書き込みの失敗は黙って無視する（従来どおり）。
   生文字列の読み書きが要る場所（モードや画面設定のキー）は
   writeText / 直接の getItem を使う。 */
function readJson(key, fallback) {
  try {
    var v = JSON.parse(localStorage.getItem(key));
    return v == null ? fallback : v;
  } catch (e) { return fallback; }
}
function writeJson(key, value) {
  try { localStorage.setItem(key, JSON.stringify(value)); } catch (e) {}
}
function writeText(key, value) {
  try { localStorage.setItem(key, value); } catch (e) {}
}
/* 配列として保存された JSON を読む（読めない・配列でない場合は空配列） */
function readJsonArray(key) {
  var v = readJson(key, []);
  return Array.isArray(v) ? v : [];
}
/* ネイティブブリッジ（window.AndroidX）にメソッドがあるか。
   ブリッジが無い環境（PC ブラウザ等）では false */
function bridgeHas(bridge, method) {
  return !!(bridge && typeof bridge[method] === 'function');
}
/* id で要素を引く（全体で共通）。ローカル変数名 el と混ざらないよう byId とする */
function byId(id) { return document.getElementById(id); }
/* id で指定した要素へイベントを付ける（静的な要素への配線用） */
function onId(id, type, handler) { byId(id).addEventListener(type, handler); }
/* id で指定した要素の表示／非表示（モーダル等の .hidden 切替） */
function showEl(id) { byId(id).classList.remove('hidden'); }
function hideEl(id) { byId(id).classList.add('hidden'); }
/* 両チームのキー（A/B の並びは全体でこの順に統一する） */
var TEAM_KEYS = ['A', 'B'];
/* ピリオドのキー（進行順）。ミニバスの延長は2回まで（OT・OT2）。
   既存データの延長キーは 'OT' のまま使い、2回目は 'OT2' を追加する。
   出場印は公式様式どおり Q1〜Q4 のみ（REGULATION_KEYS）で、延長では
   出場中（participation[idx].on）だけをこのキーで持つ */
var PERIOD_KEYS = ['1', '2', '3', '4', 'OT', 'OT2'];
var REGULATION_KEYS = ['1', '2', '3', '4'];
var OVERTIME_KEYS = ['OT', 'OT2'];
/* ピリオドの進行順（延長はシート様式側の '5'・'6' 表記でも引けるようにする） */
var QUARTER_ORDER = { '1': 1, '2': 2, '3': 3, '4': 4, 'OT': 5, '5': 5, 'OT2': 6, '6': 6 };
function quarterOrder(q) { return QUARTER_ORDER[String(q)] || 0; }
function isOvertime(q) { return OVERTIME_KEYS.indexOf(String(q)) !== -1; }
/* ピリオドの表示名（Q1〜Q4・OT・OT2） */
function qLabel(q) { return isOvertime(q) ? String(q) : 'Q' + q; }
/* 2桁ゼロ埋め（日付・時刻の組み立て用） */
function pad2(n) { return (n < 10 ? '0' : '') + n; }
/* 保存形式 yyyy-mm-dd の日付を表示用 yyyy/mm/dd にする（空なら空） */
function fmtDateSlash(d) { return d ? String(d).replace(/-/g, '/') : ''; }
/* 状態データ（JSON 化できるものだけ）のディープコピー */
function deepCopy(o) { return JSON.parse(JSON.stringify(o)); }

/* ---------- 状態 ---------- */
function emptyPlayer() { return { no: '', name: '', license: '' }; }
function emptyTeam(color) {
  return {
    name: '', color: color,
    coach: { name: '', license: '' },
    acoach: { name: '', license: '' },
    players: Array.from({ length: 15 }, emptyPlayer)
  };
}
function defaultState() {
  return {
    game: {
      tournament: '', date: '', time: '', venue: '', gameNo: '', endTime: '',
      crewChief: '', umpire: '', scorer: '', timer: '', aScorer: '', shotClock: '',
      use3pt: false, finished: false, qLen: 6
    },
    teams: { A: emptyTeam('白'), B: emptyTeam('青') },
    quarter: '1',
    events: [],        // {team, idx, no, pts, q} 得点イベント（時系列）
    fouls: [],         // {team, who: 選手index | 'coach' | 'acoach', type, q}
    participation: { A: {}, B: {} }, // idx -> { q: 's'(先発/) | 'i'(途中\), on: { q: 出場中か } }
    timeouts: { A: {}, B: {} },      // q -> [経過分]（公式の書き方。各Qに1回まで）
    toSeq: { A: {}, B: {} },         // timeouts と同じ形で、入力順(seq)を並行保持
    seqNext: 1,                      // 次に割り当てる入力順(seq)
    history: []
  };
}
/* タイムアウトは各クォーターに1回までで、取った時点の「経過分」を持つ（公式の書き方）。
   旧データ（v23〜v25の取得済み印 [1]、複数件入ったもの）は先頭の1件に丸める。 */
function normalizeTimeouts(s) {
  if (!s || !s.timeouts) return s;
  TEAM_KEYS.forEach(function (t) {
    var tos = s.timeouts[t];
    if (!tos) return;
    Object.keys(tos).forEach(function (q) {
      if (Array.isArray(tos[q])) {
        if (!tos[q].length) { tos[q] = []; return; }
        var m0 = Number(tos[q][0]);
        tos[q] = [isFinite(m0) && m0 >= 1 ? Math.floor(m0) : 1];
      }
    });
  });
  return s;
}
function loadFrom(key) {
  try {
    var raw = localStorage.getItem(key);
    if (!raw) return null;
    var s = JSON.parse(raw);
    if (!s || !s.teams || !s.game) return null;
    // 旧データ移行: Bチームの色が空なら初期値の「青」を補う（A=白と対の扱い）
    if (s.teams.B && !s.teams.B.color) s.teams.B.color = '青';
    normalizeTimeouts(s);
    return s;
  } catch (e) { return null; }
}
var S = loadFrom(storeKey()) || defaultState();
function save() { writeJson(storeKey(), S); }
/* 保存して記録タブとシートを再描画する（記録の追加・変更後の共通処理） */
function saveRenderRecordSheet() { save(); renderRecord(); renderSheet(); }
function snapshot() {
  S.history.push(JSON.stringify({
    events: S.events, fouls: S.fouls,
    participation: S.participation, timeouts: S.timeouts, toSeq: S.toSeq
  }));
  if (S.history.length > 100) S.history.shift();
}
function undo() {
  var h = S.history.pop();
  if (!h) { alert('これ以上戻れません。'); return; }
  var d = JSON.parse(h);
  S.events = d.events; S.fouls = d.fouls;
  S.participation = d.participation; S.timeouts = d.timeouts;
  S.toSeq = d.toSeq || { A: {}, B: {} };
  save(); renderRecord(); renderSheet(); renderFix();
}

/* ---------- ユーティリティ ---------- */
function esc(s) {
  return String(s == null ? '' : s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}
function trimStr(v) {
  return String(v == null ? '' : v).replace(/^\s+|\s+$/g, '');
}
/* 登録済み選手数 = 名前か背番号のある最後の行 + 1（データ上は枠が多めにある） */
function lastRegisteredCount(players) {
  var n = 0;
  players.forEach(function (p, idx) {
    if (trimStr(p.name) !== '' || trimStr(p.no) !== '') n = idx + 1;
  });
  return n;
}
/* そのチームのファウルを who（選手index / 'coach' / 'acoach'）ごとに時系列でまとめる */
function foulsByWho(teamKey) {
  var map = {};
  S.fouls.forEach(function (f) {
    if (f.team === teamKey) {
      (map[f.who] || (map[f.who] = [])).push(f);
    }
  });
  return map;
}
function totalScore(team) {
  return S.events.filter(function (e) { return e.team === team; })
    .reduce(function (a, e) { return a + e.pts; }, 0);
}
/* 試合がどこまで進んだか（クォーターの進行順で返す）。
   現在のクォーターだけでなく、得点・ファウル・タイムアウト・出場印が
   残っている先のクォーターも「進んだ」とみなす（記録を直すために
   前のクォーターへ戻っている場合や、過去の試合を開いた場合でも、
   進んだ先のクォーターが未開始扱いに戻らないようにするため）。
   試合終了なら少なくとも第4Qまで進んだものとする（延長は、
   延長に記録があるか現在が延長でなければ未開始のまま）。 */
function reachedQuarterOrder() {
  var reached = quarterOrder(S.quarter) || 1;
  if (S.game && S.game.finished) reached = Math.max(reached, 4);
  (S.events || []).forEach(function (e) {
    reached = Math.max(reached, quarterOrder(e.q));
  });
  (S.fouls || []).forEach(function (f) {
    reached = Math.max(reached, quarterOrder(f.q));
  });
  TEAM_KEYS.forEach(function (t) {
    var tos = (S.timeouts && S.timeouts[t]) || {};
    Object.keys(tos).forEach(function (q) {
      if ((tos[q] || []).length) reached = Math.max(reached, quarterOrder(q));
    });
    var part = (S.participation && S.participation[t]) || {};
    Object.keys(part).forEach(function (idx) {
      var marks = part[idx] || {};
      PERIOD_KEYS.forEach(function (q) {
        if (marks[q]) reached = Math.max(reached, quarterOrder(q));
      });
    });
  });
  return reached;
}
/* クォーターの長さ（分）。設定は 5/6/8/10 のみ。旧データ（未保存）は 6分として扱う */
function quarterLen() {
  var n = Number(S.game && S.game.qLen);
  return [5, 6, 8, 10].indexOf(n) !== -1 ? n : 6;
}
/* タイムアウト経過分の上限：通常Qはクォーターの長さ、延長（OT・OT2）は各3分 */
function toMaxMinute(q) {
  return isOvertime(q) ? 3 : quarterLen();
}
function playerFouls(team, idx) {
  return S.fouls.filter(function (f) { return f.team === team && f.who === idx; });
}

/* 記録タブの選手行バッジ（未出場・あと1回）。名前の真下の行にまとめて出し、
   名前の長さで位置がバラつかないようにする */
function recordBadgesHtml(t, i, fc) {
  var badges = (playerHasPlayed(t, i) ? '' : '<span class="notyet">未出場</span>') +
    (fc === 4 ? ' <span class="foulwarn">あと1回</span>' : '');
  return badges ? '<span class="pbadges">' + badges + '</span>' : '';
}


/* ---------- バナー広告の表示制御 ----------
   広告は試合情報タブと設定タブ（試合一覧画面含む）の下部だけに出す。
   記録・修正・スコアシート・選手登録タブでは隠す（誤タップ防止）。
   ネイティブ側の枠を AndroidAd ブリッジで切り替える。ブラウザでは何もしない。 */
var adsRemoved = false; /* 広告削除の購入済みか（ネイティブが通知） */
function updateBannerVisibility(tabName) {
  var visible = !adsRemoved && (tabName === 'info' || tabName === 'settings');
  if (window.AndroidAd && window.AndroidAd.setBannerVisible) {
    try { window.AndroidAd.setBannerVisible(visible); } catch (e) { /* 広告の失敗で本体を止めない */ }
  }
}

/* ---------- タブ切り替え ---------- */
function switchTab(name) {
  var b = document.querySelector('#tabs button[data-tab="' + name + '"]');
  if (b) b.click();
}
document.querySelectorAll('#tabs button').forEach(function (b) {
  b.addEventListener('click', function () {
    document.querySelectorAll('#tabs button').forEach(function (x) { x.classList.remove('active'); });
    b.classList.add('active');
    document.querySelectorAll('.tabpage').forEach(function (p) { p.classList.remove('active'); });
    byId('tab-' + b.dataset.tab).classList.add('active');
    updateBannerVisibility(b.dataset.tab);
    if (b.dataset.tab === 'sheet') renderSheet();
    if (b.dataset.tab === 'record') { renderRecord(); renderSheet(); }
    if (b.dataset.tab === 'fix') renderFix();
    /* タブを切り替えたら先頭から表示する（長いタブの途中位置を引き継がない） */
    window.scrollTo(0, 0);
    /* 初回案内の最後（シートを見る）は、シートタブを開いた時点で完了とする。
       バナーは 5/5 のまま残し、「閉じる」で閉じてもらう */
    if (b.dataset.tab === 'sheet') guideMarkSheetSeen();
    guideRefresh(false);
  });
});

/* ---------- 試合終了（試合情報タブとシートタブで共用） ----------
   「試合終了」チェックと「試合終了時間」は両タブに複置され、状態は
   S.game.finished / S.game.endTime の1か所だけが正。ON/OFF の処理は
   setFinished() の1経路に統一し、両タブの表示は syncFinishControls() で揃える。 */
function syncFinishControls() {
  var cf = byId('gFinished');
  if (cf) cf.checked = !!S.game.finished;
  var sf = byId('sFinished');
  if (sf) sf.checked = !!S.game.finished;
  var ge = byId('gEndTime');
  if (ge && ge.value !== (S.game.endTime || '')) ge.value = S.game.endTime || '';
  var se = byId('sEndTime');
  if (se && se.value !== (S.game.endTime || '')) se.value = S.game.endTime || '';
}
/* 現在時刻を "HH:MM" で返す（試合終了チェック時の自動入力用） */
function nowTimeStr() {
  var d = new Date();
  return pad2(d.getHours()) + ':' + pad2(d.getMinutes());
}
/* 試合終了の ON/OFF。確認でキャンセルされたら状態は変えず false を返す */
function setFinished(checked) {
  if (checked) {
    /* 同点のままの試合終了はあり得ない（延長が必要）ので確認する（警告のみ） */
    if (totalScore('A') === totalScore('B')) {
      if (!confirm('同点です。ミニバスでは延長が必要です。\nこのまま試合終了にしますか？')) return false;
    }
    /* 未入力の項目があれば知らせる（警告のみ。進めることはできる）
       試合終了時間は、空なら現在時刻が自動で入るので未入力扱いにしない */
    var missing = [];
    if (!S.game.date) missing.push('日付');
    if (!trimStr(S.teams.A.name)) missing.push('チームAの名前');
    if (!trimStr(S.teams.B.name)) missing.push('チームBの名前');
    if (missing.length && !confirm('次の項目が未入力です：' + missing.join('・') + '\nこのまま試合終了にしますか？')) return false;
    /* 終了時間が空なら、チェックした時点の現在時刻を入れる（入力済みの場合は何もしない） */
    if (!S.game.endTime) S.game.endTime = nowTimeStr();
  }
  S.game.finished = checked; save(); renderSheet();
  /* 試合終了にしたら、その時点のデータを自動バックアップする（v29） */
  if (checked) runAutoBackup();
  syncFinishControls();
  return true;
}

/* ---------- 試合情報 ---------- */
var INFO_FIELDS = [
  ['gTournament', 'tournament'], ['gDate', 'date'], ['gTime', 'time'],
  ['gVenue', 'venue'], ['gGameNo', 'gameNo'], ['gEndTime', 'endTime'],
  ['gCrewChief', 'crewChief'], ['gUmpire', 'umpire'], ['gScorer', 'scorer'],
  ['gTimer', 'timer'], ['gAScorer', 'aScorer'], ['gShotClock', 'shotClock']
];
function bindInfo() {
  INFO_FIELDS.forEach(function (pair) {
    var el = byId(pair[0]);
    el.value = S.game[pair[1]] || '';
    el.oninput = function () {
      S.game[pair[1]] = el.value; save();
      /* 試合終了時間はシートタブにも複置されているので、そちらにも反映する */
      if (pair[0] === 'gEndTime') {
        var se = byId('sEndTime');
        if (se) se.value = el.value;
      }
    };
  });
  var gDateEl = byId('gDate');
  var gDateText = byId('gDateText');
  if (gDateEl && gDateText) {
    gDateText.value = fmtDateSlash(S.game.date);
    gDateEl.onchange = function () {
      S.game.date = gDateEl.value; save();
      gDateText.value = fmtDateSlash(gDateEl.value);
    };
    gDateText.onclick = function () {
      try { gDateEl.showPicker(); } catch (e) { gDateEl.focus(); gDateEl.click(); }
    };
  }
  var c3 = byId('gUse3pt');
  c3.checked = !!S.game.use3pt;
  c3.onchange = function () { S.game.use3pt = c3.checked; save(); renderRecord(); };
  var cf = byId('gFinished');
  cf.checked = !!S.game.finished;
  cf.onchange = function () { setFinished(cf.checked); syncFinishControls(); };
  var cq = byId('gQLen');
  if (cq) {
    cq.value = String(quarterLen());
    cq.onchange = function () { S.game.qLen = Number(cq.value); save(); };
  }
  /* シートタブ側の複置コントロール（試合終了・試合終了時間）も配線し、表示を揃える */
  var sf = byId('sFinished');
  if (sf) {
    sf.onchange = function () { setFinished(sf.checked); syncFinishControls(); };
  }
  var se2 = byId('sEndTime');
  if (se2) {
    se2.oninput = function () {
      S.game.endTime = se2.value; save();
      var ge = byId('gEndTime');
      if (ge) ge.value = se2.value;
    };
  }
  syncFinishControls();
  closeHistLists();
}

/* ---------- 履歴ドロップダウン（大会名・会場） ----------
   過去の試合（アーカイブ）に記録された大会名・会場を、入力欄にフォーカス
   したときに欄の下へドロップダウンで出す。アーカイブは新しい順に並んで
   いるので、その順のまま重複を取り除き、空のものと今入力されている値を
   除いて最大8件まで。項目を選ぶと、通常の手入力と同じ保存経路で値が入る。
   履歴が無い欄では何も出ない。欄の外をタップすると閉じる。 */
var HIST_FIELDS = [
  { input: 'gTournament', list: 'tournamentHist', field: 'tournament' },
  { input: 'gVenue', list: 'venueHist', field: 'venue' }
];
function historyValues(field) {
  var cur = trimStr(S.game[field]);
  var seen = {}, out = [];
  loadArchive().forEach(function (item) {
    var v = (item && item.state && item.state.game) ? trimStr(item.state.game[field]) : '';
    if (!v || v === cur || seen[v]) return;
    seen[v] = true;
    out.push(v);
  });
  return out.slice(0, 8);
}
function closeHistLists() {
  HIST_FIELDS.forEach(function (h) {
    var list = byId(h.list);
    if (list) { list.innerHTML = ''; list.style.display = 'none'; }
  });
}
function openHistList(h) {
  var list = byId(h.list);
  if (!list) return;
  var values = historyValues(h.field);
  closeHistLists();
  if (!values.length) return;
  list.innerHTML = values.map(function (v) {
    return '<button type="button" class="hist-item" data-hist-value="' + esc(v) + '">' + esc(v) + '</button>';
  }).join('');
  list.style.display = '';
}
HIST_FIELDS.forEach(function (h) {
  var el = byId(h.input);
  if (el) {
    el.onfocus = function () { openHistList(h); };
    el.onclick = function () { openHistList(h); };
  }
  var list = byId(h.list);
  if (list) {
    list.addEventListener('click', function (e) {
      var btn = e.target.closest('[data-hist-value]');
      if (!btn) return;
      var input = byId(h.input);
      input.value = btn.dataset.histValue;
      S.game[h.field] = input.value; save();
      closeHistLists();
    });
  }
});
document.querySelectorAll('[data-hist-btn]').forEach(function (btn) {
  btn.addEventListener('click', function () {
    var h = null;
    HIST_FIELDS.forEach(function (x) { if (x.field === btn.dataset.histBtn) h = x; });
    if (!h) return;
    var list = byId(h.list);
    if (list && list.style.display !== 'none') { closeHistLists(); return; }
    byId(h.input).focus();
    openHistList(h);
  });
});
document.addEventListener('pointerdown', function (e) {
  HIST_FIELDS.forEach(function (h) {
    var list = byId(h.list);
    if (!list || list.style.display === 'none') return;
    var label = list.closest('label');
    if (label && label.contains(e.target)) return;
    list.innerHTML = ''; list.style.display = 'none';
  });
});

/* ---------- 選手登録 ---------- */
function renderRoster() {
  var root = byId('rosterEditors');
  root.innerHTML = TEAM_KEYS.map(function (t) {
    var team = S.teams[t];
    var rows = team.players.map(function (p, i) {
      return '<tr><td>' + (i + 1) + '</td>' +
        '<td><input class="no" data-team="' + t + '" data-idx="' + i + '" data-field="no" value="' + esc(p.no) + '" inputmode="numeric" placeholder="No."></td>' +
        '<td><span class="input-row"><input data-team="' + t + '" data-idx="' + i + '" data-field="name" value="' + esc(p.name) + '" placeholder="選手氏名"><button type="button" class="mic-btn" title="音声入力">🎤</button></span></td>' +
        '<td><input class="lic" data-team="' + t + '" data-idx="' + i + '" data-field="license" value="' + esc(p.license) + '" maxlength="3" inputmode="numeric" placeholder="3桁"></td></tr>';
    }).join('');
    return '<div class="team-editor team-editor-' + t.toLowerCase() + '">' +
      '<h3>チーム' + t + '</h3>' +
      '<div class="row">' +
      '<input class="tname" data-team="' + t + '" data-field="name" value="' + esc(team.name) + '" placeholder="チーム名">' +
      '<button type="button" class="mic-btn" title="音声入力">🎤</button>' +
      '<input class="tcolor" data-team="' + t + '" data-field="color" value="' + esc(team.color) + '" placeholder="ユニフォーム色（例：白）">' +
      '</div>' +
      (t === 'A' ? '<p class="hint">※チームAのユニフォーム色は、スコアシートの様式に（白）が印刷されています。</p>' : '') +
      '<div class="row"><button type="button" class="ocr-open" data-ocr-team="' + t + '">📷 メンバー表を取り込む</button></div>' +
      '<div class="row"><button type="button" class="roster-save" data-roster-save="' + t + '">💾 この名簿を保存</button>' +
      '<button type="button" class="roster-load" data-roster-load="' + t + '">📂 名簿を呼び出す</button></div>' +
      '<table class="roster"><thead><tr><th style="width:8%">#</th><th style="width:16%">背番号</th><th>選手氏名</th><th style="width:22%">ライセンスNo.<br>下3桁</th></tr></thead>' +
      '<tbody>' + rows + '</tbody></table>' +
      '<div class="coach-rows">' +
      '<div class="row"><label>コーチ 氏名 <input data-team="' + t + '" data-who="coach" data-field="name" value="' + esc(team.coach.name) + '"> <button type="button" class="mic-btn" title="音声入力">🎤</button> ライセンス下3桁 <input data-team="' + t + '" data-who="coach" data-field="license" value="' + esc(team.coach.license) + '" maxlength="3" inputmode="numeric" style="width:70px"></label></div>' +
      '<div class="row"><label>Aコーチ 氏名 <input data-team="' + t + '" data-who="acoach" data-field="name" value="' + esc(team.acoach.name) + '"> <button type="button" class="mic-btn" title="音声入力">🎤</button> ライセンス下3桁 <input data-team="' + t + '" data-who="acoach" data-field="license" value="' + esc(team.acoach.license) + '" maxlength="3" inputmode="numeric" style="width:70px"></label></div>' +
      '</div></div>';
  }).join('');
}
onId('rosterEditors', 'input', function (e) {
  var el = e.target;
  if (!el.dataset || !el.dataset.team) return;
  var team = S.teams[el.dataset.team];
  if (el.dataset.who) {
    team[el.dataset.who][el.dataset.field] = el.value;
  } else if (el.dataset.idx !== undefined && el.dataset.idx !== '') {
    team.players[Number(el.dataset.idx)][el.dataset.field] = el.value;
  } else {
    team[el.dataset.field] = el.value;
  }
  save();
  setVoiceTeam(voiceTeam);
});
onId('rosterEditors', 'click', function (e) {
  var b = e.target.closest('[data-ocr-team]');
  if (b) { openOcrSource(b.dataset.ocrTeam); return; }
  var sv = e.target.closest('[data-roster-save]');
  if (sv) { saveRosterToLib(sv.dataset.rosterSave); return; }
  var ld = e.target.closest('[data-roster-load]');
  if (ld) { openRosterLoad(ld.dataset.rosterLoad); return; }
});

/* ---------- 名簿の保存・呼び出し ----------
   いつものチームの名簿をアプリ内に保存しておき、新しい試合で呼び出す。
   過去の試合の名簿からも呼び出せる。保存先は端末内（localStorage）のみ。 */
var ROSTER_LIB_KEY = 'minibas-scoresheet-rosters-v1';
function loadRosterLib() { return readJsonArray(ROSTER_LIB_KEY); }
function saveRosterToLib(t) {
  var team = S.teams[t];
  var label = team.name || ('チーム' + t);
  var lib = loadRosterLib();
  var idx = -1;
  lib.forEach(function (e, i) { if ((e.team.name || '') === (team.name || '')) idx = i; });
  if (idx >= 0) {
    if (!confirm('「' + label + '」の名簿はすでに保存されています。いまの内容で上書きしますか？')) return;
    lib[idx] = { savedAt: new Date().toISOString(), team: deepCopy(team) };
  } else {
    lib.unshift({ savedAt: new Date().toISOString(), team: deepCopy(team) });
  }
  writeJson(ROSTER_LIB_KEY, lib.slice(0, 20));
  alert('名簿を保存しました：' + label);
}
var rosterLoadTarget = 'A';
function rosterEntryLabel(team) {
  var n = 0;
  team.players.forEach(function (p) { if (p.name || p.no) n++; });
  return (team.name || '（チーム名なし）') + '（選手' + n + '人）';
}
function openRosterLoad(t) {
  rosterLoadTarget = t;
  byId('rosterModalTitle').textContent =
    '名簿を呼び出す（チーム' + t + 'へ）';
  var list = byId('rosterModalList');
  var html = '';
  var lib = loadRosterLib();
  lib.forEach(function (e, i) {
    var d = new Date(e.savedAt);
    var when = isNaN(d.getTime()) ? '' : d.toLocaleDateString('ja-JP');
    html += '<button type="button" class="pick-item" data-lib="' + i + '">' +
      esc(rosterEntryLabel(e.team)) + '<span class="pick-sub">保存した名簿' +
      (when ? '・' + when : '') + '</span></button>';
  });
  var arc = [];
  try { arc = loadArchive() || []; } catch (e) {}
  arc.forEach(function (g, gi) {
    TEAM_KEYS.forEach(function (side) {
      var tm = g.state && g.state.teams ? g.state.teams[side] : null;
      if (!tm || !(tm.name || tm.players.some(function (p) { return p.name || p.no; }))) return;
      var sub = '過去の試合';
      if (g.state.game) {
        if (g.state.game.date) sub += '・' + fmtDateSlash(g.state.game.date);
        if (g.state.game.tournament) sub += '・' + g.state.game.tournament;
      }
      html += '<button type="button" class="pick-item" data-arc="' + gi + '" data-side="' + side + '">' +
        esc(rosterEntryLabel(tm)) + '<span class="pick-sub">' + esc(sub) + '</span></button>';
    });
  });
  list.innerHTML = html || '<p class="hint">呼び出せる名簿がまだありません。「この名簿を保存」で保存すると、次から呼び出せます。</p>';
  showEl('rosterModal');
}
function applyRoster(team) {
  var t = rosterLoadTarget;
  var cur = S.teams[t];
  var has = cur.name || cur.players.some(function (p) { return p.name || p.no; });
  if (has && !confirm('チーム' + t + 'には入力済みの名簿があります。呼び出した名簿で上書きしますか？')) return;
  S.teams[t] = deepCopy(team);
  save();
  renderRoster();
  renderRecord();
  renderSheet();
  setVoiceTeam(voiceTeam);
  hideEl('rosterModal');
  alert('名簿を呼び出しました：' + (team.name || ('チーム' + t)));
}
onId('rosterModalList', 'click', function (e) {
  var b = e.target.closest('button[data-lib], button[data-arc]');
  if (!b) return;
  if (b.dataset.lib !== undefined) {
    var lib = loadRosterLib();
    var ent = lib[Number(b.dataset.lib)];
    if (ent) applyRoster(ent.team);
    return;
  }
  var arc = [];
  try { arc = loadArchive() || []; } catch (err) {}
  var g = arc[Number(b.dataset.arc)];
  var tm = g && g.state && g.state.teams ? g.state.teams[b.dataset.side] : null;
  if (tm) applyRoster(tm);
});
onId('rosterModalCancel', 'click', function () {
  hideEl('rosterModal');
});

/* ---------- 記録 ---------- */
/* 登録選手のうち、指定クォーターのどれかで出場マークがある人数 */
function playedInQuarters(t, reg, quarters) {
  var played = 0;
  reg.forEach(function (x) {
    var pp = S.participation[t][x.i] || {};
    if (quarters.some(function (q) { return pp[q]; })) played++;
  });
  return played;
}
/* Q3へ入る直前の出場人数チェック（Q1・Q2の出場で数える）。
   Q3終了までの出場条件（登録10人以上なら10人、それ未満なら全員）をまだ満たして
   いないチームがあれば早めに警告する（警告のみ）。Q3の先発選択で未出場の選手を
   入れてもらうための知らせ。進めてよければ true を返す */
function checkLineupBeforeQ3() {
  var short3 = [];
  TEAM_KEYS.forEach(function (t) {
    var reg = registeredList(t);
    if (!reg.length) return;
    var target = Math.min(10, reg.length);
    var played = playedInQuarters(t, reg, ['1', '2']);
    if (played < target) short3.push('チーム' + t + '（' + (S.teams[t].name || '未入力') + '）：出場 ' + played + '人／あと' + (target - played) + '人');
  });
  if (short3.length && !confirm('ミニバスでは、Q3が終わるまでに全員（登録10人以上のチームは10人以上）の出場が必要です。\n' + short3.join('\n') + '\n3Qで未出場の選手を出場させてください。\nこのままQ3に進みますか？')) return false;
  return true;
}
/* Q4へ入る直前の出場人数チェック（Q1〜Q3の出場で数える）。
   ミニバスでは Q3 が終わるまでに登録10人以上のチームは10人以上の出場が必要。
   満たしていないチームがあれば警告する（警告のみ）。進めてよければ true を返す */
function checkLineupBeforeQ4() {
  var short = [];
  TEAM_KEYS.forEach(function (t) {
    var reg = registeredList(t);
    if (reg.length < 10) return;
    var played = playedInQuarters(t, reg, ['1', '2', '3']);
    if (played < 10) short.push('チーム' + t + '（' + (S.teams[t].name || '未入力') + '）：出場 ' + played + '人');
  });
  if (short.length && !confirm('ミニバスでは、Q3が終わるまでに10人以上の出場が必要です。\n' + short.join('\n') + '\nこのままQ4に進みますか？')) return false;
  return true;
}
/* 記録タブの選択状態を全部未選択に戻す（Q切り替え時）。
   選手選択、ファウル種別・タイムアウト経過分の選択待ち（モーダル）、
   ボタンに残ったフォーカス（押されたままの見た目）を外す */
function clearRecordSelection() {
  selectedPlayer = null;
  foulTarget = null;
  toTarget = null;
  ['foulModal', 'toModal'].forEach(function (id) {
    var el = document.getElementById(id);
    if (el) el.classList.add('hidden');
  });
  var active = document.activeElement;
  if (active && active.blur && active.closest && active.closest('#tab-record')) {
    active.blur();
  }
}
onId('quarterBtns', 'click', function (e) {
  var b = e.target.closest('button[data-q]');
  if (!b) return;
  var changed = S.quarter !== b.dataset.q;
  if (changed) {
    /* 前のQに得点が入っている状態で先のQへ進むときだけ、スコア確認を出す */
    var cur = S.quarter;
    /* 前へ進むときは、途中の境界も含めて順に出場人数の警告を評価する
       （例：Q2→Q4 のジャンプでも、Q3入り・Q4入りの両方の警告を通す） */
    if (quarterOrder(b.dataset.q) > quarterOrder(cur)) {
      var orderSeq = PERIOD_KEYS;
      for (var k = quarterOrder(cur) + 1; k <= quarterOrder(b.dataset.q); k++) {
        var intoQ = orderSeq[k - 1];
        if (intoQ === '3' && !checkLineupBeforeQ3()) return;
        if (intoQ === '4' && !checkLineupBeforeQ4()) return;
      }
    }
    var curHasEvents = S.events.some(function (ev) { return ev.q === cur; });
    if (quarterOrder(b.dataset.q) > quarterOrder(cur) && curHasEvents) {
      var msg = qLabel(cur) + 'を終了しますか？\n現在のスコア\n' +
        (S.teams.A.name || 'チームA') + ' ' + totalScore('A') + ' - ' + totalScore('B') + ' ' + (S.teams.B.name || 'チームB');
      if (!confirm(msg)) return;
    }
  }
  S.quarter = b.dataset.q;
  /* Qを切り替えたら記録タブの選択状態は全部未選択に戻すのが原則
     （選手選択・ファウル種別／タイムアウトの選択待ち・ボタンの
     押されたままの見た目＝フォーカス）。同じQボタンを押したときは
     選択をそのままにする */
  if (changed) clearRecordSelection();
  document.querySelectorAll('#quarterBtns button').forEach(function (x) {
    x.classList.toggle('active', x.dataset.q === S.quarter);
  });
  save(); renderRecord();
  /* 新しいQに切り替えたとき、そのQの出場が両チームとも未設定なら
     先発メンバー選択画面を自動で開く */
  if (changed) maybeOpenLineup(S.quarter);
});

/* ---------- 出場（participation）まわりの共通処理 ---------- */
/* 登録済み選手（背番号か氏名がある行）の一覧 [{p, i}] */
function registeredList(t) {
  return S.teams[t].players.map(function (p, i) { return { p: p, i: i }; })
    .filter(function (x) { return x.p.no !== '' || x.p.name !== ''; });
}
/* 出場まわりは2つに分けて持つ（v1.95で分離。一般用v1.63と同じ考え方。
   以前は出場印だけで兼ねていたため、交代で外すとそのQの出場印まで消えた）：
   - participation[idx][q] … そのQの出場印（'s'＝先発／、'i'＝途中出場＼）。
     シート描画と「Q3までに10人」の数え方の元。一度付いたら交代で外しても消さない
   - participation[idx].on[q] … そのQでいまコートに出ているか（出場中表示・人数）。
     未設定の旧データは「そのQに出場印あり＝出場中」とみなす */
function partMark(t, idx) { return S.participation[t][idx] || {}; }
/* その選手がこの試合で1つでも出場マークを持っているか */
function playerHasPlayed(t, idx) {
  var m = partMark(t, idx);
  /* 出場印は Q1〜Q4 のみ。延長だけ出た選手を「出場済み」に数えない
     （出場時限の条件は Q3 までの話で、延長の出場中表示とは別） */
  return REGULATION_KEYS.some(function (q) { return !!m[q]; });
}
/* そのQにそのチームの出場マークが1つでもあるか */
function quarterHasMarks(t, q) {
  var part = S.participation[t] || {};
  return Object.keys(part).some(function (idx) { return !!(part[idx] && part[idx][q]); });
}
/* いま（そのQで）コートに出ているか */
function isOnCourt(t, idx, q) {
  q = q || S.quarter;
  var m = partMark(t, idx);
  if (m.on && typeof m.on[q] === 'boolean') return m.on[q];
  return !!m[q];
}
/* 出場中（そのQでコートに出ている）人数 */
function onCourtCount(t, q) {
  return registeredList(t).filter(function (x) { return isOnCourt(t, x.i, q); }).length;
}
/* 出場中選手の一覧 [{p, i}]（交代相手の選択表示に使う） */
function onCourtList(t, q) {
  return registeredList(t).filter(function (x) { return isOnCourt(t, x.i, q); });
}
/* 得点・ファウル記録時の自動出場を付けてよいか。
   出場中が5人未満のときだけ自動で入れ、5人以上いるときは勝手に増やさない
   （交代で入る選手は「出場」ボタン／出場メンバー選択で明示的に付ける） */
function canAutoMarkPlayed(t, idx) {
  if (isOnCourt(t, idx)) return true; /* 既に出場中ならそのまま */
  return onCourtCount(t) < 5;
}
/* ミニバスの出場ルールの進捗表示（表示のみ。記録はブロックしない）
   登録10人以上なら「Q3終了時点で10人の出場が必要」として残り人数を出す */
function participationStatusText(t) {
  var reg = registeredList(t);
  if (!reg.length) return '';
  var played = 0;
  reg.forEach(function (x) { if (playerHasPlayed(t, x.i)) played++; });
  var target = Math.min(10, reg.length);
  var rest = Math.max(0, target - played);
  if (reg.length >= 10) return '出場済み ' + played + '人／あと' + rest + '人（Q3まで）';
  return '出場済み ' + played + '人／全員出場まで あと' + rest + '人';
}

/* ---------- Q開始時：出場メンバー（先発5人）選択 ----------
   クォーター開始時に先発5人をタップで選ぶ画面。確定すると選んだ選手に
   そのQの出場マーク「／」（'s'）が記録される（公式シート描画と同形式）。
   Q途中の交代は従来どおり記録タブの出場ボタンで行う想定で、この画面は
   先発（'s'）だけを編集する。途中出場（'i'）の記録は確定時も消さない。 */
var lineupCtx = null;   // { q, team, sel: { A: [idx...], B: [idx...] } }

function prevQuarterOf(q) {
  var i = PERIOD_KEYS.indexOf(String(q));
  return i > 0 ? PERIOD_KEYS[i - 1] : null;
}
/* そのチーム・そのQで先発に必要な人数（登録が5人未満なら登録全員） */
function lineupRequired(t) {
  return Math.min(5, registeredList(t).length);
}
/* そのQの先発（'s'）の idx 一覧。先発記録が無い場合は出場マーク全体で代用 */
function starterIdxList(t, q) {
  var reg = registeredList(t);
  var s = reg.filter(function (x) { return (S.participation[t][x.i] || {})[q] === 's'; })
    .map(function (x) { return x.i; });
  if (!s.length) {
    s = reg.filter(function (x) { return !!(S.participation[t][x.i] || {})[q]; })
      .map(function (x) { return x.i; });
  }
  return s;
}
function openLineup(q) {
  lineupCtx = { q: q, team: 'A', sel: { A: starterIdxList('A', q), B: starterIdxList('B', q) } };
  /* 退場（5ファウル）の選手は先発に選べないので初期選択から外す */
  TEAM_KEYS.forEach(function (t) {
    lineupCtx.sel[t] = lineupCtx.sel[t].filter(function (idx) {
      return playerFouls(t, idx).length < 5;
    });
  });
  byId('lineupTitle').textContent =
    qLabel(q) + ' 出場メンバー（先発5人）';
  renderLineup();
  showEl('lineupModal');
}
/* Q切替時の自動オープン：両チームともそのQの出場が未設定で、
   どちらかのチームに登録選手がいる場合だけ開く */
function maybeOpenLineup(q) {
  var modal = byId('lineupModal');
  if (modal && !modal.classList.contains('hidden')) return;
  if (quarterHasMarks('A', q) || quarterHasMarks('B', q)) return;
  if (!registeredList('A').length && !registeredList('B').length) return;
  openLineup(q);
}
function renderLineup() {
  if (!lineupCtx) return;
  var t = lineupCtx.team, q = lineupCtx.q;
  var btnA = byId('lineupTeamA');
  var btnB = byId('lineupTeamB');
  btnA.classList.toggle('active', t === 'A');
  btnB.classList.toggle('active', t === 'B');
  btnA.textContent = 'チームA（' + lineupCtx.sel.A.length + '/' + lineupRequired('A') + '）';
  btnB.textContent = 'チームB（' + lineupCtx.sel.B.length + '/' + lineupRequired('B') + '）';
  var nm = S.teams[t].name;
  byId('lineupTeamName').textContent = nm ? '（' + nm + '）' : '';
  byId('lineupInfo').textContent = participationStatusText(t);
  var reg = registeredList(t);
  var root = byId('lineupPlayers');
  if (!reg.length) {
    root.innerHTML = '<p class="hint">登録されている選手がいません。「選手登録」タブで登録してください。</p>';
  } else {
    root.innerHTML = reg.map(function (x) {
      var idx = x.i, p = x.p;
      var sel = lineupCtx.sel[t].indexOf(idx) >= 0;
      var fc = playerFouls(t, idx).length;
      var out = fc >= 5;
      var mark = (S.participation[t][idx] || {})[q];
      var badges = '';
      if (out) badges += '<span class="lp-badge b-out">退場</span>';
      else if (!playerHasPlayed(t, idx)) badges += '<span class="lp-badge b-new">未出場</span>';
      if (mark === 'i') badges += '<span class="lp-badge b-sub">途中出場で記録あり</span>';
      return '<button type="button" class="lpick' + (sel ? ' sel' : '') + (out ? ' disabled' : '') +
        '" data-idx="' + idx + '"' + (out ? ' disabled' : '') + '>' +
        '<span class="lp-no">' + esc(p.no || '―') + '</span>' +
        '<span class="lp-name">' + esc(p.name || '（無名）') + '</span>' +
        badges +
        '<span class="lp-check">' + (sel ? '✓' : '') + '</span></button>';
    }).join('');
  }
  var pq = prevQuarterOf(q);
  var sameBtn = byId('lineupSame');
  if (pq) {
    sameBtn.classList.remove('hidden');
    sameBtn.textContent = '前のQ（' + qLabel(pq) + '）と同じメンバーにする';
  } else {
    sameBtn.classList.add('hidden');
  }
  var okA = lineupCtx.sel.A.length === lineupRequired('A');
  var okB = lineupCtx.sel.B.length === lineupRequired('B');
  var okBtn = byId('lineupOk');
  okBtn.disabled = !(okA && okB);
  okBtn.classList.toggle('disabled', okBtn.disabled);
  byId('lineupCount').textContent =
    'チームA ' + lineupCtx.sel.A.length + '/' + lineupRequired('A') + '人、チームB ' +
    lineupCtx.sel.B.length + '/' + lineupRequired('B') + '人' +
    ((okA && okB) ? '：確定できます' : '：両チームとも人数を合わせてください');
}
onId('lineupPlayers', 'click', function (e) {
  var b = e.target.closest('.lpick');
  if (!b || b.disabled || !lineupCtx) return;
  var idx = Number(b.dataset.idx);
  var sel = lineupCtx.sel[lineupCtx.team];
  var pos = sel.indexOf(idx);
  if (pos >= 0) sel.splice(pos, 1);
  else {
    if (sel.length >= 5) { voiceStatus('先発は5人までです'); return; }
    sel.push(idx);
  }
  renderLineup();
});
onId('lineupTeamA', 'click', function () {
  if (!lineupCtx) return;
  lineupCtx.team = 'A'; renderLineup();
});
onId('lineupTeamB', 'click', function () {
  if (!lineupCtx) return;
  lineupCtx.team = 'B'; renderLineup();
});
onId('lineupSame', 'click', function () {
  if (!lineupCtx) return;
  var pq = prevQuarterOf(lineupCtx.q);
  if (!pq) return;
  var t = lineupCtx.team;
  var list = starterIdxList(t, pq).filter(function (idx) {
    return playerFouls(t, idx).length < 5;
  });
  if (!list.length) {
    voiceStatus('前のQ（' + qLabel(pq) + '）の出場メンバーが記録されていません');
    return;
  }
  lineupCtx.sel[t] = list.slice(0, 5);
  renderLineup();
});
onId('lineupOk', 'click', function () {
  if (!lineupCtx) return;
  if (lineupCtx.sel.A.length !== lineupRequired('A') ||
      lineupCtx.sel.B.length !== lineupRequired('B')) return;
  var q = lineupCtx.q;
  snapshot();
  TEAM_KEYS.forEach(function (t) {
    var sel = lineupCtx.sel[t];
    registeredList(t).forEach(function (x) {
      var part = S.participation[t][x.i];
      if (sel.indexOf(x.i) >= 0) {
        if (!part) part = S.participation[t][x.i] = {};
        part[q] = 's';
        if (!part.on) part.on = {};
        part.on[q] = true;
      } else if (part && part[q] === 's') {
        /* 先発の選び直しで外れた選手は先発印と出場中を外す。
           途中出場（'i'）の記録と出場中はこの画面では変更しない */
        delete part[q];
        if (!part.on) part.on = {};
        part.on[q] = false;
      }
      /* 途中出場（'i'）の記録はこの画面では変更しない */
    });
  });
  lineupCtx = null;
  hideEl('lineupModal');
  saveRenderRecordSheet();
});
onId('lineupCancel', 'click', function () {
  lineupCtx = null;
  hideEl('lineupModal');
});
onId('btnLineup', 'click', function () {
  openLineup(S.quarter);
});

/* 記録タブの「説明」トグル：音声コマンド例などの説明文は初期状態では
   折りたたみ、選手行が最初の画面に入るようにする */
var btnRecordHelp = byId('btnRecordHelp');
if (btnRecordHelp) {
  btnRecordHelp.addEventListener('click', function () {
    var box = byId('recordHelp');
    if (!box) return;
    var open = box.style.display !== 'none';
    box.style.display = open ? 'none' : '';
    btnRecordHelp.textContent = open ? '説明を表示 ▽' : '説明を閉じる △';
  });
}

/* 記録タブで選んでいる選手（両チーム左右表示。選手カードをタップすると
   画面下のドックにその選手の得点・ファウル・出場ボタンが出る。
   チーム切替は無いので、どちらの選手もそのままタップして記録できる） */
var selectedPlayer = null;   // { team: 'A'|'B', idx: 選手index } | null

/* 直前の記録（得点・ファウル・タイムアウト横断で入力順の最後の1件） */
function lastRecordItem() {
  var items = fixItems();
  return items.length ? items[items.length - 1] : null;
}
/* 直前の記録を記録画面でその場で直す（修正モーダルを共用。
   選手・点数・ファウル種別・クォーターの変更と削除ができる） */
function editLastRecord() {
  var it = lastRecordItem();
  if (it) openEdit(it);
}
/* 直前の記録を取り消す（「キャンセル」ボタン）。
   snapshot() を積むので「元に戻す」で戻せる */
function cancelLastRecord() {
  var it = lastRecordItem();
  if (!it) return;
  snapshot();
  if (it.kind === 'score') {
    S.events.splice(it.i, 1);
  } else if (it.kind === 'foul') {
    S.fouls.splice(it.i, 1);
  } else {
    S.timeouts[it.team][it.q].splice(it.ai, 1);
    if (S.toSeq[it.team] && S.toSeq[it.team][it.q]) S.toSeq[it.team][it.q].splice(it.ai, 1);
  }
  save(); renderRecord(); renderSheet(); renderFix();
}

/* 記録ドック（画面下に張り付く操作バー）の描画：
   上段＝直前の記録と「直す」「キャンセル」、
   下段＝選んだ選手の出場・得点・ファウルボタン（選手未選択時は案内文） */
function renderRecordDock() {
  var dock = byId('recordDock');
  if (!dock) return;
  var last = lastRecordItem();
  var lastHtml = '<div class="dock-last">' +
    '<span class="dock-last-text">' +
    (last ? '直前の記録：' + esc(qLabel(last.q) + ' ' + fixItemText(last)) : '直前の記録：まだありません') +
    '</span>' +
    '<button type="button" class="dock-fix" data-act="editlast"' + (last ? '' : ' disabled') + '>直す</button>' +
    '<button type="button" class="dock-cancel" data-act="cancellast"' + (last ? '' : ' disabled') + '>キャンセル</button>' +
    '</div>';
  var selHtml;
  var sel = selectedPlayer;
  var selPlayer = sel ? S.teams[sel.team].players[sel.idx] : null;
  if (!sel || !selPlayer || (selPlayer.no === '' && selPlayer.name === '')) {
    selectedPlayer = null;
    selHtml = '<div class="dock-hint">選手をタップすると、ここに得点・ファウルのボタンが出ます</div>';
  } else {
    var t = sel.team, i = sel.idx;
    var part = isOnCourt(t, i);
    var playLabel = part ? '出場中' : '出場';
    var mark = (S.participation[t][i] || {})[S.quarter];
    /* 間違えて出場にした選手の訂正用：このQの出場印を取り消して未出場に戻す */
    var unmarkHtml = mark
      ? '<div class="dock-unmark-row"><button type="button" class="dock-unmark" data-act="unmark" data-team="' + t + '" data-idx="' + i + '">' +
        qLabel(S.quarter) + 'の出場印を取り消す（未出場に戻す）</button></div>'
      : '';
    selHtml = '<div class="dock-player dock-' + t.toLowerCase() + '">' +
      '<span class="dock-who"><span class="dock-team">' + esc(teamLabel(t)) + '</span>' +
      '<span class="dock-no">' + esc(selPlayer.no || '―') + '</span>' +
      '<span class="dock-name">' + esc(selPlayer.name || '（無名）') + '</span></span>' +
      '<span class="dock-btns">' +
      '<button type="button" class="play' + (part ? ' on' : '') + '" data-act="play" data-team="' + t + '" data-idx="' + i + '">' + playLabel + '</button>' +
      '<button type="button" class="pts" data-act="score" data-team="' + t + '" data-idx="' + i + '" data-pts="1">+1</button>' +
      '<button type="button" class="pts" data-act="score" data-team="' + t + '" data-idx="' + i + '" data-pts="2">+2</button>' +
      (S.game.use3pt ? '<button type="button" class="pts" data-act="score" data-team="' + t + '" data-idx="' + i + '" data-pts="3">+3</button>' : '') +
      '<button type="button" class="foul" data-act="foul" data-team="' + t + '" data-idx="' + i + '">F</button>' +
      '<button type="button" class="dock-close" data-act="deselect" aria-label="選択を解除">×</button>' +
      '</span></div>' + unmarkHtml;
  }
  dock.innerHTML = lastHtml + selHtml;
}

/* チームファウル数（選手のファウルだけを数える。コーチ・ベンチの
   テクニカルとマンツーマンペナルティは数えない＝TOの決まり）。
   延長は Q4 の続きとして数え続ける：OT では Q4+OT、OT2 では
   Q4+OT+OT2 の合計がその時点のチームファウル数になる。
   シートのチームファウル欄も Q4 の枠にこの合計で×を付ける */
/* シート様式キー（'1'〜'6'）ごとのチームファウル数（延長は各回分） */
function teamFoulCounts(t) {
  var counts = {};
  S.fouls.forEach(function (f) {
    if (f.team === t && f.who !== 'coach' && f.who !== 'acoach') {
      var k = qKey(f.q);
      counts[k] = (counts[k] || 0) + 1;
    }
  });
  return counts;
}
/* counts（teamFoulCounts の結果）から、そのピリオド時点の数を出す。
   集計済みの counts を渡せば再走査しない（シート描画で共用） */
function teamFoulCountFrom(counts, q) {
  var k = qKey(q);
  if (k === '5') return (counts['4'] || 0) + (counts['5'] || 0);
  if (k === '6') return (counts['4'] || 0) + (counts['5'] || 0) + (counts['6'] || 0);
  return counts[k] || 0;
}
function teamFoulCount(t, q) {
  return teamFoulCountFrom(teamFoulCounts(t), q);
}
/* 記録タブ上部に、今のクォーターのチームファウル数を大きく出す */
function updateTfBar() {
  var el = byId('tfBar');
  if (!el) return;
  var qText = isOvertime(S.quarter) ? (qLabel(S.quarter) + '（Q4〜続き）') : ('Q' + S.quarter);
  el.innerHTML = TEAM_KEYS.map(function (t) {
    var name = S.teams[t].name || ('チーム' + t);
    return '<span class="tf-chip"><span class="tf-team">' + esc(name) + '</span>' +
      '<span class="tf-label">' + qText + ' チームファウル</span>' +
      '<span class="tf-num">' + teamFoulCount(t, S.quarter) + '</span></span>';
  }).join('');
}

/* 選手カード1枚分（背番号・名前・出場状態・ファウル数・バッジ）。
   タップで選択し、ドックに操作ボタンが出る */
function playerCardHtml(t, x, q) {
  var p = x.p, i = x.i;
  var mark = (S.participation[t][i] || {})[q];
  var part = isOnCourt(t, i, q);
  var fc = playerFouls(t, i).length;
  var selected = selectedPlayer && selectedPlayer.team === t && selectedPlayer.idx === i;
  var status = part ? '<span class="pstatus on">出場中 ' + (mark === 'i' ? '＼' : '／') + '</span>'
    : (mark ? '<span class="pstatus">出場済み ' + (mark === 'i' ? '＼' : '／') + '</span>' : '');
  return '<button type="button" class="player-card' +
    (selected ? ' selected' : '') + (part ? ' playing' : '') +
    (fc >= 5 ? ' out' : (fc === 4 ? ' warn4' : '')) +
    '" data-act="select" data-team="' + t + '" data-idx="' + i + '">' +
    '<span class="pcard-main"><span class="pno">' + esc(p.no || '―') + '</span>' +
    '<span class="pname-text">' + esc(p.name || '（無名）') + '</span>' +
    (fc ? '<span class="foulcount">F' + fc + (fc >= 5 ? '（退場）' : '') + '</span>' : '') +
    '</span>' +
    '<span class="pcard-sub">' + status + recordBadgesHtml(t, i, fc) + '</span>' +
    '</button>';
}

/* 記録タブの表示順：出場中の選手を先に、その中では背番号順。
   表示だけの並び替えで、選手データ・シート描画・修正画面の順序は変えない */
function recordDisplayList(t, q) {
  return registeredList(t).slice().sort(function (a, b) {
    var onA = isOnCourt(t, a.i, q) ? 0 : 1;
    var onB = isOnCourt(t, b.i, q) ? 0 : 1;
    if (onA !== onB) return onA - onB;
    var noA = parseInt(a.p.no, 10), noB = parseInt(b.p.no, 10);
    if (isNaN(noA) && isNaN(noB)) return a.i - b.i;
    if (isNaN(noA)) return 1;
    if (isNaN(noB)) return -1;
    return (noA - noB) || (a.i - b.i);
  });
}

/* チームパネル1つ分（見出し・スコア・タイムアウト/コーチF・選手カード一覧） */
function teamPanelHtml(t, q) {
  var team = S.teams[t];
  var tos = (S.timeouts[t][q] || []);
  var chips = tos.map(function (m, i) {
    return '<span class="chip">' + q + ' ' + m + '分<b data-act="delto" data-team="' + t + '" data-i="' + i + '">×</b></span>';
  }).join('');
  var registered = recordDisplayList(t, q);
  var partStatus = participationStatusText(t);
  var cards = registered.length === 0
    ? '<p class="hint">「選手登録」タブで選手を登録してください。</p>'
    : '<div class="player-cards">' +
      registered.map(function (x) { return playerCardHtml(t, x, q); }).join('') + '</div>';
  var voiceTarget = (typeof voiceTeam !== 'undefined' && voiceTeam === t);
  return '<div class="team-panel panel-' + t.toLowerCase() + (voiceTarget ? ' voice-target' : '') + '">' +
    '<header><h3>チーム' + t + '：' + esc(team.name || '（未入力）') + (team.color ? '（' + esc(team.color) + '）' : '') + '</h3>' +
    '<span class="score-now">' + totalScore(t) + '</span>' +
    '<span class="panel-btns">' +
    (timeoutTaken(t, q)
      ? '<button type="button" disabled title="このクォーターのタイムアウトはすでに取っています">タイムアウト済み</button>'
      : '<button type="button" data-act="to" data-team="' + t + '">タイムアウト</button>') +
    '<button type="button" data-act="foul" data-team="' + t + '" data-who="coach">コーチF</button>' +
    '<button type="button" data-act="foul" data-team="' + t + '" data-who="acoach">AコーチF</button>' +
    '</span></header>' +
    '<div class="to-chips">' + (chips ? 'TO（' + q + '）: ' + chips : '') + '</div>' +
    (partStatus ? '<div class="part-status">' + esc(partStatus) + '</div>' : '') +
    cards + '</div>';
}

function renderRecord() {
  document.querySelectorAll('#quarterBtns button').forEach(function (x) {
    x.classList.toggle('active', x.dataset.q === S.quarter);
  });
  var u3 = byId('use3ptState');
  if (u3) u3.textContent = '3ポイント：' + (S.game.use3pt ? 'あり' : 'なし');
  updateTfBar();
  /* 両チームを左右に並べて表示する（チーム切替なし） */
  byId('recordPanels').innerHTML = TEAM_KEYS.map(function (t) {
    return teamPanelHtml(t, S.quarter);
  }).join('');
  renderRecordDock();
  /* 再描画で強調枠が消えるため、案内中は毎回付け直す */
  guideRefresh(false);
}

/* ---------- 得点・ファウルの追加（ボタン操作と音声入力で共用） ---------- */
function nextSeq() {
  if (typeof S.seqNext !== 'number' || S.seqNext < 1) S.seqNext = 1;
  return S.seqNext++;
}
/* 5ファウルで退場した選手への記録は公式ルールではあり得ないので確認する
   （警告のみ。訂正などの事情があれば「OK」でそのまま記録できる） */
function confirmOutPlayer(team, idx) {
  if (typeof idx !== 'number') return true;
  if (playerFouls(team, idx).length < 5) return true;
  var p = S.teams[team].players[idx] || {};
  return confirm((p.no ? p.no + '番 ' : '') + (p.name || 'この選手') +
    ' は5ファウルで退場しています。\nこのまま記録しますか？');
}
/* 選手をコートに出す／外す（そのQの出場中）。出すとき、そのQの出場印が
   まだ無ければ付ける（先発がまだ5人そろっておらず記録も始まっていない
   うちは先発／、それ以外は途中出場＼。markType 指定時はそれを使う）。
   外しても出場印と名前は残る */
function setOnCourt(team, idx, on, markType) {
  var q = S.quarter;
  var part = S.participation[team][idx] || (S.participation[team][idx] = {});
  if (!part.on) part.on = {};
  part.on[q] = !!on;
  if (on && !part[q]) {
    if (markType) part[q] = markType;
    else {
      var starters = registeredList(team).filter(function (x) {
        return (S.participation[team][x.i] || {})[q] === 's';
      }).length;
      var started = S.events.some(function (e) { return e.q === q; }) ||
        S.fouls.some(function (f) { return f.q === q; });
      part[q] = (starters < 5 && !started) ? 's' : 'i';
    }
  }
}
/* 出場／出場中の付け外し。交代で外してもそのQの出場印と名前は残る。
   出場中が既に5人いるときに新しい選手を出そうとしたら、誰と交代するか
   （外す選手）を選ぶ表示を出す。退場選手を戻すときは確認する */
function togglePlayerIn(team, idx) {
  if (isOnCourt(team, idx)) {
    snapshot();
    setOnCourt(team, idx, false);
    saveRenderRecordSheet();
    return;
  }
  if (!confirmOutPlayer(team, idx)) return;
  if (onCourtCount(team) >= 5) { openSubPicker(team, idx); return; }
  snapshot();
  setOnCourt(team, idx, true);
  saveRenderRecordSheet();
}

/* 間違えて出場にした選手の訂正：このQの出場印と出場中を取り消して未出場に戻す。
   他のQの出場印は変えない。「元に戻す」で戻せるよう snapshot を積む */
function clearParticipationMark(team, idx) {
  var q = S.quarter;
  var part = S.participation[team][idx];
  if (!part || !part[q]) return;
  if (!confirm(playerLabel(team, idx) + ' の' + qLabel(q) +
      'の出場印を取り消して、未出場に戻しますか？')) return;
  snapshot();
  delete part[q];
  if (part.on) delete part.on[q];
  saveRenderRecordSheet();
}

/* ---------- 交代相手の選択（出場中が5人のとき。一般用と同じ見た目・操作） ---------- */
var subPick = null;   // { team, idx: 入る選手 } | null
function openSubPicker(team, idx) {
  subPick = { team: team, idx: idx };
  byId('subModalTitle').textContent =
    playerLabel(team, idx) + ' と交代する選手';
  byId('subModalHint').textContent =
    '出場中の選手から、外す選手を選んでください。';
  byId('subModalList').innerHTML = onCourtList(team).map(function (x) {
    return '<button type="button" class="pick-item" data-sub-out="' + x.i + '">' +
      esc(playerLabel(team, x.i)) + ' を外す</button>';
  }).join('');
  showEl('subModal');
}
function closeSubPicker() {
  subPick = null;
  hideEl('subModal');
}
/* 交代の確定。outIdx が null なら誰も外さず出場だけ追加する（6人以上も可） */
function applySubstitution(outIdx) {
  if (!subPick) return;
  var team = subPick.team, idx = subPick.idx;
  snapshot();
  if (outIdx !== null && outIdx !== undefined) setOnCourt(team, outIdx, false);
  setOnCourt(team, idx, true);
  closeSubPicker();
  saveRenderRecordSheet();
}
onId('subModalList', 'click', function (e) {
  var b = e.target.closest('[data-sub-out]');
  if (b) applySubstitution(Number(b.dataset.subOut));
});
onId('subModalAdd', 'click', function () {
  applySubstitution(null);
});
onId('subModalCancel', 'click', closeSubPicker);

/* 記録した選手は出場扱いにする（未設定なら途中出場の ＼）。
   ただし出場中が既に5人以上いるときは自動では増やさない（記録自体は入る） */
function markPlayed(team, idx) {
  if (!canAutoMarkPlayed(team, idx)) return;
  setOnCourt(team, idx, true, 'i');
}
function addScore(team, idx, pts) {
  if (!confirmOutPlayer(team, idx)) return false;
  snapshot();
  S.events.push({ team: team, idx: idx, no: S.teams[team].players[idx].no, pts: pts, q: S.quarter, seq: nextSeq() });
  markPlayed(team, idx);
  saveRenderRecordSheet();
  guideAdvance(2);
  return true;
}
function addFoul(team, who, type) {
  if (typeof who === 'number' && !confirmOutPlayer(team, who)) return false;
  snapshot();
  S.fouls.push({ team: team, who: who, type: type, q: S.quarter, seq: nextSeq() });
  if (typeof who === 'number') markPlayed(team, who);
  saveRenderRecordSheet();
  guideAdvance(3);
  return true;
}

/* 記録画面の操作（選手カード・パネル・ドック共通の委譲ハンドラ） */
function handleRecordAction(e) {
  var b = e.target.closest('[data-act]');
  if (!b || b.disabled) return;
  var act = b.dataset.act, t = b.dataset.team, q = S.quarter;
  if (act === 'select') {
    var si = Number(b.dataset.idx);
    /* 同じ選手をもう一度タップしたら選択を解除する */
    selectedPlayer = (selectedPlayer && selectedPlayer.team === t && selectedPlayer.idx === si)
      ? null : { team: t, idx: si };
    renderRecord();
    if (selectedPlayer) guideAdvance(1);
  } else if (act === 'deselect') {
    selectedPlayer = null;
    renderRecord();
  } else if (act === 'editlast') {
    editLastRecord();
  } else if (act === 'cancellast') {
    cancelLastRecord();
  } else if (act === 'score') {
    addScore(t, Number(b.dataset.idx), Number(b.dataset.pts));
  } else if (act === 'play') {
    togglePlayerIn(t, Number(b.dataset.idx));
  } else if (act === 'unmark') {
    clearParticipationMark(t, Number(b.dataset.idx));
  } else if (act === 'foul') {
    foulTarget = { team: t, who: b.dataset.who !== undefined ? b.dataset.who : Number(b.dataset.idx) };
    openFoulModal();
  } else if (act === 'to') {
    openToModal(t, false);
  } else if (act === 'delto') {
    snapshot();
    S.timeouts[t][q].splice(Number(b.dataset.i), 1);
    if (S.toSeq && S.toSeq[t] && S.toSeq[t][q]) S.toSeq[t][q].splice(Number(b.dataset.i), 1);
    saveRenderRecordSheet();
  }
}
onId('recordPanels', 'click', handleRecordAction);
onId('recordDock', 'click', handleRecordAction);

/* ---------- ファウルピッカー ---------- */
var foulTarget = null;
var FOUL_TYPES_PLAYER = ['P', 'P1', 'P2', 'P3', 'U', 'U1', 'U2', 'T', 'T1', 'D'];
var FOUL_TYPES_COACH = ['C', 'C1', 'C2', 'B', 'B1', 'B2', 'M', 'M1'];
var FOUL_DESC_PLAYER = 'P＝パーソナル（通常のファウル）／U＝アンスポーツマンライク／T＝テクニカル／D＝ディスクォリファイイング（即退場）です。後ろの数字は、相手チームに与えるフリースローの本数です（数字なしはフリースローなし）。';
var FOUL_DESC_COACH = 'C＝コーチ自身のテクニカルファウル／B＝ベンチメンバーのテクニカルファウル／M＝マンツーマンペナルティ（U12・U15のみ）です。後ろの数字は、相手チームに与えるフリースローの本数です（数字なしはフリースローなし）。';
function setModalTeam(modalId, team) {
  var box = document.querySelector('#' + modalId + ' .modal-box');
  if (!box) return;
  box.classList.toggle('team-a', team === 'A');
  box.classList.toggle('team-b', team === 'B');
}
function openFoulModal() {
  var isCoach = typeof foulTarget.who === 'string';
  byId('foulModalTitle').textContent =
    'ファウルの種別（チーム' + foulTarget.team + ' / ' + qLabel(S.quarter) + '）';
  byId('foulDesc').textContent = isCoach ? FOUL_DESC_COACH : FOUL_DESC_PLAYER;
  var types = isCoach ? FOUL_TYPES_COACH : FOUL_TYPES_PLAYER;
  byId('foulTypeBtns').innerHTML = types.map(function (ty) {
    return '<button type="button" data-type="' + ty + '">' + ty + '</button>';
  }).join('');
  setModalTeam('foulModal', foulTarget.team);
  showEl('foulModal');
  guideRefresh(false);
}
onId('foulTypeBtns', 'click', function (e) {
  var b = e.target.closest('button[data-type]');
  if (!b || !foulTarget) return;
  var target = foulTarget;
  foulTarget = null;
  hideEl('foulModal');
  addFoul(target.team, target.who, b.dataset.type);
});
onId('foulCancel', 'click', function () {
  foulTarget = null;
  hideEl('foulModal');
  guideRefresh(false);
});

/* ---------- タイムアウト ----------
   公式の書き方：ミニバスでは各クォーター・各延長に1回まで（OTでも
   OT2でも1回ずつ。使わなかった分は次の延長へ持ち越せない）で、取った時点の
   「経過分」を記録する（6分クォーターで残り2分35秒のときに取ったら、
   6−2で経過「4」分）。取ったクォーターではボタンが
   「タイムアウト済み」になって、もう取れない。 */
function timeoutTaken(team, q) {
  return ((S.timeouts[team] || {})[q] || []).length > 0;
}
function addTimeout(team, minute) {
  if (timeoutTaken(team, S.quarter)) return false;
  var mn = Math.floor(Number(minute));
  if (!isFinite(mn) || mn < 1) mn = 1;
  snapshot();
  var arr = S.timeouts[team][S.quarter] || (S.timeouts[team][S.quarter] = []);
  arr.push(mn);
  if (!S.toSeq) S.toSeq = { A: {}, B: {} };
  if (!S.toSeq[team]) S.toSeq[team] = {};
  var sarr = S.toSeq[team][S.quarter] || (S.toSeq[team][S.quarter] = []);
  sarr.push(nextSeq());
  saveRenderRecordSheet();
  guideAdvance(4);
  return true;
}

/* 経過分ピッカー（ボタンと音声で共用）。延長のクォーターは3分なので 1〜3分、
   通常クォーターはクォーターの長さ（試合情報のルール設定）に合わせて 1〜qLen分。 */
var toTarget = null;
function openToModal(team, fromVoice) {
  if (timeoutTaken(team, S.quarter)) return;
  toTarget = { team: team, voice: !!fromVoice };
  byId('toModalTitle').textContent =
    teamLabel(team) + ' タイムアウト（' + qLabel(S.quarter) + '）';
  var maxMin = toMaxMinute(S.quarter);
  var btns = '';
  for (var m = 1; m <= maxMin; m++) {
    btns += '<button type="button" data-min="' + m + '">' + m + '分</button>';
  }
  byId('toMinuteBtns').innerHTML = btns;
  setModalTeam('toModal', team);
  showEl('toModal');
  guideRefresh(false);
}
function closeToModal() {
  toTarget = null;
  hideEl('toModal');
}
onId('toMinuteBtns', 'click', function (e) {
  var b = e.target.closest('[data-min]');
  if (!b || !toTarget) return;
  var team = toTarget.team, wasVoice = toTarget.voice;
  var mn = Number(b.dataset.min);
  closeToModal();
  if (addTimeout(team, mn) && wasVoice) {
    voiceRecordedStatus('', teamLabel(team) + ' タイムアウト（経過' + mn + '分）');
  }
});
onId('toCancel', 'click', function () { closeToModal(); guideRefresh(false); });

/* ---------- 記録の修正 ----------
   得点・ファウル・タイムアウトを入力順（seq）に1つの一覧で表示し、
   行タップでその記録そのものを直接書き換える画面。
   seq は記録の入力順を示す通し番号で、得点/ファウルは各オブジェクトに、
   タイムアウトは S.toSeq（timeouts と同じ形の並行配列）に保持する。
   旧データ（seq 無し）は ensureSeq() が読み込み時に補完する。 */
function ensureSeq() {
  var changed = false;
  if (!S.toSeq) { S.toSeq = { A: {}, B: {} }; changed = true; }
  TEAM_KEYS.forEach(function (t) {
    if (!S.toSeq[t]) { S.toSeq[t] = {}; changed = true; }
    Object.keys(S.timeouts[t] || {}).forEach(function (q) {
      var arr = S.timeouts[t][q] || [];
      var sarr = S.toSeq[t][q] || (S.toSeq[t][q] = []);
      while (sarr.length < arr.length) { sarr.push(null); changed = true; }
      if (sarr.length > arr.length) { sarr.length = arr.length; changed = true; }
    });
  });
  var max = 0;
  function see(v) { if (typeof v === 'number' && v > max) max = v; }
  S.events.forEach(function (e) { see(e.seq); });
  S.fouls.forEach(function (f) { see(f.seq); });
  TEAM_KEYS.forEach(function (t) {
    Object.keys(S.toSeq[t]).forEach(function (q) { S.toSeq[t][q].forEach(see); });
  });
  var next = max + 1;
  /* 欠けている seq は、クォーター順 → 得点・ファウル・タイムアウトの順で補完する */
  PERIOD_KEYS.forEach(function (q) {
    S.events.forEach(function (e) { if (e.q === q && typeof e.seq !== 'number') { e.seq = next++; changed = true; } });
    S.fouls.forEach(function (f) { if (f.q === q && typeof f.seq !== 'number') { f.seq = next++; changed = true; } });
    TEAM_KEYS.forEach(function (t) {
      var sarr = (S.toSeq[t] || {})[q] || [];
      for (var j = 0; j < sarr.length; j++) {
        if (typeof sarr[j] !== 'number') { sarr[j] = next++; changed = true; }
      }
    });
  });
  S.events.forEach(function (e) { if (typeof e.seq !== 'number') { e.seq = next++; changed = true; } });
  S.fouls.forEach(function (f) { if (typeof f.seq !== 'number') { f.seq = next++; changed = true; } });
  if (typeof S.seqNext !== 'number' || S.seqNext < next) { S.seqNext = next; changed = true; }
  if (changed) save();
}

function playerLabel(team, idx) {
  var p = S.teams[team].players[idx];
  if (!p) return '#―';
  return '#' + (p.no || '―') + (p.name ? ' ' + p.name : '');
}
/* 修正画面の1行分の説明文（クォーター表記は含まない。行のバッジと削除確認で別途付ける） */
function fixItemText(it) {
  if (it.kind === 'score') {
    var e = S.events[it.i];
    if (!e) return '';
    return teamLabel(e.team) + ' ' + playerLabel(e.team, e.idx) + ' ' + e.pts + '点';
  }
  if (it.kind === 'foul') {
    var f = S.fouls[it.i];
    if (!f) return '';
    var who = typeof f.who === 'number' ? playerLabel(f.team, f.who)
      : (f.who === 'coach' ? 'コーチ' : 'Aコーチ');
    return teamLabel(f.team) + ' ' + who + ' ファウル ' + f.type;
  }
  var tmin = ((S.timeouts[it.team] || {})[it.q] || [])[it.ai];
  return teamLabel(it.team) + ' タイムアウト' + (tmin ? ' ' + tmin + '分' : '');
}
/* 得点・ファウル・タイムアウトを横断した統合リスト（入力順） */
function fixItems() {
  var items = [];
  S.events.forEach(function (e, i) {
    items.push({ kind: 'score', i: i, team: e.team, q: e.q, ai: -1, seq: e.seq });
  });
  S.fouls.forEach(function (f, i) {
    items.push({ kind: 'foul', i: i, team: f.team, q: f.q, ai: -1, seq: f.seq });
  });
  TEAM_KEYS.forEach(function (t) {
    Object.keys(S.timeouts[t] || {}).forEach(function (q) {
      (S.timeouts[t][q] || []).forEach(function (m, j) {
        var s = (S.toSeq && S.toSeq[t] && S.toSeq[t][q]) ? S.toSeq[t][q][j] : null;
        items.push({ kind: 'to', i: -1, team: t, q: q, ai: j, seq: s });
      });
    });
  });
  items.sort(function (a, b) {
    var sa = typeof a.seq === 'number' ? a.seq : Number.MAX_SAFE_INTEGER;
    var sb = typeof b.seq === 'number' ? b.seq : Number.MAX_SAFE_INTEGER;
    return sa - sb;
  });
  return items;
}
function renderFix() {
  var root = byId('fixList');
  if (!root) return;
  var items = fixItems();
  if (!items.length) {
    root.innerHTML = '<p class="hint">まだ記録がありません。「記録」タブで得点やファウルを入力すると、ここに一覧が出て修正できるようになります。</p>';
    return;
  }
  root.innerHTML = items.map(function (it, pos) {
    var k = qKey(it.q);
    var cls = (k === '1' || k === '3') ? 'qred' : 'qblue';
    return '<button type="button" class="fix-item fix-' + String(it.team).toLowerCase() + '" data-kind="' + it.kind + '" data-i="' + it.i +
      '" data-team="' + it.team + '" data-q="' + esc(it.q) + '" data-ai="' + it.ai + '" data-pos="' + pos + '">' +
      '<span class="fix-drag">≡</span>' +
      '<span class="fix-q ' + cls + '">' + qLabel(it.q) + '</span>' +
      '<span class="fix-text">' + esc(fixItemText(it)) + '</span>' +
      '<span class="fix-arrow">›</span></button>';
  }).join('');
}
onId('fixList', 'click', function (e) {
  if (suppressFixClick) { suppressFixClick = false; return; }
  var b = e.target.closest('.fix-item');
  if (!b) return;
  openEdit({
    kind: b.dataset.kind,
    i: Number(b.dataset.i),
    team: b.dataset.team,
    q: b.dataset.q,
    ai: Number(b.dataset.ai)
  });
});

/* 修正画面のドラッグ並び替え：seq（入力順の通し番号）を新しい並びに振り直す。
   得点・ファウル・タイムアウトはすべて seq で一元的に並ぶので、これで全体の順番が変わる。 */
var suppressFixClick = false;
function moveFixItem(fromPos, toPos) {
  var items = fixItems();
  if (fromPos === toPos || fromPos < 0 || toPos < 0 || fromPos >= items.length || toPos >= items.length) return;
  var seqs = items.map(function (it) { return it.seq; });
  var moved = items.splice(fromPos, 1)[0];
  items.splice(toPos, 0, moved);
  items.forEach(function (it, k) {
    var s = seqs[k];
    if (it.kind === 'score') S.events[it.i].seq = s;
    else if (it.kind === 'foul') S.fouls[it.i].seq = s;
    else if (S.toSeq && S.toSeq[it.team] && S.toSeq[it.team][it.q]) S.toSeq[it.team][it.q][it.ai] = s;
  });
  save(); renderFix(); renderRecord(); renderSheet();
}
(function () {
  var list = byId('fixList');
  if (!list) return;
  var dragEl = null, startPos = -1, curPos = -1, startY = 0;
  function rows() { return Array.prototype.slice.call(list.querySelectorAll('.fix-item')); }
  function onMove(e) {
    if (!dragEl) return;
    var y = e.clientY;
    var rs = rows();
    var idx = rs.indexOf(dragEl);
    while (idx > 0) {
      var prev = rs[idx - 1];
      var pb = prev.getBoundingClientRect();
      if (y < pb.top + pb.height / 2) {
        list.insertBefore(dragEl, prev);
        startY -= prev.offsetHeight + 8;
        rs = rows(); idx = rs.indexOf(dragEl); curPos = idx;
      } else break;
    }
    rs = rows(); idx = rs.indexOf(dragEl);
    while (idx >= 0 && idx < rs.length - 1) {
      var next = rs[idx + 1];
      var nb = next.getBoundingClientRect();
      if (y > nb.top + nb.height / 2) {
        list.insertBefore(next, dragEl);
        startY += next.offsetHeight + 8;
        rs = rows(); idx = rs.indexOf(dragEl); curPos = idx;
      } else break;
    }
    dragEl.style.transform = 'translateY(' + (y - startY) + 'px)';
  }
  function cleanup() {
    document.removeEventListener('pointermove', onMove);
    document.removeEventListener('pointerup', onUp);
    document.removeEventListener('pointercancel', onCancel);
    if (dragEl) { dragEl.classList.remove('dragging'); dragEl.style.transform = ''; }
  }
  function onUp() {
    var f = startPos, t = curPos, el = dragEl;
    cleanup();
    dragEl = null;
    setTimeout(function () { suppressFixClick = false; }, 350);
    if (el && t !== f) moveFixItem(f, t);
  }
  function onCancel() {
    cleanup();
    dragEl = null;
    suppressFixClick = false;
    renderFix();
  }
  list.addEventListener('pointerdown', function (e) {
    var h = e.target.closest('.fix-drag');
    if (!h) return;
    var item = h.closest('.fix-item');
    if (!item) return;
    e.preventDefault();
    suppressFixClick = true;
    dragEl = item;
    startPos = curPos = Number(item.dataset.pos);
    startY = e.clientY;
    dragEl.classList.add('dragging');
    document.addEventListener('pointermove', onMove);
    document.addEventListener('pointerup', onUp);
    document.addEventListener('pointercancel', onCancel);
  });
})();

/* ---------- 修正モーダル ---------- */
var editTarget = null;
function quarterOptions(cur) {
  return PERIOD_KEYS.map(function (q) {
    return '<option value="' + q + '"' + (String(cur) === q ? ' selected' : '') + '>' + qLabel(q) + '</option>';
  }).join('');
}
function playerOptions(team, curIdx) {
  return S.teams[team].players.map(function (p, i) {
    var label = '#' + (p.no || '―') + ' ' + (p.name || '（未登録）');
    return '<option value="' + i + '"' + (i === curIdx ? ' selected' : '') + '>' + esc(label) + '</option>';
  }).join('');
}
function fillEditFoulTypes(preferred) {
  var whoRaw = byId('efWho').value;
  var isCoach = (whoRaw === 'coach' || whoRaw === 'acoach');
  var types = isCoach ? FOUL_TYPES_COACH : FOUL_TYPES_PLAYER;
  var sel = byId('efType');
  var cur = preferred || sel.value;
  /* 選手⇔コーチの切替で種別がその区分に無い場合は、先頭の種別に合わせる */
  if (types.indexOf(cur) < 0) cur = types[0];
  sel.innerHTML = types.map(function (ty) {
    return '<option value="' + ty + '"' + (ty === cur ? ' selected' : '') + '>' + ty + '</option>';
  }).join('');
}
function openEdit(it) {
  /* 対象データが存在しない場合は何もしない */
  if (it.kind === 'score' && !S.events[it.i]) return;
  if (it.kind === 'foul' && !S.fouls[it.i]) return;
  if (it.kind === 'to' && ((S.timeouts[it.team] || {})[it.q] || [])[it.ai] === undefined) return;
  editTarget = it;
  byId('editDesc').textContent = qLabel(it.q) + ' ' + fixItemText(it);
  var fields = '';
  if (it.kind === 'score') {
    var e = S.events[it.i];
    var ptsOpts = [1, 2, 3].map(function (p) {
      var dis = (p === 3 && !S.game.use3pt && e.pts !== 3) ? ' disabled' : '';
      return '<option value="' + p + '"' + (p === e.pts ? ' selected' : '') + dis + '>' + p + '点</option>';
    }).join('');
    fields =
      '<label class="flabel">選手<select id="efPlayer">' + playerOptions(e.team, e.idx) + '</select></label>' +
      '<label class="flabel">点数<select id="efPts">' + ptsOpts + '</select></label>' +
      '<label class="flabel">クォーター<select id="efQ">' + quarterOptions(e.q) + '</select></label>';
  } else if (it.kind === 'foul') {
    var f = S.fouls[it.i];
    var whoOpts = playerOptions(f.team, typeof f.who === 'number' ? f.who : -1) +
      '<option value="coach"' + (f.who === 'coach' ? ' selected' : '') + '>コーチ</option>' +
      '<option value="acoach"' + (f.who === 'acoach' ? ' selected' : '') + '>Aコーチ</option>';
    fields =
      '<label class="flabel">選手・コーチ<select id="efWho">' + whoOpts + '</select></label>' +
      '<label class="flabel">ファウルの種別<select id="efType"></select></label>' +
      '<label class="flabel">クォーター<select id="efQ">' + quarterOptions(f.q) + '</select></label>';
  } else {
    var curMin = ((S.timeouts[it.team] || {})[it.q] || [])[it.ai];
    /* 経過分の上限は入力時ピッカーと同じ（通常Qはクォーターの長さ、延長は3分）。
       旧データで上限を超えた値が入っていた場合は、その値も選択肢に残す */
    var maxEditMin = toMaxMinute(it.q);
    var minList = [];
    for (var mm2 = 1; mm2 <= maxEditMin; mm2++) minList.push(mm2);
    if (typeof curMin === 'number' && minList.indexOf(curMin) === -1) minList.push(curMin);
    var minOpts = minList.map(function (mm) {
      return '<option value="' + mm + '"' + (mm === curMin ? ' selected' : '') + '>' + mm + '分</option>';
    }).join('');
    fields =
      '<p class="hint">タイムアウトの経過分とクォーターを変更できます。</p>' +
      '<label class="flabel">経過分<select id="efMinute">' + minOpts + '</select></label>' +
      '<label class="flabel">クォーター<select id="efQ">' + quarterOptions(it.q) + '</select></label>';
  }
  byId('editFields').innerHTML = fields;
  if (it.kind === 'foul') {
    fillEditFoulTypes(S.fouls[it.i].type);
    onId('efWho', 'change', function () { fillEditFoulTypes(null); });
  }
  showEl('editModal');
}
function closeEdit() {
  editTarget = null;
  hideEl('editModal');
}
function afterEdit() {
  closeEdit();
  save(); renderFix(); renderRecord(); renderSheet();
}
onId('editSave', 'click', function () {
  if (!editTarget) return;
  var t = editTarget;
  if (t.kind === 'score') {
    var e = S.events[t.i];
    if (!e) { closeEdit(); return; }
    var idx = Number(byId('efPlayer').value);
    snapshot();
    e.idx = idx;
    e.no = S.teams[e.team].players[idx].no;
    e.pts = Number(byId('efPts').value);
    e.q = byId('efQ').value;
  } else if (t.kind === 'foul') {
    var f = S.fouls[t.i];
    if (!f) { closeEdit(); return; }
    var whoRaw = byId('efWho').value;
    snapshot();
    f.who = (whoRaw === 'coach' || whoRaw === 'acoach') ? whoRaw : Number(whoRaw);
    f.type = byId('efType').value;
    f.q = byId('efQ').value;
  } else {
    var nq = byId('efQ').value;
    var nmin = Number(byId('efMinute').value);
    if (nq !== t.q && timeoutTaken(t.team, nq)) {
      alert('そのクォーターは、すでにタイムアウトを取っています。');
      return;
    }
    snapshot();
    if (nq !== t.q) {
      var seq = (S.toSeq[t.team][t.q] || [])[t.ai];
      S.timeouts[t.team][t.q].splice(t.ai, 1);
      if (S.toSeq[t.team][t.q]) S.toSeq[t.team][t.q].splice(t.ai, 1);
      var arr = S.timeouts[t.team][nq] || (S.timeouts[t.team][nq] = []);
      arr.push(nmin);
      var sarr = S.toSeq[t.team][nq] || (S.toSeq[t.team][nq] = []);
      sarr.push(typeof seq === 'number' ? seq : nextSeq());
    } else {
      S.timeouts[t.team][t.q][t.ai] = nmin;
    }
  }
  afterEdit();
});
onId('editDelete', 'click', function () {
  if (!editTarget) return;
  var t = editTarget;
  var text = qLabel(t.q) + ' ' + fixItemText(t);
  if (!confirm(text + ' を削除しますか？')) return;
  snapshot();
  if (t.kind === 'score') {
    S.events.splice(t.i, 1);
  } else if (t.kind === 'foul') {
    S.fouls.splice(t.i, 1);
  } else {
    S.timeouts[t.team][t.q].splice(t.ai, 1);
    if (S.toSeq[t.team] && S.toSeq[t.team][t.q]) S.toSeq[t.team][t.q].splice(t.ai, 1);
  }
  afterEdit();
});
onId('editCancel', 'click', closeEdit);

/* ---------- スコアシート描画（canvas方式） ----------
   JBA公式様式そのものの画像（form_image.js の base64）を全面に描き、
   その上に記録データを「ペイント」するように重ね描きする。
   座標は scoresheet-ref/OVERLAY_SPEC.md の実測値（基準キャンバス 2481x3509 px）。
   検証済み Python レンダラー render_overlay.py の描画挙動を移植したもの。 */
var SHEET_W = 2481, SHEET_H = 3509;
var COL_RED = 'rgb(198,30,30)';    // 第1・第3クォーター
var COL_BLUE = 'rgb(28,38,140)';   // 第2・第4クォーター・延長
var COL_BLACK = 'rgb(20,20,20)';

/* アプリ内のピリオド表記（'OT'・'OT2'）をスペック側（'5'・'6'）へ正規化。
   ランニングスコアの境目（OT終わり／OT2終わり）を分けるため OT2 は '6' とする */
function qKey(q) { return q === 'OT' ? '5' : (q === 'OT2' ? '6' : String(q)); }
function qColorCanvas(q) {
  var k = qKey(q);
  return (k === '1' || k === '3') ? COL_RED : COL_BLUE;
}

/* 公式様式画像の読み込み（非同期。読み込み完了後に再描画する） */
var formImg = null, formImgLoaded = false;
(function initFormImage() {
  if (typeof window.FORM_IMAGE_B64 === 'string' && window.FORM_IMAGE_B64) {
    formImg = new Image();
    formImg.onload = function () { formImgLoaded = true; renderSheet(); };
    formImg.onerror = function () { formImgLoaded = false; renderSheet(); };
    formImg.src = 'data:image/jpeg;base64,' + window.FORM_IMAGE_B64;
    /* base64 文字列（分割分と結合分で約1MB）は Image へ渡したら保持しない */
    window.FORM_IMAGE_B64 = null;
    window.__FORM_B64_PARTS = null;
  }
})();

function setFont(ctx, size, bold) {
  ctx.font = (bold ? 'bold ' : '') + size + 'px "Hiragino Kaku Gothic ProN", "Noto Sans JP", sans-serif';
}
function fitSize(ctx, s, baseSize, maxW, bold) {
  var size = baseSize;
  s = String(s);
  while (size > 16) {
    setFont(ctx, size, bold);
    if (ctx.measureText(s).width <= maxW) return size;
    size -= 2;
  }
  return size;
}
function textAligned(ctx, align, x, cy, s, size, color, bold) {
  ctx.fillStyle = color || COL_BLACK;
  setFont(ctx, size, !!bold);
  ctx.textAlign = align; ctx.textBaseline = 'middle';
  ctx.fillText(String(s), x, cy);
}
function textC(ctx, cx, cy, s, size, color, bold) { textAligned(ctx, 'center', cx, cy, s, size, color, bold); }
function textL(ctx, x, cy, s, size, color, bold) { textAligned(ctx, 'left', x, cy, s, size, color, bold); }
function textR(ctx, x, cy, s, size, color, bold) { textAligned(ctx, 'right', x, cy, s, size, color, bold); }
function drawLine(ctx, x0, y0, x1, y1, color, w) {
  ctx.strokeStyle = color; ctx.lineWidth = w;
  ctx.beginPath(); ctx.moveTo(x0, y0); ctx.lineTo(x1, y1); ctx.stroke();
}
function ellipseOutline(ctx, cx, cy, rx, ry, color, w) {
  ctx.strokeStyle = color; ctx.lineWidth = w;
  ctx.beginPath(); ctx.ellipse(cx, cy, rx, ry, 0, 0, Math.PI * 2); ctx.stroke();
}
function ellipseFill(ctx, cx, cy, rx, ry, color) {
  ctx.fillStyle = color;
  ctx.beginPath(); ctx.ellipse(cx, cy, rx, ry, 0, 0, Math.PI * 2); ctx.fill();
}
/* ライセンス下3桁を1桁ずつ描く（Python版と同じくゼロ埋めして末尾3文字） */
function drawLicense(ctx, license, centersX, cy) {
  var s = trimStr(license);
  if (!s) return;
  var digits = ('000' + s).slice(-3);
  for (var k = 0; k < 3; k++) textC(ctx, centersX[k], cy, digits.charAt(k), 30, COL_BLACK, true);
}

function drawSheetCanvas() {
  var canvas = byId('sheetCanvas');
  if (!canvas) return;
  var ctx = canvas.getContext('2d');
  if (!ctx) return;
  var scale = canvas.width / SHEET_W;
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  /* 以後の座標はすべて 2481x3509 基準で指定する */
  ctx.setTransform(scale, 0, 0, scale, 0, 0);
  if (formImg && formImgLoaded) {
    ctx.drawImage(formImg, 0, 0, SHEET_W, SHEET_H);
  }

  var game = S.game, teams = S.teams, events = S.events;

  /* ---------- ヘッダー ---------- */
  if (game.tournament) {
    textL(ctx, 270, 287, game.tournament, fitSize(ctx, game.tournament, 46, 950, true), COL_BLACK, true);
  }
  if (game.date) {
    var dp = String(game.date).split('-');
    if (dp.length === 3) {
      textR(ctx, 1575, 254, String(Number(dp[0])), 38, COL_BLACK, true);
      textR(ctx, 1692, 254, String(Number(dp[1])), 38, COL_BLACK, true);
      textR(ctx, 1811, 254, String(Number(dp[2])), 38, COL_BLACK, true);
    }
  }
  if (game.time) {
    var tp = String(game.time).split(':');
    if (tp.length >= 2) {
      textR(ctx, 2235, 254, tp[0], 38, COL_BLACK, true);
      textL(ctx, 2271, 254, tp[1], 38, COL_BLACK, true);
    }
  }
  if (game.venue) {
    textL(ctx, 1420, 320, game.venue, fitSize(ctx, game.venue, 38, 520, true), COL_BLACK, true);
  }
  if (game.gameNo) {
    textC(ctx, 2252, 320, game.gameNo, 44, COL_BLACK, true);
  }
  var officials = [
    [game.crewChief, 1548, 414], [game.umpire, 2124, 414],
    [game.scorer, 1548, 518], [game.timer, 2124, 518],
    [game.aScorer, 1548, 622], [game.shotClock, 2124, 622]
  ];
  officials.forEach(function (o) {
    if (o[0]) textC(ctx, o[1], o[2], o[0], fitSize(ctx, o[0], 40, 480, true), COL_BLACK, true);
  });

  /* ---------- スコア（ヘッダー部） ---------- */
  var totals = { A: 0, B: 0 };
  var qpts = {};
  events.forEach(function (e) {
    totals[e.team] += e.pts;
    var key = e.team + '|' + qKey(e.q);
    qpts[key] = (qpts[key] || 0) + e.pts;
  });
  var dashY = { '1': 429, '2': 481, '3': 533, '4': 585, '5': 637 };
  var reachedQ = reachedQuarterOrder();
  ['1', '2', '3', '4', '5'].forEach(function (qq) {
    /* 試合がそのQまで進んでいれば、両チーム無得点でも「0 - 0」と描く
       （得点イベントの有無だけで判定すると、無得点のQが様式の「-」の
       まま残り、未記入なのか0点なのか見分けがつかない。v1.98で修正）。
       まだ始まっていないQは従来どおり様式の「-」のままにする */
    if (quarterOrder(qq) > reachedQ) return;
    var a = qpts['A|' + qq] || 0;
    var b = qpts['B|' + qq] || 0;
    /* 延長欄は1つしかないので、OT2まで進んだら OT+OT2 の合計を入れる */
    if (qq === '5' && reachedQ >= 6) {
      a += qpts['A|6'] || 0;
      b += qpts['B|6'] || 0;
    }
    textR(ctx, 722, dashY[qq], String(a), 44, qColorCanvas(qq), true);
    textL(ctx, 774, dashY[qq], String(b), 44, qColorCanvas(qq), true);
  });
  /* OT2まで進んだら、延長欄の合計の内訳をスコア欄下の余白
     （y=666〜728 の空き）に小さく書く。OTだけの試合では従来どおり何も足さない */
  if (reachedQ >= 6) {
    textC(ctx, 748, 697,
      'OT ' + (qpts['A|5'] || 0) + '-' + (qpts['B|5'] || 0) +
      ' ／ OT2 ' + (qpts['A|6'] || 0) + '-' + (qpts['B|6'] || 0),
      30, COL_BLUE, true);
  }
  textC(ctx, 377, 534, String(totals.A), 96, COL_BLACK, true);
  textC(ctx, 1119, 534, String(totals.B), 96, COL_BLACK, true);

  /* ---------- チームブロック ---------- */
  var headCY = { A: 838, B: 2193 };
  var rowTop0 = { A: 1024, B: 2379 };
  var coachTop = { A: 1907, B: 3262 };
  var acoachTop = { A: 1966, B: 3321 };
  var partX = [747, 804, 861, 918, 975];
  var foulX = [975, 1032, 1089, 1146, 1203, 1260];
  var licCX = [148, 205, 262];
  var toCols = [1004, 1060, 1118, 1175, 1231];
  var toColIdx = { '1': 0, '2': 1, '3': 2, '4': 3, '5': 4 };

  TEAM_KEYS.forEach(function (tt) {
    var team = teams[tt];
    if (team.name) {
      textL(ctx, 235, headCY[tt], team.name, fitSize(ctx, team.name, 46, 540, true), COL_BLACK, true);
    }
    /* タイムアウト（取得済みなら経過分をそのクォーターの色で記入。公式の書き方） */
    var tos = S.timeouts[tt] || {};
    Object.keys(tos).forEach(function (qq0) {
      var col = toColIdx[qKey(qq0)];
      if (col === undefined) return;
      var arrT = tos[qq0] || [];
      if (!arrT.length) return;
      textC(ctx, toCols[col], headCY[tt] + 42, String(arrT[0]), 40, qColorCanvas(qq0), true);
    });
    /* OT2のタイムアウト枠は様式に無いので、タイムアウト欄右の余白
       （x=1284〜1384。チームファウル欄の上、ランニングスコア欄の左）に
       小さく追加する。OT2まで進んだ試合でだけ描き、それ以外は様式どおり */
    if (reachedQ >= 6) {
      var ot2Top = headCY[tt] - 50;
      drawLine(ctx, 1284, ot2Top, 1384, ot2Top, COL_BLACK, 3);
      drawLine(ctx, 1284, ot2Top + 117, 1384, ot2Top + 117, COL_BLACK, 3);
      drawLine(ctx, 1284, ot2Top, 1284, ot2Top + 117, COL_BLACK, 3);
      drawLine(ctx, 1384, ot2Top, 1384, ot2Top + 117, COL_BLACK, 3);
      drawLine(ctx, 1284, headCY[tt] + 10, 1384, headCY[tt] + 10, COL_BLACK, 3);
      textC(ctx, 1334, headCY[tt] - 19, 'OT2', 28, COL_BLACK, true);
      var ot2To = tos['OT2'] || [];
      if (ot2To.length) {
        textC(ctx, 1334, headCY[tt] + 42, String(ot2To[0]), 40, COL_BLUE, true);
      }
    }
    /* 選手別ファウル（時系列順） */
    var pfouls = foulsByWho(tt);
    var part = S.participation[tt] || {};
    team.players.forEach(function (p, idx) {
      var top = rowTop0[tt] + idx * 59;
      var cy = top + 29;
      drawLicense(ctx, p.license, licCX, cy);
      if (p.name) {
        textL(ctx, 302, cy, p.name, fitSize(ctx, p.name, 34, 378, true), COL_BLACK, true);
      }
      if (p.no) {
        textC(ctx, 718, cy, p.no, 38, COL_BLACK, true);
      }
      var marks = part[idx] || part[String(idx)] || {};
      Object.keys(marks).forEach(function (qq0) {
        var kk = qKey(qq0);
        if (REGULATION_KEYS.indexOf(kk) < 0) return; /* 出場印は Q1〜Q4 のみ */
        var x0 = partX[Number(kk) - 1];
        var x1 = x0 + 57;
        var col = qColorCanvas(qq0);
        if (marks[qq0] === 's') {
          drawLine(ctx, x0 + 9, top + 50, x1 - 9, top + 9, col, 5);
        } else {
          drawLine(ctx, x0 + 9, top + 9, x1 - 9, top + 50, col, 5);
        }
      });
      var flist = (pfouls[idx] || []).slice(0, 5);
      flist.forEach(function (f, j) {
        var cx = Math.floor((foulX[j] + foulX[j + 1]) / 2);
        textC(ctx, cx, cy, f.type, fitSize(ctx, f.type, 28, 50, true), qColorCanvas(f.q), true);
      });
    });
    /* コーチ・Aコーチ（ライセンス欄は氏名欄の左 291-462、氏名は x=472 から。
       ファウル（C/B/M）も選手と同じくファウル欄に時系列順で描く） */
    [[team.coach, coachTop[tt], 'coach'], [team.acoach, acoachTop[tt], 'acoach']].forEach(function (ct) {
      var person = ct[0];
      var cy2 = ct[1] + 29;
      drawLicense(ctx, person.license, [320, 377, 434], cy2);
      if (person.name) {
        textL(ctx, 472, cy2, person.name, fitSize(ctx, person.name, 34, 208, true), COL_BLACK, true);
      }
      var cflist = (pfouls[ct[2]] || []).slice(0, 5);
      cflist.forEach(function (f, j) {
        var cx = Math.floor((foulX[j] + foulX[j + 1]) / 2);
        textC(ctx, cx, cy2, f.type, fitSize(ctx, f.type, 28, 50, true), qColorCanvas(f.q), true);
      });
    });
  });
  /* Bチームのユニフォーム色（Aの「（白）」は印刷済み。Bは括弧内が空白のため描く）
     サイズは印刷済みの「白」の字の大きさ（インク高さ約50px）に合わせる（v28で44→52に拡大） */
  if (teams.B.color) {
    textC(ctx, 881, 2172, teams.B.color, 52, COL_BLACK);
  }

  /* ---------- チームファウル（×印） ---------- */
  var tfBoxes = {
    A: { '1': [1356, 1141], '2': [1420, 1141], '3': [1356, 1494], '4': [1420, 1494] },
    B: { '1': [1356, 2496], '2': [1420, 2496], '3': [1356, 2849], '4': [1420, 2849] }
  };
  TEAM_KEYS.forEach(function (tt) {
    /* コーチ・ベンチのテクニカル（C/B）とマンツーマンペナルティ（M）は
       チームファウルに数えない（TOの決まり）。数えるのは選手のファウルだけ */
    var counts = teamFoulCounts(tt);
    ['1', '2', '3', '4'].forEach(function (qq) {
      var box = tfBoxes[tt][qq];
      var cx = box[0], top0 = box[1];
      /* 延長は Q4 の続き：OT・OT2 の分も Q4 の枠に数え続ける（枠は4つまで） */
      var n = Math.min(qq === '4' ? teamFoulCountFrom(counts, 'OT2') : (counts[qq] || 0), 4);
      for (var kk2 = 0; kk2 < n; kk2++) {
        var top = top0 + kk2 * 59;
        var col = qColorCanvas(qq);
        drawLine(ctx, cx - 16, top + 10, cx + 16, top + 49, col, 5);
        drawLine(ctx, cx - 16, top + 49, cx + 16, top + 10, col, 5);
      }
    });
  });

  /* ---------- ランニングスコア ---------- */
  var lastOfQuarter = {};
  var lastEventIdx = {};
  events.forEach(function (e, idx) {
    lastOfQuarter[e.team + '|' + qKey(e.q)] = idx;
    lastEventIdx[e.team] = idx;
  });
  var runTot = { A: 0, B: 0 };
  var groupBase = [1516, 1836, 2156];
  events.forEach(function (e, idx) {
    var tt = e.team;
    runTot[tt] += e.pts;
    var tot = runTot[tt];
    var g = Math.floor((tot - 1) / 40);
    var r = (tot - 1) % 40;
    var base = groupBase[g];
    if (base === undefined) return; /* 120点超は様式に欄なし */
    var top = 847 + r * 59;
    var cy = top + 29;
    var sx, nx;
    if (tt === 'A') { sx = base; nx = base + 64; }
    else { nx = base + 128; sx = base + 192; }
    var col = qColorCanvas(e.q);
    if (e.no) {
      textC(ctx, sx + 32, cy, e.no, 28, col, true);
    }
    if (e.pts === 3 && game.use3pt) {
      ellipseOutline(ctx, sx + 32, top + 29.5, 26, 23.5, col, 4);
    }
    if (e.pts === 1) {
      ellipseFill(ctx, nx + 32, cy, 16, 16, col);
    } else {
      drawLine(ctx, nx + 5, top + 54, nx + 59, top + 5, col, 6);
    }
    var isQEnd = lastOfQuarter[tt + '|' + qKey(e.q)] === idx;
    var isFinal = !!game.finished && lastEventIdx[tt] === idx;
    if (isQEnd || isFinal) {
      /* ゲーム終了後の記入は濃色（黒）。最終得点の○と二重線も黒で引く */
      ellipseOutline(ctx, nx + 32, top + 29.5, isFinal ? 26 : 27, isFinal ? 23 : 24,
        isFinal ? COL_BLACK : col, isFinal ? 8 : 5);
      var xLo = Math.min(sx, nx), xHi = Math.max(sx, nx) + 64;
      if (isFinal) {
        /* 公式記入例：最終得点と選手番号の下に太い横線を2本引く */
        drawLine(ctx, xLo, top + 43, xHi, top + 43, COL_BLACK, 8);
        drawLine(ctx, xLo, top + 53, xHi, top + 53, COL_BLACK, 8);
      } else {
        drawLine(ctx, xLo, top + 52, xHi, top + 52, col, 6);
      }
    }
  });

  /* ---------- 締めの線（試合終了時のみ。公式記入例の conventions） ---------- */
  if (game.finished) {
    TEAM_KEYS.forEach(function (tt) {
      var team = teams[tt];
      var rosterSize = team.players.length;
      /* 登録済み選手数 = 名前か背番号のある最後の行 + 1（データ上は15枠ある） */
      var nReg = lastRegisteredCount(team.players);
      var pfoulsC = foulsByWho(tt);
      /* 1. 名簿の締め（実物シートの形）: 未登録行の先頭行の中央に
         横線（ライセンス欄〜出場時限欄）を引き、その横線の途中
         （ファウル欄の左端）から斜線を最下行の右端まで引いて、
         後から選手を追記できないようにする（一般用と同じ形） */
      if (nReg < rosterSize) {
        var yReg = rowTop0[tt] + nReg * 59;
        drawLine(ctx, 119, yReg + 29, foulX[0], yReg + 29, COL_BLACK, 5);
        if (nReg + 1 < rosterSize) {
          drawLine(ctx, foulX[0], yReg + 29, 1256, rowTop0[tt] + rosterSize * 59 - 4, COL_BLACK, 5);
        }
      }
      /* 登録の合間にある空行（名前・ライセンス・背番号がすべて空）も、
         その行全体に斜線を引いて追記できないようにする */
      team.players.forEach(function (p, idx) {
        if (idx >= nReg) return;
        if (trimStr(p.name) || trimStr(p.license) || trimStr(p.no)) return;
        var topE = rowTop0[tt] + idx * 59;
        drawLine(ctx, 123, topE + 4, 1256, topE + 55, COL_BLACK, 5);
      });
      /* 未出場ブロックの範囲を先に求める（項目2と8で使う）:
         登録済みで出場記録が1つもない選手が、表の下端に続く範囲 */
      var partBlk = S.participation[tt] || {};
      var bBlk = nReg - 1;
      while (bBlk >= 0) {
        var ppBlk = partBlk[bBlk];
        if (ppBlk && REGULATION_KEYS.some(function (qq) { return !!ppBlk[qq]; })) break;
        bBlk--;
      }
      var blkStart = (nReg - 1 - bBlk >= 2) ? bBlk + 1 : -1;
      /* 2. 選手ファウル欄: 記録済みファウルの次のセルから右端まで横線。
         未出場ブロック（2人以上）の選手は斜線（項目8）だけにして、
         横線と斜線が交差しないようにする（実物の締め方、2026-11-26の写真で確認） */
      for (var ii = 0; ii < nReg; ii++) {
        if (blkStart >= 0 && ii >= blkStart) continue;
        var cntF = Math.min((pfoulsC[ii] || []).length, 5);
        if (cntF < 5) {
          var cyF = rowTop0[tt] + ii * 59 + 29;
          drawLine(ctx, foulX[cntF] + 4, cyF, 1256, cyF, COL_BLACK, 5);
        }
      }
      /* 8. 未出場の選手の斜線: 登録済みで出場記録が1つもない選手が表の下端に
         2人以上続く場合、その範囲のファウル欄に斜線1本（実物の締め方）。
         斜線はファウル欄の左端（x=975）から引く。1人だけの場合は引かない
         （項目2の横線のみ） */
      if (blkStart >= 0) {
        var y0Blk = rowTop0[tt] + blkStart * 59;
        var y1Blk = rowTop0[tt] + nReg * 59;
        drawLine(ctx, foulX[0], y0Blk + 2, 1260, y1Blk - 2, COL_BLACK, 5);
      }
      /* 出場時限欄は、出場しなかったクォーター（未出場選手を含む）も
         空欄のままにする（実物シートの記入どおり。横線・斜線は引かない） */
      /* 4. コーチ・Aコーチ行のファウル欄: 記録済みファウルの次のセルから右端まで横線（選手と同じ） */
      [[coachTop[tt], 'coach'], [acoachTop[tt], 'acoach']].forEach(function (ctC) {
        var cntC = Math.min((pfoulsC[ctC[1]] || []).length, 5);
        if (cntC < 5) {
          drawLine(ctx, foulX[cntC] + 4, ctC[0] + 29, 1256, ctC[0] + 29, COL_BLACK, 5);
        }
      });
      /* 5. タイムアウト: 使わなかった枠に横線2本（そのQの色） */
      var tosC = S.timeouts[tt] || {};
      var usedTo = {};
      Object.keys(tosC).forEach(function (qq0) {
        if ((tosC[qq0] || []).length) usedTo[qKey(qq0)] = true;
      });
      ['1', '2', '3', '4', '5'].forEach(function (qq, qi) {
        if (usedTo[qq]) return;
        var cxT = toCols[qi];
        var cyT = headCY[tt] + 38;
        var colT = qColorCanvas(qq);
        drawLine(ctx, cxT - 22, cyT - 9, cxT + 22, cyT - 9, colT, 4);
        drawLine(ctx, cxT - 22, cyT + 9, cxT + 22, cyT + 9, colT, 4);
      });
      /* OT2まで進んで使わなかった場合は、余白の OT2 枠にも同じ横線2本 */
      if (reachedQ >= 6 && !usedTo['6']) {
        var cyT2 = headCY[tt] + 38;
        drawLine(ctx, 1334 - 22, cyT2 - 9, 1334 + 22, cyT2 - 9, COL_BLUE, 4);
        drawLine(ctx, 1334 - 22, cyT2 + 9, 1334 + 22, cyT2 + 9, COL_BLUE, 4);
      }
      /* 6. チームファウル: 使わなかった数字の枠に縦線2本（そのQの色。
         コーチ・ベンチのテクニカルとマンツーマンペナルティはチームファウルに数えない） */
      var tfCounts = teamFoulCounts(tt);
      ['1', '2', '3', '4'].forEach(function (qq) {
        var box = tfBoxes[tt][qq];
        /* Q4 の枠は延長分まで数えた合計で締める（×印と同じ数え方） */
        var usedN = Math.min(qq === '4' ? teamFoulCountFrom(tfCounts, 'OT2') : (tfCounts[qq] || 0), 4);
        for (var k3 = usedN; k3 < 4; k3++) {
          var topF = box[1] + k3 * 59;
          var colF = qColorCanvas(qq);
          drawLine(ctx, box[0] - 8, topF + 8, box[0] - 8, topF + 51, colF, 4);
          drawLine(ctx, box[0] + 8, topF + 8, box[0] + 8, topF + 51, colF, 4);
        }
      });
    });
    /* 7. ランニングスコア: 公式記入例（兵庫県U12部会TO委員会資料
       「合計得点を○でかこみ、下に太い2本線をひく。その下の使わなかった
       わくには斜線(＼)をひく」）どおり、未使用数字が始まるグループ
       だけに、そのチームの2セル幅を通って最終得点の直下の左端から
       グループ下端の右端まで太い斜線を引く。それより後のグループは
       空欄のまま（記入例64-54でも81-120の欄は空欄。一般用も同じ） */
    TEAM_KEYS.forEach(function (tt) {
      var tot = Math.min(totals[tt], 120);
      if (tot >= 120) return;
      var gT = Math.floor(tot / 40);
      var startRow = tot % 40;
      var baseT = groupBase[gT];
      var x0T = tt === 'A' ? baseT : baseT + 128;
      var x1T = tt === 'A' ? baseT + 128 : baseT + 256;
      var y0T = 847 + startRow * 59;
      drawLine(ctx, x0T + 2, y0T + 2, x1T - 2, 3205, COL_BLACK, 6);
    });
  }

  /* ---------- ファウルの太線（JBA公式記入例の決まり） ----------
     第2Qの終わりにだけ、使用した枠と未使用の枠の間に濃色（黒）で
     太線を引く（前半のファウルの右端に縦線＋前半の枠の下線）。
     ゲーム終了後に引くのは未使用欄への横線（締めの線の項目2）で、
     太線は引かない。公式記入例の注記「第2Qの終りに、使用した枠と
     未使用の枠の間に濃色（黒/青）で太線を引く／ゲーム終了後未使用の
     欄に横線を引く」と記入例の各行で確認（2026-11-26、河野さんの
     依頼で公式確認。旧実装は試合終了時にも太線を足していて誤り）。
     第3Q以降（または試合終了時）に表示する。 */
  var pastHalf = game.finished || ['3', '4', '5', '6'].indexOf(qKey(S.quarter)) !== -1;
  if (pastHalf) {
    TEAM_KEYS.forEach(function (tt) {
      var team = teams[tt];
      var nRegT = lastRegisteredCount(team.players);
      var pfoulsT = foulsByWho(tt);
      function thickMark(fl, top) {
        if (!fl || !fl.length) return;
        /* 区切りは前半（1・2Q）最後のファウルの右端の1か所だけ */
        var lastHalf = -1;
        fl.forEach(function (f, j) {
          var kk = qKey(f.q);
          if (kk === '1' || kk === '2') lastHalf = j;
        });
        if (lastHalf < 0) return;
        var bx = foulX[lastHalf + 1];
        drawLine(ctx, bx, top + 2, bx, top + 57, COL_BLACK, 8);
        drawLine(ctx, foulX[0], top + 57, bx, top + 57, COL_BLACK, 8);
      }
      for (var iiT = 0; iiT < nRegT; iiT++) {
        thickMark(pfoulsT[iiT], rowTop0[tt] + iiT * 59);
      }
      thickMark(pfoulsT.coach, coachTop[tt]);
      thickMark(pfoulsT.acoach, acoachTop[tt]);
    });
  }

  /* ---------- 勝利チーム・終了時間 ---------- */
  if (game.finished) {
    /* 同点のまま終了を通した場合、勝者はいないので勝利チーム欄は空のままにする */
    var winner = totals.A > totals.B ? teams.A.name : (totals.B > totals.A ? teams.B.name : '');
    if (winner) {
      textL(ctx, 1790, 3291, winner, fitSize(ctx, winner, 42, 600, true), COL_BLACK, true);
    }
  }
  if (game.endTime) {
    textL(ctx, 1790, 3350, game.endTime, 42, COL_BLACK, true);
  }

  ctx.setTransform(1, 0, 0, 1, 0, 0);

  /* タブレット幅では記録タブの横にスコアシートを同時表示する（プレビュー用canvasへ複写）。
     プレビューが見えていないときは複写しない（2481x3509 の全面コピーは重い） */
  if (sheetPreviewVisible()) {
    var pv = byId('sheetPreview');
    if (pv) {
      var pctx = pv.getContext('2d');
      if (pctx) { pctx.setTransform(1, 0, 0, 1, 0, 0); pctx.drawImage(canvas, 0, 0); }
    }
  }
  sheetDirty = false;
}

/* シート描画は 2481x3509 の全面描画で重いため、見えていない間は描かず
   dirty だけ立てて、見えるようになった時点で描く。
   見える条件: シートタブ表示中、またはタブレット幅（820px以上）で記録タブ表示中。
   保存・共有・印刷は drawSheetCanvas() を直接呼ぶので常に最新の絵になる */
var sheetDirty = true;
function sheetPreviewVisible() {
  var rec = byId('tab-record');
  return !!(rec && rec.classList.contains('active') && window.innerWidth >= 820);
}
function sheetVisible() {
  var sh = byId('tab-sheet');
  return !!((sh && sh.classList.contains('active')) || sheetPreviewVisible());
}
function renderSheet() {
  if (!sheetVisible()) { sheetDirty = true; return; }
  drawSheetCanvas();
}
/* 画面幅が変わってシートが見えるようになったら、溜まった分を描く */
window.addEventListener('resize', function () {
  if (sheetDirty && sheetVisible()) drawSheetCanvas();
});

/* ---------- 処理中表示と二度押し防止（共通） ----------
   保存・共有、OCR読み取り、バックアップ、購入・復元、更新確認など、
   数秒かかる操作は、反応が無いと二度押しして処理が重なり失敗する
   ことがあった。押した直後に押したボタンを「⏳ 処理中…」にし、
   同種のボタン全部を無効化する。完了・失敗で元に戻す。
   beginBusyAction(key, 押したボタン, 無効化するボタン一覧) は
   終了用の関数を返し、処理中にもう一度呼ばれたら null を返す */
var busyActions = {};
var pendingSaveDone = null; /* ブリッジ保存の結果通知で呼ぶ終了関数 */
function beginBusyAction(key, btn, buttons) {
  if (busyActions[key]) return null;
  busyActions[key] = true;
  buttons = (buttons || []).filter(function (b) { return !!b; });
  var original = btn ? btn.textContent : '';
  var wasDisabled = buttons.map(function (b) { return b.disabled; });
  buttons.forEach(function (b) { b.disabled = true; });
  if (btn) {
    btn.textContent = '⏳ 処理中…';
    btn.setAttribute('aria-busy', 'true');
  }
  var finished = false;
  /* 安全網：結果通知が万一来なくても、ボタンが無効のまま固まらない。
     保存先選択や購入画面の表示中はそもそも押せないので、60秒で
     戻しても二度押しにはならない（戻った直後に結果通知が来る） */
  var timer = setTimeout(function () { finishBusyAction(); }, 60000);
  function finishBusyAction() {
    if (finished) return;
    finished = true;
    clearTimeout(timer);
    delete busyActions[key];
    if (pendingSaveDone === finishBusyAction) pendingSaveDone = null;
    buttons.forEach(function (b, i) { b.disabled = wasDisabled[i]; });
    if (btn) {
      btn.textContent = original;
      btn.removeAttribute('aria-busy');
    }
  }
  return finishBusyAction;
}
function byIds(ids) {
  return ids.map(function (id) { return document.getElementById(id); });
}
/* シート保存・共有用（ボタンは data-act で拾う） */
function sheetActionButtons() {
  return Array.prototype.slice.call(
    document.querySelectorAll('#tab-sheet button[data-act]'));
}
function beginSheetAction(btn) {
  return beginBusyAction('sheet', btn, sheetActionButtons());
}
/* Android 側（SaveBridge）からの保存結果の通知先。
   成否と失敗理由を残し、処理中表示を終わらせる
   （表示自体は Android 側の Toast が担う） */
window.onSaveResult = function (ok, reason) {
  window.__lastSaveResult = { ok: !!ok, reason: reason || '' };
  var done = pendingSaveDone;
  pendingSaveDone = null;
  if (done) done();
};

/* ---------- ファイル保存の共通処理 ----------
   Android アプリ内では保存ブリッジ（window.AndroidSave.saveFile）に
   base64 で渡し、SAF（ACTION_CREATE_DOCUMENT）で端末へ保存する。
   ブリッジが無い環境（PC ブラウザ等）では Blob + ダウンロードリンク。 */
function androidSaveAvailable() { return bridgeHas(window.AndroidSave, 'saveFile'); }
/* Blob を base64 文字列にする。失敗したら cb(null, 理由) で理由も渡す
   （保存・共有で共通。理由が無いと「保存に失敗しました」だけになり、
   どこで失敗したか分からなくなるため） */
function blobToBase64(blob, cb) {
  if (!blob || !blob.size) { cb(null, '保存するデータが空でした'); return; }
  var reader = new FileReader();
  reader.onload = function () {
    var str = String(reader.result || '');
    var i = str.indexOf(',');
    var b64 = i >= 0 ? str.slice(i + 1) : '';
    if (b64) cb(b64);
    else cb(null, '保存するデータの読み取りに失敗しました');
  };
  reader.onerror = function () { cb(null, '保存するデータの読み取りに失敗しました'); };
  try {
    reader.readAsDataURL(blob);
  } catch (e) {
    cb(null, '保存するデータの読み取りに失敗しました');
  }
}
/* blob をファイルとして保存する（ブリッジ優先、無ければダウンロード）。
   ブリッジへ渡す前の失敗は onError(理由) で知らせる。ブリッジへ渡した後の
   失敗（保存先への書き込み等）は Android 側が理由つきで知らせる */
/* onDone は処理の終了通知（処理中表示を戻すため）。ブリッジ保存では
   保存先選択と書き込みが終わって onSaveResult が来るまで待つ */
function saveBlobAsFile(blob, fileName, mimeType, onError, onDone) {
  var hasDone = !!onDone; /* シート保存だけが結果通知を待つ（バックアップ保存は待たない） */
  onDone = onDone || function () {};
  function fail(reason) {
    if (pendingSaveDone === onDone) pendingSaveDone = null;
    if (onError) onError(reason);
    onDone();
  }
  if (!blob || !blob.size) { fail('保存するデータが空でした'); return; }
  if (androidSaveAvailable()) {
    if (hasDone) pendingSaveDone = onDone;
    blobToBase64(blob, function (b64, reason) {
      if (!b64) { fail(reason || '保存するデータの読み取りに失敗しました'); return; }
      try {
        window.AndroidSave.saveFile(b64, fileName, mimeType);
      } catch (e) {
        fail('保存の画面を開けませんでした');
      }
    });
    return;
  }
  try {
    var url = URL.createObjectURL(blob);
    var a = document.createElement('a');
    a.href = url;
    a.download = fileName;
    document.body.appendChild(a);
    a.click();
    if (a.parentNode) a.parentNode.removeChild(a);
    setTimeout(function () { URL.revokeObjectURL(url); }, 4000);
    onDone();
  } catch (e) {
    fail('ダウンロードを開始できませんでした');
  }
}
/* ファイル名に使えない文字を取り除く */
function sanitizeFileName(name) {
  return String(name).replace(/[\\\/:*?"<>|]/g, '').replace(/[\u0000-\u001f]/g, '').trim();
}
/* シート保存・共有のファイル名（画像・PDF・共有で共通）。
   後で見つけやすいよう「日付_大会名_チームA対チームB_スコアシート_時刻」
   の形にする（例：2026-12-14_サンプル大会_さくら対ひまわり_スコアシート_103015.png）。
   時刻（時分秒）を付けるので、同じ試合を何度保存しても同名で衝突しない。
   日付は試合日、無ければ今日。大会名・チーム名が空の部分は省く。
   長すぎる名前は切り詰め、ファイル名に使えない文字は取り除く */
function sheetFileName(ext) {
  var now = new Date();
  var game = (S && S.game) || {};
  var date = trimStr(game.date) ||
    (now.getFullYear() + '-' + pad2(now.getMonth() + 1) + '-' + pad2(now.getDate()));
  function part(v, maxLen) {
    var t = sanitizeFileName(trimStr(v)).replace(/\s+/g, '');
    return t.length > maxLen ? t.slice(0, maxLen) : t;
  }
  var tournament = part(game.tournament, 30);
  var teamA = part(S && S.teams && S.teams.A && S.teams.A.name, 20);
  var teamB = part(S && S.teams && S.teams.B && S.teams.B.name, 20);
  var vs = (teamA || teamB) ? ((teamA || 'チームA') + '対' + (teamB || 'チームB')) : '';
  var time = pad2(now.getHours()) + pad2(now.getMinutes()) + pad2(now.getSeconds());
  var parts = [date, tournament, vs, 'スコアシート', time].filter(function (x) { return !!x; });
  return sanitizeFileName(parts.join('_')) + '.' + ext;
}

/* ---------- 画像として保存・共有 ----------
   Android アプリ内では保存ブリッジ経由で端末に保存する。
   ブリッジが無い環境では canvas.toBlob → ダウンロードリンク方式。
   PNG の作成に失敗したら、理由を表示して何もしない
   （以前は印刷へフォールバックしていたが、印刷ボタン撤去後の
   画面では突然印刷が始まる形になるため、理由表示に統一した） */
function withSheetPngBlob(cb, onFail) {
  onFail = onFail || function () {};
  drawSheetCanvas();
  var canvas = byId('sheetCanvas');
  if (!canvas) { alert('画像の作成に失敗しました（シートが表示されていません）。'); onFail(); return; }
  function fromDataUrl() {
    try {
      var url = canvas.toDataURL('image/png');
      var b64 = url.slice(url.indexOf(',') + 1);
      var bin = atob(b64);
      var bytes = new Uint8Array(bin.length);
      for (var i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      if (!bytes.length) throw new Error('empty');
      cb(new Blob([bytes], { type: 'image/png' }));
    } catch (e) {
      alert('画像の作成に失敗しました（シート画像を取り出せませんでした）。');
      onFail();
    }
  }
  if (typeof canvas.toBlob === 'function') {
    try {
      canvas.toBlob(function (blob) {
        if (blob && blob.size) cb(blob);
        else fromDataUrl();
      }, 'image/png');
    } catch (e) {
      fromDataUrl();
    }
  } else {
    fromDataUrl();
  }
}
function saveSheetImage(done) {
  done = done || function () {};
  withSheetPngBlob(function (blob) {
    saveBlobAsFile(blob, sheetFileName('png'), 'image/png', function (reason) {
      alert('画像の保存に失敗しました（' + (reason || '理由不明') + '）。');
    }, done);
  }, done);
}

/* ---------- PDFで保存 ----------
   シート canvas の JPEG を、外部ライブラリなしの最小構成 PDF
   （A4 1ページ、画像を全面配置）に包んで保存する。 */
function sheetPdfFileName() { return sheetFileName('pdf'); }

/* JPEG バイト列から A4 1ページの PDF（Uint8Array）を組み立てる */
function buildSheetPdf(jpegBytes, imgW, imgH) {
  var PAGE_W = 595.28, PAGE_H = 841.89;
  var enc = new TextEncoder();
  var parts = [];
  var offsets = [];
  var pos = 0;
  function pushStr(s) { var b = enc.encode(s); parts.push(b); pos += b.length; }
  function pushBytes(b) { parts.push(b); pos += b.length; }
  function beginObj(n) { offsets[n] = pos; pushStr(n + ' 0 obj\n'); }

  pushStr('%PDF-1.4\n');
  beginObj(1);
  pushStr('<< /Type /Catalog /Pages 2 0 R >>\nendobj\n');
  beginObj(2);
  pushStr('<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n');
  beginObj(3);
  pushStr('<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ' + PAGE_W + ' ' + PAGE_H + '] ' +
    '/Resources << /XObject << /Im0 5 0 R >> >> /Contents 4 0 R >>\nendobj\n');
  var content = 'q\n' + PAGE_W + ' 0 0 ' + PAGE_H + ' 0 0 cm\n/Im0 Do\nQ\n';
  beginObj(4);
  pushStr('<< /Length ' + enc.encode(content).length + ' >>\nstream\n');
  pushStr(content);
  pushStr('endstream\nendobj\n');
  beginObj(5);
  pushStr('<< /Type /XObject /Subtype /Image /Width ' + imgW + ' /Height ' + imgH +
    ' /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ' +
    jpegBytes.length + ' >>\nstream\n');
  pushBytes(jpegBytes);
  pushStr('\nendstream\nendobj\n');
  var xrefPos = pos;
  var size = 6;
  var xref = 'xref\n0 ' + size + '\n0000000000 65535 f \n';
  for (var i = 1; i < size; i++) {
    var off = String(offsets[i]);
    while (off.length < 10) off = '0' + off;
    xref += off + ' 00000 n \n';
  }
  pushStr(xref);
  pushStr('trailer\n<< /Size ' + size + ' /Root 1 0 R >>\nstartxref\n' + xrefPos + '\n%%EOF\n');
  var total = 0, j;
  for (j = 0; j < parts.length; j++) total += parts[j].length;
  var out = new Uint8Array(total);
  var p = 0;
  for (j = 0; j < parts.length; j++) { out.set(parts[j], p); p += parts[j].length; }
  return out;
}

/* シート canvas の JPEG バイト列を取り出して cb(bytes) に渡す共通処理
   （PDF保存とPDF共有で共用）。取得できなければ cb(null)。
   toBlob → arrayBuffer / FileReader の順に試し、だめなら toDataURL 経由。 */
function sheetJpegBytes(canvas, cb) {
  function fallbackDataUrl() {
    try {
      var url = canvas.toDataURL('image/jpeg', 0.92);
      var b64 = url.slice(url.indexOf(',') + 1);
      var bin = atob(b64);
      var bytes = new Uint8Array(bin.length);
      for (var i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      cb(bytes);
    } catch (e) {
      cb(null);
    }
  }
  if (typeof canvas.toBlob === 'function') {
    canvas.toBlob(function (blob) {
      if (!blob) { fallbackDataUrl(); return; }
      if (typeof blob.arrayBuffer === 'function') {
        blob.arrayBuffer().then(function (buf) {
          cb(new Uint8Array(buf));
        }, fallbackDataUrl);
      } else {
        var r = new FileReader();
        r.onload = function () { cb(new Uint8Array(r.result)); };
        r.onerror = fallbackDataUrl;
        r.readAsArrayBuffer(blob);
      }
    }, 'image/jpeg', 0.92);
  } else {
    fallbackDataUrl();
  }
}

/* シートの PDF（Blob）とファイル名を用意して cb(blob, fileName) に渡す共通処理
   （PDF保存とPDF共有で共用）。作成できなければ知らせて何もしない */
function withSheetPdfBlob(cb, onFail) {
  onFail = onFail || function () {};
  drawSheetCanvas();
  var canvas = byId('sheetCanvas');
  if (!canvas) { alert('PDFの作成に失敗しました（シートが表示されていません）。'); onFail(); return; }
  var fileName = sheetPdfFileName();
  sheetJpegBytes(canvas, function (bytes) {
    if (!bytes) { alert('PDFの作成に失敗しました。'); onFail(); return; }
    var pdf = buildSheetPdf(bytes, canvas.width, canvas.height);
    cb(new Blob([pdf], { type: 'application/pdf' }), fileName);
  });
}
function saveSheetPdf(done) {
  done = done || function () {};
  withSheetPdfBlob(function (blob, fileName) {
    saveBlobAsFile(blob, fileName, 'application/pdf', function (reason) {
      alert('PDFの保存に失敗しました（' + (reason || '理由不明') + '）。');
    }, done);
  }, done);
}
/* 保存・共有ボタンの配線は、共有セクション末尾の委譲ハンドラに一本化
   （data-act で振り分ける） */

/* ---------- シートの共有 ----------
   保存ではなく、LINE などのアプリへ直接送る。Android アプリ内では
   AndroidShare ブリッジ（ACTION_SEND）を使い、ブラウザでは
   Web Share API が使えるときだけ使う。 */
function androidShareAvailable() { return bridgeHas(window.AndroidShare, 'shareFile'); }
/* onDone は処理の終了通知。共有は共有先を選ぶ画面が開いた時点で
   終わりとする（その先の送信結果はアプリでは分からないため） */
function shareBlobAsFile(blob, fileName, mimeType, onDone) {
  onDone = onDone || function () {};
  if (!blob || !blob.size) { alert('共有の準備に失敗しました（共有するデータが空でした）。'); onDone(); return; }
  if (androidShareAvailable()) {
    blobToBase64(blob, function (b64, reason) {
      if (!b64) {
        alert('共有の準備に失敗しました（' + (reason || '理由不明') + '）。');
        onDone();
        return;
      }
      try {
        window.AndroidShare.shareFile(b64, fileName, mimeType);
      } catch (e) {
        alert('共有の画面を開けませんでした。');
      }
      onDone();
    });
    return;
  }
  if (navigator.share && typeof File === 'function') {
    var f = new File([blob], fileName, { type: mimeType });
    if (navigator.canShare && navigator.canShare({ files: [f] })) {
      navigator.share({ files: [f] }).then(onDone, onDone);
      return;
    }
  }
  alert('この環境では共有できません。保存してから送ってください。');
  onDone();
}
function shareSheetPdf(done) {
  done = done || function () {};
  withSheetPdfBlob(function (blob, fileName) {
    shareBlobAsFile(blob, fileName, 'application/pdf', done);
  }, done);
}
function shareSheetImage(done) {
  done = done || function () {};
  withSheetPngBlob(function (blob) {
    shareBlobAsFile(blob, sheetFileName('png'), 'image/png', done);
  }, done);
}
/* 保存・共有ボタン（シート下部）を data-act で振り分ける */
onId('tab-sheet', 'click', function (e) {
  var b = e.target.closest('button[data-act]');
  if (!b) return;
  var finish = beginSheetAction(b);
  if (!finish) return; /* 処理中の二度押しは無視する */
  var act = b.dataset.act;
  try {
    if (act === 'saveImage') saveSheetImage(finish);
    else if (act === 'shareImage') shareSheetImage(finish);
    else if (act === 'savePdf') saveSheetPdf(finish);
    else if (act === 'sharePdf') shareSheetPdf(finish);
    else finish();
  } catch (err) {
    finish();
    throw err;
  }
});

/* スコアシートプレビューの拡大・縮小（スマホでは全体表示だと文字が読めないため。
   表示だけの拡大で、保存される画像・PDFには影響しない）
   「全体を表示」は、シート全体が枠（.sheet-scroll）の中に一度に収まる大きさにする */
var sheetZoom = 1;
var sheetFit = false;
function applySheetZoom() {
  var c = byId('sheetCanvas');
  var l = byId('zoomLabel');
  if (sheetFit) {
    var sc = c ? c.parentElement : null;
    if (c && sc) {
      /* 枠の内側（パディング20pxを除く）に、縦横ともはみ出さない大きさにする。
         細長い枠では横幅が、横広い枠では高さが上限になる */
      var availW = Math.max(100, sc.clientWidth - 20);
      var availH = Math.max(100, sc.clientHeight - 20);
      var w = Math.min(availW, availH * (c.width / c.height));
      c.style.width = Math.floor(w) + 'px';
      c.style.height = 'auto';
      c.style.margin = '0 auto';
    }
    if (l) l.textContent = '全体';
    return;
  }
  if (c) {
    c.style.height = '';
    c.style.margin = '';
    c.style.width = (sheetZoom * 100) + '%';
  }
  if (l) l.textContent = Math.round(sheetZoom * 100) + '%';
}
onId('btnZoomIn', 'click', function () {
  if (sheetFit) { sheetFit = false; sheetZoom = 1; }
  sheetZoom = Math.min(3, sheetZoom + 0.5); applySheetZoom();
});
onId('btnZoomOut', 'click', function () {
  if (sheetFit) { sheetFit = false; sheetZoom = 1; }
  sheetZoom = Math.max(1, sheetZoom - 0.5); applySheetZoom();
});
onId('btnZoomFit', 'click', function () {
  sheetFit = true; applySheetZoom();
});
window.addEventListener('resize', function () { if (sheetFit) applySheetZoom(); });
onId('btnUndo', 'click', undo);
/* ---------- れんしゅうモード ----------
   本番データ（STORE_KEY）とは別の保存先を使い、架空のサンプル試合で
   自由に練習できる。子どもや初めてのTOが本番前に触るためのモード。 */
/* 練習モードの見本選手（架空）。各チーム15人分の名前を用意し、
   実際に登録するのは14人か15人（ランダム）にする */
var PRACTICE_POOL = {
  A: [['4', '佐藤さくら', '101'], ['5', '鈴木あおい', '102'], ['6', '高橋ゆい', '103'],
      ['7', '田中りん', '104'], ['8', '伊藤めい', '105'], ['9', '渡辺ほのか', '106'],
      ['10', '山本ことね', '107'], ['11', '中村すず', '108'], ['12', '小林はな', '109'],
      ['13', '加藤ゆず', '110'], ['14', '斉藤ゆら', '111'], ['15', '近藤あんな', '112'],
      ['16', '坂本りお', '113'], ['17', '藤田ももか', '114'], ['18', '西村ひより', '115']],
  B: [['4', '山田みく', '201'], ['5', '佐々木れな', '202'], ['6', '井上かえで', '203'],
      ['7', '山口つむぎ', '204'], ['8', '松本しおり', '205'], ['9', '木村のぞみ', '206'],
      ['10', '林あかり', '207'], ['11', '清水まお', '208'], ['12', '森ことり', '209'],
      ['13', '石川るな', '210'], ['14', '村田さや', '211'], ['15', '大野ちひろ', '212'],
      ['16', '岡田りんか', '213'], ['17', '長谷川ゆめ', '214'], ['18', '吉田あんず', '215']]
};
function practicePlayers(t) {
  var n = 14 + Math.floor(Math.random() * 2); /* 14人か15人 */
  var pool = PRACTICE_POOL[t];
  var players = [];
  for (var i = 0; i < 15; i++) {
    if (i < n) players.push({ no: pool[i][0], name: pool[i][1], license: pool[i][2] });
    else players.push({ no: '', name: '', license: '' });
  }
  return players;
}
/* 見本試合（練習モード／初回案内のサンプル）の共通の器。
   日付は今日を入れる。名前・会場などはすべて架空 */
function seedState(game, teamA, teamB) {
  var s = {
    game: game,
    teams: { A: teamA, B: teamB },
    quarter: '1', events: [], fouls: [], participation: { A: {}, B: {} },
    timeouts: { A: {}, B: {} }, toSeq: { A: {}, B: {} }, seqNext: 1, history: []
  };
  var d = new Date();
  s.game.date = d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate());
  return s;
}
function practiceSeed() {
  return seedState(
    { tournament: '練習カップ', date: '', time: '10:00', venue: 'みどり小学校', gameNo: '1', endTime: '', crewChief: '高橋 健', umpire: '田中 修', scorer: '伊藤 葵', timer: '渡辺 拓也', aScorer: '山本 凛', shotClock: '中村 大輔', use3pt: false, finished: false, qLen: 6 },
    { name: 'さくらミニバス', color: '白', coach: { name: '佐々木 健', license: '047' }, acoach: { name: '中村 翔', license: '059' }, players: practicePlayers('A') },
    { name: 'ひまわりミニバス', color: '青', coach: { name: '高田 修', license: '078' }, acoach: { name: '青木 翔', license: '082' }, players: practicePlayers('B') }
  );
}
/* 初回案内のサンプル試合（さくら対ひまわり、各6人・Q1先発5人入り）。
   練習モードの保存先に置くので、本番データとは混ざらない。
   役員欄（クルーチーフ／アンパイア／スコアラー／タイマー／
   A・スコアラー／ショットクロックオペレーター）は全部、架空の見本を入れる */
var SAMPLE_PLAYERS = {
  A: ['あかり', 'はな', 'ゆきの', 'あおい', 'ひなた', 'つむぎ'],
  B: ['ももか', 'りん', 'さつき', 'かえで', 'すみれ', 'あんず']
};
function samplePlayers(t) {
  var players = SAMPLE_PLAYERS[t].map(function (name, i) {
    return { no: String(4 + i), name: name, license: '' };
  });
  while (players.length < 15) players.push(emptyPlayer());
  return players;
}
function sampleSeed() {
  var s = seedState(
    { tournament: 'サンプル大会', date: '', time: '10:00', venue: 'みどり小学校体育館', gameNo: '1', endTime: '', crewChief: '高橋 健', umpire: '田中 修', scorer: '伊藤 葵', timer: '渡辺 拓也', aScorer: '山本 凛', shotClock: '中村 大輔', use3pt: false, finished: false, qLen: 6 },
    { name: 'さくら', color: '白', coach: { name: '佐々木 健', license: '047' }, acoach: { name: '中村 翔', license: '059' }, players: samplePlayers('A') },
    { name: 'ひまわり', color: '青', coach: { name: '高田 修', license: '078' }, acoach: { name: '青木 翔', license: '082' }, players: samplePlayers('B') }
  );
  TEAM_KEYS.forEach(function (t) {
    for (var i = 0; i < 5; i++) s.participation[t][i] = { '1': 's', on: { '1': true } };
  });
  return s;
}
/* 保存済みの練習データが旧見本（各チーム10人）のままかどうか */
function isOldPracticeSeed(st) {
  if (!st || !st.teams) return false;
  return TEAM_KEYS.every(function (t) {
    var ps = (st.teams[t] && st.teams[t].players) || [];
    for (var i = 0; i < 10; i++) {
      if (!ps[i] || ps[i].name !== PRACTICE_POOL[t][i][1]) return false;
    }
    return !(ps[10] && ps[10].name);
  });
}
function refreshAll() {
  bindInfo(); renderRoster(); renderRecord(); renderSheet(); renderFix(); refreshArchiveViews(); updatePracticeUI();
}
function updatePracticeUI() {
  var p = isPractice();
  var banner = byId('practiceBanner');
  /* 案内中はガイドバナーの「サンプル試合」チップで分かるので緑帯は出さない（二重表示防止） */
  if (banner) banner.style.display = (p && !guideStep) ? 'flex' : 'none';
  var sec = byId('practiceSection');
  if (sec) sec.style.display = p ? 'none' : '';
}
function stateHasPlayers(st) {
  if (!st || !st.teams) return false;
  return TEAM_KEYS.some(function (t) {
    return (st.teams[t].players || []).some(function (p) {
      return ((p.no || '') + '').trim() || ((p.name || '') + '').trim();
    });
  });
}
function enterPractice() {
  writeText(MODE_KEY, 'practice');
  var st = loadFrom(PRACTICE_KEY);
  /* 練習データが空（選手が一人もいない）ときは、見本の選手で入れ直す。
     「新しい試合」で空の状態が保存されてしまっても、入り直せば復活する */
  if (!st || (!stateHasPlayers(st) && !(st.events || []).length)) st = practiceSeed();
  /* 旧見本（各チーム10人）のまま一度も記録されていない練習データは、
     新しい見本（14〜15人）に入れ替える。記録が入っているものは触らない */
  if (st && !(st.events || []).length && !(st.fouls || []).length && isOldPracticeSeed(st)) st = practiceSeed();
  S = st;
  save(); refreshAll();
  /* 練習モードの知らせは緑の帯（practiceBanner）で常時分かるので、
     黄色い音声ステータス欄には残さない（帯の二重表示を避ける） */
  voiceStatus('');
}
function exitPractice() {
  try { localStorage.removeItem(MODE_KEY); } catch (e) {}
  S = loadFrom(STORE_KEY) || defaultState();
  refreshAll();
  voiceStatus('');
}
onId('btnPractice', 'click', enterPractice);
onId('btnExitPractice', 'click', exitPractice);

/* ---------- 初回案内（サンプル試合ガイド） ----------
   初回起動時（保存データが無いとき）だけ、練習モードの保存先に
   サンプル試合（さくら対ひまわり）を作って記録タブで案内を始める。
   5ステップを操作で進め、「閉じる」でいつでも終了できる。
   完了・終了後は自動では二度と出さず、設定から再表示できる。 */
var GUIDE_TITLES = [
  '選手をタップしてみましょう',
  '点数を選んでみましょう',
  'パーソナルファウルを付けてみましょう',
  'タイムアウトを記録してみましょう',
  'シートを見てみましょう'
];
var guideStep = 0; /* 0=案内なし、1〜5=現在のステップ */
function guideDone() {
  try { return localStorage.getItem(GUIDE_DONE_KEY) === '1'; } catch (e) { return false; }
}
function markGuideDone() { writeText(GUIDE_DONE_KEY, '1'); }
function renderGuideBanner() {
  var banner = byId('guideBanner');
  if (!banner) return;
  banner.style.display = guideStep ? '' : 'none';
  if (!guideStep) return;
  byId('guideProgress').textContent = guideStep + ' / 5';
  var title = byId('guideTitle');
  title.textContent = GUIDE_TITLES[guideStep - 1];
  title.classList.toggle('long', GUIDE_TITLES[guideStep - 1].length > 14);
  var bars = byId('guideBars').children;
  for (var i = 0; i < bars.length; i++) {
    bars[i].classList.toggle('on', i < guideStep);
  }
}
/* 次に操作する場所のセレクタ。モーダルが開いている間はその中のボタン、
   選手の選択が外れている間は選手カードに戻す（行き止まりにしない） */
function guideTargetSelector() {
  var player = '[data-act="select"][data-team="A"][data-idx="0"]';
  if (guideStep === 1) return player;
  if (guideStep === 2) {
    return selectedPlayer ? '#recordDock [data-act="score"][data-pts="2"]' : player;
  }
  if (guideStep === 3) {
    if (!byId('foulModal').classList.contains('hidden')) {
      return '#foulTypeBtns button[data-type="P"]';
    }
    return selectedPlayer ? '#recordDock [data-act="foul"]' : player;
  }
  if (guideStep === 4) {
    if (!byId('toModal').classList.contains('hidden')) {
      return '#toMinuteBtns button[data-min="3"]';
    }
    var team = timeoutTaken('A', S.quarter) ? 'B' : 'A';
    return '[data-act="to"][data-team="' + team + '"]';
  }
  if (guideStep === 5) return '#tabs button[data-tab="sheet"]';
  return null;
}
/* 強調枠を付け直す。scroll=true のときは対象が見える位置まで寄せる
   （ドックやモーダルのボタンは常に見えるので寄せない） */
function guideRefresh(scroll) {
  document.querySelectorAll('.guide-highlight').forEach(function (el) {
    el.classList.remove('guide-highlight');
  });
  if (!guideStep) return;
  var sel = guideTargetSelector();
  var el = sel ? document.querySelector(sel) : null;
  if (!el) return;
  el.classList.add('guide-highlight');
  if (scroll && !el.closest('#recordDock') && !el.closest('.modal')) {
    if (guideStep === 5) window.scrollTo(0, 0);
    else el.scrollIntoView({ block: 'center' });
  }
}
function startGuide() {
  writeText(MODE_KEY, 'practice');
  S = sampleSeed();
  selectedPlayer = null;
  guideStep = 1;
  save(); refreshAll(); renderGuideBanner();
  voiceStatus('');
  switchTab('record');
  guideRefresh(true);
}
function endGuide() {
  if (!guideStep) return;
  guideStep = 0;
  markGuideDone();
  renderGuideBanner();
  guideRefresh(false);
  updatePracticeUI();
}
/* そのステップの操作ができたら次へ進む。順番と違う操作は進めないだけ */
function guideAdvance(fromStep) {
  if (guideStep !== fromStep || fromStep >= 5) return;
  guideStep = fromStep + 1;
  /* 両チームともタイムアウト済みなら、シートを見るステップへ飛ばす */
  if (guideStep === 4 && timeoutTaken('A', S.quarter) && timeoutTaken('B', S.quarter)) {
    guideStep = 5;
  }
  renderGuideBanner();
  guideRefresh(true);
}
function guideMarkSheetSeen() {
  if (guideStep === 5) markGuideDone();
}
onId('btnGuideClose', 'click', endGuide);
/* 設定から再表示：サンプル試合を作り直す（練習データがあるときは確認する） */
onId('btnGuideRestart', 'click', function () {
  var st = loadFrom(PRACTICE_KEY);
  var hasPractice = st && (stateHasPlayers(st) || (st.events || []).length || (st.fouls || []).length);
  if (hasPractice && !confirm('初回案内を最初から表示しますか？\nサンプル試合を作り直すため、練習モードの今のデータは消えます。本番のデータには影響しません。')) return;
  startGuide();
});
/* サンプル試合の削除：練習モード側の保存（進行中＋過去）を消す。
   本番のデータには触れない */
onId('btnSampleDelete', 'click', function () {
  if (!confirm('サンプル試合を削除しますか？\n練習モードのデータ（進行中の練習試合と過去の練習試合）が消えます。本番のデータは消えません。')) return;
  endGuide();
  try {
    localStorage.removeItem(PRACTICE_KEY);
    localStorage.removeItem(PRACTICE_ARCHIVE_KEY);
  } catch (e) {}
  if (isPractice()) exitPractice();
  else { refreshArchiveViews(); updatePracticeUI(); }
  alert('サンプル試合を削除しました。');
});
/* 初回起動の判定：試合まわりの保存データが何も無いときだけ案内を出す。
   既にデータがある人（アップデート組）には出さず、表示済みにしておく。
   アプリ内（ブリッジあり）でのみ自動表示し、PCブラウザでは出さない */
function maybeStartFirstGuide() {
  if (guideDone()) return;
  var savedKeys = [STORE_KEY, PRACTICE_KEY, ARCHIVE_KEY, PRACTICE_ARCHIVE_KEY,
    MODE_KEY, ROSTER_LIB_KEY, AUTOBACKUP_KEY];
  var hasSaved = savedKeys.some(function (k) {
    try { return localStorage.getItem(k) != null; } catch (e) { return false; }
  });
  if (hasSaved) { markGuideDone(); return; }
  if (!window.AndroidUpdate) return;
  startGuide();
}

/* ---------- 過去の試合（アーカイブ）／試合一覧 ----------
   「新しい試合」を始めるとき、入力済みの試合を自動でここに残す。
   PDF保存を忘れても記録が消えないようにするため。最大200試合。
   試合情報タブの「過去の試合」と、設定タブから開く「試合一覧」
   （検索・月絞り込み付きの細い行の一覧）は、同じ保存データを
   共通の要約・開く・削除の処理で表示する。
   保存は最大200件。表示は試合情報タブで最新10件まで、
   設定の試合一覧（検索結果を含む）で最新20件まで。 */
var ARCHIVE_MAX = 200;
var ARCHIVE_INFO_DISPLAY_MAX = 10;
var GAME_LIST_DISPLAY_MAX = 20;
function gameHasContent(s) {
  return !!(s.events.length || s.fouls.length || s.teams.A.name || s.teams.B.name || s.game.tournament);
}
function loadArchive() { return readJsonArray(archiveKey()); }
function saveArchive(a) { writeJson(archiveKey(), a.slice(0, ARCHIVE_MAX)); }
function archiveCurrent() {
  if (!gameHasContent(S)) return;
  var a = loadArchive();
  a.unshift({ savedAt: new Date().toISOString(), state: deepCopy(S) });
  saveArchive(a);
}
function scoreOfState(st, t) {
  return (st.events || []).filter(function (ev) { return ev.team === t; })
    .reduce(function (sum, ev) { return sum + ev.pts; }, 0);
}
/* 保存済み試合1件の表示用要約。壊れた・古いデータでも落ちないよう
   欠けた項目は空として扱う（既存データの保持のため）。 */
function archiveSummary(item) {
  var st = (item && item.state) || {};
  var game = st.game || {};
  var teams = st.teams || {};
  var nameA = (teams.A && teams.A.name) || 'チームA';
  var nameB = (teams.B && teams.B.name) || 'チームB';
  var date = game.date || '';
  var month = /^\d{4}-\d{2}/.test(date) ? date.slice(0, 7)
    : String((item && item.savedAt) || '').slice(0, 7);
  if (!/^\d{4}-\d{2}$/.test(month)) month = '';
  return {
    date: date,
    month: month,
    tournament: game.tournament || '（大会名なし）',
    venue: game.venue || '',
    vs: nameA + ' ' + scoreOfState(st, 'A') + ' - ' + scoreOfState(st, 'B') + ' ' + nameB,
    search: [date, game.tournament || '', game.venue || '', nameA, nameB].join(' ').toLowerCase()
  };
}
function archiveButtons(i) {
  return '<div class="archive-btns"><button type="button" data-arch-open="' + i + '">開く</button>' +
    '<button type="button" data-arch-del="' + i + '">削除</button></div>';
}
function archiveEntries(a) {
  return a.map(function (item, i) { return { i: i, s: archiveSummary(item) }; });
}
function renderArchive(a) {
  var root = byId('archiveList');
  if (!root) return;
  if (!Array.isArray(a)) a = loadArchive();
  if (!a.length) {
    root.innerHTML = '<p class="hint">保存された試合はまだありません。「新しい試合」を始めると、入力済みの試合は自動でここに保存されます。</p>';
    return;
  }
  var shown = archiveEntries(a.slice(0, ARCHIVE_INFO_DISPLAY_MAX));
  root.innerHTML = (a.length > shown.length
    ? '<p class="hint">最新' + shown.length + '件を表示しています（全' + a.length + '件保存）。古い試合は設定タブの「試合一覧」で検索できます。</p>'
    : '') + shown.map(function (r) {
    return '<div class="archive-item"><div class="archive-main">' + esc(fmtDateSlash(r.s.date) + ' ' + r.s.tournament) + '<br>' + esc(r.s.vs) + '</div>' +
      archiveButtons(r.i) + '</div>';
  }).join('');
}
/* 設定タブの試合一覧：細い行で並べ、検索語と月で絞り込む。
   行のボタンは絞り込み前の元の位置（index）を持つ。 */
function renderGameList(a) {
  var root = byId('gameList');
  if (!root) return;
  if (!Array.isArray(a)) a = loadArchive();
  var monthSel = byId('gameListMonth');
  var searchEl = byId('gameListSearch');
  var entries = archiveEntries(a);
  var months = [];
  entries.forEach(function (r) {
    if (r.s.month && months.indexOf(r.s.month) < 0) months.push(r.s.month);
  });
  months.sort().reverse();
  var curMonth = monthSel ? monthSel.value : '';
  if (monthSel) {
    monthSel.innerHTML = '<option value="">すべての月</option>' + months.map(function (m) {
      return '<option value="' + m + '">' + m.replace('-', '年') + '月</option>';
    }).join('');
    monthSel.value = months.indexOf(curMonth) >= 0 ? curMonth : '';
  }
  var q = searchEl ? searchEl.value.trim().toLowerCase() : '';
  var rows = entries.filter(function (r) {
    if (monthSel && monthSel.value && r.s.month !== monthSel.value) return false;
    return !q || r.s.search.indexOf(q) >= 0;
  });
  var shown = rows.slice(0, GAME_LIST_DISPLAY_MAX);
  var countEl = byId('gameListCount');
  if (countEl) {
    countEl.textContent = !a.length
      ? '保存された試合はまだありません。「新しい試合」を始めると、入力済みの試合は自動でここに保存されます。'
      : rows.length === a.length
        ? '全' + a.length + '件中 ' + shown.length + '件を表示しています（最大' + ARCHIVE_MAX + '件まで保存）。'
        : '全' + a.length + '件中、条件に合う' + rows.length + '件のうち ' + shown.length + '件を表示しています（最大' + ARCHIVE_MAX + '件まで保存）。';
  }
  if (!rows.length) {
    root.innerHTML = a.length ? '<p class="hint">条件に合う試合がありません。検索語や月を変えてみてください。</p>' : '';
    return;
  }
  root.innerHTML = shown.map(function (r) {
    var s = r.s;
    return '<div class="game-row">' +
      '<div class="game-row-main"><span class="game-row-date">' + esc(fmtDateSlash(s.date) || '日付なし') + '</span>' +
      '<span class="game-row-title">' + esc(s.tournament) + '</span>' +
      '<span class="game-row-vs">' + esc(s.vs) + '</span>' +
      (s.venue ? '<span class="game-row-venue">' + esc(s.venue) + '</span>' : '') + '</div>' +
      archiveButtons(r.i) + '</div>';
  }).join('');
}
/* 過去試合の読み込み（最大200件のJSON解析）は1回だけにして両表示で共有する */
function refreshArchiveViews() { var a = loadArchive(); renderArchive(a); renderGameList(a); }
function openArchivedGame(i, after) {
  var a = loadArchive();
  if (!a[i]) return;
  if (!confirm('この試合を開きますか？\n今入力中の試合は「過去の試合」に自動で保存されます。')) return;
  var target = a[i].state;
  a.splice(i, 1); saveArchive(a);
  endGuide();
  archiveCurrent();
  S = normalizeTimeouts(target);
  save(); refreshAll();
  if (after) after();
  alert('保存した試合を開きました。');
}
function deleteArchivedGame(i, after) {
  var a = loadArchive();
  if (!a[i]) return;
  if (!confirm('この保存済みの試合を削除しますか？')) return;
  a.splice(i, 1); saveArchive(a);
  refreshArchiveViews();
  if (after) after();
}
function archiveListClick(after) {
  return function (e) {
    var openBtn = e.target.closest('[data-arch-open]');
    var delBtn = e.target.closest('[data-arch-del]');
    if (delBtn) deleteArchivedGame(Number(delBtn.dataset.archDel));
    else if (openBtn) openArchivedGame(Number(openBtn.dataset.archOpen), after);
  };
}
onId('archiveList', 'click', archiveListClick(null));
/* 試合一覧の開閉。開くと設定のほかの項目を隠し、「設定に戻る」で戻る。
   一覧から試合を開いたときも設定の表示に戻す。 */
function setGameListOpen(open) {
  var panel = byId('gameListPanel');
  var main = byId('settingsMain');
  if (!panel || !main) return;
  panel.style.display = open ? '' : 'none';
  main.style.display = open ? 'none' : '';
  if (open) renderGameList();
  window.scrollTo(0, 0);
}
onId('btnOpenGameList', 'click', function () { setGameListOpen(true); });
onId('btnCloseGameList', 'click', function () { setGameListOpen(false); });
onId('gameList', 'click',
  archiveListClick(function () { setGameListOpen(false); }));
onId('gameListSearch', 'input', renderGameList);
onId('gameListMonth', 'change', renderGameList);

onId('btnNewGame', 'click', function () {
  if (!confirm('新しい試合を始めますか？\n入力済みの試合は「過去の試合」に自動で保存されます。')) return;
  archiveCurrent();
  endGuide();
  /* 練習モードの「新しい試合」は、空ではなく見本の試合（選手入り）から始める */
  S = isPractice() ? practiceSeed() : defaultState();
  save(); refreshAll();
  alert('新しい試合の入力を始められます。');
});

/* ---------- データのバックアップ ----------
   進行中の試合・過去の試合・れんしゅうモードのデータを、localStorage の
   キーごと1つの JSON ファイルに書き出す。復元は AndroidBackup ブリッジ
   （ファイル選択）または file 入力から受け取り、検証してから書き戻す。 */
var BACKUP_KEYS = [STORE_KEY, PRACTICE_KEY, ARCHIVE_KEY, PRACTICE_ARCHIVE_KEY, MODE_KEY, GUIDE_DONE_KEY];
function backupStamp() {
  var d = new Date();
  return d.getFullYear() + pad2(d.getMonth() + 1) + pad2(d.getDate()) + '-' + pad2(d.getHours()) + pad2(d.getMinutes());
}
function buildBackupPayload() {
  var data = {};
  BACKUP_KEYS.forEach(function (k) {
    try { var v = localStorage.getItem(k); if (v != null) data[k] = v; } catch (e) {}
  });
  return {
    app: 'minibas-scoresheet', kind: 'backup', version: 1,
    exportedAt: new Date().toISOString(), data: data
  };
}
function exportBackup(done) {
  done = done || function () {};
  var payload = buildBackupPayload();
  var blob = new Blob([JSON.stringify(payload)], { type: 'application/json' });
  saveBlobAsFile(blob, 'minibas-scoresheet-backup-' + backupStamp() + '.json', 'application/json', function (reason) {
    alert('バックアップの書き出しに失敗しました（' + (reason || '理由不明') + '）。');
  }, done);
}
function backupSummary(payload) {
  var lines = [];
  try {
    var st = payload.data[STORE_KEY] ? JSON.parse(payload.data[STORE_KEY]) : null;
    if (st && st.teams) {
      lines.push('本番の試合：' + (st.teams.A.name || 'チームA') + ' 対 ' + (st.teams.B.name || 'チームB'));
    }
    var arc = payload.data[ARCHIVE_KEY] ? JSON.parse(payload.data[ARCHIVE_KEY]) : [];
    lines.push('過去の試合：' + (Array.isArray(arc) ? arc.length : 0) + '件');
    var d = new Date(payload.exportedAt);
    if (!isNaN(d.getTime())) lines.push('書き出した日時：' + d.toLocaleString('ja-JP'));
  } catch (e) {}
  return lines.join('\n');
}
function handleBackupText(text) {
  var payload = null;
  try { payload = JSON.parse(text); } catch (e) {}
  if (!payload || payload.app !== 'minibas-scoresheet' || payload.kind !== 'backup' || !payload.data) {
    alert('このファイルは、このアプリのバックアップではないようです。');
    return;
  }
  var msg = 'このバックアップで、今のデータを上書きして戻しますか？\n\n' +
    backupSummary(payload) + '\n\n※今のデータは上書きされます。';
  if (!confirm(msg)) return;
  BACKUP_KEYS.forEach(function (k) {
    try {
      if (typeof payload.data[k] === 'string') localStorage.setItem(k, payload.data[k]);
      else localStorage.removeItem(k);
    } catch (e) {}
  });
  alert('バックアップから戻しました。');
  location.reload();
}
var backupFinish = null; /* バックアップ操作の処理中表示の終了関数 */
function finishBackupBusy() {
  var f = backupFinish; backupFinish = null; if (f) f();
}
function backupButtons() {
  return byIds(['btnBackupExport', 'btnBackupImport', 'btnAutoBackupRestore']);
}
window.onBackupFile = function (text) { finishBackupBusy(); handleBackupText(text); };
window.onBackupError = function (code) {
  finishBackupBusy();
  if (code === 1) return; /* キャンセル時は何もしない */
  alert('バックアップファイルを開けませんでした。');
};
onId('btnBackupExport', 'click', function (e) {
  var finish = beginBusyAction('backup', e.currentTarget, backupButtons());
  if (!finish) return;
  exportBackup(finish);
});
onId('btnBackupImport', 'click', function (e) {
  var finish = beginBusyAction('backup', e.currentTarget, backupButtons());
  if (!finish) return;
  backupFinish = finish;
  if (bridgeHas(window.AndroidBackup, 'pickBackup')) {
    try { window.AndroidBackup.pickBackup(); }
    catch (err) { finishBackupBusy(); alert('バックアップファイルを開けませんでした。'); }
  } else {
    byId('backupFileInput').click();
    /* ファイル選択をキャンセルすると change が来ないので、
       画面に戻ってきたら処理中表示を終わらせる */
    window.addEventListener('focus', function onFocus() {
      window.removeEventListener('focus', onFocus);
      setTimeout(function () {
        if (!byId('backupFileInput').files.length) finishBackupBusy();
      }, 800);
    });
  }
});
onId('backupFileInput', 'change', function (e) {
  var f = e.target.files && e.target.files[0];
  e.target.value = '';
  if (!f) { finishBackupBusy(); return; }
  var reader = new FileReader();
  reader.onload = function () { finishBackupBusy(); handleBackupText(String(reader.result || '')); };
  reader.onerror = function () { finishBackupBusy(); alert('バックアップファイルを開けませんでした。'); };
  reader.readAsText(f);
});

/* ---------- 自動バックアップ ----------
   「試合終了」にチェックした時点で、その時点の全データをアプリ内
   （localStorage）に自動保存する。最大3件。復元はファイルからの
   復元と同じ検証・確認を通す。端末自体の故障には備えられないので、
   ファイルへの書き出しと併用する想定。 */
var AUTOBACKUP_KEY = 'minibas-scoresheet-autobackup-v1';
function loadAutoBackups() { return readJsonArray(AUTOBACKUP_KEY); }
function runAutoBackup() {
  var list = loadAutoBackups();
  list.unshift(buildBackupPayload());
  list = list.slice(0, 3);
  writeJson(AUTOBACKUP_KEY, list);
  renderAutoBackupInfo();
}
function renderAutoBackupInfo() {
  var el = byId('autoBackupInfo');
  var btn = byId('btnAutoBackupRestore');
  if (!el) return;
  var list = loadAutoBackups();
  if (!list.length) {
    el.textContent = '自動バックアップ：まだありません。';
    if (btn) btn.disabled = true;
    return;
  }
  var d = new Date(list[0].exportedAt);
  el.textContent = '自動バックアップ：最新は ' +
    (isNaN(d.getTime()) ? '日時不明' : d.toLocaleString('ja-JP')) +
    '（' + list.length + '件保存）';
  if (btn) btn.disabled = false;
}
onId('btnAutoBackupRestore', 'click', function () {
  var list = loadAutoBackups();
  if (!list.length) return;
  var root = byId('abModalList');
  root.innerHTML = list.map(function (p, i) {
    var d = new Date(p.exportedAt);
    var when = isNaN(d.getTime()) ? '日時不明' : d.toLocaleString('ja-JP');
    var sum = '';
    try {
      var st = p.data[STORE_KEY] ? JSON.parse(p.data[STORE_KEY]) : null;
      if (st && st.teams) sum = (st.teams.A.name || 'チームA') + ' 対 ' + (st.teams.B.name || 'チームB');
    } catch (e) {}
    return '<button type="button" class="pick-item" data-ab="' + i + '">' + esc(when) +
      (sum ? '<span class="pick-sub">' + esc(sum) + '</span>' : '') + '</button>';
  }).join('');
  showEl('abModal');
});
onId('abModalList', 'click', function (e) {
  var b = e.target.closest('button[data-ab]');
  if (!b) return;
  var finish = beginBusyAction('backup', b,
    Array.prototype.slice.call(byId('abModalList').querySelectorAll('button[data-ab]')));
  if (!finish) return;
  var list = loadAutoBackups();
  var p = list[Number(b.dataset.ab)];
  hideEl('abModal');
  if (p) handleBackupText(JSON.stringify(p));
  finish();
});
onId('abModalCancel', 'click', function () {
  hideEl('abModal');
});
renderAutoBackupInfo();

/* ---------- 端末ごとのオン／オフ設定 ----------
   初期値はオン。localStorage に 'on'/'off' で保存し、
   バックアップの対象キーには含めない（背景・テーマ設定と同じ扱い） */
function onOffSetting(key) {
  var setting = {
    enabled: function () {
      try { return localStorage.getItem(key) !== 'off'; } catch (e) { return true; }
    },
    bind: function (checkboxId, onChange) {
      var el = byId(checkboxId);
      if (!el) return;
      el.checked = setting.enabled();
      el.addEventListener('change', function () {
        writeText(key, el.checked ? 'on' : 'off');
        if (onChange) onChange(el.checked);
      });
    }
  };
  return setting;
}

/* ---------- 画面のスリープ防止 ----------
   試合中に画面が消えないようにする設定（初期値はオン）。
   Android では ScreenBridge が FLAG_KEEP_SCREEN_ON を切り替え、
   ブラウザでは Wake Lock API を使う。 */
var screenSetting = onOffSetting('minibas-scoresheet-screen-v1');
var wakeLockObj = null;
function keepScreenOnEnabled() { return screenSetting.enabled(); }
function applyKeepScreenOn() {
  var on = keepScreenOnEnabled();
  if (bridgeHas(window.AndroidScreen, 'setKeepScreenOn')) {
    window.AndroidScreen.setKeepScreenOn(on);
    return;
  }
  if (!on) {
    if (wakeLockObj) { try { wakeLockObj.release(); } catch (e) {} wakeLockObj = null; }
    return;
  }
  if (navigator.wakeLock && typeof navigator.wakeLock.request === 'function') {
    navigator.wakeLock.request('screen').then(function (wl) { wakeLockObj = wl; }).catch(function () {});
  }
}
document.addEventListener('visibilitychange', function () {
  if (document.visibilityState === 'visible' && keepScreenOnEnabled()) applyKeepScreenOn();
});
screenSetting.bind('chkKeepScreenOn', function () { applyKeepScreenOn(); });
applyKeepScreenOn();


/* ---------- 広告を消す買い切り（アプリ内課金） ----------
   購入状態はネイティブ側（AndroidBilling）が Google Play に確認し、
   window.__onAdsRemoved(true/false) で知らせる。購入済みなら全タブで広告を出さない。
   商品が未登録・ブラウザ表示などでは、ボタンを押しても落ちずに案内を出す。 */
function renderRemoveAdsState() {
  var btn = document.getElementById('btnRemoveAds');
  var st = document.getElementById('removeAdsStatus');
  if (btn) {
    btn.disabled = adsRemoved;
    btn.textContent = adsRemoved ? '✓ 広告は非表示になっています' : '🚫 広告を消す（買い切り）';
  }
  if (st && adsRemoved) st.textContent = '購入済みです。広告は表示されません。';
}
var billingFinish = null; /* 購入・復元の処理中表示の終了関数 */
function finishBillingBusy() {
  var f = billingFinish; billingFinish = null; if (f) f();
}
window.__onAdsRemoved = function (removed) {
  finishBillingBusy();
  adsRemoved = !!removed;
  renderRemoveAdsState();
  var active = document.querySelector('#tabs button.active');
  updateBannerVisibility(active ? active.dataset.tab : 'info');
};
window.__onRemoveAdsPrice = function (price) {
  var st = document.getElementById('removeAdsStatus');
  /* 復元・購入の結果表示を価格表示で上書きしない */
  if (st && !adsRemoved && price &&
      (!st.textContent || st.textContent.indexOf('価格：') === 0)) {
    st.textContent = '価格：' + price + '（買い切り・一度だけ）';
  }
};
window.__onBillingMessage = function (msg) {
  var st = document.getElementById('removeAdsStatus');
  if (st && msg) st.textContent = msg;
  finishBillingBusy();
};
function billingButtons() { return byIds(['btnRemoveAds', 'btnRestorePurchase']); }
document.getElementById('btnRemoveAds').addEventListener('click', function (e) {
  var finish = beginBusyAction('billing', e.currentTarget, billingButtons());
  if (!finish) return;
  billingFinish = finish;
  if (window.AndroidBilling && window.AndroidBilling.buyRemoveAds) {
    try { window.AndroidBilling.buyRemoveAds(); return; } catch (err) { /* 下の案内へ */ }
  }
  window.__onBillingMessage('この画面では購入できません。アプリからお試しください。');
});
document.getElementById('btnRestorePurchase').addEventListener('click', function (e) {
  var finish = beginBusyAction('billing', e.currentTarget, billingButtons());
  if (!finish) return;
  billingFinish = finish;
  if (window.AndroidBilling && window.AndroidBilling.restorePurchases) {
    try { window.AndroidBilling.restorePurchases(); return; } catch (err) { /* 下の案内へ */ }
  }
  window.__onBillingMessage('この画面では復元できません。アプリからお試しください。');
});
renderRemoveAdsState();

/* ---------- 音声入力の振動 ----------
   聞き取り開始・記録成功・取り消しの合図に振動させる設定（初期値はオン）。
   端末側で振動を切っている場合など、不要ならオフにできる */
var voiceVibrateSetting = onOffSetting('minibas-scoresheet-voice-vibrate-v1');
voiceVibrateSetting.bind('chkVoiceVibrate');

/* ---------- テーマカラー（設定タブで選択） ----------
   テーマは CSS 変数（--accent など）で切り替える。body の data-theme 属性が
   入口で、柄は #appbar の背景画像だけに付く。設定は localStorage（THEME_KEY）
   に保存し、バックアップの対象キーには含めない（背景設定と同じ扱い）。 */
var THEME_KEY = 'minibas-scoresheet-theme-v1';
var THEME_NAMES = ['asanoha', 'ichimatsu', 'shippou', 'kikkou', 'stripe', 'dot', 'argyle', 'chevron'];
var themeName = '';
try {
  var themeRaw = localStorage.getItem(THEME_KEY);
  if (themeRaw && THEME_NAMES.indexOf(themeRaw) >= 0) themeName = themeRaw;
} catch (e) {}
function applyTheme() {
  if (!document.body) return;
  if (themeName) document.body.setAttribute('data-theme', themeName);
  else document.body.removeAttribute('data-theme');
  var sws = document.querySelectorAll('.theme-swatch');
  for (var i = 0; i < sws.length; i++) {
    var v = sws[i].getAttribute('data-theme');
    var on = (themeName === '' && v === 'default') || v === themeName;
    if (on) sws[i].classList.add('selected'); else sws[i].classList.remove('selected');
  }
}
(function wireThemeSettings() {
  var sw = byId('themeSwatches');
  if (!sw) return;
  sw.addEventListener('click', function (ev) {
    var btn = ev.target && ev.target.closest ? ev.target.closest('.theme-swatch') : null;
    if (!btn) return;
    var v = btn.getAttribute('data-theme');
    themeName = (v && THEME_NAMES.indexOf(v) >= 0) ? v : '';
    try { localStorage.setItem(THEME_KEY, themeName); } catch (e) {}
    applyTheme();
  });
})();
applyTheme();

/* ---------- 背景のカスタマイズ（一番後ろの背景だけ） ----------
   変えるのは body の背景だけ。公式シートの様式・白いカード類には触れない。
   写真は白かぶせ（60〜97%）を重ねるので、文字の読みにくさは出ない設計。
   設定は localStorage（BG_KEY）に保存し、バックアップの対象キーには含めない
   （端末ごとの見た目の設定なので）。 */
var BG_KEY = 'minibas-scoresheet-bg-v1';
var bgSetting = { kind: 'default', color: '', data: '', overlay: 85 };
try {
  var bgRaw = localStorage.getItem(BG_KEY);
  if (bgRaw) {
    var bgParsed = JSON.parse(bgRaw);
    if (bgParsed && (bgParsed.kind === 'color' || bgParsed.kind === 'image')) {
      bgSetting = {
        kind: bgParsed.kind,
        color: bgParsed.color || '',
        data: bgParsed.data || '',
        overlay: Math.min(97, Math.max(60, Number(bgParsed.overlay) || 85))
      };
    }
  }
} catch (e) {}
function saveBgSetting() { writeJson(BG_KEY, bgSetting); }
function applyBg() {
  var b = document.body;
  if (!b) return;
  b.style.backgroundImage = '';
  b.style.backgroundColor = '';
  b.style.backgroundSize = '';
  b.style.backgroundPosition = '';
  b.style.backgroundRepeat = '';
  b.style.backgroundAttachment = '';
  if (bgSetting.kind === 'color' && bgSetting.color) {
    b.style.backgroundColor = bgSetting.color;
  } else if (bgSetting.kind === 'image' && bgSetting.data) {
    var a = bgSetting.overlay / 100;
    b.style.backgroundColor = '#f4f6f8';
    b.style.backgroundImage = 'linear-gradient(rgba(255,255,255,' + a + '), rgba(255,255,255,' + a + ')), url("' + bgSetting.data + '")';
    b.style.backgroundSize = 'cover';
    b.style.backgroundPosition = 'center center';
    b.style.backgroundRepeat = 'no-repeat';
    b.style.backgroundAttachment = 'fixed';
  }
  var swatches = document.querySelectorAll('.bg-swatch');
  for (var i = 0; i < swatches.length; i++) {
    var v = swatches[i].getAttribute('data-bg');
    var on = (bgSetting.kind === 'default' && v === 'default') ||
             (bgSetting.kind === 'color' && v === bgSetting.color);
    if (on) swatches[i].classList.add('selected'); else swatches[i].classList.remove('selected');
  }
  var ov = byId('bgOverlay');
  if (ov) ov.value = bgSetting.overlay;
  var ovv = byId('bgOverlayVal');
  if (ovv) ovv.textContent = bgSetting.overlay + '%';
  var st = byId('bgStatus');
  if (st) {
    st.textContent = '現在の背景：' + (bgSetting.kind === 'image' ? '写真（白かぶせ ' + bgSetting.overlay + '%）'
      : bgSetting.kind === 'color' ? '色（' + bgSetting.color + '）' : 'デフォルト');
  }
}
var bgFinish = null; /* 背景写真選択の処理中表示の終了関数 */
function finishBgBusy() {
  var f = bgFinish; bgFinish = null; if (f) f();
}
window.__bgPicked = function (dataUrl) {
  finishBgBusy();
  if (!dataUrl) return;
  bgSetting = { kind: 'image', color: '', data: dataUrl, overlay: bgSetting.overlay || 85 };
  saveBgSetting();
  applyBg();
};
(function wireBgSettings() {
  var sw = byId('bgSwatches');
  if (sw) {
    sw.addEventListener('click', function (ev) {
      var btn = ev.target && ev.target.closest ? ev.target.closest('.bg-swatch') : null;
      if (!btn) return;
      var v = btn.getAttribute('data-bg');
      if (v === 'default') {
        bgSetting = { kind: 'default', color: '', data: '', overlay: bgSetting.overlay || 85 };
      } else {
        bgSetting = { kind: 'color', color: v, data: '', overlay: bgSetting.overlay || 85 };
      }
      saveBgSetting();
      applyBg();
    });
  }
  var pick = byId('btnBgPick');
  var fileInput = byId('bgFileInput');
  if (pick) {
    pick.addEventListener('click', function (e) {
      var finish = beginBusyAction('bg', e.currentTarget, byIds(['btnBgPick', 'btnBgReset']));
      if (!finish) return;
      bgFinish = finish;
      if (bridgeHas(window.AndroidBg, 'pickImage')) {
        window.AndroidBg.pickImage();
      } else if (fileInput) {
        fileInput.click();
      }
    });
  }
  if (fileInput) {
    fileInput.addEventListener('change', function () {
      var f = fileInput.files && fileInput.files[0];
      fileInput.value = '';
      if (!f) return;
      var url = URL.createObjectURL(f);
      var img = new Image();
      img.onload = function () {
        var maxDim = 1080;
        var scale = Math.min(1, maxDim / Math.max(img.width, img.height));
        var c = document.createElement('canvas');
        c.width = Math.max(1, Math.round(img.width * scale));
        c.height = Math.max(1, Math.round(img.height * scale));
        c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
        URL.revokeObjectURL(url);
        window.__bgPicked(c.toDataURL('image/jpeg', 0.82));
      };
      img.onerror = function () { URL.revokeObjectURL(url); finishBgBusy(); };
      img.src = url;
    });
  }
  var reset = byId('btnBgReset');
  if (reset) {
    reset.addEventListener('click', function () {
      bgSetting = { kind: 'default', color: '', data: '', overlay: 85 };
      saveBgSetting();
      applyBg();
    });
  }
  var ov = byId('bgOverlay');
  if (ov) {
    ov.addEventListener('input', function () {
      bgSetting.overlay = Math.min(97, Math.max(60, Number(ov.value) || 85));
      if (bgSetting.kind === 'image') { saveBgSetting(); applyBg(); }
      else {
        var ovv = byId('bgOverlayVal');
        if (ovv) ovv.textContent = bgSetting.overlay + '%';
        saveBgSetting();
      }
    });
  }
})();
applyBg();

/* ---------- 設定タブ：アプリ情報（バージョン表示と外部リンク） ---------- */
var HELP_URL = 'https://k3286.github.io/minibas-scoresheet/help.html';
var PRIVACY_URL = 'https://k3286.github.io/minibas-scoresheet/privacy-policy.html';
var FEEDBACK_URL = 'https://docs.google.com/forms/d/e/1FAIpQLSdjpb5M2tBvlSvaW4_9JNNCQXbIRAhSEvvzs9u5tfqqeKmGqQ/viewform';
function openExternal(url) {
  if (window.AndroidUpdate && AndroidUpdate.openUrl) { AndroidUpdate.openUrl(url); return; }
  window.open(url, '_blank');
}
(function wireSettingsInfo() {
  var v = byId('settingsVersion');
  if (v) v.textContent = APP_VERSION;
  var links = [['linkHelp', HELP_URL], ['linkPrivacy', PRIVACY_URL], ['linkFeedback', FEEDBACK_URL]];
  links.forEach(function (pair) {
    var el = byId(pair[0]);
    if (el) el.addEventListener('click', function () { openExternal(pair[1]); });
  });
})();

/* ---------- 音声入力（AndroidVoice ブリッジ） ----------
   ネイティブ側（MainActivity の VoiceBridge）が SpeechRecognizer で
   取得したテキストを window.onVoiceResult / window.onVoiceError で受け取る。
   記録タブのボタンはトグル式（タップで聞き取り開始、もう一度タップで
   終了。聞き取り中はひと言ごとに再開して連続入力できる）。各入力欄の
   横のマイクは dictation（タップ1回・ひと言のみ）を行う。 */
var voiceTeam = 'A';        // 音声コマンドの対象チーム
var voiceMode = 'command';  // 'command' | 'dictation'
var voiceFieldEl = null;    // dictation の入力先フィールド
var voiceSessionOn = false; // 記録タブのボタンで聞き取り中かどうか
var voiceListening = false; // 認識セッションが動いているかどうか
var voiceRestartTimer = null; // 聞き取り中の再開タイマー
var voiceSessionBaseCount = 0; // 聞き取り開始時点の記録件数（この聞き取りで何件入ったかの起点）
var voiceLastSessionCount = 0; // 直前に終わった聞き取りで記録できた件数
var voiceSessionEndedAt = 0; // 直前の聞き取りが終わった時刻（終了直後の遅延エラーの判定用）
var voiceSessionFailed = false; // この聞き取りで解釈・記録できなかった発話や認識エラーがあったか
var voiceSessionErrorCode = null; // この聞き取りで最後に起きた認識エラーのコード（終了時の締め表示用）

var voiceToastTimer = null;
function voiceStatus(msg, toastText) {
  var el = byId('voiceStatus');
  if (el) el.textContent = msg || '';
  /* 結果も失敗も大きく一瞬表示する（体育館でも見やすく）。
     小さなステータス欄だけでは、記録できなかったときに気づけない。
     ただし聞き取りセッション中の発話ごとの失敗は、頻繁に出ると
     うるさいため voiceFailStatus 側で抑える（終了時にまとめて知らせる）。
     toastText があればそれを主役としてそのまま出す（記録内容の要約用） */
  if (msg) {
    showVoiceToast(toastText || msg.replace(/^音声:『[^』]*』→ /, ''));
  }
}
function showVoiceToast(text) {
  var t = byId('voiceToast');
  if (!t) return;
  t.textContent = text;
  t.style.display = 'block';
  if (voiceToastTimer) clearTimeout(voiceToastTimer);
  voiceToastTimer = setTimeout(function () { t.style.display = 'none'; }, 2600);
}
/* AndroidVoice ブリッジのメソッドを安全に呼ぶ。無い環境・例外時は false */
function callVoiceBridge(name) {
  if (!bridgeHas(window.AndroidVoice, name)) return false;
  try {
    var args = Array.prototype.slice.call(arguments, 1);
    window.AndroidVoice[name].apply(window.AndroidVoice, args);
    return true;
  } catch (e) {
    return false;
  }
}

function voiceAvailable() { return bridgeHas(window.AndroidVoice, 'startRecognition'); }
function teamLabel(t) {
  var team = S.teams[t];
  return team.color || team.name || ('チーム' + t);
}
function setVoiceTeam(t) {
  voiceTeam = t;
  /* 記録タブは両チーム常時表示なので、音声の対象チームのパネルだけ強調する
     （色指定「白」＝A／「青」＝B でも対象が移り、強調も追随する） */
  TEAM_KEYS.forEach(function (k) {
    var panel = document.querySelector('#recordPanels .panel-' + k.toLowerCase());
    if (panel) panel.classList.toggle('voice-target', k === t);
  });
  var a = byId('voiceTeamA');
  var b = byId('voiceTeamB');
  if (a) a.classList.toggle('active', t === 'A');
  if (b) b.classList.toggle('active', t === 'B');
  var lbl = byId('voiceTeamLabel');
  if (lbl) lbl.textContent = 'チーム' + t + '（' + teamLabel(t) + '）';
}
/* 認識セッションを1回開始する（ブリッジ呼び出しのみ。状態表示は呼び出し側） */
function callStartRecognition() {
  voiceListening = callVoiceBridge('startRecognition');
  return voiceListening;
}

/* 認識を止める。stopRecognition が無い環境では何もしない
   （進行中の発話は捨てられ、認識済みの結果は既に処理されている） */
function callStopRecognition() {
  voiceListening = false;
  callVoiceBridge('stopRecognition');
}

/* 振動フィードバック：アプリ内ではネイティブブリッジを最優先する。
   Android WebView の navigator.vibrate は「true を返すのに実際には
   振動しない」ことがあり、それを優先するとブリッジ側のフォールバックが
   永遠に発動せず実機で振動しなかった（1.79/1.46 の実機報告で判明）。
   ブリッジが無い環境（ブラウザ等）でのみ navigator.vibrate を使う。
   設定タブで「音声入力の振動」がオフのときは一切振動しない */
function voiceVibrate(ms) {
  if (!voiceVibrateSetting.enabled()) return;
  if (callVoiceBridge('vibrate', ms)) return;
  try { if (navigator.vibrate) navigator.vibrate(ms); } catch (e) {}
}

/* 記録が入ったときの振動：短い2連パルスにする。20ms の単発では
   実機で気づけなかった（1.81 の実機報告）ため、開始時の単発（50ms）と
   区別できる形で、確実に気づける強さにした */
function voiceVibrateRecorded() {
  voiceVibrate(40);
  setTimeout(function () { voiceVibrate(40); }, 130);
}

/* 記録件数（得点＋ファウル＋タイムアウト）。音声で記録が1件入ったかの判定に使う */
function voiceRecordCount() {
  var n = (S.events || []).length + (S.fouls || []).length;
  TEAM_KEYS.forEach(function (t) {
    var byQ = (S.timeouts || {})[t] || {};
    Object.keys(byQ).forEach(function (q) { n += (byQ[q] || []).length; });
  });
  return n;
}

function voiceErrorMessage(code) {
  if (code === -1 || code === 9) return 'マイクの使用が許可されていません。端末の設定で許可してください';
  if (code === -2) return '音声認識サービスが利用できません';
  return '音声認識できませんでした';
}

/* dictation 用（入力欄横の小さいマイク）：タップ1回でひと言だけ聞き取る */
function startVoice() {
  if (!voiceAvailable()) {
    voiceStatus('音声入力はこの環境では使えません（Androidアプリで開いてください）');
    return;
  }
  voiceMode = 'dictation';
  voiceStatus('音声入力中…話してください');
  if (!callStartRecognition()) {
    voiceStatus('音声入力を開始できませんでした');
  }
}

/* ---------- 記録タブのトグル式音声入力 ----------
   ボタンをタップすると聞き取りを始め、もう一度タップすると終了する。
   聞き取り中は、ひと言認識するたびに自動で再開するので、続けて
   何件も入れられる（旧・長押し式は実機で「難しい操作」との声があり、
   2026-12-06 にトグル式へ変更した）。 */
var VOICE_RESTART_MS = 150;  // 結果・エラー処理の後に再開するまでの間隔
var voiceBtnLabel = null;    // ボタンの通常時の表示（復元用）

function setVoiceButtonListening(on) {
  var btn = byId('btnVoice');
  if (!btn) return;
  if (voiceBtnLabel === null) voiceBtnLabel = btn.textContent;
  btn.classList.toggle('listening', on);
  if (on) {
    /* 先頭の ● は CSS アニメーションで点滅させる（.rec-dot） */
    btn.innerHTML = '<span class="rec-dot">●</span> 聞き取り中…タップで終了';
  } else {
    btn.textContent = voiceBtnLabel;
  }
}

/* ボタンのタップで開始／終了を切り替える */
function toggleVoiceSession() {
  if (voiceSessionOn) endVoiceSession();
  else startVoiceSession();
}

function startVoiceSession() {
  if (voiceSessionOn) return;
  if (!voiceAvailable()) {
    voiceStatus('音声入力はこの環境では使えません（Androidアプリで開いてください）');
    return;
  }
  voiceSessionOn = true;
  voiceSessionBaseCount = voiceRecordCount();
  voiceSessionFailed = false;
  voiceSessionErrorCode = null;
  voiceMode = 'command';
  voiceFieldEl = null;
  setVoiceButtonListening(true);
  voiceVibrate(50);
  voiceStatus('音声入力中…「4番 2点」のように話してください');
  if (!callStartRecognition()) {
    endVoiceSession();
    voiceStatus('音声入力を開始できませんでした');
  }
}

/* この聞き取り（継続中）で記録できた件数。
   聞き取り中の「取り消し」で開始前の件数を下回ることがあるため 0 未満にしない */
function voiceSessionRecordCount() {
  return Math.max(0, voiceRecordCount() - voiceSessionBaseCount);
}

function endVoiceSession() {
  if (!voiceSessionOn) return;
  voiceSessionOn = false;
  if (voiceRestartTimer) { clearTimeout(voiceRestartTimer); voiceRestartTimer = null; }
  setVoiceButtonListening(false);
  callStopRecognition();
  /* この聞き取りで記録できた件数を覚えておく。終了直後に遅れて届く
     エラー（停止処理に伴うもの）で「認識できなかった」と誤って
     表示しないための判定に使う */
  voiceLastSessionCount = voiceSessionRecordCount();
  voiceSessionEndedAt = Date.now();
  /* 1件以上入った聞き取りは、締めに件数を出す（最後のエラー表示等で
     成功が無かったかのように見せないため） */
  if (voiceLastSessionCount > 0) {
    voiceStatus(voiceLastSessionCount + '件記録しました');
  } else if (voiceSessionFailed) {
    /* 記録ゼロで、解釈できない発話や認識エラーがあった聞き取りは、
       最後に1回だけまとめて知らせる（セッション中は失敗表示を
       出さない代わり。何も話さなかった聞き取りでは出さない） */
    voiceStatus(voiceSessionErrorCode != null
      ? voiceErrorMessage(voiceSessionErrorCode) + '（エラー ' + voiceSessionErrorCode + '）'
      : '音声認識できませんでした');
  }
}

/* 聞き取り中だけ、結果・エラーの後に聞き取りを再開する */
function scheduleVoiceRestart() {
  if (!voiceSessionOn || voiceRestartTimer) return;
  voiceRestartTimer = setTimeout(function () {
    voiceRestartTimer = null;
    if (!voiceSessionOn) return;
    if (!callStartRecognition()) {
      endVoiceSession();
      voiceStatus('音声入力を開始できませんでした');
    }
  }, VOICE_RESTART_MS);
}

/* 全角→半角、漢数字→数字に正規化し、空白と句読点を除く */
var KANJI_DIGITS = { '〇': 0, '零': 0, '一': 1, '二': 2, '三': 3, '四': 4, '五': 5, '六': 6, '七': 7, '八': 8, '九': 9 };
function kanjiNumberToInt(s) {
  if (!/^[〇零一二三四五六七八九十]+$/.test(s)) return null;
  var total = 0, current = 0, seen = false;
  for (var i = 0; i < s.length; i++) {
    var ch = s.charAt(i);
    if (ch === '十') { total += (current === 0 ? 1 : current) * 10; current = 0; seen = true; }
    else if (Object.prototype.hasOwnProperty.call(KANJI_DIGITS, ch)) { current = KANJI_DIGITS[ch]; seen = true; }
  }
  return seen ? total + current : null;
}
function normalizeVoiceText(text) {
  var s = String(text == null ? '' : text);
  s = s.replace(/[０-９Ａ-Ｚａ-ｚ]/g, function (c) {
    return String.fromCharCode(c.charCodeAt(0) - 0xFEE0);
  });
  s = s.replace(/[〇零一二三四五六七八九十]+/g, function (m) {
    var n = kanjiNumberToInt(m);
    return n === null ? m : String(n);
  });
  /* 音声認識が長音を「ウ／イ」で返す場合（ツウ・つう・スリイ等）を
     「ー」表記にそろえる（この正規化は音声コマンド専用） */
  s = s.replace(/(ツ|つ)[ウゥうぅ]/g, '$1ー');
  s = s.replace(/スリ[イィいぃ]/g, 'スリー');
  s = s.replace(/すり[イィいぃ]/g, 'すりー');
  s = s.replace(/[\s、。,,]+/g, '');
  return s;
}

function findPlayerIdxByNo(team, no) {
  var players = S.teams[team].players;
  for (var i = 0; i < players.length; i++) {
    if (players[i].no !== '' && Number(players[i].no) === no) return i;
  }
  return -1;
}

/* 文頭のチーム色（白＝Aチーム、青＝Bチームで固定）を取り出す。
   「白の4番2点」「青 4番 ファウル」「白チーム タイムアウト」のように、
   色のあとに「の」「チーム」「のチーム」が付いてもよい（空白は正規化で除去済み）。
   色が無ければ null、あれば { team, rest }（rest は色を取り除いた残り）を返す */
var VOICE_COLOR_TEAMS = { '白': 'A', 'しろ': 'A', 'シロ': 'A', '青': 'B', 'あお': 'B', 'アオ': 'B' };
function parseVoiceColorPrefix(s) {
  var m = s.match(/^(白|しろ|シロ|青|あお|アオ)(のチーム|チーム|の)?/);
  if (!m) return null;
  return { team: VOICE_COLOR_TEAMS[m[1]], rest: s.slice(m[0].length) };
}
/* 対象チームを切り替えたときのフィードバック（色指定・A/B指定で共通） */
function reportVoiceTeamSwitch(heard, t) {
  voiceStatus(heard + '対象チームをチーム' + t + '（' + teamLabel(t) + '）に切り替えました');
}

/* 記録できたときの表示：解釈した内容の要約（「白4番 2点」の形＝
   色名＋背番号＋内容）をトーストの主役にして大きく出す。聞き取り中に
   画面をちらっと見ただけで、何が記録されたか一目で分かるようにする。
   ステータス欄には聞き取った文＋要約＋「を記録しました」を残す */
function voiceRecordedStatus(heard, summary) {
  voiceStatus(heard + summary + ' を記録しました', summary);
}

/* 取り消しコマンドの言葉（正規化後の文全体がこのどれかと一致したときだけ
   取り消す。「取り消し」を含むだけの別の発話では取り消さない） */
var VOICE_UNDO_WORDS = ['取り消し', 'とりけし', 'トリケシ', '取り消して', 'とりけして',
  'キャンセル', 'きゃんせる'];

/* 取り消しコマンド用：直前の記録を1件だけ元に戻す。
   既存の undo()（「元に戻す」ボタンと同じ）を使う。取り消せたら振動して true */
function voiceUndoLastRecord() {
  if (!(S.history || []).length) return false;
  undo();
  voiceVibrate(40);
  return true;
}

/* 発話が記録に結びつかなかったときの失敗表示。
   聞き取りセッション中は出さない：解釈できない発話や言い間違いのたびに
   大きく表示されると、体育館では頻繁でうるさいという実機の声があった
   （2026-12-06）。セッション中は無言で飛ばして聞き取りを続け、失敗が
   あったことだけ覚えておき、終了時に記録が0件だった場合に限り
   endVoiceSession が最後に1回だけまとめて知らせる。
   セッション外（終了直後に遅れて届いた結果など）では従来どおり表示する。
   取り消しコマンドへの応答やチーム切替の表示は「失敗」ではないので、
   この関数を通さず voiceStatus でそのまま出す */
function voiceFailStatus(msg) {
  if (voiceSessionOn) { voiceSessionFailed = true; return; }
  voiceStatus(msg);
}

/* 音声で得点を記録する共通処理（言い方の分岐ごとに重複していた
   3ポイント可否・選手検索・記録・表示を集約）。
   use3pt が false のときだけ3点を止める（一般用は常時3点あり） */
function recordVoiceScore(heard, no, pts, summary) {
  if (pts === 3 && S.game.use3pt === false) {
    voiceFailStatus(heard + '3ポイントは採用されていません（試合情報タブで有効にしてください）');
    return;
  }
  var idx = findPlayerIdxByNo(voiceTeam, no);
  if (idx < 0) { voiceFailStatus(heard + no + '番の選手が登録されていません'); return; }
  if (addScore(voiceTeam, idx, pts)) voiceRecordedStatus(heard, summary);
  else voiceFailStatus(heard + '記録しませんでした');
}
/* 発話からファウルの種別を決める（フリースロー本数つき） */
function voiceFoulType(s, fft) {
  if (s.indexOf('アンスポ') !== -1) return 'U' + (fft >= 1 && fft <= 2 ? fft : '');
  if (s.indexOf('テクニカル') !== -1) return 'T1';
  if (s.indexOf('ディスクォリファイイング') !== -1) return 'D';
  return 'P' + (fft >= 1 && fft <= 3 ? fft : '');
}
/* 音声でファウルを記録する共通処理 */
function recordVoiceFoul(heard, no, ftype) {
  var idx = findPlayerIdxByNo(voiceTeam, no);
  if (idx < 0) { voiceFailStatus(heard + no + '番の選手が登録されていません'); return; }
  if (addFoul(voiceTeam, idx, ftype)) {
    voiceRecordedStatus(heard, teamLabel(voiceTeam) + no + '番 ファウル（' + ftype + '）');
  } else voiceFailStatus(heard + '記録しませんでした');
}

function handleVoiceCommand(rawText) {
  var heard = '音声:『' + rawText + '』→ ';
  var s = normalizeVoiceText(rawText);
  var m;
  /* 取り消しコマンド：「取り消し」「キャンセル」とだけ言ったら、
     直前の記録を1件取り消す（間違えたときに言い直せるように） */
  if (VOICE_UNDO_WORDS.indexOf(s) !== -1) {
    if (voiceUndoLastRecord()) {
      voiceStatus(heard + '直前の記録を取り消しました', '取り消しました');
    } else {
      voiceStatus(heard + '取り消せる記録がありません');
    }
    return;
  }
  /* チーム色の指定：文頭に色があれば対象チームを切り替えてから、残りを通常どおり解釈する。
     切り替えは voiceTeam に残るので、続く色なしコマンドも同じチームに記録される。
     色だけで終わる発話は、チーム切替として扱う */
  var cp = parseVoiceColorPrefix(s);
  var hadColor = !!cp;
  if (cp) {
    setVoiceTeam(cp.team);
    if (!cp.rest) { reportVoiceTeamSwitch(heard, cp.team); return; }
    s = cp.rest;
    heard += (cp.team === 'A' ? '白' : '青') + '（チーム' + cp.team + '）: ';
  }
  /* チーム切替：「Aチーム」「エーチーム」「チームB」など */
  m = s.match(/([ABエービー])チーム/) || s.match(/チーム([ABエービー])/);
  if (m) {
    var nt = (m[1] === 'A' || m[1] === 'エー') ? 'A' : 'B';
    setVoiceTeam(nt);
    reportVoiceTeamSwitch(heard, nt);
    return;
  }
  /* タイムアウト：経過分つき（「タイムアウト 4分」）ならそのまま記録し、
     分が無ければ経過分ピッカーを開く（各Qに1回まで） */
  if (s.indexOf('タイムアウト') !== -1) {
    if (timeoutTaken(voiceTeam, S.quarter)) {
      voiceFailStatus(heard + 'チーム' + voiceTeam + 'は、このクォーターのタイムアウトをすでに取っています');
      return;
    }
    var mt = s.match(/(\d+)\s*分/);
    if (mt) {
      var mn = Number(mt[1]);
      /* 経過分の上限は quarterLen() と同じ規則（通常Q=qLen、延長OT・OT2は3）。
         音声解釈は単体テストで切り出されるため、この場で完結する形にしておく */
      var qLenV = Number(S.game && S.game.qLen);
      if ([5, 6, 8, 10].indexOf(qLenV) === -1) qLenV = 6;
      var maxVoiceMin = (S.quarter === 'OT' || S.quarter === 'OT2') ? 3 : qLenV;
      if (mn > maxVoiceMin) {
        voiceFailStatus(heard + '経過' + mn + '分は上限（' + maxVoiceMin + '分）を超えるため、タイムアウトを記録しませんでした');
        return;
      }
      if (addTimeout(voiceTeam, mn)) {
        voiceRecordedStatus(heard, teamLabel(voiceTeam) + ' タイムアウト（経過' + mn + '分）');
      } else {
        voiceFailStatus(heard + '記録しませんでした');
      }
    } else {
      openToModal(voiceTeam, true);
      voiceStatus(heard + 'チーム' + voiceTeam + 'のタイムアウトです。経過分を選んでください');
    }
    return;
  }
  /* ファウル：種別とフリースロー本数も声で指定できる
     「7番 ファウル」→P、「7番 ファウル 2本」→P2、
     「7番 アンスポ 2本」→U2、「7番 テクニカル」→T1、
     「7番 ディスクォリファイイング」→D */
  m = s.match(/(\d+)番/);
  if (m && /(ファウル|ファール|アンスポ|テクニカル|ディスクォリファイイング)/.test(s)) {
    var ftn = s.match(/(\d+)本/);
    recordVoiceFoul(heard, Number(m[1]), voiceFoulType(s, ftn ? Number(ftn[1]) : 0));
    return;
  }
  /* フリースロー（1点） */
  m = s.match(/(\d+)番.*フリースロー/);
  if (m) {
    recordVoiceScore(heard, Number(m[1]), 1,
      teamLabel(voiceTeam) + m[1] + '番 フリースロー 1点');
    return;
  }
  /* 得点（カタカナ・ひらがなの言い方）：「4番 スリー」→3点、「4番 ツー」→2点。
     音声認識がひらがなで返す場合（すりー／つー）も同じに扱う */
  m = s.match(/(\d+)番.*(スリー|すりー|ツー|つー)/);
  if (m) {
    var kpts = (m[2] === 'スリー' || m[2] === 'すりー') ? 3 : 2;
    recordVoiceScore(heard, Number(m[1]), kpts,
      teamLabel(voiceTeam) + m[1] + '番 ' + kpts + '点');
    return;
  }
  /* 得点：「4番 2点」「4番 2ポイント」 */
  m = s.match(/(\d+)番[^\d]*(\d+)(点|ポイント|ポインツ)/);
  if (m) {
    var pts = Number(m[2]);
    if (pts < 1 || pts > 3) { voiceFailStatus(heard + '解釈できませんでした'); return; }
    recordVoiceScore(heard, Number(m[1]), pts,
      teamLabel(voiceTeam) + m[1] + '番 ' + pts + '点');
    return;
  }
  /* 得点（数字だけの言い方）：「4番2」→2点、「4番1」→1点。
     音声認識が「ツー」を数字の「2」に変換して返すことがあり、その場合は
     「点」が付かない。番号＋数字だけの発話に限って得点として受け付ける
     （「ファウル」等の語がある発話は上の分岐が先に処理する） */
  m = s.match(/^(\d+)番(\d+)(ポイント|ポインツ)?$/);
  if (m) {
    var bpts = Number(m[2]);
    if (bpts < 1 || bpts > 3) { voiceFailStatus(heard + '解釈できませんでした'); return; }
    recordVoiceScore(heard, Number(m[1]), bpts,
      teamLabel(voiceTeam) + m[1] + '番 ' + bpts + '点');
    return;
  }
  /* 色つきで「番」を省略した言い方：「白4、2点」「白4 2点」「白42点」
     （区切りは正規化で除去済みなので、残りは数字列＋「点」になる）。
     点数は1〜3点のみ有効なので、「点」の直前の1桁が点数、その前が
     背番号と解釈する（「白123点」→12番3点）。点数が4以上になる形
     （「白4点」「白44点」）や背番号が取れない形は記録しない。
     色なしの発話では誤認を避けるため受け付けない */
  if (hadColor) {
    m = s.match(/^(\d+)(点|ポイント|ポインツ)$/);
    if (m) {
      var digits = m[1];
      var cpts = Number(digits.charAt(digits.length - 1));
      if (digits.length < 2 || cpts < 1 || cpts > 3) {
        voiceFailStatus(heard + '解釈できませんでした');
        return;
      }
      var cno = Number(digits.slice(0, -1));
      recordVoiceScore(heard, cno, cpts,
        teamLabel(voiceTeam) + cno + '番 ' + cpts + '点');
      return;
    }
    /* 色つき・番省略のファウル／フリースロー／スリー・ツー：
       「白4ファウル」「白4ファウル2本」「白4スリー」など */
    m = s.match(/^(\d+)(ファウル|ファール|アンスポ|テクニカル|ディスクォリファイイング)(?:(\d+)本)?$/);
    if (m) {
      recordVoiceFoul(heard, Number(m[1]),
        voiceFoulType(s, m[3] ? Number(m[3]) : 0));
      return;
    }
    m = s.match(/^(\d+)フリースロー$/);
    if (m) {
      recordVoiceScore(heard, Number(m[1]), 1,
        teamLabel(voiceTeam) + m[1] + '番 フリースロー 1点');
      return;
    }
    m = s.match(/^(\d+)(スリー|すりー|ツー|つー)$/);
    if (m) {
      var cpts2 = (m[2] === 'スリー' || m[2] === 'すりー') ? 3 : 2;
      recordVoiceScore(heard, Number(m[1]), cpts2,
        teamLabel(voiceTeam) + m[1] + '番 ' + cpts2 + '点');
      return;
    }
  }
  voiceFailStatus(heard + '解釈できませんでした');
}

window.onVoiceResult = function (text) {
  voiceListening = false;
  if (voiceMode === 'dictation') {
    var el = voiceFieldEl;
    voiceMode = 'command';
    voiceFieldEl = null;
    if (el && document.contains(el)) {
      el.value = text;
      // 既存の保存ハンドラ（oninput / 委譲リスナー）を発火させる
      el.dispatchEvent(new Event('input', { bubbles: true }));
      voiceStatus('音声:『' + text + '』を入力しました');
    } else {
      voiceStatus('入力先の欄が見つかりませんでした');
    }
    return;
  }
  var before = voiceRecordCount();
  handleVoiceCommand(text);
  /* 記録が1件入ったときだけ振動させる（2連パルス）
     （解釈できなかった・記録されなかった場合は振動しない） */
  if (voiceRecordCount() > before) voiceVibrateRecorded();
  /* 聞き取り中なら、続けて話せるよう聞き取りを再開する */
  scheduleVoiceRestart();
};
window.onVoiceError = function (code) {
  voiceListening = false;
  var wasDictation = (voiceMode === 'dictation');
  voiceMode = 'command';
  voiceFieldEl = null;
  var fatal = (code === -1 || code === 9 || code === -2);
  if (!wasDictation && voiceSessionOn) {
    if (fatal) {
      /* 権限拒否・認識サービス不可は続けられないので聞き取りを終える */
      endVoiceSession();
      voiceStatus(voiceErrorMessage(code) + '（エラー ' + code + '）');
    } else {
      /* 聞き取れなかっただけなら、聞き取りは続ける。セッション中は
         失敗表示を出さない（記録の有無にかかわらず）。失敗の事実と
         コードだけ覚えておき、終了時に記録が0件だった場合に限り
         endVoiceSession が最後に1回だけまとめて知らせる */
      voiceSessionFailed = true;
      voiceSessionErrorCode = code;
      scheduleVoiceRestart();
    }
    return;
  }
  if (!wasDictation && voiceSessionEndedAt &&
      (Date.now() - voiceSessionEndedAt) < 3000) {
    /* 聞き取りを終えた直後に遅れて届くエラーは、認識を止めたことに
       伴うもの（この時点で認識は動いていない）。終了操作が原因の
       エラーを「認識できなかった」と表示すると、それまでの成功が
       無かったかのように見えるため、表示しない */
    return;
  }
  voiceStatus(voiceErrorMessage(code) + '（エラー ' + code + '）');
};

/* 記録タブの音声ボタンはトグル式：タップで聞き取り開始、もう一度
   タップで終了する */
(function () {
  var btn = byId('btnVoice');
  if (!btn) return;
  btn.addEventListener('click', function () { toggleVoiceSession(); });
})();
onId('voiceTeamA', 'click', function () { setVoiceTeam('A'); });
onId('voiceTeamB', 'click', function () { setVoiceTeam('B'); });
/* 各入力欄の横のマイクボタン（dictation）：同じ label / td / row 内の最初の input を入力先にする */
document.addEventListener('click', function (e) {
  var b = e.target.closest('.mic-btn');
  if (!b) return;
  e.preventDefault();
  var scope = b.closest('label, td, .row') || b.parentElement;
  var input = scope ? scope.querySelector('input') : null;
  if (!input) { voiceStatus('入力先の欄が見つかりませんでした'); return; }
  voiceFieldEl = input;
  startVoice();
});

/* ---------- メンバー表のOCR取り込み（AndroidOcr ブリッジ） ----------
   大会で渡されるメンバー表（紙）を撮影／写真選択し、ネイティブ側
   （MainActivity の OcrBridge）が用意したプレビューで「読み取る範囲」を
   枠で選んでから、ML Kit（日本語・モデル同梱版）で読み取った
   行テキスト＋座標を window.onOcrResult(json) で受け取る。
   範囲選択では、公式スコアシートの写真から片方のチームの選手表だけを
   囲んで取り込むこともできる（パースはメンバー表形式とスコアシート
   選手表形式の両対応）。
   行を y 座標で表の行にまとめ直し、背番号・氏名・ライセンス下3桁を抽出。
   登録前に必ず確認画面（モーダル）で編集でき、抽出できなかった生テキストは
   捨てずに「読み取れなかった行」として参考表示する。
   認識は端末内で完結し、写真や名前が外部に送信されることはない。 */
var ocrTeam = 'A';     // 取り込み先チーム（ボタンを押した側）
var ocrRawTexts = [];  // データ行にできなかった生テキスト

function ocrAvailable() {
  return ['capture', 'pick', 'recognizeFull', 'recognizeRegion', 'cancelImage']
    .every(function (m) { return bridgeHas(window.AndroidOcr, m); });
}

/* 全角の数字・英字を半角へ、丸数字（①〜㊿）を通常の数字へ
   （氏名の漢字・かなはそのまま）。丸数字の背番号表記にも対応する */
function ocrNormalize(s) {
  return String(s == null ? '' : s)
    .replace(/[０-９Ａ-Ｚａ-ｚ]/g, function (c) {
      return String.fromCharCode(c.charCodeAt(0) - 0xFEE0);
    })
    .replace(/[⓪①-⑳㉑-㉟㊱-㊿]/g, function (c) {
      var code = c.charCodeAt(0);
      if (code === 0x24EA) return '0';                    // ⓪
      if (code <= 0x2473) return String(code - 0x2460 + 1); // ①〜⑳
      if (code <= 0x325F) return String(code - 0x3251 + 21); // ㉑〜㉟
      return String(code - 0x32B1 + 36);                  // ㊱〜㊿
    });
}

/* 表の1行（セル文字列の配列）をトークン列にする共通処理。
   空白で区切ったうえで、各トークンを「数字の連続」と「数字以外」の
   境界でも分割する。ML Kit は列の間隔が狭い表だと数字と氏名を
   くっつけて読むことがあり（例：「123さくらはな4」が1トークン）、
   空白区切り前提だと背番号が取れず行ごと捨ててしまうため。
   ハイフン等でつながった数字列（ライセンス番号の区切り表記）は
   分割前に1つの数字列へ戻す。 */
function ocrTokens(cells) {
  var tokens = [];
  ocrNormalize(cells.join(' ')).split(/[\s　]+/).forEach(function (tok) {
    if (tok === '') return;
    var joined = tok;
    while (/(\d)[\-‐―－・.](\d)/.test(joined)) {
      joined = joined.replace(/(\d)[\-‐―－・.](\d)/g, '$1$2');
    }
    joined.match(/\d+|\D+/g).forEach(function (part) { tokens.push(part); });
  });
  return tokens;
}

/* ML Kit の行要素を、y 座標の重なりで「表の1行」にまとめ直す。
   戻り値は、行ごとに x 順に並んだセル文字列の配列。 */
function ocrGroupRows(lines) {
  var items = (lines || []).map(function (l) {
    return {
      text: String(l.text == null ? '' : l.text),
      left: Number(l.left) || 0, top: Number(l.top) || 0,
      right: Number(l.right) || 0, bottom: Number(l.bottom) || 0
    };
  }).filter(function (l) { return l.text.trim() !== ''; });
  items.sort(function (a, b) {
    var ca = (a.top + a.bottom) / 2, cb = (b.top + b.bottom) / 2;
    return ca - cb || a.left - b.left;
  });
  var groups = [];
  items.forEach(function (it) {
    var g = groups.length ? groups[groups.length - 1] : null;
    if (g) {
      var overlap = Math.min(g.bottom, it.bottom) - Math.max(g.top, it.top);
      var minH = Math.min(g.bottom - g.top, it.bottom - it.top);
      if (minH > 0 && overlap > minH * 0.3) {
        g.cells.push(it);
        g.top = Math.min(g.top, it.top);
        g.bottom = Math.max(g.bottom, it.bottom);
        return;
      }
    }
    groups.push({ top: it.top, bottom: it.bottom, cells: [it] });
  });
  return groups.map(function (g) {
    g.cells.sort(function (a, b) { return a.left - b.left; });
    return g.cells.map(function (c) { return c.text; });
  });
}

/* 氏名の前後に紛れ込んだ表の枠線由来の記号を取り除く。
   縦棒（| │ ｜ など）は枠線そのものが文字として読まれたもの。
   l / I は、隣が日本語文字のときだけ枠線の読み違いとみなす
   （英字の名前の頭文字を消さないため）。除去は先頭・末尾だけ。 */
function ocrCleanName(name) {
  var s = String(name || '');
  s = s.replace(/^[|│｜¦┃┆┇┊┋╎╏║▏▕]+/, '');
  s = s.replace(/[|│｜¦┃┆┇┊┋╎╏║▏▕]+$/, '');
  s = s.replace(/^[lI](?=[ぁ-んァ-ヶ一-龠々ー])/, '');
  s = s.replace(/([ぁ-んァ-ヶ一-龠々ー])[lI]$/, '$1');
  return s;
}

/* 見出し・注記らしい行か（データ行にせず参考表示へ回す） */
function ocrIsHeaderName(name) {
  return /メンバー表|選手氏名|背番号|ライセンス|氏名|出場時限|ファウル|タイム|コーチ|大会|提出|Player/i.test(name);
}

/* 表の1行（セル文字列の配列）から 背番号・氏名・ライセンス下3桁 を抽出する。
   列の並びは「表のNO.／ライセンス下3桁／選手名／背番号」が基本で、
   表のNO.が無い表（ライセンス／選手名／背番号）もある。背番号・氏名・
   ライセンスの順の表も読めるよう、氏名に対する数字の位置で判定する：
   氏名より後ろに1〜2桁があればそれが背番号（氏名より前の1〜2桁は
   表のNO.として無視）、無ければ氏名より前の1〜2桁を背番号とする。
   全部そろっていなくても、読み取れた項目だけの部分行として拾う
   （足りない項目は確認画面で手直しできる）。何も取れない行だけ null。 */
function ocrParseRow(cells) {
  var tokens = ocrTokens(cells);
  // ライセンスのマスが1桁ずつ読まれただけの行（数字だけが3つ以上）は
  // 背番号ではなくライセンス下3桁として拾う
  if (tokens.length >= 3 && tokens.every(function (t) { return /^\d$/.test(t); })) {
    return { no: '', name: '', license: tokens.join('').slice(-3) };
  }
  var license = '', nameParts = [], nameFirst = -1, nameLast = -1;
  var smallNums = [];  // 1〜2桁の数字（表のNO.か背番号かは位置で決める）
  tokens.forEach(function (tok, i) {
    if (/^\d{1,2}$/.test(tok)) {
      smallNums.push({ tok: tok, i: i });
    } else if (license === '' && /^\d{3,}$/.test(tok)) {
      // 3桁以上の数字列があればライセンス番号とみなし下3桁
      license = tok.slice(-3);
    } else if (!/^\d+$/.test(tok) && /[A-Za-zぁ-んァ-ヶ一-龠々ー]/.test(tok)) {
      // 記号だけの断片（「No.4」の「.」など）は氏名に入れない
      nameParts.push(tok);
      if (nameFirst < 0) nameFirst = i;
      nameLast = i;
    }
  });
  var name = ocrCleanName(nameParts.join(''));
  if (ocrIsHeaderName(name)) return null;
  var no = '';
  if (smallNums.length) {
    var after = smallNums.filter(function (s) { return nameLast >= 0 && s.i > nameLast; });
    // 氏名より後ろの1〜2桁が背番号。氏名が無い行は最初の1〜2桁
    no = (after.length ? after[0] : smallNums[0]).tok;
  }
  if (no === '' && name === '' && license === '') return null;
  return { no: no, name: name, license: license };
}

/* 公式スコアシートの選手表の1行を解釈する。
   列の並びは「表のNO.／ライセンス番号（下3桁）／選手氏名／背番号」で、
   表のNO.が無い表もある。ライセンスの数字はマスごとに別々のセルとして
   読み取られることが多い。氏名が読めていれば、ライセンスや背番号が
   欠けていても部分行として拾う（確認画面で手直しできる）。
   氏名が無い行は null を返し、メンバー表形式の解釈に委ねる。 */
function ocrParseSheetRow(cells) {
  var tokens = ocrTokens(cells);
  var nameIdx = [];
  tokens.forEach(function (tok, i) {
    if (!/^\d+$/.test(tok) && /[ぁ-んァ-ヶ一-龠々ー]/.test(tok)) nameIdx.push(i);
  });
  if (!nameIdx.length) return null;
  var first = nameIdx[0], last = nameIdx[nameIdx.length - 1];
  var leftDigits = '', rightNo = '';
  tokens.forEach(function (tok, i) {
    if (i < first) {
      leftDigits += tok.replace(/[^\d]/g, '');
    } else if (i > last && rightNo === '' && /^\d{1,2}$/.test(tok)) {
      // 氏名より後ろの最初の1〜2桁が背番号（その先の出場時限・ファウル欄は見ない）
      rightNo = tok;
    }
  });
  var nameParts = [];
  for (var i = first; i <= last; i++) {
    if (!/^\d+$/.test(tokens[i]) && /[ぁ-んァ-ヶ一-龠々ー]/.test(tokens[i])) {
      nameParts.push(tokens[i]);
    }
  }
  var name = ocrCleanName(nameParts.join(''));
  if (!name || ocrIsHeaderName(name)) return null;
  // シート形式らしい手がかり（氏名より左にライセンス3桁分、または
  // 氏名より右に背番号）が無い行は、メンバー表形式の解釈に委ねる。
  // そうしないと「背番号・氏名・ライセンス」順の行を氏名だけの
  // 部分行として横取りしてしまう
  if (leftDigits.length < 3 && rightNo === '') return null;
  // 氏名より左の数字は表のNO.＋ライセンス下3桁（NO.が無ければ
  // ライセンスだけ）。末尾3桁がライセンスで、3桁未満はNO.だけとみなし
  // ライセンスにはしない
  var license = leftDigits.length >= 3 ? leftDigits.slice(-3) : '';
  return { no: rightNo, name: name, license: license };
}

var ocrFinish = null; /* OCR取り込みの処理中表示の終了関数 */
function finishOcrBusy() {
  var f = ocrFinish; ocrFinish = null; if (f) f();
}
function ocrButtons() {
  return byIds(['ocrCapture', 'ocrPick', 'ocrCropRun', 'ocrCropFull'])
    .concat(Array.prototype.slice.call(document.querySelectorAll('.ocr-open')));
}
function beginOcrBusy(btn) {
  var finish = beginBusyAction('ocr', btn, ocrButtons());
  if (finish) ocrFinish = finish;
  return finish;
}
function openOcrSource(team) {
  if (busyActions.ocr) return;
  ocrTeam = team;
  if (!ocrAvailable()) {
    voiceStatus('メンバー表の取り込みはこの環境では使えません（Androidアプリで開いてください）');
    return;
  }
  byId('ocrSourceTitle').textContent =
    'メンバー表を取り込む（チーム' + team + '）';
  showEl('ocrSourceModal');
}
onId('ocrCapture', 'click', function (e) {
  if (!beginOcrBusy(e.currentTarget)) return;
  hideEl('ocrSourceModal');
  try {
    window.AndroidOcr.capture();
  } catch (e) {
    finishOcrBusy();
    voiceStatus('カメラを起動できませんでした');
  }
});
onId('ocrPick', 'click', function (e) {
  if (!beginOcrBusy(e.currentTarget)) return;
  hideEl('ocrSourceModal');
  try {
    window.AndroidOcr.pick();
  } catch (e) {
    finishOcrBusy();
    voiceStatus('写真の選択を開けませんでした');
  }
});
onId('ocrSourceCancel', 'click', function () {
  hideEl('ocrSourceModal');
});

/* ---------- 読み取る範囲の選択 ----------
   ネイティブ側が用意したプレビュー画像を window.onOcrImageReady で受け取り、
   写真の上で読み取る範囲を枠で選んでから OCR に進む。枠はドラッグで移動、
   四隅と辺のつまみでリサイズできる。写真はピンチで拡大でき、
   拡大中は枠の外側のドラッグで表示位置を動かせる。座標は画像に対する
   割合（0〜1）で保持し、拡大状態や画面サイズに影響されない。 */
var ocrCropRect = { l: 0.04, t: 0.05, r: 0.96, b: 0.95 };  // 選択中の範囲（割合）
var ocrCropView = { scale: 1, tx: 0, ty: 0 };  // プレビューの拡大率と表示位置(px)
var ocrCropDrag = null;  // 1本指操作の状態（枠移動／リサイズ／パン）
var ocrCropPointers = {};  // 操作中のポインタ {pointerId: {x, y}}
var ocrCropPinch = null;  // 2本指ピンチ開始時の状態
var ocrCropLastTap = null;  // ダブルタップ判定用

function ocrCropClamp(v, lo, hi) { return Math.min(hi, Math.max(lo, v)); }
function ocrCropStageBox() {
  return byId('ocrCropStage').getBoundingClientRect();
}
function ocrCropPointerCount() { return Object.keys(ocrCropPointers).length; }

/* 拡大・パンの範囲を、写真が表示枠を覆う範囲に収める */
function clampOcrCropView() {
  var stage = byId('ocrCropStage');
  var w = stage.clientWidth, h = stage.clientHeight;
  ocrCropView.scale = ocrCropClamp(ocrCropView.scale, 1, 5);
  if (!w || !h || ocrCropView.scale <= 1) {
    ocrCropView.scale = Math.max(1, ocrCropView.scale);
    if (ocrCropView.scale <= 1) { ocrCropView.tx = 0; ocrCropView.ty = 0; }
    return;
  }
  ocrCropView.tx = ocrCropClamp(ocrCropView.tx, w * (1 - ocrCropView.scale), 0);
  ocrCropView.ty = ocrCropClamp(ocrCropView.ty, h * (1 - ocrCropView.scale), 0);
}
function layoutOcrCropView() {
  clampOcrCropView();
  var zoom = byId('ocrCropZoom');
  zoom.style.transform = 'translate(' + ocrCropView.tx + 'px,' + ocrCropView.ty +
    'px) scale(' + ocrCropView.scale + ')';
  zoom.style.setProperty('--ocr-zoom', ocrCropView.scale);
}
function resetOcrCropView() {
  ocrCropView = { scale: 1, tx: 0, ty: 0 };
  layoutOcrCropView();
}
/* 指定した画像上の点（等倍時の表示座標px）が画面上の同じ位置に残るよう
   倍率を変える。ピンチ・ダブルタップ・＋／−ボタンで共通に使う。
   拡大したときは、選択範囲のつまみが表示領域の外に出て触れなく
   ならないよう、選択範囲を表示領域内に収める（縮小方向では
   選択範囲を自動で大きくしない） */
function setOcrCropZoom(scale, imageX, imageY, screenX, screenY) {
  var prevScale = ocrCropView.scale;
  scale = ocrCropClamp(scale, 1, 5);
  ocrCropView = {
    scale: scale,
    tx: screenX - imageX * scale,
    ty: screenY - imageY * scale
  };
  layoutOcrCropView();
  if (scale > prevScale) fitOcrCropRectInView();
}
/* 拡大で選択範囲のつまみが表示領域（余白つき）の外に出る場合は、
   選択範囲をその中心を基準に縮小して表示領域内に収める。
   中心自体が表示領域外にあった場合など、まだはみ出す分は
   平行移動で収める。座標は画像に対する割合のまま保持する */
function fitOcrCropRectInView() {
  var stage = byId('ocrCropStage');
  var w = stage.clientWidth, h = stage.clientHeight;
  if (!w || !h) return;
  var scale = ocrCropView.scale;
  var margin = 24;  // つまみの半径＋余白（画面上のpx）
  var visL = (margin - ocrCropView.tx) / (w * scale);
  var visR = (w - margin - ocrCropView.tx) / (w * scale);
  var visT = (margin - ocrCropView.ty) / (h * scale);
  var visB = (h - margin - ocrCropView.ty) / (h * scale);
  var r = ocrCropRect;
  var cx = (r.l + r.r) / 2, cy = (r.t + r.b) / 2;
  var halfW = Math.min((r.r - r.l) / 2, (visR - visL) / 2);
  var halfH = Math.min((r.b - r.t) / 2, (visB - visT) / 2);
  // 手動リサイズの最小幅（割合0.08）を下回らない。
  // ただし表示領域自体がそれより狭い場合は表示領域を優先する
  halfW = Math.max(halfW, Math.min(0.04, (visR - visL) / 2));
  halfH = Math.max(halfH, Math.min(0.04, (visB - visT) / 2));
  var l = cx - halfW, rr = cx + halfW, t = cy - halfH, b = cy + halfH;
  if (l < visL) { rr += visL - l; l = visL; }
  if (rr > visR) { l -= rr - visR; rr = visR; }
  if (t < visT) { b += visT - t; t = visT; }
  if (b > visB) { t -= b - visB; b = visB; }
  ocrCropRect = {
    l: ocrCropClamp(l, 0, 1), t: ocrCropClamp(t, 0, 1),
    r: ocrCropClamp(rr, 0, 1), b: ocrCropClamp(b, 0, 1)
  };
  layoutOcrCropRect();
}
/* ＋／−ボタン：選択範囲の中心を基準に、1タップで約1.25倍ずつ
   拡大・縮小する（ピンチが苦手でも細かく調節できるように） */
function zoomOcrCropBy(factor) {
  var stage = byId('ocrCropStage');
  var w = stage.clientWidth, h = stage.clientHeight;
  if (!w || !h) return;
  var fx = (ocrCropRect.l + ocrCropRect.r) / 2;
  var fy = (ocrCropRect.t + ocrCropRect.b) / 2;
  var screenX = ocrCropClamp(ocrCropView.tx + fx * w * ocrCropView.scale, 0, w);
  var screenY = ocrCropClamp(ocrCropView.ty + fy * h * ocrCropView.scale, 0, h);
  setOcrCropZoom(ocrCropView.scale * factor, fx * w, fy * h, screenX, screenY);
}

/* ネイティブ側からプレビュー画像が届いたら範囲選択画面を開く */
window.onOcrImageReady = function (json) {
  finishOcrBusy();
  var data = null;
  try { data = JSON.parse(json); } catch (e) { data = null; }
  if (!data || !data.preview) {
    voiceStatus('画像を開けませんでした（エラー 2）');
    return;
  }
  ocrCropRect = { l: 0.04, t: 0.05, r: 0.96, b: 0.95 };
  ocrCropDrag = null;
  ocrCropPointers = {};
  ocrCropPinch = null;
  ocrCropLastTap = null;
  var img = byId('ocrCropImg');
  var stage = byId('ocrCropStage');
  if (data.width > 0 && data.height > 0) {
    stage.style.aspectRatio = data.width + ' / ' + data.height;
  }
  img.onload = function () { layoutOcrCropRect(); };
  img.src = data.preview;
  showEl('ocrCropModal');
  resetOcrCropView();
  if (img.complete && img.naturalWidth > 0) layoutOcrCropRect();
};

/* 割合で保持した範囲を、現在の表示サイズに合わせて枠に反映する。
   枠は拡大用レイヤーの中にあるため、写真・暗転と一緒に拡大／移動する。 */
function layoutOcrCropRect() {
  var stage = byId('ocrCropStage');
  var img = byId('ocrCropImg');
  if (img.naturalWidth > 0 && img.naturalHeight > 0) {
    stage.style.aspectRatio = img.naturalWidth + ' / ' + img.naturalHeight;
  }
  var w = stage.clientWidth, h = stage.clientHeight;
  if (!w || !h) return;
  var rect = byId('ocrCropRect');
  rect.style.left = (ocrCropRect.l * w) + 'px';
  rect.style.top = (ocrCropRect.t * h) + 'px';
  rect.style.width = ((ocrCropRect.r - ocrCropRect.l) * w) + 'px';
  rect.style.height = ((ocrCropRect.b - ocrCropRect.t) * h) + 'px';
  layoutOcrCropView();
}

function closeOcrCrop() {
  hideEl('ocrCropModal');
  // プレビュー画像を外してメモリを解放する
  byId('ocrCropImg').removeAttribute('src');
  ocrCropDrag = null;
  ocrCropPointers = {};
  ocrCropPinch = null;
  ocrCropLastTap = null;
  ocrCropView = { scale: 1, tx: 0, ty: 0 };
}

/* ポインタ位置を、拡大状態を差し引いた画像に対する割合（0〜1）に変換する */
function ocrCropPoint(e) {
  var box = ocrCropStageBox();
  var scale = ocrCropView.scale || 1;
  return {
    fx: ocrCropClamp(((e.clientX - box.left) - ocrCropView.tx) / (box.width * scale), 0, 1),
    fy: ocrCropClamp(((e.clientY - box.top) - ocrCropView.ty) / (box.height * scale), 0, 1)
  };
}
function ocrCropPinchState() {
  var ids = Object.keys(ocrCropPointers);
  if (ids.length < 2) return null;
  var a = ocrCropPointers[ids[0]], b = ocrCropPointers[ids[1]];
  var box = ocrCropStageBox();
  return {
    distance: Math.hypot(b.x - a.x, b.y - a.y),
    cx: (a.x + b.x) / 2 - box.left,
    cy: (a.y + b.y) / 2 - box.top
  };
}

var ocrCropStage = byId('ocrCropStage');
ocrCropStage.addEventListener('pointerdown', function (e) {
  var id = e.pointerId === undefined ? 'mouse' : e.pointerId;
  ocrCropPointers[id] = { x: e.clientX, y: e.clientY };
  if (ocrCropStage.setPointerCapture) {
    try { ocrCropStage.setPointerCapture(id); } catch (err) { /* 失敗しても続行 */ }
  }
  if (ocrCropPointerCount() === 2) {
    // 枠操作の途中で2本目が触れたら、枠は開始位置に戻してピンチへ切り替える
    if (ocrCropDrag && ocrCropDrag.orig) {
      ocrCropRect = { l: ocrCropDrag.orig.l, t: ocrCropDrag.orig.t,
        r: ocrCropDrag.orig.r, b: ocrCropDrag.orig.b };
      layoutOcrCropRect();
    }
    var pinch = ocrCropPinchState();
    ocrCropPinch = {
      distance: Math.max(1, pinch.distance), cx: pinch.cx, cy: pinch.cy,
      view: { scale: ocrCropView.scale, tx: ocrCropView.tx, ty: ocrCropView.ty }
    };
    ocrCropDrag = null;
    ocrCropLastTap = null;
    e.preventDefault();
    return;
  }
  if (ocrCropPointerCount() > 2) { e.preventDefault(); return; }
  var handle = e.target.dataset ? e.target.dataset.handle : null;
  var p = ocrCropPoint(e);
  ocrCropDrag = {
    pointerId: id,
    mode: handle || (e.target.id === 'ocrCropRect' ? 'move' : 'pan'),
    startFx: p.fx, startFy: p.fy,
    startX: e.clientX, startY: e.clientY,
    startTime: Date.now(), moved: false,
    orig: { l: ocrCropRect.l, t: ocrCropRect.t, r: ocrCropRect.r, b: ocrCropRect.b },
    view: { scale: ocrCropView.scale, tx: ocrCropView.tx, ty: ocrCropView.ty }
  };
  e.preventDefault();
});
ocrCropStage.addEventListener('pointermove', function (e) {
  var id = e.pointerId === undefined ? 'mouse' : e.pointerId;
  if (ocrCropPointers[id]) ocrCropPointers[id] = { x: e.clientX, y: e.clientY };
  if (ocrCropPinch) {
    var pinch = ocrCropPinchState();
    if (!pinch) return;
    var start = ocrCropPinch, base = start.view;
    // 指の間隔の変化をそのまま倍率にすると効きすぎるため、指数で弱める
    // （間隔2倍で約1.46倍）。拡大した状態でも相対的に細かく効く
    var scale = base.scale * Math.pow(pinch.distance / start.distance, 0.55);
    // ピンチ開始時に中心の下にあった画像上の点を、現在の中心の下に保つ
    var imageX = (start.cx - base.tx) / base.scale;
    var imageY = (start.cy - base.ty) / base.scale;
    setOcrCropZoom(scale, imageX, imageY, pinch.cx, pinch.cy);
    e.preventDefault();
    return;
  }
  if (!ocrCropDrag || ocrCropDrag.pointerId !== id) return;
  if (Math.hypot(e.clientX - ocrCropDrag.startX, e.clientY - ocrCropDrag.startY) > 8) {
    ocrCropDrag.moved = true;
  }
  if (ocrCropDrag.mode === 'pan') {
    if (ocrCropView.scale > 1) {
      ocrCropView.tx = ocrCropDrag.view.tx + e.clientX - ocrCropDrag.startX;
      ocrCropView.ty = ocrCropDrag.view.ty + e.clientY - ocrCropDrag.startY;
      layoutOcrCropView();
    }
    e.preventDefault();
    return;
  }
  var p = ocrCropPoint(e);
  var dx = p.fx - ocrCropDrag.startFx, dy = p.fy - ocrCropDrag.startFy;
  var o = ocrCropDrag.orig, m = ocrCropDrag.mode, MIN = 0.08;
  var r = { l: o.l, t: o.t, r: o.r, b: o.b };
  if (m === 'move') {
    var w = o.r - o.l, h = o.b - o.t;
    r.l = Math.min(1 - w, Math.max(0, o.l + dx));
    r.t = Math.min(1 - h, Math.max(0, o.t + dy));
    r.r = r.l + w;
    r.b = r.t + h;
  } else {
    if (m.indexOf('w') >= 0) r.l = Math.min(o.r - MIN, Math.max(0, o.l + dx));
    if (m.indexOf('e') >= 0) r.r = Math.max(o.l + MIN, Math.min(1, o.r + dx));
    if (m.indexOf('n') >= 0) r.t = Math.min(o.b - MIN, Math.max(0, o.t + dy));
    if (m.indexOf('s') >= 0) r.b = Math.max(o.t + MIN, Math.min(1, o.b + dy));
  }
  ocrCropRect = r;
  layoutOcrCropRect();
  e.preventDefault();
});
function ocrCropEndPointer(e, cancelled) {
  var id = e.pointerId === undefined ? 'mouse' : e.pointerId;
  var wasPinch = !!ocrCropPinch;
  delete ocrCropPointers[id];
  if (wasPinch) {
    ocrCropPinch = null;
    ocrCropLastTap = null;
    // 片指が残ったら、その位置からパンへ滑らかに引き継ぐ
    var ids = Object.keys(ocrCropPointers);
    if (ids.length === 1) {
      var rest = ocrCropPointers[ids[0]];
      ocrCropDrag = {
        pointerId: ids[0], mode: 'pan',
        startX: rest.x, startY: rest.y, startTime: Date.now(), moved: true,
        view: { scale: ocrCropView.scale, tx: ocrCropView.tx, ty: ocrCropView.ty }
      };
    } else {
      ocrCropDrag = null;
    }
    return;
  }
  if (!ocrCropDrag || ocrCropDrag.pointerId !== id) return;
  var drag = ocrCropDrag;
  ocrCropDrag = null;
  // 枠の外側をダブルタップ：拡大中はリセット、等倍ではその場所を拡大
  if (!cancelled && drag.mode === 'pan' && !drag.moved &&
      Date.now() - drag.startTime < 350) {
    var now = Date.now();
    if (ocrCropLastTap && now - ocrCropLastTap.time < 400 &&
        Math.hypot(e.clientX - ocrCropLastTap.x, e.clientY - ocrCropLastTap.y) < 48) {
      ocrCropLastTap = null;
      if (ocrCropView.scale > 1.01) {
        resetOcrCropView();
      } else {
        var box = ocrCropStageBox();
        var x = e.clientX - box.left, y = e.clientY - box.top;
        setOcrCropZoom(2.5, x, y, x, y);
      }
    } else {
      ocrCropLastTap = { time: now, x: e.clientX, y: e.clientY };
    }
  }
}
ocrCropStage.addEventListener('pointerup', function (e) { ocrCropEndPointer(e, false); });
ocrCropStage.addEventListener('pointercancel', function (e) { ocrCropEndPointer(e, true); });
window.addEventListener('resize', function () {
  if (!byId('ocrCropModal').classList.contains('hidden')) {
    layoutOcrCropRect();
  }
});
/* ＋／−ボタン（枠操作のポインタ処理に巻き込まれないよう伝播を止める） */
document.querySelector('.ocr-crop-zoom-btns').addEventListener('pointerdown', function (e) {
  e.stopPropagation();
});
onId('ocrCropZoomIn', 'click', function () {
  zoomOcrCropBy(1.25);
});
onId('ocrCropZoomOut', 'click', function () {
  zoomOcrCropBy(1 / 1.25);
});
/* スコアシートの写真向け：上半分／下半分（片方のチームの選手表）の下ごしらえ */
onId('ocrCropTop', 'click', function () {
  ocrCropRect = { l: 0.03, t: 0.02, r: 0.97, b: 0.50 };
  layoutOcrCropRect();
});
onId('ocrCropBottom', 'click', function () {
  ocrCropRect = { l: 0.03, t: 0.50, r: 0.97, b: 0.98 };
  layoutOcrCropRect();
});
onId('ocrCropRun', 'click', function (e) {
  if (!beginOcrBusy(e.currentTarget)) return;
  var r = ocrCropRect;
  closeOcrCrop();
  voiceStatus('メンバー表を読み取っています…');
  try {
    window.AndroidOcr.recognizeRegion(r.l, r.t, r.r, r.b);
  } catch (e) {
    finishOcrBusy();
    voiceStatus('読み取りを開始できませんでした');
  }
});
onId('ocrCropFull', 'click', function (e) {
  if (!beginOcrBusy(e.currentTarget)) return;
  closeOcrCrop();
  voiceStatus('メンバー表を読み取っています…');
  try {
    window.AndroidOcr.recognizeFull();
  } catch (e) {
    finishOcrBusy();
    voiceStatus('読み取りを開始できませんでした');
  }
});
onId('ocrCropCancel', 'click', function () {
  closeOcrCrop();
  try { window.AndroidOcr.cancelImage(); } catch (e) { /* 失敗しても戻る */ }
  // 写真を選ぶ前の画面（撮影／選択）に戻る
  showEl('ocrSourceModal');
});

function ocrRowHtml(r) {
  return '<div class="ocr-row">' +
    '<input class="o-no" value="' + esc(r.no) + '" inputmode="numeric" placeholder="No.">' +
    '<input class="o-name" value="' + esc(r.name) + '" placeholder="選手氏名">' +
    '<input class="o-lic" value="' + esc(r.license) + '" inputmode="numeric" maxlength="3" placeholder="3桁">' +
    '<button type="button" class="o-del" title="この行を削除">×</button></div>';
}
function setOcrTeam(t) {
  ocrTeam = t;
  byId('ocrTeamA').classList.toggle('active', t === 'A');
  byId('ocrTeamB').classList.toggle('active', t === 'B');
  var nm = S.teams[t].name;
  byId('ocrTeamName').textContent = nm ? '（' + nm + '）' : '';
}
onId('ocrTeamA', 'click', function () { setOcrTeam('A'); });
onId('ocrTeamB', 'click', function () { setOcrTeam('B'); });

function openOcrModal(rows) {
  showEl('ocrEdit');
  hideEl('ocrDone');
  byId('ocrRows').innerHTML = rows.map(ocrRowHtml).join('');
  var rawWrap = byId('ocrRawWrap');
  if (ocrRawTexts.length) {
    rawWrap.classList.remove('hidden');
    byId('ocrRaw').textContent = ocrRawTexts.join('\n');
  } else {
    rawWrap.classList.add('hidden');
    byId('ocrRaw').textContent = '';
  }
  setOcrTeam(ocrTeam);
  showEl('ocrModal');
}
onId('ocrRows', 'click', function (e) {
  var b = e.target.closest('.o-del');
  if (!b) return;
  var row = b.closest('.ocr-row');
  if (row) row.remove();
});
onId('ocrAddRow', 'click', function () {
  byId('ocrRows').insertAdjacentHTML(
    'beforeend', ocrRowHtml({ no: '', name: '', license: '' }));
});
onId('ocrCancel', 'click', function () {
  hideEl('ocrModal');
});
onId('ocrApply', 'click', function () {
  var rows = [];
  document.querySelectorAll('#ocrRows .ocr-row').forEach(function (rowEl) {
    var no = rowEl.querySelector('.o-no').value.trim();
    var name = rowEl.querySelector('.o-name').value.trim();
    var lic = rowEl.querySelector('.o-lic').value.trim();
    if (no === '' && name === '' && lic === '') return;
    rows.push({ no: no, name: name, license: lic.slice(-3) });
  });
  if (rows.length === 0) { alert('登録する行がありません。'); return; }
  if (rows.length > 15) {
    alert('登録できるのは15人までです（' + rows.length + '行あります）。行を減らしてください。');
    return;
  }
  var team = S.teams[ocrTeam];
  var hasExisting = team.players.some(function (p) { return p.no !== '' || p.name !== ''; });
  if (hasExisting && !confirm(
    'チーム' + ocrTeam + 'には既に選手が登録されています。読み取った ' +
    rows.length + ' 人で置き換えますか？'
  )) return;
  for (var i = 0; i < 15; i++) {
    team.players[i] = rows[i]
      ? { no: rows[i].no, name: rows[i].name, license: rows[i].license }
      : emptyPlayer();
  }
  save(); renderRoster(); renderRecord(); renderSheet();
  voiceStatus('チーム' + ocrTeam + 'に ' + rows.length + ' 人を登録しました');
  showOcrDone(ocrTeam, rows.length);
});

/* OCR登録の完了表示：そのまま Q1 の先発メンバー選択へ進める導線を出す */
function showOcrDone(team, count) {
  hideEl('ocrEdit');
  showEl('ocrDone');
  byId('ocrDoneMsg').textContent =
    'チーム' + team + 'に ' + count + ' 人を登録しました。続けてQ1の先発メンバー（5人）を選べます。';
}
function closeOcrDone() {
  hideEl('ocrModal');
  showEl('ocrEdit');
  hideEl('ocrDone');
}
onId('ocrDoneClose', 'click', closeOcrDone);
onId('ocrGoLineup', 'click', function () {
  closeOcrDone();
  switchTab('record');
  if (S.quarter !== '1') { S.quarter = '1'; save(); }
  renderRecord();
  openLineup('1');
});

window.onOcrResult = function (json) {
  finishOcrBusy();
  var data = null;
  try { data = JSON.parse(json); } catch (e) { data = null; }
  var lines = (data && data.lines) || [];
  if (!lines.length) {
    voiceStatus('メンバー表の文字を読み取れませんでした');
    return;
  }
  var rows = [], raw = [];
  ocrGroupRows(lines).forEach(function (cells) {
    // スコアシートの選手表形式を先に試し、合わなければメンバー表形式で解釈する
    var parsed = ocrParseSheetRow(cells) || ocrParseRow(cells);
    if (parsed) rows.push(parsed);
    else raw.push(cells.join(' '));
  });
  ocrRawTexts = raw;
  openOcrModal(rows);
};
window.onOcrError = function (code, detail) {
  finishOcrBusy();
  if (code === 1) {
    voiceStatus('メンバー表の取り込みをキャンセルしました');
    return;
  }
  var msg;
  if (code === 2) msg = '画像を開けませんでした';
  else if (code === 4) msg = 'カメラ／写真のアプリが見つかりませんでした';
  else msg = 'メンバー表の文字を読み取れませんでした。明るい場所で、表がまっすぐ写るように撮り直してください';
  voiceStatus(msg + '（エラー ' + code + (detail ? '：' + detail : '') + '）');
};

/* ---------- 起動時のバインダー表紙 ----------
   起動直後は表紙を見せ、約1秒で左へ開くアニメーションで外す。
   タップすればすぐ開く。演出だけなので、初期化はこの下で通常どおり進む。 */
(function binderIntro() {
  var cover = byId('binderCover');
  if (!cover) return;
  /* バージョン表記は index.html の #binderVersion に静的に書いてある。
     以前はここで差し込んでいたが、app.js は form_b64 群の後で実行されるため
     バージョンだけが遅れて現れ、表紙のタイトルがずれてチラついた（実機報告）。
     APP_VERSION との一致はテスト（test_binder_version_static）で担保する。 */
  /* 表紙の絵柄は index.html の <head> 内スクリプトが描画前に抽選し、
     window.__coverVariant に入れてある（クラスも付与済み）。ここでは使うだけ。
     万一入っていない場合のみ、従来どおりここで抽選する（抽選は常に1回だけ）。 */
  var variant = window.__coverVariant;
  if (variant !== 'a' && variant !== 'b' && variant !== 'c' && variant !== 'd' && variant !== 'rare' && variant !== 'crane') {
    var COVER_QUEUE_KEY = 'minibas-scoresheet-cover-queue-v1';
    var RARE_TIGER_RATE = 0.03; /* 金の虎（index.html の抽選と同値に保つ） */
    var RARE_CRANE_RATE = 0.05; /* 銀の鶴 */
    var NORMAL_VARIANTS = ['a', 'b', 'c', 'd'];
    var roll = Math.random();
    if (roll < RARE_TIGER_RATE) {
      variant = 'rare';
    } else if (roll < RARE_TIGER_RATE + RARE_CRANE_RATE) {
      variant = 'crane';
    } else {
      var queue = [];
      var qRaw = readJson(COVER_QUEUE_KEY, []);
      if (Array.isArray(qRaw)) queue = qRaw.filter(function (v) { return NORMAL_VARIANTS.indexOf(v) >= 0; });
      if (!queue.length) {
        queue = NORMAL_VARIANTS.slice();
        for (var qi = queue.length - 1; qi > 0; qi--) {
          var qj = Math.floor(Math.random() * (qi + 1));
          var qt = queue[qi]; queue[qi] = queue[qj]; queue[qj] = qt;
        }
      }
      variant = queue.shift();
      writeJson(COVER_QUEUE_KEY, queue);
    }
    window.__coverVariant = variant;
  }
  cover.classList.add('cover-' + variant);
  var done = false;
  function open() {
    if (done) return;
    done = true;
    cover.classList.add('opening');
    setTimeout(function () {
      if (cover.parentNode) cover.parentNode.removeChild(cover);
    }, 760);
  }
  cover.addEventListener('click', open);
  setTimeout(open, 950);
})();

/* ---------- 初期化 ---------- */
ensureSeq();
bindInfo();
renderRoster();
renderRecord();
renderFix();
renderSheet();
refreshArchiveViews();
updatePracticeUI();
setVoiceTeam('A');
maybeStartFirstGuide();

/* ============================================================
   更新のお知らせ：公開中のバージョン情報ファイルを取得し、
   自分より新しい版があればバナーを出す（オフライン時は静かに何もしない）
   ============================================================ */
var UPDATE_INFO_URL = 'https://k3286.github.io/minibas-scoresheet/version.json';
var UPDATE_DISMISS_KEY = 'minibas-scoresheet-update-dismissed';

/* manual=true のときは設定タブの「更新を確認する」からで、
   結果（最新／新しい版／確認できない）をその場に表示する。
   起動時の自動確認は従来どおり、新しい版があるときだけ知らせる */
function checkForUpdate(manual) {
  var btn = document.getElementById('btnCheckUpdate');
  var finish = beginBusyAction('update', manual ? btn : null, [btn]);
  if (!finish) return;
  function status(msg) {
    var st = document.getElementById('updateCheckStatus');
    if (st && manual) st.textContent = msg;
  }
  if (!window.fetch) { status('更新を確認できませんでした。'); finish(); return; }
  fetch(UPDATE_INFO_URL + '?t=' + Date.now(), { cache: 'no-store' })
    .then(function (r) { return r.json(); })
    .then(function (info) {
      finish();
      if (!info || typeof info.versionCode !== 'number') {
        status('更新を確認できませんでした。');
        return;
      }
      if (info.versionCode <= APP_VERSION_CODE) {
        status('最新版です（バージョン ' + APP_VERSION + '）。');
        return;
      }
      status('新しい版 ' + (info.versionName || '') + ' があります。');
      var dismissed = 0;
      try { dismissed = parseInt(localStorage.getItem(UPDATE_DISMISS_KEY) || '0', 10) || 0; } catch (e) {}
      if (!manual && dismissed >= info.versionCode) return;
      showUpdateBanner(info);
    })
    .catch(function () {
      finish();
      status('更新を確認できませんでした。通信環境をご確認ください。');
    });
}

function showUpdateBanner(info) {
  if (byId('updateBanner')) return;
  var bar = document.createElement('div');
  bar.id = 'updateBanner';
  bar.className = 'update-banner noprint';
  var msg = document.createElement('span');
  msg.className = 'update-banner-msg';
  msg.textContent = '新しい版 ' + (info.versionName || '') + ' があります';
  var btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'update-banner-btn';
  btn.textContent = 'Playで更新';
  btn.addEventListener('click', function () {
    if (window.AndroidUpdate && AndroidUpdate.openStorePage) AndroidUpdate.openStorePage();
  });
  var close = document.createElement('button');
  close.type = 'button';
  close.className = 'update-banner-close';
  close.setAttribute('aria-label', '閉じる');
  close.textContent = '×';
  close.addEventListener('click', function () {
    try { localStorage.setItem(UPDATE_DISMISS_KEY, String(info.versionCode)); } catch (e) {}
    bar.remove();
  });
  bar.appendChild(msg);
  bar.appendChild(btn);
  bar.appendChild(close);
  var header = byId('appbar');
  if (header && header.parentNode) header.parentNode.insertBefore(bar, header.nextSibling);
  else if (document.body) document.body.insertBefore(bar, document.body.firstChild);
}

window.addEventListener('load', function () {
  setTimeout(function () { checkForUpdate(false); }, 1500);
});
(function wireUpdateCheck() {
  var btn = document.getElementById('btnCheckUpdate');
  if (btn) btn.addEventListener('click', function () { checkForUpdate(true); });
})();
